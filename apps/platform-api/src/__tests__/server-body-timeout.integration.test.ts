// #3807 (rq12 Q49): the real server wires the request-body budgets. Node's `requestTimeout` is only the backstop (the
// data-file route's longer budget), the headers keep HTTP_REQUEST_TIMEOUT_MS, and a slow body on any other path is cut at
// HTTP_REQUEST_TIMEOUT_MS. Boots `buildServer()` against the throwaway database, like route-auth-declaration.

import type { AddressInfo } from 'node:net';

import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadConfig } from '../config.js';
import { type DbHandle, createDb } from '../db/client.js';
import { DATA_FILE_BODY_TIMEOUT_MS } from '../modules/platform-port/index.js';
import { buildServer } from '../server.js';
import { sendSlowPost } from '../test-support/slow-post.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && WORKSPACE_ID);

/** A short default budget, so a body slower than it is cut well before the client gives up. */
const DEFAULT_MS = 400;
const GIVE_UP_MS = 5_000;

describe.skipIf(!runIntegration)('server request-body budgets (#3807 rq12 Q49)', () => {
  let dbHandle: DbHandle;
  let app: FastifyInstance;
  let port: number;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    dbHandle = createDb(APP_URL);
    app = await buildServer({ config: { ...loadConfig(), HTTP_REQUEST_TIMEOUT_MS: DEFAULT_MS }, dbHandle });
    await app.listen({ port: 0, host: '127.0.0.1' });
    port = (app.server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await app?.close();
    await dbHandle?.close();
  });

  it('sets Node\'s requestTimeout to the longest route budget and keeps the headers at HTTP_REQUEST_TIMEOUT_MS', () => {
    expect(app.server.requestTimeout).toBe(DATA_FILE_BODY_TIMEOUT_MS);
    expect(app.server.headersTimeout).toBe(DEFAULT_MS);
  });

  it('closes the connection of an unmatched path\'s slow body at HTTP_REQUEST_TIMEOUT_MS', async () => {
    const exchange = await sendSlowPost(port, '/api/v1/no-such-route', { bytes: 40, tickMs: 50, giveUpMs: GIVE_UP_MS, keepAlive: true });
    expect(exchange.bytesSent).toBeLessThan(40);
    expect(exchange.closedAfterMs).toBeLessThan(GIVE_UP_MS / 2);
  }, 10_000);
});
