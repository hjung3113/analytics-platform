import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { text } from 'node:stream/consumers';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { type DbHandle, createDb } from '../../db/client.js';
import { toCoreView } from '../../modules/saved-views/core-view-converter.js';
import { insertActorRow } from '../../test-support/actor-fixtures.js';
import { randomUUID } from '../../test-support/ids.js';
import { readLegacyRows } from '../saved-views-compare.js';

const runIntegration = Boolean(process.env.DATABASE_URL && process.env.DATABASE_URL_MIGRATE && process.env.WORKSPACE_ID);
const SECRET = 'synthetic-secret';
const NONE = {
  'filter-invalid': 0, 'surface-without-screen': 0, 'tab-not-in-view': 0, 'key-not-mapped': 0, 'key-not-in-menu': 0, 'value-cleared': 0, 'name-changes': 0,
  'core-refused': 0,
};

// Every fixture lives in two workspaces of this suite, so rows of others are neither deleted nor counted here.
describe.skipIf(!runIntegration)('saved-views-compare CLI (#4481)', () => {
  let db: DbHandle;
  const [first, second] = [randomUUID(), randomUUID()] as [string, string];
  const actors: Record<'owner' | 'other' | 'elsewhere', string> = { owner: '', other: '', elsewhere: '' };

  const q = (sql: string, params: unknown[] = []) => db.pool.query(sql, params);
  const legacy = (surface: string, name: string, payload: object, workspaceId = first, owner = actors.owner) => q(
    `insert into core.saved_views (workspace_id, actor_id, surface, name, filter_payload, created_at, updated_at)
     values ($1, $2, $3, $4, $5::jsonb, '2026-01-02T03:04:05.654321Z', '2026-01-02T03:04:05.123456Z')`,
    [workspaceId, owner, surface, name, JSON.stringify(payload)],
  );
  const core = (menuId: string, name: string, owner = actors.owner) => q(
    `insert into platform.saved_views (workspace_id, owner_id, kind, menu_id, name, content, updated_at_ms) values ($1, $2, 'menu-view', $3, $4, '{}', 1)`,
    [first, owner, menuId, name],
  );
  const snapshot = async () => (await q(
    `select (select jsonb_agg(v order by v.id) from core.saved_views v) as legacy, (select jsonb_agg(v order by v.id) from platform.saved_views v) as core`,
  )).rows;
  const run = async (args: string[] = [], env: NodeJS.ProcessEnv = {}) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli/saved-views-compare.ts', ...args], {
      timeout: 25_000, env: { ...process.env, ...env },
    });
    const [stdout, stderr, [status]] = await Promise.all([text(child.stdout), text(child.stderr), once(child, 'close')]);
    return { stdout, stderr, status };
  };
  const clear = async () => {
    for (const table of ['core.saved_views', 'platform.saved_views', 'platform.saved_view_deletions']) {
      await q(`delete from ${table} where workspace_id = any($1)`, [[first, second]]);
    }
  };

  beforeAll(async () => {
    db = createDb(process.env.DATABASE_URL_MIGRATE ?? '');
    for (const id of [first, second]) await q('insert into core.workspaces (id, name) values ($1, $2)', [id, SECRET]);
    for (const [key, workspaceId] of [['owner', first], ['other', first], ['elsewhere', second]] as const) {
      actors[key] = (await insertActorRow(db, { workspaceId, externalId: `${SECRET}-${key}`, roleLevel: 'user' })).id;
    }
  });
  beforeEach(clear);
  afterAll(async () => {
    await clear();
    await q('delete from core.actors where workspace_id = any($1)', [[first, second]]);
    await q('delete from core.workspaces where id = any($1)', [[first, second]]);
    await db.close();
  });

  it('counts each workspace, prints no stored value or id, and changes nothing', async () => {
    const [taken, free, gone, padded] = ['taken', 'free', 'gone', 'padded'].map((name) => `${SECRET}-${name}`) as [string, string, string, string];
    await legacy('voc', taken, { view: 'inbox', q: `${SECRET}-text` });
    await legacy('voc', free, { view: 'triage', tab: 'waiting' });
    await legacy('voc', gone, { view: 'inbox' });
    await legacy('voc', ` ${padded} `, { view: 'inbox' });
    await legacy('voc', 'pair', { view: 'triage', tab: 'mine' });
    await legacy('voc', 'dropped', { view: 'inbox', [SECRET]: 'x' });
    await legacy('voc', 'other menu', { view: 'triage', q: 'x' });
    await legacy('voc', 'cleared', { view: 'inbox', managed_system_id: 'all' });
    await legacy('voc', 'broken', { view: 'gone' });
    await legacy('tasks', taken, { assignee: 'me' });
    await legacy('voc', taken, { view: 'inbox' }, second, actors.elsewhere);
    await core('inbox', taken);
    await core('inbox', padded);
    // No collision: another person's view, another menu's view and a deleted one.
    await core('triage', free, actors.other);
    await core('inbox', free);
    await q(
      `insert into platform.saved_view_deletions (id, workspace_id, owner_id, kind, menu_id, name, content, updated_at_ms, deleted_at, deleted_by)
       values ($1, $2, $3, 'menu-view', 'inbox', $4, '{}', 1, now(), $3)`,
      [randomUUID(), first, actors.owner, gone],
    );
    const before = await snapshot();
    const result = await run();
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    const { rows } = await q('select distinct workspace_id::text as id from core.saved_views order by 1');
    const place = (id: string) => rows.findIndex((row) => row.id === id);
    const entries = JSON.parse(result.stdout);
    expect(entries.map((entry: { workspace: number }) => entry.workspace)).toEqual(rows.map((_, index) => index + 1));
    expect(entries[place(first)]).toEqual({
      workspace: place(first) + 1,
      rows: { voc: 9, tasks: 1, task_requests: 0, findings: 0 },
      convertible: 3,
      notApplicable: {
        ...NONE, 'filter-invalid': 1, 'surface-without-screen': 1, 'tab-not-in-view': 1, 'key-not-mapped': 1, 'key-not-in-menu': 1, 'value-cleared': 1,
        'name-changes': 1,
      },
      roundTripDiffers: 0,
      nameCollisions: 1,
      updatedAtRounded: 10,
    });
    expect(entries[place(second)]).toEqual({
      workspace: place(second) + 1,
      rows: { voc: 1, tasks: 0, task_requests: 0, findings: 0 },
      convertible: 1, notApplicable: NONE, roundTripDiffers: 0, nameCollisions: 0, updatedAtRounded: 1,
    });
    expect(result.stdout).not.toContain(SECRET);
    expect(result.stdout).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/);
    expect(await snapshot()).toEqual(before);
  }, 30_000);

  it('carries created_at to the Core column with its microseconds', async () => {
    await legacy('voc', 'exact', { view: 'inbox' });
    const row = (await readLegacyRows(db.pool)).find(({ workspaceId }) => workspaceId === first);
    const result = row && toCoreView(row);
    if (result?.status !== 'converted') throw new Error('not converted');
    const { view } = result;
    await q(
      `insert into platform.saved_views (id, workspace_id, owner_id, kind, menu_id, name, content, updated_at_ms, created_at)
       values ($1, $2, $3, 'menu-view', $4, $5, $6, $7, $8)`,
      [view.id, view.workspaceId, view.ownerId, view.menuId, view.name, view.content, view.updatedAtMs, view.createdAt],
    );
    const stored = await q(
      `select c.created_at = l.created_at as same, extract(microseconds from c.created_at)::int as us
         from platform.saved_views c join core.saved_views l using (id) where id = $1`,
      [view.id],
    );
    expect(stored.rows).toEqual([{ same: true, us: 5_654_321 }]);
  });

  it('exits 2 on usage or without a database and 1 on a failed connection, without printing the address', async () => {
    const [usage, missing, failed] = await Promise.all([
      run(['--fix']), run([], { DATABASE_URL: '' }), run([], { DATABASE_URL: `postgres://nobody:${SECRET}@127.0.0.1:1/none` }),
    ]);
    expect(usage).toEqual({ status: 2, stdout: '', stderr: 'saved-views-compare: No arguments are supported.\n' });
    expect(missing).toEqual({ status: 2, stdout: '', stderr: 'saved-views-compare: DATABASE_URL is required.\n' });
    expect(failed).toEqual({ status: 1, stdout: '', stderr: expect.stringMatching(/^saved-views-compare failed: \w+\n$/) });
  }, 30_000);
});
