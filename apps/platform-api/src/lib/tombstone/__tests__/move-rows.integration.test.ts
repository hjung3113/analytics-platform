import { eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDb, type DbHandle } from '../../../db/client.js';
import { workspaces } from '../../../db/schema/core.js';
import {
  platformSavedViews,
  savedViewDefaults,
  savedViewDeletionDefaults,
  savedViewDeletionGroupShares,
  savedViewDeletionPeople,
  savedViewGroupShares,
  savedViewGroups,
  savedViewPeople,
} from '../../../db/schema/platform-saved-views.js';
import type { DrizzleTx } from '../../../db/tx.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { moveRows, type RowsMove } from '../row-move.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);

const pairs = [
  {
    from: savedViewPeople,
    to: savedViewDeletionPeople,
    columns: [
      [savedViewDeletionPeople.viewId, savedViewPeople.viewId],
      [savedViewDeletionPeople.actorId, savedViewPeople.actorId],
    ],
  },
  {
    from: savedViewGroupShares,
    to: savedViewDeletionGroupShares,
    columns: [
      [savedViewDeletionGroupShares.viewId, savedViewGroupShares.viewId],
      [savedViewDeletionGroupShares.groupId, savedViewGroupShares.groupId],
    ],
  },
  {
    from: savedViewDefaults,
    to: savedViewDeletionDefaults,
    columns: [
      [savedViewDeletionDefaults.viewId, savedViewDefaults.viewId],
      [savedViewDeletionDefaults.workspaceId, savedViewDefaults.workspaceId],
      [savedViewDeletionDefaults.actorId, savedViewDefaults.actorId],
      [savedViewDeletionDefaults.menuKey, savedViewDefaults.menuKey],
    ],
  },
] as const satisfies ReadonlyArray<Pick<RowsMove, 'from' | 'to' | 'columns'>>;

const directions = ['delete', 'restore'] as const;
type Pair = (typeof pairs)[number];
type Direction = (typeof directions)[number];
type ChildTable = Pair['from'] | Pair['to'];

function moveFor(pair: Pair, direction: Direction, viewId: string): RowsMove {
  const from = direction === 'delete' ? pair.from : pair.to;
  const to = direction === 'delete' ? pair.to : pair.from;
  return {
    from, to,
    columns: direction === 'delete' ? pair.columns : pair.columns.map(([destination, source]) => [source, destination]),
    parent: [from.viewId, viewId],
    where: sql`exists (
      select 1 from ${platformSavedViews}
      where ${platformSavedViews.id} = ${from.viewId}
        and ${platformSavedViews.workspaceId} = ${WORKSPACE_ID}
    )`,
  };
}

