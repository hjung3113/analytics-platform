// Attachments repo — PLAN-22 C3b + C7b.
//
// Owns writes to voc.voc_attachments only (module ownership per
// apps/platform-api/docs/02-domain-module-boundaries.md). The route layer wraps
// the INSERT in the FO ADR-0015 idempotency frame; this repo emits a single
// INSERT ... RETURNING.
//
// C7b adds `linkAttachments` — atomically attaches pre-uploaded unlinked
// rows to a newly-created VOC or comment in the same transaction.
//
// Slice-3 #22 invariants:
//   * Initial INSERT leaves the attachment unlinked: voc_id = NULL,
//     comment_id = NULL, linked_at = NULL. The C7b link step attaches the
//     row to a VOC or comment.
//   * storage_key carries a UNIQUE index — accidental collisions surface as
//     a unique_violation, which the service layer maps after the storage put
//     succeeded.

import { LOG_ARCHIVE_MAX_BYTES, type LogArchiveEntry } from '@ap/contract-schemas/log-archive-inspector';
import { PROJECT_MATERIAL_UPLOAD_PROFILE } from '@ap/feature-shared/core';
import { sql } from 'drizzle-orm';
import type pg from 'pg';

import type { Tx } from '../../db/tx.js';
import type { AttachmentParentKind } from './parent-kinds.js';
import { PLATFORM_FILE_MAX_BYTES, type UploadIntakeProfile } from './upload-part.js';

export interface InsertAttachmentInput {
  id: string;
  workspaceId: string;
  name: string;
  sizeBytes: number;
  mimeType: string;
  storageKey: string;
  uploadedByActorId: string;
  sha256: string | null;
  intakeProfile: UploadIntakeProfile;
  archiveEntries: LogArchiveEntry[] | null;
}

export interface InsertedAttachmentRow {
  id: string;
  name: string;
  size_bytes: number;
  mime_type: string;
  uploaded_by_actor_id: string;
  created_at: Date;
}

export async function insertAttachment(
  tx: Tx,
  input: InsertAttachmentInput,
): Promise<InsertedAttachmentRow> {
  const { archiveEntries } = input;
  const archiveEntryCount = archiveEntries?.length ?? null;
  const archiveInflatedBytes = archiveEntries?.reduce((total, entry) => total + entry.inflatedBytes, 0) ?? null;
  // Raw SQL because the voc_attachments drizzle schema does not currently
  // expose a workspace_id column on the typed table (workspace association
  // travels via voc_id / comment_id after linking). The migration ships a
  // physical workspace_id-less table; insert stays minimal.
  const rows = await tx.execute<{
    id: string;
    name: string;
    size_bytes: string | number;
    mime_type: string;
    uploaded_by_actor_id: string;
    created_at: Date;
  }>(sql`
    insert into voc.voc_attachments
      (id, voc_id, comment_id, comment_kind, name, size_bytes, mime_type,
       storage_key, uploaded_by_actor_id, linked_at, sha256, intake_profile, archive_entries, archive_entry_count, archive_inflated_bytes)
    values
      (${input.id}, null, null, null, ${input.name}, ${input.sizeBytes},
       ${input.mimeType}, ${input.storageKey}, ${input.uploadedByActorId}, null, ${input.sha256}, ${input.intakeProfile},
       ${archiveEntries === null ? null : JSON.stringify(archiveEntries)}::jsonb, ${archiveEntryCount}, ${archiveInflatedBytes})
    returning id, name, size_bytes, mime_type, uploaded_by_actor_id, created_at
  `);
  const row = rows.rows[0];
  if (!row) throw new Error('insertAttachment returned no row');
  return {
    id: row.id,
    name: row.name,
    size_bytes: typeof row.size_bytes === 'string' ? Number(row.size_bytes) : row.size_bytes,
    mime_type: row.mime_type,
    uploaded_by_actor_id: row.uploaded_by_actor_id,
    // node-pg returns timestamptz as a string when no OID parser is registered
    // for this pool; tests use Date mocks. Normalize either shape to Date so
    // the service layer's `.toISOString()` call works in both.
    created_at: row.created_at instanceof Date ? row.created_at : new Date(row.created_at),
  };
}

// ── linkAttachments (PLAN-22 C7b) ──────────────────────────────────────────

