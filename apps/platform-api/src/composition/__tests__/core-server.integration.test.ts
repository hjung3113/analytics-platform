// The core server without a product contribution (#4466), over a real Postgres: Log, equipment visualization and
// Reference routes, menu operations, entity types and records answer exactly as a name or record nobody ever declared, and
// the platform's own keep working.

import { randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadConfig } from '../../config.js';
import { type DbHandle, createDb } from '../../db/client.js';
import { SESSION_COOKIE_NAME } from '../../middleware/require-session.js';
import { createAuditService } from '../../modules/core/audit/index.js';
import { VOC_AUDIT_EVENTS } from '../../modules/voc/audit-events.js';
import { buildServer } from '../../server.js';
import { loginAs } from '../../test-support/auth.js';
import { insertMsDirectly } from '../../test-support/core-fixtures.js';
import { defined } from '../../test-support/defined.js';
import { memoryStorage } from '../../test-support/memory-storage.js';
import { insertVocDirectly } from '../../test-support/voc-fixtures.js';
import { buildCoreServer } from '../core-server.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && WORKSPACE_ID);

describe.skipIf(!runIntegration)('core server without products', () => {
  let dbHandle: DbHandle;
  let core: FastifyInstance;
  let shipped: FastifyInstance;
  let headers: Record<string, string>;
  let systemId: string;
  let vocId: string;
  let adminId: string;
  let auditSystemId: string | undefined;
  const fileId = randomUUID();
  const notificationId = randomUUID();

  beforeAll(async () => {
    dbHandle = createDb(APP_URL);
    const storage = memoryStorage();
    core = await buildCoreServer({ config: loadConfig(), dbHandle, storage });
    shipped = await buildServer({ config: loadConfig(), dbHandle, storage });
    const cookie = `${SESSION_COOKIE_NAME}=${await loginAs(core, 'mock-admin-1')}`;
    const boot = await core.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: { cookie } });
    expect(boot.statusCode).toBe(200);
    headers = { cookie, 'x-csrf-token': boot.json<{ csrfToken: string }>().csrfToken };

    const { rows } = await dbHandle.pool.query<{ id: string }>(
      `select id from core.actors where workspace_id = $1 and external_id = 'mock-admin-1'`,
      [WORKSPACE_ID],
    );
    adminId = defined(rows[0], 'mock-admin-1').id;
    systemId = await insertMsDirectly(dbHandle, WORKSPACE_ID, `core-server-${fileId.slice(0, 8)}`, 'Core server test');
    vocId = (await insertVocDirectly(dbHandle, WORKSPACE_ID, systemId, adminId, 'Synthetic VOC')).id;
    const storageKey = `${WORKSPACE_ID}/${fileId}/a.txt`;
    await storage.put({ key: storageKey, bytes: Buffer.from('synthetic'), mimeType: 'text/plain' });
    await dbHandle.pool.query(
      `insert into voc.voc_attachments (id, voc_id, name, size_bytes, mime_type, storage_key, uploaded_by_actor_id, linked_at)
       values ($1, $2, 'a.txt', 9, 'text/plain', $3, $4, now())`,
      [fileId, vocId, storageKey, adminId],
    );
    await dbHandle.pool.query(
      `insert into core.notifications (id, workspace_id, actor_id, event_type, subject_type, subject_id, summary, detail, correlation_id, created_at)
       values ($1, $2, $3, 'voc.reporter_replied', 'voc', $4, 'x', '{}'::jsonb, $5, now())`,
      [notificationId, WORKSPACE_ID, adminId, vocId, randomUUID()],
    );
  });

  afterAll(async () => {
    await core?.close();
    await shipped?.close();
    // `platform_app` may not delete these rows.
    const migrate = createDb(process.env.DATABASE_URL_MIGRATE ?? '');
    try {
      await migrate.pool.query('delete from core.notifications where id = $1', [notificationId]);
      await migrate.pool.query('delete from voc.voc_attachments where id = $1', [fileId]);
      await migrate.pool.query('delete from voc.vocs where id = $1', [vocId]);
      await migrate.pool.query('delete from core.managed_systems where id = any($1)', [[systemId, auditSystemId].filter(Boolean)]);
    } finally {
      await migrate.close();
    }
    await dbHandle?.close();
  });

  /** Status and body without what differs per request: the asked name and the correlation ID. */
  const answer = async (app: FastifyInstance, url: string, payload: object, asked: string) => {
    const res = await app.inject({ method: 'POST', url, headers: { ...headers, 'idempotency-key': randomUUID() }, payload });
    const body = res.body.replaceAll(asked, '<asked>').replace(/("correlation_?[iI]d":)"[^"]*"/g, '$1"<id>"');
    return { status: res.statusCode, body };
  };

  it.each([
    '/api/v1/log-explorer/export',
    '/api/v1/log-knowledge/imports',
    '/api/v1/validation-queue/claim',
    '/api/v1/platform/files/log-archive',
    '/vocs',
  ])('answers the product route %s as an unknown route', async (url) => {
    const nobody = `${url}-nobody`;
    const unknown = await answer(core, nobody, {}, nobody);
    expect(unknown.status).toBe(404);
    expect(await answer(core, url, {}, url)).toEqual(unknown);
    expect((await answer(shipped, url, {}, url)).status).not.toBe(404);
  });

  it.each([
    ['menu-query', 'logKnowledge.vendors'],
    ['menu-query', 'eqv.layouts'],
    ['menu-action', 'logLifecycle.roundOpen'],
  ])('answers the product %s operation %s as an unknown operation', async (port, id) => {
    const ask = (app: FastifyInstance, asked: string) =>
      answer(app, `/api/v1/${port}`, port === 'menu-query' ? { endpoint: asked, context: {}, params: {} } : { action: asked, input: {} }, asked);
    const unknown = await ask(core, 'nobody.operation');
    expect(await ask(core, id)).toEqual(unknown);
    expect(await ask(shipped, id)).not.toEqual(unknown);
  });

  it('answers a product entity type as an unknown type', async () => {
    const ask = (app: FastifyInstance, type: string) => answer(app, '/api/v1/platform/entity', { type, id: vocId, scopeId: null }, type);
    const unknown = await ask(core, 'nobody');
    expect(await ask(core, 'voc')).toEqual(unknown);
    expect(await ask(shipped, 'voc')).not.toEqual(unknown);
  });

  const get = (app: FastifyInstance, url: string) => app.inject({ method: 'GET', url, headers });

  it('answers a product link end as a record that does not exist', async () => {
    const list = async (app: FastifyInstance, id: string) => {
      const res = await get(app, `/entity-links?source_type=voc&source_id=${id}`);
      return { status: res.statusCode, code: res.json<{ code?: string }>().code };
    };
    const missing = await list(core, randomUUID());
    expect(missing).toEqual({ status: 404, code: 'not_found.record' });
    expect(await list(core, vocId)).toEqual(missing);
    expect((await list(shipped, vocId)).status).toBe(200);
  });

  it('shows a notification of a product subject without the subject', async () => {
    const subjectOf = async (app: FastifyInstance) =>
      (await get(app, '/notifications?limit=100'))
        .json<{ items: { id: string; subject_ref: { visibility_state: string } }[] }>()
        .items.find(({ id }) => id === notificationId)?.subject_ref;
    expect(await subjectOf(core)).toEqual({ visibility_state: 'unavailable' });
    expect(await subjectOf(shipped)).toMatchObject({ visibility_state: 'allowed', title: 'Synthetic VOC' });
  });

  it('denies a file linked to a product record', async () => {
    expect((await get(core, `/attachments/${fileId}/download`)).statusCode).toBe(403);
    expect((await get(shipped, `/attachments/${fileId}/download`)).statusCode).toBe(200);
  });

  it('records and shows its own audit events and never a product one', async () => {
    const registered = await core.inject({
      method: 'POST', url: '/managed-systems', headers, payload: { slug: `core-audit-${fileId.slice(0, 8)}`, name: 'Core audit test' },
    });
    expect(registered.statusCode).toBe(201);
    auditSystemId = registered.json<{ id: string }>().id;
    // The product event is written as the product writes it, with its own table.
    await dbHandle.db.transaction((tx) =>
      createAuditService(VOC_AUDIT_EVENTS).record(tx, {
        workspace_id: WORKSPACE_ID, actor_id: adminId, event_type: 'internal_comment_created', subject_type: 'voc', subject_id: vocId,
        summary: 'x', detail: { voc_id: vocId, internal_comment_id: randomUUID(), actor_id: adminId, mentions: [] },
      }),
    );
    const trail = async (app: FastifyInstance, type: string, targetId: string) => {
      const res = await app.inject({ method: 'POST', url: '/api/v1/platform/audit-trail/search', headers, payload: { type, targetId } });
      const { outcome, data } = res.json<{ outcome: string; data?: { items: { action: string }[] } }>();
      return { outcome, actions: data?.items.map(({ action }) => action) };
    };
    expect(await trail(core, 'managed_system', auditSystemId)).toEqual({ outcome: 'ok', actions: ['create'] });
    expect(await trail(core, 'voc', vocId)).toEqual({ outcome: 'empty', actions: undefined });
    expect(await trail(shipped, 'voc', vocId)).toEqual({ outcome: 'ok', actions: ['create'] });
  });

  it('refuses the task assignee filter and still lists the actors', async () => {
    const actors = '/actors?workspace=current';
    const filtered = await get(core, `${actors}&taskAssigneeManagedSystemId=${systemId}`);
    expect(filtered.statusCode).toBe(422);
    expect(filtered.body).toContain('validation.failed');
    expect((await get(shipped, `${actors}&taskAssigneeManagedSystemId=${systemId}`)).statusCode).toBe(200);
    expect((await get(core, actors)).statusCode).toBe(200);
  });

  it.each([
    ['a mount point that has passed', 'after-api-tokens', 'has passed'],
    ["the plugin's own mount point", 'after-entity-links', 'has passed'],
    ['a key that is no mount point', 'after-nothing', 'does not exist'],
    ['an empty key', '', 'does not exist'],
  ])('refuses routes for %s', async (_case, point, reason) => {
    const register = async () => ({ [point]: async () => {} });
    await expect(
      buildCoreServer({ config: loadConfig(), dbHandle, routePlugins: [{ key: 'late', mount: 'after-entity-links', register }] }),
    ).rejects.toThrow(`route plugin 'late': mount point '${point}' ${reason}`);
  });

  it('still answers a platform menu operation', async () => {
    const res = await core.inject({
      method: 'POST',
      url: '/api/v1/menu-query',
      headers,
      payload: { endpoint: 'home.notices', context: {}, params: { targetScopeId: null } },
    });
    expect(res.statusCode).toBe(200);
    expect(['ok', 'empty']).toContain(res.json<{ outcome: string }>().outcome);
  });
});
