import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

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

  // Fastify's own parser refuses an unregistered media type (415) and an oversized body (413) before any route hook;
  // plain text and malformed JSON are parsed and refused by the route. All four must charge the ordinary tier once.
  describe('body refusals with a session cookie', () => {
    const oversized = JSON.stringify({ version: 1, op: 'put', href: `/mars/r?v=1&x=${'a'.repeat(2 * 1024 * 1024)}` });
    const refusals = [
      { name: 'an unregistered media type', contentType: 'application/xml', body: '<put/>' },
      { name: 'a body over the limit', contentType: 'application/json', body: oversized },
      { name: 'plain text', contentType: 'text/plain', body: 'put' },
      { name: 'malformed JSON', contentType: 'application/json', body: '{"version":1,' },
    ];
    let bucket: string;

    // The ordinary tier keys a cookie request by `<workspace>:<actor>` in route group `global`. Only that row is reset.
    const resetBucket = () =>
      migrate.pool.query("delete from core.rate_limits where key = $1 and route_group = 'global'", [bucket]);
    const refuse = (contentType: string, body: string) =>
      app.inject({ method: 'POST', url, headers: { ...other, 'content-type': contentType }, body });

    beforeAll(async () => {
      const { rows } = await migrate.pool.query<{ id: string }>(
        "select id from core.actors where workspace_id = $1 and external_id = 'mock-admin-1'", [workspaceId]);
      const [admin] = rows;
      if (!admin) throw new Error('mock-admin-1 is not seeded');
      bucket = `${workspaceId}:${admin.id}`;
    });
    beforeEach(resetBucket);
    afterAll(resetBucket);

    it.each(refusals)('charges $name once to the ordinary tier', async ({ contentType, body }) => {
      const first = await refuse(contentType, body);
      const second = await refuse(contentType, body);
      for (const response of [first, second]) {
        expect(response.statusCode).toBe(422);
        expect(response.json()).toEqual({ code: 'validation.malformed_request', message: expect.any(String) });
        expect(response.headers['x-ratelimit-limit']).toBe('100');
      }
      expect(Number(first.headers['x-ratelimit-remaining'])).toBe(99);
      expect(Number(second.headers['x-ratelimit-remaining'])).toBe(98);
    });

    it('answers the ordinary 429 when an oversized body passes the limit', async () => {
      expect((await refuse('application/json', oversized)).statusCode).toBe(422);
      await migrate.pool.query("update core.rate_limits set counter = 99 where key = $1 and route_group = 'global'", [bucket]);
      const atLimit = await refuse('application/json', oversized);
      expect(atLimit.statusCode).toBe(422);
      const over = await refuse('application/json', oversized);
      expect(over.statusCode).toBe(429);
      expect(over.json<{ code: string }>().code).toBe('rate_limited.actor');
      expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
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

  // Historical parity witness (#4466 slice 1, ref 7383252f2): open commands charge the ordinary
  // bucket once on both paths and execute limiter -> CSRF lookup [-> session load].
  describe('open-route ordinary debit and guard order (#4466 slice 1)', () => {
    async function ordinaryCounter(key: string): Promise<number> {
      const { rows } = await migrate.pool.query<{ counter: number }>(
        "select counter from core.rate_limits where key = $1 and route_group = 'global'",
        [key],
      );
      return Number(rows[0]?.counter ?? 0);
    }

    function recordGuardQueries() {
      const probes: string[] = [];
      const origQuery = db.pool.query.bind(db.pool);
      const patched = ((...args: unknown[]) => {
        const first = args[0];
        const sql = typeof first === 'string'
          ? first
          : first && typeof first === 'object' && 'text' in first
            ? String((first as { text: unknown }).text)
            : '';
        if (sql.includes('core.rate_limits')) probes.push('rateLimit');
        else if (sql.includes('csrf_token')) probes.push('db.getCsrfToken');
        else if (sql.includes('WITH touched AS')) probes.push('db.loadAndTouch');
        return (origQuery as (...a: unknown[]) => unknown)(...args);
      }) as typeof db.pool.query;
      db.pool.query = patched;
      return {
        probes,
        restore: () => {
          db.pool.query = origQuery;
        },
      };
    }

    it('charges allowed open once and runs limiter -> CSRF lookup -> session load', async () => {
      const { rows } = await migrate.pool.query<{ id: string }>(
        "select id from core.actors where workspace_id = $1 and external_id = 'mock-user-1'",
        [workspaceId],
      );
      const writerRow = rows[0];
      if (!writerRow) throw new Error('mock-user-1 is not seeded');
      const bucket = `${workspaceId}:${writerRow.id}`;
      await migrate.pool.query(
        "delete from core.rate_limits where key = $1 and route_group = 'global'",
        [bucket],
      );

      const before = await ordinaryCounter(bucket);
      const rec = recordGuardQueries();
      try {
        const res = await send(writer, { version: 1, op: 'open', id: 'probe' });
        expect(res.statusCode).toBe(200);
        expect(Number(res.headers['x-ratelimit-limit'])).toBe(100);
      } finally {
        rec.restore();
      }
      const after = await ordinaryCounter(bucket);
      expect(after - before).toBe(1);
      expect(rec.probes).toEqual(['rateLimit', 'db.getCsrfToken', 'db.loadAndTouch']);
    });

    it('charges CSRF-denied open once and stops after limiter -> CSRF lookup', async () => {
      const ip = '192.0.2.77';
      await migrate.pool.query(
        "delete from core.rate_limits where key = $1 and route_group = 'global'",
        [ip],
      );

      const before = await ordinaryCounter(ip);
      const rec = recordGuardQueries();
      try {
        const res = await app.inject({
          method: 'POST',
          url,
          remoteAddress: ip,
          headers: {
            'content-type': 'application/json',
            cookie: `${SESSION_COOKIE_NAME}=stale-session`,
          },
          payload: { version: 1, op: 'open', id: 'probe' },
        });
        expect(res.statusCode).toBe(403);
        expect(res.json()).toMatchObject({ code: 'csrf.invalid' });
        expect(Number(res.headers['x-ratelimit-limit'])).toBe(50);
      } finally {
        rec.restore();
      }
      const after = await ordinaryCounter(ip);
      expect(after - before).toBe(1);
      expect(rec.probes).toEqual(['rateLimit', 'db.getCsrfToken']);
    });
  });
});
