// `/api/v1/platform/notices*` — a child of the platform-port plugin (so it inherits that plugin's
// no-store hook, malformed-JSON parser, error handler and prefix 404; none of it is repeated here).
// Reads are `ApiResponse` envelopes; writes are `ActionResponse` bodies, every judged result HTTP 200.
// A missing/expired session or workspace mismatch is judged first (401/403), then the CSRF token of that
// active session (403): a stale cookie never reaches the CSRF check (platform ADR-0069 decision 3, ADR-0098 §4).

import type { FastifyPluginAsync, FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';

import type { Db } from '../../db/client.js';
import { markAuthGuard } from '../../middleware/route-auth.js';
import type { CheckService } from '../permissions/check-service.js';
import { envelope } from '../platform-port/envelope.js';
import {
  type Authenticate,
  type LoadedSession,
  MALFORMED_BODY,
  platformActorOf,
} from '../platform-port/transport.js';
import { CORE_AUDIT_EVENTS, createAuditService } from '../core/audit/index.js';
import { createPlatformNoticeService } from './service.js';

export interface PlatformNoticeRoutesOptions {
  db: Db;
  checkService: CheckService;
  authenticate: Authenticate;
  csrf: preHandlerHookHandler;
  now?: () => Date;
}

export const platformNoticeRoutes: FastifyPluginAsync<PlatformNoticeRoutesOptions> = async (
  app,
  opts,
) => {
  const notices = createPlatformNoticeService({
    db: opts.db,
    checkService: opts.checkService,
    audit: createAuditService(CORE_AUDIT_EVENTS),
    ...(opts.now ? { now: opts.now } : {}),
  });

  // The session is loaded once, before the CSRF hook, and handed to the handler.
  const authenticated = new WeakMap<FastifyRequest, LoadedSession>();
  const authenticateFirst: preHandlerHookHandler = markAuthGuard(async (req: FastifyRequest, reply: FastifyReply) => {
    const loaded = await opts.authenticate(req, reply, true);
    if (!loaded) return reply;
    authenticated.set(req, loaded);
    return undefined;
  });

  // #1972: the read authenticates in the same preHandler (it has no other hook, so the order is unchanged).
  app.get('/notices', { preHandler: authenticateFirst }, async (req, reply) => {
    const loaded = authenticated.get(req);
    if (!loaded) return reply.code(401).send({ code: 'auth.session_invalid' });
    const result = await notices.list(platformActorOf(loaded));
    return envelope(req, result.outcome, result.data, result.message);
  });

  for (const [path, operation] of [
    ['/notices/save', 'save'],
    ['/notices/delete', 'delete'],
    ['/notices/restore', 'restore'],
  ] as const) {
    app.post(path, { preHandler: [authenticateFirst, opts.csrf] }, async (req, reply) => {
      const loaded = authenticated.get(req);
      if (!loaded) return reply.code(401).send({ code: 'auth.session_invalid' });
      return notices.write(platformActorOf(loaded), {
        operation,
        body: req.body === MALFORMED_BODY ? null : req.body,
        headers: {
          idempotencyKey: req.headers['idempotency-key'],
          ifMatch: req.headers['if-match'],
        },
        correlationId: req.id,
      });
    });
  }
};
