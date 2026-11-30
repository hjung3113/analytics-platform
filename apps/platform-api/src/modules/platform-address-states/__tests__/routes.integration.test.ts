import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadConfig } from '../../../config.js';
import { createDb, type DbHandle } from '../../../db/client.js';
import { buildServer } from '../../../server.js';
import { loginAs, SESSION_COOKIE_NAME } from '../../../test-support/auth.js';

const appUrl = process.env.DATABASE_URL ?? '';
const migrateUrl = process.env.DATABASE_URL_MIGRATE ?? '';
const workspaceId = process.env.WORKSPACE_ID ?? '';
const url = '/api/v1/platform/address-states/commands';

describe.skipIf(!appUrl || !migrateUrl || !workspaceId)('address state commands', () => {
  let app: FastifyInstance;
  let db: DbHandle;
  let migrate: DbHandle;
  let writer: Awaited<ReturnType<typeof session>>;
  let other: Awaited<ReturnType<typeof session>>;
  const menuId = 'test:addressReport';
  const href = '/mars/test-address-report?v=1&test=address-route-limit';

  async function session(externalId: string) {
    const headers = {
      cookie: `${SESSION_COOKIE_NAME}=${await loginAs(app, externalId)}`,
      'user-agent': 'integration-test',
    };
    const boot = await app.inject({ url: '/api/v1/platform/bootstrap', headers });
    expect(boot.statusCode).toBe(200);
    const { csrfToken } = boot.json<{ csrfToken: string }>();
    return { ...headers, 'x-csrf-token': csrfToken };
  }

  beforeAll(async () => {
    db = createDb(appUrl);
    migrate = createDb(migrateUrl);
    app = await buildServer({ config: loadConfig(), dbHandle: db, menuSpaces: new Map([[menuId, 'mars']]) });
    writer = await session('mock-user-1');
    other = await session('mock-admin-1');
  });

  afterAll(async () => {
    try {
      if (app) {
        await db.pool.query('delete from platform.address_states where workspace_id = $1 and href = $2', [workspaceId, href]);
        await migrate.pool.query("delete from core.rate_limits where route_group = 'address_state_put'");
      }
    } finally {
      await app?.close();
      await db?.close();
      await migrate?.close();
    }
  });

  function send(headers: typeof writer, payload: object) {
    return app.inject({ method: 'POST', url, headers, payload });
  }

  it('limits only puts, per user, and preserves no-store on the domain refusal', async () => {
    const payload = { version: 1, op: 'put', href, menuId };
    let id = '';
    for (let i = 0; i < 600; i++) {
      const response = await send(writer, payload);
      expect(response.statusCode).toBe(200);
      const result = response.json<{ ok: true; value: { id: string } }>();
      expect(result.ok).toBe(true);
      id = result.value.id;
    }
    const limited = await send(writer, payload);
    expect(limited.statusCode).toBe(200);
    expect(limited.headers['cache-control']).toBe('no-store');
    expect(limited.json()).toEqual({ ok: false, reason: 'conflict' });

    const opened = await send(writer, { version: 1, op: 'open', id });
    expect(opened.json()).toEqual({ ok: true, value: { href, menuId } });
    const otherPut = await send(other, payload);
    expect(otherPut.json()).toEqual({ ok: true, value: { id } });
  }, 30_000);

  it('refuses a menu ID assigned to a different registered path', async () => {
    const response = await send(other, { version: 1, op: 'put', href: '/mars/other?v=1', menuId });
    expect(response.json()).toEqual({ ok: false, reason: 'invalid' });
  });

  it('requires session and CSRF and treats a malformed open ID as unavailable', async () => {
    const payload = { version: 1, op: 'open', id: 'x' };
    const anonymous = await app.inject({ method: 'POST', url, payload });
    expect(anonymous.statusCode).toBe(401);
    const csrf = await send({ ...other, 'x-csrf-token': 'wrong' }, payload);
    expect(csrf.statusCode).toBe(403);
    expect((await send(other, payload)).json()).toEqual({ ok: false, reason: 'unavailable' });
  });
});
