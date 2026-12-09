// #3764 fix round 3: the shared tombstone row move (`lib/tombstone/row-move.ts`) against a real Postgres (throwaway
// DB only). The move copies the persisted row inside PostgreSQL, so `created_at` keeps its microseconds (C11), and a
// destination row that already holds the id is answered as `occupied` with nothing changed (C9). The notice tables
// stand in for any live/tombstone pair; the later restore users (saved view, validation and permission requests)
// pass their own column lists. Fix round 4 (C12–C14): open transactions only, one bound row, `missing` beside
// `occupied`, column ownership and quoted identifiers.

import { eq } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { type PgColumn, pgSchema, text, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDb, type Db, type DbHandle } from '../../../db/client.js';
import { noticeDeletions, notices } from '../../../db/schema/platform.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { defined } from '../../../test-support/defined.js';
import { moveRow, type RowMove } from '../row-move.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);

type Pair = readonly [PgColumn, PgColumn | SQL];
const TO_TOMBSTONE: ReadonlyArray<Pair> = [
  [noticeDeletions.id, notices.id],
  [noticeDeletions.workspaceId, notices.workspaceId],
  [noticeDeletions.authorActorId, notices.authorActorId],
  [noticeDeletions.titleKo, notices.titleKo],
  [noticeDeletions.titleEn, notices.titleEn],
  [noticeDeletions.contentKo, notices.contentKo],
  [noticeDeletions.contentEn, notices.contentEn],
  [noticeDeletions.scopeId, notices.scopeId],
  [noticeDeletions.until, notices.until],
  [noticeDeletions.createdAt, notices.createdAt],
  [noticeDeletions.revision, notices.revision],
  [noticeDeletions.updatedAt, sql`now()`],
  [noticeDeletions.deletedAt, sql`now()`],
  [noticeDeletions.deletedBy, notices.authorActorId],
];
const TO_LIVE: ReadonlyArray<Pair> = [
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
  [notices.updatedAt, noticeDeletions.updatedAt],
];
const OUT: Pick<RowMove, 'from' | 'to' | 'columns'> = { from: notices, to: noticeDeletions, columns: TO_TOMBSTONE };
const BACK: Pick<RowMove, 'from' | 'to' | 'columns'> = { from: noticeDeletions, to: notices, columns: TO_LIVE };
type Table = 'notices' | 'notice_deletions';
/** `created_at` as PostgreSQL prints it in JSON: every stored digit, not what a JavaScript `Date` keeps (`.123000`). */
const CREATED_AT = '2026-01-02T03:04:05.123456+00:00';

