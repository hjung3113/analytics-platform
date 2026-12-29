import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb } from '../../../db/client.js';
import { buildServer } from '../../../server.js';
import { SESSION_COOKIE_NAME, loginAs } from '../../../test-support/auth.js';
import { insertMsDirectly } from '../../../test-support/core-fixtures.js';
import { uid } from '../../../test-support/ids.js';
import { seedSecondWorkspace } from '../../../test-support/seed-second-workspace.js';
import { cleanupReadTestTables, insertVocDirectly } from '../../../test-support/voc-fixtures.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL && WORKSPACE_ID);
const PREFIX = 'it-saved-view';

describe.skipIf(!runIntegration)('saved view routes (#143)', () => {
  let appHandle: DbHandle;
  let migrateHandle: DbHandle;
  let app: FastifyInstance;
  let actorACookie: string;
  let actorAId: string;
  let actorBCookie: string;
  let reporterId: string;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    appHandle = createDb(APP_URL);
    migrateHandle = createDb(MIGRATE_URL);
    app = await buildServer({ config: loadConfig(), dbHandle: appHandle });
    await app.ready();
    actorACookie = await loginAs(app, 'mock-admin-1');
    const admin = await appHandle.pool.query<{ id: string }>(
      'select id from core.actors where external_id = $1 and workspace_id = $2',
      ['mock-admin-1', WORKSPACE_ID],
    );
    actorAId = admin.rows[0]?.id ?? '';
    actorBCookie = await loginAs(app, 'mock-user-1');
    const reporter = await appHandle.pool.query<{ id: string }>(
      'select id from core.actors where external_id = $1 and workspace_id = $2',
      ['mock-user-1', WORKSPACE_ID],
    );
    reporterId = reporter.rows[0]?.id ?? '';
  });

  beforeEach(async () => {
    await migrateHandle.pool.query('delete from core.saved_views where workspace_id = $1', [
      WORKSPACE_ID,
    ]);
    // The parameterized AC-981 cases issue many writes as one actor; reset the
    // per-actor bucket so each case starts below the write limit.
    await migrateHandle.pool.query(
      `delete from core.rate_limits where key like $1 || ':%' or key like '127.0.0.%'`,
      [WORKSPACE_ID],
    );
    await cleanupReadTestTables(appHandle, WORKSPACE_ID, PREFIX);
  });

  afterAll(async () => {
    await migrateHandle.pool.query('delete from core.saved_views where workspace_id = $1', [
      WORKSPACE_ID,
    ]);
    await cleanupReadTestTables(appHandle, WORKSPACE_ID, PREFIX);
    await app?.close();
    await migrateHandle?.close();
    await appHandle?.close();
  });

  it.each(
    ['tasks', 'task_requests', 'findings'].flatMap((surface) =>
      ['cursor', 'limit'].map((key) => ({ surface, key })),
    ),
  )(
    'AC-981: rejects $key in saved $surface filters on create, update and historical read',
    async ({ surface, key }) => {
      const headers = { cookie: `${SESSION_COOKIE_NAME}=${actorACookie}` };
      const filter = { [key]: key === 'limit' ? 50 : 'opaque' };
      const rejected = await app.inject({
        method: 'POST',
        url: '/saved-views',
        headers,
        payload: { surface, name: uid(PREFIX), filter },
      });
      expect(rejected.statusCode).toBe(422);
      const validFilter =
        surface === 'tasks'
          ? { assignee: 'me' }
          : surface === 'task_requests'
            ? { status: 'pending_review' }
            : { execution: 'none' };
      const valid = await app.inject({
        method: 'POST',
        url: '/saved-views',
        headers,
        payload: { surface, name: uid(PREFIX), filter: validFilter },
      });
      expect(valid.statusCode).toBe(201);
      expect(valid.json().filter).toEqual(validFilter);
      const id = valid.json<{ id: string }>().id;
      const updated = await app.inject({
        method: 'PATCH',
        url: `/saved-views/${id}`,
        headers,
        payload: { filter },
      });
      expect(updated.statusCode).toBe(422);
      const readable = await app.inject({ method: 'GET', url: `/saved-views/${id}`, headers });
      expect(readable.statusCode).toBe(200);
      expect(readable.json().filter).toEqual(validFilter);
      await migrateHandle.pool.query(
        'update core.saved_views set filter_payload = $1::jsonb where id = $2',
        [JSON.stringify(filter), id],
      );
      const stored = await app.inject({ method: 'GET', url: `/saved-views/${id}`, headers });
      expect(stored.statusCode).toBe(422);
      expect(stored.json().code).toBe('validation.failed');
    },
  );

  it('keeps actor B unable to list, read, update, or delete actor A private views', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/saved-views',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${actorACookie}` },
      payload: { surface: 'voc', name: 'Actor A only', filter: { view: 'inbox' } },
    });
    expect(created.statusCode).toBe(201);
    const id = created.json<{ id: string }>().id;
    const listed = await app.inject({
      method: 'GET',
      url: '/saved-views',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${actorBCookie}` },
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.json<{ items: unknown[] }>().items).toHaveLength(0);
    for (const method of ['GET', 'PATCH', 'DELETE'] as const) {
      const response = await app.inject({
        method,
        url: `/saved-views/${id}`,
        headers: { cookie: `${SESSION_COOKIE_NAME}=${actorBCookie}` },
        ...(method === 'PATCH' ? { payload: { name: 'attempt' } } : {}),
      });
      expect(response.statusCode).toBe(404);
      expect(response.json<{ code: string }>().code).toBe('not_found.record');
    }
  });

  it('round-trips a saved VOC filter to the same list rows as the direct query', async () => {
    const msId = await insertMsDirectly(
      appHandle,
      WORKSPACE_ID,
      `${uid(PREFIX)}-roundtrip`,
      'Saved view round trip',
    );
    await insertVocDirectly(appHandle, WORKSPACE_ID, msId, reporterId, 'Saved view row');
    const filter = { view: 'inbox', managed_system_id: msId };
    const saved = await app.inject({
      method: 'POST',
      url: '/saved-views',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${actorACookie}` },
      payload: { surface: 'voc', name: 'Only this MS', filter },
    });
    expect(saved.statusCode).toBe(201);
    const view = saved.json<{ filter: Record<string, string> }>();
    const direct = await app.inject({
      method: 'GET',
      url: `/vocs?view=inbox&managed_system_id=${msId}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${actorACookie}` },
    });
    const applied = await app.inject({
      method: 'GET',
      url: `/vocs?${new URLSearchParams(view.filter).toString()}`,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${actorACookie}` },
    });
    expect(direct.statusCode).toBe(200);
    expect(applied.statusCode).toBe(200);
    expect(direct.json<{ items: Array<{ id: string }> }>().items.map((item) => item.id)).toEqual(
      applied.json<{ items: Array<{ id: string }> }>().items.map((item) => item.id),
    );
    expect(applied.json<{ items: unknown[] }>().items).not.toHaveLength(0);
  });

  it('fails closed when the migrate role inserts an invalid historical payload', async () => {
    await migrateHandle.pool.query(
      `insert into core.saved_views (workspace_id, actor_id, surface, name, filter_payload)
       values ($1, $2, 'voc', 'invalid payload', $3::jsonb)`,
      [WORKSPACE_ID, actorAId, JSON.stringify({ view: 'not-a-real-view' })],
    );
    const response = await app.inject({
      method: 'GET',
      url: '/saved-views',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${actorACookie}` },
    });
    expect(response.statusCode).toBe(422);
    expect(response.json<{ code: string }>().code).toBe('validation.failed');
  });

  it('maps the actor/surface/name unique constraint to conflict', async () => {
    const first = { surface: 'voc', name: 'Duplicate', filter: { view: 'inbox' } };
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/saved-views',
          headers: { cookie: `${SESSION_COOKIE_NAME}=${actorACookie}` },
          payload: first,
        })
      ).statusCode,
    ).toBe(201);
    const duplicate = await app.inject({
      method: 'POST',
      url: '/saved-views',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${actorACookie}` },
      payload: first,
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json<{ code: string }>().code).toBe('conflict.saved_view_name_taken');
  });

  // #4481: what this store does today, as the baseline a later move to the Core store is compared with.
  const MS_ID = '44810000-0000-4000-8000-000000000001';
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object, cookie = actorACookie) =>
    app.inject({
      method,
      url,
      headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
      ...(payload ? { payload } : {}),
    });
  const insertRow = async (surface: string, name: string, payload: object, workspaceId = WORKSPACE_ID) => {
    const { rows } = await migrateHandle.pool.query<{ id: string }>(
      `insert into core.saved_views (workspace_id, actor_id, surface, name, filter_payload)
       values ($1, $2, $3, $4, $5::jsonb) returning id`,
      [workspaceId, actorAId, surface, name, JSON.stringify(payload)],
    );
    return rows[0]?.id ?? '';
  };
  const storedRow = async (id: string) =>
    (await migrateHandle.pool.query('select name, filter_payload from core.saved_views where id = $1', [id])).rows[0];

  it.each([
    {
      surface: 'voc',
      filter: {
        view: 'triage',
        tab: 'waiting',
        managed_system_id: 'all',
        sort: 'created_at:desc',
        q: '한글 / 100%',
        'filter.severity': 'high,critical',
        'filter.analytics_area': MS_ID,
        pin_voc_id: MS_ID,
        'filter.not_a_key': 'kept',
      },
    },
    { surface: 'tasks', filter: { assignee: 'me,unassigned', priority: 'high,low', q: 'text' } },
    { surface: 'task_requests', filter: { status: 'pending_review', reviewer: 'me' } },
    { surface: 'findings', filter: { execution: 'none', assignment: 'unassigned' } },
  ])('#4481: $surface saves, renames, replaces and deletes a view with its exact payload', async ({ surface, filter }) => {
    const created = await call('POST', '/saved-views', { surface, name: 'Before', filter });
    expect(created.statusCode, created.body).toBe(201);
    const view = created.json();
    expect(view).toMatchObject({ surface, name: 'Before', filter });
    expect(await storedRow(view.id)).toEqual({ name: 'Before', filter_payload: filter });

    const renamed = await call('PATCH', `/saved-views/${view.id}`, { name: 'After' });
    expect(renamed.statusCode, renamed.body).toBe(200);
    expect(renamed.json()).toEqual({ ...view, name: 'After', updated_at: renamed.json().updated_at });
    expect(Date.parse(renamed.json().updated_at)).toBeGreaterThanOrEqual(Date.parse(view.updated_at));

    // A replaced filter is the whole new filter, not a merge with the old one.
    const next = surface === 'voc' ? { view: 'inbox' } : {};
    expect((await call('PATCH', `/saved-views/${view.id}`, { filter: next })).json().filter).toEqual(next);
    expect(await storedRow(view.id)).toEqual({ name: 'After', filter_payload: next });

    expect((await call('DELETE', `/saved-views/${view.id}`)).statusCode).toBe(204);
    expect((await call('GET', `/saved-views/${view.id}`)).statusCode).toBe(404);
    expect(await storedRow(view.id)).toBeUndefined();
  });

  it.each([MS_ID, 'unset'])('#4599: a VOC view with area %s is created, listed and stored unchanged', async (area) => {
    const filter = { view: 'triage', 'filter.analytics_area': area };
    const created = await call('POST', '/saved-views', { surface: 'voc', name: 'By area', filter });
    expect(created.statusCode, created.body).toBe(201);
    const listed = await call('GET', '/saved-views?surface=voc');
    expect(listed.statusCode, listed.body).toBe(200);
    expect(listed.json().items).toEqual([expect.objectContaining({ id: created.json().id, filter })]);
    expect(await storedRow(created.json().id)).toEqual({ name: 'By area', filter_payload: filter });
  });

  it('#4481: lists one surface by name, whatever was changed last', async () => {
    for (const name of ['b', 'c', 'a']) await insertRow('voc', name, { view: 'inbox' });
    await insertRow('tasks', '0', {});
    const listed = await call('GET', '/saved-views?surface=voc');
    expect(listed.json().items.map((item: { name: string }) => item.name)).toEqual(['a', 'b', 'c']);
  });

  it('#4481: a name is trimmed, holds 120 characters, and is taken per person and surface', async () => {
    const save = (name: string, surface = 'voc', cookie = actorACookie) =>
      call('POST', '/saved-views', { surface, name, filter: surface === 'voc' ? { view: 'inbox' } : {} }, cookie);
    const first = await save('  Shared name  ');
    expect(first.json().name).toBe('Shared name');
    expect((await save('Shared name ')).statusCode).toBe(409);
    expect((await save('shared name')).statusCode).toBe(201);
    expect((await save('Shared name', 'tasks')).statusCode).toBe(201);
    expect((await save('Shared name', 'voc', actorBCookie)).statusCode).toBe(201);
    expect((await save(` ${'n'.repeat(120)} `)).statusCode).toBe(201);
    expect((await save('n'.repeat(121))).statusCode).toBe(422);
    expect((await save('   ')).statusCode).toBe(422);
  });

  it('#4481: a past row with a view and tab that no longer match is listed as stored, refuses a rename and can be deleted', async () => {
    const filter = { view: 'triage', tab: 'mine', 'filter.old_key': 'x' };
    const id = await insertRow('voc', 'Old pair', filter);
    const listed = await call('GET', '/saved-views?surface=voc');
    expect(listed.json().items).toEqual([expect.objectContaining({ id, filter })]);
    // A rename re-checks the stored filter, so it is refused too; the row stays as it was.
    expect((await call('PATCH', `/saved-views/${id}`, { name: 'New' })).statusCode).toBe(422);
    expect(await storedRow(id)).toEqual({ name: 'Old pair', filter_payload: filter });
    expect((await call('DELETE', `/saved-views/${id}`)).statusCode).toBe(204);
  });

  it.each([
    ['voc', 'an unknown tab', { view: 'inbox', tab: 'gone' }],
    ['voc', 'a wrong value type', { view: 'inbox', q: 7 }],
    ['voc', 'no view', { q: 'text' }],
    ['tasks', 'an unknown key', { gone: 'x' }],
  ])('#4481: a past %s row with %s fails its list, keeps its payload and can be deleted by id', async (surface, _case, filter) => {
    const other = surface === 'voc' ? 'tasks' : 'voc';
    await insertRow(surface, 'Readable', surface === 'voc' ? { view: 'inbox' } : {});
    await insertRow(other, 'Other surface', other === 'voc' ? { view: 'inbox' } : {});
    const id = await insertRow(surface, 'Unreadable', filter);
    expect((await call('GET', `/saved-views?surface=${surface}`)).statusCode).toBe(422);
    expect((await call('GET', `/saved-views?surface=${other}`)).json().items).toHaveLength(1);
    expect(await storedRow(id)).toEqual({ name: 'Unreadable', filter_payload: filter });
    expect((await call('DELETE', `/saved-views/${id}`)).statusCode).toBe(204);
    expect((await call('GET', `/saved-views?surface=${surface}`)).json().items).toHaveLength(1);
  });

  it.each([
    ['a view and tab that no longer match', { view: 'triage', tab: 'mine' }],
    ['a wrong value type', { view: 'inbox', q: 7 }],
  ])('#4481: a replacement filter repairs a past row with %s under the same id', async (_case, filter) => {
    const id = await insertRow('voc', 'Past', filter);
    expect((await call('PATCH', `/saved-views/${id}`, { name: 'New' })).statusCode).toBe(422);
    const repaired = await call('PATCH', `/saved-views/${id}`, { filter: { view: 'inbox' } });
    expect(repaired.statusCode, repaired.body).toBe(200);
    expect((await call('GET', '/saved-views?surface=voc')).json().items).toEqual([repaired.json()]);
    expect(repaired.json()).toMatchObject({ id, name: 'Past', filter: { view: 'inbox' } });
    expect(await storedRow(id)).toEqual({ name: 'Past', filter_payload: { view: 'inbox' } });
  });

  it('#4481: a row of another workspace is out of reach, even for the same person', async () => {
    const { workspaceId } = await seedSecondWorkspace(migrateHandle);
    const id = await insertRow('voc', 'Elsewhere', { view: 'inbox' }, workspaceId);
    try {
      expect((await call('GET', '/saved-views')).json().items).toEqual([]);
      expect((await call('GET', `/saved-views/${id}`)).statusCode).toBe(404);
      expect((await call('PATCH', `/saved-views/${id}`, { name: 'attempt' })).statusCode).toBe(404);
      expect((await call('DELETE', `/saved-views/${id}`)).statusCode).toBe(404);
      expect(await storedRow(id)).toEqual({ name: 'Elsewhere', filter_payload: { view: 'inbox' } });
    } finally {
      await migrateHandle.pool.query('delete from core.saved_views where id = $1', [id]);
    }
  });
});
