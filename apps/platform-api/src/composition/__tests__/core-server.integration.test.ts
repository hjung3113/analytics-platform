// The core server without a product contribution (#4466 slice 2a), over a real Postgres: Log and equipment visualization
// routes and menu operations answer exactly as an address nobody ever declared, and the platform's own keep working.

import { randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadConfig } from '../../config.js';
import { type DbHandle, createDb } from '../../db/client.js';
import { SESSION_COOKIE_NAME } from '../../middleware/require-session.js';
import { buildServer } from '../../server.js';
import { loginAs } from '../../test-support/auth.js';
import { buildCoreServer } from '../core-server.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const runIntegration = Boolean(APP_URL && process.env.WORKSPACE_ID);

describe.skipIf(!runIntegration)('core server without products', () => {
  let dbHandle: DbHandle;
  let core: FastifyInstance;
  let shipped: FastifyInstance;
  let headers: Record<string, string>;

  beforeAll(async () => {
    dbHandle = createDb(APP_URL);
    core = await buildCoreServer({ config: loadConfig(), dbHandle });
    shipped = await buildServer({ config: loadConfig(), dbHandle });
    const cookie = `${SESSION_COOKIE_NAME}=${await loginAs(core, 'mock-admin-1')}`;
    const boot = await core.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: { cookie } });
    expect(boot.statusCode).toBe(200);
    headers = { cookie, 'x-csrf-token': boot.json<{ csrfToken: string }>().csrfToken };
  });

  afterAll(async () => {
    await core?.close();
    await shipped?.close();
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
