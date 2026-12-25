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
import { DATA_FILE_BODY_TIMEOUT_MS } from '../../modules/platform-port/index.js';
import {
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
});
