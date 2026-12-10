import {
  LOG_ARCHIVE_MAX_BYTES, roundLogBudgetCutoff, roundLogRefusal, roundLogUpload, type LogArchiveEntry, type RoundLogInspectRow,
} from '@ap/contract-schemas/log-archive-inspector';
import { sql } from 'drizzle-orm';

import type { Tx } from '../../db/tx.js';
import type { UploadAttachmentActor } from './service.js';

type Candidate = {
  id: string;
  name: string | null;
  size_bytes: string | number | null;
  sha256: string | null;
  files: number | null;
  inflated_bytes: string | null;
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
    select id, name, size_bytes, sha256,
           jsonb_array_length(archive_entries) as files,
           case when not linked and size_bytes <= ${LOG_ARCHIVE_MAX_BYTES} then coalesce(
             (select sum((entry->>'inflatedBytes')::bigint) from jsonb_array_elements(archive_entries) as entries(entry)), 0
           ) end as inflated_bytes,
           intake_profile, linked, true as owned
    from owned
    where archived_at is null and (parent_kind is not null or created_at > (select oldest from cutoff))
    union all
    select id, null, null, null, null, null, null, false, false
    from voc.voc_attachments
    where id = any(${sql.param(ids)}::uuid[])
      and storage_key like ${workspace} and uploaded_by_actor_id <> ${actor.actor_id}
      and archived_at is null and (parent_kind is not null or created_at > (select oldest from cutoff))
  `);
  const byId = new Map(rows.map(row => [row.id, row]));
  const candidates = ids.map((id, index) => {
    const row = byId.get(id);
    const refuse = (code: string) => roundLogRefusal(id, index, code);
    if (!row) return refuse('not_found');
    if (!row.owned) return refuse('forbidden');
    if (row.linked) return refuse('not_unlinked');
    if (row.intake_profile !== 'log-archive') return refuse('wrong_profile');
    if (row.files === null || !row.sha256 || row.name === null) return refuse('not_found');
    const bytes = Number(row.size_bytes);
    if (bytes > LOG_ARCHIVE_MAX_BYTES) return refuse('too_large');
    return {
      ok: true as const, attachmentId: id, fileName: row.name, archiveSha256: row.sha256,
      totals: { files: row.files, bytes, inflatedBytes: Number(row.inflated_bytes) },
    };
  });

  const cutoff = roundLogBudgetCutoff(candidates.map(row => row.totals));
  const acceptedIds = candidates.slice(0, cutoff).flatMap(row => row.ok ? [row.attachmentId] : []);
  // The prefix was budgeted before transferring JSON. Open still holds the original locks and
  // inspect can use the same immutable manifests, unless a concurrent purge removed the row.
  const manifests = new Map<string, LogArchiveEntry[]>();
  if (acceptedIds.length) {
    const { rows } = await db.execute<{ id: string; archive_entries: LogArchiveEntry[] }>(sql`
      select id, archive_entries
      from voc.voc_attachments
      where id = any(${sql.param(acceptedIds)}::uuid[])
        and storage_key like ${workspace} and uploaded_by_actor_id = ${actor.actor_id}
    `);
    for (const row of rows) manifests.set(row.id, row.archive_entries);
  }
  return candidates.map((row, index): RoundLogInspectRow => {
    if (index >= cutoff) return roundLogRefusal(row.attachmentId, index, 'log_total_too_large');
    if (!row.ok) return row;
    const entries = manifests.get(row.attachmentId);
    if (!entries) return roundLogRefusal(row.attachmentId, index, 'not_found');
    return { ...roundLogUpload(row.attachmentId, row.fileName, row.archiveSha256, row.totals, entries), ok: true, error: null };
  });
}
