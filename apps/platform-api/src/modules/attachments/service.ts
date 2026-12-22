// Attachments application service — PLAN-22 C3b.
//
// Owns the upload-then-INSERT contract for POST /attachments:
//   1. Generate storage_key = `{workspace_id}/{uuid}/{sanitized_filename}`.
//   2. Stream bytes to object storage. A StorageUnavailableError raised by
//      the storage lib is mapped to the FO ADR-0012 envelope
//      `{ code: 'storage.unavailable', status: 502 }`.
//   3. INSERT voc_attachments row (voc_id=NULL, comment_id=NULL,
//      linked_at=NULL — C3-link adds the parent later).
//   4. On INSERT failure, best-effort `storage.delete(key)` to keep the
//      bucket free of orphaned bytes. The delete is swallowed; the original
//      INSERT error re-throws.
//   5. Emit `attachment_uploaded` audit row in the SAME transaction
//      (FO ADR-0008). The detail schema in @ap/feature-shared rejects any `filename`
//      field — filenames may carry PII and audit rows are broadly readable.
//   6. Return the response envelope: `{ id, name, size_bytes, mime_type,
//      uploaded_by_actor_id, created_at }`.
//
// Layer rule: `uploadAttachmentCommand` owns the transaction + FO ADR-0015
// idempotency frame the POST /attachments route used to own (#393, same
// shape as the VOC application commands). #1266 b4: the command puts the
// object BEFORE opening the transaction (storage I/O never holds a DB
// connection), so we never persist a row that points at missing bytes; a
// replay, conflict or failed transaction deletes the extra object.

import { randomUUID } from 'node:crypto';
import { addAbortSignal, type Readable } from 'node:stream';

