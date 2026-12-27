// #1105a — platform saved views against a real Postgres through the real Fastify server (throwaway DB only,
// apps/platform-api/AGENTS.md → Verification). Every response is parsed with the shared response schema, so
// "the Zod response schemas accept the actual response" is asserted on every call.

import { type SavedViewCommand, savedViewResponseSchemas } from '@ap/contract-schemas';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb } from '../../../db/client.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { defined } from '../../../test-support/defined.js';
import { randomUUID, uid } from '../../../test-support/ids.js';
import { measureQueries } from '../../../test-support/measure-queries.js';
import { CORE_AUDIT_EVENTS } from '../../core/audit/index.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);
const PREFIX = uid('it-saved-views');
const MENU = `${PREFIX}-menu`;
const OTHER_MENU = `${PREFIX}-other-menu`;
const APPROVAL_SPACE = 'approval-test';
const OTHER_SPACE = 'approval-other';
const URL = '/api/v1/platform/saved-views/commands';

type Role = 'admin' | 'developer' | 'user';
type Acct = { id: string; cookie: string; csrf: string; name: string };
type Op = SavedViewCommand['op'];
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test responses are validated by the shared schema, then read loosely
type Any = any;

const menuDraft = (name: string, extra: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  kind: 'menu-view',
  name,
  menuId: MENU,
  menuSchemaVersion: 1,
  context: { from: '2026-01-01T00:00:00' },
  page: [],
  chartOptions: {},
  layout: null,
  panels: null,
  ...extra,
});
const condDraft = (name: string) => ({
  schemaVersion: 1,
  kind: 'condition-set',
  name,
  context: {},
});
const KEY = { menuId: MENU };

