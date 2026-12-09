// #3764 fix round 3: the shared tombstone row move (`lib/tombstone/row-move.ts`) against a real Postgres (throwaway
// DB only). The move copies the persisted row inside PostgreSQL, so `created_at` keeps its microseconds (C11), and a
// destination row that already holds the id is answered as `occupied` with nothing changed (C9). The notice tables
// stand in for any live/tombstone pair; the later restore users (saved view, validation and permission requests)
// pass their own column lists. Fix round 4 (C12–C14): open transactions only, `missing` beside `occupied`, column
// ownership and quoted identifiers. Fix round 5 (C12): the source primary key is explicit, the scope names one row
// or the move is refused. Fix round 6: removal and copy share one statement, including when calls overlap.

import { eq } from 'drizzle-orm';
import { integer, type PgColumn, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createDb, type Db, type DbHandle } from '../../../db/client.js';
import { notices } from '../../../db/schema/platform.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { defined } from '../../../test-support/defined.js';
import { moveRow, type RowMove } from '../row-move.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);

type Pair = RowMove['columns'][number];
// The generic copy has no notice-specific deletion metadata. Give it a fixture with the same columns as the live table.
const tombstones = pgSchema('platform').table('row_move_tombstones', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id'),
  authorActorId: uuid('author_actor_id'),
  titleKo: text('title_ko'),
  titleEn: text('title_en'),
  contentKo: text('content_ko'),
  contentEn: text('content_en'),
  scopeId: text('scope_id'),
  until: timestamp('until'),
  createdAt: timestamp('created_at', { withTimezone: true }),
  revision: integer('revision'),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
});
const TO_TOMBSTONE: RowMove['columns'] = [
  [tombstones.id, notices.id],
  [tombstones.workspaceId, notices.workspaceId],
  [tombstones.authorActorId, notices.authorActorId],
  [tombstones.titleKo, notices.titleKo],
  [tombstones.titleEn, notices.titleEn],
  [tombstones.contentKo, notices.contentKo],
  [tombstones.contentEn, notices.contentEn],
  [tombstones.scopeId, notices.scopeId],
  [tombstones.until, notices.until],
  [tombstones.createdAt, notices.createdAt],
  [tombstones.revision, notices.revision],
  [tombstones.updatedAt, notices.updatedAt],
];
const TO_LIVE: RowMove['columns'] = TO_TOMBSTONE.map(([to, from]) => [from, to]);
const OUT: Pick<RowMove, 'from' | 'to' | 'columns'> = { from: notices, to: tombstones, columns: TO_TOMBSTONE };
const BACK: Pick<RowMove, 'from' | 'to' | 'columns'> = { from: tombstones, to: notices, columns: TO_LIVE };
type Table = 'notices' | 'row_move_tombstones';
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
      `insert into platform.row_move_tombstones
         (id, workspace_id, author_actor_id, title_ko, title_en, content_ko, content_en, until, created_at)
         values ($1, $2, $3, $4, $4, 'c', 'c', '2099-01-01 00:00:00', $5)`,
      [id, WORKSPACE_ID, actorId, title, CREATED_AT],
    );
  /** Compare the original notice fields independently of the update timestamp. */
  const stripUpdatedAt = (text: string | undefined) => text?.replace(/,\s*"updated_at":\s*"[^"]*"/, '');

  /** The whole stored row as text, for an exact before/after comparison. */
  const row = async (table: Table, id: string) =>
    (
      await migrate.pool.query(`select to_jsonb(t)::text as t from platform.${table} t where id = $1`, [id])
    ).rows[0]?.t as string | undefined;

  const waitForBlockedTransaction = async (pid: unknown) => {
    await vi.waitFor(async () => {
      const blocked = await migrate.pool.query(
        'select 1 from pg_stat_activity where datname = current_database() and $1::int = any(pg_blocking_pids(pid))',
        [pid],
      );
      expect(blocked.rowCount).toBe(1);
    }, { timeout: 3_000 });
  };

  beforeAll(async () => {
    db = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    await migrate.pool.query(
      `create table platform.row_move_tombstones (like platform.notices including all);
       grant select, insert, update, delete on platform.row_move_tombstones to platform_app`,
    );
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
    await migrate.pool.query('drop table platform.row_move_tombstones');
    await migrate.pool.query('delete from platform.notices where author_actor_id = $1', [actorId]);
    await migrate.pool.query('delete from core.actors where id = $1', [actorId]);
    await db.close();
    await migrate.close();
  });

  it('copies the persisted row inside PostgreSQL: created_at keeps its microseconds across the move out and back', async () => {
    const id = await seedLive('moving');
    const original = await row('notices', id);
    expect(original).toContain(`"created_at": "${CREATED_AT}"`);

    const deleted = await db.db.transaction(tx => moveRow(tx, { ...OUT, key: id, where: eq(notices.id, id) }));
    expect(deleted.kind).toBe('moved');
    expect(await row('notices', id)).toBeUndefined();
    expect(await row('row_move_tombstones', id)).toContain(`"created_at": "${CREATED_AT}"`);

    const restored = await db.db.transaction(tx => moveRow(tx, { ...BACK, key: id, where: eq(tombstones.id, id) }));
    expect(restored.kind).toBe('moved');
    expect(await row('row_move_tombstones', id)).toBeUndefined();
    // Exactly the row stored before the first move: the original creation instant, title, author and target.
    expect(stripUpdatedAt(await row('notices', id))).toBe(stripUpdatedAt(original));
  });

  it.each([
    ['restore', 'row_move_tombstones', 'notices', BACK],
    ['delete', 'notices', 'row_move_tombstones', OUT],
  ] as const)(
    '%s is occupied when the destination already holds the id: both rows stay exactly as they were',
    async (_direction, fromTable, toTable, move) => {
      const id = await seedLive('moving');
      if (move === BACK) await db.db.transaction(tx => moveRow(tx, { ...OUT, key: id, where: eq(notices.id, id) }));
      const seedOccupant = move === BACK ? seedLive : seedTombstone;
      await seedOccupant('occupant', id);
      const before = [await row(fromTable, id), await row(toTable, id)];

      const result = await db.db.transaction(async tx => {
        const moved = await moveRow(tx, {
          ...move,
          key: id,
          where: eq(fromTable === 'notices' ? notices.id : tombstones.id, id),
        });
        return moved;
      });

      expect(result).toEqual({ kind: 'occupied' });
      expect([await row(fromTable, id), await row(toTable, id)]).toEqual(before);
    },
  );

  // C16: valid move options leave the pool-backed handle as the only expected type error.
  it('refuses a pool-backed handle at compile time', () => {
    const pool: Db = null as unknown as Db;
    // @ts-expect-error — a pool handle is not an open transaction
    () => moveRow(pool, { ...OUT, key: randomUUID(), where: sql`false` });
  });

  it('rolls the copy back when the removal fails: neither table keeps a trace of the move (C12)', async () => {
    const id = await seedLive('refused');
    const original = await row('notices', id);
    // A deferred constraint trigger raises at commit, after the move statement ran.
    await migrate.pool.query(
      `create function platform.row_move_refuse_delete() returns trigger language plpgsql as 'begin raise exception ''row_move_refuse_delete''; end';
       create constraint trigger row_move_refuse_delete after delete on platform.notices
       deferrable initially deferred for each row execute function platform.row_move_refuse_delete()`,
    );
    try {
      await expect(
        db.db.transaction(tx => moveRow(tx, { ...OUT, key: id, where: eq(notices.id, id) })),
      ).rejects.toThrow('row_move_refuse_delete');
    } finally {
      await migrate.pool.query(
        'drop trigger row_move_refuse_delete on platform.notices; drop function platform.row_move_refuse_delete()',
      );
    }
    expect(await row('notices', id)).toBe(original);
    expect(await row('row_move_tombstones', id)).toBeUndefined();
  });

  it('rolls back the source deletion when a destination trigger suppresses the insert (C17)', async () => {
    const id = await seedLive('insert suppressed');
    const original = await row('notices', id);
    await migrate.pool.query(
      `create function platform.row_move_skip_insert() returns trigger language plpgsql as 'begin return null; end';
       create trigger row_move_skip_insert before insert on platform.row_move_tombstones
       for each row execute function platform.row_move_skip_insert()`,
    );
    try {
      await expect(
        db.db.transaction(tx => moveRow(tx, { ...OUT, key: id, where: eq(notices.id, id) })),
      ).rejects.toMatchObject({ code: 'incomplete' });
      expect(await row('notices', id)).toBe(original);
      expect(await row('row_move_tombstones', id)).toBeUndefined();
    } finally {
      await migrate.pool.query(
        'drop trigger row_move_skip_insert on platform.row_move_tombstones; drop function platform.row_move_skip_insert()',
      );
    }
  });

  it('moves exactly one row: a predicate naming two rows is refused and changes nothing', async () => {
    const title = `two ${randomUUID()}`;
    const ids = [await seedLive(title), await seedLive(title)];
    const before = await Promise.all(ids.map(id => row('notices', id)));
    await expect(
      db.db.transaction(tx => moveRow(tx, { ...OUT, key: defined(ids[0], 'first id'), where: eq(notices.titleKo, title) })),
    ).rejects.toThrow('rows, expected 1');
    expect(await Promise.all(ids.map(id => row('notices', id)))).toEqual(before);
    expect(await Promise.all(ids.map(id => row('row_move_tombstones', id)))).toEqual([undefined, undefined]);
  });

  it('moves exactly one row: two matches and a destination that already holds the keyed one are refused (C12)', async () => {
    const title = `two occupied ${randomUUID()}`;
    const ids = [await seedLive(title), await seedLive(title)];
    await seedTombstone('occupant', defined(ids[0], 'first id'));
    const before = await Promise.all(ids.map(id => row('notices', id)));
    const occupant = await row('row_move_tombstones', defined(ids[0], 'first id'));

    // The collision must not hide the second match: without the one-row rule the copy skips the keyed row, takes
    // the other one and the move answers `moved`.
    const moved = await db.db.transaction(tx =>
      moveRow(tx, { ...OUT, key: defined(ids[0], 'first id'), where: eq(notices.titleKo, title) }).catch(
        (error: unknown) => error,
      ),
    );
    expect(moved).toBeInstanceOf(Error);
    expect(moved).toMatchObject({ code: 'ambiguous' });
    expect(await Promise.all(ids.map(id => row('notices', id)))).toEqual(before);
    expect(await Promise.all(ids.map(id => row('row_move_tombstones', id)))).toEqual([occupant, undefined]);
  });

  it('rolls the copy back when the removal fails and the caller catches the error inside its transaction (C12)', async () => {
    const id = await seedLive('swallowed');
    const original = await row('notices', id);
    // A `before delete` trigger that returns null skips the row. The INSERT receives no row, and the helper
    // reports an incomplete move without aborting the transaction. The caller catches the refusal and commits.
    await migrate.pool.query(
      `create function platform.row_move_skip_delete() returns trigger language plpgsql as 'begin return null; end';
       create trigger row_move_skip_delete before delete on platform.notices
       for each row execute function platform.row_move_skip_delete()`,
    );
    try {
      const answer = await db.db.transaction(async tx => {
        try {
          await moveRow(tx, { ...OUT, key: id, where: eq(notices.id, id) });
          return 'moved';
        } catch (error) {
          return error;
        }
      });
      expect(answer).toMatchObject({ message: 'row move: removed 0 rows, expected 1', code: 'incomplete' });
    } finally {
      await migrate.pool.query(
        'drop trigger row_move_skip_delete on platform.notices; drop function platform.row_move_skip_delete()',
      );
    }
    expect(await row('notices', id)).toBe(original);
    expect(await row('row_move_tombstones', id)).toBeUndefined();
  });

  it('commits a successful move when an overlapping sibling on the same transaction is refused (C12)', async () => {
    const kept = await seedLive(`kept ${randomUUID()}`);
    const moved = await seedLive('successful sibling');
    const keptBefore = await row('notices', kept);
    await migrate.pool.query(
      `create function platform.row_move_skip_sibling() returns trigger language plpgsql as $$
         begin
           if old.title_ko like 'kept %' then return null; end if;
           return old;
         end $$;
       create trigger row_move_skip_sibling before delete on platform.notices
       for each row execute function platform.row_move_skip_sibling()`,
    );
    try {
      const [success, refused] = await db.db.transaction(async tx => {
        await tx.execute(sql`select id from platform.notices where id in (${moved}, ${kept}) for update`);
        return Promise.allSettled([
          moveRow(tx, { ...OUT, key: moved, where: eq(notices.id, moved) }),
          moveRow(tx, { ...OUT, key: kept, where: eq(notices.id, kept) }),
        ]);
      });
      expect(success).toMatchObject({ status: 'fulfilled', value: { kind: 'moved' } });
      expect(refused).toMatchObject({ status: 'rejected', reason: { code: 'incomplete' } });
      expect(await row('notices', moved)).toBeUndefined();
      expect(await row('row_move_tombstones', moved)).toContain('successful sibling');
      expect(await row('notices', kept)).toBe(keptBefore);
      expect(await row('row_move_tombstones', kept)).toBeUndefined();
    } finally {
      await migrate.pool.query(
        'drop trigger row_move_skip_sibling on platform.notices; drop function platform.row_move_skip_sibling()',
      );
    }
  });

  it('re-reads the source after losing a concurrent move of the same id (C12)', async () => {
    const id = await seedLive('one winner');
    const move = { ...OUT, key: id, where: eq(notices.id, id) };
    let loser: ReturnType<typeof moveRow> | undefined;
    try {
      const winner = await db.db.transaction(async tx => {
        const identity = await tx.execute(sql`select pg_backend_pid() as pid`);
        const result = await moveRow(tx, move);
        loser = db.db.transaction(other => moveRow(other, move));
        void loser.catch(() => undefined);
        await waitForBlockedTransaction(identity.rows[0]?.pid);
        return result;
      });
      expect(winner.kind).toBe('moved');
      expect(await loser).toEqual({ kind: 'missing' });
      expect(await row('notices', id)).toBeUndefined();
      expect(await row('row_move_tombstones', id)).toContain('one winner');
    } finally {
      await loser?.catch(() => undefined);
    }
  });

  it('rolls the transaction back on a concurrent destination primary-key insert (C12)', async () => {
    const id = await seedLive('racing destination');
    const sibling = await seedLive('rolled-back sibling');
    const before = await row('notices', id);
    const siblingBefore = await row('notices', sibling);
    let racingMove: ReturnType<typeof moveRow> | undefined;
    try {
      await migrate.db.transaction(async tx => {
        const identity = await tx.execute(sql`select pg_backend_pid() as pid`);
        await tx.execute(sql`
          insert into platform.row_move_tombstones
            (id, workspace_id, author_actor_id, title_ko, title_en, content_ko, content_en, until, created_at)
          select id, workspace_id, author_actor_id, 'occupant', 'occupant', content_ko, content_en, until, created_at
          from platform.notices where id = ${id}
        `);
        racingMove = db.db.transaction(async other => {
          await moveRow(other, { ...OUT, key: sibling, where: eq(notices.id, sibling) });
          return moveRow(other, { ...OUT, key: id, where: eq(notices.id, id) });
        });
        void racingMove.catch(() => undefined);
        await waitForBlockedTransaction(identity.rows[0]?.pid);
      });
      await expect(racingMove).rejects.toMatchObject({ code: '23505', constraint: 'row_move_tombstones_pkey' });
      expect(await row('notices', id)).toBe(before);
      expect(await row('row_move_tombstones', id)).toContain('occupant');
      expect(await row('notices', sibling)).toBe(siblingBefore);
      expect(await row('row_move_tombstones', sibling)).toBeUndefined();
    } finally {
      await racingMove?.catch(() => undefined);
    }
  });

  it('is missing, not occupied, when the source holds no such row: nothing reaches the destination (C13)', async () => {
    const id = randomUUID();
    expect(await db.db.transaction(tx => moveRow(tx, { ...OUT, key: id, where: eq(notices.id, id) }))).toEqual({
      kind: 'missing',
    });
    expect(await row('row_move_tombstones', id)).toBeUndefined();
  });

  it('is missing when the predicate names one row that is not the keyed one: nothing reaches the destination', async () => {
    const [keyed, other] = [randomUUID(), randomUUID()];
    await seedLive('other', other);
    expect(await db.db.transaction(tx => moveRow(tx, { ...OUT, key: keyed, where: eq(notices.id, other) }))).toEqual({
      kind: 'missing',
    });
    expect(await row('notices', other)).toBeDefined();
    expect(await Promise.all([keyed, other].map(id => row('row_move_tombstones', id)))).toEqual([undefined, undefined]);
  });

  it('refuses a source column that belongs to another table, before anything moves (C14)', async () => {
    const id = await seedLive('foreign');
    const original = await row('notices', id);
    // `tombstones.id` has the same physical name (`id`) as `notices.id`: a name match is not ownership.
    const foreign = OUT.columns.map(([to], i) =>
      i === 0 ? ([to, tombstones.id] as Pair) : ([to, defined(OUT.columns[i], 'column pair')[1]] as Pair),
    );
    await expect(
      db.db.transaction(tx => moveRow(tx, { ...OUT, columns: foreign, key: id, where: eq(notices.id, id) })),
    ).rejects.toThrow(/source column platform.row_move_tombstones.id does not belong/);
    expect(await row('notices', id)).toBe(original);
    expect(await row('row_move_tombstones', id)).toBeUndefined();
  });

  it('refuses a destination column that belongs to another table or is listed twice (C14)', async () => {
    const id = await seedLive('dup');
    // `notices.id`: the wrong table under the same physical name.
    await expect(
      db.db.transaction(tx =>
        moveRow(tx, {
          ...OUT,
          columns: [
            [notices.id as unknown as PgColumn, notices.id],
            ...OUT.columns.slice(1),
          ],
          key: id,
          where: eq(notices.id, id),
        }),
      ),
    ).rejects.toThrow(/destination column platform.notices.id does not belong/);
    await expect(
      db.db.transaction(tx =>
        moveRow(tx, { ...OUT, columns: [defined(OUT.columns[0], 'first column pair'), ...OUT.columns], key: id, where: eq(notices.id, id) }),
      ),
    ).rejects.toThrow(/destination column .*id/);
    expect(await row('row_move_tombstones', id)).toBeUndefined();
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
        db.db.transaction(tx => moveRow(tx, { ...move, key: id, where: sql.raw(`"odd""moves"."a""b" = '${id}'`) })),
      ).rejects.toThrow(/duplicate key value/);
      await migrate.pool.query(`update platform."odd""moves" set plain = 'own' where "a""b" = $1`, [id]);
      expect(
        await db.db.transaction(tx => moveRow(tx, { ...move, key: id, where: sql.raw(`"odd""moves"."a""b" = '${id}'`) })),
      ).toEqual({ kind: 'moved', row: { 'a"b': id, plain: 'own' } });
      expect(
        await db.db.transaction(tx => moveRow(tx, { ...move, key: id, where: sql.raw(`"odd""moves"."a""b" = '${id}'`) })),
      ).toEqual({ kind: 'missing' });
    } finally {
      await migrate.pool.query('drop table platform."odd""moves_copy", platform."odd""moves"');
    }
  });
});
