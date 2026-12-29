// Focused route tests for the moved core Fastify transport and root gates (#4466 slice 1):
// parser/error mapping, token bucket selection, ordinary session vs IP bucket delta,
// body-limit / request-timeout backstop, cross-site guard and correlation ID.

import { EventEmitter } from 'node:events';

import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { AppConfig } from '../../config.js';
import { HttpError } from '../../lib/errors.js';
import { SESSION_COOKIE_NAME } from '../../middleware/require-session.js';
import { VALIDATION_QUEUE_ROUTE_PREFIX, workerRoutes } from '../../modules/log-lifecycle/worker-routes.js';
import {
  MENU_QUERY_PREFIX,
  createMenuDispatchRegistry,
  menuQueryDispatchRoutes,
} from '../../modules/menu-dispatch/index.js';
import { DATA_FILE_BODY_TIMEOUT_MS } from '../../modules/platform-port/index.js';
import {
  SESSION_MENU_QUERY_SUFFIX,
  TOKEN_MUTATION_SUFFIX,
  createCoreFastifyApp,
  installCoreRequestGates,
} from '../core-transport.js';

const WORKSPACE_ID = '00000000-0000-4000-8000-000000000025';
const ACTOR_ID = '10000000-0000-4000-8000-000000000001';
const TOKEN_ID = '20000000-0000-4000-8000-000000000001';

function makeConfig(over: Partial<AppConfig> = {}): AppConfig {
  return {
    NODE_ENV: 'test',
    PORT: 3001,
    HOST: '127.0.0.1',
    AUTH_PROVIDER: 'mock',
    WORKSPACE_ID,
    WORKSPACE_NAME: 'Platform',
    SEED_MODE: 'core',
    PUBLIC_ATTACHMENT_ORIGIN: "'self'",
    TRUSTED_PROXY_HOPS: 0,
    NOTIFICATION_EMAIL_CHANNEL: 'mock',
    VOC_SIMILARITY_PREVIEW: 'enabled',
    PERMISSION_SPACE_GRANTS: 'disabled',
    EMBEDDING_PROVIDER: 'disabled',
    EMBEDDING_VERSION: 1,
    OIDC_SCOPES: 'openid email profile',
    DB_POOL_MAX: 10,
    DB_POOL_ACQUIRE_TIMEOUT_MS: 5_000,
    DB_STATEMENT_TIMEOUT_MS: 15_000,
    DB_LOCK_TIMEOUT_MS: 5_000,
    DB_IDLE_IN_TRANSACTION_TIMEOUT_MS: 30_000,
    HTTP_REQUEST_TIMEOUT_MS: 30_000,
    ATTACHMENT_UPLOAD_CONCURRENCY: 4,
    MENU_RESOLVER_TIMEOUT_MS: 3_000,
    MENU_UPSTREAM_TIMEOUT_MS: 27_000,
    JOBS_DISABLED: false,
    PLATFORM_IN_HOUSE: false,
    ...over,
  };
}

function makeFakePool() {
  const counters = new Map<string, number>();
  const rows: Array<{ key: string; routeGroup: string; counter: number }> = [];
  const pool = Object.assign(new EventEmitter(), {
    query: vi.fn(async (_sql: string, values?: unknown[]) => {
      const key = typeof values?.[0] === 'string' ? values[0] : '';
      const routeGroup = typeof values?.[1] === 'string' ? values[1] : '';
      const counterKey = `${routeGroup}:${key}`;
      const counter = (counters.get(counterKey) ?? 0) + 1;
      counters.set(counterKey, counter);
      rows.push({ key, routeGroup, counter });
      return { rows: [{ counter, ttl_ms: '60000' }] };
    }),
  });
  return { pool: pool as unknown as pg.Pool, rows };
}