describe.skipIf(!runIntegration)('platform saved views (#1105a, ADR-0099)', () => {
  let dbHandle: DbHandle;
  let migrate: DbHandle;
  let app: FastifyInstance;
  let foreignWorkspaceId = '';
  const actorIds: string[] = [];
  const workspaceIds: string[] = [];
  let n = 0;

  async function account(role: Role, displayName = `SV ${role} ${n}`): Promise<Acct> {
    const externalId = `${PREFIX}-${role}-${n++}`;
    const { id } = await insertActorRow(dbHandle, {
      workspaceId: WORKSPACE_ID,
      externalId,
      displayName,
      roleLevel: role,
    });
    actorIds.push(id);
    const cookie = await loginAs(app, externalId);
    const boot = await app.inject({
      method: 'GET',
      url: '/api/v1/platform/bootstrap',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
    });
    expect(boot.statusCode).toBe(200);
    return { id, cookie, csrf: boot.json<{ csrfToken: string }>().csrfToken, name: displayName };
  }

  const send = (a: Acct, url: string, payload: unknown, csrf = a.csrf, headers: Record<string, string> = {}) =>
    app.inject({
      method: 'POST',
      url,
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${a.cookie}`,
        'x-csrf-token': csrf,
        'content-type': 'application/json',
        ...headers,
      },
      payload: JSON.stringify(payload),
    });

  /** One command; asserts 200 + no-store and that the response is accepted by the shared schema for that op. */
  async function call(a: Acct, op: Op, fields: Record<string, unknown> = {}, headers?: Record<string, string>): Promise<Any> {
    const res = await send(a, URL, { version: 1, op, ...fields }, a.csrf, headers);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.json();
    return (savedViewResponseSchemas as Record<string, { parse: (v: unknown) => unknown }>)[
      op
    ]?.parse(body);
  }
  const save = async (a: Acct, draft: Record<string, unknown> = menuDraft(`v-${n++}`)) => {
    const r = await call(a, 'save', { draft });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    return r.value.view as Any;
  };
  const q = (sqlText: string, params: unknown[] = []) => migrate.pool.query(sqlText, params);
  const audits = async (types?: string[]) =>
    (
      await q(
        `select event_type, subject_id, detail, summary from core.audit_log where workspace_id = $1 and actor_id = any($2) and event_type like 'saved_view_%' ${types ? 'and event_type = any($3)' : ''} order by created_at, id`,
        types ? [WORKSPACE_ID, actorIds, types] : [WORKSPACE_ID, actorIds],
      )
    ).rows as Any[];
  const rowSnapshot = async () =>
    JSON.stringify(
      (
        await q(
          'select id, version, name, visibility_kind, approval, content, pending from platform.saved_views where owner_id = any($1) order by id',
          [actorIds],
        )
      ).rows,
    );

  let alice: Acct;
  let bob: Acct;
  let carol: Acct;
  let dev: Acct;
  let admin: Acct;
  let admin2: Acct;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    dbHandle = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    await migrate.pool.query('delete from core.rate_limits');
    app = await buildServer({ config: { ...loadConfig(), PERMISSION_SPACE_GRANTS: 'enabled' }, dbHandle, menuSpaces: new Map([[MENU, APPROVAL_SPACE], [OTHER_MENU, OTHER_SPACE]]) });
    await app.ready();
    alice = await account('user', `${PREFIX} Alice Kim`);
    bob = await account('user', `${PREFIX} Bob Lee`);
    carol = await account('user', `${PREFIX} Carol Park`);
    dev = await account('developer');
    admin = await account('admin');
    admin2 = await account('admin');
    // A second workspace with its own internal member: must never appear in this workspace's reads.
    foreignWorkspaceId = (
      await q(
        'insert into core.workspaces (id, name) values (gen_random_uuid(), $1) returning id',
        [`${PREFIX}-foreign`],
      )
    ).rows[0].id;
    workspaceIds.push(foreignWorkspaceId);
  });

  it('round-trips myMenu through save, patch and clear with versioned writes', async () => {
    const view = await save(alice, menuDraft('My menu', { myMenu: true }));
    expect(view.myMenu).toBe(true);
    const clear = await call(alice, 'update', { id: view.id, patch: { myMenu: false }, expectedVersion: view.version });
    expect(clear).toMatchObject({ ok: true });
    expect(clear.value.view).not.toHaveProperty('myMenu');
    expect((await call(alice, 'get', { id: view.id })).view).not.toHaveProperty('myMenu');
    const set = await call(alice, 'update', { id: view.id, patch: { myMenu: true }, expectedVersion: clear.value.view.version });
    expect(set).toMatchObject({ ok: true, value: { view: { myMenu: true } } });
    expect(set.value.view.version).toBe(view.version + 2);

    const condition = await save(alice, condDraft('My menu condition'));
    const rejected = await send(alice, URL, { version: 1, op: 'save', draft: { ...condDraft('Invalid'), myMenu: true } });
    expect(rejected.statusCode).toBe(422);
    expect(await call(alice, 'update', { id: condition.id, patch: { myMenu: false }, expectedVersion: condition.version }))
      .toMatchObject({ ok: false, reason: 'invalid' });
  });

  it('lists own and current shares, omits pending and official-only views and drops revoked shares', async () => {
    const group = (await call(alice, 'createGroup', { name: 'My menu audience', memberIds: [bob.id] })).value.group;
    const grouped = await save(alice, menuDraft('Grouped', { myMenu: true }));
    const named = await save(alice, menuDraft('Named', { myMenu: true }));
    const official = await save(alice, menuDraft('Official', { myMenu: true }));
    const own = await save(bob, menuDraft('Owned', { myMenu: true }));
    await save(alice, menuDraft('Unmarked'));
    await save(alice, menuDraft('Private', { myMenu: true }));
    await call(alice, 'setVisibility', { id: grouped.id, visibility: { kind: 'groups', groupIds: [group.id] }, expectedVersion: grouped.version });
    const shared = await call(alice, 'setVisibility', { id: named.id, visibility: { kind: 'people', userIds: [bob.id] }, expectedVersion: named.version });
    const pending = await call(alice, 'requestOfficial', { id: official.id, expectedVersion: official.version });
    const ids = async (actor: Acct) => (await call(actor, 'listMyMenus')).map((entry: Any) => entry.view.id);
    expect(await ids(admin)).not.toContain(official.id);
    const published = await call(admin, 'decide', { id: official.id, decision: 'approve', expectedVersion: pending.value.view.version });
    expect(published).toMatchObject({ ok: true });
    expect(await ids(bob)).toEqual([own.id, ...[shared.value.view, (await call(bob, 'get', { id: grouped.id })).view]
      .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)).map(view => view.id)]);
    expect(await call(bob, 'update', { id: named.id, patch: { myMenu: false }, expectedVersion: shared.value.view.version }))
      .toMatchObject({ ok: false, reason: 'forbidden' });

    await call(alice, 'updateGroup', { id: group.id, patch: { removeMembers: [bob.id] } });
    expect(await ids(bob)).toEqual([own.id, named.id]);
    await call(alice, 'setVisibility', { id: named.id, visibility: { kind: 'private' }, expectedVersion: shared.value.view.version });
    expect(await ids(bob)).toEqual([own.id]);
  });

  it('persists custom groups with isolated listing, owner-only writes and live shared-group ACL', async () => {
    const group = await save(alice, { schemaVersion: 1, kind: 'custom-group', name: `${PREFIX}-targets`, savedScopeId: 'S', target: { fixed: ['e1', 'e2'] } });
    const cond = await save(alice, condDraft(`${PREFIX}-cond`));
    const menu = await save(alice, menuDraft(`${PREFIX}-menu`));
    const key = { menuId: null, kind: 'custom-group' };
    const customList = await call(alice, 'list', { key });
    expect(customList.length).toBeGreaterThan(0);
    expect(customList.every((item: Any) => item.view?.kind === 'custom-group')).toBe(true);
    expect(customList.map((item: Any) => item.view?.id)).toContain(group.id);
    expect(customList.map((item: Any) => item.view?.id)).not.toContain(cond.id);
    expect(customList.map((item: Any) => item.view?.id)).not.toContain(menu.id);
    const condIds = (await call(alice, 'list', { key: { menuId: null } })).map((item: Any) => item.view?.id);
    expect(condIds).toContain(cond.id);
    expect(condIds).not.toContain(group.id);
    expect((await call(alice, 'list', { key: KEY })).map((item: Any) => item.view?.id)).toContain(menu.id);
    expect((await q('select kind, menu_id, content from platform.saved_views where id = $1', [group.id])).rows[0]).toMatchObject({ kind: 'custom-group', menu_id: null, content: { savedScopeId: 'S', target: { fixed: ['e1', 'e2'] } } });
    expect(await call(alice, 'setDefault', { key, id: null })).toMatchObject({ ok: false, reason: 'invalid' });
    expect(await call(alice, 'setDefault', { key: { menuId: null }, id: group.id })).toMatchObject({ ok: false, reason: 'invalid' });
    expect(await call(alice, 'getDefaultId', { key })).toBeNull();
    expect(await call(alice, 'update', { id: group.id, patch: { savedScopeId: null }, expectedVersion: 1 })).toMatchObject({ ok: false, reason: 'invalid' });
    expect(await call(alice, 'setVisibility', { id: group.id, visibility: { kind: 'people', userIds: [bob.id] }, expectedVersion: 1 })).toMatchObject({ ok: false, reason: 'invalid' });
    expect(await call(alice, 'requestOfficial', { id: group.id, expectedVersion: 1 })).toMatchObject({ ok: false, reason: 'invalid' });
    const audience = await call(alice, 'createGroup', { name: `${PREFIX}-audience`, memberIds: [bob.id] });
    const shared = await call(alice, 'setVisibility', { id: group.id, visibility: { kind: 'groups', groupIds: [audience.value.group.id] }, expectedVersion: 1 });
    expect(shared.ok).toBe(true);
    expect((await audits(['saved_view_visibility_changed'])).some(row => row.subject_id === group.id && row.detail.visibility === 'groups')).toBe(true);
    expect(await call(bob, 'get', { id: group.id })).toMatchObject({ view: { id: group.id }, capabilities: { canView: true, canEdit: false, canShare: false, canApprove: false, canRevoke: false } });
    expect(await call(bob, 'update', { id: group.id, patch: { target: { fixed: ['e3'] } }, expectedVersion: shared.value.view.version })).toMatchObject({ ok: false, reason: 'forbidden' });
    expect(await call(bob, 'remove', { id: group.id })).toMatchObject({ ok: false, reason: 'forbidden' });
    expect(await call(admin, 'get', { id: group.id })).toEqual({ id: group.id, denied: true, reason: 'no-access' });
    for (const fields of [{ op: 'decide', decision: 'approve' }, { op: 'revoke' }]) {
      const { op, ...rest } = fields;
      expect(await call(alice, op as Op, { ...rest, id: group.id, expectedVersion: shared.value.view.version })).toMatchObject({ ok: false, reason: 'invalid' });
    }
    const updated = await call(alice, 'update', { id: group.id, patch: { target: { rule: { model: ['A'] } } }, expectedVersion: shared.value.view.version });
    expect(updated.ok).toBe(true);
    expect(await call(alice, 'update', { id: group.id, patch: { name: 'stale' }, expectedVersion: shared.value.view.version })).toMatchObject({ ok: false, reason: 'conflict' });
    expect((await q('select content from platform.saved_views where id = $1', [group.id])).rows[0]?.content.target).toEqual({ rule: { model: ['A'] } });
    await call(alice, 'updateGroup', { id: audience.value.group.id, patch: { removeMembers: [bob.id] } });
    expect(await call(bob, 'get', { id: group.id })).toEqual({ id: group.id, denied: true, reason: 'no-access' });
    expect((await audits(['saved_view_group_updated'])).some(row => row.subject_id === audience.value.group.id && row.detail.removed_ids.includes(bob.id))).toBe(true);
  });

  it('preserves unreadable panels on a rename, then replaces them with an explicit null', async () => {
    const view = await save(alice, menuDraft('Legacy'));
    const stored = { anything: 1 };
    await q("update platform.saved_views set content = jsonb_set(content, '{panels}', $2) where id = $1", [view.id, JSON.stringify(stored)]);
    expect(await call(alice, 'get', { id: view.id })).toMatchObject({ view: { panels: null, panelsUnreadable: true } });
    const renamed = await call(alice, 'update', { id: view.id, expectedVersion: view.version, patch: { name: 'Renamed' } });
    expect(renamed).toMatchObject({ ok: true, value: { view: { name: 'Renamed', panels: null, panelsUnreadable: true } } });
    expect((await q('select content from platform.saved_views where id = $1', [view.id])).rows[0]?.content.panels).toEqual(stored);
    const replaced = await call(alice, 'update', { id: view.id, expectedVersion: renamed.value.view.version, patch: { panels: null } });
    expect(replaced).toMatchObject({ ok: true, value: { view: { panels: null } } });
    expect(replaced.value.view).not.toHaveProperty('panelsUnreadable');
  });

  it('keeps the stored bytes of unreadable panels when an overwrite leaves panels out', async () => {
    const view = await save(alice, menuDraft('Unreadable'));
    const stored = { version: 2, instances: [{ id: 'later', source: { kind: 'declared', panel: 'later' } }] };
    await q("update platform.saved_views set content = jsonb_set(content, '{panels}', $2) where id = $1", [view.id, JSON.stringify(stored)]);
    const bytes = async () => (await q("select (content -> 'panels')::text as panels from platform.saved_views where id = $1", [view.id])).rows[0]?.panels;
    const before = await bytes();
    // The body `saveToSelected` sends for unchanged panels: the applied conditions and no `panels` key.
    const patch = { context: { relativePeriod: { hours: 48 } }, savedScopeId: 'S', page: [['grain', 'day']], tables: {} };
    const saved = await call(alice, 'update', { id: view.id, expectedVersion: view.version, patch });
    expect(saved).toMatchObject({ ok: true, value: { view: { context: patch.context, page: patch.page, panels: null, panelsUnreadable: true } } });
    expect(await bytes()).toBe(before);
  });

  it('saved-view lock timeout returns 503 without creating a group or audit', async () => {
    const runtime = createDb(APP_URL, {
      budgets: {
        poolMax: 5,
        acquireTimeoutMs: 5_000,
        statementTimeoutMs: 15_000,
        lockTimeoutMs: 100,
        idleInTransactionTimeoutMs: 30_000,
      },
    });
    const timedApp = await buildServer({ config: loadConfig(), dbHandle: runtime });
    const blocker = await migrate.pool.connect();
    const name = `${PREFIX}-lock-timeout`;
    try {
      await timedApp.ready();
      const before = await audits(['saved_view_group_created']);
      await blocker.query('begin');
      await blocker.query(
        'select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))',
        [`platform-saved-views:${WORKSPACE_ID}`],
      );
      const response = await timedApp.inject({
        method: 'POST',
        url: URL,
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${alice.cookie}`,
          'x-csrf-token': alice.csrf,
        },
        payload: { version: 1, op: 'createGroup', name, memberIds: [] },
      });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({
        code: 'service.unavailable', message: 'service temporarily unavailable',
      });
      expect(response.headers['cache-control']).toBe('no-store');
      expect(
        (await q('select id from platform.saved_view_groups where name = $1', [name])).rows,
      ).toEqual([]);
      expect(await audits(['saved_view_group_created'])).toEqual(before);
    } finally {
      await blocker.query('rollback');
      blocker.release();
      await timedApp.close();
      await runtime.close();
    }
  });

  beforeEach(async () => {
    await q('delete from core.rate_limits');
  });

  it('acknowledges a legacy delete with null while moving the row to a tombstone', async () => {
    const { id, version } = await save(alice);
    expect(await call(alice, 'remove', { id })).toEqual({ ok: true, value: null });
    expect(await call(alice, 'get', { id })).toBeNull();
    expect((await q('select version from platform.saved_view_deletions where id = $1', [id])).rows)
      .toEqual([{ version: version + 1 }]);
  });

  it('moves a shared view, both audiences, and a default out and back', async () => {
    const view = await save(alice);
    const group = (await call(alice, 'createGroup', { name: 'Undo audience', memberIds: [carol.id] })).value.group;
    const { id } = view;
    const shared = (await call(alice, 'setVisibility', {
      id, expectedVersion: view.version, visibility: { kind: 'groups', groupIds: [group.id] },
    })).value.view;
    // The product edits one audience kind at a time. Exercise preservation of both real child tables.
    await q('insert into platform.saved_view_people (view_id, actor_id) values ($1, $2)', [id, bob.id]);
    expect(await call(carol, 'setDefault', { key: KEY, id })).toEqual({ ok: true, value: null });
    expect(await call(alice, 'remove', { id, expectedVersion: shared.version, idempotencyKey: randomUUID() })).toEqual({
      ok: true, value: { id, version: shared.version + 1 },
    });
    for (const [live, tombstone] of [
      ['saved_view_people', 'saved_view_deletion_people'],
      ['saved_view_group_shares', 'saved_view_deletion_group_shares'],
      ['saved_view_defaults', 'saved_view_deletion_defaults'],
    ]) {
      expect((await q(`select view_id from platform.${live} where view_id = $1`, [id])).rows).toEqual([]);
      expect((await q(`select view_id from platform.${tombstone} where view_id = $1`, [id])).rows).toEqual([{ view_id: id }]);
    }
    expect(await call(carol, 'get', { id })).toBeNull();
    expect(await call(alice, 'restore', { id, expectedVersion: shared.version + 1, idempotencyKey: randomUUID() })).toEqual({
      ok: true, value: { id, version: shared.version + 2, notRestored: 0 },
    });
    expect((await q('select actor_id from platform.saved_view_people where view_id = $1', [id])).rows).toEqual([{ actor_id: bob.id }]);
    expect((await q('select group_id from platform.saved_view_group_shares where view_id = $1', [id])).rows).toEqual([{ group_id: group.id }]);
    expect(await call(carol, 'getDefaultId', { key: KEY })).toBe(id);
    expect((await audits(['saved_view_restored'])).filter(row => row.subject_id === id).map(row => row.detail)).toEqual([
      { view_id: id, version: shared.version + 2, visibility: 'groups', not_restored: 0 },
    ]);
  });

  // #4481: the same operations the `/saved-views` store offers, for a private view of one of its menus.
  it('keeps a private inbox view the Core way: free names, last change first, versions, tombstone', async () => {
    const inbox = (name: string, page: string[][] = []) => menuDraft(name, { menuId: 'inbox', context: {}, page });
    const page = [['tab', 'mine'], ['filter.severity', 'high,critical'], ['not_a_key', 'kept']];
    const first = await save(alice, inbox('  Same name  ', page));
    expect(first).toMatchObject({ name: 'Same name', version: 1, visibility: { kind: 'private' }, page });
    const second = await save(alice, inbox('Same name'));
    const long = await save(alice, inbox('n'.repeat(121)));
    expect((await send(alice, URL, { version: 1, op: 'save', draft: inbox(' \t ') })).statusCode).toBe(422);
    const ids = async () => (await call(alice, 'list', { key: { menuId: 'inbox' } })).map((row: Any) => row.id ?? row.view?.id);
    await q('update platform.saved_views set updated_at_ms = case id when $1 then 1 when $2 then 2 else 3 end where id = any($3)', [
      first.id, second.id, [first.id, second.id, long.id],
    ]);
    expect(await ids()).toEqual([long.id, second.id, first.id]);

    const renamed = await call(alice, 'update', { id: first.id, expectedVersion: 1, patch: { name: 'Renamed' } });
    expect(renamed.value.view).toMatchObject({ name: 'Renamed', version: 2, page });
    expect(await ids()).toEqual([first.id, long.id, second.id]);
    expect(await call(alice, 'update', { id: first.id, expectedVersion: 1, patch: { name: 'Stale' } })).toMatchObject({ ok: false, reason: 'conflict' });

    expect(await call(alice, 'remove', { id: first.id, expectedVersion: 2, idempotencyKey: randomUUID() })).toMatchObject({ ok: true });
    expect(await ids()).toEqual([long.id, second.id]);
    expect((await q('select id from platform.saved_view_deletions where id = $1', [first.id])).rows).toHaveLength(1);
  });

  it('keeps the tombstone when a same-name condition set occupies its null menu', async () => {
    const view = await save(alice, condDraft('Undo name collision'));
    const { id } = view;
    const deleted = await call(alice, 'remove', { id, idempotencyKey: randomUUID() });
    const replacement = await save(alice, condDraft(view.name));
    const cmd = { id, expectedVersion: deleted.value.version, idempotencyKey: randomUUID() };
    expect(await call(alice, 'restore', cmd)).toEqual({ ok: false, reason: 'conflict', detail: 'name-collision' });
    expect((await q('select id, version from platform.saved_view_deletions where id = $1', [id])).rows).toEqual([{ id, version: deleted.value.version }]);
    expect(await call(alice, 'get', { id })).toBeNull();
    expect(await call(alice, 'get', { id: replacement.id })).toMatchObject({ view: { id: replacement.id } });
    expect((await q('select key from core.idempotency_keys where actor_id = $1 and key = $2', [alice.id, cmd.idempotencyKey])).rows).toEqual([]);
  });

  it.each(['occupied default', 'deleted group'] as const)('counts and discards skipped children for a %s', async (scenario) => {
    const view = await save(alice);
    const { id } = view;
    const group = (await call(alice, 'createGroup', { name: scenario, memberIds: [bob.id] })).value.group;
    await call(alice, 'setVisibility', { id, expectedVersion: view.version, visibility: { kind: 'groups', groupIds: [group.id] } });
    expect(await call(bob, 'setDefault', { key: KEY, id })).toEqual({ ok: true, value: null });
    const deleted = await call(alice, 'remove', { id, idempotencyKey: randomUUID() });
    let newerDefault: string | null = null;
    if (scenario === 'deleted group') {
      await q('delete from platform.saved_view_groups where id = $1', [group.id]);
    } else {
      newerDefault = (await save(bob)).id;
      expect(await call(bob, 'setDefault', { key: KEY, id: newerDefault })).toEqual({ ok: true, value: null });
    }
    expect(await call(alice, 'restore', { id, expectedVersion: deleted.value.version, idempotencyKey: randomUUID() })).toEqual({
      ok: true, value: { id, version: deleted.value.version + 1, notRestored: scenario === 'deleted group' ? 2 : 1 },
    });
    expect(await call(bob, 'getDefaultId', { key: KEY })).toBe(newerDefault);
    expect((await q('select view_id from platform.saved_view_defaults where view_id = $1', [id])).rows).toEqual([]);
    expect((await q('select view_id from platform.saved_view_deletion_defaults where view_id = $1', [id])).rows).toEqual([]);
    expect((await q('select view_id from platform.saved_view_deletion_group_shares where view_id = $1', [id])).rows).toEqual([]);
  });

  it('restores a recipient default after its replacement is explicitly unshared', async () => {
    const view = await save(alice);
    const visibility = { kind: 'people', userIds: [bob.id] };
    const shared = (await call(alice, 'setVisibility', { id: view.id, expectedVersion: view.version, visibility })).value.view;
    expect(await call(bob, 'setDefault', { key: KEY, id: shared.id })).toEqual({ ok: true, value: null });
    const deleted = await call(alice, 'remove', { id: shared.id, idempotencyKey: randomUUID() });
    const replacement = await save(alice);
    const newer = (await call(alice, 'setVisibility', { id: replacement.id, expectedVersion: replacement.version, visibility })).value.view;
    expect(await call(bob, 'setDefault', { key: KEY, id: newer.id })).toEqual({ ok: true, value: null });
    expect((await call(alice, 'setVisibility', { id: newer.id, expectedVersion: newer.version, visibility: { kind: 'private' } })).ok).toBe(true);
    expect(await call(alice, 'restore', { id: shared.id, expectedVersion: deleted.value.version, idempotencyKey: randomUUID() })).toEqual({
      ok: true, value: { id: shared.id, version: deleted.value.version + 1, notRestored: 0 },
    });
    expect(await call(bob, 'getDefaultId', { key: KEY })).toBe(shared.id);
  });

  it.each([
    ['owner', 'matching', 0],
    ['owner', 'stale', -1],
    ['workspace', 'matching', 0],
    ['workspace', 'stale', -1],
  ] as const)('hides a tombstone outside the caller’s %s with a %s version', async (boundary, _version, offset) => {
    const { id } = await save(alice);
    const deleted = await call(alice, 'remove', { id, idempotencyKey: randomUUID() });
    if (boundary === 'workspace') {
      await q('update platform.saved_view_deletions set workspace_id = $1 where id = $2', [foreignWorkspaceId, id]);
    }
    const caller = boundary === 'owner' ? admin : alice;
    expect(await call(caller, 'restore', {
      id, expectedVersion: deleted.value.version + offset, idempotencyKey: randomUUID(),
    })).toEqual({ ok: false, reason: 'invalid', detail: 'not-found' });
  });

  it.each(['remove', 'restore'] as const)('returns conflict when the destination id is occupied on %s', async (op) => {
    const { id, version } = await save(alice);
    await q(`insert into platform.saved_view_deletions
      (id, workspace_id, owner_id, kind, menu_id, my_menu, name, content, version, updated_at_ms, visibility_kind, approval, approval_note, pending, created_at, deleted_at, deleted_by)
      select v.id, v.workspace_id, v.owner_id, v.kind, v.menu_id, v.my_menu, v.name, v.content, v.version,
        v.updated_at_ms, v.visibility_kind, v.approval, v.approval_note, v.pending, v.created_at, now(), v.owner_id
      from platform.saved_views v where v.id = $1`, [id]);
    if (op === 'remove') {
      expect(await call(alice, 'setDefault', { key: KEY, id })).toEqual({ ok: true, value: null });
      await q('insert into platform.saved_view_deletion_defaults select view_id, workspace_id, actor_id, menu_key from platform.saved_view_defaults where view_id = $1', [id]);
    }
    expect(await call(alice, op, { id, expectedVersion: version, idempotencyKey: randomUUID() })).toEqual({ ok: false, reason: 'conflict' });
    expect((await q('select version from platform.saved_view_deletions where id = $1', [id])).rows).toEqual([{ version }]);
    expect(await call(alice, 'get', { id })).toMatchObject({ view: { id, version } });
    if (op === 'remove') expect(await call(alice, 'getDefaultId', { key: KEY })).toBe(id);
  });

  it('checks versions on both moves and replays unversioned delete and restore receipts', async () => {
    const { id, version } = await save(alice);
    const remove = { id, idempotencyKey: randomUUID() };
    expect(await call(alice, 'remove', { ...remove, expectedVersion: version + 1 })).toEqual({ ok: false, reason: 'conflict', detail: 'view-changed' });
    const deleted = { ok: true, value: { id, version: version + 1 } };
    expect(await call(alice, 'remove', remove)).toEqual(deleted);
    expect(await call(alice, 'remove', { ...remove, idempotencyKey: remove.idempotencyKey.toUpperCase() })).toEqual(deleted);
    const restore = { id, expectedVersion: version + 1, idempotencyKey: randomUUID() };
    expect(await call(alice, 'restore', { ...restore, expectedVersion: version })).toEqual({ ok: false, reason: 'conflict', detail: 'view-changed' });
    const restored = { ok: true, value: { id, version: version + 2, notRestored: 0 } };
    expect(await call(alice, 'restore', restore)).toEqual(restored);
    expect(await call(alice, 'restore', restore)).toEqual(restored);
    expect(await call(alice, 'remove', remove)).toEqual(deleted);
    expect(await call(alice, 'get', { id })).toMatchObject({ view: { version: version + 2 } });
    for (const [key, receipt] of [[remove.idempotencyKey, deleted], [restore.idempotencyKey, restored]]) {
      expect((await q('select response_body from core.idempotency_keys where actor_id = $1 and key = $2', [alice.id, key])).rows)
        .toEqual([{ response_body: receipt }]);
    }
    expect((await audits(['saved_view_restored'])).filter(row => row.subject_id === id)).toEqual([]);
  });

  describe('save idempotencyKey (#4803)', () => {
    it('replays a committed save whose answer was lost, ignores key order/name spaces/UUID case, and stores only { id }', async () => {
      const key = randomUUID();
      const firstDraft = {
        schemaVersion: 1,
        kind: 'menu-view',
        name: '  Lost reply save  ',
        menuId: MENU,
        menuSchemaVersion: 1,
        context: { from: '2026-01-01T00:00:00', to: '2026-01-02T00:00:00' },
        page: { b: ['2'], a: ['1'] },
        chartOptions: { z: 1, a: 2 },
        layout: { y: 2, x: 1 },
        panels: null,
      };
      const reorderedDraft = {
        panels: null,
        layout: { x: 1, y: 2 },
        chartOptions: { a: 2, z: 1 },
        page: { a: ['1'], b: ['2'] },
        context: { to: '2026-01-02T00:00:00', from: '2026-01-01T00:00:00' },
        menuSchemaVersion: 1,
        menuId: MENU,
        name: 'Lost reply save',
        kind: 'menu-view',
        schemaVersion: 1,
      };
      // First request commits on the server; client discards the reply and retries.
      const committed = await send(alice, URL, { version: 1, op: 'save', draft: firstDraft, idempotencyKey: key });
      expect(committed.statusCode).toBe(200);
      const replay = await call(alice, 'save', { draft: reorderedDraft, idempotencyKey: key.toUpperCase() });
      expect(replay.ok).toBe(true);
      const id = replay.value.view.id as string;
      expect(replay.value.view).toMatchObject({ id, name: 'Lost reply save', version: 1 });
      expect((await q('select id from platform.saved_views where owner_id = $1 and name = $2', [alice.id, 'Lost reply save'])).rows)
        .toEqual([{ id }]);
      expect((await q('select response_body from core.idempotency_keys where actor_id = $1 and key = $2', [alice.id, key.toLowerCase()])).rows)
        .toEqual([{ response_body: { id } }]);
    });

    it('deduplicates two overlapping save requests with the same key into one row', async () => {
      const key = randomUUID();
      const draft = menuDraft(`overlap-${n++}`);
      const [first, second] = await Promise.all([
        call(alice, 'save', { draft, idempotencyKey: key }),
        call(alice, 'save', { draft, idempotencyKey: key }),
      ]);
      expect(first.ok && second.ok).toBe(true);
      expect(second.value.view.id).toBe(first.value.view.id);
      expect((await q('select id from platform.saved_views where owner_id = $1 and name = $2', [alice.id, draft.name])).rows)
        .toEqual([{ id: first.value.view.id }]);
    });

    it('refuses key reuse with another draft or with a remove key, isolates actors, and leaves no receipt on refusal', async () => {
      const refusedKey = randomUUID();
      expect(await call(alice, 'save', { draft: menuDraft('bad\u0000name'), idempotencyKey: refusedKey }))
        .toEqual({ ok: false, reason: 'invalid', detail: 'unicode' });
      expect((await q('select key from core.idempotency_keys where actor_id = $1 and key = $2', [alice.id, refusedKey])).rows)
        .toEqual([]);

      const draft = menuDraft(`reused-${n++}`);
      const created = await call(alice, 'save', { draft, idempotencyKey: refusedKey });
      expect(created.ok).toBe(true);
      expect(await call(alice, 'save', { draft: menuDraft(`different-${n++}`), idempotencyKey: refusedKey }))
        .toEqual({ ok: false, reason: 'invalid', detail: 'idempotency-key-reused' });

      const bobSave = await call(bob, 'save', { draft, idempotencyKey: refusedKey });
      expect(bobSave.ok).toBe(true);
      expect(bobSave.value.view.id).not.toBe(created.value.view.id);
      expect(bobSave.value.view.ownerId).toBe(bob.id);

      const removeKey = randomUUID();
      const removed = await call(alice, 'remove', { id: created.value.view.id, idempotencyKey: removeKey });
      expect(removed.ok).toBe(true);
      expect(await call(alice, 'save', { draft: menuDraft(`after-remove-${n++}`), idempotencyKey: removeKey }))
        .toEqual({ ok: false, reason: 'invalid', detail: 'idempotency-key-reused' });
    });

    it('replays current state after update and sharing, returns not-found after delete, and replays again after restore', async () => {
      const key = randomUUID();
      const draft = menuDraft(`lifecycle-${n++}`);
      const first = await call(alice, 'save', { draft, idempotencyKey: key });
      expect(first.ok).toBe(true);
      const id = first.value.view.id as string;

      const updated = await call(alice, 'update', { id, expectedVersion: 1, patch: { name: `${draft.name}-v2` } });
      expect(updated.ok).toBe(true);
      const shared = await call(alice, 'setVisibility', {
        id, expectedVersion: updated.value.view.version, visibility: { kind: 'people', userIds: [bob.id] },
      });
      expect(shared.ok).toBe(true);
      const replayAfterShare = await call(alice, 'save', { draft, idempotencyKey: key });
      expect(replayAfterShare).toEqual(shared);

      const deleted = await call(alice, 'remove', { id, expectedVersion: shared.value.view.version, idempotencyKey: randomUUID() });
      expect(deleted.ok).toBe(true);
      expect(await call(alice, 'save', { draft, idempotencyKey: key }))
        .toEqual({ ok: false, reason: 'invalid', detail: 'not-found' });
      expect((await q('select id from platform.saved_views where id = $1', [id])).rows).toEqual([]);

      const restored = await call(alice, 'restore', { id, expectedVersion: deleted.value.version, idempotencyKey: randomUUID() });
      expect(restored.ok).toBe(true);
      const replayAfterRestore = await call(alice, 'save', { draft, idempotencyKey: key });
      expect(replayAfterRestore.ok).toBe(true);
      expect(replayAfterRestore.value.view).toMatchObject({
        id,
        name: `${draft.name}-v2`,
        version: restored.value.version,
        visibility: { kind: 'people', userIds: [bob.id] },
      });
    });

    it('replays a saved view whose panels payload exceeds 16 KiB because the receipt stores only { id }', async () => {
      const key = randomUUID();
      const largePanels = {
        version: 1,
        instances: [
          {
            id: 'p1',
            source: { kind: 'declared', panel: 'trend' },
            inputs: [],
            outputs: [{ key: 'sel', dimension: 'equipment', shape: 'set' }],
          },
          {
            id: 'p2',
            source: { kind: 'declared', panel: 'detail' },
            inputs: [
              {
                key: 'in1',
                from: 'p1.sel',
                mode: 'hold',
                value: {
                  shape: 'set',
                  values: Array.from({ length: 1500 }, (_, i) => `eqp-${String(i).padStart(6, '0')}-padding`),
                },
              },
            ],
            outputs: [],
          },
        ],
      };
      expect(Buffer.byteLength(JSON.stringify(largePanels), 'utf8')).toBeGreaterThan(24 * 1024);
      const draft = menuDraft(`large-panels-${n++}`, { panels: largePanels });
      const first = await call(alice, 'save', { draft, idempotencyKey: key });
      expect(first.ok).toBe(true);
      const replay = await call(alice, 'save', { draft, idempotencyKey: key });
      expect(replay).toEqual(first);
      expect((await q('select response_body from core.idempotency_keys where actor_id = $1 and key = $2', [alice.id, key])).rows)
        .toEqual([{ response_body: { id: first.value.view.id } }]);
    });
  });

  afterAll(async () => {
    if (actorIds.length > 0) {
      for (const table of ['saved_view_deletion_people', 'saved_view_deletion_group_shares', 'saved_view_deletion_defaults']) {
        await q(`delete from platform.${table} where view_id in (select id from platform.saved_view_deletions where owner_id = any($1))`, [actorIds]);
      }
      for (const [table, column] of [
        ['platform.saved_view_imports', 'actor_id'],
        ['platform.saved_view_deletions', 'owner_id'],
        ['core.idempotency_keys', 'actor_id'],
        ['platform.saved_view_defaults', 'actor_id'],
        ['platform.saved_views', 'owner_id'],
        ['platform.saved_view_groups', 'created_by'],
        ['core.audit_log', 'actor_id'],
        ['permission.permission_grants', 'actor_id'],
        ['permission.permission_denies', 'actor_id'],
        ['core.sessions', 'actor_id'],
      ] as const) {
        await q(`delete from ${table} where ${column} = any($1)`, [actorIds]);
      }
      await q('delete from platform.saved_view_group_members where actor_id = any($1)', [actorIds]);
      await q('delete from platform.saved_view_people where actor_id = any($1)', [actorIds]);
      await q('delete from core.actors where id = any($1)', [actorIds]);
    }
    for (const id of workspaceIds) {
      await q('delete from platform.saved_view_groups where workspace_id = $1', [id]);
      await q('delete from platform.saved_views where workspace_id = $1', [id]);
      await q('delete from core.actors where workspace_id = $1', [id]);
      await q('delete from core.workspaces where id = $1', [id]);
    }
    await q('delete from core.rate_limits');
    await app?.close();
    await dbHandle?.close();
    await migrate?.close();
  });

  it('the new audit events are in the closed vocabulary', () => {
    for (const t of [
      'saved_view_official_requested',
      'saved_view_official_approved',
      'saved_view_official_rejected',
      'saved_view_official_revoked',
      'saved_view_visibility_changed',
      'saved_view_group_created',
      'saved_view_group_updated',
      'saved_view_import_submitted',
    ]) {
      expect(Object.hasOwn(CORE_AUDIT_EVENTS, t), t).toBe(true);
    }
  });

  it.each(['private', 'people', 'groups', 'official'] as const)(
    'owner deletion of %s view audits only shared metadata', async (visibility) => {
      let v = await save(alice, menuDraft('synthetic deleted view'));
      if (visibility === 'official') {
        const requested = await call(alice, 'requestOfficial', { id: v.id, expectedVersion: v.version });
        v = (await call(admin, 'decide', { id: v.id, expectedVersion: requested.value.view.version, decision: 'approve' })).value.view;
      } else if (visibility !== 'private') {
        const audience = visibility === 'people'
          ? { kind: 'people', userIds: [bob.id] }
          : { kind: 'groups', groupIds: [(await call(alice, 'createGroup', { name: 'synthetic deletion group', memberIds: [bob.id] })).value.group.id] };
        v = (await call(alice, 'setVisibility', { id: v.id, expectedVersion: v.version, visibility: audience })).value.view;
      }
      const before = await audits(['saved_view_deleted']);
      expect((await call(bob, 'remove', { id: v.id })).ok).toBe(false);
      expect(await audits(['saved_view_deleted'])).toEqual(before);
      expect((await call(alice, 'remove', { id: v.id })).ok).toBe(true);
      const events = (await audits(['saved_view_deleted'])).filter(row => row.subject_id === v.id);
      expect(events.map(row => row.detail)).toEqual(visibility === 'private' ? [] : [{ view_id: v.id, version: v.version, visibility }]);
      expect(await call(alice, 'get', { id: v.id })).toBeNull();
    },
  );

  describe('transport and identity', () => {
    it('session user id, ownerId, lookup, search and sharing targets are one id (core.actors.id)', async () => {
      const boot = await app.inject({
        method: 'GET',
        url: '/api/v1/platform/bootstrap',
        headers: { cookie: `${SESSION_COOKIE_NAME}=${alice.cookie}` },
      });
      expect(boot.json().session.user.id).toBe(alice.id);
      const view = await save(alice);
      expect(view.ownerId).toBe(alice.id);
      const lookup = await send(alice, '/api/v1/platform/people/lookup', {
        ids: [bob.id, 'not-a-uuid', '00000000-0000-4000-8000-000000000000', alice.id],
      });
      expect(lookup.statusCode).toBe(200);
      expect(lookup.headers['cache-control']).toBe('no-store');
      expect(
        lookup
          .json()
          .items.map((i: Any) => i.userId)
          .sort(),
      ).toEqual([alice.id, bob.id].sort());
      expect(lookup.json().items.every((i: Any) => i.affiliation === 'Mock Department')).toBe(true);
      const found = await call(alice, 'searchPeople', { query: 'Bob Lee' });
      expect(found.map((p: Any) => p.userId)).toContain(bob.id);
      const shared = await call(alice, 'setVisibility', {
        id: view.id,
        visibility: {
          kind: 'people',
          userIds: [found.find((p: Any) => p.userId === bob.id).userId],
        },
        expectedVersion: view.version,
      });
      expect(shared.ok).toBe(true);
      expect((await call(bob, 'get', { id: view.id })).view.id).toBe(view.id);
    });

    it('people lookup (read-only) works with the cookie alone, in the exact adapter call shape; commands still need CSRF', async () => {
      const lookup = await app.inject({
        method: 'POST',
        url: '/api/v1/platform/people/lookup',
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${alice.cookie}`,
          'content-type': 'application/json',
        },
        payload: JSON.stringify({ ids: [bob.id] }),
      });
      expect(lookup.statusCode).toBe(200);
      expect(lookup.headers['cache-control']).toBe('no-store');
      expect(lookup.json().items.map((i: Any) => i.userId)).toEqual([bob.id]);
      const anon = await app.inject({
        method: 'POST',
        url: '/api/v1/platform/people/lookup',
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({ ids: [bob.id] }),
      });
      expect(anon.statusCode).toBe(401);
      const command = await app.inject({
        method: 'POST',
        url: URL,
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${alice.cookie}`,
          'content-type': 'application/json',
        },
        payload: JSON.stringify({ version: 1, op: 'listGroups' }),
      });
      expect(command.statusCode).toBe(403);
    });

    it('a forged identity or a missing CSRF token never reaches the store', async () => {
      const before = await rowSnapshot();
      const forged = await send(alice, URL, {
        version: 1,
        op: 'save',
        draft: { ...condDraft('x'), ownerId: bob.id },
      });
      expect(forged.statusCode).toBe(422);
      expect((await send(alice, URL, { version: 1, op: 'listGroups' }, 'wrong')).statusCode).toBe(
        403,
      );
      expect(await rowSnapshot()).toBe(before);
    });
  });

  describe('views and object ACL', () => {
    it('list is menu-filtered, private foreign views are not enumerated, a known id is denied (id/reason only), a missing one is null', async () => {
      const mine = await save(alice, menuDraft('alice private'));
      const cond = await save(alice, condDraft('alice cond'));
      const aliceList = await call(alice, 'list', { key: KEY });
      expect(aliceList.map((i: Any) => i.view.id)).toContain(mine.id);
      expect(aliceList.map((i: Any) => i.view.id)).not.toContain(cond.id);
      expect(
        (await call(alice, 'list', { key: { menuId: null } })).map((i: Any) => i.view.id),
      ).toContain(cond.id);
      expect((await call(bob, 'list', { key: KEY })).map((i: Any) => i.view?.id)).not.toContain(
        mine.id,
      );
      expect(await call(bob, 'get', { id: mine.id })).toEqual({
        id: mine.id,
        denied: true,
        reason: 'no-access',
      });
      expect(await call(bob, 'get', { id: '00000000-0000-4000-8000-000000000000' })).toBeNull();
      expect(await call(bob, 'get', { id: 'opaque-not-a-uuid' })).toBeNull();
      expect((await call(bob, 'remove', { id: mine.id })).reason).toBe('invalid');
    });

    it('another workspace’s view and members never appear', async () => {
      const foreign = await insertActorRow(dbHandle, {
        workspaceId: foreignWorkspaceId,
        externalId: `${PREFIX}-foreign-a`,
        displayName: `${PREFIX} Foreign Kim`,
        roleLevel: 'user',
      });
      const row = await q(
        `insert into platform.saved_views (workspace_id, owner_id, kind, menu_id, name, content, updated_at_ms, visibility_kind, approval) values ($1, $2, 'menu-view', $3, 'foreign official', '{"context":{}}', 1, 'official', 'approved') returning id`,
        [foreignWorkspaceId, foreign.id, MENU],
      );
      const foreignViewId = row.rows[0].id as string;
      expect((await call(alice, 'list', { key: KEY })).map((i: Any) => i.view?.id)).not.toContain(
        foreignViewId,
      );
      expect(await call(alice, 'get', { id: foreignViewId })).toBeNull();
      expect(
        (await send(alice, '/api/v1/platform/people/lookup', { ids: [foreign.id] })).json().items,
      ).toEqual([]);
      expect(await call(alice, 'searchPeople', { query: 'Foreign Kim' })).toEqual([]);
      const mine = await save(alice);
      const res = await call(alice, 'setVisibility', {
        id: mine.id,
        visibility: { kind: 'people', userIds: [foreign.id] },
        expectedVersion: mine.version,
      });
      expect(res).toEqual({ ok: false, reason: 'invalid', detail: 'unknown person' });
      const grp = await q(
        `insert into platform.saved_view_groups (workspace_id, name, created_by) values ($1, 'foreign grp', $2) returning id`,
        [foreignWorkspaceId, foreign.id],
      );
      expect(
        (
          await call(alice, 'setVisibility', {
            id: mine.id,
            visibility: { kind: 'groups', groupIds: [grp.rows[0].id] },
            expectedVersion: mine.version,
          })
        ).detail,
      ).toBe('unknown group');
      expect(
        (await call(alice, 'createGroup', { name: 'x', memberIds: [foreign.id] })).detail,
      ).toBe('unknown person');
    });

    it('update: expectedVersion conflict leaves rows and audits unchanged; a no-op keeps the version; owner-only remove', async () => {
      const v = await save(alice, menuDraft('before'));
      const ok = await call(alice, 'update', {
        id: v.id,
        patch: { name: 'after' },
        expectedVersion: v.version,
      });
      expect(ok.value.view).toMatchObject({ name: 'after', version: v.version + 1 });
      const snap = await rowSnapshot();
      const auditCount = (await audits()).length;
      expect(
        await call(alice, 'update', {
          id: v.id,
          patch: { name: 'stale' },
          expectedVersion: v.version,
        }),
      ).toEqual({ ok: false, reason: 'conflict' });
      const same = await call(alice, 'update', {
        id: v.id,
        patch: { name: 'after' },
        expectedVersion: v.version + 1,
      });
      expect(same.value.view.version).toBe(v.version + 1);
      expect(await rowSnapshot()).toBe(snap);
      expect((await audits()).length).toBe(auditCount);
      expect(
        (
          await call(alice, 'update', {
            id: v.id,
            patch: { name: '   ' },
            expectedVersion: v.version + 1,
          })
        ).reason,
      ).toBe('invalid');
      expect(
        (
          await send(alice, URL, {
            version: 1,
            op: 'update',
            id: v.id,
            patch: { rows: [] },
            expectedVersion: v.version + 1,
          })
        ).statusCode,
      ).toBe(422);
      expect((await call(alice, 'remove', { id: v.id })).ok).toBe(true);
      expect(await call(alice, 'get', { id: v.id })).toBeNull();
    });

    it('round-trips table groups, rejects nested extras, and refuses tables on condition sets (#2492)', async () => {
      const tables = { draftList: { groups: { basis: '[]', items: [{ id: 'u:g', label: 'G', members: ['a'], width: 60 }] } } };
      const v = await save(alice, menuDraft('table groups', { tables }));
      expect(v.tables).toEqual(tables);
      expect((await call(alice, 'get', { id: v.id })).view.tables).toEqual(tables);
      const updated = await call(alice, 'update', { id: v.id, expectedVersion: v.version, patch: { tables: { draftList: {} } } });
      expect(updated).toMatchObject({ ok: true, value: { view: { tables: { draftList: {} } } } });
      expect((await call(alice, 'get', { id: v.id })).view.tables).toEqual({ draftList: {} });
      expect((await q('select content from platform.saved_views where id = $1', [v.id])).rows[0]?.content.tables).toEqual({ draftList: {} });
      const malformed = await send(alice, URL, { version: 1, op: 'update', id: v.id, expectedVersion: updated.value.view.version, patch: { tables: { draftList: { extra: 'refuse' } } } });
      expect(malformed.statusCode).toBe(422);
      const c = await save(alice, condDraft('no tables'));
      expect(await call(alice, 'update', { id: c.id, expectedVersion: c.version, patch: { tables: {} } })).toMatchObject({ ok: false, reason: 'invalid', detail: 'a condition set has no page' });
    });

    it('a condition set refuses page fields; a forbidden page key is invalid', async () => {
      const c = await save(alice, condDraft('c'));
      expect(
        (await call(alice, 'update', { id: c.id, patch: { page: [] }, expectedVersion: c.version }))
          .detail,
      ).toBe('a condition set has no page');
      const m = await save(alice);
      // transient UI state is refused by the wire schema itself (HTTP validation), before any store access
      expect(
        (
          await send(alice, URL, {
            version: 1,
            op: 'update',
            id: m.id,
            patch: { chartOptions: { zoomLevel: 3 } },
            expectedVersion: m.version,
          })
        ).statusCode,
      ).toBe(422);
    });
  });

  describe('sharing paths', () => {
    it('people ∪ group ∪ owner: cutting one path keeps the others; denied after all are cut', async () => {
      const v = await save(alice);
      const g = (await call(alice, 'createGroup', { name: `${PREFIX} g1`, memberIds: [bob.id] }))
        .value.group;
      const shared = await call(alice, 'setVisibility', {
        id: v.id,
        visibility: { kind: 'groups', groupIds: [g.id] },
        expectedVersion: v.version,
      });
      expect(shared.ok).toBe(true);
      expect((await call(bob, 'get', { id: v.id })).view.id).toBe(v.id);
      expect((await call(carol, 'get', { id: v.id })).denied).toBe(true);
      await call(alice, 'updateGroup', { id: g.id, patch: { removeMembers: [bob.id] } });
      expect((await call(bob, 'get', { id: v.id })).denied).toBe(true);
      await call(alice, 'updateGroup', { id: g.id, patch: { addMembers: [bob.id] } });
      expect((await call(bob, 'get', { id: v.id })).view.id).toBe(v.id);
      const toPeople = await call(alice, 'setVisibility', {
        id: v.id,
        visibility: { kind: 'people', userIds: [bob.id] },
        expectedVersion: shared.value.view.version,
      });
      expect(toPeople.ok).toBe(true);
      await call(alice, 'updateGroup', { id: g.id, patch: { removeMembers: [bob.id] } });
      expect((await call(bob, 'get', { id: v.id })).view.id).toBe(v.id);
      const priv = await call(alice, 'setVisibility', {
        id: v.id,
        visibility: { kind: 'private' },
        expectedVersion: toPeople.value.view.version,
      });
      expect(priv.ok).toBe(true);
      expect((await call(bob, 'get', { id: v.id })).denied).toBe(true);
      const rows = await q(
        'select count(*)::int as n from platform.saved_view_people p where p.view_id = $1',
        [v.id],
      );
      expect(rows.rows[0].n).toBe(0);
    });

    it('a group member sees but cannot edit or share; a group manager can; groups are objects of the viewer’s visibility', async () => {
      const g = (await call(alice, 'createGroup', { name: `${PREFIX} g2`, memberIds: [bob.id] }))
        .value.group;
      const v = await save(alice);
      await call(alice, 'setVisibility', {
        id: v.id,
        visibility: { kind: 'groups', groupIds: [g.id] },
        expectedVersion: v.version,
      });
      const asBob = await call(bob, 'get', { id: v.id });
      expect(asBob.capabilities).toMatchObject({ canView: true, canEdit: false, canShare: false });
      expect(
        (
          await call(bob, 'update', {
            id: v.id,
            patch: { name: 'hijack' },
            expectedVersion: asBob.view.version,
          })
        ).reason,
      ).toBe('forbidden');
      expect(
        (
          await call(bob, 'setVisibility', {
            id: v.id,
            visibility: { kind: 'private' },
            expectedVersion: asBob.view.version,
          })
        ).reason,
      ).toBe('forbidden');
      // carol cannot see group g (not a member), so she cannot be given a view through it by someone else, nor learn it exists
      const cv = await save(carol);
      expect(
        (
          await call(carol, 'setVisibility', {
            id: cv.id,
            visibility: { kind: 'groups', groupIds: [g.id] },
            expectedVersion: cv.version,
          })
        ).detail,
      ).toBe('unknown group');
    });

    it('sharing to non-uuid, unknown and oversize targets is invalid without leaking, never a 500', async () => {
      const v = await save(alice);
      for (const userIds of [
        ['not-a-uuid'],
        ['00000000-0000-4000-8000-000000000001'],
        ['a\u0000b'],
      ]) {
        expect(
          (
            await call(alice, 'setVisibility', {
              id: v.id,
              visibility: { kind: 'people', userIds },
              expectedVersion: v.version,
            })
          ).reason,
        ).toBe('invalid');
      }
      const many = Array.from(
        { length: 201 },
        (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      );
      expect(
        (
          await call(alice, 'setVisibility', {
            id: v.id,
            visibility: { kind: 'people', userIds: many },
            expectedVersion: v.version,
          })
        ).detail,
      ).toBe('too-many-people');
      expect(
        (
          await call(alice, 'setVisibility', {
            id: v.id,
            visibility: { kind: 'official' },
            expectedVersion: v.version,
          })
        ).detail,
      ).toBe('use requestOfficial');
    });

    it('a no-op share change and a concurrent pair with the same expectedVersion write one change and one audit', async () => {
      const v = await save(alice);
      const [a, b] = await Promise.all([
        call(alice, 'setVisibility', {
          id: v.id,
          visibility: { kind: 'people', userIds: [bob.id] },
          expectedVersion: v.version,
        }),
        call(alice, 'setVisibility', {
          id: v.id,
          visibility: { kind: 'people', userIds: [carol.id] },
          expectedVersion: v.version,
        }),
      ]);
      expect([a.ok, b.ok].sort()).toEqual([false, true]);
      expect([a, b].find((r) => !r.ok)).toEqual({ ok: false, reason: 'conflict' });
      expect(
        (await audits(['saved_view_visibility_changed'])).filter((r) => r.subject_id === v.id),
      ).toHaveLength(1);
      const winner = a.ok ? a : b;
      const again = await call(alice, 'setVisibility', {
        id: v.id,
        visibility: winner.value.view.visibility,
        expectedVersion: winner.value.view.version,
      });
      expect(again.value.view.version).toBe(winner.value.view.version);
      expect(
        (await audits(['saved_view_visibility_changed'])).filter((r) => r.subject_id === v.id),
      ).toHaveLength(1);
    });
  });

  describe('official approval', () => {
    it('refuses a reachable non-owner before checking custom-group kind or version', async () => {
      const view = await save(alice, { schemaVersion: 1, kind: 'custom-group', name: 'Withdrawal targets', savedScopeId: 'S', target: { fixed: ['e1'] } });
      const audience = await call(alice, 'createGroup', { name: 'Withdrawal readers', memberIds: [bob.id] });
      const shared = await call(alice, 'setVisibility', { id: view.id, visibility: { kind: 'groups', groupIds: [audience.value.group.id] }, expectedVersion: view.version });
      expect(shared.ok).toBe(true);
      expect(await call(bob, 'get', { id: view.id })).toMatchObject({ view: { id: view.id, kind: 'custom-group' } });
      for (const expectedVersion of [shared.value.view.version, view.version]) {
        expect(await call(bob, 'withdraw', { id: view.id, expectedVersion })).toMatchObject({ ok: false, reason: 'forbidden' });
      }
      expect(await call(alice, 'withdraw', { id: view.id, expectedVersion: shared.value.view.version }))
        .toEqual({ ok: false, reason: 'invalid', detail: 'custom-group-approval' });
    });

    it('only the owner requests or withdraws a shared view, at the pending version', async () => {
      const v = await save(alice);
      const visibility = { kind: 'people', userIds: [bob.id] };
      const share = await call(alice, 'setVisibility', { id: v.id, expectedVersion: v.version, visibility });
      const expectedVersion = share.value.view.version;
      expect(await call(bob, 'requestOfficial', { id: v.id, expectedVersion })).toMatchObject({ ok: false, reason: 'forbidden' });
      const pending = await call(alice, 'requestOfficial', { id: v.id, expectedVersion });
      const at = { id: v.id, expectedVersion: pending.value.view.version };
      expect(pending.value.capabilities.canWithdraw).toBe(true);
      for (const actor of [bob, admin]) {
        expect((await call(actor, 'get', { id: v.id })).capabilities.canWithdraw).toBe(false);
        expect(await call(actor, 'withdraw', at)).toMatchObject({ ok: false, reason: 'forbidden' });
      }
      expect(await call(dev, 'withdraw', at)).toMatchObject({ ok: false, reason: 'forbidden' });
      expect(await call(dev, 'withdraw', { ...at, id: '00000000-0000-4000-8000-000000000000' }))
        .toEqual(await call(dev, 'withdraw', at));
      expect(await call(alice, 'withdraw', { ...at, expectedVersion })).toMatchObject({ ok: false, reason: 'conflict' });
      const withdrawn = await call(alice, 'withdraw', at);
      expect(withdrawn).toMatchObject({ ok: true, value: { view: { approval: 'none', visibility, version: at.expectedVersion + 1 }, capabilities: { canWithdraw: false } } });
      expect((await call(bob, 'get', { id: v.id })).view.approval).toBe('none');
      expect(await call(alice, 'withdraw', { ...at, expectedVersion: withdrawn.value.view.version })).toMatchObject({ ok: false, reason: 'invalid', detail: 'approval-state' });
      const events = (await audits(['saved_view_official_withdrawn'])).filter((r) => r.subject_id === v.id);
      expect(events.map((r) => r.detail)).toEqual([{ view_id: v.id, version: withdrawn.value.view.version }]);
    });

    it('withdrawing an official edit restores the approved copy and removes the request', async () => {
      const v = await save(alice, menuDraft('published source'));
      const pending = await call(alice, 'requestOfficial', { id: v.id, expectedVersion: v.version });
      const approved = await call(admin, 'decide', { id: v.id, expectedVersion: pending.value.view.version, decision: 'approve', note: 'approved copy' });
      const proposal = await call(alice, 'update', { id: v.id, expectedVersion: approved.value.view.version, patch: { name: 'unapproved edit' } });
      expect((await call(alice, 'get', { id: v.id })).view.name).toBe('unapproved edit');
      const withdrawn = await call(alice, 'withdraw', { id: v.id, expectedVersion: proposal.value.view.version });
      expect(withdrawn).toMatchObject({ ok: true, value: { view: { name: v.name, approval: 'approved', approvalNote: 'approved copy', visibility: { kind: 'official' } } } });
      expect((await call(admin, 'listApprovalRequests', { key: KEY })).find((r: Any) => r.viewId === v.id)).toBeUndefined();
      expect((await call(bob, 'get', { id: v.id })).view.name).toBe(v.name);
    });

    it.each([undefined, '', ' \t '])('refuses a blank reject reason (%j) without a write or audit', async (note) => {
      const v = await save(alice);
      const pending = await call(alice, 'requestOfficial', { id: v.id, expectedVersion: v.version });
      const fields = { id: v.id, decision: 'reject', note, expectedVersion: pending.value.view.version };
      expect(await call(alice, 'decide', { ...fields, note: 'reason' })).toMatchObject({ ok: false, reason: 'forbidden' });
      expect(await call(admin, 'decide', fields)).toMatchObject({ ok: false, reason: 'invalid', detail: 'note' });
      expect(await call(alice, 'get', { id: v.id })).toEqual(pending.value);
      expect((await audits(['saved_view_official_rejected'])).filter((r) => r.subject_id === v.id)).toHaveLength(0);
    });

    it('saving the contents of an official view as a copy starts private and unofficial', async () => {
      const v = await save(alice, menuDraft('copy source'));
      const pending = await call(alice, 'requestOfficial', { id: v.id, expectedVersion: v.version });
      await call(admin, 'decide', { id: v.id, expectedVersion: pending.value.view.version, decision: 'approve' });
      const source = (await call(bob, 'get', { id: v.id })).view;
      const copy = await save(bob, menuDraft('private copy', { context: source.context }));
      expect(copy).toMatchObject({ ownerId: bob.id, approval: 'none', visibility: { kind: 'private' }, context: source.context });
      expect(copy.id).not.toBe(source.id);
    });

    it('request → pending (visibility unchanged) → approve publishes; developer role alone and the plain owner cannot approve', async () => {
      const v = await save(alice, menuDraft('to publish'));
      const req = await call(alice, 'requestOfficial', { id: v.id, expectedVersion: v.version });
      expect(req.value.view).toMatchObject({
        approval: 'pending',
        visibility: { kind: 'private' },
      });
      expect(
        (
          await call(alice, 'requestOfficial', {
            id: v.id,
            expectedVersion: req.value.view.version,
          })
        ).detail,
      ).toBe('approval-state');
      expect((await call(bob, 'get', { id: v.id })).denied).toBe(true);
      expect((await call(dev, 'get', { id: v.id })).denied).toBe(true);
      expect((await call(admin, 'get', { id: v.id })).capabilities.canApprove).toBe(true);
      const version = req.value.view.version;
      expect(
        (await call(alice, 'decide', { id: v.id, decision: 'approve', expectedVersion: version }))
          .reason,
      ).toBe('forbidden');
      const missingId = randomUUID();
      for (const actor of [dev, bob]) {
        for (const id of [v.id, missingId]) {
          expect(await call(actor, 'decide', { id, decision: 'approve', expectedVersion: version }))
            .toEqual({ ok: false, reason: 'forbidden' });
        }
      }
      const approved = await call(admin, 'decide', {
        id: v.id,
        decision: 'approve',
        note: ' ok ',
        expectedVersion: version,
      });
      expect(approved.value.view).toMatchObject({
        approval: 'approved',
        visibility: { kind: 'official' },
        approvalNote: 'ok',
        ownerId: alice.id,
      });
      expect((await call(bob, 'get', { id: v.id })).view).toMatchObject({
        name: 'to publish',
        approval: 'approved',
      });
      const kinds = (
        await audits(['saved_view_official_requested', 'saved_view_official_approved'])
      )
        .filter((r) => r.subject_id === v.id)
        .map((r) => r.event_type);
      expect(kinds).toEqual(['saved_view_official_requested', 'saved_view_official_approved']);
    });

    it('concurrent approvals with the same expectedVersion: one wins, one conflict, one audit', async () => {
      const v = await save(alice);
      const r = await call(alice, 'requestOfficial', { id: v.id, expectedVersion: v.version });
      const [a, b] = await Promise.all([
        call(admin, 'decide', {
          id: v.id,
          decision: 'approve',
          expectedVersion: r.value.view.version,
        }),
        call(admin2, 'decide', {
          id: v.id,
          decision: 'approve',
          expectedVersion: r.value.view.version,
        }),
      ]);
      expect([a.ok, b.ok].sort()).toEqual([false, true]);
      expect([a, b].find((x) => !x.ok).reason).toBe('conflict');
      expect(
        (await audits(['saved_view_official_approved'])).filter((x) => x.subject_id === v.id),
      ).toHaveLength(1);
    });

    async function grantApprover(recipient: Acct, space = APPROVAL_SPACE) {
      return send(admin, '/permissions/grants', {
        actor_id: recipient.id, capability: 'saved_view.approve', scope_kind: 'space', scope_space: space,
        reason: 'Saved View approval',
      });
    }

    async function request(owner: Acct, draft: Record<string, unknown>) {
      const view = await save(owner, draft);
      return (await call(owner, 'requestOfficial', { id: view.id, expectedVersion: view.version })).value.view;
    }

    describe('approved copy in the approval queue (#3251)', () => {
      async function proposeEdit() {
        const first = await request(alice, menuDraft('Published copy'));
        const approved = await call(admin, 'decide', {
          id: first.id, expectedVersion: first.version, decision: 'approve',
        });
        expect(approved).toMatchObject({ ok: true, value: { view: { approval: 'approved' } } });
        const edited = await call(alice, 'update', {
          id: first.id,
          expectedVersion: approved.value.view.version,
          patch: { name: 'Pending edit', layout: { changed: true } },
        });
        expect(edited).toMatchObject({ ok: true, value: { view: { approval: 'pending' } } });
        return edited.value.view;
      }

      it('returns the approved get payload alongside an actionable edit', async () => {
        const approver = await account('user');
        expect((await grantApprover(approver)).statusCode).toBe(201);
        const pending = await proposeEdit();
        const { view: published } = await call(bob, 'get', { id: pending.id });
        expect(published).toMatchObject({ name: 'Published copy', approval: 'approved', layout: null });
        expect(await call(approver, 'get', { id: pending.id })).toMatchObject({
          view: { name: 'Pending edit', approval: 'pending' }, capabilities: { canApprove: true },
        });
        const queue = await call(approver, 'listApprovalRequests', { key: KEY });
        const row = queue.find((item: Any) => item.viewId === pending.id);
        expect(row).toMatchObject({ targetVersion: pending.version });
        expect(row.approvedCopy).toEqual(published);
      });

      it('keeps the actionable edit when object visibility denies the approved copy', async () => {
        const approver = await account('user');
        expect((await grantApprover(approver)).statusCode).toBe(201);
        const pending = await proposeEdit();
        // Official copies are normally public in the workspace. Narrow the stored visibility
        // to isolate the proposal's approval access from the published copy's object ACL.
        await q("update platform.saved_views set visibility_kind = 'private' where id = $1", [pending.id]);
        expect(await call(bob, 'get', { id: pending.id })).toEqual({
          id: pending.id, denied: true, reason: 'no-access',
        });
        const queue = await call(approver, 'listApprovalRequests', { key: KEY });
        const row = queue.find((item: Any) => item.viewId === pending.id);
        expect(row).toMatchObject({ targetVersion: pending.version });
        expect(row).not.toHaveProperty('approvedCopy');
      });

      it('omits the approved copy on a first request', async () => {
        const pending = await request(alice, menuDraft('First request'));
        const queue = await call(admin, 'listApprovalRequests', { key: KEY });
        const row = queue.find((item: Any) => item.viewId === pending.id);
        expect(row).toMatchObject({ targetVersion: pending.version });
        expect(row).not.toHaveProperty('approvedCopy');
      });
    });

    it('a space approver sees the queue and can reject, approve and revoke in that space', async () => {
      const approver = await account('user');
      expect((await grantApprover(approver)).statusCode).toBe(201);
      const pending = await request(alice, menuDraft('space approval'));
      expect(await call(approver, 'listApprovalRequests', { key: KEY })).toContainEqual(expect.objectContaining({ viewId: pending.id, approverSpace: APPROVAL_SPACE }));
      expect((await call(approver, 'get', { id: pending.id })).capabilities.canApprove).toBe(true);
      const rejected = await call(approver, 'decide', { id: pending.id, expectedVersion: pending.version, decision: 'reject', note: 'Revise' });
      expect(rejected.value.view.approval).toBe('rejected');
      const again = await call(alice, 'requestOfficial', { id: pending.id, expectedVersion: rejected.value.view.version });
      const approved = await call(approver, 'decide', { id: pending.id, expectedVersion: again.value.view.version, decision: 'approve' });
      expect(approved.value).toMatchObject({ view: { approval: 'approved' }, capabilities: { canRevoke: true } });
      const revoked = await call(approver, 'revoke', { id: pending.id, expectedVersion: approved.value.view.version });
      expect(revoked.value.view.visibility.kind).toBe('private');
      expect((await audits()).filter(row => row.subject_id === pending.id).map(row => row.event_type)).toEqual(expect.arrayContaining([
        'saved_view_official_approved', 'saved_view_official_rejected', 'saved_view_official_revoked',
      ]));
    });

    it.each([
      ['another space', { menuId: OTHER_MENU }, menuDraft('other space', { menuId: OTHER_MENU })],
      ['a condition set', { menuId: null }, condDraft('condition set approval')],
    ])('hides and forbids %s for the space approver, while the admin may decide', async (_name, key, draft) => {
      const approver = await account('user');
      expect((await grantApprover(approver)).statusCode).toBe(201);
      const pending = await request(alice, draft);
      expect(await call(approver, 'listApprovalRequests', { key })).not.toContainEqual(expect.objectContaining({ viewId: pending.id }));
      expect(await call(approver, 'get', { id: pending.id })).toEqual({ id: pending.id, denied: true, reason: 'no-access' });
      const decision = { id: pending.id, expectedVersion: pending.version, decision: 'approve' };
      const missingId = randomUUID();
      for (const id of [pending.id, missingId]) {
        expect(await call(approver, 'decide', { ...decision, id })).toEqual({ ok: false, reason: 'forbidden' });
        expect(await call(approver, 'decide', { ...decision, id, decision: 'reject', note: 'Out of scope' }))
          .toEqual({ ok: false, reason: 'forbidden' });
      }
      const approved = (await call(admin, 'decide', decision)).value.view;
      expect(approved.approval).toBe('approved');
      for (const id of [pending.id, missingId]) {
        expect(await call(approver, 'revoke', { id, expectedVersion: approved.version }))
          .toEqual({ ok: false, reason: 'forbidden' });
      }
      expect((await call(admin, 'revoke', { id: pending.id, expectedVersion: approved.version })).ok).toBe(true);
    });

    it('a space approver cannot approve their own request', async () => {
      const approver = await account('user');
      expect((await grantApprover(approver)).statusCode).toBe(201);
      const pending = await request(approver, menuDraft('self approval'));
      expect((await call(approver, 'get', { id: pending.id })).capabilities.canApprove).toBe(false);
      expect(await call(approver, 'decide', { id: pending.id, expectedVersion: pending.version, decision: 'approve' })).toMatchObject({ ok: false, reason: 'forbidden' });
    });

    it('stale expectedVersion: an unauthorized actor gets forbidden with no change or audit; an authorized approver gets conflict, also after the object left the pending state', async () => {
      const v = await save(alice);
      const r = await call(alice, 'requestOfficial', { id: v.id, expectedVersion: v.version });
      const stale = r.value.view.version - 1;
      const decideAs = (who: Any, expectedVersion: number, decision = 'approve') =>
        call(who, 'decide', { id: v.id, decision, expectedVersion });
      // owner without the console grant: forbidden even with a stale version, never conflict
      expect((await decideAs(alice, stale)).reason).toBe('forbidden');
      expect((await call(alice, 'revoke', { id: v.id, expectedVersion: stale })).reason).toBe(
        'forbidden',
      );
      expect(
        (await audits(['saved_view_official_approved'])).filter((x) => x.subject_id === v.id),
      ).toHaveLength(0);
      expect((await call(alice, 'get', { id: v.id })).view.version).toBe(r.value.view.version);
      // authorized approver, stale version on a pending view
      expect((await decideAs(admin, stale)).reason).toBe('conflict');
      const approved = await decideAs(admin, r.value.view.version);
      expect(approved.ok).toBe(true);
      // the object is no longer pending: still conflict for a stale version, approval-state only for a fresh one
      expect((await decideAs(admin2, r.value.view.version)).reason).toBe('conflict');
      expect((await decideAs(admin2, r.value.view.version, 'reject')).reason).toBe('conflict');
      expect((await decideAs(admin2, approved.value.view.version)).detail).toBe('approval-state');
      // a non-approver still sees forbidden on the now-approved object
      expect((await decideAs(alice, r.value.view.version)).reason).toBe('forbidden');
      expect(
        (await audits(['saved_view_official_approved'])).filter((x) => x.subject_id === v.id),
      ).toHaveLength(1);
    });

    it('editing an official copy makes a separate pending change: viewers keep the approved copy until approval; a rejection stays private', async () => {
      const v = await save(alice, menuDraft('official v1'));
      let cur = (await call(alice, 'requestOfficial', { id: v.id, expectedVersion: v.version }))
        .value.view;
      cur = (
        await call(admin, 'decide', { id: v.id, decision: 'approve', expectedVersion: cur.version })
      ).value.view;
      const edited = await call(alice, 'update', {
        id: v.id,
        patch: { name: 'official v2', layout: { a: 1 } },
        expectedVersion: cur.version,
      });
      expect(edited.value.view).toMatchObject({
        name: 'official v2',
        approval: 'pending',
        visibility: { kind: 'official' },
      });
      expect((await call(bob, 'get', { id: v.id })).view).toMatchObject({
        name: 'official v1',
        approval: 'approved',
      });
      expect((await call(admin, 'get', { id: v.id })).view.name).toBe('official v2');
      const requests = await call(admin, 'listApprovalRequests', { key: KEY });
      expect(requests.find((r: Any) => r.viewId === v.id).changes).toEqual(
        expect.arrayContaining(['이름 "official v1" → "official v2"', '레이아웃 변경']),
      );
      expect(
        (await call(bob, 'listApprovalRequests', { key: KEY })).find((r: Any) => r.viewId === v.id),
      ).toBeUndefined();
      const rejected = await call(admin, 'decide', {
        id: v.id,
        decision: 'reject',
        note: 'no thanks',
        expectedVersion: edited.value.view.version,
      });
      expect(rejected.value.view).toMatchObject({
        approval: 'rejected',
        approvalNote: 'no thanks',
      });
      expect((await call(bob, 'get', { id: v.id })).view).toMatchObject({
        name: 'official v1',
        approval: 'approved',
      });
      expect(
        (await call(alice, 'listApprovalRequests', { key: KEY })).find(
          (r: Any) => r.viewId === v.id,
        ),
      ).toMatchObject({ rejectReason: 'no thanks' });
      const again = await call(alice, 'requestOfficial', {
        id: v.id,
        expectedVersion: rejected.value.view.version,
      });
      const approved = await call(admin, 'decide', {
        id: v.id,
        decision: 'approve',
        expectedVersion: again.value.view.version,
      });
      expect(approved.value.view).toMatchObject({ name: 'official v2', approval: 'approved' });
      expect((await call(bob, 'get', { id: v.id })).view.name).toBe('official v2');
    });

    it('revoke: private again, owner kept, approved copy intact, pending cleared, other users’ defaults stop working', async () => {
      const v = await save(alice, menuDraft('revokable'));
      let cur = (await call(alice, 'requestOfficial', { id: v.id, expectedVersion: v.version }))
        .value.view;
      cur = (
        await call(admin, 'decide', { id: v.id, decision: 'approve', expectedVersion: cur.version })
      ).value.view;
      expect((await call(bob, 'setDefault', { key: KEY, id: v.id })).ok).toBe(true);
      expect(await call(bob, 'getDefaultId', { key: KEY })).toBe(v.id);
      const edited = await call(alice, 'update', {
        id: v.id,
        patch: { name: 'unapproved edit' },
        expectedVersion: cur.version,
      });
      expect(
        (await call(alice, 'revoke', { id: v.id, expectedVersion: edited.value.view.version }))
          .reason,
      ).toBe('forbidden');
      expect(
        (await call(dev, 'revoke', { id: v.id, expectedVersion: edited.value.view.version }))
          .reason,
      ).toBe('forbidden');
      const revoked = await call(admin, 'revoke', {
        id: v.id,
        expectedVersion: edited.value.view.version,
      });
      expect(revoked.value.view).toMatchObject({
        visibility: { kind: 'private' },
        approval: 'none',
        ownerId: alice.id,
      });
      const row = (
        await q('select name, pending, visibility_kind from platform.saved_views where id = $1', [
          v.id,
        ])
      ).rows[0];
      expect(row).toMatchObject({ name: 'revokable', pending: null, visibility_kind: 'private' });
      expect(await call(bob, 'getDefaultId', { key: KEY })).toBeNull();
      expect((await call(bob, 'get', { id: v.id })).denied).toBe(true);
      expect((await call(alice, 'get', { id: v.id })).view).toMatchObject({
        name: 'revokable',
        ownerId: alice.id,
      });
      expect(
        (await audits(['saved_view_official_revoked'])).filter((x) => x.subject_id === v.id),
      ).toHaveLength(1);
      expect(
        (await call(admin, 'revoke', { id: v.id, expectedVersion: revoked.value.view.version }))
          .reason,
      ).toBe('invalid');
    });

    it('audit details carry ids/versions only: no title, payload, people query or note', async () => {
      const rows = await audits();
      expect(rows.length).toBeGreaterThan(0);
      const text = JSON.stringify(rows.map((r) => [r.detail, r.summary]));
      for (const forbidden of [
        'official v1',
        'to publish',
        'Bob Lee',
        'no thanks',
        '"context"',
        'layout',
      ])
        expect(text).not.toContain(forbidden);
    });
  });

  describe('defaults', () => {
    it('a default needs a reachable view of that menu; losing access ends it; concurrent first sets leave one row', async () => {
      const mine = await save(alice);
      const other = await save(alice, menuDraft('other menu', { menuId: `${MENU}-2` }));
      expect((await call(alice, 'setDefault', { key: KEY, id: other.id })).reason).toBe('invalid');
      expect((await call(bob, 'setDefault', { key: KEY, id: mine.id })).reason).toBe('invalid');
      await Promise.all([
        call(alice, 'setDefault', { key: KEY, id: mine.id }),
        call(alice, 'setDefault', { key: KEY, id: mine.id }),
      ]);
      expect(await call(alice, 'getDefaultId', { key: KEY })).toBe(mine.id);
      expect(
        (
          await q(
            'select count(*)::int as n from platform.saved_view_defaults where actor_id = $1 and menu_key = $2',
            [alice.id, MENU],
          )
        ).rows[0].n,
      ).toBe(1);
      const shared = await call(alice, 'setVisibility', {
        id: mine.id,
        visibility: { kind: 'people', userIds: [bob.id] },
        expectedVersion: mine.version,
      });
      await call(bob, 'setDefault', { key: KEY, id: mine.id });
      expect(await call(bob, 'getDefaultId', { key: KEY })).toBe(mine.id);
      await call(alice, 'setVisibility', {
        id: mine.id,
        visibility: { kind: 'private' },
        expectedVersion: shared.value.view.version,
      });
      expect(await call(bob, 'getDefaultId', { key: KEY })).toBeNull();
      await call(alice, 'setVisibility', {
        id: mine.id,
        visibility: { kind: 'people', userIds: [bob.id] },
        expectedVersion: shared.value.view.version + 1,
      });
      expect(await call(bob, 'getDefaultId', { key: KEY })).toBeNull();
      expect((await call(alice, 'setDefault', { key: KEY, id: null })).ok).toBe(true);
      expect(await call(alice, 'getDefaultId', { key: KEY })).toBeNull();
      expect(await call(alice, 'getDefaultId', { key: { menuId: 'a\u0000b' } })).toBeNull();
      expect(
        (await call(alice, 'setDefault', { key: { menuId: 'a\u0000b' }, id: null })).reason,
      ).toBe('invalid');
    });
  });

  describe('groups', () => {
    it('create → manager is the session user; membership edits are manager/console only; the last manager cannot be removed; audit has ids only', async () => {
      const created = await call(alice, 'createGroup', {
        name: `  ${PREFIX} g3  `,
        memberIds: [bob.id, bob.id],
      });
      expect(created.value.group).toMatchObject({
        kind: 'custom',
        name: `${PREFIX} g3`,
        memberCount: 1,
        managerIds: [alice.id],
      });
      expect(created.value.capabilities).toMatchObject({ canEditMembers: true });
      const id = created.value.group.id;
      expect((await call(carol, 'listGroups')).map((g: Any) => g.group.id)).not.toContain(id);
      expect((await call(carol, 'updateGroup', { id, patch: { name: 'x' } })).reason).toBe(
        'invalid',
      );
      expect(
        (await call(bob, 'listGroups')).find((g: Any) => g.group.id === id).capabilities,
      ).toMatchObject({ canView: true, canEditMembers: false });
      expect(
        (await call(bob, 'updateGroup', { id, patch: { addMembers: [carol.id] } })).reason,
      ).toBe('forbidden');
      expect(
        (
          await call(admin, 'updateGroup', {
            id,
            patch: { addMembers: [carol.id], name: 'renamed' },
          })
        ).value.group,
      ).toMatchObject({ name: 'renamed', memberCount: 2 });
      expect(
        (await call(alice, 'updateGroup', { id, patch: { removeMembers: [alice.id] } })).detail,
      ).toBe('last-manager');
      expect(
        (await call(alice, 'updateGroup', { id, patch: { addMembers: ['not-a-uuid'] } })).detail,
      ).toBe('unknown person');
      expect((await call(alice, 'updateGroup', { id, patch: { name: ' ' } })).reason).toBe(
        'invalid',
      );
      const unchanged = (await audits(['saved_view_group_updated'])).length;
      await call(alice, 'updateGroup', {
        id,
        patch: { removeMembers: ['not-a-uuid', '00000000-0000-4000-8000-000000000009'] },
      });
      expect((await audits(['saved_view_group_updated'])).length).toBe(unchanged);
      expect(
        (await audits(['saved_view_group_created'])).some(
          (r) => r.subject_id === id && r.detail.member_count === 1,
        ),
      ).toBe(true);
      const upd = (await audits(['saved_view_group_updated'])).find((r) => r.subject_id === id);
      expect(upd.detail).toEqual({
        group_id: id,
        added_ids: [carol.id],
        removed_ids: [],
        renamed: true,
      });
    });

    it('createGroup rejects unknown members and invalid names; concurrent first creates both succeed', async () => {
      expect(
        (
          await call(alice, 'createGroup', {
            name: 'x',
            memberIds: ['00000000-0000-4000-8000-000000000001'],
          })
        ).detail,
      ).toBe('unknown person');
      expect((await call(alice, 'createGroup', { name: '  ', memberIds: [] })).reason).toBe(
        'invalid',
      );
      expect(
        (await call(alice, 'createGroup', { name: 'bad\u0000name', memberIds: [] })).reason,
      ).toBe('invalid');
      const both = await Promise.all([
        call(alice, 'createGroup', { name: `${PREFIX} c1`, memberIds: [] }),
        call(alice, 'createGroup', { name: `${PREFIX} c2`, memberIds: [] }),
      ]);
      expect(both.every((r) => r.ok)).toBe(true);
    });

    it('a concurrent read sees a group either before or after a membership change, never a torn state', async () => {
      const g = (await call(alice, 'createGroup', { name: `${PREFIX} snap`, memberIds: [bob.id] }))
        .value.group;
      const [read, write] = await Promise.all([
        call(alice, 'listGroups'),
        call(alice, 'updateGroup', {
          id: g.id,
          patch: { addMembers: [carol.id], name: `${PREFIX} snap2` },
        }),
      ]);
      const seen = read.find((e: Any) => e.group.id === g.id).group;
      expect([`${PREFIX} snap`, `${PREFIX} snap2`]).toContain(seen.name);
      expect(seen.memberCount).toBe(seen.name.endsWith('2') ? 2 : 1);
      expect(write.ok).toBe(true);
    });
  });

  describe('authorized person display', () => {
    const presentation = { 'x-ap-person-presentation': '1' };
    const projected = (a: Acct, op: Op, fields: Record<string, unknown> = {}) => call(a, op, fields, presentation);
    let sequence = 0;
    async function person(displayName: string, email: string, workspaceId = WORKSPACE_ID, actorType: 'internal_member' | 'system' = 'internal_member') {
      const { id } = await insertActorRow(dbHandle, {
        workspaceId, actorType, displayName, email, roleLevel: 'user',
        externalId: `${PREFIX}-identity-${sequence++}`,
      });
      actorIds.push(id);
      return id;
    }

    async function group(memberIds: string[]) {
      const created = await projected(alice, 'createGroup', { name: `${PREFIX} Identity`, memberIds });
      expect(created.ok).toBe(true);
      return created.value;
    }

    it.each([
      ['projects a login ID for same-workspace internal name collisions', ['iris@example.test', 'reed@example.test', 'unconfirmed-collision'], ['iris', 'reed', undefined]],
      ['uses confirmed addresses when stale stored names project to the same login ID', ['Fern@example.test', 'Fern@other.test'], ['Fern@example.test', 'Fern@other.test']],
    ] as const)('%s', async (_title, emails, values) => {
      const name = emails.length === 2 ? 'stale-identity@example.test' : `${PREFIX} people with colliding names`;
      const projectedName = emails.length === 2 ? 'Fern' : name;
      const ids: string[] = [];
      for (const email of emails) ids.push(await person(name, email));
      await q('update core.actors set department = $1 where id = $2', ['Platform', ids[0]]);
      const created = await group([...ids, bob.id]);
      const managedByBob = await projected(bob, 'createGroup', { name: `${PREFIX} Bob's group`, memberIds: ids });
      const bobGroups = await projected(bob, 'listGroups');
      const listed = bobGroups.find((entry: Any) => entry.group.id === created.group.id);
      expect(bobGroups).toContainEqual(managedByBob.value);
      const editable = (await projected(alice, 'listGroups')).find((entry: Any) => entry.group.id === created.group.id);
      for (const id of ids) {
        expect(listed.members.find((row: Any) => row.userId === id)).toEqual({ userId: id, displayName: name, affiliation: id === ids[0] ? 'Platform' : '' });
      }
      const legacyGroups = await call(alice, 'listGroups');
      expect(legacyGroups.find((entry: Any) => entry.group.id === created.group.id).members.find((row: Any) => row.userId === ids[0]))
        .toEqual({ userId: ids[0], displayName: name, affiliation: 'Platform' });
      expect((await call(alice, 'searchPeople', { query: ids[0] }))[0]).toEqual({ userId: ids[0], displayName: name, affiliation: 'Platform' });

      const unchanged = { id: created.group.id, patch: {} };
      const readerLegacy = await call(bob, 'updateGroup', unchanged);
      const reader = await projected(bob, 'updateGroup', unchanged);
      const editor = await projected(alice, 'updateGroup', unchanged);
      expect(editor).toEqual({ ok: true, value: created });
      expect(editor.value.capabilities.canEditMembers).toBe(true);
      expect(editor.value.members.find((row: Any) => row.userId === ids[0])).toEqual({
        userId: ids[0], displayName: name, affiliation: 'Platform', disambiguation: values[0],
        ...(projectedName !== name && { personDisplayName: projectedName }),
      });
      expect((await audits(['saved_view_group_updated'])).filter(row => row.subject_id === created.group.id)).toEqual([]);
      expect(readerLegacy).toEqual({ ok: true, value: listed });
      expect(reader).toEqual(readerLegacy);

      const updated = await projected(alice, 'updateGroup', { id: created.group.id, patch: { name: `${name} updated`.slice(0, 80) } });
      const results = await projected(alice, 'searchPeople', { query: ids[0] });
      const named = await projected(alice, 'searchPeople', { query: name });
      for (const rows of [created.members, editable.members, updated.value.members, named]) {
        expect(ids.map(id => rows.find((row: Any) => row.userId === id)?.disambiguation)).toEqual(values);
      }
      expect(results[0]).toMatchObject({ userId: ids[0], displayName: projectedName, disambiguation: values[0] });
      expect(listed.capabilities.canEditMembers).toBe(false);
      expect(await call(bob, 'updateGroup', { id: created.group.id, patch: { name: 'Denied' } })).toMatchObject({ reason: 'forbidden' });
      expect(await call(carol, 'updateGroup', { id: created.group.id, patch: { name: 'Denied' } })).toMatchObject({ detail: 'not-found' });
      expect((await call(carol, 'listGroups')).some((entry: Any) => entry.group.id === created.group.id)).toBe(false);
      const lookup = await send(alice, '/api/v1/platform/people/lookup', { ids });
      expect(lookup.json().items).toHaveLength(ids.length);
      for (const row of lookup.json().items) expect(row).not.toHaveProperty('disambiguation');
      expect((await send(alice, URL, { op: 'searchPeople', version: 1, query: name }, 'invalid')).statusCode).toBe(403);
    });

    it('counts only same-workspace internal collision peers and omits the value for a unique name', async () => {
      const name = `${PREFIX} Isolated name`;
      const id = await person(name, 'solo@example.test');
      await person(name, 'neighbor@example.test', foreignWorkspaceId);
      await person(name, 'automation@example.test', WORKSPACE_ID, 'system');
      const expected = { userId: id, displayName: name, affiliation: '' };
      expect(await projected(alice, 'searchPeople', { query: name })).toEqual([expected]);
      expect((await group([id])).members).toEqual([expected]);
    });

    it.each([
      ['\t\u00a0same@example.test\n', 'same@example.test', 'same'],
      ['old@example.test', 'current@example.test', 'current'],
      [' \t\n\u00a0', 'blank@example.test', 'blank'],
      ['\tunknown@example.test\n', 'unconfirmed-unknown', '\tunknown@example.test\n'],
      ['', '', ''],
    ])('projects a confirmed login once or keeps the stored name without a confirmed address (%j, %j)', async (name, email, displayName) => {
      const id = await person(name, email);
      expect(await projected(alice, 'searchPeople', { query: id })).toEqual([{ userId: id, displayName, affiliation: '' }]);
      expect((await group([id])).members).toEqual([{
        userId: id, displayName: name, affiliation: '', ...(name !== displayName && { personDisplayName: displayName }),
      }]);
      expect((await q('select display_name from core.actors where id = $1', [id])).rows).toEqual([{ display_name: name }]);
    });

    it('applies the resulting group capabilities when a manager becomes a plain member during an edit', async () => {
      const name = `${PREFIX} Manager transition`;
      const first = await person(name, 'transition-one@example.test');
      const second = await person(name, 'transition-two@example.test');
      const created = await group([first, second, bob.id]);
      const id: string = created.group.id;
      expect(created.members.find((row: Any) => row.userId === first)).toHaveProperty('disambiguation', 'transition-one');
      // The command API only assigns a manager at creation. Seed the second manager, then use the public edit path.
      await q('update platform.saved_view_group_members set is_manager = true where group_id = $1 and actor_id = $2', [id, bob.id]);

      const response = await projected(alice, 'updateGroup', {
        id, patch: { removeMembers: [alice.id], addMembers: [alice.id] },
      });
      expect(response).toMatchObject({
        ok: true, value: { group: { id, managerIds: [bob.id] }, capabilities: { canEditMembers: false } },
      });
      const reader = (await call(alice, 'listGroups')).find((entry: Any) => entry.group.id === id);
      expect(response.value).toEqual(reader);
      expect(response.value.members).toContainEqual({ userId: first, displayName: name, affiliation: '' });
      const manager = (await projected(bob, 'listGroups')).find((entry: Any) => entry.group.id === id);
      expect(manager.capabilities.canEditMembers).toBe(true);
      expect(manager.members.find((row: Any) => row.userId === first)).toHaveProperty('disambiguation', 'transition-one');
      expect((await audits(['saved_view_group_updated'])).filter(row => row.subject_id === id)).toHaveLength(1);
    });

    it('batches people collision resolution across each response', async () => {
      const name = `${PREFIX} Measured colleagues`;
      const ids: string[] = [];
      for (let index = 0; index < 12; index++) ids.push(await person(name, `measure-${index}@example.test`));
      await group(ids.slice(0, 1));
      const small = await measureQueries('group list (one measured member)', () => projected(alice, 'listGroups'));
      await group(ids);
      const large = await measureQueries('group list (13 measured memberships)', () => projected(alice, 'listGroups'));
      expect(large).toBe(small);
      await measureQueries('search (12 collision peers)', () => projected(alice, 'searchPeople', { query: name }));

      const shared = await group([...ids.slice(0, 1), bob.id]);
      const unchanged = { id: shared.group.id, patch: {} };
      const readerLegacy = await measureQueries('reader legacy no-change group', () => call(bob, 'updateGroup', unchanged));
      const reader = await measureQueries('reader opted-in no-change group', () => projected(bob, 'updateGroup', unchanged));
      await measureQueries('editor opted-in no-change group', () => projected(alice, 'updateGroup', unchanged));
      expect(reader).toBe(readerLegacy);
    });
  });

  describe('people', () => {
    describe('department affiliation', () => {
      const displayName = `${PREFIX} Directory Colleague`;
      const members: { userId: string; displayName: string; affiliation: string }[] = [];
      const excludedIds: string[] = [];

      beforeAll(async () => {
        const rows = [
          { department: '  Platform  ', affiliation: 'Platform' },
          { department: 'Operations', affiliation: 'Operations' },
          { department: null, affiliation: '' },
          { department: '  ', affiliation: '' },
          { department: 'External', workspaceId: foreignWorkspaceId },
          { department: 'Automation', actorType: 'system' },
        ];
        for (const [index, row] of rows.entries()) {
          const externalId = `${PREFIX}-directory-${index}`;
          const { rows: inserted } = await migrate.pool.query<{ id: string }>(
            `insert into core.actors (workspace_id, external_id, email, display_name, role_level, actor_type, department)
             values ($1, $2, $3, $4, 'user', $5, $6) returning id`,
            [
              row.workspaceId ?? WORKSPACE_ID,
              externalId,
              `${externalId}@local`,
              displayName,
              row.actorType ?? 'internal_member',
              row.department,
            ],
          );
          const { id } = defined(inserted[0], 'directory actor');
          actorIds.push(id);
          if (row.affiliation === undefined) excludedIds.push(id);
          else members.push({ userId: id, displayName, affiliation: row.affiliation });
        }
      });

      it('distinguishes same-named members by department in search and excludes other workspaces and system actors', async () => {
        const found = await call(alice, 'searchPeople', { query: displayName }, { 'x-ap-person-presentation': '1' });
        expect(found).toEqual(expect.arrayContaining(members.map(member => ({
          ...member, disambiguation: expect.stringMatching(/-directory-\d$/),
        }))));
        expect(found).toHaveLength(members.length);
      });

      it('returns each department on exact lookup and omits other-workspace and system ids', async () => {
        const lookup = await send(alice, '/api/v1/platform/people/lookup', {
          ids: [...members.map((member) => member.userId), ...excludedIds],
        });
        expect(lookup.statusCode).toBe(200);
        expect(lookup.json().items).toEqual(expect.arrayContaining(members));
        expect(lookup.json().items).toHaveLength(members.length);
      });

      it('includes the directory affiliation when listing group members', async () => {
        const created = await call(alice, 'createGroup', {
          name: `${PREFIX} Directory Group`,
          memberIds: members.map((member) => member.userId),
        });
        expect(created.ok).toBe(true);
        const groups = await call(alice, 'listGroups', {}, { 'x-ap-person-presentation': '1' });
        const listed = defined(
          groups.find((entry: Any) => entry.group.id === created.value.group.id),
          'directory group',
        );
        expect(listed.members).toEqual(expect.arrayContaining(members.map(member => ({
          ...member, disambiguation: expect.stringMatching(/-directory-\d$/),
        }))));
        expect(listed.members).toHaveLength(members.length);
        expect((await call(alice, 'updateGroup', { id: created.value.group.id, patch: { addMembers: [bob.id] } })).ok).toBe(true);
        const readOnly = (await call(bob, 'listGroups', {}, { 'x-ap-person-presentation': '1' }))
          .find((entry: Any) => entry.group.id === created.value.group.id);
        expect(readOnly.capabilities.canEditMembers).toBe(false);
        for (const member of members) {
          expect(readOnly.members.find((row: Any) => row.userId === member.userId)).toEqual(member);
        }
      });
    });

    it('lookup is exact: unknown, non-uuid, system and other-workspace ids are omitted; 200 ids are accepted; a search keeps an exact id hit', async () => {
      const system = await q(
        `insert into core.actors (workspace_id, external_id, email, display_name, role_level, actor_type) values ($1, $2, $3, $4, 'user', 'system') returning id`,
        [WORKSPACE_ID, `${PREFIX}-system`, `${PREFIX}-system@local`, `${PREFIX} System`],
      );
      actorIds.push(system.rows[0].id);
      const ids = [
        alice.id,
        system.rows[0].id,
        ...Array.from({ length: 197 }, (_, i) => `opaque-${i}`),
      ];
      const res = await send(alice, '/api/v1/platform/people/lookup', { ids });
      expect(res.statusCode).toBe(200);
      expect(res.json().items.map((i: Any) => i.userId)).toEqual([alice.id]);
      expect(
        (
          await send(alice, '/api/v1/platform/people/lookup', {
            ids: Array.from({ length: 201 }, (_, i) => `x${i}`),
          })
        ).statusCode,
      ).toBe(422);
      expect(await call(alice, 'searchPeople', { query: `${PREFIX} System` })).toEqual([]);
      const crowd: string[] = [];
      for (let i = 0; i < 25; i += 1)
        crowd.push(
          (
            await insertActorRow(dbHandle, {
              workspaceId: WORKSPACE_ID,
              externalId: `${PREFIX}-crowd-${i}`,
              displayName: `${PREFIX} crowd ${String(i).padStart(2, '0')}`,
              roleLevel: 'user',
            })
          ).id,
        );
      actorIds.push(...crowd);
      const capped = await call(alice, 'searchPeople', { query: `${PREFIX} crowd` });
      expect(capped).toHaveLength(20);
      const last = crowd[24] as string;
      expect(capped.map((p: Any) => p.userId)).not.toContain(last);
      expect((await call(alice, 'searchPeople', { query: last }))[0]).toMatchObject({
        userId: last,
        affiliation: '',
      });
      expect(await call(alice, 'searchPeople', { query: '   ' })).toEqual([]);
      expect(await call(alice, 'searchPeople', { query: 'a\u0000b' })).toEqual([]);
      expect(await call(alice, 'searchPeople', { query: '100%_\\' })).toEqual([]);
    });
  });

  describe('invalid Unicode never reaches PostgreSQL', () => {
    it.each([
      ['NUL in a name', menuDraft('a\u0000b')],
      ['NUL in a page key', menuDraft('p', { page: { 'k\u0000': ['v'] } })],
      ['NUL in a layout value', menuDraft('l', { layout: { a: 'x\u0000y' } })],
      ['NUL inside a chart panel config', menuDraft('o', { panels: { version: 1, instances: [{ id: 'a', source: { kind: 'chart', config: { version: 1, kind: 'bar', x: { field: 'p\u0000', type: 'category' }, measures: [{ field: 'count' }] } }, inputs: [], outputs: [] }] } })],
      ['a lone surrogate', menuDraft('s\ud800')],
    ])('save: %s → invalid unicode, nothing written', async (_label, draft) => {
      const before = await rowSnapshot();
      expect(await call(alice, 'save', { draft })).toEqual({
        ok: false,
        reason: 'invalid',
        detail: 'unicode',
      });
      expect(await rowSnapshot()).toBe(before);
    });

    it('update and decide notes and list keys with NUL are invalid/empty, not 500', async () => {
      const v = await save(alice);
      expect(
        (
          await call(alice, 'update', {
            id: v.id,
            patch: { name: 'x\u0000' },
            expectedVersion: v.version,
          })
        ).detail,
      ).toBe('unicode');
      expect(await call(alice, 'list', { key: { menuId: 'a\u0000b' } })).toEqual([]);
      expect(await call(alice, 'listApprovalRequests', { key: { menuId: 'a\u0000b' } })).toEqual(
        [],
      );
      expect(await call(alice, 'get', { id: 'a\u0000b' })).toBeNull();
    });
  });

  describe('one-time browser import', () => {
    const rows = (...names: string[]) =>
      names.map((name) => ({ legacyKey: `lk-${name}`, draft: menuDraft(name) }));

    it('imports private owned views, maps defaults to committed rows only, and a verbatim retry returns the same ids without duplicates', async () => {
      const token = uid('imp');
      const input = {
        importToken: token,
        rows: rows('i1', 'i2'),
        defaults: [{ key: KEY, legacyKey: 'lk-i1' }],
      };
      const first = await call(alice, 'importLocal', input);
      expect(first.ok).toBe(true);
      const ids = first.value.results.map((r: Any) => [r.status, r.id]);
      expect(ids.map(([s]: Any) => s)).toEqual(['imported', 'imported']);
      expect(first.value.defaults).toEqual([
        { key: KEY, legacyKey: 'lk-i1', id: first.value.results[0].id },
      ]);
      expect(await call(alice, 'getDefaultId', { key: KEY })).toBe(first.value.results[0].id);
      const stored = await q(
        'select owner_id, visibility_kind, approval from platform.saved_views where id = any($1)',
        [ids.map(([, id]: Any) => id)],
      );
      expect(stored.rows).toEqual([
        { owner_id: alice.id, visibility_kind: 'private', approval: 'none' },
        { owner_id: alice.id, visibility_kind: 'private', approval: 'none' },
      ]);
      const retry = await call(alice, 'importLocal', input);
      expect(retry.value.results.map((r: Any) => [r.status, r.id])).toEqual(
        ids.map(([, id]: Any) => ['already_imported', id]),
      );
      expect(
        (
          await q(
            'select count(*)::int as n from platform.saved_view_imports where actor_id = $1 and import_token = $2',
            [alice.id, token],
          )
        ).rows[0].n,
      ).toBe(2);
      expect(
        (await audits(['saved_view_import_submitted'])).filter((r) => r.detail.imported === 2),
      ).toHaveLength(1);
    });

    it('concurrent replays commit each row once', async () => {
      const input = { importToken: uid('imp'), rows: rows('c1', 'c2', 'c3'), defaults: [] };
      const [a, b] = await Promise.all([
        call(bob, 'importLocal', input),
        call(bob, 'importLocal', input),
      ]);
      const all = [...a.value.results, ...b.value.results];
      expect(all.filter((r: Any) => r.status === 'imported')).toHaveLength(3);
      expect(all.filter((r: Any) => r.status === 'already_imported')).toHaveLength(3);
      expect(new Set(all.map((r: Any) => r.id)).size).toBe(3);
    });

    it('a removed imported view is not resurrected by a retry; token reuse with other content is rejected', async () => {
      const input = { importToken: uid('imp'), rows: rows('t1'), defaults: [] };
      const first = await call(alice, 'importLocal', input);
      const id = first.value.results[0].id;
      expect((await call(alice, 'remove', { id })).ok).toBe(true);
      const retry = await call(alice, 'importLocal', input);
      expect(retry.value.results).toEqual([{ legacyKey: 'lk-t1', status: 'already_imported', id }]);
      expect(await call(alice, 'get', { id })).toBeNull();
      const reused = await call(alice, 'importLocal', {
        ...input,
        rows: [{ legacyKey: 'lk-t1', draft: menuDraft('t1 changed') }],
      });
      expect(reused.value.results).toEqual([
        { legacyKey: 'lk-t1', status: 'rejected', reason: 'invalid', detail: 'import-token-reuse' },
      ]);
      expect(
        (
          await q(
            'select count(*)::int as n from platform.saved_views where owner_id = $1 and name = $2',
            [alice.id, 't1 changed'],
          )
        ).rows[0].n,
      ).toBe(0);
    });

    it('a bad row is rejected alone and recoverable; good rows commit; its default is not mapped; an existing server default is not overwritten', async () => {
      const server = await save(carol, menuDraft('server default'));
      await call(carol, 'setDefault', { key: KEY, id: server.id });
      const input = {
        importToken: uid('imp'),
        rows: [...rows('p1'), { legacyKey: 'lk-bad', draft: menuDraft('bad\u0000') }],
        defaults: [{ key: KEY, legacyKey: 'lk-bad' }],
      };
      const first = await call(carol, 'importLocal', input);
      expect(first.value.results.map((r: Any) => r.status)).toEqual(['imported', 'rejected']);
      expect(first.value.results[1]).toEqual({
        legacyKey: 'lk-bad',
        status: 'rejected',
        reason: 'invalid',
        detail: 'unicode',
      });
      expect(first.value.defaults).toEqual([]);
      const second = await call(carol, 'importLocal', {
        importToken: uid('imp'),
        rows: rows('p2'),
        defaults: [{ key: KEY, legacyKey: 'lk-p2' }],
      });
      expect(second.value.defaults).toEqual([]);
      expect(await call(carol, 'getDefaultId', { key: KEY })).toBe(server.id);
      const fixed = await call(carol, 'importLocal', {
        ...input,
        rows: [...rows('p1'), { legacyKey: 'lk-bad', draft: menuDraft('bad') }],
        defaults: [],
      });
      expect(fixed.value.results.map((r: Any) => r.status)).toEqual([
        'already_imported',
        'imported',
      ]);
    });

    it('an import never carries sharing, group or admin authority (the strict wire refuses it)', async () => {
      const res = await send(alice, URL, {
        version: 1,
        op: 'importLocal',
        importToken: 't',
        rows: [{ legacyKey: 'k', draft: { ...menuDraft('x'), visibility: { kind: 'official' } } }],
        defaults: [],
      });
      expect(res.statusCode).toBe(422);
    });
  });
  describe('final-review fixes (C1–C6)', () => {
    const groupState = async () =>
      JSON.stringify([
        (
          await q(
            'select group_id, actor_id, is_member, is_manager from platform.saved_view_group_members where group_id in (select id from platform.saved_view_groups where created_by = any($1)) order by group_id, actor_id',
            [actorIds],
          )
        ).rows,
        (
          await q(
            'select id, name from platform.saved_view_groups where created_by = any($1) order by id',
            [actorIds],
          )
        ).rows,
      ]);
    const fullState = async () =>
      JSON.stringify([await rowSnapshot(), await groupState(), (await audits()).length]);

    /**
     * Lock barrier: a second connection (migrate pool; the app pool has max 10, so the request runs on another
     * connection) holds the workspace advisory lock, `start` is issued, and `change` runs only once pg_locks shows
     * the request WAITING on that very lock (and the request is still unsettled). A request that never queues
     * fails the test instead of passing on a timeout.
     */
    async function afterLockWait<T>(start: () => Promise<T>, change: () => Promise<unknown>) {
      const holder = await migrate.pool.connect();
      try {
        await holder.query('begin');
        await holder.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
          `platform-saved-views:${WORKSPACE_ID}`,
        ]);
        let settled = false;
        const pending = start().finally(() => {
          settled = true;
        });
        const deadline = Date.now() + 15_000;
        for (;;) {
          const { rows } = await holder.query(
            `with k as (select hashtextextended($1, 0) as v)
             select count(*)::int as n from pg_locks, k
             where locktype = 'advisory' and not granted and pid <> pg_backend_pid()
               and classid = ((v >> 32) & 4294967295)::oid and objid = (v & 4294967295)::oid`,
            [`platform-saved-views:${WORKSPACE_ID}`],
          );
          if (rows[0].n > 0) break;
          if (Date.now() > deadline)
            throw new Error('the request never queued on the workspace lock');
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        expect(settled).toBe(false);
        await change();
        await holder.query('commit');
        return await pending;
      } catch (error) {
        await holder.query('rollback').catch(() => undefined);
        throw error;
      } finally {
        holder.release();
      }
    }

    it('checks delegated approval again after the workspace lock when the grant is revoked', async () => {
      const approver = await account('user');
      const grant = await send(admin, '/permissions/grants', {
        actor_id: approver.id, capability: 'saved_view.approve', scope_kind: 'space', scope_space: APPROVAL_SPACE,
        reason: 'Saved View approval',
      });
      expect(grant.statusCode).toBe(201);
      const view = await save(alice);
      const pending = (await call(alice, 'requestOfficial', { id: view.id, expectedVersion: view.version })).value.view;
      const decision = await afterLockWait(
        () => call(approver, 'decide', { id: pending.id, expectedVersion: pending.version, decision: 'approve' }),
        async () => {
          const revoked = await send(admin, `/permissions/grants/${grant.json().id}/revoke`, { reason: 'End delegation' });
          expect(revoked.statusCode).toBe(200);
        },
      );
      expect(decision).toEqual({ ok: false, reason: 'forbidden' });
      expect(await call(approver, 'listApprovalRequests', { key: KEY })).not.toContainEqual(expect.objectContaining({ viewId: pending.id }));
    });

    describe('C2 console:access is judged again after the workspace lock', () => {
      const grantApprover = async (g: Acct) => {
        await q(
          "insert into permission.permission_grants (workspace_id, actor_id, capability, granted_by_actor_id) values ($1, $2, 'workspace.admin', $3)",
          [WORKSPACE_ID, g.id, admin.id],
        );
      };
      const changes: Array<[string, (g: Acct) => Promise<unknown>]> = [
        [
          'grant revoked',
          (g) =>
            q(
              "update permission.permission_grants set revoked_at = now(), revoked_by_actor_id = $2, revoked_reason = 'lock-wait' where actor_id = $1 and capability = 'workspace.admin'",
              [g.id, admin.id],
            ),
        ],
        [
          'explicit deny',
          (g) =>
            q(
              "insert into permission.permission_denies (workspace_id, actor_id, capability, reason, created_by_actor_id) values ($1, $2, 'workspace.admin', 'lock-wait', $3)",
              [WORKSPACE_ID, g.id, admin.id],
            ),
        ],
        [
          'grant expired',
          (g) =>
            q(
              "update permission.permission_grants set expires_at = now() - interval '1 second' where actor_id = $1 and capability = 'workspace.admin'",
              [g.id],
            ),
        ],
      ];
      type Scenario = { run: () => Promise<Any>; reason: string };
      const scenarios: Record<string, (g: Acct) => Promise<Scenario>> = {
        approve: async (g) => {
          const v = await save(alice, menuDraft(`lock-approve-${n++}`));
          const r = await call(alice, 'requestOfficial', { id: v.id, expectedVersion: v.version });
          return {
            run: () =>
              call(g, 'decide', {
                id: v.id,
                decision: 'approve',
                expectedVersion: r.value.view.version,
              }),
            reason: 'forbidden',
          };
        },
        revoke: async (g) => {
          const v = await save(alice, menuDraft(`lock-revoke-${n++}`));
          const r = await call(alice, 'requestOfficial', { id: v.id, expectedVersion: v.version });
          const a = await call(admin, 'decide', {
            id: v.id,
            decision: 'approve',
            expectedVersion: r.value.view.version,
          });
          return {
            run: () => call(g, 'revoke', { id: v.id, expectedVersion: a.value.view.version }),
            reason: 'forbidden',
          };
        },
        'console group edit': async (g) => {
          const created = await call(alice, 'createGroup', {
            name: `${PREFIX} lock-g-${n++}`,
            memberIds: [bob.id],
          });
          return {
            run: () =>
              call(g, 'updateGroup', {
                id: created.value.group.id,
                patch: { addMembers: [carol.id], name: 'taken over' },
              }),
            reason: 'invalid',
          };
        },
      };

      it.each(
        Object.keys(scenarios).flatMap((op) =>
          changes.map(([label, change]) => [op, label, change] as const),
        ),
      )(
        '%s is refused when the grant is lost while waiting on the lock (%s); state, version and audit stay',
        async (op, _label, change) => {
          const g = await account('user');
          await grantApprover(g);
          const scenario = await (scenarios[op] as (g: Acct) => Promise<Scenario>)(g);
          const before = await fullState();
          const result = await afterLockWait(scenario.run, () => change(g));
          expect(result.ok, JSON.stringify(result)).toBe(false);
          expect(result.reason).toBe(scenario.reason);
          expect(await fullState()).toBe(before);
        },
      );

      it('control: with the grant intact the same waiting approval commits (the barrier is not what refuses it)', async () => {
        const g = await account('user');
        await grantApprover(g);
        const scenario = await (scenarios.approve as (g: Acct) => Promise<Scenario>)(g);
        const before = await audits(['saved_view_official_approved']);
        const result = await afterLockWait(scenario.run, async () => undefined);
        expect(result.ok, JSON.stringify(result)).toBe(true);
        expect(result.value.view.approval).toBe('approved');
        expect(await audits(['saved_view_official_approved'])).toHaveLength(before.length + 1);
      });
    });

    describe('C1 import identity strings are checked before SQL', () => {
      it.each(['bad\u0000token', 'bad\ud800token'])(
        'token %j is a normal invalid envelope and writes nothing',
        async (importToken) => {
          const a = await account('user');
          const before = await fullState();
          const res = await call(a, 'importLocal', {
            importToken,
            rows: [{ legacyKey: 'lk-t', draft: condDraft('t') }],
            defaults: [],
          });
          expect(res).toEqual({ ok: false, reason: 'invalid', detail: 'unicode' });
          expect(await fullState()).toBe(before);
        },
      );

      it('a bad legacyKey (NUL / lone surrogate) is rejected alone; good rows and their default commit, retry recovers', async () => {
        const a = await account('user');
        const token = uid('imp');
        const first = await call(a, 'importLocal', {
          importToken: token,
          rows: [
            { legacyKey: 'lk-good', draft: menuDraft('good') },
            { legacyKey: 'lk-\u0000', draft: menuDraft('nul') },
            { legacyKey: 'lk-\ud800', draft: menuDraft('lone') },
          ],
          defaults: [
            { key: KEY, legacyKey: 'lk-good' },
            { key: KEY, legacyKey: 'lk-\u0000' },
          ],
        });
        expect(first.ok, JSON.stringify(first)).toBe(true);
        const unicode = (legacyKey: string) => ({
          legacyKey,
          status: 'rejected',
          reason: 'invalid',
          detail: 'unicode',
        });
        expect(first.value.results[0]).toMatchObject({ legacyKey: 'lk-good', status: 'imported' });
        expect(first.value.results.slice(1)).toEqual([unicode('lk-\u0000'), unicode('lk-\ud800')]);
        const goodId = first.value.results[0].id;
        expect(first.value.defaults).toEqual([{ key: KEY, legacyKey: 'lk-good', id: goodId }]);
        expect(await call(a, 'getDefaultId', { key: KEY })).toBe(goodId);
        const mapped = await q(
          'select legacy_key from platform.saved_view_imports where actor_id = $1 and import_token = $2',
          [a.id, token],
        );
        expect(mapped.rows).toEqual([{ legacy_key: 'lk-good' }]);
        const submitted = (await audits(['saved_view_import_submitted'])).filter((r) =>
          r.detail.view_ids?.includes(goodId),
        );
        expect(submitted).toHaveLength(1);
        expect(submitted[0].detail).toMatchObject({ imported: 1, rejected: 2 });
        const retry = await call(a, 'importLocal', {
          importToken: token,
          rows: [
            { legacyKey: 'lk-good', draft: menuDraft('good') },
            { legacyKey: 'lk-fixed', draft: menuDraft('nul') },
          ],
          defaults: [],
        });
        expect(retry.value.results.map((r: Any) => r.status)).toEqual([
          'already_imported',
          'imported',
        ]);
      });
    });

    describe('C3 an edit that opens an official application is audited', () => {
      it('official edit and rejected→pending each write one requested event (ids only); no-op and failed calls write none', async () => {
        const v = await save(alice, menuDraft('audit-official'));
        const requested = async () =>
          (await audits(['saved_view_official_requested'])).filter((r) => r.subject_id === v.id);
        let cur = (await call(alice, 'requestOfficial', { id: v.id, expectedVersion: v.version }))
          .value.view;
        cur = (
          await call(admin, 'decide', {
            id: v.id,
            decision: 'approve',
            expectedVersion: cur.version,
          })
        ).value.view;
        expect(await requested()).toHaveLength(1);
        const edited = await call(alice, 'update', {
          id: v.id,
          patch: { name: 'audit-official secret title' },
          expectedVersion: cur.version,
        });
        expect(edited.ok).toBe(true);
        let events = await requested();
        expect(events).toHaveLength(2);
        expect(events[1].detail).toEqual({ view_id: v.id, version: edited.value.view.version });
        expect(JSON.stringify(events[1])).not.toContain('secret title');
        const same = await call(alice, 'update', {
          id: v.id,
          patch: { name: 'audit-official secret title' },
          expectedVersion: edited.value.view.version,
        });
        expect(same.ok).toBe(true);
        const stale = await call(alice, 'update', {
          id: v.id,
          patch: { name: 'stale write' },
          expectedVersion: cur.version,
        });
        expect(stale.ok).toBe(false);
        expect(await requested()).toHaveLength(2);
        const rejected = await call(admin, 'decide', {
          id: v.id,
          decision: 'reject',
          note: 'n',
          expectedVersion: edited.value.view.version,
        });
        const again = await call(alice, 'update', {
          id: v.id,
          patch: { name: 'audit-official third' },
          expectedVersion: rejected.value.view.version,
        });
        expect(again.value.view.approval).toBe('pending');
        events = await requested();
        expect(events).toHaveLength(3);
        expect(events[2].detail).toEqual({ view_id: v.id, version: again.value.view.version });
      });
    });

    describe('C4 share targets are de-duplicated after UUID normalization', () => {
      it('the same group in two letter cases is one share, never a 500; a repeat is a no-op', async () => {
        const v = await save(alice);
        const g = (
          await call(alice, 'createGroup', { name: `${PREFIX} c4-${n++}`, memberIds: [bob.id] })
        ).value.group.id as string;
        const visibility = { kind: 'groups', groupIds: [g, g.toUpperCase()] };
        const shared = await call(alice, 'setVisibility', {
          id: v.id,
          visibility,
          expectedVersion: v.version,
        });
        expect(shared.ok, JSON.stringify(shared)).toBe(true);
        const count = async () =>
          (
            await q(
              'select count(*)::int as n from platform.saved_view_group_shares where view_id = $1',
              [v.id],
            )
          ).rows[0].n;
        expect(await count()).toBe(1);
        const audited = (await audits(['saved_view_visibility_changed'])).length;
        const repeat = await call(alice, 'setVisibility', {
          id: v.id,
          visibility,
          expectedVersion: shared.value.view.version,
        });
        expect(repeat.value.view.version).toBe(shared.value.view.version);
        expect(await count()).toBe(1);
        expect((await audits(['saved_view_visibility_changed'])).length).toBe(audited);
      });

      it('the same person in two letter cases is one share', async () => {
        const v = await save(alice);
        const r = await call(alice, 'setVisibility', {
          id: v.id,
          visibility: { kind: 'people', userIds: [bob.id, bob.id.toUpperCase()] },
          expectedVersion: v.version,
        });
        expect(r.ok, JSON.stringify(r)).toBe(true);
        expect(
          (
            await q(
              'select count(*)::int as n from platform.saved_view_people where view_id = $1',
              [v.id],
            )
          ).rows[0].n,
        ).toBe(1);
      });
    });

    describe('C5 group membership is judged on the final set', () => {
      it('500 cap and no-op follow remove-then-add; the last manager stays protected', async () => {
        const ids: string[] = [];
        for (let i = 0; i < 501; i++) {
          const { id } = await insertActorRow(dbHandle, {
            workspaceId: WORKSPACE_ID,
            externalId: `${PREFIX}-m-${n++}`,
            displayName: `${PREFIX} member ${i}`,
            roleLevel: 'user',
          });
          actorIds.push(id);
          ids.push(id);
        }
        const members = ids.slice(0, 500);
        const extra = ids[500] as string;
        const created = await call(alice, 'createGroup', {
          name: `${PREFIX} c5-${n++}`,
          memberIds: members,
        });
        expect(created.ok, JSON.stringify(created)).toBe(true);
        const id = created.value.group.id as string;
        expect(created.value.group.memberCount).toBe(500);

        let before = await fullState();
        const over = await call(alice, 'updateGroup', { id, patch: { addMembers: [extra] } });
        expect(over).toMatchObject({ ok: false, reason: 'invalid', detail: 'too-many-members' });
        expect(await fullState()).toBe(before);

        const noop = await call(alice, 'updateGroup', {
          id,
          patch: { addMembers: [members[1]], removeMembers: [members[1]] },
        });
        expect(noop.ok).toBe(true);
        expect(await fullState()).toBe(before);

        const lastManager = await call(alice, 'updateGroup', {
          id,
          patch: { addMembers: [alice.id], removeMembers: [alice.id] },
        });
        expect(lastManager).toMatchObject({ ok: false, detail: 'last-manager' });
        expect(await fullState()).toBe(before);

        const swap = await call(alice, 'updateGroup', {
          id,
          patch: { addMembers: [extra], removeMembers: [members[0]] },
        });
        expect(swap.ok, JSON.stringify(swap)).toBe(true);
        expect(swap.value.group.memberCount).toBe(500);
        const updates = (await audits(['saved_view_group_updated'])).filter(
          (r) => r.subject_id === id,
        );
        expect(updates).toHaveLength(1);
        expect(updates[0].detail).toMatchObject({ added_ids: [extra], removed_ids: [members[0]] });
        before = await fullState();
        expect(before).toContain(extra);
      });
    });

    describe('C4 limits count the normalized distinct targets', () => {
      const people = async (count: number) => {
        const ids: string[] = [];
        for (let i = 0; i < count; i++) {
          const { id } = await insertActorRow(dbHandle, {
            workspaceId: WORKSPACE_ID,
            externalId: `${PREFIX}-c4-${n++}`,
            displayName: `${PREFIX} c4 person ${i}`,
            roleLevel: 'user',
          });
          actorIds.push(id);
          ids.push(id);
        }
        return ids;
      };
      const countOf = async (table: string, viewId: string) =>
        (await q(`select count(*)::int as n from platform.${table} where view_id = $1`, [viewId]))
          .rows[0].n;

      it('200 groups plus one letter-case duplicate share; 201 distinct groups stay rejected', async () => {
        // Seed manager-only groups in one statement. The HTTP calls below exercise the share limit.
        const { rows } = await migrate.pool.query<{ id: string }>(
          `with fixture_groups as (
             insert into platform.saved_view_groups (workspace_id, name, created_by)
             select $1, $2::text || fixture.ordinal, $3
             from generate_series(1, 201) as fixture(ordinal)
             returning id
           )
           insert into platform.saved_view_group_members (group_id, actor_id, is_member, is_manager)
           select id, $3, false, true from fixture_groups
           returning group_id as id`,
          [WORKSPACE_ID, `${PREFIX} c4g-`, alice.id],
        );
        const groups = rows.map(({ id }) => id);
        const exact = groups.slice(0, 200);
        const caseVariant = defined(exact.find(id => /[a-f]/.test(id)), 'group UUID with a hex letter').toUpperCase();
        const v = await save(alice);
        const visibility = {
          kind: 'groups',
          groupIds: [...exact, caseVariant],
        };
        const shared = await call(alice, 'setVisibility', {
          id: v.id,
          visibility,
          expectedVersion: v.version,
        });
        expect(shared.ok, JSON.stringify(shared)).toBe(true);
        expect(await countOf('saved_view_group_shares', v.id)).toBe(200);
        const before = await fullState();
        const repeat = await call(alice, 'setVisibility', {
          id: v.id,
          visibility,
          expectedVersion: shared.value.view.version,
        });
        expect(repeat.ok, JSON.stringify(repeat)).toBe(true);
        expect(repeat.value.view.version).toBe(shared.value.view.version);
        expect(await fullState()).toBe(before);
        const over = await call(alice, 'setVisibility', {
          id: v.id,
          visibility: { kind: 'groups', groupIds: groups },
          expectedVersion: shared.value.view.version,
        });
        expect(over).toMatchObject({ ok: false, reason: 'invalid', detail: 'too-many-groups' });
        expect(await fullState()).toBe(before);
      });

      it('200 people plus one letter-case duplicate share; 201 distinct people stay rejected', async () => {
        const ids = await people(201);
        const exact = ids.slice(0, 200);
        const v = await save(alice);
        const visibility = {
          kind: 'people',
          userIds: [...exact, (exact[0] as string).toUpperCase()],
        };
        const shared = await call(alice, 'setVisibility', {
          id: v.id,
          visibility,
          expectedVersion: v.version,
        });
        expect(shared.ok, JSON.stringify(shared)).toBe(true);
        expect(await countOf('saved_view_people', v.id)).toBe(200);
        const before = await fullState();
        const repeat = await call(alice, 'setVisibility', {
          id: v.id,
          visibility,
          expectedVersion: shared.value.view.version,
        });
        expect(repeat.value.view.version).toBe(shared.value.view.version);
        expect(await fullState()).toBe(before);
        const over = await call(alice, 'setVisibility', {
          id: v.id,
          visibility: { kind: 'people', userIds: ids },
          expectedVersion: shared.value.view.version,
        });
        expect(over).toMatchObject({ ok: false, reason: 'invalid', detail: 'too-many-people' });
        expect(await fullState()).toBe(before);
      });

      it('500 create and update members plus a letter-case duplicate pass; 501 distinct stay rejected', async () => {
        const ids = await people(501);
        const exact = ids.slice(0, 500);
        const dup = (exact[0] as string).toUpperCase();
        const created = await call(alice, 'createGroup', {
          name: `${PREFIX} c4m-${n++}`,
          memberIds: [...exact, dup],
        });
        expect(created.ok, JSON.stringify(created)).toBe(true);
        expect(created.value.group.memberCount).toBe(500);
        const tooMany = await call(alice, 'createGroup', {
          name: `${PREFIX} c4m-${n++}`,
          memberIds: ids,
        });
        expect(tooMany).toMatchObject({ ok: false, reason: 'invalid', detail: 'too-many-members' });

        const empty = await call(alice, 'createGroup', {
          name: `${PREFIX} c4u-${n++}`,
          memberIds: [],
        });
        const id = empty.value.group.id as string;
        const rejected = await call(alice, 'updateGroup', { id, patch: { addMembers: ids } });
        expect(rejected).toMatchObject({
          ok: false,
          reason: 'invalid',
          detail: 'too-many-members',
        });
        const patch = { addMembers: [...exact, dup] };
        const updated = await call(alice, 'updateGroup', { id, patch });
        expect(updated.ok, JSON.stringify(updated)).toBe(true);
        expect(updated.value.group.memberCount).toBe(500);
        const before = await fullState();
        const repeat = await call(alice, 'updateGroup', { id, patch });
        expect(repeat.ok, JSON.stringify(repeat)).toBe(true);
        expect(await fullState()).toBe(before);
      });
    });
  });
});