import type { LogArchiveEntry } from '@ap/contract-schemas/log-archive-inspector';
import { sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';

import type { Db } from '../../db/client.js';
import type { RunTransaction } from '../../db/deadline-transaction.js';
import type { Tx } from '../../db/tx.js';
import { HttpError } from '../../lib/errors.js';
import type { JobLog } from '../../lib/job-log.js';
import type { StorageBackend, StorageGetResult, StorageReadRange } from '../../lib/storage/index.js';
import { StorageUnavailableError } from '../../lib/storage/index.js';
import type { AuditService } from '../core/audit/audit-service.js';
import type { IdempotencyService } from '../core/idempotency/idempotency-service.js';
import { runIdempotentCommand } from '../core/idempotency/idempotent-command.js';
import {
  type AttachmentReadAdmission,
  type AttachmentReadRow,
  type WorkerAttachmentAdmission,
  type AttachmentActor,
  type AttachmentLinkRow,
  type AttachmentParentKind,
  type AttachmentParentReader,
  type VocAttachmentReader,
  type VocPublicAttachmentReader,
  createAttachmentReadGate,
} from './parent-kinds.js';
import { intakeLogArchive } from './log-archive.js';
import { type DataFileIntakeArgs, intakeDataFile } from './data-file-intake.js';
import { createPreviewResumeCodec } from './preview-resume.js';
import { previewText } from './preview-text.js';
import { PREVIEW_BUDGET_MS } from './preview-window.js';
import { type PinnedLogEntry, previewRoundLogArchive, streamRoundLogArchive } from './round-log-preview.js';
import { previewXlsx } from './preview-xlsx.js';
import { attachmentArchivedSql } from './repo-read.js';
import { insertAttachment } from './repo.js';
import type { UploadIntakeProfile } from './upload-part.js';
import type { AttachmentPreview, AttachmentPreviewErrorCode, AttachmentPreviewRequest, RoundLogEntryPreview, RoundLogPreviewRefusal } from '@ap/contract-schemas';
import { dataFileExtension, TEXT_PREVIEW_DELIMITER_BY_EXTENSION } from '@ap/contract-schemas/data-file-policy';
import type { RoleLevel } from '@ap/feature-shared/core';

export interface UploadAttachmentActor {
  actor_id: string;
  workspace_id: string;
}

export interface AttachmentEnvelope {
  id: string;
  name: string;
  size_bytes: number;
  mime_type: string;
  uploaded_by_actor_id: string;
  created_at: string;
}

export interface AttachmentsServiceDeps {
  storage: StorageBackend;
  auditService: AuditService;
  db: Db;
  /** Server-supplied runner for the database work inside a preview slot. */
  transactionUntil?: (signal: AbortSignal) => RunTransaction;
  idempotencyService: IdempotencyService;
  /** Operator / reporter arm of the `voc` parent; absent = no `voc` reader, so a file linked to a VOC is denied. */
  vocReadService?: VocAttachmentReader;
  /** Resume-token key from `ATTACHMENT_PREVIEW_RESUME_KEY` (never an IdP credential); absent = a process-local key. */
  previewSigningKey?: string;
  /** Public-read arm of the download entitlement (ADR-0110 decision 3); absent = no public arm. */
  vocPublicAttachmentReader?: VocPublicAttachmentReader;
  /**
   * Readers of the parent kinds other than `voc` (which this service builds from `vocReadService`). A linked row whose
   * kind has no reader is denied (#1451).
   */
  parents?: readonly AttachmentParentReader[];
  /** Structured log for cleanup warnings and errors. */
  log?: Pick<JobLog, 'warn'> & Partial<Pick<JobLog, 'error'>>;
}

/** Where one upload's object lives: a fresh attachment id and the key under it (ATT-04 keeps the key out of the audit). */
export interface UploadObject {
  attachmentId: string;
  storageKey: string;
}

/** The profile whose type and content judgment an upload passed; Hashed profiles always carry their digest (DB CHECK). */
export type UploadIntakeArgs =
  | { intakeProfile?: 'default'; sha256?: string }
  | { intakeProfile: 'data-file'; sha256: string }
  | { intakeProfile: 'log-archive'; sha256: string; archiveEntries: LogArchiveEntry[] };

/** Step (2) of an upload whose object is already stored: what the row and the idempotency record are built from. */
export interface RecordUploadInput {
  actor: UploadAttachmentActor;
  object: UploadObject;
  sizeBytes: number;
  mimeType: string;
  filename: string;
  idempotencyKey: string;
  requestHash: string;
  signal?: AbortSignal | undefined;
}

/** What an upload command answers: the route assembles its body from it; a replay answers the stored envelope. */
export interface UploadCommandResult {
  status: number;
  body: AttachmentEnvelope;
  replayed: boolean;
}

export interface DownloadAttachmentActor {
  actor_id: string;
  workspace_id: string;
  role_level: RoleLevel;
}

export interface DownloadAttachmentInput {
  actor: DownloadAttachmentActor;
  id: string;
}

export interface DownloadAttachmentResult {
  stream: Readable;
  mimeType: string;
  size: number;
  filename: string;
}

export interface PreviewAttachmentInput {
  actor: AttachmentActor;
  request: AttachmentPreviewRequest;
  /** The parent the file is previewed as part of: a file linked elsewhere, unlinked, archived or of another workspace is not found. */
  parent: { kind: AttachmentParentKind; id: string };
  /** The client left: reading stops (`previewText`). */
  signal?: AbortSignal;
}

/** A preview, or the contract's refusal code. A reader the parent's rule denies is thrown as on download (`permission.denied`). */
export type PreviewAttachmentResult = { ok: true; preview: AttachmentPreview } | { ok: false; code: AttachmentPreviewErrorCode };

export function createAttachmentsService(deps: AttachmentsServiceDeps) {
  const previewResume = createPreviewResumeCodec(deps.previewSigningKey);
  // #1266 b4: object-store I/O never runs inside a DB transaction (a slow put
  // would hold a connection and trip the idle-in-transaction budget). The
  // command puts the object first, then the transaction only touches the DB.
  async function putObject(args: {
    storageKey: string;
    bytes: Buffer | Readable;
    mimeType: string;
  }): Promise<void> {
    try {
      await deps.storage.put({ key: args.storageKey, bytes: args.bytes, mimeType: args.mimeType });
    } catch (err) {
      if (err instanceof StorageUnavailableError) {
        throw new HttpError('storage.unavailable', err.message);
      }
      throw err;
    }
  }

  // Best-effort: a failed delete leaves an orphan the attachments-orphans CLI
  // inventories; it must never mask the original outcome. Logs carry no key.
  async function discardObject(storageKey: string): Promise<void> {
    try {
      await deps.storage.delete(storageKey);
    } catch (err) {
      deps.log?.warn('attachments: orphan cleanup failed', {
        error: err instanceof Error ? err.name : typeof err,
      });
    }
  }

  // DB-only step, runs in the caller's transaction after the object exists.
  async function insertUploadedAttachment(input: {
    tx: Tx;
    actor: UploadAttachmentActor;
    attachmentId: string;
    storageKey: string;
    sizeBytes: number;
    mimeType: string;
    filename: string;
    sha256: string | null;
    intakeProfile: UploadIntakeProfile;
    archiveEntries: LogArchiveEntry[] | null;
  }): Promise<AttachmentEnvelope> {
    const { tx, actor, attachmentId, storageKey, sizeBytes, mimeType, filename, sha256, intakeProfile, archiveEntries } = input;
    const row = await insertAttachment(tx, {
      id: attachmentId,
      workspaceId: actor.workspace_id,
      name: filename,
      sizeBytes,
      mimeType,
      storageKey,
      uploadedByActorId: actor.actor_id,
      sha256,
      intakeProfile,
      archiveEntries,
    });

    // Audit (same tx, FO ADR-0008). Detail schema rejects `filename`.
    await deps.auditService.record(tx, {
      workspace_id: actor.workspace_id,
      actor_id: actor.actor_id,
      event_type: 'attachment_uploaded',
      subject_type: 'attachment',
      subject_id: row.id,
      summary: `attachment ${row.id} uploaded`,
      detail: {
        attachment_id: row.id,
        actor_id: actor.actor_id,
        // Filename-free reference: the object key ends in the submitted name, which the audit must never keep.
        storage_key: `${actor.workspace_id}/${attachmentId}`,
        size_bytes: row.size_bytes,
        mime_type: row.mime_type,
      },
    });

    return {
      id: row.id,
      name: row.name,
      size_bytes: row.size_bytes,
      mime_type: row.mime_type,
      uploaded_by_actor_id: row.uploaded_by_actor_id,
      created_at: row.created_at.toISOString(),
    };
  }

  function newUploadObject(actor: UploadAttachmentActor, filename: string): UploadObject {
    const attachmentId = randomUUID();
    return { attachmentId, storageKey: `${actor.workspace_id}/${attachmentId}/${filename}` };
  }

  // ── uploadAttachmentCommand (#393, #1266 b4) ────────────────────────────
  //
  // Order: (1) put the object (no transaction open), (2) transaction: advisory
  // lock, idempotency lookup, INSERT + audit, record. A replay, a key
  // conflict or a failure before COMMIT deletes the just-written object
  // best-effort; a failure at/after COMMIT keeps it (outcome unknown). Returns what
  // the route assembles (`{ status, body, replayed }`); replay returns the stored
  // status + envelope with `replayed: true`. The default profile only: a
  // `data-file` row is written only by `intakeDataFile`, after its content
  // judgment (ATT-10, ATT-13).
  async function uploadAttachmentCommand(args: {
    actor: UploadAttachmentActor;
    bytes: Buffer;
    mimeType: string;
    filename: string;
    idempotencyKey: string;
    requestHash: string;
    sha256?: string;
  }): Promise<UploadCommandResult> {
    const object = newUploadObject(args.actor, args.filename);
    await putObject({ storageKey: object.storageKey, bytes: args.bytes, mimeType: args.mimeType });
    return recordUpload({ ...args, object, sizeBytes: args.bytes.length, intakeProfile: 'default' });
  }

  // Step (2) of an upload whose object is already stored (`uploadAttachmentCommand`, `intakeDataFile`).
  async function recordUpload(args: RecordUploadInput & UploadIntakeArgs): Promise<UploadCommandResult> {
    const { actor, object: { attachmentId, storageKey }, sizeBytes, mimeType, filename, idempotencyKey, requestHash } = args;
    let inserted = false;
    const commitPhase = { reached: false };
    try {
      const result = await runIdempotentCommand({
        db: deps.db,
        idempotencyService: deps.idempotencyService,
        actorId: actor.actor_id,
        idempotencyKey,
        requestHash,
        status: 201,
        commitPhase,
        ...(args.signal && { signal: args.signal }),
        work: async (tx) => {
          const envelope = await insertUploadedAttachment({
            tx,
            actor,
            attachmentId,
            storageKey,
            sizeBytes,
            mimeType,
            filename,
            sha256: args.sha256 ?? null,
            intakeProfile: args.intakeProfile ?? 'default',
            archiveEntries: args.intakeProfile === 'log-archive' ? args.archiveEntries : null,
          });
          inserted = true;
          return envelope;
        },
      });
      // Replay: the stored response references the first upload's object.
      if (!inserted) await discardObject(storageKey);
      return { ...result, replayed: !inserted };
    } catch (err) {
      // Delete only when the transaction definitely did not commit: the body (or the key/hash check inside it)
      // failed before COMMIT. A failure at or after COMMIT is ambiguous (the server may have committed and lost
      // the acknowledgement), so the object is kept for the reference-aware orphan CLI.
      if (!commitPhase.reached) {
        await discardObject(storageKey);
      } else {
        deps.log?.warn('attachments: upload outcome uncertain, object kept for orphan cleanup', {
          error: err instanceof Error ? err.name : typeof err,
          attachment_id: attachmentId,
        });
      }
      throw err;
    }
  }

  // The object of a stored row: `StorageUnavailableError` → `storage.unavailable` (502); `null` when the bytes are gone
  // (a stale row: NoSuchKey / NotFound), which each read answers as its own not-found.
  async function getStoredObject(storageKey: string, read?: { signal: AbortSignal; range?: StorageReadRange; streamOwner?: 'reader' }): Promise<StorageGetResult | null> {
    const { signal, range } = read ?? {};
    try {
      const got = signal ? await deps.storage.get(storageKey, range, signal) : await deps.storage.get(storageKey);
      // The XLSX reader owns closure even when storage delivers the stream after cancellation.
      if (signal?.aborted && read?.streamOwner !== 'reader') {
        got.stream.destroy();
        signal.throwIfAborted();
      }
      return got;
    } catch (err) {
      signal?.throwIfAborted();
      if (err instanceof StorageUnavailableError) {
        throw new HttpError('storage.unavailable', 'storage.unavailable');
      }
      const name = (err as { name?: string } | null | undefined)?.name;
      if (name === 'NoSuchKey' || name === 'NotFound') return null;
      if (range && name === 'InvalidRange') return null;
      throw err;
    }
  }

  /** The signed parser checkpoint proves quote state. Confirm the physical break in storage before seeking. */
  async function hasPreviewBoundary(storageKey: string, offset: number, signal: AbortSignal): Promise<boolean> {
    const probe = await getStoredObject(storageKey, { range: { start: offset - 1, end: offset }, signal });
    if (!probe) return false;
    const boundary = Buffer.alloc(2);
    try {
      if (probe.size !== boundary.length) return false;
      let length = 0;
      for await (const chunk of addAbortSignal(signal, probe.stream)) {
        if (!Buffer.isBuffer(chunk) || length + chunk.length > boundary.length) return false;
        length += chunk.copy(boundary, length);
      }
      if (length !== boundary.length) return false;
      const [before, after] = boundary;
      const LF = 0x0a;
      const CR = 0x0d;
      return before === LF || (before === CR && after !== LF);
    } finally {
      probe.stream.destroy();
    }
  }

  type DownloadRow = AttachmentLinkRow;

  // The `voc` parent reader: the pre-#1451 rules unchanged. The operator / reporter rule decides first; only when it
  // denies does the public-read arm get a say, and a denial there re-raises the original error.
  async function assertVocOperatorOrReporterEntitlement(
    vocReader: VocAttachmentReader,
    actor: DownloadAttachmentActor,
    row: DownloadRow,
  ): Promise<void> {
    if (row.voc_id) {
      try {
        const detail = await vocReader.getVocDetail({
          actor,
          vocId: row.voc_id,
        });
        if (detail.kind !== 'full') {
          throw new HttpError(
            'permission.denied',
            'attachment not accessible to caller',
          );
        }
      } catch (err) {
        if (err instanceof HttpError) {
          // not_found.record from getVocDetail means caller has no access at
          // all to the parent VOC. Surface as permission.denied — the row
          // exists inside the workspace; the attachment id was already
          // confirmed reachable above. 403 keeps the access-vs-existence
          // semantics consistent (the row exists, the caller just can't view).
          if (err.code === 'not_found.record') {
            throw new HttpError(
              'permission.denied',
              'attachment not accessible to caller',
            );
          }
          throw err;
        }
        throw err;
      }
    } else if (row.comment_id) {
      const allowed = await vocReader.canReadConversationEntry({
        actor,
        kind: row.comment_kind ?? '',
        entryId: row.comment_id,
      });
      if (!allowed) {
        throw new HttpError('permission.denied', 'attachment not accessible to caller');
      }
    } else {
      // A `voc` row without voc_id / comment_id has no parent to judge.
      throw new HttpError('permission.denied', 'attachment not accessible to caller');
    }
  }

  async function publicArmAllows(actor: DownloadAttachmentActor, row: DownloadRow): Promise<boolean> {
    if (!deps.vocPublicAttachmentReader) return false;
    if (row.voc_id) {
      return deps.vocPublicAttachmentReader.canReadPublicAttachment({
        actor,
        parent: { vocId: row.voc_id },
      });
    }
    if (row.comment_id) {
      return deps.vocPublicAttachmentReader.canReadPublicAttachment({
        actor,
        parent: { commentKind: row.comment_kind ?? '', commentId: row.comment_id },
      });
    }
    return false;
  }

  const vocParent = (vocReader: VocAttachmentReader): AttachmentParentReader => ({
    kind: 'voc',
    async assertCanRead({ actor, row }) {
      try {
        await assertVocOperatorOrReporterEntitlement(vocReader, actor, row);
      } catch (err) {
        if (!(err instanceof HttpError) || err.code !== 'permission.denied') throw err;
        if (!(await publicArmAllows(actor, row))) throw err;
      }
    },
  });

  // The one read gate (rq7 Q29): entitlement by parent kind, then the kind's read audit. Every byte-returning read of
  // a stored attachment goes through it (`readUnlinkedUpload` reads only the caller's own unlinked upload, which has no
  // parent to judge or audit).
  const gate = createAttachmentReadGate([
    ...(deps.vocReadService ? [vocParent(deps.vocReadService)] : []),
    ...(deps.parents ?? []),
  ]);
  const runTransaction: RunTransaction = work => deps.db.transaction(work);

  // Slot-holding readers call this after acquiring the slot.
  const admittedOpen = (
    row: AttachmentReadRow & { storage_key: string },
    admission: AttachmentReadAdmission,
    read?: { streamOwner: 'reader' },
  ) => async (signal: AbortSignal): Promise<Readable | null> => {
    const run = deps.transactionUntil?.(signal) ?? runTransaction;
    const admit = async (tx: Tx) => {
      signal.throwIfAborted();
      // The archive UPDATE takes a conflicting lock. Hold this lock through the audit commit only.
      const { rows: [active] } = await tx.execute<{ storage_key: string }>(sql`
        select storage_key from voc.voc_attachments
         where id = ${row.id} and parent_kind = ${row.parent_kind} and parent_id = ${row.parent_id}
           and storage_key like ${`${admission.actor.workspace_id}/%`} and archived_at is null
         for share
      `);
      if (!active) return null;
      await gate.admit(row, admission, signal, tx);
      return active.storage_key;
    };
    const storageKey = admission.via === 'worker' ? await admission.withLease(run, admit) : await run(admit);
    signal.throwIfAborted();
    if (!storageKey) return null;
    return (await getStoredObject(storageKey, { signal, ...read }))?.stream ?? null;
  };

  // ── downloadAttachment — PLAN-22 C4a ────────────────────────────────────
  //
  // Streaming GET path: select metadata, gate on entitlement, then hand the
  // route a Readable + headers. Entitlement model:
  //   * Workspace gate: storage_key MUST start with `${ctx.workspace_id}/`.
  //     Cross-workspace returns 404 (not 403) — leaking 403 confirms the row
  //     exists under another workspace.
  //   * Linked to a VOC: reuse vocReadService.getVocDetail. `kind: 'full'`
  //     → permit. `kind: 'summary'` → 403. getVocDetail throwing
  //     not_found.record → 403 (caller cannot see the parent).
  //   * Linked to a comment: VOC's exact-entry conversation read seam owns
  //     both parent resolution and visibility (including deny-aware triage).
  //   * Unlinked (voc_id IS NULL AND comment_id IS NULL): permit only the
  //     original uploader.
  //   * Parent kind (#1451): a linked row is judged by the reader registered for its `parent_kind` (`voc`: built here;
  //     `validation_round`, `validation_issue`, `development_project`: injected by log-lifecycle; `knowledge_item`: by log-knowledge).
  //     A kind with no reader is denied. `gate.admit` asks readers with `recordRead` to audit before fetching bytes.
  //   * Public arm (ADR-0110 decision 3): when the rules above deny, a VOC-body or `public_update`
  //     attachment of a VOC that passes the public read rule is permitted; reporter-reply and
  //     internal-comment attachments stay denied.
  async function downloadAttachment(
    input: DownloadAttachmentInput,
  ): Promise<DownloadAttachmentResult> {
    const { actor, id } = input;

    // 1. Fetch active attachment metadata.
    const rows = await deps.db.execute<{
      id: string;
      voc_id: string | null;
      comment_id: string | null;
      comment_kind: string | null;
      parent_kind: string | null;
      parent_id: string | null;
      name: string;
      size_bytes: string | number;
      mime_type: string;
      storage_key: string;
      uploaded_by_actor_id: string;
    }>(sql`
      select id, voc_id, comment_id, comment_kind, parent_kind, parent_id, name, size_bytes,
             mime_type, storage_key, uploaded_by_actor_id
        from voc.voc_attachments a
       where id = ${id}
         and not (${attachmentArchivedSql(sql`a`)})
       limit 1
    `);
    const row = rows.rows[0];
    if (!row) throw new HttpError('not_found.record', 'attachment not found');

    // 2. Workspace gate via storage_key prefix. The attachments table has no
    //    direct workspace_id column; the prefix is the canonical workspace
    //    binding (per uploadAttachment's `${workspace_id}/${uuid}/${name}`).
    if (!row.storage_key.startsWith(`${actor.workspace_id}/`)) {
      throw new HttpError('not_found.record', 'attachment not found');
    }

    // 3. Entitlement by parent kind (#1451). `voc` keeps the operator/reporter rule first, then the public-read
    //    arm; any other kind is judged by its registered reader only; an unregistered kind is denied. A kind that
    //    audits its reads records this one before any byte leaves (ADR-0182); a failed audit row fails the read.
    await gate.admit(row, { actor, via: 'download' });

    // 4. Stream from storage. Surface StorageUnavailableError as 502;
    //    NoSuchKey (stale row whose bytes are missing) as 404.
    const got = await getStoredObject(row.storage_key);
    if (!got) throw new HttpError('not_found.record', 'attachment not found');

    return {
      stream: got.stream,
      mimeType: got.mimeType ?? row.mime_type,
      size: typeof got.size === 'number'
        ? got.size
        : typeof row.size_bytes === 'string'
          ? Number(row.size_bytes)
          : row.size_bytes,
      filename: row.name,
    };
  }

  async function roundLogArchiveRow(workspaceId: string, roundId: string, attachmentId: string) {
    const { rows: [row] } = await deps.db.execute<AttachmentReadRow & Record<string, unknown> & {
      name: string; storage_key: string; sha256: string; size_bytes: string | number;
    }>(sql`
      select id, voc_id, comment_id, comment_kind, parent_kind, parent_id, name, storage_key, sha256, size_bytes, uploaded_by_actor_id
        from voc.voc_attachments a
       where id = ${attachmentId} and parent_kind = 'validation_round_log' and parent_id = ${roundId}
         and intake_profile = 'log-archive' and sha256 is not null and not (${attachmentArchivedSql(sql`a`)})
    `);
    return row?.storage_key.startsWith(`${workspaceId}/`) ? row : undefined;
  }

  async function streamWorkerRoundLog(input: {
    roundId: string;
    attachmentId: string;
    entry: PinnedLogEntry;
    admission: WorkerAttachmentAdmission;
    recheckLease: (run: RunTransaction) => Promise<void>;
    signal?: AbortSignal;
  }) {
    const expiresAt = performance.now() + PREVIEW_BUDGET_MS;
    const { roundId, attachmentId, entry } = input;
    const row = await roundLogArchiveRow(input.admission.actor.workspace_id, roundId, attachmentId);
    if (!row) return { ok: false, code: 'preview.not_found' } as const;
    return streamRoundLogArchive({
      filename: row.name, archiveSha256: row.sha256, archiveBytes: Number(row.size_bytes), entry, expiresAt,
      ...(input.signal ? { signal: input.signal } : {}),
      openSource: admittedOpen(row, input.admission),
      beforeStream: signal => input.recheckLease(deps.transactionUntil?.(signal) ?? runTransaction),
    });
  }

  async function previewRoundLogEntry(input: {
    actor: AttachmentActor;
    roundId: string;
    attachmentId: string;
    entry: PinnedLogEntry | undefined;
    window: { from: number; limit: number };
    signal?: AbortSignal;
  }): Promise<{ ok: true; preview: RoundLogEntryPreview } | { ok: false; code: RoundLogPreviewRefusal }> {
    const expiresAt = performance.now() + PREVIEW_BUDGET_MS;
    const { actor, roundId, attachmentId, entry, window } = input;
    const row = await roundLogArchiveRow(actor.workspace_id, roundId, attachmentId);
    if (!row) return { ok: false, code: 'preview.not_found' };
    await gate.judge(actor, row);
    if (!entry) return { ok: false, code: 'preview.not_found' };
    if (window.from > entry.lineCount) return { ok: false, code: 'preview.line_out_of_range' };
    const { signal } = input;
    const read = await previewRoundLogArchive({
      filename: row.name, archiveSha256: row.sha256, archiveBytes: Number(row.size_bytes), entry, window, expiresAt,
      ...(signal ? { signal } : {}),
      openSource: admittedOpen(row, { actor, via: 'preview', window }),
    });
    if (!read.ok) return read;
    const { ok: _ok, ...preview } = read;
    return {
      ok: true,
      preview: { ...preview, fileRef: `${attachmentId}#${entry.entryName}`, sha256: entry.contentSha256, lineCount: entry.lineCount },
    };
  }

  // ── previewAttachment (#3807 c1) ────────────────────────────────────────
  //
  // One window of a stored data file, read on the server. Same row rules as download (active row,
  // storage-key workspace gate) plus the parent: the row must be linked to `parent`, so a caller previews a file only as
  // part of the parent it has named; anything else is `preview.not_found`, before any judgment. The gate judges access
  // before metadata refusals or queueing, and admits a byte read with its window before storage opens (ATT-12, ATT-14).
  async function previewAttachment(input: PreviewAttachmentInput): Promise<PreviewAttachmentResult> {
    const expiresAt = performance.now() + PREVIEW_BUDGET_MS;
    const { actor, request, parent } = input;
    const rows = await deps.db.execute<{
      id: string;
      voc_id: string | null;
      comment_id: string | null;
      comment_kind: string | null;
      parent_kind: string | null;
      parent_id: string | null;
      name: string;
      storage_key: string;
      sha256: string | null;
      size_bytes: string | number;
      uploaded_by_actor_id: string;
    }>(sql`
      select id, voc_id, comment_id, comment_kind, parent_kind, parent_id, name, storage_key, sha256, size_bytes, uploaded_by_actor_id
        from voc.voc_attachments a
       where id = ${request.attachmentId}
         and parent_kind = ${parent.kind}
         and parent_id = ${parent.id}
         and not (${attachmentArchivedSql(sql`a`)})
       limit 1
    `);
    const row = rows.rows[0];
    if (!row || !row.storage_key.startsWith(`${actor.workspace_id}/`)) return { ok: false, code: 'preview.not_found' };

    const extension = dataFileExtension(row.name);
    if (!row.sha256 || !extension) {
      await gate.judge(actor, row);
      return { ok: false, code: 'preview.unsupported' };
    }
    const window = { from: request.from, limit: request.limit };
    if (extension === '.xlsx') {
      await gate.judge(actor, row);
      const read = await previewXlsx({
        window: request,
        ...(input.signal ? { signal: input.signal } : {}),
        ...(deps.log?.error ? { logError: deps.log.error } : {}),
        budgetMs: expiresAt - performance.now(),
        openSource: admittedOpen(row, { actor, via: 'preview', window }, { streamOwner: 'reader' }),
      });
      if (!read.ok) return read;
      return { ok: true, preview: { attachmentId: row.id, sha256: row.sha256, ...read.window } };
    }
    await gate.admit(row, { actor, via: 'preview', window });
    const file = { attachmentId: row.id, sha256: row.sha256, size: Number(row.size_bytes) };
    const delimiter = request.delimiter ?? TEXT_PREVIEW_DELIMITER_BY_EXTENSION[extension];
    const checkpoint = previewResume.decode(file, { ...request, delimiter });
    let start = checkpoint;
    const deadline = new AbortController();
    const timeout = new Error('preview budget exceeded');
    const timer = setTimeout(() => deadline.abort(timeout), expiresAt - performance.now());
    const signal = input.signal ? AbortSignal.any([deadline.signal, input.signal]) : deadline.signal;
    const abortIfExpired = () => {
      if (performance.now() >= expiresAt) deadline.abort(timeout);
    };
    const checkDeadline = () => {
      abortIfExpired();
      signal.throwIfAborted();
    };

    try {
      checkDeadline();
      let got: StorageGetResult | null = null;
      if (start && await hasPreviewBoundary(row.storage_key, start.offset, signal)) {
        checkDeadline();
        got = await getStoredObject(row.storage_key, { range: { start: start.offset }, signal });
        if (got && got.size !== file.size - start.offset) {
          got.stream.destroy();
          got = null;
        }
      }
      if (!got) {
        checkDeadline();
        start = null;
        got = await getStoredObject(row.storage_key, { signal });
      }
      if (!got) {
        checkDeadline();
        return { ok: false, code: 'preview.not_found' };
      }
      const read = await previewText({
        source: got.stream,
        extension,
        sourceSize: got.size,
        window: checkpoint ? { ...request, encoding: checkpoint.encoding, delimiter: checkpoint.delimiter } : request,
        ...(start ? { start } : {}),
        deadlineAt: expiresAt,
        signal,
      });
      checkDeadline();
      if (!read.ok) return read;
      const { nextOffset, window } = read;
      const resume = window.nextFrom !== null && nextOffset !== null && nextOffset > 0 && nextOffset < file.size
        ? previewResume.encode(file, {
          row: window.nextFrom, offset: nextOffset, encoding: window.encoding, delimiter: window.delimiter,
          detectedDelimiter: checkpoint?.detectedDelimiter ?? (delimiter === undefined),
        })
        : undefined;
      return { ok: true, preview: { attachmentId: file.attachmentId, sha256: file.sha256, ...window, ...(resume ? { resume } : {}) } };
    } catch (err) {
      abortIfExpired();
      if (signal.reason === timeout) return { ok: false, code: 'preview.timeout' };
      signal.throwIfAborted();
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  // ── readUnlinkedUpload (#1658, ADR-0140 §6) ─────────────────────────────
  //
  // The bytes of an upload by id, for the module that consumes it (the eqv Sample Window import) within the upload's 24 h. Only the
  // uploader reads it, only while it is unlinked and not archived, only in the workspace of the storage key. Anything else — unknown,
  // received logs, linked, archived, expired, another user's, another workspace's, over `maxBytes`, or bytes gone from storage — is the same `null`,
  // so the caller cannot tell a stranger's upload from a missing one. It never links the row and writes nothing.
  async function readUnlinkedUpload(input: {
    workspaceId: string;
    actorId: string;
    id: string;
    maxBytes: number;
    /** The caller's transaction, when it has one: the read then takes no second connection. Default: the service's pool. */
    db?: Pick<typeof deps.db, 'execute'>;
  }): Promise<Buffer | null> {
    const rows = await (input.db ?? deps.db).execute<{ storage_key: string; size_bytes: string | number }>(sql`
      select storage_key, size_bytes
        from voc.voc_attachments
       where id = ${input.id}
         and uploaded_by_actor_id = ${input.actorId}
         and voc_id is null and comment_id is null and parent_id is null
         and archived_at is null
         and intake_profile <> 'log-archive'
         and created_at > now() - interval '24 hours'
       limit 1
    `);
    const row = rows.rows[0];
    if (!row || !row.storage_key.startsWith(`${input.workspaceId}/`) || Number(row.size_bytes) > input.maxBytes) return null;
    return readBoundedObject(row.storage_key, input.maxBytes);
  }

  async function readBoundedObject(key: string, maxBytes: number): Promise<Buffer | null> {
    const got = await getStoredObject(key);
    if (!got) return null;
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of got.stream) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      total += buffer.length;
      if (total > maxBytes) {
        got.stream.destroy();
        return null;
      }
      chunks.push(buffer);
    }
    return Buffer.concat(chunks);
  }

  return {
    uploadAttachmentCommand,
    /** The streamed `data-file` upload (#3807): the same put-then-record steps over a Readable (`data-file-intake.ts`). */
    intakeDataFile: (req: FastifyRequest, args: DataFileIntakeArgs) =>
      intakeDataFile({ newUploadObject, putObject, discardObject, recordUpload }, req, args),
    intakeLogArchive: (req: FastifyRequest, args: DataFileIntakeArgs & { signal?: AbortSignal }) =>
      intakeLogArchive({ newUploadObject, putObject, discardObject, recordUpload }, req, args),
    downloadAttachment,
    previewAttachment,
    previewRoundLogEntry,
    streamWorkerRoundLog,
    readUnlinkedUpload,
  };
}

export type AttachmentsService = ReturnType<typeof createAttachmentsService>;
