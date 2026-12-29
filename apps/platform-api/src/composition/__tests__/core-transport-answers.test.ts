// The answers a caller sees when the server refuses a request, and the client address behind the proxies (#4701).
// Status, body and address are the values measured on the raw HTTP transport before the server framework was raised, so
// a framework update that changes one of them fails here.

import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { AppConfig } from '../../config.js';
import { createRootLogger } from '../../lib/logger.js';
import { installPlatformTransport } from '../../modules/platform-port/transport.js';
import { createCoreFastifyApp, installCoreRequestGates } from '../core-transport.js';

const PUBLIC = { config: { public: true } } as const;

async function buildTransport(over: Partial<AppConfig> = {}, logger = createRootLogger({ NODE_ENV: 'test' })) {
  const limiter = { counter: 1, keys: [] as string[] };
  const pool = {
    on() {},
    query: async (_sql: string, values: unknown[]) => {
      limiter.keys.push(String(values[0]));
      return { rows: [{ counter: limiter.counter, ttl_ms: '60000' }] };
    },
  } as unknown as pg.Pool;
  const app = (await createCoreFastifyApp({
    config: {
      NODE_ENV: 'test',
      PUBLIC_ATTACHMENT_ORIGIN: "'self'",
      TRUSTED_PROXY_HOPS: 0,
      HTTP_REQUEST_TIMEOUT_MS: 30_000,
      ...over,
    } as AppConfig,
    db: {} as never,
    logger,
  })) as unknown as FastifyInstance;
  await installCoreRequestGates({
    app,
    pool,
    workspaceId: 'syn-workspace',
    apiTokenService: { authenticate: async () => ({ ok: false, reason: 'not_found' }) as never },
    sessionService: { lookupActorIdByToken: async () => null },
  });
  return { app, limiter };
}

const JSON_TYPE = { 'content-type': 'application/json' };
const MALFORMED = { code: 'validation.malformed_request', message: 'malformed request' };
const UNEXPECTED = { code: 'internal.unexpected', message: 'internal server error' };
const notFound = (method: string, url: string) => ({
  message: `Route ${method}:${url} not found`,
  error: 'Not Found',
  statusCode: 404,
});
const LONG = 'a'.repeat(101);

interface Refusal {
  name: string;
  method?: 'GET' | 'POST' | 'QUERY';
  url: string;
  headers?: Record<string, string>;
  payload?: string;
  /** The counter the rate-limit store answers with. */
  counter?: number;
  status: number;
  body: unknown;
  /** The router refuses a bad URL before any hook runs, so that answer never carried the common headers. */
  bare?: true;
}

const refusals: Refusal[] = [
  { name: 'unknown route', url: '/nope', status: 404, body: notFound('GET', '/nope') },
  { name: 'QUERY on a path without such a route', method: 'QUERY', url: '/ok', status: 404, body: notFound('QUERY', '/ok') },
  { name: 'path parameter over the length limit', url: `/p/${LONG}`, status: 404, body: notFound('GET', `/p/${LONG}`) },
  {
    name: 'path parameter over the length limit below a prefix with its own not-found answer',
    url: `/scoped/p/${LONG}`,
    status: 404,
    body: { code: 'not_found', message: 'route not found' },
  },
  {
    name: 'bad URL',
    url: '/p/%zz',
    status: 400,
    body: {
      error: 'Bad Request',
      code: 'FST_ERR_BAD_URL',
      message: "'/p/%zz' is not a valid url component",
      statusCode: 400,
    },
    bare: true,
  },
  { name: 'invalid JSON', method: 'POST', url: '/zod', headers: JSON_TYPE, payload: '{"a":', status: 422, body: MALFORMED },
  { name: 'empty JSON body', method: 'POST', url: '/zod', headers: JSON_TYPE, payload: '', status: 422, body: MALFORMED },
  {
    name: 'JSON with a prototype key',
    method: 'POST',
    url: '/zod',
    headers: JSON_TYPE,
    payload: '{"__proto__":{"x":1}}',
    status: 422,
    body: MALFORMED,
  },
  {
    name: 'unsupported media type',
    method: 'POST',
    url: '/zod',
    headers: { 'content-type': 'application/xml' },
    payload: '<a/>',
    status: 422,
    body: MALFORMED,
  },
  { name: 'missing media type', method: 'POST', url: '/zod', payload: '{"a":"1"}', status: 422, body: MALFORMED },
  {
    name: 'body over the limit',
    method: 'POST',
    url: '/small',
    headers: JSON_TYPE,
    payload: '{"a":"0123456789"}',
    status: 422,
    body: MALFORMED,
  },
  {
    name: 'body against the schema',
    method: 'POST',
    url: '/zod',
    headers: JSON_TYPE,
    payload: '{"a":1}',
    status: 422,
    body: {
      code: 'validation.failed',
      message: 'body/a Expected string, received number',
      detail: { fields: [{ path: ['a'], code: 'invalid_type' }] },
    },
  },
  { name: 'thrown string', url: '/throw-string', status: 500, body: UNEXPECTED },
  { name: 'thrown plain object with an unknown code', url: '/throw-object', status: 500, body: UNEXPECTED },
  {
    name: 'thrown null',
    url: '/throw-null',
    status: 500,
    body: {
      statusCode: 500,
      error: 'Internal Server Error',
      message: "Cannot read properties of null (reading 'code')",
    },
  },
  { name: 'thrown error', url: '/throw-error', status: 500, body: UNEXPECTED },
  { name: 'error with a 4xx status', url: '/throw-418', status: 422, body: MALFORMED },
  { name: 'error with a 5xx status', url: '/throw-503', status: 500, body: UNEXPECTED },
  {
    name: 'call over the rate limit',
    url: '/ok',
    counter: 51,
    status: 429,
    body: { code: 'rate_limited.actor', message: 'rate limit exceeded', detail: { retry_after_seconds: 60 } },
  },
];

