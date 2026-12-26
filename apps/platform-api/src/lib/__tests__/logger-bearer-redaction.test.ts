import { Writable } from 'node:stream';

import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import Fastify, { type FastifyBaseLogger } from 'fastify';
import pg from 'pg';
import { type Logger, symbols } from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { createCoreFastifyApp } from '../../composition/core-transport.js';
import type { AppConfig } from '../../config.js';
import { defined } from '../../test-support/defined.js';
import { registerHttpErrorHandler } from '../http-error-handler.js';
import { createRootLogger, reqLogSerializer } from '../logger.js';

describe('request log redaction of the Bearer API token', () => {
  it('removes req.headers.authorization from the log line', () => {
    const chunks: string[] = [];
    const sink = new Writable({ write(chunk, _enc, cb) { chunks.push(String(chunk)); cb(); } });
    const log = createRootLogger({ NODE_ENV: 'development' }, sink);
    const secret = `ap_deadbeef_${'S'.repeat(43)}`;
    log.info({ req: { method: 'POST', url: '/api/v1/menu-query', headers: { authorization: `Bearer ${secret}`, cookie: 'platform_session=x' } } }, 'incoming request');
    const line = chunks.join('');
    expect(line).toContain('incoming request');
    expect(line).not.toContain(secret);
    expect(line).not.toContain('Bearer');
    expect(line).not.toContain('platform_session');
  });
});

// The default `req` serializer drops every header, so the case above passes without `redact.paths`. A child logger whose
// serializer keeps the headers is the path that only `redact.paths` guards (#4701).
interface Sink {
  logger: Logger;
  lines: string[];
  close: () => Promise<void>;
}

const loggers: Array<{ name: string; open: () => Promise<Sink> }> = [
  {
    name: 'createRootLogger',
    open: async () => {
      const lines: string[] = [];
      const logger = createRootLogger({ NODE_ENV: 'production' }, { write: (line) => void lines.push(line) });
      return { logger, lines, close: async () => {} };
    },
  },
  {
    name: 'the fallback logger of createCoreFastifyApp',
    open: async () => {
      const app = await createCoreFastifyApp({
        config: {
          NODE_ENV: 'production',
          PUBLIC_ATTACHMENT_ORIGIN: "'self'",
          TRUSTED_PROXY_HOPS: 0,
          HTTP_REQUEST_TIMEOUT_MS: 30_000,
        } as AppConfig,
        db: {} as never,
      });
      // This logger takes no destination: catch what it hands to its stdout stream.
      const lines: string[] = [];
      const { [symbols.streamSym]: stream } = app.log as unknown as Record<symbol, { write(line: string): boolean }>;
      const write = vi.spyOn(defined(stream), 'write').mockImplementation((line) => lines.push(line) > 0);
      return {
        logger: app.log,
        lines,
        close: async () => {
          await app.close();
          write.mockRestore();
        },
      };
    },
  },
];

describe('request log redaction when a serializer keeps the headers', () => {
  it.each(loggers)('$name removes the secret headers, keeps an ordinary one and leaves the request as it was', async ({ open }) => {
    const { logger, lines, close } = await open();
    try {
      const req = {
        method: 'POST',
        url: '/api/v1/menu-query',
        headers: {
          cookie: 'platform_session=synthetic',
          'set-cookie': ['platform_session=synthetic'],
          authorization: 'Bearer synthetic',
          'idempotency-key': 'idem-synthetic',
          'x-ordinary': 'kept',
        },
      };
      const before = structuredClone(req);
      const child = logger.child({}, { serializers: { req: (r: typeof req) => ({ ...reqLogSerializer(r), headers: r.headers }) } });

      child.info({ req }, 'with headers');

      expect(lines).toHaveLength(1);
      const line = JSON.parse(defined(lines[0]));
      expect(line).toMatchObject({ msg: 'with headers', req: { method: 'POST' } });
      expect(line.req.headers).toEqual({ 'x-ordinary': 'kept' });
      expect(req).toEqual(before);
    } finally {
      await close();
    }
  });
});

// Drizzle's query error carries the statement and its parameters, and PostgreSQL quotes the values in its own message and
// detail (#4701). A real drizzle client over a refusing driver throws exactly what a request would see.
describe('a failed query keeps its parameters out of the log line and the answer', () => {
  const SECRET = 'reporter-synthetic@example.com';

  const failedQuery = async (): Promise<unknown> => {
    const refused = new pg.DatabaseError(`duplicate value ${SECRET}`, 0, 'error');
    Object.assign(refused, { code: '23505', constraint: 'people_email_uq', detail: `Key (email)=(${SECRET}) already exists.` });
    const db = drizzle({ query: async () => { throw refused; } } as unknown as pg.Client);
    return db.execute(sql`insert into people (email) values (${SECRET})`).then(() => { throw new Error('the query must fail'); }, (e: unknown) => e);
  };

  it.each([
    ...loggers.flatMap((logger) => [
      { ...logger, wrapped: 'as thrown', wrap: (e: unknown) => e },
      { ...logger, wrapped: 'as the cause of another error', wrap: (e: unknown) => new Error('command failed', { cause: e }) },
      { ...logger, wrapped: 'inside an AggregateError', wrap: (e: unknown) => new AggregateError([new Error('first'), e], 'commands failed') },
    ]),
  ])('$name, $wrapped', async ({ open, wrap }) => {
    const { logger, lines, close } = await open();
    const app = Fastify({ loggerInstance: logger as FastifyBaseLogger });
    registerHttpErrorHandler(app);
    const thrown = wrap(await failedQuery());
    app.get('/fails', async () => { throw thrown; });
    try {
      const response = await app.inject({ method: 'GET', url: '/fails' });

      expect(response.statusCode).toBe(500);
      expect(response.json()).toEqual({ code: 'internal.unexpected', message: 'internal server error' });
      const line = JSON.parse(defined(lines.find((l) => l.includes('unhandled error'))));
      expect(line.err).toMatchObject({ code: '23505', constraint: 'people_email_uq' });
      expect(line.err.stack).toMatch(/^at /);
      expect(lines.join('')).not.toContain(SECRET);
      expect(lines.join('')).not.toContain('insert into');
    } finally {
      await app.close();
      await close();
    }
  });
});
