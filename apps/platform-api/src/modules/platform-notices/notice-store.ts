// Persistence of `platform.notices` and its delete tombstones `platform.notice_deletions`. Every statement is scoped
// to the session's workspace; the wall-clock `until` goes in and out as `YYYY-MM-DDTHH:mm:ss` (naive timestamp).

import { and, asc, desc, eq, gt, isNull, sql } from 'drizzle-orm';

import { noticeDeletions, notices } from '../../db/schema/platform.js';
import { type RowMove, moveRow, RowMoveError, type RowMoveResult } from '../../lib/tombstone/row-move.js';
import type { DrizzleTx, Tx } from '../../db/tx.js';
import { defined } from '../../test-support/defined.js';
import type { HomeNotice, Notice, NoticeDraft } from './types.js';
import { versionOf } from './types.js';

type Row = typeof notices.$inferSelect;
export type Tombstone = typeof noticeDeletions.$inferSelect;

const wire = (until: string) => until.replace(' ', 'T').slice(0, 19);

export function toNotice(row: Row): Notice {
  return {
    id: row.id,
    title: { ko: row.titleKo, en: row.titleEn },
    content: { ko: row.contentKo, en: row.contentEn },
    scopeId: row.scopeId,
    until: wire(row.until),
    version: versionOf(row.revision),
  };
}

export function toHomeNotice(row: Row): HomeNotice {
  return {
    id: row.id,
    title: { ko: row.titleKo, en: row.titleEn },
    scopeId: row.scopeId,
    until: wire(row.until),
  };
}

const columns = (draft: NoticeDraft) => ({
  titleKo: draft.title.ko,
  titleEn: draft.title.en,
  contentKo: draft.content.ko,
  contentEn: draft.content.en,
  scopeId: draft.scopeId,
  until: draft.until,
});

export async function insertNotice(
  tx: Tx,
  workspaceId: string,
  authorActorId: string,
  draft: NoticeDraft,
): Promise<Row> {
  const [row] = await tx
    .insert(notices)
    .values({ workspaceId, authorActorId, ...columns(draft) })
    .returning();
  return row as Row;
}

/**
 * The workspace's row under a row lock, so a concurrent update/delete waits for this transaction. A deleted notice
 * is not in `notices` any more, so an edit or a delete of it is «not found».
 */
export async function lockNotice(tx: Tx, workspaceId: string, id: string): Promise<Row | null> {
  const rows = await tx
    .select()
    .from(notices)
    .where(and(eq(notices.workspaceId, workspaceId), eq(notices.id, id)))
    .for('update')
    .limit(1);
  return rows[0] ?? null;
}

/**
 * The workspace's global tombstone under a row lock, for a restore. A stored site-targeted row is hidden from
 * management because this server knows no authoritative site grants (ADR-0098 §4), so its tombstone is «not found»
 * here too, before a version or a body can be revealed.
 */
export async function lockTombstone(tx: Tx, workspaceId: string, id: string): Promise<Tombstone | null> {
  const rows = await tx
    .select()
    .from(noticeDeletions)
    .where(
      and(
        eq(noticeDeletions.workspaceId, workspaceId),
        eq(noticeDeletions.id, id),
        isNull(noticeDeletions.scopeId),
      ),
    )
    .for('update')
    .limit(1);
  return rows[0] ?? null;
}

export async function updateNotice(tx: Tx, current: Row, draft: NoticeDraft): Promise<Row> {
  const [row] = await tx
    .update(notices)
    .set({ ...columns(draft), revision: current.revision + 1, updatedAt: sql`now()` })
    .where(and(eq(notices.workspaceId, current.workspaceId), eq(notices.id, current.id)))
    .returning();
  return row as Row;
}

/** Tombstone → live: the original creation instant returns with the row. */
const TO_LIVE: RowMove['columns'] = [
  [notices.id, noticeDeletions.id],
  [notices.workspaceId, noticeDeletions.workspaceId],
  [notices.authorActorId, noticeDeletions.authorActorId],
  [notices.titleKo, noticeDeletions.titleKo],
  [notices.titleEn, noticeDeletions.titleEn],
  [notices.contentKo, noticeDeletions.contentKo],
  [notices.contentEn, noticeDeletions.contentEn],
  [notices.scopeId, noticeDeletions.scopeId],
  [notices.until, noticeDeletions.until],
  [notices.createdAt, noticeDeletions.createdAt],
  [notices.revision, noticeDeletions.revision],
];

