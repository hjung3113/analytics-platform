// `POST /api/v1/menu-query` and `POST /api/v1/menu-action` — the two business-menu ports, served
// from one declaration registry. Like the platform port they answer every judged request with HTTP
// 200; a missing/expired session is 401 and another workspace's session 403 (judged first). They sit
// beside, not inside, `/api/v1/platform`, so each installs the platform transport policy itself
// (no-store, malformed-JSON-as-a-judged-request, error handler) without a second prefix 404.
// The read is a POST without CSRF (platform ADR-0069 decision 4); the write carries the CSRF check of the
// notice writes, after the session is judged. `Idempotency-Key` / `If-Match` also travel as headers
// (http-adapter `actionCall`), but the body copy is the one judged (checklist §3 step 1–2): the adapter
// always sends both from the same value, so a header can never decide a different request.

import type { FastifyPluginAsync, FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';

import type { Db } from '../../db/client.js';
import { currentAuthContext } from '../../lib/auth-context.js';
import { SESSION_COOKIE_NAME } from '../../middleware/require-session.js';
import { markAuthGuard } from '../../middleware/route-auth.js';
import type { SessionService } from '../auth/session-service.js';
import { refuseLostTokenContext } from '../api-tokens/gate.js';
import type { PlatformActor, RequestReads } from '../platform-port/permissions.js';
import { requireCsrf } from '../platform-port/csrf.js';
import {
  type LoadedSession,
  MALFORMED_BODY,
  createAuthenticator,
  installPlatformTransport,
  platformActorOf,
} from '../platform-port/transport.js';
import { type MenuActionEngineDeps, createMenuActionEngine } from './action.js';
import { MenuUpstreamError } from './forwarder.js';
import { judgeQueryShape, runQuery, unavailableSessionVersion, type QueryAnswer } from './query.js';
import type { MenuDispatchRegistry } from './registry.js';
import { DECLARATIONS_HEADER, type DeclarationsMismatch, declarationsMismatch, staleDeclarationsMessage } from './stale-declarations.js';

export const MENU_QUERY_PREFIX = '/api/v1/menu-query';
export const MENU_ACTION_PREFIX = '/api/v1/menu-action';

export interface MenuDispatchRoutesOptions {
  sessionService: SessionService;
  workspaceId: string;
  registry: MenuDispatchRegistry;
  sessionVersionOf?: (loaded: LoadedSession, reads?: RequestReads) => Promise<string>;
  requestReadsFor?: (actor: PlatformActor) => RequestReads;
  /** Digest of the server's menu declaration snapshot; absent = no snapshot, `X-Platform-Declarations` is ignored (#4459). */
  declarationsDigest?: string;
  /** Told of every authenticated request whose digest differs, served or not (`createDeclarationsMismatchRecord`). */
  onDeclarationsMismatch?: (mismatch: DeclarationsMismatch) => void;
}

export interface MenuActionRoutesOptions extends MenuDispatchRoutesOptions {
  db: Db;
  /** The token judgment of the pre-commit and replay authority checks (#3431, #4174). */
  tokenIsActive: MenuActionEngineDeps['tokenIsActive'];
}

export const menuQueryDispatchRoutes: FastifyPluginAsync<MenuDispatchRoutesOptions> = async (
  app,
  opts,
) => {
  const arrivals = new WeakMap<FastifyRequest, number>();
  app.addHook('onRequest', async (req) => { arrivals.set(req, Date.now()); });
  installPlatformTransport(app, { notFound: false });
  const authenticate = createAuthenticator({
    sessionService: opts.sessionService,
    workspaceId: opts.workspaceId,
  });

  // tokenCallable (ADR-0116): every judgment of a menu-query goes through `declaration.authorize` →
  // `holdsPlatformPermission` → `checkCapability`, which applies the token scopes.
  // authInHandler (#1972): the disconnect listener is attached before the session lookup, so a preHandler would miss a
  // client that leaves while the session loads.
  app.post('/', { config: { tokenCallable: true, authInHandler: true } }, async (req, reply) => {
    // The client going away cancels the read: handlers that call a slow Source take this signal into the port. Tracked before the
    // authentication await, so a disconnect while the session loads is not missed.
    const abandoned = new AbortController();
    const abandon = () => {
      if (!reply.raw.writableFinished) abandoned.abort();
    };
    reply.raw.once('close', abandon);
    if (reply.raw.destroyed) abandon();
    const loaded = await authenticate(req, reply, true);
    if (!loaded) return reply;
    if (refuseLostTokenContext(req, reply)) return reply; // fail closed again right before dispatch authorizes
    const mismatch = declarationsMismatch(req.headers[DECLARATIONS_HEADER], opts.declarationsDigest);
    if (mismatch) opts.onDeclarationsMismatch?.(mismatch);
    const shape = judgeQueryShape(req.body === MALFORMED_BODY ? null : req.body, opts.registry);
    if (!shape.ok) return answerOf(req, { outcome: 'error', message: staleDeclarationsMessage(mismatch, shape) ?? shape.message });
    const actor = platformActorOf(loaded);
    const reads = opts.requestReadsFor?.(actor);
    let version: Promise<string> | undefined;
    const sessionVersion = () => version ??= opts.sessionVersionOf
      ? opts.sessionVersionOf(loaded, reads)
      : unavailableSessionVersion();
    const cookie = req.cookies?.[SESSION_COOKIE_NAME];
    const sessionActive = currentAuthContext().kind === 'session'
      ? async () => {
          if (!cookie) return false;
          const fresh = await opts.sessionService.loadActive(cookie);
          return fresh !== null && fresh.session.workspaceId === opts.workspaceId && fresh.actor.id === loaded.actor.id;
        }
      : undefined;
    let answer;
    try {
      answer = await runQuery(reads ? { ...shape, reads } : shape, actor, req.id, abandoned.signal, sessionVersion, arrivals.get(req), sessionActive);
    } catch (error) {
      // A forwarded endpoint's upstream failed as transport (forwarder.ts): 502/504 with the same
      // correlation id and none of the upstream's body text. Anything else keeps the 500 path.
      if (error instanceof MenuUpstreamError) {
        return reply.code(error.httpStatus).send({ code: error.code, message: error.message, correlationId: req.id });
      }
      throw error;
    }
    return answerOf(req, answer);
  });
};

/** `ApiResponse` wire body: the engine decides assessments/trust, the transport only adds the correlation id. */
function answerOf(
  req: Pick<FastifyRequest, 'id'>,
  answer: Pick<QueryAnswer, 'outcome'> & Partial<QueryAnswer>,
) {
  return {
    outcome: answer.outcome,
    data: answer.data ?? null,
    assessments: answer.assessments ?? [],
    trust: answer.trust ?? null,
    correlationId: req.id,
    ...(answer.message !== undefined ? { message: answer.message } : {}),
    ...(answer.recovery !== undefined ? { recovery: answer.recovery } : {}),
  };
}

export const menuActionRoutes: FastifyPluginAsync<MenuActionRoutesOptions> = async (app, opts) => {
  installPlatformTransport(app, { notFound: false });
  const authenticate = createAuthenticator({
    sessionService: opts.sessionService,
    workspaceId: opts.workspaceId,
  });
  const csrf = requireCsrf(opts.sessionService);
  const engine = createMenuActionEngine({ db: opts.db, registry: opts.registry, tokenIsActive: opts.tokenIsActive });

  // The session is loaded once, before the CSRF hook: a stale cookie never reaches the CSRF check.
  const authenticated = new WeakMap<FastifyRequest, LoadedSession>();
  const authenticateFirst: preHandlerHookHandler = markAuthGuard(async (req: FastifyRequest, reply: FastifyReply) => {
    const loaded = await authenticate(req, reply, true);
    if (!loaded) return reply;
    authenticated.set(req, loaded);
    return undefined;
  });

  app.post('/', { config: { tokenCallable: true, tokenMutation: true }, preHandler: [authenticateFirst, csrf] }, async (req, reply) => {
    const loaded = authenticated.get(req);
    if (!loaded) return reply.code(401).send({ code: 'auth.session_invalid' });
    if (refuseLostTokenContext(req, reply)) return reply; // fail closed again right before dispatch authorizes
    const abandoned = new AbortController();
    reply.raw.once('close', () => { if (!reply.raw.writableFinished) abandoned.abort(); });
    if (reply.raw.destroyed) abandoned.abort();
    const mismatch = declarationsMismatch(req.headers[DECLARATIONS_HEADER], opts.declarationsDigest);
    if (mismatch) opts.onDeclarationsMismatch?.(mismatch);
    return engine.run(platformActorOf(loaded), req.body === MALFORMED_BODY ? null : req.body, req.id, abandoned.signal, mismatch);
  });
};