export type LinkAttachmentsParent =
  | { kind: 'voc'; vocId: string }
  | { kind: 'public_update'; commentId: string }
  | { kind: 'reporter_reply'; commentId: string }
  | { kind: 'internal_comment'; commentId: string }
  // The owning module authorizes the caller to write the non-VOC parent in its workspace.
  | { kind: 'validation_round'; roundId: string }
  | { kind: 'validation_round_log'; roundId: string; workspaceId: string }
  | { kind: 'validation_issue'; issueId: string }
  | { kind: 'knowledge_item'; itemId: string }
  | { kind: 'development_project'; projectId: string; workspaceId: string };

export interface LinkAttachmentsInput {
  attachmentIds: string[];
  parent: LinkAttachmentsParent;
  uploaderActorId: string;
}

export interface LinkedAttachmentRow {
  id: string;
  name: string;
  size_bytes: number;
  mime_type: string;
  uploaded_by_actor_id: string;
  storage_key: string;
  created_at: Date;
  linked_at: Date;
}

/**
 * Atomically link a batch of pre-uploaded, unlinked, actor-owned attachment
 * rows to a parent. Same transaction as the parent write so
 * any link failure rolls the parent back (atomic-linking contract).
 *
 * Guard predicate per row (all must hold; otherwise → 422):
 *   - row exists
 *   - voc_id, comment_id and parent_id all NULL (unlinked)
 *   - uploaded_by_actor_id === uploaderActorId (owned by caller)
 *   - archived_at IS NULL (active row)
 *   - issue / Item attachment was stored by the data-file intake, or the other parent's size cap holds
 *
 * Returns the linked rows (one per requested id, in the SAME ORDER as the
 * input). Throws `LinkAttachmentsRejected` with the offending index when any
 * predicate fails — caller maps to `validation.failed { fields }`.
 */
export class LinkAttachmentsRejected extends Error {
  constructor(
    public readonly index: number,
    public readonly attachmentId: string,
    public readonly reason: 'not_found' | 'already_linked' | 'wrong_actor' | 'archived' | 'wrong_intake' | 'too_large_for_parent',
  ) {
    super(`attachment_ids[${index}] rejected: ${reason}`);
    this.name = 'LinkAttachmentsRejected';
  }
}

/** The parent kinds that take only `data-file` intake rows (person-attached evidence, ADR-0182; 지식 Item files, #3808 f). */
const DATA_FILE_PARENT_KINDS: ReadonlySet<AttachmentParentKind> = new Set(['validation_issue', 'knowledge_item']);