/**
 * A delete (#3764): in this transaction the row moves into the tombstone table with the revision an edit would have
 * produced, and leaves `notices`. `occupied`: a tombstone with this id already exists (a seeded or imported row);
 * nothing changed.
 */
export async function deleteNotice(
  tx: DrizzleTx,
  current: Row,
  deletedBy: string,
): Promise<RowMoveResult> {
  // The tombstone requires deletion metadata with no matching columns on the live row.
  const { rows: [result] } = await tx.execute(sql`
    with candidate as (
      select 1 from platform.notices where id = ${current.id} and workspace_id = ${current.workspaceId}
    ), occupant as (
      select 1 from platform.notice_deletions where id = ${current.id}
    ), moved as (
      delete from platform.notices where id = ${current.id} and workspace_id = ${current.workspaceId}
        and not exists (select 1 from occupant)
      returning *
    ), ins as (
      insert into platform.notice_deletions (
        id, workspace_id, author_actor_id, title_ko, title_en, content_ko, content_en, scope_id, until,
        created_at, revision, updated_at, deleted_at, deleted_by
      )
      select id, workspace_id, author_actor_id, title_ko, title_en, content_ko, content_en, scope_id, until,
        created_at, revision + 1, now(), now(), ${deletedBy}::uuid
      from moved returning *
    )
    select exists (select 1 from candidate) as source_present,
      exists (select 1 from occupant) as occupied,
      (select count(*)::int from moved) as deleted_count,
      (select count(*)::int from ins) as inserted_count,
      ins.*
    from (values (1)) as tally(n) left join ins on true
  `);
  const { source_present, occupied, deleted_count, inserted_count, ...row } = defined(result, 'notice delete counts');
  if (deleted_count !== inserted_count) {
    throw new RowMoveError('incomplete', `removed ${deleted_count} rows, inserted ${inserted_count}`);
  }
  if (inserted_count === 1) return { kind: 'moved', row };
  if (!source_present) return { kind: 'missing' };
  if (occupied) return { kind: 'occupied' };
  throw new RowMoveError('incomplete', 'removed 0 rows, expected 1');
}

/** Undoes a delete: the row returns to `notices` with the same id and one more revision, and the tombstone is removed. */
export async function restoreNotice(
  tx: DrizzleTx,
  current: Pick<Tombstone, 'workspaceId' | 'id'>,
): Promise<RowMoveResult> {
  const moved = await moveRow(tx, {
    from: noticeDeletions,
    to: notices,
    columns: TO_LIVE,
    key: current.id,
    where: sql`${eq(noticeDeletions.workspaceId, current.workspaceId)} and ${eq(noticeDeletions.id, current.id)}`,
  });
  if (moved.kind !== 'moved') return moved;

  const [updated] = await tx.update(notices)
    .set({ revision: sql`${notices.revision} + 1` })
    .where(and(eq(notices.workspaceId, current.workspaceId), eq(notices.id, current.id)))
    .returning({ revision: notices.revision });
  if (updated === undefined) throw new RowMoveError('incomplete', 'restored notice revision was not updated');
  return { kind: 'moved', row: { ...moved.row, revision: updated.revision } };
}

/**
 * The management list, expired notices included. Only global notices are listed: a site-targeted row
 * is listed only for a session granted that site, and this server knows no authoritative site grants.
 */
export async function listGlobalNotices(tx: Tx, workspaceId: string): Promise<Notice[]> {
  const rows = await tx
    .select()
    .from(notices)
    .where(and(eq(notices.workspaceId, workspaceId), isNull(notices.scopeId)))
    .orderBy(desc(notices.updatedAt), asc(notices.id));
  return rows.map(toNotice);
}

/**
 * Unexpired notices for the Home banner: exactly this target (a null target selects the global
 * notices), `until` strictly after `nowWallClock`. Deterministic order.
 */
export async function listHomeNotices(
  tx: Tx,
  workspaceId: string,
  targetScopeId: string | null,
  nowWallClock: string,
): Promise<HomeNotice[]> {
  const rows = await tx
    .select()
    .from(notices)
    .where(
      and(
        eq(notices.workspaceId, workspaceId),
        targetScopeId === null ? isNull(notices.scopeId) : eq(notices.scopeId, targetScopeId),
        gt(notices.until, nowWallClock),
      ),
    )
    .orderBy(asc(notices.until), asc(notices.id));
  return rows.map(toHomeNotice);
}
