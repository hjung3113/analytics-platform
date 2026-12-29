// Shared transport policy of the platform port (platform ADR-0069 decisions 2, 3), installed by the
// `/api/v1/platform` plugin and by the separate `/api/v1/menu-query` plugin: malformed JSON as a
// judged request, `Cache-Control: no-store` on every response, one error handler, and the
// cookie-session lookup. Notice routes are children of the platform plugin and inherit all of it.

import { errorCodeSchema } from '@ap/feature-shared/core';
import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';

import { replyIfDbTimeout } from '../../lib/db-timeout.js';
import { sendError, statusForCode } from '../../lib/errors.js';
import { refuseLostTokenContext } from '../api-tokens/gate.js';
import { tokenSessionOf } from '../api-tokens/request-state.js';
import { SESSION_COOKIE_NAME } from '../../middleware/require-session.js';
import { markAuthGuard } from '../../middleware/route-auth.js';
import type { ActorRecord, SessionRecord, SessionService } from '../auth/session-service.js';
import type { PlatformActor } from './permissions.js';

export const MALFORMED_BODY = Symbol('malformed-json-body');

export interface LoadedSession {
  session: SessionRecord;
  actor: ActorRecord;
}

/**
 * Installs the JSON parser, the no-store hook and the error handler on `app`. A body that is not
 * valid JSON is a judged malformed request (HTTP 200 + a judged answer, platform ADR-0069 decision 2), not a
 * framework 4xx: the route receives `MALFORMED_BODY` instead of a throw. `notFound` also installs the
 * prefix's own 404; the menu-query plugin has no prefix of its own to claim, so it opts out.
 */
export function installPlatformTransport(
  app: FastifyInstance,
  options: { notFound: boolean },
): void {
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    if (body === '') return done(null, undefined);
    try {
      done(null, JSON.parse(body as string));
    } catch {
      done(null, MALFORMED_BODY);
    }
  });

  app.addHook('onSend', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });

  // Unknown paths under the prefix still get this plugin's hooks (no-store); outside the
  // prefix Fastify's default 404 is unchanged.
  if (options.notFound) {
    app.setNotFoundHandler((_req, reply) =>
      reply.code(404).send({ code: 'not_found', message: 'route not found' }),
    );
  }

  // Plugin-scoped: sibling feature routes keep the root handler.
  app.setErrorHandler(platformErrorHandler);
}

/**
 * The platform port's error answer. Covers what can reach these routes — a thrown HttpError / rate-limit error with a
 * known code, a 4xx from the framework, anything else as 500. Exported so a route-level error handler can do its own
 * step first and still answer in this shape.
 */
export function platformErrorHandler(err: Error, req: FastifyRequest, reply: FastifyReply) {
  const rawCode = (err as { code?: string }).code;
  const parsed = typeof rawCode === 'string' ? errorCodeSchema.safeParse(rawCode) : null;
  if (parsed?.success) {
    const status = statusForCode(parsed.data);
    const detail = (err as { detail?: Record<string, unknown> }).detail;
    if (status === 429 && typeof detail?.retry_after_seconds === 'number') {
      reply.header('Retry-After', String(detail.retry_after_seconds));
    }
    return reply
      .code(status)
      .send({ code: parsed.data, message: err.message, ...(detail ? { detail } : {}) });
  }
  const timedOut = replyIfDbTimeout(err, req, reply);
  if (timedOut) return timedOut;
  const statusCode = (err as { statusCode?: unknown }).statusCode;
  if (typeof statusCode === 'number' && statusCode >= 400 && statusCode <= 499) {
    return reply
      .code(statusForCode('validation.malformed_request'))
      .send({ code: 'validation.malformed_request', message: 'malformed request' });
  }
  req.log.error({ err }, 'unhandled error');
  return reply.code(500).send({ code: 'internal.unexpected', message: 'internal server error' });
}

export type Authenticate = (
  req: FastifyRequest,
  reply: FastifyReply,
  touch: boolean,
) => Promise<LoadedSession | null>;

export type BeforeSessionRejection = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

/** The cookie-session lookup of every platform route: no/inactive cookie → 401, other workspace → 403. */
export function createAuthenticator(deps: {
  sessionService: SessionService;
  workspaceId: string;
}, beforeReject?: BeforeSessionRejection): Authenticate {
  return async function authenticate(req, reply, touch) {
    // A Bearer API token was authenticated by the token gate (the cookie is ignored then); only a route that set
    // `tokenCallable` reaches here with one.
    const byToken = tokenSessionOf(req);
    if (byToken) return refuseLostTokenContext(req, reply) ? null : byToken;
    const cookie = req.cookies?.[SESSION_COOKIE_NAME];
    if (!cookie) {
      await beforeReject?.(req, reply);
      sendError(reply, 'auth.session_invalid', 'session cookie missing');
      return null;
    }
    const loaded = touch
      ? await deps.sessionService.loadAndTouch(cookie)
      : await deps.sessionService.loadActive(cookie);
    if (!loaded) {
      await beforeReject?.(req, reply);
      sendError(reply, 'auth.session_invalid', 'session not active');
      return null;
    }
    if (loaded.session.workspaceId !== deps.workspaceId) {
      await beforeReject?.(req, reply);
      sendError(reply, 'auth.workspace_mismatch', 'session is bound to a different workspace');
      return null;
    }
    return loaded;
  };
}

/**
 * The cookie-session lookup as a marked preHandler (#1972): `preHandler` authenticates with the same `touch`, answers
 * the same 401/403 and stops the route; `loadedOf` hands the session to the handler. A route that also checks CSRF
 * lists the guard after the CSRF hook when the handler used to authenticate after it, so the order is unchanged.
 */
export function createSessionGuard(authenticate: Authenticate, touch: boolean): {
  preHandler: preHandlerHookHandler;
  loadedOf: (req: FastifyRequest) => LoadedSession;
} {
  const loadedSessions = new WeakMap<FastifyRequest, LoadedSession>();
  const preHandler: preHandlerHookHandler = markAuthGuard(async (req: FastifyRequest, reply: FastifyReply) => {
    const loaded = await authenticate(req, reply, touch);
    if (!loaded) return reply;
    loadedSessions.set(req, loaded);
    return undefined;
  });
  const loadedOf = (req: FastifyRequest): LoadedSession => {
    const loaded = loadedSessions.get(req);
    if (!loaded) throw new Error('session guard did not run before the handler');
    return loaded;
  };
  return { preHandler, loadedOf };
}

export function platformActorOf(loaded: LoadedSession): PlatformActor {
  return {
    actor_id: loaded.actor.id,
    workspace_id: loaded.session.workspaceId,
    role_level: loaded.actor.roleLevel,
  };
}
