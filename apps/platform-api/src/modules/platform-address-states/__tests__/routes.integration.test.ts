import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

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
    app = await buildServer({ config: loadConfig(), dbHandle: db });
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

  it('opens an href-only put from a second session in the same workspace', async () => {
    const put = await send(other, { version: 1, op: 'put', href });
    expect(put.statusCode).toBe(200);
    const { value: { id } } = put.json<{ value: { id: string } }>();
    const open = await send(writer, { version: 1, op: 'open', id });
    expect(open.statusCode).toBe(200);
    expect(open.json()).toEqual({ ok: true, value: { href } });
  });

  it.each([
    { name: 'bad CSRF', headers: () => ({ ...writer, 'x-csrf-token': 'wrong' }), status: 403, max: 100, ip: '192.0.2.10' },
    { name: 'invalid Bearer', headers: () => ({ ...writer, authorization: 'Bearer invalid' }), status: 401, max: 50, ip: '192.0.2.11' },
    { name: 'invalid cookie', headers: () => ({ cookie: `${SESSION_COOKIE_NAME}=invalid` }), status: 403, max: 50, ip: '192.0.2.12' },
  ])('charges rejected puts with $name to the ordinary tier', async ({ headers, status, max, ip }) => {
    const request = () => app.inject({
      method: 'POST', url, headers: headers(), remoteAddress: ip, payload: { version: 1, op: 'put', href },
    });
    const first = await request();
    const second = await request();
    expect([first.statusCode, second.statusCode]).toEqual([status, status]);
    expect(Number(first.headers['x-ratelimit-limit'])).toBe(max);
    const remaining = Number(first.headers['x-ratelimit-remaining']);
    expect(Number(second.headers['x-ratelimit-remaining'])).toBe(remaining - 1);
  });

  // Fastify's body parser refuses these before any route hook that reads the command, so the route's error path
  // must charge the ordinary tier itself.
  describe('body-parser refusals with a session cookie', () => {
    const oversized = JSON.stringify({ version: 1, op: 'put', href: `/mars/r?v=1&x=${'a'.repeat(2 * 1024 * 1024)}` });
    const refusals = [
      { name: 'unsupported media type', contentType: 'text/plain', body: 'put' },
      { name: 'body over the limit', contentType: 'application/json', body: oversized },
      { name: 'malformed JSON', contentType: 'application/json', body: '{"version":1,' },
    ];

    // The ordinary tier keys a cookie request by its actor; clear that actor's buckets so other cases start fresh.
    afterEach(async () => {
      await migrate.pool.query(
        `delete from core.rate_limits where key like '%' || (
          select id::text from core.actors where workspace_id = $1 and external_id = 'mock-admin-1') || '%'`,
        [workspaceId],
      );
    });

    it.each(refusals)('charges $name to the ordinary tier', async ({ contentType, body }) => {
      const headers = { ...other, 'content-type': contentType };
      const request = () => app.inject({ method: 'POST', url, headers, body, remoteAddress: '192.0.2.20' });
      const first = await request();
      const second = await request();
      expect(first.statusCode).toBeGreaterThanOrEqual(400);
      expect(first.statusCode).not.toBe(429);
      expect(first.headers['x-ratelimit-limit']).toBeDefined();
      expect(Number(second.headers['x-ratelimit-remaining'])).toBe(Number(first.headers['x-ratelimit-remaining']) - 1);
    });

    it('answers the ordinary 429 once oversized bodies exhaust it', async () => {
      const headers = { ...other, 'content-type': 'application/json' };
      const request = () => app.inject({ method: 'POST', url, headers, body: oversized, remoteAddress: '192.0.2.21' });
      let last = await request();
      for (let sent = 1; sent < 200 && last.statusCode !== 429; sent += 1) last = await request();
      expect(last.statusCode).toBe(429);
      expect(last.json<{ code: string }>().code).toMatch(/^rate_limited\./);
    });
  });

  it('limits only puts, per user, and preserves no-store on the domain refusal', async () => {
    const payload = { version: 1, op: 'put', href };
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
    expect(opened.json()).toEqual({ ok: true, value: { href } });
    const otherPut = await send(other, payload);
    expect(otherPut.json()).toEqual({ ok: true, value: { id } });
  }, 30_000);

  it('rejects a legacy menu ID in the strict put body', async () => {
    const response = await send(other, { version: 1, op: 'put', href, menuId: 'report' });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ code: 'validation.malformed_request' });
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
