// Per-route request-body budgets (#3807, release review rq12 Q49; #1266 b3 slow-body protection).
//
// Node's `requestTimeout` is one number per server, but the data-file upload (64 MiB) needs far longer than every other
// request. So the server's `requestTimeout` is only the backstop (the longest budget), and this module bounds each
// request's body:
// - Every request the HTTP server receives gets the default budget, armed when its headers are complete (the server's
//   `request` event, before Fastify routes it). That covers unmatched paths and the paths Fastify's router refuses as bad
//   URLs, where no Fastify hook runs.
// - A route that declares `config.requestBodyTimeoutMs` replaces it with its own budget in an `onRequest` hook, counted
//   from the same moment.
// When the budget is spent and the body has not fully arrived, the request is cut the way Node's own `requestTimeout`
// cuts it: a 408 through the server's `clientError` handler (Fastify's writes the 408 and destroys the socket), or only
// the socket destroyed once an answer has started. The timer ends with the request (`end` or `close`).
// A route budget above the server's `requestTimeout` (the backstop) would be cut by Node first, without a word: such a
// route fails to register, so the server does not start.

import type { IncomingMessage, ServerResponse } from 'node:http';
import { performance } from 'node:perf_hooks';

import type { FastifyInstance } from 'fastify';

/** The code Node gives its own request timeout; Fastify's `clientError` handler answers it with a 408. */
const REQUEST_TIMEOUT_CODE = 'ERR_HTTP_REQUEST_TIMEOUT';

interface BodyBudget {
  armedAt: number;
  timer: NodeJS.Timeout;
}

export interface RequestBodyTimeoutOptions {
  /** The body budget of every request whose route declares none (`HTTP_REQUEST_TIMEOUT_MS`). */
  defaultMs: number;
}

export function installRequestBodyTimeout(app: FastifyInstance, { defaultMs }: RequestBodyTimeoutOptions): void {
  const server = app.server;
  const budgets = new WeakMap<IncomingMessage, BodyBudget>();

  const cut = (req: IncomingMessage, res: ServerResponse): void => {
    budgets.delete(req);
    // The whole body has arrived and only its reader is slow: Node's own timeout does not cut that either.
    if (req.complete) return;
    const timeout = Object.assign(new Error('Request body timeout'), { code: REQUEST_TIMEOUT_CODE });
    if (!res.headersSent && server.emit('clientError', timeout, req.socket)) return;
    req.socket.destroy();
  };
  const arm = (req: IncomingMessage, res: ServerResponse, armedAt: number, budgetMs: number): void => {
    clearTimeout(budgets.get(req)?.timer);
    const timer = setTimeout(() => cut(req, res), Math.max(0, armedAt + budgetMs - performance.now()));
    budgets.set(req, { armedAt, timer });
  };
  const disarm = (req: IncomingMessage): void => {
    clearTimeout(budgets.get(req)?.timer);
    budgets.delete(req);
  };

  // Before Fastify's own `request` listener, so the budget exists before any routing or hook runs.
  server.prependListener('request', (req: IncomingMessage, res: ServerResponse) => {
    arm(req, res, performance.now(), defaultMs);
    req.once('end', () => disarm(req));
    req.once('close', () => disarm(req));
  });

  app.addHook('onRoute', (route) => {
    const routeBudgetMs = route.config?.requestBodyTimeoutMs;
    if (routeBudgetMs !== undefined && server.requestTimeout > 0 && routeBudgetMs > server.requestTimeout) {
      throw new Error(
        `${route.method} ${route.url}: requestBodyTimeoutMs ${routeBudgetMs} exceeds the server's requestTimeout ${server.requestTimeout}, which would cut it first`,
      );
    }
  });

  app.addHook('onRequest', (request, reply, done) => {
    const routeBudgetMs = request.routeOptions.config.requestBodyTimeoutMs;
    const budget = budgets.get(request.raw);
    if (routeBudgetMs !== undefined && budget) arm(request.raw, reply.raw, budget.armedAt, routeBudgetMs);
    done();
  });
}
