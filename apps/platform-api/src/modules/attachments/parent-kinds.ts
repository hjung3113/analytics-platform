import type { ATTACHMENT_READ_VIAS, AttachmentReadWindow, RoleLevel } from '@ap/feature-shared';

import { HttpError } from '../../lib/errors.js';
// Attachment parent kinds and the per-parent read seam (#1451, log-lifecycle design D6).
//
// A linked attachment belongs to exactly one parent of a closed kind. The kind decides who may download it: each kind
// registers one `AttachmentParentReader`, and the download path asks only that reader. Default-deny: a linked row whose
// kind has no registered reader is never readable, so a new kind cannot widen another kind's access and VOC access
// never grants another kind's attachments. Unlinked rows (no voc_id, comment_id or parent_id) stay readable by their
// uploader only; a row with a parent_id but no resolvable kind is denied.
// `recordRead` (#3807 b, ADR-0182) is optional: a kind that audits every read of its files writes one body-free row per
// download or preview. A kind without the hook (voc, validation_round) is read exactly as before.
// `createAttachmentReadGate` builds `admitRead`, the one gate every byte-returning read goes through: it judges the read
// and then records it when bytes will be read (rq7 Q29).
//
// `voc` is the first parent (its reader is built by `vocAttachmentParent`, behaviour unchanged); `validation_round` is
// the second and `validation_issue` the third; their readers are injected by the log-lifecycle module through
// `AttachmentsServiceDeps.parents`.

/** The closed set of parent kinds (also the DB check `voc_attachments_parent_kind_check`). */
export const ATTACHMENT_PARENT_KINDS = ['voc', 'validation_round', 'validation_round_log', 'validation_issue', 'knowledge_item', 'development_project'] as const;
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
}

export interface AttachmentParentReader {
  readonly kind: AttachmentParentKind;
  /**
   * Resolves when the actor may read the attachment, throws `HttpError('permission.denied')` when not. The workspace
   * gate (storage-key prefix) already ran; a reader still scopes its parent lookup to `actor.workspace_id`.
   */
  assertCanRead(input: { actor: AttachmentActor; row: AttachmentLinkRow }): Promise<void>;
  /**
   * Records one read. Called only by `admitRead`, for a linked row of this kind, after `assertCanRead` resolved. When
   * it throws the read fails: no file of this kind is returned without its audit row.
   */
  recordRead?(input: AttachmentReadInput): Promise<void>;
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

/**
 * Admits one read of an attachment's bytes, or throws. Unlinked: the uploader only. Linked: the reader registered for
 * the row's kind judges it (none registered = denied), then its `recordRead`, when it has one, records the read with
 * `via` (and a preview's `window`). A failed audit rejects, so the caller fetches no bytes. A metadata-only refusal
 * still requires the parent's authorization and never proceeds to a byte read.
 */
export type AdmitAttachmentRead = (
  actor: AttachmentActor,
  row: AttachmentReadRow,
  via: AttachmentReadVia,
  window?: AttachmentReadWindow,
  options?: { metadataOnly: boolean },
) => Promise<void>;

/** Builds the read gate over the readers' registry; a duplicate kind throws as in `createAttachmentParentRegistry`. */
export function createAttachmentReadGate(readers: readonly AttachmentParentReader[]): AdmitAttachmentRead {
  const registry = createAttachmentParentRegistry(readers);
  return async function admitRead(actor, row, via, window, options) {
    const kind = attachmentParentKindOf(row);
    if (kind === null) {
      if (row.uploaded_by_actor_id !== actor.actor_id) {
        throw new HttpError('permission.denied', 'attachment not accessible to caller');
      }
      return;
    }
    const reader = registry.get(kind);
    if (!reader) throw new HttpError('permission.denied', 'attachment not accessible to caller');
    await reader.assertCanRead({ actor, row });
    if (options?.metadataOnly) return;
    await reader.recordRead?.({ actor, attachmentId: row.id, row, via, ...(window ? { window } : {}) });
  };
}
