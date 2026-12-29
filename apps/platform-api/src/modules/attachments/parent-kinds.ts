import type {
  ATTACHMENT_PARENT_KINDS,
  ATTACHMENT_READ_VIAS,
  AttachmentReadWindow,
  RoleLevel,
} from '@ap/feature-shared/core';

import type { RunTransaction } from '../../db/deadline-transaction.js';
import type { Tx } from '../../db/tx.js';
import { HttpError } from '../../lib/errors.js';

import { appendAttachmentRead } from './read-audit.js';
// Attachment parent kinds and the per-parent read seam (#1451, log-lifecycle design D6).
//
// A linked attachment belongs to exactly one parent of a closed kind. The kind decides who may download it: each kind
// registers one `AttachmentParentReader`, and the download path asks only that reader. Default-deny: a linked row whose
// kind has no registered reader is never readable, so a new kind cannot widen another kind's access and VOC access
// never grants another kind's attachments. Unlinked rows (no voc_id, comment_id or parent_id) stay readable by their
// uploader only; a row with a parent_id but no resolvable kind is denied.
// `recordRead` (#3807 b, ADR-0182) is optional: a kind that audits every read of its files writes one body-free row per
// download or preview. A kind without the hook (voc, validation_round) is read exactly as before.
// `createAttachmentReadGate` judges visibility alone or admits a byte read by judging it and committing its audit (rq7 Q29).
//
// `voc` is the first parent: `createAttachmentsService` builds its reader (`vocParent`) only when the VOC entitlement
// reader (`vocReadService`) is supplied, so a server without it denies every `voc` file. `validation_round` is the second
// and `validation_issue` the third; their readers are injected by the log-lifecycle module through
// `AttachmentsServiceDeps.parents`.

/** The closed set of parent kinds (also the DB check `voc_attachments_parent_kind_check`). */
export { ATTACHMENT_PARENT_KINDS } from '@ap/feature-shared/core';
export type AttachmentParentKind = (typeof ATTACHMENT_PARENT_KINDS)[number];

export interface AttachmentActor {
  actor_id: string;
  workspace_id: string;
  role_level: RoleLevel;
}

/** The link columns of a stored attachment row the readers judge. */
export interface AttachmentLinkRow {
  voc_id: string | null;
  comment_id: string | null;
  comment_kind: string | null;
  parent_kind: string | null;
  parent_id: string | null;
  uploaded_by_actor_id: string;
}

/** How a file is read: the enum of the `attachment_read` audit detail (`@ap/feature-shared`). */
export type AttachmentReadVia = (typeof ATTACHMENT_READ_VIAS)[number];

export interface AttachmentReadInput {
  actor: AttachmentActor;
  attachmentId: string;
  row: AttachmentLinkRow;
  via: AttachmentReadVia;
  /** The rows a preview asked for (#3807 c1); absent for a download. */
  window?: AttachmentReadWindow;
  signal?: AbortSignal;
  /** The slot-held preview runs its parent judgment and audit on this transaction. */
  tx?: Tx;
}

export interface AttachmentParentReader {
  readonly kind: AttachmentParentKind;
  /**
   * Resolves when the actor may read the attachment, throws `HttpError('permission.denied')` when not. The workspace
   * gate (storage-key prefix) already ran; a reader still scopes its parent lookup to `actor.workspace_id`.
   */
  assertCanRead(input: { actor: AttachmentActor; row: AttachmentLinkRow; tx?: Tx }): Promise<void>;
  /**
   * Records one read. Called only by the gate's `admit`, for a linked row of this kind, after `assertCanRead` resolved. When
   * it throws the read fails: no file of this kind is returned without its audit row.
   */
  recordRead?(input: AttachmentReadInput): Promise<void>;
}

/** What the `voc` parent reader asks of VOC: the operator or reporter rule on a VOC, or on one conversation entry. */
export interface VocAttachmentReader {
  /**
   * `summary` = the operator / reporter rule does not allow the VOC's files; the public-read arm
   * (`VocPublicAttachmentReader`) may still allow one. Throws `not_found.record` when it is out of reach.
   */
  getVocDetail(args: { actor: AttachmentActor; vocId: string }): Promise<{ kind: 'full' | 'summary' }>;
  canReadConversationEntry(args: { actor: AttachmentActor; kind: string; entryId: string }): Promise<boolean>;
}