async function createTransportApp(opts: {
  config?: Partial<AppConfig>;
  tokenAuth?: (bearer: string, ip: string) => Promise<
    | { ok: true; workspaceId: string; tokenId: string; actorId: string; scopes: string[]; session: never; actor: never }
    | { ok: false; reason: string }
  >;
  sessionLookup?: (token: string) => Promise<{ workspace_id: string; actor_id: string } | null>;
} = {}) {
  const { pool, rows } = makeFakePool();
  const app = await createCoreFastifyApp({
    config: makeConfig(opts.config),
    db: {} as never,
  });
  const authenticate = vi.fn(
    opts.tokenAuth ?? (async () => ({ ok: false as const, reason: 'not_found' })),
  );
  const lookupActorIdByToken = vi.fn(
    opts.sessionLookup ?? (async () => null),
  );
  await installCoreRequestGates({
    app,
    pool,
    workspaceId: WORKSPACE_ID,
    apiTokenService: { authenticate: authenticate as never },
    sessionService: { lookupActorIdByToken },
  });
  return { app, rows, authenticate, lookupActorIdByToken };
}

describe('core-transport root Fastify setup (#4466 slice 1)', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('pins Node requestTimeout to the longest budget, headersTimeout to HTTP_REQUEST_TIMEOUT_MS, and rejects a route budget above requestTimeout', async () => {
    const built = await createTransportApp({ config: { HTTP_REQUEST_TIMEOUT_MS: 12_345 } });
    const server = built.app as unknown as FastifyInstance;
    app = server;
    expect(server.server.requestTimeout).toBe(DATA_FILE_BODY_TIMEOUT_MS);
    expect(server.server.headersTimeout).toBe(12_345);

    expect(() =>
      server.post(
        '/too-long',
        { config: { public: true, requestBodyTimeoutMs: DATA_FILE_BODY_TIMEOUT_MS + 1 } },
        async () => ({ ok: true }),
      ),
    ).toThrow(/exceeds the server's requestTimeout/);
  });

  it('maps Zod validation errors to 422 validation.failed, HttpError to its code, malformed JSON to validation.malformed_request, and echoes X-Correlation-Id', async () => {
    const built = await createTransportApp();
    app = built.app as unknown as FastifyInstance;
    app.post(
      '/zod',
      { config: { public: true }, schema: { body: z.object({ count: z.number().int() }) } },
      async (req) => req.body,
    );
    app.get('/http-err', { config: { public: true } }, async () => {
      throw new HttpError('auth.session_invalid', 'missing');
    });
    await app.ready();

    const invalid = await app.inject({
      method: 'POST',
      url: '/zod',
      headers: { 'x-correlation-id': 'corr-syn-01' },
      payload: { count: 'not-a-number' },
    });
    expect(invalid.statusCode).toBe(422);
    expect(invalid.headers['x-correlation-id']).toBe('corr-syn-01');
    expect(invalid.json()).toMatchObject({ code: 'validation.failed' });

    const malformed = await app.inject({
      method: 'POST',
      url: '/zod',
      headers: { 'content-type': 'application/json' },
      payload: '{bad json',
    });
    expect(malformed.statusCode).toBe(422);
    expect(malformed.json()).toMatchObject({ code: 'validation.malformed_request' });

    const httpErr = await app.inject({ method: 'GET', url: '/http-err' });
    expect(httpErr.statusCode).toBe(401);
    expect(httpErr.json()).toMatchObject({ code: 'auth.session_invalid' });
  });

  it('applies ordinary bucket deltas: 50/min IP, 100/min session, 10/min token mutation, distinct token read bucket, and health exempt', async () => {
    const built = await createTransportApp({
      sessionLookup: async (tok) =>
        tok === 'sess-1' ? { workspace_id: WORKSPACE_ID, actor_id: ACTOR_ID } : null,
      tokenAuth: async (bearer) =>
        bearer === 'good-token'
          ? {
              ok: true,
              workspaceId: WORKSPACE_ID,
              tokenId: TOKEN_ID,
              actorId: ACTOR_ID,
              scopes: [],
              session: { session: { id: 's', workspaceId: WORKSPACE_ID }, actor: { id: ACTOR_ID, roleLevel: 'user' } } as never,
              actor: {} as never,
            }
          : { ok: false, reason: 'invalid' },
    });
    app = built.app as unknown as FastifyInstance;
    app.get('/ordinary', { config: { public: true } }, async () => ({ ok: true }));
    app.get('/tok-read', { config: { public: true, tokenCallable: true } }, async () => ({ ok: true }));
    app.post('/tok-mut', { config: { public: true, tokenCallable: true, tokenMutation: true } }, async () => ({ ok: true }));
    app.get('/health/ready', { config: { public: true } }, async () => ({ status: 'ok' }));
    await app.ready();

    // Unauthenticated IP bucket: 50 ok, #51 => 429.
    for (let i = 0; i < 50; i += 1) {
      const r = await app.inject({ method: 'GET', url: '/ordinary', remoteAddress: '192.0.2.10' });
      expect(r.statusCode).toBe(200);
    }
    const ipOver = await app.inject({ method: 'GET', url: '/ordinary', remoteAddress: '192.0.2.10' });
    expect(ipOver.statusCode).toBe(429);
    expect(ipOver.json()).toMatchObject({ code: 'rate_limited.actor' });

    // Ordinary session bucket delta: 100 ok (not 50), #101 => 429, independent from IP.
    for (let i = 0; i < 100; i += 1) {
      const r = await app.inject({
        method: 'GET',
        url: '/ordinary',
        remoteAddress: '192.0.2.10',
        headers: { cookie: `${SESSION_COOKIE_NAME}=sess-1` },
      });
      expect(r.statusCode).toBe(200);
    }
    const sessOver = await app.inject({
      method: 'GET',
      url: '/ordinary',
      remoteAddress: '192.0.2.10',
      headers: { cookie: `${SESSION_COOKIE_NAME}=sess-1` },
    });
    expect(sessOver.statusCode).toBe(429);

    // Token mutation bucket: 10 ok on `<ws>:token:<id>:mutation`, #11 => 429.
    for (let i = 0; i < 10; i += 1) {
      const r = await app.inject({
        method: 'POST',
        url: '/tok-mut',
        headers: { authorization: 'Bearer good-token' },
      });
      expect(r.statusCode).toBe(200);
    }
    const tokMutOver = await app.inject({
      method: 'POST',
      url: '/tok-mut',
      headers: { authorization: 'Bearer good-token' },
    });
    expect(tokMutOver.statusCode).toBe(429);
    expect(built.rows.some((r) => r.key === `${WORKSPACE_ID}:token:${TOKEN_ID}${TOKEN_MUTATION_SUFFIX}`)).toBe(true);

    // Token read bucket is independent from token mutation bucket.
    const tokRead = await app.inject({
      method: 'GET',
      url: '/tok-read',
      headers: { authorization: 'Bearer good-token' },
    });
    expect(tokRead.statusCode).toBe(200);

    // Bad Bearer ignores session cookie and counts against IP bucket (already exhausted on 192.0.2.10).
    const badBearer = await app.inject({
      method: 'GET',
      url: '/tok-read',
      remoteAddress: '192.0.2.10',
      headers: { authorization: 'Bearer wrong', cookie: `${SESSION_COOKIE_NAME}=sess-1` },
    });
    expect(badBearer.statusCode).toBe(429);

    // Health probes are exempt from the global limiter even from an exhausted IP.
    const health = await app.inject({ method: 'GET', url: '/health/ready', remoteAddress: '192.0.2.10' });
    expect(health.statusCode).toBe(200);
  });

  // #3987: a route-level errorHandler that rethrows must not turn the limiter's refusal into a 200 body.
  it.each([
    '/claim',
    '/vf-followups/claim',
    `/vf-followups/${TOKEN_ID}/heartbeat`,
    `/vf-followups/${TOKEN_ID}/result`,
    `/requests/${TOKEN_ID}/attempts/1/vf-review-snapshots`,
  ])('answers 429 with the limiter body and headers on the worker route %s', async (path) => {
    const built = await createTransportApp();
    app = built.app as unknown as FastifyInstance;
    // The limiter refuses before any handler, so the services are never reached.
    await app.register(workerRoutes, {
      prefix: VALIDATION_QUEUE_ROUTE_PREFIX,
      sessionService: {} as never,
      queue: {} as never,
      roundLog: {} as never,
      vfSnapshots: {} as never,
      vfFollowups: {} as never,
      workspaceId: WORKSPACE_ID,
    });
    await app.ready();

    const call = () => built.app.inject({ method: 'POST', url: `${VALIDATION_QUEUE_ROUTE_PREFIX}${path}` });
    for (let i = 0; i < 50; i += 1) expect((await call()).statusCode).toBe(401);
    const refused = await call();

    expect(refused.statusCode, refused.body).toBe(429);
    expect(refused.json()).toEqual({
      code: 'rate_limited.actor',
      message: 'rate limit exceeded',
      detail: { retry_after_seconds: 60 },
    });
    expect(refused.headers).toMatchObject({
      'content-type': 'application/json; charset=utf-8',
      'retry-after': '60',
      'x-ratelimit-limit': '50',
      'x-ratelimit-remaining': '0',
      'x-ratelimit-reset': '60',
    });
  });

  it('rejects cross-site state-changing requests carrying the session cookie before the handler runs', async () => {
    const built = await createTransportApp();
    app = built.app as unknown as FastifyInstance;
    const handler = vi.fn(async () => ({ ok: true }));
    app.post('/mutate', { config: { public: true } }, handler);
    await app.ready();

    const res = await app.inject({
      method: 'POST',
      url: '/mutate',
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=sess-1`,
        'sec-fetch-site': 'cross-site',
      },
    });
    expect(res.statusCode).toBe(403);
    expect(handler).not.toHaveBeenCalled();
  });

  it('gives authenticated sessions a separate 600/min bucket on POST /api/v1/menu-query without touching the 100/min ordinary bucket', async () => {
    const actor2 = '10000000-0000-4000-8000-000000000002';
    const foreignWorkspace = '10000000-0000-4000-8000-000000000099';
    const sessions = new Map<string, { workspace_id: string; actor_id: string }>([
      ['sess-1', { workspace_id: WORKSPACE_ID, actor_id: ACTOR_ID }],
      ['sess-2', { workspace_id: WORKSPACE_ID, actor_id: actor2 }],
      ['sess-foreign', { workspace_id: foreignWorkspace, actor_id: ACTOR_ID }],
    ]);
    const built = await createTransportApp({
      sessionLookup: async (tok) => sessions.get(tok) ?? null,
    });
    app = built.app as unknown as FastifyInstance;
    app.get('/ordinary', { config: { public: true } }, async () => ({ ok: true }));
    const loadSession = async (tok: string) => {
      const hit = sessions.get(tok);
      if (!hit) return null;
      return {
        session: { id: tok, workspaceId: hit.workspace_id, actorId: hit.actor_id, csrfToken: 'csrf' },
        actor: { id: hit.actor_id, workspaceId: hit.workspace_id, roleLevel: 'user', actorType: 'internal_member' },
      };
    };
    await app.register(menuQueryDispatchRoutes, {
      prefix: MENU_QUERY_PREFIX,
      workspaceId: WORKSPACE_ID,
      registry: createMenuDispatchRegistry([]),
      sessionService: {
        loadActive: loadSession,
        loadAndTouch: loadSession,
      } as never,
    });
    await app.ready();

    const foreignHeaders = { cookie: `${SESSION_COOKIE_NAME}=sess-foreign` };
    for (let request = 0; request < 2; request += 1) {
      const denied = await app.inject({ method: 'POST', url: MENU_QUERY_PREFIX, headers: foreignHeaders, payload: {} });
      expect(denied.statusCode).toBe(403);
      expect(denied.json()).toMatchObject({ code: 'auth.workspace_mismatch' });
    }
    expect(built.lookupActorIdByToken).toHaveBeenCalledTimes(1);
    expect(built.rows.filter(row => row.routeGroup === 'global').map(row => row.key)).toEqual([
      `${foreignWorkspace}:${ACTOR_ID}`, `${foreignWorkspace}:${ACTOR_ID}`,
    ]);

    // Actor 1: 600 menu queries pass, #601 is 429 with retry_after_seconds; ordinary route still passes.
    const sess1Headers = { cookie: `${SESSION_COOKIE_NAME}=sess-1` };
    for (let i = 0; i < 600; i += 1) {
      const r = await app.inject({
        method: 'POST',
        url: MENU_QUERY_PREFIX,
        headers: sess1Headers,
        payload: {},
      });
      expect(r.statusCode, `menu-query #${i + 1}`).toBe(200);
    }
    const over = await app.inject({
      method: 'POST',
      url: MENU_QUERY_PREFIX,
      headers: sess1Headers,
      payload: {},
    });
    expect(over.statusCode).toBe(429);
    expect(over.json()).toMatchObject({
      code: 'rate_limited.actor',
      detail: { retry_after_seconds: 60 },
    });
    expect(over.headers['x-ratelimit-limit']).toBe('600');
    expect(
      built.rows.some((r) => r.routeGroup === 'global' && r.key === `${WORKSPACE_ID}:${ACTOR_ID}${SESSION_MENU_QUERY_SUFFIX}`),
    ).toBe(true);

    const ordinaryAfter = await app.inject({
      method: 'GET',
      url: '/ordinary',
      headers: sess1Headers,
    });
    expect(ordinaryAfter.statusCode).toBe(200);

    // Actor 2: 100 ordinary calls exhaust the general bucket without reducing menu queries.
    const sess2Headers = { cookie: `${SESSION_COOKIE_NAME}=sess-2` };
    for (let i = 0; i < 100; i += 1) {
      const r = await app.inject({ method: 'GET', url: '/ordinary', headers: sess2Headers });
      expect(r.statusCode).toBe(200);
    }
    expect((await app.inject({ method: 'GET', url: '/ordinary', headers: sess2Headers })).statusCode).toBe(429);

    for (let i = 0; i < 600; i += 1) {
      const r = await app.inject({
        method: 'POST',
        url: MENU_QUERY_PREFIX,
        headers: sess2Headers,
        payload: {},
      });
      expect(r.statusCode, `actor2 menu-query #${i + 1}`).toBe(200);
    }
    const actor2Over = await app.inject({
      method: 'POST',
      url: MENU_QUERY_PREFIX,
      headers: sess2Headers,
      payload: {},
    });
    expect(actor2Over.statusCode).toBe(429);
  });

  it('keeps token, no-cookie, unknown-session, and failed-lookup calls on POST /api/v1/menu-query in their shared bucket and limit', async () => {
    const built = await createTransportApp({
      sessionLookup: async (tok) => {
        if (tok === 'sess-1') return { workspace_id: WORKSPACE_ID, actor_id: ACTOR_ID };
        if (tok === 'failing-cookie') throw new Error('simulated lookup failure');
        return null;
      },
      tokenAuth: async (bearer) =>
        bearer === 'good-token'
          ? {
              ok: true,
              workspaceId: WORKSPACE_ID,
              tokenId: TOKEN_ID,
              actorId: ACTOR_ID,
              scopes: [],
              session: {
                session: { id: `token:${TOKEN_ID}`, workspaceId: WORKSPACE_ID, actorId: ACTOR_ID },
                actor: { id: ACTOR_ID, workspaceId: WORKSPACE_ID, roleLevel: 'user', actorType: 'internal_member' },
              } as never,
              actor: {} as never,
            }
          : { ok: false, reason: 'invalid' },
    });
    app = built.app as unknown as FastifyInstance;
    app.get('/ordinary', { config: { public: true, tokenCallable: true } }, async () => ({ ok: true }));
    await app.register(menuQueryDispatchRoutes, {
      prefix: MENU_QUERY_PREFIX,
      workspaceId: WORKSPACE_ID,
      registry: createMenuDispatchRegistry([]),
      sessionService: { loadActive: async () => null, loadAndTouch: async () => null } as never,
    });
    await app.ready();

    // Bearer token (even with a valid session cookie alongside): 50 menu-query + 50 ordinary = 100 in one bucket, #101 => 429.
    const tokenHeaders = {
      authorization: 'Bearer good-token',
      cookie: `${SESSION_COOKIE_NAME}=sess-1`,
    };
    for (let i = 0; i < 50; i += 1) {
      expect((await app.inject({ method: 'POST', url: MENU_QUERY_PREFIX, headers: tokenHeaders, payload: {} })).statusCode).toBe(200);
      expect((await app.inject({ method: 'GET', url: '/ordinary', headers: tokenHeaders })).statusCode).toBe(200);
    }
    const tokenOver = await app.inject({
      method: 'POST',
      url: MENU_QUERY_PREFIX,
      headers: tokenHeaders,
      payload: {},
    });
    expect(tokenOver.statusCode).toBe(429);
    expect(tokenOver.headers['x-ratelimit-limit']).toBe('100');
    const tokenKey = `${WORKSPACE_ID}:token:${TOKEN_ID}`;
    const tokenRows = built.rows.filter((r) => r.key.includes(`:token:${TOKEN_ID}`));
    expect(new Set(tokenRows.map((r) => `${r.routeGroup}:${r.key}`))).toEqual(new Set([`global:${tokenKey}`]));
    expect(tokenRows.at(-1)?.counter).toBe(101);

    // No cookie, unknown/made-up cookie, failed lookup: each shares one 50/min IP bucket across menu-query and ordinary.
    const ipCases: Array<{ name: string; ip: string; headers?: Record<string, string> }> = [
      { name: 'no cookie', ip: '192.0.2.21' },
      { name: 'unknown session', ip: '192.0.2.22', headers: { cookie: `${SESSION_COOKIE_NAME}=made-up-cookie` } },
      { name: 'failed lookup', ip: '192.0.2.23', headers: { cookie: `${SESSION_COOKIE_NAME}=failing-cookie` } },
    ];
    for (const c of ipCases) {
      for (let i = 0; i < 25; i += 1) {
        const mq = await app.inject({
          method: 'POST',
          url: MENU_QUERY_PREFIX,
          remoteAddress: c.ip,
          ...(c.headers ? { headers: c.headers } : {}),
          payload: {},
        });
        expect(mq.statusCode, `${c.name} menu-query #${i + 1}`).toBe(401);
        const ord = await app.inject({
          method: 'GET',
          url: '/ordinary',
          remoteAddress: c.ip,
          ...(c.headers ? { headers: c.headers } : {}),
        });
        expect(ord.statusCode, `${c.name} ordinary #${i + 1}`).toBe(200);
      }
      const over = await app.inject({
        method: 'POST',
        url: MENU_QUERY_PREFIX,
        remoteAddress: c.ip,
        ...(c.headers ? { headers: c.headers } : {}),
        payload: {},
      });
      expect(over.statusCode, `${c.name} #51`).toBe(429);
      expect(over.headers['x-ratelimit-limit']).toBe('50');
      const ipRows = built.rows.filter((r) => r.key.startsWith(c.ip));
      expect(new Set(ipRows.map((r) => `${r.routeGroup}:${r.key}`))).toEqual(new Set([`global:${c.ip}`]));
      expect(ipRows.at(-1)?.counter).toBe(51);
    }
  });
});
