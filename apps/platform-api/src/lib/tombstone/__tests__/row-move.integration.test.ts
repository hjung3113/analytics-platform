// The shared tombstone move against a throwaway PostgreSQL database. Use the production notice pair
// to cover real constraints, stored precision, and the transaction outcomes of a skipped or racing write.

import { eq, sql } from 'drizzle-orm';
import { type PgColumn, pgSchema, text, uuid } from 'drizzle-orm/pg-core';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createDb, type Db, type DbHandle } from '../../../db/client.js';
import { noticeDeletions as tombstones, notices } from '../../../db/schema/platform.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { defined } from '../../../test-support/defined.js';
import { moveRow, type RowMove } from '../row-move.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);

type Pair = RowMove['columns'][number];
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
type Table = 'notices' | 'notice_deletions';
/** `created_at` as PostgreSQL prints it in JSON: every stored digit, not what a JavaScript `Date` keeps (`.123000`). */
const CREATED_AT = '2026-01-02T03:04:05.123456+00:00';

describe.skipIf(!runIntegration)('lib/tombstone row move (#3764)', () => {
  let db: DbHandle;
  let migrate: DbHandle;
  let actorId: string;

  const moveOut = () => ({
    ...OUT,
    set: [
      [tombstones.deletedAt, sql`now()`],
      [tombstones.deletedBy, actorId],
    ] as const,
  });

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
    await migrate.pool.query('delete from platform.notice_deletions where author_actor_id = $1', [actorId]);
    await migrate.pool.query('delete from platform.notices where author_actor_id = $1', [actorId]);
    await migrate.pool.query('delete from core.actors where id = $1', [actorId]);
    await db.close();
    await migrate.close();
  });

  it('copies the persisted row inside PostgreSQL: created_at keeps its microseconds across the move out and back', async () => {
    const id = await seedLive('moving');
    const original = await row('notices', id);
    expect(original).toContain(`"created_at": "${CREATED_AT}"`);

    const deleted = await db.db.transaction(tx => moveRow(tx, { ...moveOut(), key: id, where: eq(notices.id, id) }));
    expect(deleted).toBe('moved');
    expect(await row('notices', id)).toBeUndefined();
    expect(await row('notice_deletions', id)).toContain(`"created_at": "${CREATED_AT}"`);

    const restored = await db.db.transaction(tx => moveRow(tx, { ...BACK, key: id, where: eq(tombstones.id, id) }));
    expect(restored).toBe('moved');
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
      if (move === BACK) await db.db.transaction(tx => moveRow(tx, { ...moveOut(), key: id, where: eq(notices.id, id) }));
      const seedOccupant = move === BACK ? seedLive : seedTombstone;
      await seedOccupant('occupant', id);
      const before = [await row(fromTable, id), await row(toTable, id)];

      const result = await db.db.transaction(async tx => {
        const moved = await moveRow(tx, {
          ...(move === BACK ? BACK : moveOut()),
          key: id,
          where: eq(fromTable === 'notices' ? notices.id : tombstones.id, id),
        });
        return moved;
      });

      expect(result).toBe('occupied');
      expect([await row(fromTable, id), await row(toTable, id)]).toEqual(before);
    },
  );

  // C16: valid move options leave the pool-backed handle as the only expected type error.
  it('refuses a pool-backed handle at compile time', () => {
    const pool: Db = null as unknown as Db;
    // @ts-expect-error — a pool handle is not an open transaction
    () => moveRow(pool, { ...moveOut(), key: randomUUID(), where: sql`false` });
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
        db.db.transaction(tx => moveRow(tx, { ...moveOut(), key: id, where: eq(notices.id, id) })),
      ).rejects.toMatchObject({ cause: { message: 'row_move_refuse_delete' } });
    } finally {
      await migrate.pool.query(
        'drop trigger row_move_refuse_delete on platform.notices; drop function platform.row_move_refuse_delete()',
      );
    }
    expect(await row('notices', id)).toBe(original);
    expect(await row('notice_deletions', id)).toBeUndefined();
  });

  const installSkipInsert = () =>
    migrate.pool.query(
      `create function platform.row_move_skip_insert() returns trigger language plpgsql as 'begin return null; end';
       create trigger row_move_skip_insert before insert on platform.notice_deletions
       for each row execute function platform.row_move_skip_insert()`,
    );

  const removeSkipInsert = () =>
    migrate.pool.query(
      'drop trigger row_move_skip_insert on platform.notice_deletions; drop function platform.row_move_skip_insert()',
    );

  it('rolls back the source deletion when a destination trigger suppresses the insert (C17)', async () => {
    const id = await seedLive('insert suppressed');
    const original = await row('notices', id);
    await installSkipInsert();
    try {
      await expect(
        db.db.transaction(tx => moveRow(tx, { ...moveOut(), key: id, where: eq(notices.id, id) })),
      ).rejects.toMatchObject({ code: 'incomplete' });
      expect(await row('notices', id)).toBe(original);
      expect(await row('notice_deletions', id)).toBeUndefined();
    } finally {
      await removeSkipInsert();
    }
  });

  it('aborts the whole transaction when the caller catches a suppressed insert (C20)', async () => {
    const id = await seedLive('swallowed insert');
    const earlier = randomUUID();
    const before = await row('notices', id);
    await installSkipInsert();
    try {
      const caught = await db.db.transaction(async tx => {
        await tx.insert(notices).values({
          id: earlier,
          workspaceId: WORKSPACE_ID,
          authorActorId: actorId,
          titleKo: 'earlier write',
          titleEn: 'earlier write',
          contentKo: 'c',
          contentEn: 'c',
          until: '2099-01-01 00:00:00',
        });
        try {
          await moveRow(tx, { ...moveOut(), key: id, where: eq(notices.id, id) });
        } catch (error) {
          return error;
        }
        return 'moved';
      });

      expect(await row('notices', id)).toBe(before);
      expect(await row('notice_deletions', id)).toBeUndefined();
      expect(await row('notices', earlier)).toBeUndefined();
      expect(caught).toMatchObject({
        code: 'incomplete',
        cause: { code: 'P0001', message: 'row_move_incomplete: removed 1, inserted 0' },
      });
    } finally {
      await removeSkipInsert();
    }
  });

  it('moves the keyed row when the predicate matches two rows', async () => {
    const title = `two ${randomUUID()}`;
    const keyed = await seedLive(title);
    const other = await seedLive(title);
    const otherBefore = await row('notices', other);

    const result = await db.db.transaction(tx =>
      moveRow(tx, { ...moveOut(), key: keyed, where: eq(notices.titleKo, title) }),
    );
    expect(result).toBe('moved');
    expect(await row('notices', keyed)).toBeUndefined();
    expect(await row('notice_deletions', keyed)).toContain(title);
    expect(await row('notices', other)).toBe(otherBefore);
    expect(await row('notice_deletions', other)).toBeUndefined();
  });

  it('leaves both matching source rows and the occupant unchanged when the keyed destination is taken (C12)', async () => {
    const title = `two occupied ${randomUUID()}`;
    const ids = [await seedLive(title), await seedLive(title)] as const;
    const [keyed] = ids;
    await seedTombstone('occupant', keyed);
    const before = await Promise.all(ids.map(id => row('notices', id)));
    const occupant = await row('notice_deletions', keyed);

    const result = await db.db.transaction(tx =>
      moveRow(tx, { ...moveOut(), key: keyed, where: eq(notices.titleKo, title) }),
    );
    expect(result).toBe('occupied');
    expect(await Promise.all(ids.map(id => row('notices', id)))).toEqual(before);
    expect(await Promise.all(ids.map(id => row('notice_deletions', id)))).toEqual([occupant, undefined]);
  });

  it('moves only the keyed row with a workspace-only scope', async () => {
    const keyed = await seedLive('workspace keyed');
    const other = await seedLive('workspace other');
    const otherBefore = await row('notices', other);
    const result = await db.db.transaction(tx =>
      moveRow(tx, { ...moveOut(), key: keyed, where: eq(notices.workspaceId, WORKSPACE_ID) }),
    );

    expect(result).toBe('moved');
    expect(await row('notices', keyed)).toBeUndefined();
    expect(await row('notice_deletions', keyed)).toContain('workspace keyed');
    expect(await row('notices', other)).toBe(otherBefore);
    expect(await row('notice_deletions', other)).toBeUndefined();
  });

  it('issues one statement per move', async () => {
    const id = await seedLive('one statement');
    await db.db.transaction(async tx => {
      const execute = vi.spyOn(tx, 'execute');
      try {
        const result = await moveRow(tx, { ...moveOut(), key: id, where: eq(notices.id, id) });
        expect(result).toBe('moved');
        expect(execute).toHaveBeenCalledTimes(1);
      } finally {
        execute.mockRestore();
      }
    });
  });

  it('sets deletion metadata and the revision while preserving copied values on the production pair in both directions', async () => {
    const id = await seedLive('production pair');
    const original = JSON.parse(defined(await row('notices', id), 'original notice'));
    expect(original.created_at).toBe(CREATED_AT);

    const result = await db.db.transaction(tx =>
      moveRow(tx, {
        ...OUT,
        columns: OUT.columns.filter(([to]) => to !== tombstones.revision && to !== tombstones.updatedAt),
        set: [
          [tombstones.revision, 2],
          [tombstones.deletedAt, sql`now()`],
          [tombstones.updatedAt, sql`now()`],
          [tombstones.deletedBy, actorId],
        ],
        key: id,
        where: eq(notices.workspaceId, WORKSPACE_ID),
      }),
    );
    expect(result).toBe('moved');
    expect(await row('notices', id)).toBeUndefined();
    const deleted = JSON.parse(defined(await row('notice_deletions', id), 'notice tombstone'));
    expect(deleted).toEqual({
      ...original,
      revision: 2,
      deleted_by: actorId,
      deleted_at: expect.any(String),
      updated_at: expect.any(String),
    });
    expect(deleted.deleted_at).toBe(deleted.updated_at);

    const restored = await db.db.transaction(tx =>
      moveRow(tx, {
        ...BACK,
        columns: BACK.columns.filter(([to]) => to !== notices.revision && to !== notices.updatedAt),
        set: [[notices.revision, 3]],
        key: id,
        where: eq(tombstones.workspaceId, WORKSPACE_ID),
      }),
    );
    expect(restored).toBe('moved');
    expect(await row('notice_deletions', id)).toBeUndefined();
    expect(JSON.parse(defined(await row('notices', id), 'restored notice'))).toEqual({
      ...original,
      revision: 3,
      updated_at: expect.any(String),
    });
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
          await moveRow(tx, { ...moveOut(), key: id, where: eq(notices.id, id) });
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
    expect(await row('notice_deletions', id)).toBeUndefined();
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
          moveRow(tx, { ...moveOut(), key: moved, where: eq(notices.id, moved) }),
          moveRow(tx, { ...moveOut(), key: kept, where: eq(notices.id, kept) }),
        ]);
      });
      expect(success).toMatchObject({ status: 'fulfilled', value: 'moved' });
      expect(refused).toMatchObject({ status: 'rejected', reason: { code: 'incomplete' } });
      expect(await row('notices', moved)).toBeUndefined();
      expect(await row('notice_deletions', moved)).toContain('successful sibling');
      expect(await row('notices', kept)).toBe(keptBefore);
      expect(await row('notice_deletions', kept)).toBeUndefined();
    } finally {
      await migrate.pool.query(
        'drop trigger row_move_skip_sibling on platform.notices; drop function platform.row_move_skip_sibling()',
      );
    }
  });

  it('reports missing after losing a concurrent move of the same id (C12)', async () => {
    const id = await seedLive('one winner');
    const move = { ...moveOut(), key: id, where: eq(notices.id, id) };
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
      expect(winner).toBe('moved');
      expect(await loser).toBe('missing');
      expect(await row('notices', id)).toBeUndefined();
      expect(await row('notice_deletions', id)).toContain('one winner');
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
          insert into platform.notice_deletions
            (id, workspace_id, author_actor_id, title_ko, title_en, content_ko, content_en, until, created_at, deleted_at, deleted_by)
          select id, workspace_id, author_actor_id, 'occupant', 'occupant', content_ko, content_en, until, created_at,
            now(), author_actor_id
          from platform.notices where id = ${id}
        `);
        racingMove = db.db.transaction(async other => {
          await moveRow(other, { ...moveOut(), key: sibling, where: eq(notices.id, sibling) });
          return moveRow(other, { ...moveOut(), key: id, where: eq(notices.id, id) });
        });
        void racingMove.catch(() => undefined);
        await waitForBlockedTransaction(identity.rows[0]?.pid);
      });
      await expect(racingMove).rejects.toMatchObject({ cause: { code: '23505', constraint: 'notice_deletions_pkey' } });
      expect(await row('notices', id)).toBe(before);
      expect(await row('notice_deletions', id)).toContain('occupant');
      expect(await row('notices', sibling)).toBe(siblingBefore);
      expect(await row('notice_deletions', sibling)).toBeUndefined();
    } finally {
      await racingMove?.catch(() => undefined);
    }
  });

  it('is missing, not occupied, when the source holds no such row: nothing reaches the destination (C13)', async () => {
    const id = randomUUID();
    expect(await db.db.transaction(tx => moveRow(tx, { ...moveOut(), key: id, where: eq(notices.id, id) }))).toBe('missing');
    expect(await row('notice_deletions', id)).toBeUndefined();
  });

  it('is missing when the predicate names one row that is not the keyed one: nothing reaches the destination', async () => {
    const [keyed, other] = [randomUUID(), randomUUID()];
    await seedLive('other', other);
    expect(await db.db.transaction(tx => moveRow(tx, { ...moveOut(), key: keyed, where: eq(notices.id, other) }))).toBe('missing');
    expect(await row('notices', other)).toBeDefined();
    expect(await Promise.all([keyed, other].map(id => row('notice_deletions', id)))).toEqual([undefined, undefined]);
  });

  it('reports missing when the keyed row is outside the scope even if the destination is occupied', async () => {
    const id = await seedLive('outside the scope');
    await seedTombstone('occupant', id);
    const before = [await row('notices', id), await row('notice_deletions', id)];
    const result = await db.db.transaction(tx =>
      moveRow(tx, { ...moveOut(), key: id, where: eq(notices.titleKo, 'inside the scope') }),
    );

    expect(result).toBe('missing');
    expect([await row('notices', id), await row('notice_deletions', id)]).toEqual(before);
  });

  it.each([
    ['an overlap with columns', tombstones.revision, /destination column .*revision is listed twice/],
    ['a foreign column', notices.updatedAt, /destination column .* does not belong/],
  ] as const)('refuses set with %s before issuing a statement', async (_case, column, error) => {
    await db.db.transaction(async tx => {
      const execute = vi.spyOn(tx, 'execute');
      try {
        await expect(moveRow(tx, {
          ...OUT,
          set: [[column, 2]],
          key: randomUUID(),
          where: sql`false`,
        })).rejects.toThrow(error);
        expect(execute).not.toHaveBeenCalled();
      } finally {
        execute.mockRestore();
      }
    });
  });

  it('refuses a source column that belongs to another table, before anything moves (C14)', async () => {
    const id = await seedLive('foreign');
    const original = await row('notices', id);
    // `tombstones.id` has the same physical name (`id`) as `notices.id`: a name match is not ownership.
    const foreign = OUT.columns.map(([to], i) =>
      i === 0 ? ([to, tombstones.id] as Pair) : ([to, defined(OUT.columns[i], 'column pair')[1]] as Pair),
    );
    await expect(
      db.db.transaction(tx => moveRow(tx, { ...moveOut(), columns: foreign, key: id, where: eq(notices.id, id) })),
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
          ...moveOut(),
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
        moveRow(tx, { ...moveOut(), columns: [defined(OUT.columns[0], 'first column pair'), ...OUT.columns], key: id, where: eq(notices.id, id) }),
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
        db.db.transaction(tx => moveRow(tx, { ...move, key: id, where: sql.raw(`"odd""moves"."a""b" = '${id}'`) })),
      ).rejects.toMatchObject({ cause: { message: expect.stringMatching(/duplicate key value/) } });
      await migrate.pool.query(`update platform."odd""moves" set plain = 'own' where "a""b" = $1`, [id]);
      expect(
        await db.db.transaction(tx => moveRow(tx, { ...move, key: id, where: sql.raw(`"odd""moves"."a""b" = '${id}'`) })),
      ).toBe('moved');
      const copied = await migrate.pool.query(`select * from platform."odd""moves_copy" where "a""b" = $1`, [id]);
      expect(copied.rows).toEqual([{ 'a"b': id, plain: 'own' }]);
      expect(
        await db.db.transaction(tx => moveRow(tx, { ...move, key: id, where: sql.raw(`"odd""moves"."a""b" = '${id}'`) })),
      ).toBe('missing');
    } finally {
      await migrate.pool.query('drop table platform."odd""moves_copy", platform."odd""moves"');
    }
  });
});
