// Read of the attachments linked to one non-VOC parent (#1451). The owning module has already judged that the actor
// may read the parent; this only lists, scoped to the workspace by the storage-key prefix (the table has no
// workspace_id column) and to active rows unless `includeArchived` (a reader that must show a cited file as gone). No
// storage key is returned.

import { type SQL, sql } from 'drizzle-orm';

import type { Db } from '../../db/client.js';
import type { Tx } from '../../db/tx.js';
import type { AttachmentParentKind } from './parent-kinds.js';
import type { UploadIntakeProfile } from './upload-part.js';

/** A linked file is deleted when its attachment row is archived. */
export const attachmentArchivedSql = (row: SQL) => sql`${row}.archived_at is not null`;

/** Latest link or archive instant of attachments owned by one non-VOC parent in the workspace. */
export const latestParentAttachmentActivitySql = (
  workspaceId: SQL,
  parentKind: Exclude<AttachmentParentKind, 'voc'>,
  parentId: SQL,
): SQL<Date | null> =>
  sql<Date | null>`(
    select max(greatest(att.linked_at, att.archived_at))
      from voc.voc_attachments att
     where att.parent_kind = ${parentKind}
       and att.parent_id = ${parentId}
       and att.storage_key like (${workspaceId}::text || '/%')
  )`;

export interface ParentAttachmentRow {
  id: string;
  name: string;
  sizeBytes: number;
  mimeType: string;
  uploadedByActorId: string;
  linkedAt: string;
  sha256: string | null;
  intakeProfile: UploadIntakeProfile;
  /** Always `false` without `includeArchived`. */
  archived: boolean;
}

export async function listAttachmentsByParent(
  db: Db | Tx,
  input: { workspaceId: string; parentKind: Exclude<AttachmentParentKind, 'voc'>; parentId: string; includeArchived?: boolean; attachmentIds?: readonly string[] },
): Promise<ParentAttachmentRow[]> {
  const res = await db.execute<{
    id: string;
    name: string;
    size_bytes: string | number;
    mime_type: string;
    uploaded_by_actor_id: string;
    linked_at: Date | string;
    sha256: string | null;
    intake_profile: UploadIntakeProfile;
    archived: boolean;
  }>(sql`
    select id, name, size_bytes, mime_type, uploaded_by_actor_id, linked_at, sha256, intake_profile,
           ${attachmentArchivedSql(sql`a`)} as archived
      from voc.voc_attachments a
     where parent_kind = ${input.parentKind}
       and parent_id = ${input.parentId}
       ${input.includeArchived ? sql`` : sql`and not (${attachmentArchivedSql(sql`a`)})`}
       ${input.attachmentIds ? sql`and id = any(${sql.param(input.attachmentIds)}::uuid[])` : sql``}
       and storage_key like ${`${input.workspaceId}/%`}
     order by linked_at asc, id asc
  `);
  return res.rows.map((r) => ({
    id: r.id,
    name: r.name,
    sizeBytes: typeof r.size_bytes === 'string' ? Number(r.size_bytes) : r.size_bytes,
    mimeType: r.mime_type,
    uploadedByActorId: r.uploaded_by_actor_id,
    linkedAt: (r.linked_at instanceof Date ? r.linked_at : new Date(r.linked_at)).toISOString(),
    sha256: r.sha256,
    intakeProfile: r.intake_profile,
    archived: r.archived,
  }));
}
