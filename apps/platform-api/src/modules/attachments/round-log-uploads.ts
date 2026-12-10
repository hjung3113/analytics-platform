import {
  applyRoundLogTotals, LOG_ARCHIVE_MAX_BYTES, roundLogUpload, type LogArchiveEntry, type RoundLogInspectRow,
} from '@ap/contract-schemas/log-archive-inspector';
import { sql } from 'drizzle-orm';

import type { Tx } from '../../db/tx.js';
import type { UploadAttachmentActor } from './service.js';

type Candidate = {
  id: string;
  name: string | null;
  size_bytes: string | number | null;
  sha256: string | null;
  archive_entries: LogArchiveEntry[] | null;
  intake_profile: string | null;
  linked: boolean;
  owned: boolean;
};

export async function readRoundLogUploads(
  db: Pick<Tx, 'execute'>,
  actor: UploadAttachmentActor,
  ids: string[],
  options?: { lock: 'for-open' },
): Promise<RoundLogInspectRow[]> {
  const workspace = `${actor.workspace_id}/%`;
  // Materialize the sorted locks before checking row state or the wall clock. Other uploaders' rows
  // supply only a refusal code, and their rows are never locked or used to build a manifest.
  // The cutoff aggregate consumes the full lock query before taking the clock reading.
  const { rows } = await db.execute<Candidate>(sql`
    with owned as materialized (
      select id, name, size_bytes, sha256, archive_entries, intake_profile, created_at, archived_at, parent_kind,
             (voc_id is not null or comment_id is not null or parent_kind is not null or parent_id is not null) as linked
      from voc.voc_attachments
      where id = any(${sql.param(ids)}::uuid[])
        and storage_key like ${workspace} and uploaded_by_actor_id = ${actor.actor_id}
      ${options?.lock === 'for-open' ? sql`order by id for no key update` : sql``}
    ), cutoff as materialized (
      select clock_timestamp() - interval '24 hours' as oldest
      from owned having count(*) >= 0
    )
    select id, name, size_bytes, sha256, archive_entries, intake_profile, linked, true as owned
    from owned
    where archived_at is null and (parent_kind is not null or created_at > (select oldest from cutoff))
    union all
    select id, null, null, null, null, null, false, false
    from voc.voc_attachments
    where id = any(${sql.param(ids)}::uuid[])
      and storage_key like ${workspace} and uploaded_by_actor_id <> ${actor.actor_id}
      and archived_at is null and (parent_kind is not null or created_at > (select oldest from cutoff))
  `);
  const byId = new Map(rows.map(row => [row.id, row]));
  return applyRoundLogTotals(ids.map((id, index): RoundLogInspectRow => {
    const row = byId.get(id);
    const refuse = (code: string): RoundLogInspectRow => ({
      attachmentId: id, ok: false, fileName: null, archiveSha256: null, entries: [], totals: null,
      error: { path: ['attachmentIds', String(index)], code },
    });
    if (!row) return refuse('not_found');
    if (!row.owned) return refuse('forbidden');
    if (row.linked) return refuse('not_unlinked');
    if (row.intake_profile !== 'log-archive') return refuse('wrong_profile');
    if (!row.archive_entries || !row.sha256 || row.name === null) return refuse('not_found');
    const size = Number(row.size_bytes);
    if (size > LOG_ARCHIVE_MAX_BYTES) return refuse('too_large');
    return { ...roundLogUpload(id, row.name, row.sha256, size, row.archive_entries), ok: true, error: null };
  }));
}