export async function linkAttachments(
  tx: Tx,
  input: LinkAttachmentsInput,
): Promise<LinkedAttachmentRow[]> {
  if (input.attachmentIds.length === 0) return [];

  // Resolve the SET clause based on parent kind.
  let vocIdSet: string | null = null;
  let commentIdSet: string | null = null;
  let commentKindSet:
    | 'public_update'
    | 'reporter_reply'
    | 'internal_comment'
    | null = null;
  let parentKindSet: AttachmentParentKind = 'voc';
  let parentIdSet: string | null = null;
  if (input.parent.kind === 'voc') {
    vocIdSet = input.parent.vocId;
  } else if (input.parent.kind === 'validation_round' || input.parent.kind === 'validation_round_log') {
    parentKindSet = input.parent.kind;
    parentIdSet = input.parent.roundId;
  } else if (input.parent.kind === 'validation_issue') {
    parentKindSet = 'validation_issue';
    parentIdSet = input.parent.issueId;
  } else if (input.parent.kind === 'knowledge_item') {
    parentKindSet = 'knowledge_item';
    parentIdSet = input.parent.itemId;
  } else if (input.parent.kind === 'development_project') {
    parentKindSet = input.parent.kind;
    parentIdSet = input.parent.projectId;
  } else {
    commentIdSet = input.parent.commentId;
    commentKindSet = input.parent.kind;
  }

  // Only a file that passed the data-file intake's type and content judgment may become issue or 지식 Item evidence
  // (ATT-10). The intake pins its profile on the row; a hash alone proves nothing (the default route can compute one too).
  const takesDataFiles = DATA_FILE_PARENT_KINDS.has(parentKindSet);
  let parentPredicate = takesDataFiles
    ? sql`intake_profile = 'data-file'`
    : sql`intake_profile <> 'log-archive' and size_bytes <= ${PLATFORM_FILE_MAX_BYTES}`;
  if (input.parent.kind === 'development_project') {
    parentPredicate = sql`${parentPredicate} and intake_profile = ${PROJECT_MATERIAL_UPLOAD_PROFILE}`;
  }
  const workspacePredicate = 'workspaceId' in input.parent
    ? sql`storage_key like ${`${input.parent.workspaceId}/%`}`
    : sql`true`;

  const takesArchives = input.parent.kind === 'validation_round_log';
  if (takesArchives) {
    parentPredicate = sql`parent_kind is null and intake_profile = 'log-archive' and size_bytes <= ${LOG_ARCHIVE_MAX_BYTES}
      and archive_entries is not null and created_at > clock_timestamp() - interval '24 hours'`;
  }

  // Per-id UPDATE with a guarded WHERE — predicate failure → row count 0 →
  // caller-supplied reason discrimination via a follow-up SELECT.
  const linked: LinkedAttachmentRow[] = [];
  for (const [i, id] of input.attachmentIds.entries()) {
    const upd = await tx.execute<{
      id: string;
      name: string;
      size_bytes: string | number;
      mime_type: string;
      uploaded_by_actor_id: string;
      storage_key: string;
      created_at: Date;
      linked_at: Date;
    }>(sql`
      update voc.voc_attachments
         set voc_id = ${vocIdSet},
             comment_id = ${commentIdSet},
             comment_kind = ${commentKindSet},
             parent_kind = ${parentKindSet},
             parent_id = ${parentIdSet},
             linked_at = ${takesArchives ? sql`clock_timestamp()` : sql`now()`}
       where id = ${id}
         and voc_id is null
         and comment_id is null
         and parent_id is null
         and uploaded_by_actor_id = ${input.uploaderActorId}
         and archived_at is null
         and ${parentPredicate}
         and ${workspacePredicate}
       returning id, name, size_bytes, mime_type, uploaded_by_actor_id,
                 storage_key, created_at, linked_at
    `);
    const row = upd.rows[0];
    if (!row) {
      // Discriminate the reason — single follow-up SELECT.
      const reasonRows = await tx.execute<{
        voc_id: string | null;
        comment_id: string | null;
        parent_id: string | null;
        uploaded_by_actor_id: string;
        archived_at: Date | null;
        parent_eligible: boolean;
        intake_profile: string;
      }>(sql`
        select voc_id, comment_id, parent_id, uploaded_by_actor_id, archived_at, intake_profile,
               (${parentPredicate}) as parent_eligible
          from voc.voc_attachments
         where id = ${id}
           and ${workspacePredicate}
         limit 1
      `);
      const r = reasonRows.rows[0];
      if (!r) {
        throw new LinkAttachmentsRejected(i, id, 'not_found');
      }
      if (r.archived_at !== null) {
        throw new LinkAttachmentsRejected(i, id, 'archived');
      }
      if (takesArchives && r.uploaded_by_actor_id !== input.uploaderActorId) {
        throw new LinkAttachmentsRejected(i, id, 'wrong_actor');
      }
      if (r.voc_id !== null || r.comment_id !== null || r.parent_id !== null) {
        throw new LinkAttachmentsRejected(i, id, 'already_linked');
      }
      if (r.uploaded_by_actor_id !== input.uploaderActorId) {
        throw new LinkAttachmentsRejected(i, id, 'wrong_actor');
      }
      if (takesArchives && !r.parent_eligible) throw new LinkAttachmentsRejected(i, id, 'not_found');
      if (!r.parent_eligible) {
        const reason = takesDataFiles || parentKindSet === 'development_project' || r.intake_profile === 'log-archive'
          ? 'wrong_intake' : 'too_large_for_parent';
        throw new LinkAttachmentsRejected(i, id, reason);
      }
      // Defensive: predicates not exhausted (shouldn't reach here).
      throw new LinkAttachmentsRejected(i, id, 'not_found');
    }
    linked.push({
      id: row.id,
      name: row.name,
      size_bytes:
        typeof row.size_bytes === 'string' ? Number(row.size_bytes) : row.size_bytes,
      mime_type: row.mime_type,
      uploaded_by_actor_id: row.uploaded_by_actor_id,
      storage_key: row.storage_key,
      created_at: row.created_at instanceof Date ? row.created_at : new Date(row.created_at),
      linked_at: row.linked_at instanceof Date ? row.linked_at : new Date(row.linked_at),
    });
  }
  return linked;
}

