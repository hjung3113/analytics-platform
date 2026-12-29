import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import Fastify, {
  type FastifyBaseLogger,
  type FastifyInstance,
  type FastifyRequest,
  LogController,
  type RawReplyDefaultExpression,
  type RawRequestDefaultExpression,
  type RawServerDefault,
} from 'fastify';
import {
  type ZodTypeProvider,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod';
import type pg from 'pg';
import type { PgBoss } from 'pg-boss';
import type { Logger as PinoLogger } from 'pino';

import type { AppConfig } from '../config.js';
import type { Db } from '../db/client.js';
import { resolveCorrelationId } from '../lib/correlation-id.js';
import { HttpError } from '../lib/errors.js';
import { registerHttpErrorHandler } from '../lib/http-error-handler.js';
import { errLogSerializer, reqLogSerializer } from '../lib/logger.js';
import { createRateLimitActorCache } from '../lib/rate-limit-actor-cache.js';
import { createPgRateLimitStore } from '../lib/rate-limit-pg-store.js';
import { SESSION_MENU_QUERY_MAX, buildRateLimitTiers } from '../lib/rate-limit-tiers.js';
import { installRequestBodyTimeout } from '../lib/request-body-timeout.js';
import { installCrossSiteGuard } from '../middleware/cross-site-guard.js';
import { SESSION_COOKIE_NAME } from '../middleware/require-session.js';
import { installRouteAuthCheck } from '../middleware/route-auth.js';
import {
  type ApiTokenService,
  authResultOf,
  bearerValue,
  installAuthStore,
  installTokenGate,
} from '../modules/api-tokens/index.js';
import { MULTIPART_CEILING_BYTES } from '../modules/attachments/index.js';
import type { SessionService } from '../modules/auth/session-service.js';
import { DATA_FILE_BODY_TIMEOUT_MS } from '../modules/platform-port/index.js';

export const TOKEN_MUTATION_SUFFIX = ':mutation';
export const SESSION_MENU_QUERY_SUFFIX = ':menu-query';

export type CoreFastifyInstance = FastifyInstance<
  RawServerDefault,
  RawRequestDefaultExpression,
  RawReplyDefaultExpression,
  PinoLogger
>;

export interface CoreFastifyAppOptions {
  config: AppConfig;
  db: Db;
  boss?: PgBoss;
  logger?: PinoLogger;
}

export interface CoreRequestGatesOptions {
  app: FastifyInstance<
    RawServerDefault,
    RawRequestDefaultExpression,
    RawReplyDefaultExpression,
    FastifyBaseLogger
  > | CoreFastifyInstance;
  pool: pg.Pool;
  workspaceId: string;
  apiTokenService: Pick<ApiTokenService, 'authenticate'>;
  sessionService: Pick<SessionService, 'lookupActorIdByToken'>;
}

/**
 * Trusts the `hops` nearest addresses: the connecting peer is hop 0, then `X-Forwarded-For` from its right end. Fastify
 * reads a bare number as «trust nobody» (#4701), so the count is a function. The server cannot tell a proxy from a
 * client that connects directly, so production must expose only the edge proxy.
 */
function trustNearestHops(hops: number): false | ((address: string, hop: number) => boolean) {
  return hops > 0 && ((_address, hop) => hop < hops);
}

/**
 * Builds the single root Fastify instance and installs the pre-module root hooks:
 * correlation ID, per-route request body timeout, auth-context store, Zod compilers,
 * helmet, cookie, cross-site guard and global multipart ceiling.
 */
export async function createCoreFastifyApp(opts: CoreFastifyAppOptions): Promise<CoreFastifyInstance> {
  const { config, boss } = opts;
  const requestTimeout = Math.max(config.HTTP_REQUEST_TIMEOUT_MS, DATA_FILE_BODY_TIMEOUT_MS);
  const app = Fastify({
    ...(opts.logger
      ? { loggerInstance: opts.logger }
      : {
          logger: {
            level: config.NODE_ENV === 'test' ? 'silent' : 'info',
            // FO ADR-0013: logs-first observability via stdout JSON.
            // Review HTTP-M-3: redact request-header lines that carry secrets
            // (cookie holds the session id; idempotency-key correlates a single
            // actor's retries). Without this, anyone with log access can lift a
            // live session out of stdout (CWE-532).
            redact: {
              paths: [
                'req.headers.cookie',
                'req.headers["set-cookie"]',
                'req.headers.authorization',
                'req.headers["idempotency-key"]',
              ],
              remove: true,
            },
            // Issue #390: req.url carries the one-time OIDC authorization
            // code on /auth/callback — same req serializer as
            // createRootLogger (redactSensitiveQuery on the url value only).
            // A failed query is logged without its statement, parameters or the values PostgreSQL quotes.
            serializers: { req: reqLogSerializer, err: errLogSerializer },
          },
        }),
    // #1266 b3: bound the time a client may take to send a full request. Node's limit is one per server, so it is the
    // longest route budget (the data-file upload, #3807) and only a backstop: installRequestBodyTimeout below bounds each
    // body to HTTP_REQUEST_TIMEOUT_MS unless its route declares a longer budget.
    requestTimeout,
    // Node derives its headersTimeout default (min(60 s, requestTimeout)) when the server is created, before Fastify sets
    // requestTimeout. Before #3807 the 30 s requestTimeout bounded the headers too, so pin them to HTTP_REQUEST_TIMEOUT_MS
    // rather than let them grow with the backstop; requestTimeout is passed here too because Node refuses a
    // headersTimeout above the requestTimeout it is created with.
    http: { requestTimeout, headersTimeout: config.HTTP_REQUEST_TIMEOUT_MS },
    // F-009 + Review HTTP-H-2: `trustProxy: true` is too permissive — it
    // trusts the entire X-Forwarded-For chain, so any client can spoof
    // `req.ip` and reset their anon rate-limit bucket (and the IP recorded
    // in session/audit rows). FO ADR-0015:7-14 keys on `req.ip` so trust must
    // be bounded to the operator-configured hop count. Default 0 outside
    // prod (identical to `trustProxy: false`); prod operators set
    // `TRUSTED_PROXY_HOPS` to the proxies in front of the server: 2 for the release topology (company
    // TLS ingress -> edge nginx -> backend), 1 when a single proxy terminates TLS. With too low a value
    // every anonymous request shares the proxy's address and one rate-limit bucket.
    trustProxy: trustNearestHops(config.NODE_ENV === 'production' ? config.TRUSTED_PROXY_HOPS : 0),
    // #4701: a path parameter over the length limit is an unknown route (the 404 of its prefix, with the common headers).
    // Fastify's own callback answers a raw 414 before any hook runs. An own key with no callback turns it off; the option
    // type has no «none» value (`exactOptionalPropertyTypes`), hence the cast.
    routerOptions: { onMaxParamLength: undefined as never },
    // #620 / platform ADR-0069 decision 3: Correlation ID. The id is the Fastify reqId; the log
    // field is `request_id` (FO ADR-0013) and every response echoes it below.
    genReqId: resolveCorrelationId,
    logController: new LogController({
      disableRequestLogging: config.NODE_ENV === 'test',
      requestIdLogLabel: 'request_id',
    }),
  }).withTypeProvider<ZodTypeProvider>();
  // #4701: no route serves QUERY. As a method with a body, Fastify refuses it for its media type before the 404.
  app.addHttpMethod('QUERY', { hasBody: false, overrideExisting: true });

  app.addHook('onSend', async (req, reply) => {
    reply.header('X-Correlation-Id', req.id);
  });
  // #3807 (rq12 Q49): every request body within HTTP_REQUEST_TIMEOUT_MS, the data-file route within its own budget.
  installRequestBodyTimeout(app as unknown as FastifyInstance, { defaultMs: config.HTTP_REQUEST_TIMEOUT_MS });
  // ADR-0116: the request's auth-context holder must exist before any other hook runs.
  installAuthStore(app as unknown as FastifyInstance);

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorate('db', opts.db);
  if (boss) {
    // Future request handlers that need to enqueue work pull this off the
    // app decorator instead of importing a module-level singleton.
    app.decorate('boss', boss);
  }

  // ── @fastify/helmet ─ FO ADR-0015:21-37 ─────────────────────────────────
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', config.PUBLIC_ATTACHMENT_ORIGIN],
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'", config.PUBLIC_ATTACHMENT_ORIGIN],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
        baseUri: ["'self'"],
        objectSrc: ["'none'"],
      },
    },
  });

  // ── @fastify/cookie ─ session cookie codec ──────────────────────────
  await app.register(cookie);
  // #1674: refuse a cross-site state-changing request that carries the session cookie (before the rate limiter, the body parsers and any handler).
  installCrossSiteGuard(app as unknown as FastifyInstance);

  // ── @fastify/multipart ─ PLAN-22 C3a ────────────────────────────────
  // Global ceiling: the largest upload profile (64 MiB, POST /platform/files/data-file, #3807). Each multipart route
  // passes its own, lower or equal `fileSize` per request: POST /platform/files 32 MiB (#1741), POST /attachments
  // 25 MiB (D-06). Other routes still validate as JSON.
  await app.register(multipart, {
    limits: {
      fileSize: MULTIPART_CEILING_BYTES,
      files: 1,
    },
  });

  return app as unknown as CoreFastifyInstance;
}