describe.skipIf(!runIntegration)('lib/tombstone row move (#3764)', () => {
  let db: DbHandle;
  let migrate: DbHandle;
  let actorId: string;

  const seedLive = async (title: string, id: string | null = null) =>
    (
      await migrate.pool.query(
        `insert into platform.notices (id, workspace_id, author_actor_id, title_ko, title_en, content_ko, content_en, until, created_at)
         values ($1, $2, $3, $4, $4, 'c', 'c', '2099-01-01 00:00:00', $5) returning id`,
        [id ?? randomUUID(), WORKSPACE_ID, actorId, title, CREATED_AT],
      )
    ).rows[0].id as string;
  const seedTombstone = (title: string, id: string) =>
    migrate.pool.query(
      `insert into platform.notice_deletions
         (id, workspace_id, author_actor_id, title_ko, title_en, content_ko, content_en, until, created_at, deleted_at, deleted_by)
         values ($1, $2, $3, $4, $4, 'c', 'c', '2099-01-01 00:00:00', $5, now(), $3)`,
      [id, WORKSPACE_ID, actorId, title, CREATED_AT],
    );
  /** The stored row as text without `updated_at`, which each move stamps anew. */
  const stripUpdatedAt = (text: string | undefined) => text?.replace(/,\s*"updated_at":\s*"[^"]*"/, '');

  /** The whole stored row as text, for an exact before/after comparison. */
  const row = async (table: Table, id: string) =>
    (
      await migrate.pool.query(`select to_jsonb(t)::text as t from platform.${table} t where id = $1`, [id])
    ).rows[0]?.t as string | undefined;

  beforeAll(async () => {
    db = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    actorId = (
      await insertActorRow(migrate, {
        workspaceId: WORKSPACE_ID,
        externalId: `it-row-move-${Date.now()}`,
        displayName: 'Row move',
        roleLevel: 'admin',
      })
    ).id;
  });
  afterAll(async () => {
    await migrate.pool.query(
      'delete from platform.notice_deletions where author_actor_id = $1 or deleted_by = $1',
      [actorId],
    );
    await migrate.pool.query('delete from platform.notices where author_actor_id = $1', [actorId]);
    await migrate.pool.query('delete from core.actors where id = $1', [actorId]);
    await db.close();
    await migrate.close();
  });

  it('copies the persisted row inside PostgreSQL: created_at keeps its microseconds across the move out and back', async () => {
    const id = await seedLive('moving');
    const original = await row('notices', id);
    expect(original).toContain(`"created_at": "${CREATED_AT}"`);

    const deleted = await db.db.transaction(tx => moveRow(tx, { ...OUT, where: eq(notices.id, id) }));
    expect(deleted.kind).toBe('moved');
    expect(await row('notices', id)).toBeUndefined();
    expect(await row('notice_deletions', id)).toContain(`"created_at": "${CREATED_AT}"`);

    const restored = await db.db.transaction(tx => moveRow(tx, { ...BACK, where: eq(noticeDeletions.id, id) }));
    expect(restored.kind).toBe('moved');
    expect(await row('notice_deletions', id)).toBeUndefined();
    // Exactly the row stored before the first move: the original creation instant, title, author and target.
    expect(stripUpdatedAt(await row('notices', id))).toBe(stripUpdatedAt(original));
  });

  it.each([
    ['restore', 'notice_deletions', 'notices', BACK],
    ['delete', 'notices', 'notice_deletions', OUT],
  ] as const)(
    '%s is occupied when the destination already holds the id: both rows stay exactly as they were',
    async (_direction, fromTable, toTable, move) => {
      const id = await seedLive('moving');
      if (move === BACK) await db.db.transaction(tx => moveRow(tx, { ...OUT, where: eq(notices.id, id) }));
      const seedOccupant = move === BACK ? seedLive : seedTombstone;
      await seedOccupant('occupant', id);
      const before = [await row(fromTable, id), await row(toTable, id)];

      const result = await db.db.transaction(async tx => {
        const moved = await moveRow(tx, {
          ...move,
          where: eq(fromTable === 'notices' ? notices.id : noticeDeletions.id, id),
        });
        return moved;
      });

      expect(result).toEqual({ kind: 'occupied' });
      expect([await row(fromTable, id), await row(toTable, id)]).toEqual(before);
    },
  );

  // C12: the helper takes only an open transaction's client; a pool-backed `Db` (whose statements commit one by
  // one, so a failed removal would leave the copy behind) does not compile.
  it('refuses a pool-backed handle at compile time', () => {
    const pool: Db = null as unknown as Db;
    // @ts-expect-error — a pool handle is not a transaction: `moveRow` would commit the copy before the removal
    () => moveRow(pool, { ...OUT, where: sql`false` });
  });

  it('rolls the copy back when the removal fails: neither table keeps a trace of the move (C12)', async () => {
    const id = await seedLive('refused');
    const original = await row('notices', id);
    // A deferred constraint trigger raises when the transaction tries to commit, after both statements ran.
    await migrate.pool.query(
      `create function platform.row_move_refuse_delete() returns trigger language plpgsql as 'begin raise exception ''row_move_refuse_delete''; end';
       create constraint trigger row_move_refuse_delete after delete on platform.notices
       deferrable initially deferred for each row execute function platform.row_move_refuse_delete()`,
    );
    try {
      await expect(
        db.db.transaction(tx => moveRow(tx, { ...OUT, where: eq(notices.id, id) })),
      ).rejects.toThrow('row_move_refuse_delete');
    } finally {
      await migrate.pool.query(
        'drop trigger row_move_refuse_delete on platform.notices; drop function platform.row_move_refuse_delete()',
      );
    }
    expect(await row('notices', id)).toBe(original);
    expect(await row('notice_deletions', id)).toBeUndefined();
  });

  it('moves exactly one row: a predicate naming two rows is refused and changes nothing', async () => {
    const title = `two ${randomUUID()}`;
    const ids = [await seedLive(title), await seedLive(title)];
    const before = await Promise.all(ids.map(id => row('notices', id)));
    await expect(
      db.db.transaction(tx => moveRow(tx, { ...OUT, where: eq(notices.titleKo, title) })),
    ).rejects.toThrow('rows, expected 1');
    expect(await Promise.all(ids.map(id => row('notices', id)))).toEqual(before);
    expect(await Promise.all(ids.map(id => row('notice_deletions', id)))).toEqual([undefined, undefined]);
  });

  it('is missing, not occupied, when the source holds no such row: nothing reaches the destination (C13)', async () => {
    const id = randomUUID();
    expect(await db.db.transaction(tx => moveRow(tx, { ...OUT, where: eq(notices.id, id) }))).toEqual({
      kind: 'missing',
    });
    expect(await row('notice_deletions', id)).toBeUndefined();
  });

  it('refuses a source column that belongs to another table, before anything moves (C14)', async () => {
    const id = await seedLive('foreign');
    const original = await row('notices', id);
    // `noticeDeletions.id` has the same physical name (`id`) as `notices.id`: a name match is not ownership.
    const foreign = OUT.columns.map(([to], i) =>
      i === 0 ? ([to, noticeDeletions.id] as Pair) : ([to, defined(OUT.columns[i], 'column pair')[1]] as Pair),
    );
    await expect(
      db.db.transaction(tx => moveRow(tx, { ...OUT, columns: foreign, where: eq(notices.id, id) })),
    ).rejects.toThrow(/source column platform.notice_deletions.id does not belong/);
    expect(await row('notices', id)).toBe(original);
    expect(await row('notice_deletions', id)).toBeUndefined();
  });

  it('refuses a destination column that belongs to another table or is listed twice (C14)', async () => {
    const id = await seedLive('dup');
    // `notices.id`: the wrong table under the same physical name.
    await expect(
      db.db.transaction(tx =>
        moveRow(tx, {
          ...OUT,
          columns: [[notices.id as unknown as PgColumn, notices.id], ...OUT.columns.slice(1)],
          where: eq(notices.id, id),
        }),
      ),
    ).rejects.toThrow(/destination column platform.notices.id does not belong/);
    await expect(
      db.db.transaction(tx =>
        moveRow(tx, { ...OUT, columns: [defined(OUT.columns[0], 'first column pair'), ...OUT.columns], where: eq(notices.id, id) }),
      ),
    ).rejects.toThrow(/destination column .*id/);
    expect(await row('notice_deletions', id)).toBeUndefined();
  });

  it('quotes a table and column name holding a quote, and does not report another unique constraint as occupied (C14, C13)', async () => {
    const platformSchema = pgSchema('platform');
    const odd = platformSchema.table('odd"moves', { key: uuid('a"b').primaryKey(), plain: text('plain') });
    const oddCopy = platformSchema.table('odd"moves_copy', { key: uuid('a"b').primaryKey(), plain: text('plain').notNull() });
    await migrate.pool.query(
      `create table platform."odd""moves" ("a""b" uuid primary key, plain text);
       create table platform."odd""moves_copy" ("a""b" uuid primary key, plain text not null, unique (plain));
       grant select, insert, update, delete on platform."odd""moves", platform."odd""moves_copy" to platform_app`,
    );
    try {
      const id = randomUUID();
      await migrate.pool.query(`insert into platform."odd""moves" values ($1, 'same')`, [id]);
      await migrate.pool.query(`insert into platform."odd""moves_copy" values ($1, 'same')`, [randomUUID()]);
      const columns: ReadonlyArray<Pair> = [
        [oddCopy.key, odd.key],
        [oddCopy.plain, odd.plain],
      ];
      const move = { from: odd, to: oddCopy, columns };
      // The conflict target is the destination's primary key only: its other unique constraint is a database error.
      await expect(
        db.db.transaction(tx => moveRow(tx, { ...move, where: sql.raw(`"odd""moves"."a""b" = '${id}'`) })),
      ).rejects.toThrow(/duplicate key value/);
      await migrate.pool.query(`update platform."odd""moves" set plain = 'own' where "a""b" = $1`, [id]);
      expect(
        await db.db.transaction(tx => moveRow(tx, { ...move, where: sql.raw(`"odd""moves"."a""b" = '${id}'`) })),
      ).toEqual({ kind: 'moved', row: { 'a"b': id, plain: 'own' } });
      expect(
        await db.db.transaction(tx => moveRow(tx, { ...move, where: sql.raw(`"odd""moves"."a""b" = '${id}'`) })),
      ).toEqual({ kind: 'missing' });
    } finally {
      await migrate.pool.query('drop table platform."odd""moves_copy", platform."odd""moves"');
    }
  });
});
