// #3807 (rq12 Q49): every request body gets the server's default budget, and only a route that declares
// `config.requestBodyTimeoutMs` gets its own. Real sockets against a tiny Fastify app whose Node `requestTimeout` is off,
// so only the module under test can cut a slow body.

import net from 'node:net';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';

import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type SlowPostOptions, sendSlowPost } from '../../test-support/slow-post.js';
import { installRequestBodyTimeout } from '../request-body-timeout.js';

const DEFAULT_MS = 300;
const LONG_MS = 2_000;
/** A body of this many bytes, one byte per tick, takes about 1 s: far past DEFAULT_MS, well inside LONG_MS. */
const SLOW_BYTES = 20;
const SLOW_TICK_MS = 50;
/** The client gives up on its own after this; a test that reaches it saw no cut by the server. */
const CLIENT_GIVE_UP_MS = 6_000;
const slowPost = (port: number, path: string, over: Partial<SlowPostOptions> = {}) =>
  sendSlowPost(port, path, { bytes: SLOW_BYTES, tickMs: SLOW_TICK_MS, giveUpMs: CLIENT_GIVE_UP_MS, keepAlive: false, ...over });

/** Timers alive in this process (`setTimeout`/`setInterval` handles). */
const liveTimers = (): number => process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;

describe('installRequestBodyTimeout (#3807 rq12 Q49)', () => {
  let app: FastifyInstance;
  let port: number;
  /**
   * Connections on which the server was asked for the 408 (`clientError`). A set: Node raises the same error once more
   * when Fastify's handler destroys the socket with it.
   */
  const timeoutAnswersAsked = new Set<Duplex>();

  beforeAll(async () => {
    // `requestTimeout: 0` turns Node's own whole-request timeout off: any cut below is the module's.
    app = Fastify({ requestTimeout: 0 });
    installRequestBodyTimeout(app, { defaultMs: DEFAULT_MS });
    app.post('/ordinary', async (req) => ({ length: String(req.body).length }));
    app.post('/long', { config: { requestBodyTimeoutMs: LONG_MS } }, async (req) => ({ length: String(req.body).length }));
    app.server.on('clientError', (err: NodeJS.ErrnoException, socket: Duplex) => {
      if (err.code === 'ERR_HTTP_REQUEST_TIMEOUT') timeoutAnswersAsked.add(socket);
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    port = (app.server.address() as AddressInfo).port;
  });
  afterAll(() => app.close());

  it('cuts a slow body on an ordinary route at the default budget with a 408, as Node does', async () => {
    const exchange = await slowPost(port, '/ordinary');
    expect(exchange.status).toBe('HTTP/1.1 408 Request Timeout');
    expect(exchange.bytesSent).toBeLessThan(SLOW_BYTES);
    expect(exchange.closedAfterMs).toBeGreaterThanOrEqual(DEFAULT_MS - SLOW_TICK_MS);
    expect(exchange.closedAfterMs).toBeLessThan(CLIENT_GIVE_UP_MS);
  });

  it('lets the same slow body finish on the route that declares a longer budget', async () => {
    const exchange = await slowPost(port, '/long');
    expect(exchange.status).toBe('HTTP/1.1 200 OK');
    expect(exchange.bytesSent).toBe(SLOW_BYTES);
  });

  it('still cuts a slow body on the long route once its own budget is spent', async () => {
    const exchange = await slowPost(port, '/long', { bytes: 100, tickMs: 40 });
    expect(exchange.status).toBe('HTTP/1.1 408 Request Timeout');
    expect(exchange.closedAfterMs).toBeGreaterThanOrEqual(LONG_MS - 40);
  }, 15_000);

  it.each([
    ['an unmatched path (the not-found handler reads the body first)', '/missing', 'HTTP/1.1 408 Request Timeout', 1],
    ['a path the router refuses as a bad URL (no Fastify hook runs)', '/%zz', 'HTTP/1.1 400 Bad Request', 0],
  ])('closes the connection of %s at the default budget, after its one answer', async (_label, path, answer, asked) => {
    // Fastify's not-found route parses the body like any route, so the budget cuts it with the 408. The bad URL's 400 goes
    // out at once and Node keeps reading the unread body; on a keep-alive connection, without a budget, the connection
    // stays open for as long as the client trickles bytes, and the budget then only closes it.
    timeoutAnswersAsked.clear();
    const exchange = await slowPost(port, path, { keepAlive: true });
    // One answer per request: once an answer went out the budget only closes the socket, and never asks for the 408 (Node
    // closes such a connection after its answer, so a second answer would not show on the wire; the request for one does).
    expect(exchange.statuses).toEqual([answer]);
    expect(timeoutAnswersAsked.size).toBe(asked);
    expect(exchange.bytesSent).toBeLessThan(SLOW_BYTES);
    expect(exchange.closedAfterMs).toBeLessThan(CLIENT_GIVE_UP_MS / 2);
  }, 10_000);

  it('refuses a route whose budget is above the server backstop, which would cut it first', () => {
    const backstopped = Fastify({ requestTimeout: 1_000 });
    installRequestBodyTimeout(backstopped, { defaultMs: DEFAULT_MS });
    backstopped.post('/within', { config: { requestBodyTimeoutMs: 1_000 } }, async () => ({}));
    expect(() => backstopped.post('/beyond', { config: { requestBodyTimeoutMs: 2_000 } }, async () => ({})))
      .toThrow(/POST \/beyond: requestBodyTimeoutMs 2000 exceeds the server's requestTimeout 1000/);
  });

  it('leaves a fast request untouched and no timer behind', async () => {
    const before = liveTimers();
    // The whole body in one write: the slow-body helper with no delay between bytes would still tick a timer of its own.
    const answer = await new Promise<string>((resolve) => {
      const socket = net.connect(port, '127.0.0.1', () => {
        socket.end('POST /ordinary HTTP/1.1\r\nHost: test\r\nContent-Type: text/plain\r\nContent-Length: 3\r\nConnection: close\r\n\r\nabc');
      });
      let received = '';
      socket.on('data', (chunk) => {
        received += chunk.toString('latin1');
      });
      socket.on('close', () => resolve(received));
    });
    expect(answer.split('\r\n')[0]).toBe('HTTP/1.1 200 OK');
    expect(answer.endsWith('{"length":3}')).toBe(true);
    // Let the server side's `close` callbacks run.
    await new Promise((resolve) => setImmediate(resolve));
    expect(liveTimers()).toBe(before);
  });
});