/** Public-read arm of the download entitlement (ADR-0110 decision 3); separate from `VocAttachmentReader`. */
export interface VocPublicAttachmentReader {
  canReadPublicAttachment(args: {
    actor: AttachmentActor;
    parent: { vocId: string } | { commentKind: string; commentId: string };
  }): Promise<boolean>;
}

/**
 * The parent kind of a stored row: the `parent_kind` column, or `voc` for a linked row written before migration 0105
 * (parent_kind NULL with voc_id / comment_id set). `null` = unlinked (no link column set); a row that has a
 * `parent_id` but no kind resolves to `'unresolved'`, which has no reader and is therefore denied.
 */
export function attachmentParentKindOf(row: AttachmentLinkRow): string | null {
  if (row.parent_kind) return row.parent_kind;
  if (row.voc_id || row.comment_id) return 'voc';
  return row.parent_id ? 'unresolved' : null;
}

export type AttachmentParentRegistry = ReadonlyMap<string, AttachmentParentReader>;

/** Builds the registry; a duplicate kind is a wiring bug and throws. */
export function createAttachmentParentRegistry(readers: readonly AttachmentParentReader[]): AttachmentParentRegistry {
  const registry = new Map<string, AttachmentParentReader>();
  for (const reader of readers) {
    if (registry.has(reader.kind)) throw new Error(`attachment parent kind '${reader.kind}' registered twice`);
    registry.set(reader.kind, reader);
  }
  return registry;
}

/** A stored row a read is judged on: its link columns and its id. */
export interface AttachmentReadRow extends AttachmentLinkRow {
  id: string;
}

export type WorkerAttachmentAdmission = {
  via: 'worker';
  actor: Pick<AttachmentActor, 'actor_id' | 'workspace_id'>;
  /** Runs file admission inside the transaction that checks the worker's lease and token. */
  withLease: <T>(run: RunTransaction, admit: (tx: Tx) => Promise<T>) => Promise<T>;
};
export type AttachmentReadAdmission = {
  via: 'download' | 'preview';
  actor: AttachmentActor;
  window?: AttachmentReadWindow;
} | WorkerAttachmentAdmission;

/** The same parent judgment protects both metadata refusals and audited byte reads. */
export function createAttachmentReadGate(readers: readonly AttachmentParentReader[]) {
  const registry = createAttachmentParentRegistry(readers);

  async function judgedReader(actor: AttachmentActor, row: AttachmentReadRow, tx?: Tx) {
    const kind = attachmentParentKindOf(row);
    if (kind === null) {
      if (row.uploaded_by_actor_id !== actor.actor_id) {
        throw new HttpError('permission.denied', 'attachment not accessible to caller');
      }
      return;
    }
    const reader = registry.get(kind);
    if (!reader) throw new HttpError('permission.denied', 'attachment not accessible to caller');
    await reader.assertCanRead({ actor, row, ...(tx ? { tx } : {}) });
    return reader;
  }

  return {
    async judge(actor: AttachmentActor, row: AttachmentReadRow) {
      await judgedReader(actor, row);
    },
    async admit(row: AttachmentReadRow, admission: AttachmentReadAdmission, signal?: AbortSignal, tx?: Tx) {
      const { actor, via } = admission;
      const read = { attachmentId: row.id, row, ...(signal ? { signal } : {}), ...(tx ? { tx } : {}) };
      if (via === 'worker') {
        const kind = attachmentParentKindOf(row);
        if (!tx || kind !== 'validation_round_log' || !registry.has(kind)) {
          throw new HttpError('permission.denied', 'attachment not accessible to caller');
        }
        signal?.throwIfAborted();
        await appendAttachmentRead(tx, kind, { ...read, actor, via });
        return;
      }
      const reader = await judgedReader(actor, row, tx);
      signal?.throwIfAborted();
      await reader?.recordRead?.({ ...read, actor, via, ...(admission.window ? { window: admission.window } : {}) });
    },
  };
}
