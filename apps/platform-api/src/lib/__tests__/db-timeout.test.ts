import { type AddressInfo, createServer } from 'node:net';

import { sql } from 'drizzle-orm';
import Fastify, { type FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDb } from '../../db/client.js';
import { installPlatformTransport } from '../../modules/platform-port/transport.js';
import { dbTimeoutKind, replyIfDbTimeout } from '../db-timeout.js';
import { registerHttpErrorHandler } from '../http-error-handler.js';

const pgError = (code: string) =>
  Object.assign(new Error('canceling statement due to statement timeout'), { code });

describe('dbTimeoutKind', () => {
  it.each([
    [pgError('57014'), 'statement'],
    [pgError('55P03'), 'lock'],
    [pgError('25P03'), 'idle_in_transaction'],
    [new Error('timeout exceeded when trying to connect'), 'pool_acquire'],
    [new Error('Connection terminated due to connection timeout'), 'pool_acquire'],
    [new Error('wrapped', { cause: pgError('57014') }), 'statement'],
    [pgError('23505'), null],
    [new Error('boom'), null],
    ['57014', null],
  ])('%s → %s', (err, kind) => {
    expect(dbTimeoutKind(err)).toBe(kind);
  });
});

describe('the SQLSTATE in the log', () => {
  const acquire = (cause: Error) => new Error('Connection terminated due to connection timeout', { cause });
  it.each([
    ['none for a pool timeout caused by a transport error', acquire(pgError('EPIPE')), { kind: 'pool_acquire' }],
    ['none for a pool timeout caused by another server error', acquire(pgError('57P03')), { kind: 'pool_acquire' }],
    ['of the error that decided the kind', new Error('x', { cause: pgError('55P03') }), { kind: 'lock', sqlstate: '55P03' }],
  ])('is %s', async (_name, error, fields) => {
    const warn = vi.fn();
    const reply = { code: () => reply, send: () => reply };
    replyIfDbTimeout(error, { log: { warn } } as never, reply as never);
    expect(warn).toHaveBeenCalledWith(fields, 'db time budget exceeded');
  });
});

describe('dbTimeoutKind connection_lost provenance', () => {
  // A real pg client that is no longer queryable, as after the server killed it.
  async function realDeadClientError(): Promise<Error> {
    const client = new pg.Client();
    (client as unknown as { _queryable: boolean })._queryable = false;
    return (await client.query('select 1').catch((e: unknown) => e)) as Error;
  }

  it('classifies the error pg itself raises, directly and as a cause', async () => {
    const err = await realDeadClientError();
    expect(err.message).toBe('Client has encountered a connection error and is not queryable');
    expect(dbTimeoutKind(err)).toBe('connection_lost');
    expect(dbTimeoutKind(new Error('wrapped', { cause: err }))).toBe('connection_lost');
  });

  it.each([
    'Connection terminated',
    'Connection terminated unexpectedly',
    'Client has encountered a connection error and is not queryable',
  ])('does not classify an application-thrown %j', (message) => {
    expect(dbTimeoutKind(new Error(message))).toBeNull();
    expect(dbTimeoutKind(new Error('wrapped', { cause: new Error(message) }))).toBeNull();
  });
});

const SECRET_SQL = "select * from core.vocs where reporter_email = 'secret@example.com'";

type Logged = { level: number; msg?: string; [key: string]: unknown };

function build(kind: 'root' | 'platform'): { app: FastifyInstance; logs: Logged[] } {
  const logs: Logged[] = [];
  const stream = {
    write(line: string) {
      logs.push(JSON.parse(line) as Logged);
    },
  };
  const app = Fastify({ logger: { level: 'trace', stream } });
  if (kind === 'root') {
    registerHttpErrorHandler(app);
    app.get('/boom', async () => {
      throw Object.assign(new Error(SECRET_SQL), { code: '57014', query: SECRET_SQL });
    });
    app.get('/lock', async () => {
      throw pgError('55P03');
    });
    app.get('/plain', async () => {
      throw new Error('boom');
    });
    app.get('/app-thrown', async () => {
      throw new Error('Connection terminated');
    });
  } else {
    void app.register(async (scope) => {
      installPlatformTransport(scope, { notFound: false });
      scope.get('/boom', async () => {
        throw Object.assign(new Error(SECRET_SQL), { code: '57014', query: SECRET_SQL });
      });
      scope.get('/lock', async () => {
        throw pgError('55P03');
      });
      scope.get('/plain', async () => {
        throw new Error('boom');
      });
      scope.get('/app-thrown', async () => {
        throw new Error('Connection terminated');
      });
    });
  }
  return { app, logs };
}

describe.each(['root', 'platform'] as const)('%s error handler maps DB timeouts', (kind) => {
  let app: FastifyInstance | undefined;
  afterEach(async () => {
    await app?.close();
  });

  it('503 service.unavailable envelope with a sanitized warn log', async () => {
    const built = build(kind);
    app = built.app;
    const res = await app.inject({ method: 'GET', url: '/boom' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({
      code: 'service.unavailable',
      message: 'service temporarily unavailable',
    });
    const warn = built.logs.find((l) => l.msg === 'db time budget exceeded');
    expect(warn).toMatchObject({ level: 40, kind: 'statement', sqlstate: '57014' });
    expect(warn?.reqId).toBeTruthy();
    expect(JSON.stringify(built.logs)).not.toContain('secret@example.com');
  });

  it('maps lock timeouts too, and leaves other errors as 500', async () => {
    const built = build(kind);
    app = built.app;
    const lock = await app.inject({ method: 'GET', url: '/lock' });
    expect(lock.statusCode).toBe(503);
    const plain = await app.inject({ method: 'GET', url: '/plain' });
    expect(plain.statusCode).toBe(500);
    expect(plain.json().code).toBe('internal.unexpected');
    const appThrown = await app.inject({ method: 'GET', url: '/app-thrown' });
    expect(appThrown.statusCode).toBe(500);
    expect(appThrown.json().code).toBe('internal.unexpected');
  });
});

// pg-pool replaces the stack of a failed pooled query, so only Drizzle's wrapper shows that the driver raised it (#4701).
describe('a pooled query on a connection the server closes', () => {
  it('answers 503 service.unavailable and logs the kind', async () => {
    // Accepts the session (AuthenticationOk, ReadyForQuery), then closes the socket on the first statement.
    const server = createServer((socket) => {
      socket.on('error', () => {});
      socket.once('data', () => {
        socket.write(Buffer.from('R\0\0\0\x08\0\0\0\0Z\0\0\0\x05I'));
        socket.once('data', () => socket.destroy());
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const handle = createDb(`postgres://u:p@127.0.0.1:${(server.address() as AddressInfo).port}/none`, { onPoolError: () => {} });
    const { app, logs } = build('root');
    app.get('/query', () => handle.db.execute(sql`select 1`));
    try {
      const res = await app.inject({ method: 'GET', url: '/query' });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({ code: 'service.unavailable', message: 'service temporarily unavailable' });
      expect(logs.find((l) => l.msg === 'db time budget exceeded')).toMatchObject({ level: 40, kind: 'connection_lost' });
    } finally {
      await app.close();
      await handle.close();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