// ── eraseLinkedAttachment (#3807 h) ─────────────────────────────────────────

export interface EraseLinkedAttachmentInput {
  attachmentId: string;
  /** A non-VOC parent (as `listAttachmentsByParent` names it); its owning module has judged that the caller may delete its files. */
  parentKind: Exclude<AttachmentParentKind, 'voc'>;
  parentId: string;
  actorId: string;
  workspaceId: string;
}

/**
 * Archives one active attachment of the parent and asks the purge job to erase its bytes (`erase_requested_at`), on the
 * caller's transaction: download and preview refuse an archived row at once (ATT-11), and the object goes later, never
 * inside the request. The row itself stays, because the parent's records (a deletion tombstone, citations) reference it.
 * Returns the archived row's stored name for the caller's own checks, or `null` when the id is not an active
 * attachment of that parent (unknown, another parent's, unlinked, already archived), and then changes nothing.
 */
export async function eraseLinkedAttachment(
  tx: Tx,
  input: EraseLinkedAttachmentInput,
): Promise<{ id: string; name: string } | null> {
  const workspacePredicate = input.parentKind === 'development_project' || input.parentKind === 'validation_round_log'
    ? sql`storage_key like ${`${input.workspaceId}/%`}`
    : sql`true`;
  const { rows } = await tx.execute<{ id: string; name: string }>(sql`
    update voc.voc_attachments
       set archived_at = now(), archived_by_actor_id = ${input.actorId}, erase_requested_at = now()
     where id = ${input.attachmentId}
       and parent_kind = ${input.parentKind}
       and parent_id = ${input.parentId}
       and ${workspacePredicate}
       and archived_at is null
     returning id, name
  `);
  return rows[0] ?? null;
}

/**
 * Caller helper: convert a `LinkAttachmentsRejected` into the canonical
 * 422 envelope `validation.failed` shape (path `['attachment_ids', i]`,
 * code `'invalid'`). The reason is surfaced as `detail.reason` for debugging
 * but the public contract is just the field path + code.
 */
export function linkRejectedFields(err: LinkAttachmentsRejected): {
  fields: ReadonlyArray<{ path: ReadonlyArray<string | number>; code: string }>;
  reason: string;
} {
  return {
    fields: [{ path: ['attachment_ids', err.index], code: 'invalid' }],
    reason: err.reason,
  };
}

/**
 * Resolve linked rows back to the canonical AttachmentRef shape used by the
 * `voc_description_edited` audit event detail. Storage URI is derived from
 * the canonical `storage_key` (no exposure to clients — audit only).
 */
export function toAttachmentRefForAudit(row: LinkedAttachmentRow): {
  id: string;
  name: string;
  size_bytes: number;
  mime_type: string;
  storage_uri: string;
} {
  return {
    id: row.id,
    name: row.name,
    size_bytes: row.size_bytes,
    mime_type: row.mime_type,
    // PLAN-22 C7b: audit replay shape carries `storage_uri`; map from the
    // canonical `storage_key` (post-C2 rename). Internal-only field.
    storage_uri: row.storage_key,
  };
}

export async function claimUnlinkedAttachment(client: pg.PoolClient, attachmentId: string) {
  return client.query(
    'UPDATE voc.voc_attachments SET archived_at = coalesce(archived_at, now()) WHERE id = $1',
    [attachmentId],
  );
}

export async function deleteClaimedUnlinkedAttachment(pool: pg.Pool, attachmentId: string) {
  return pool.query(
    `DELETE FROM voc.voc_attachments WHERE id = $1
        AND archived_at IS NOT NULL AND voc_id IS NULL AND comment_id IS NULL AND parent_id IS NULL`,
    [attachmentId],
  );
}

export async function markAttachmentBytesErased(pool: pg.Pool, attachmentId: string) {
  return pool.query(
    'UPDATE voc.voc_attachments SET bytes_erased_at = now() WHERE id = $1 AND bytes_erased_at IS NULL',
    [attachmentId],
  );
}