/**
 * Installs the root Postgres-backed rate limiter, route-level tier config, token gate,
 * route-auth declaration guard and root FO ADR-0012 error handler.
 */
export async function installCoreRequestGates(opts: CoreRequestGatesOptions): Promise<void> {
  const { pool, workspaceId, apiTokenService, sessionService } = opts;
  const app = opts.app as FastifyInstance;

  // Adversarial review API-C-2: `@fastify/rate-limit` runs as an
  // `onRequest` hook, which fires BEFORE the `requireSession` preHandler
  // that populates `req.session`. The prior keyGenerator therefore always
  // observed `undefined` and fell back to `req.ip`, collapsing all users
  // behind a shared NAT into one bucket. We resolve the session cookie
  // inline before bucket selection so the per-actor bucket is the
  // workspace+actor identity when a valid session cookie is present, and
  // `req.ip` only for unauthenticated traffic.
  const rateLimitActorCache = createRateLimitActorCache();
  // Token mutations (`config.tokenMutation`) use the size of the mutation tier (lib/rate-limit-tiers.ts) on their own key.
  const tokenMutationMax = buildRateLimitTiers(async () => '').mutation.max as number;
  const actorAwareKeyGenerator = async (req: FastifyRequest): Promise<string> => {
    // ADR-0116 decision 8: a Bearer call that authenticates has its own bucket `<workspace>:token:<id>`; a route that
    // declares `config.tokenMutation` gets a separate mutation-sized bucket (`…:mutation`). Every rejected
    // authentication (unknown, malformed, revoked, expired, wrong owner) and an empty Bearer credential is counted in
    // the unauthenticated per-IP bucket. The cookie is ignored. The outcome is resolved once and reused by the gate.
    const bearer = bearerValue(req.headers.authorization);
    if (bearer !== null) {
      try {
        const result = await authResultOf(req, () => apiTokenService.authenticate(bearer, req.ip));
        if (result.ok) {
          const base = `${result.workspaceId}:token:${result.tokenId}`;
          return req.routeOptions?.config?.tokenMutation === true ? `${base}${TOKEN_MUTATION_SUFFIX}` : base;
        }
      } catch (err) {
        req.log?.warn?.({ err }, 'rate-limit token lookup failed; falling back to ip');
      }
      return req.ip;
    }
    return sessionActorKey(req);
  };

  function identityKey(req: FastifyRequest, identity: { workspace_id: string; actor_id: string }): string {
    const base = `${identity.workspace_id}:${identity.actor_id}`;
    return identity.workspace_id === workspaceId && req.routeOptions?.config?.sessionMenuQuery === true
      ? `${base}${SESSION_MENU_QUERY_SUFFIX}`
      : base;
  }

  async function sessionActorKey(req: FastifyRequest): Promise<string> {
    const raw = req.cookies?.[SESSION_COOKIE_NAME];
    const token = typeof raw === 'string' ? raw : undefined;
    if (token) {
      const cachedIdentity = rateLimitActorCache.get(token);
      if (cachedIdentity) return identityKey(req, cachedIdentity);

      try {
        const identity = await sessionService.lookupActorIdByToken(token);
        if (identity) {
          rateLimitActorCache.set(token, identity);
          return identityKey(req, identity);
        }
      } catch (err) {
        req.log?.warn?.({ err }, 'rate-limit actor lookup failed; falling back to ip');
      }
    }
    return req.ip;
  }

  await app.register(rateLimit, {
    global: true,
    max: (req, key) =>
      key === req.ip
        ? 50
        : key.endsWith(TOKEN_MUTATION_SUFFIX)
          ? tokenMutationMax
          : key.endsWith(SESSION_MENU_QUERY_SUFFIX)
            ? SESSION_MENU_QUERY_MAX
            : 100,
    timeWindow: '1 minute',
    allowList: (req) =>
      req.url === '/health' || req.url === '/health/live' || req.url === '/health/ready',
    keyGenerator: actorAwareKeyGenerator,
    store: createPgRateLimitStore(pool, 'global') as never,
    // The plugin throws this value. It must be an Error: Fastify sends any other value that a route-level errorHandler
    // rethrows as a normal 200 body (#3987).
    errorResponseBuilder: (_req, ctx) =>
      new HttpError('rate_limited.actor', 'rate limit exceeded', { retry_after_seconds: Math.ceil(ctx.ttl / 1000) }),
    addHeadersOnExceeding: {
      'x-ratelimit-limit': true,
      'x-ratelimit-remaining': true,
      'x-ratelimit-reset': true,
    },
    addHeaders: {
      'x-ratelimit-limit': true,
      'x-ratelimit-remaining': true,
      'x-ratelimit-reset': true,
      'retry-after': true,
    },
  });

  // Per-route tiers (FO ADR-0015:11-13) — lib/rate-limit-tiers.ts. The actor
  // key generator stays here: it closes over sessionService and the
  // rate-limit actor cache, both wired above.
  app.decorate('rateLimitConfig', buildRateLimitTiers(actorAwareKeyGenerator, async req =>
    bearerValue(req.headers.authorization) === null ? sessionActorKey(req) : req.ip,
  ));

  // ADR-0116 token gate: after the rate limiter (a failed Bearer call counts in the IP bucket), before any route.
  installTokenGate(app, { tokens: apiTokenService as ApiTokenService });
  // #1972: every route registered from here on declares its auth mode (a marked guard, `public` or `authInHandler`);
  // an undeclared route makes buildServer() throw.
  installRouteAuthCheck(app);

  // ── Error handler ─ FO ADR-0012 envelope (lib/http-error-handler.ts) ────
  // Registered on the ROOT instance: a plugin-scoped setErrorHandler would
  // not cover sibling product routes.
  registerHttpErrorHandler(app);
}