describe('core transport refusals', () => {
  let app: FastifyInstance;
  let limiter: { counter: number };

  beforeAll(async () => {
    ({ app, limiter } = await buildTransport());
    const thrown: Record<string, unknown> = {
      '/throw-string': 'boom',
      '/throw-object': { code: 'x.y', message: 'm' },
      '/throw-null': null,
      '/throw-error': new Error('internal text'),
      '/throw-418': Object.assign(new Error('t'), { statusCode: 418 }),
      '/throw-503': Object.assign(new Error('t'), { statusCode: 503 }),
    };
    for (const [url, value] of Object.entries(thrown)) {
      app.get(url, PUBLIC, async () => {
        throw value;
      });
    }
    app.get('/ok', PUBLIC, async () => ({ ok: true }));
    app.get('/p/:id', PUBLIC, async () => ({ ok: true }));
    app.post('/zod', { ...PUBLIC, schema: { body: z.object({ a: z.string() }) } }, async () => ({ ok: true }));
    app.post('/small', { ...PUBLIC, bodyLimit: 10 }, async () => ({ ok: true }));
    await app.register(
      async (scope) => {
        installPlatformTransport(scope, { notFound: true });
        scope.get('/p/:id', PUBLIC, async () => ({ ok: true }));
      },
      { prefix: '/scoped' },
    );
    await app.ready();
  });
  beforeEach(() => {
    limiter.counter = 1;
  });
  afterAll(async () => {
    await app.close();
  });

  it.each(refusals)('$name → $status', async ({ method = 'GET', url, headers, payload, counter, status, body, bare }) => {
    if (counter !== undefined) limiter.counter = counter;
    const res = await app.inject({
      method,
      url,
      headers: { 'x-correlation-id': 'corr-syn-01', ...headers },
      ...(payload === undefined ? {} : { payload }),
    });

    expect({ status: res.statusCode, body: res.json() }).toEqual({ status, body });
    expect(res.headers['x-correlation-id']).toBe(bare ? undefined : 'corr-syn-01');
    expect(res.headers['x-content-type-options']).toBe(bare ? undefined : 'nosniff');
  });
});

describe('client address behind the proxies', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  const direct = { ip: '127.0.0.1', protocol: 'http', host: 'x.test' };
  const forwarded = { protocol: 'https', host: 'fwd.test' };

  const CHAIN = '198.51.100.9, 203.0.113.7, 192.0.2.3';

  // Each proxy appends `, <address>` to what it received (ops/platform-api/edge/nginx.conf), so nothing a client writes in
  // front may move the choice off the appended entries.
  const clientValues = [
    { from: 'a tab-only entry', value: '198.51.100.9,\t' },
    { from: 'empty entries', value: '198.51.100.9,, ,' },
    { from: 'a spoofed address with tabs', value: '198.51.100.8,\t198.51.100.9\t' },
  ];
  const behindClientValue = clientValues.flatMap(({ from, value }) => [
    { env: 'production', hops: 1, from, chain: `${value}, 192.0.2.3`, seen: { ip: '192.0.2.3', ...forwarded } },
    { env: 'production', hops: 2, from, chain: `${value}, 203.0.113.7, 192.0.2.3`, seen: { ip: '203.0.113.7', ...forwarded } },
  ] as const);

  it.each([
    { env: 'production', hops: 0, from: 'plain addresses', chain: CHAIN, seen: direct },
    { env: 'production', hops: 1, from: 'plain addresses', chain: CHAIN, seen: { ip: '192.0.2.3', ...forwarded } },
    { env: 'production', hops: 2, from: 'plain addresses', chain: CHAIN, seen: { ip: '203.0.113.7', ...forwarded } },
    { env: 'development', hops: 2, from: 'plain addresses', chain: CHAIN, seen: direct },
    ...behindClientValue,
  ] as const)('$env with $hops trusted hops behind $from → $seen.ip, also as the rate-limit key', async ({ env, hops, chain, seen }) => {
    const built = await buildTransport({ NODE_ENV: env, TRUSTED_PROXY_HOPS: hops });
    app = built.app;
    app.get('/ip', PUBLIC, async (req) => ({ ip: req.ip, protocol: req.protocol, host: req.host }));

    const res = await app.inject({
      url: '/ip',
      headers: {
        host: 'x.test',
        'x-forwarded-for': chain,
        'x-forwarded-host': 'fwd.test',
        'x-forwarded-proto': 'https',
      },
    });

    expect(res.json()).toEqual(seen);
    expect(built.limiter.keys).toEqual([seen.ip]);
  });
});

describe('request log lines', () => {
  it.each([
    { env: 'production', messages: ['incoming request', 'inside', 'request completed'] },
    { env: 'test', messages: ['inside'] },
  ] as const)('carry the correlation id as request_id in $env', async ({ env, messages }) => {
    const lines: Array<Record<string, unknown>> = [];
    const logger = createRootLogger({ NODE_ENV: 'production' }, { write: (line) => void lines.push(JSON.parse(line)) });
    const { app } = await buildTransport({ NODE_ENV: env }, logger);
    app.get('/ok', PUBLIC, async (req) => {
      req.log.info('inside');
      return { ok: true };
    });

    await app.inject({ url: '/ok', headers: { 'x-correlation-id': 'corr-syn-01' } });
    await app.close();

    expect(lines.map((line) => [line.msg, line.request_id])).toEqual(messages.map((msg) => [msg, 'corr-syn-01']));
  });
});