describe.skipIf(!runIntegration)('lib/tombstone saved-view set moves (#3764)', () => {
  let db: DbHandle;
  let migrate: DbHandle;
  let owner: string;
  let reader: string;
  let foreignOwner: string;
  const foreignWorkspace = randomUUID();
  const views: string[] = [];
  const groups = [randomUUID(), randomUUID()];

  async function seedView(workspaceId = WORKSPACE_ID, ownerId = owner, menuId = randomUUID()) {
    const id = randomUUID();
    await migrate.db.insert(platformSavedViews).values({
      id, workspaceId, ownerId, kind: 'menu-view', menuId, name: id, content: {}, updatedAtMs: 0,
    });
    views.push(id);
    return { id, workspaceId, menuId };
  }

  async function seedChildren(view: Awaited<ReturnType<typeof seedView>>, direction: Direction) {
    const people = direction === 'delete' ? savedViewPeople : savedViewDeletionPeople;
    const shares = direction === 'delete' ? savedViewGroupShares : savedViewDeletionGroupShares;
    const defaults = direction === 'delete' ? savedViewDefaults : savedViewDeletionDefaults;
    await migrate.db.insert(people).values([owner, reader].map(actorId => ({ viewId: view.id, actorId })));
    await migrate.db.insert(shares).values(groups.map(groupId => ({ viewId: view.id, groupId })));
    await migrate.db.insert(defaults).values([owner, reader].map(actorId => ({
      viewId: view.id, workspaceId: view.workspaceId, actorId, menuKey: view.menuId,
    })));
  }

  async function rows(table: ChildTable, viewId: string) {
    const result = await migrate.db.execute<{ body: Record<string, unknown> }>(
      sql`select to_jsonb(child) as body from ${table} as child
          where child.view_id = ${viewId} order by to_jsonb(child)::text`,
    );
    return result.rows.map(row => row.body);
  }

  async function moveChildren(tx: DrizzleTx, direction: Direction, id: string) {
    const counts = [];
    for (const pair of pairs) counts.push(await moveRows(tx, moveFor(pair, direction, id)));
    return counts;
  }

  beforeAll(async () => {
    db = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    await migrate.db.insert(workspaces).values({ id: foreignWorkspace, name: foreignWorkspace });
    const actor = async (workspaceId: string) => (await insertActorRow(migrate, {
      workspaceId, externalId: `it-move-rows-${randomUUID()}`, roleLevel: 'admin',
    })).id;
    owner = await actor(WORKSPACE_ID);
    reader = await actor(WORKSPACE_ID);
    foreignOwner = await actor(foreignWorkspace);
    await migrate.db.insert(savedViewGroups).values(groups.map(id => ({
      id, workspaceId: WORKSPACE_ID, name: id, createdBy: owner,
    })));
  });

  afterAll(async () => {
    try {
      for (const id of views) {
        for (const { to } of pairs) await migrate.db.delete(to).where(eq(to.viewId, id));
        await migrate.db.delete(platformSavedViews).where(eq(platformSavedViews.id, id));
      }
      for (const id of groups) await migrate.db.delete(savedViewGroups).where(eq(savedViewGroups.id, id));
      await migrate.pool.query('delete from core.actors where id = any($1::uuid[])', [[owner, reader, foreignOwner]]);
      await migrate.db.delete(workspaces).where(eq(workspaces.id, foreignWorkspace));
    } finally {
      await db.close();
      await migrate.close();
    }
  });

  it.each(directions)('%s transfers two rows per production pair and returns the inserted count', async direction => {
    const view = await seedView();
    await seedChildren(view, direction);
    const moves = pairs.map(pair => ({
      from: direction === 'delete' ? pair.from : pair.to,
      to: direction === 'delete' ? pair.to : pair.from,
    }));
    const before = await Promise.all(moves.map(({ from }) => rows(from, view.id)));
    for (const original of before) expect(original).toHaveLength(2);

    const counts = await db.db.transaction(tx => moveChildren(tx, direction, view.id));

    for (const [index, { from, to }] of moves.entries()) {
      expect(await rows(to, view.id)).toEqual(before[index]);
      expect(await rows(from, view.id)).toEqual([]);
    }
    expect(counts).toEqual([2, 2, 2]);
  });

  it.each(directions)('%s fences sibling parents in the same workspace', async direction => {
    const target = await seedView();
    const sibling = await seedView();
    await seedChildren(target, direction);
    await seedChildren(sibling, direction);
    expect(await db.db.transaction(tx => moveChildren(tx, direction, target.id))).toEqual([2, 2, 2]);
    for (const { from, to } of pairs) {
      expect(await rows(direction === 'delete' ? from : to, sibling.id)).toHaveLength(2);
      expect(await rows(direction === 'delete' ? to : from, sibling.id)).toEqual([]);
    }
  });

  it.each(directions)('%s returns zero for a parent with no children', async direction => {
    const view = await seedView();
    expect(await db.db.transaction(tx => moveChildren(tx, direction, view.id))).toEqual([0, 0, 0]);
  });

  it.each(directions)('%s moves nothing for a foreign-workspace parent', async direction => {
    const view = await seedView(foreignWorkspace, foreignOwner);
    // People shares have no workspace column. The parent is the scope authority.
    const [pair] = pairs;
    const from = direction === 'delete' ? pair.from : pair.to;
    const to = direction === 'delete' ? pair.to : pair.from;
    await migrate.db.insert(from).values({ viewId: view.id, actorId: foreignOwner });
    const before = await rows(from, view.id);
    expect(before).toHaveLength(1);

    expect(await db.db.transaction(tx => moveRows(tx, moveFor(pair, direction, view.id)))).toBe(0);
    expect(await rows(from, view.id)).toEqual(before);
    expect(await rows(to, view.id)).toEqual([]);
  });

  it.each(directions)('%s aborts the whole transaction if a trigger suppresses one insert', async direction => {
    const view = await seedView();
    await seedChildren(view, direction);
    const [people, shares] = pairs;
    const from = direction === 'delete' ? shares.from : shares.to;
    const to = direction === 'delete' ? shares.to : shares.from;
    const target = direction === 'delete' ? 'saved_view_deletion_group_shares' : 'saved_view_group_shares';
    const before = await rows(from, view.id);
    const peopleFrom = direction === 'delete' ? people.from : people.to;
    const peopleTo = direction === 'delete' ? people.to : people.from;
    const peopleBefore = await rows(peopleFrom, view.id);

    await migrate.pool.query(`
      create function platform.move_rows_skip_share() returns trigger language plpgsql as $$
      begin
        if new.group_id::text = tg_argv[0] then return null; end if;
        return new;
      end
      $$;
      create trigger move_rows_skip_share before insert on platform.${target}
        for each row execute function platform.move_rows_skip_share('${groups[0]}');
    `);
    try {
      const { failure, probe } = await db.db.transaction(async tx => {
        expect(await moveRows(tx, moveFor(people, direction, view.id))).toBe(2);
        // Return normally, including on a JavaScript-only assertion, to exercise PostgreSQL's commit.
        const failure = await moveRows(tx, moveFor(shares, direction, view.id))
          .then(() => undefined, (error: unknown) => error);
        const probe = await tx.execute(sql`select 1`).then(() => undefined, (error: unknown) => error);
        return { failure, probe };
      });
      expect(await rows(peopleFrom, view.id)).toEqual(peopleBefore);
      expect(await rows(peopleTo, view.id)).toEqual([]);
      expect(await rows(from, view.id)).toEqual(before);
      expect(await rows(to, view.id)).toEqual([]);
      expect(failure).toMatchObject({ code: 'incomplete', message: 'row move: removed 2, inserted 1' });
      expect(probe).toMatchObject({ cause: { code: '25P02' } });
    } finally {
      await migrate.pool.query(`
        drop trigger move_rows_skip_share on platform.${target};
        drop function platform.move_rows_skip_share();
      `);
    }
  });

  it('keeps two deleted defaults with the same slot but distinct parent IDs (D1)', async () => {
    const menuId = randomUUID();
    const first = await seedView(WORKSPACE_ID, owner, menuId);
    const second = await seedView(WORKSPACE_ID, owner, menuId);
    const pair = pairs[2];

    for (const { id } of [first, second]) {
      await migrate.db.insert(savedViewDefaults).values({ viewId: id, workspaceId: WORKSPACE_ID, actorId: owner, menuKey: menuId });
      expect(await db.db.transaction(tx => moveRows(tx, moveFor(pair, 'delete', id)))).toBe(1);
    }

    for (const { id } of [first, second]) {
      expect(await rows(savedViewDeletionDefaults, id)).toEqual([
        { view_id: id, workspace_id: WORKSPACE_ID, actor_id: owner, menu_key: menuId },
      ]);
    }
  });

  it('skips a taken default slot through a correlated destination filter and leaves the tombstone for caller cleanup', async () => {
    const view = await seedView();
    const newer = await seedView(WORKSPACE_ID, owner, view.menuId);
    await seedChildren(view, 'restore');
    await migrate.db.insert(savedViewDefaults).values({
      viewId: newer.id, workspaceId: WORKSPACE_ID, actorId: owner, menuKey: view.menuId,
    });
    const move = moveFor(pairs[2], 'restore', view.id);
    const old = savedViewDeletionDefaults;
    const live = savedViewDefaults;

    const count = await db.db.transaction(tx => moveRows(tx, {
      ...move,
      where: sql`${move.where} and not exists (
        select 1 from ${live}
        where ${live.workspaceId} = ${old.workspaceId}
          and ${live.actorId} = ${old.actorId}
          and ${live.menuKey} = ${old.menuKey}
      )`,
    }));

    const slot = { workspace_id: WORKSPACE_ID, menu_key: view.menuId };
    expect(await rows(live, view.id)).toEqual([{ ...slot, view_id: view.id, actor_id: reader }]);
    expect(await rows(live, newer.id)).toEqual([{ ...slot, view_id: newer.id, actor_id: owner }]);
    expect(await rows(old, view.id)).toEqual([{ ...slot, view_id: view.id, actor_id: owner }]);
    expect(count).toBe(1);
  });

  it.each([
    'saved_view_deletions',
    'saved_view_deletion_people',
    'saved_view_deletion_group_shares',
    'saved_view_deletion_defaults',
  ])('grants bounded runtime privileges on %s and revokes PUBLIC access', async tableName => {
    const result = await db.pool.query(
      `select current_user as role,
              has_table_privilege(current_user, c.oid, 'SELECT') as readable,
              has_table_privilege(current_user, c.oid, 'INSERT') as insertable,
              has_table_privilege(current_user, c.oid, 'UPDATE') as updatable,
              has_table_privilege(current_user, c.oid, 'DELETE') as deletable,
              has_table_privilege(current_user, c.oid, 'TRUNCATE, REFERENCES, TRIGGER') as extra,
              exists (
                select 1 from aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) acl
                where acl.grantee = 0
              ) as public_access
       from pg_class c where c.oid = $1::regclass`,
      [`platform.${tableName}`],
    );
    expect(result.rows).toEqual([{
      role: 'platform_app', readable: true, insertable: true, updatable: true, deletable: true,
      extra: false, public_access: false,
    }]);
  });
});
