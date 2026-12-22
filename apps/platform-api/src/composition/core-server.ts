// Core server builder (#4466 slice 2a). It imports no Log or EQV module: a product reaches it only through the named
// inputs of `ServerContributions`. The shipped server (`../server.ts`) supplies them.

import {
  type RequestTimeAttachments,
  type RouteMountPoint,
  type ServerContributions,
  assertServerContributions,
} from './contributions.js';
import { createCoreFastifyApp, installCoreRequestGates } from './core-transport.js';
import { createSubjectReferenceResolver } from './notification-subjects.js';
import { createGrantTableScopeResolver, countOutOfCatalogScopeGrants } from '../modules/permissions/grant-table-scope-resolver.js';
import type { ScopeCatalog } from '../modules/permissions/scope-catalog.js';
import { createDepartmentRuleService } from '../modules/permissions/department-rule-service.js';
import { createGroupService } from '../modules/permissions/group-service.js';
import { createOwnerRecoveryRecorder } from '../modules/dashboard/truth.js';
import { createOutcomeRecoveryRecorder } from '../modules/surveys/recovery-presentation.js';
import { vocClusterSuggestionsRoutes } from '../modules/voc/cluster-suggestions/routes.js';
import { createVocClusterSuggestionsService } from '../modules/voc/cluster-suggestions/service.js';
import { vocFollowUpReader } from '../modules/voc/follow-up-reader.js';

import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import type { PgBoss } from 'pg-boss';
import type { Logger as PinoLogger } from 'pino';
import type { AppConfig } from '../config.js';
import { type DbHandle, attachPoolErrorListener } from '../db/client.js';
import { transactionUntil } from '../db/deadline-transaction.js';
import { buildEntityLinkProviders } from '../entity-link-providers.js';
import { buildEntityReadProviders } from '../entity-read-providers.js';
import { buildPermissionSourceSummaryProviders } from '../permission-source-providers.js';
import { toJobLog } from '../lib/job-log.js';
import type { DrainState } from '../lib/shutdown.js';
import { getStorage } from '../lib/storage/factory.js';
import type { StorageBackend } from '../lib/storage/index.js';
import {
  apiTokenRoutes,
  createApiTokenService,
} from '../modules/api-tokens/index.js';
import {
  analyticsAreasRoutes,
  createAnalyticsAreaService,
} from '../modules/analytics-areas/index.js';
import {
  attachmentsRoutes,
  createUploadAdmission,
} from '../modules/attachments/index.js';
import { createAttachmentsService } from '../modules/attachments/service.js';
import { previewResumeSigningKey } from '../modules/attachments/preview-resume.js';
import type { AuthProvider } from '../modules/auth/auth-provider.js';
import { listActorsRoutes } from '../modules/auth/list-actors-routes.js';
import { createMockAuthProvider } from '../modules/auth/mock-auth-provider.js';
import { createOidcAuthProvider } from '../modules/auth/oidc-auth-provider.js';
import { authRoutes } from '../modules/auth/routes.js';
import { createSessionService } from '../modules/auth/session-service.js';
import { createAuditService } from '../modules/core/audit/index.js';
import { healthRoutes } from '../modules/core/health/routes.js';
import { createIdempotencyService } from '../modules/core/idempotency/idempotency-service.js';
import { createDashboardService, dashboardRoutes } from '../modules/dashboard/index.js';
import { createEntityLinksService, entityLinksRoutes } from '../modules/entity-links/index.js';
import {
  createFindingsService,
  findingRecoveryProjection,
  findingRecoveryRepairScope,
  findingsRoutes,
  reconcileFindingExecution,
} from '../modules/findings/index.js';
import { undeclaredMenuPermissionLines, undeclaredMenuPermissions } from '../modules/menu-dispatch/undeclared-menu-permissions.js';
import {
  createManagedSystemService,
  managedSystemsRoutes,
} from '../modules/managed-systems/index.js';
import {
  MENU_ACTION_PREFIX,
  type MenuDispatchContribution,
  createMenuDispatchRegistry,
  type ScopeResolver,
  type SiteTimeDomainAssertion,
  menuActionRoutes,
} from '../modules/menu-dispatch/index.js';
import {
  MENU_QUERY_PREFIX,
  homeNoticesContribution,
  menuQueryRoutes,
} from '../modules/menu-query/index.js';
import { createMilestonesService, milestonesRoutes } from '../modules/milestones/index.js';
import {
  type NavCountsService,
  type NavResolveService,
  createNavCountsService,
  createNavResolveService,
  navRoutes,
} from '../modules/nav/index.js';
import {
  type NotificationDispatcher,
  createNoopNotificationDispatcher,
  createNotificationNotifier,
  createNotificationService,
  createPgBossNotificationDispatcher,
  notificationRoutes,
} from '../modules/notifications/index.js';
import {
  PLATFORM_CAPABILITY_REGISTRY,
  countUndeclaredPermissionRows,
  createCheckService,
  relaxesDefaults,
  syncDeclaredCapabilities,
  createDecisionService,
  createGrantAdminService,
  createRequestService,
  createSelectedReadService,
  permissionRecoveryProjection,
  permissionsRoutes,
} from '../modules/permissions/index.js';
import {
  PLATFORM_PORT_PREFIX,
  platformFilesRoutes,
  platformPortRoutes,
} from '../modules/platform-port/index.js';
import { createSessionState } from '../modules/platform-port/session-snapshot.js';
import type { LoadedSession } from '../modules/platform-port/transport.js';
import { createPlatformPermissionResolver, createRequestReads, type RequestReads } from '../modules/platform-port/permissions.js';
import { platformSavedViewRoutes } from '../modules/platform-saved-views/index.js';
import { platformAddressStateRoutes } from '../modules/platform-address-states/index.js';
import { platformShareSnapshotRoutes } from '../modules/platform-share-snapshots/index.js';
import { createSavedViewsService, savedViewsRoutes } from '../modules/saved-views/index.js';
import {
  createSurveysService,
  surveyRecoveryProjection,
  surveysRoutes,
} from '../modules/surveys/index.js';
import { createTaskRequestsService, taskRequestsRoutes } from '../modules/task-requests/index.js';
import { createTaskAssigneeCandidatesReader, createTasksService, taskRecoveryProjection, tasksRoutes } from '../modules/tasks/index.js';
import { createVocClustersService, vocClustersRoutes } from '../modules/voc-clusters/index.js';
import { createEmbeddingProvider, isEmbeddingEnabled } from '../modules/voc/embedding/factory.js';
import type { EmbeddingProvider } from '../modules/voc/embedding/port.js';
import {
  createConversationService,
  createPublicUpdateReviewCandidateService,
  createVocEmbeddingEnqueuer,
  createVocPublicReadService,
  createVocReadService,
  createVocRecommendationsService,
  createVocService,
  readTaskRecoveryVocs,
  vocRecommendationsRoutes,
  vocRecoveryProjection,
  vocRecoveryRepairScope,
  vocRoutes,
} from '../modules/voc/index.js';
import {
  createPreSubmitVocPeersService,
  preSubmitVocPeersRoutes,
} from '../modules/voc/pre-submit-peers/index.js';
import { similarityPreviewRoutes } from '../modules/voc/similarity-preview/routes.js';
import { createSimilarityPreviewService } from '../modules/voc/similarity-preview/service.js';
import { createSensitiveActorRateLimit } from '../lib/rate-limit-pg-store.js';
import {
  createWorkspaceSettingsService,
  getResolvedWorkspaceSettings,
  workspaceSettingsRoutes,
} from '../modules/workspace-settings/index.js';

export interface CoreServerOptions extends ServerContributions {
  embeddingProvider?: EmbeddingProvider;
  similarityPreviewDeadlineMs?: number;
  suggestionPageSize?: number;
  suggestionReadScanCeiling?: number;
  similarityPreviewClock?: () => Date;
  recoveryClock?: () => Date;
  config: AppConfig;
  dbHandle: DbHandle;
  /**
   * Optional pg-boss handle. The runtime entrypoint starts pg-boss before
   * buildServer (FO ADR-0009:22-27 boot order) and threads it through so future
   * modules can attach request-time enqueue helpers without a second pg-boss
   * instance. Slice 1 has no in-request consumers; tests that don't need
   * background jobs may omit it.
   */
  boss?: PgBoss;
  /** Optional notification queue override for route and application tests. */
  notificationDispatcher?: NotificationDispatcher;
  /**
   * Optional process root logger (FO ADR-0013, amended 2026-09-22). When given,
   * Fastify attaches it via `loggerInstance` so request logs share the ONE
   * pino config the job logs use. Omitted (route tests): the inline logger
   * options below apply, byte-for-byte as before.
   */
  logger?: PinoLogger;
  /**
   * Optional storage backend override. Used by integration tests to inject a
   * mock instead of constructing the real S3-compat backend from env. In
   * production this is undefined and `getStorage()` builds the singleton.
   */
  storage?: StorageBackend;
  /**
   * Per-check budget in ms for the `GET /health/ready` dependency probes
   * (FO ADR-0013, amended 2026-09-22). Tests shrink it to keep
   * hanging-dependency cases fast; production uses the 2000 ms default.
   */
  healthProbeTimeoutMs?: number;
  /** Draining state flipped by the shutdown sequence (index.ts); readiness reports 503 once set. */
  drainState?: DrainState;
  /** Route-test seam; production constructs the navigation read model below. */
  navCountsService?: NavCountsService;
  /** Route-test seam; production constructs the navigation resolve service below. */
  navResolveService?: NavResolveService;
  /**
   * Menu endpoints/actions that business modules contribute to `POST /api/v1/menu-query` and
   * `POST /api/v1/menu-action` (menu-dispatch). Added to the platform's own `home.notices`; a failing
   * registration validation stops the boot. Tests pass their own pair here.
   */
  menuDispatch?: readonly MenuDispatchContribution[];
  /** Validated snapshot requirements, compared with this server's complete permission registry. */
  menuRequirements?: readonly { id: string; permission: string }[];
  menuSpaces?: ReadonlyMap<string, string>;
  /** Clock for address-state persistence integration tests. */
  addressStateNow?: () => number;
  /**
   * Site/room Scope resolver shared by session, checks and dispatch (ADR-0154). Production
   * selects the grant table with a catalog, or the optional HTTP service; synthetic resolvers are test-only.
   * Absent → the registry refuses any `requiresScope` declaration; every existing default is unchanged.
   */
  scopeResolver?: ScopeResolver;
  /**
   * Deployment-owned Site-wide time-domain guarantees (menu-dispatch step 7, ADR-0172). Absent or `[]` → the registry
   * refuses any `mergeTimeDomain` declaration; every existing default is unchanged.
   */
  timeDomainAssertions?: readonly SiteTimeDomainAssertion[];
  scopeCatalog?: ScopeCatalog;
}

export async function buildCoreServer(opts: CoreServerOptions): Promise<FastifyInstance> {
  assertServerContributions(opts);
  const embeddingProvider = opts.embeddingProvider ?? createEmbeddingProvider(opts.config);
  const { config, dbHandle, boss, receivedLogUploadPermission } = opts;

  if (!config.WORKSPACE_ID) {
    throw new Error(
      'WORKSPACE_ID env var is required to build the server (ADR-0006 single seeded workspace).',
    );
  }
  // Review HTTP-H-1: refuse to boot the mock provider in production. The
  // route-level `/auth/mock-login` 404 gate stays as defense-in-depth, but
  // the boot-time refusal is the primary contract — an operator who forgets
  // to flip `AUTH_PROVIDER=oidc` gets a loud failure at startup instead of
  // a silent auth-bypass surface (CWE-489).
  if (config.NODE_ENV === 'production' && config.AUTH_PROVIDER === 'mock') {
    throw new Error(
      'AUTH_PROVIDER=mock is not permitted in production (ADR-0006). Set AUTH_PROVIDER=oidc.',
    );
  }
  const workspaceId = config.WORKSPACE_ID;

  const app = await createCoreFastifyApp({
    config,
    db: dbHandle.db,
    ...(boss ? { boss } : {}),
    ...(opts.logger ? { logger: opts.logger } : {}),
  });

  // ── @fastify/rate-limit ─ FO ADR-0015:7-18 ─────────────────────────────
  // Postgres-backed via our custom store. The global tier is per-Actor when
  // authenticated (100/min) or per-IP when not (50/min); the route-level
  // mutation and sensitive tiers are registered as named groups on the
  // routes that need them. `/health`, `/health/live`, and `/health/ready`
  // are exempt via `allowList` — k8s probes must never see 429.
  const auditService = createAuditService();
  const notificationDispatcher =
    opts.notificationDispatcher ??
    (boss ? createPgBossNotificationDispatcher(boss) : createNoopNotificationDispatcher());
  const notify = createNotificationNotifier(notificationDispatcher);
  // ADR-0157 decision 7: one capability registry per server — the platform capabilities ∪ what the declaration bundle
  // declares. Only the bundle contribution carries a registry; the check, token and permission services and the bundle's
  // own endpoints all judge with this one object.
  const bundleRegistries = [...new Set((opts.menuDispatch ?? []).flatMap((c) => (c.capabilities ? [c.capabilities] : [])))];
  if (bundleRegistries.length > 1) throw new Error('only one menu contribution may carry declared capabilities');
  const capabilities = bundleRegistries[0] ?? PLATFORM_CAPABILITY_REGISTRY;
  const checkService = createCheckService({ db: dbHandle.db, capabilities });
  const scopeCatalog = opts.scopeCatalog;
  const departmentRuleService = createDepartmentRuleService({
    db: dbHandle.db, checkService, auditService, notify, scopeCatalog,
    warn: (message) => app.log.warn(message),
  });
  const sessionService = createSessionService({
    db: dbHandle.db,
    workspaceId,
    applyDepartmentRules: departmentRuleService.applyAtLogin,
    log: { warn: (msg, meta) => app.log.warn(meta ?? {}, msg) },
  });
  const apiTokenService = createApiTokenService({
    db: dbHandle.db,
    auditService,
    capabilities,
    workspaceId,
    unusedWarningDays: config.API_TOKEN_UNUSED_WARNING_DAYS ?? 30,
  });

  await installCoreRequestGates({
    app,
    pool: dbHandle.pool,
    apiTokenService,
    sessionService,
  });

  // ── Health routes ─ FO ADR-0013 (modules/core/health/routes.ts) ────────
  // Resolved once and shared with the attachments module below. This is the
  // same `opts.storage ?? getStorage()` instance attachment routes already
  // use. `getStorage()` is a lazy proxy: env errors surface on the first
  // `.exists()` call and count as a readiness-check failure there, never a
  // boot crash.
  const attachmentsStorage = opts.storage ?? getStorage();
  await app.register(healthRoutes, {
    pool: dbHandle.pool,
    boss,
    storage: attachmentsStorage,
    ...(opts.healthProbeTimeoutMs !== undefined
      ? { healthProbeTimeoutMs: opts.healthProbeTimeoutMs }
      : {}),
    drain: opts.drainState,
  });

  // FO ADR-0006:16 — the two providers are swapped by the AUTH_PROVIDER env
  // var. createOidcAuthProvider performs IdP discovery at boot and rejects
  // on failure, so an unreachable/misconfigured issuer fails buildServer
  // BEFORE the HTTP listener starts (issue #390 fail-closed boot).
  let authProvider: AuthProvider;
  switch (config.AUTH_PROVIDER) {
    case 'mock':
      authProvider = createMockAuthProvider({ db: dbHandle.db, workspaceId });
      break;
    case 'oidc':
      // All OIDC_* fields are present by construction — config.ts superRefine
      // requires them when AUTH_PROVIDER=oidc.
      authProvider = await createOidcAuthProvider({
        oidc: {
          issuerUrl: config.OIDC_ISSUER_URL ?? '',
          clientId: config.OIDC_CLIENT_ID ?? '',
          clientSecret: config.OIDC_CLIENT_SECRET ?? '',
          redirectUri: config.OIDC_REDIRECT_URI ?? '',
          scopes: config.OIDC_SCOPES,
          departmentClaim: config.OIDC_DEPARTMENT_CLAIM,
        },
        nodeEnv: config.NODE_ENV,
        warn: (message) => app.log.warn(message),
      });
      break;
    default:
      throw new Error(`Unknown AUTH_PROVIDER value: ${String(config.AUTH_PROVIDER)}`);
  }
  await app.register(authRoutes, {
    authProvider,
    sessionService,
    workspaceId,
    nodeEnv: config.NODE_ENV,
  });

  // ── GET /actors — workspace actor list (post-#21 drift fix) ─────────────
  // FE Triage OwnerPicker (`useWorkspaceActors`) calls this; the route was
  // never registered alongside #21's FE work, leaving the assignee picker
  // silently empty in dev. Registered after authRoutes so requireSession is
  // available.
  await app.register(listActorsRoutes, {
    db: dbHandle.db,
    readTaskAssignees: createTaskAssigneeCandidatesReader(dbHandle.db, checkService),
    sessionService,
    workspaceId,
  });

  // ── Permissions module — slice 1 issue #4 ───────────────────────────────
  // Registered AFTER auth so requireSession is available on its routes.
  const recoveryRecorder = createOwnerRecoveryRecorder();
  const idempotencyService = createIdempotencyService();
  const scopeResolver = opts.scopeResolver ?? (scopeCatalog
    ? createGrantTableScopeResolver({ db: dbHandle.db, catalog: scopeCatalog, capabilities })
    : undefined);
  const scopeDeps = { ...(scopeCatalog ? { scopeCatalog } : {}), ...(scopeResolver ? { scopeResolver } : {}) };
  if (scopeCatalog) {
    const count = await countOutOfCatalogScopeGrants(dbHandle.db, scopeCatalog);
    if (count > 0) app.log.warn({ count }, 'Active Scope grants outside catalog');
  }
  const requestService = createRequestService({
    ...scopeDeps,
    recoveryRecorder,
    db: dbHandle.db,
    checkService,
    auditService,
    idempotencyService,
    notify,
  });
  const decisionService = createDecisionService({
    ...scopeDeps,
    recoveryRecorder,
    db: dbHandle.db,
    checkService,
    auditService,
    idempotencyService,
    notify,
    resolveWorkspaceSettings: getResolvedWorkspaceSettings,
  });
  const grantAdminService = createGrantAdminService({
    ...scopeDeps,
    grantSpaces: new Set(opts.menuSpaces?.values()),
    spaceGrantWrites: config.PERMISSION_SPACE_GRANTS === 'enabled',
    db: dbHandle.db,
    checkService,
    auditService,
    idempotencyService,
    notify,
  });
  await app.register(permissionsRoutes, {
    sessionService,
    checkService,
    requestService,
    selectedReadService: createSelectedReadService({
      db: dbHandle.db,
      checkService,
      ...scopeDeps,
      sourceSummaryProviders: buildPermissionSourceSummaryProviders(),
    }),
    decisionService,
    grantAdminService,
    groupService: createGroupService({ db: dbHandle.db, checkService, auditService, idempotencyService }),
    departmentRuleService,
    workspaceId,
    rateLimitConfig: {
      mutation: app.rateLimitConfig.mutation,
      sensitive: app.rateLimitConfig.sensitive,
    },
  });

  // Built further down; route plugins and menus call it only on a request.
  const requestTimeAttachments: RequestTimeAttachments = {
    previewAttachment: (input) => attachmentsService.previewAttachment(input),
    previewRoundLogEntry: (input) => attachmentsService.previewRoundLogEntry(input),
    readUnlinkedUpload: (input) => attachmentsService.readUnlinkedUpload(input),
    streamWorkerRoundLog: (input) => attachmentsService.streamWorkerRoundLog(input),
  };
  const mountRoutePlugins = async (mount: RouteMountPoint) => {
    for (const plugin of opts.routePlugins ?? []) {
      if (plugin.mount !== mount) continue;
      await plugin.register(app, {
        db: dbHandle.db,
        pool: dbHandle.pool,
        auditService,
        checkService,
        idempotencyService,
        sessionService,
        tokenIsActive: apiTokenService.isActive,
        workspaceId,
        rateLimitConfig: app.rateLimitConfig,
        attachments: requestTimeAttachments,
      });
    }
  };

  await app.register(apiTokenRoutes, {
    sessionService,
    tokens: apiTokenService,
    workspaceId,
    rateLimitConfig: { mutation: app.rateLimitConfig.mutation },
  });

  await mountRoutePlugins('after-api-tokens');

  // ── Managed Systems module — Slice 2 issue #10 ──────────────────────────
  const managedSystemService = createManagedSystemService({
    db: dbHandle.db,
    checkService,
    auditService,
    idempotencyService,
  });
  await app.register(managedSystemsRoutes, {
    sessionService,
    managedSystemService,
    workspaceId,
    rateLimitConfig: {
      mutation: app.rateLimitConfig.mutation,
    },
  });

  // ── Workspace Settings module — Slice 9 issue #195 ─────────────────────
  const workspaceSettingsService = createWorkspaceSettingsService({
    db: dbHandle.db,
    checkService,
    auditService,
  });
  await app.register(workspaceSettingsRoutes, {
    sessionService,
    workspaceSettingsService,
    workspaceId,
    rateLimitConfig: {
      mutation: app.rateLimitConfig.mutation,
    },
  });

  // ── Analytics Areas module — Slice 2 issue #11 ──────────────────────────
  const analyticsAreaService = createAnalyticsAreaService({
    db: dbHandle.db,
    checkService,
    auditService,
    idempotencyService,
  });
  await app.register(analyticsAreasRoutes, {
    sessionService,
    analyticsAreaService,
    workspaceId,
    rateLimitConfig: {
      mutation: app.rateLimitConfig.mutation,
    },
  });

  // One reader per contributed parent kind, shared by the Entity Links end check and the attachment download path (ADR-0123).
  const attachmentParents = (opts.attachmentParents ?? []).map((parent) => parent.create({ db: dbHandle.db, checkService }));
  // ── Entity Links module — Slice 4.1 issue #112 ────────────────────────────
  const entityLinksService = createEntityLinksService({
    reconcileFindingExecution,
    recoveryRecorder,
    db: dbHandle.db,
    checkService,
    auditService,
    providers: buildEntityLinkProviders({
      // The 수동 검증 첨부 end is judged by the same parent reader as the download path (ADR-0123).
      attachmentParents,
      providers: opts.entityLinkProviders ?? [],
    }),
    vocFollowUp: vocFollowUpReader,
  });
  await app.register(entityLinksRoutes, {
    sessionService,
    entityLinksService,
    workspaceId,
    rateLimitConfig: {
      mutation: app.rateLimitConfig.mutation,
      read: app.rateLimitConfig.read,
    },
  });

  // ── Findings module — Slice 5 issue #122 ─────────────────────────────────
  const findingsService = createFindingsService({
    outcomeRecoveryRecorder: createOutcomeRecoveryRecorder(),
    recoveryRecorder,
    db: dbHandle.db,
    auditService,
    checkService,
    idempotencyService,
    entityLinksService,
  });
  await app.register(findingsRoutes, {
    sessionService,
    findingsService,
    workspaceId,
    rateLimitConfig: {
      mutation: app.rateLimitConfig.mutation,
      read: app.rateLimitConfig.read,
    },
  });

  const surveysService = createSurveysService({
    ...(opts.recoveryClock ? { recoveryClock: opts.recoveryClock } : {}),
    recoveryRecorder,
    db: dbHandle.db,
    auditService,
    checkService,
    idempotencyService,
    entityLinksService,
    resolveWorkspaceSettings: getResolvedWorkspaceSettings,
  });
  await app.register(surveysRoutes, {
    sessionService,
    surveysService,
    findingsService,
    workspaceId,
    rateLimitConfig: { mutation: app.rateLimitConfig.mutation, read: app.rateLimitConfig.read },
  });

  // ── Task Requests module — Slice 6 issue #132 ─────────────────────────────
  // The independent increment runs while the command holds a transaction
  // connection. A separate bounded pool prevents command-pool starvation.
  // `pool.options` carries the runtime time budgets (statement/lock/idle-tx
  // timeouts), so this pool inherits them; only size and acquire timeout differ.
  const selfApprovalPool = new pg.Pool({
    ...dbHandle.pool.options,
    max: 2,
    connectionTimeoutMillis: 5_000,
  });
  attachPoolErrorListener(selfApprovalPool, (err) =>
    app.log.error({ errName: err.name, code: (err as { code?: unknown }).code }, 'self-approval pool error'),
  );
  app.addHook('onClose', async () => selfApprovalPool.end());
  const taskRequestsService = createTaskRequestsService({
    consumeSelfApprovalRateLimit: createSensitiveActorRateLimit(selfApprovalPool),
    recoveryRecorder,
    db: dbHandle.db,
    auditService,
    checkService,
    idempotencyService,
    notify,
  });
  await app.register(taskRequestsRoutes, {
    sessionService,
    taskRequestsService,
    workspaceId,
    rateLimitConfig: {
      mutation: app.rateLimitConfig.mutation,
      read: app.rateLimitConfig.read,
    },
  });

  // #378: constructed before the Tasks module so Task detail can resolve its
  // source VOC's visibility through the canonical VOC read-authority path.
  const vocReadService = createVocReadService({
    db: dbHandle.db,
    checkService,
    entityLinksService,
  });
  // ADR-0110 decision 3: the public part of a VOC; its own rule, never the FO ADR-0031 one.
  const vocPublicReadService = createVocPublicReadService({ db: dbHandle.db });

  // ── Tasks module — Slice 6 issue #134 ────────────────────────────────────
  const tasksService = createTasksService({
    recoveryRecorder,
    db: dbHandle.db,
    auditService,
    checkService,
    idempotencyService,
    vocReadService,
    notify,
    ...(boss ? { boss } : {}),
  });
  await app.register(tasksRoutes, {
    sessionService,
    tasksService,
    workspaceId,
    rateLimitConfig: {
      mutation: app.rateLimitConfig.mutation,
      read: app.rateLimitConfig.read,
    },
  });

  // ── Milestones module — #514 ─────────────────────────────────────────────
  const milestonesService = createMilestonesService({
    db: dbHandle.db,
    auditService,
    checkService,
    idempotencyService,
  });
  await app.register(milestonesRoutes, {
    sessionService,
    milestonesService,
    workspaceId,
    rateLimitConfig: {
      mutation: app.rateLimitConfig.mutation,
      read: app.rateLimitConfig.read,
    },
  });

  // VOC conversation command is constructed here so cluster candidate apply can
  // delegate each selected VOC to the canonical per-VOC command.
  const vocService = createVocService({
    recoveryRecorder,
    db: dbHandle.db,
    auditService,
    checkService,
    idempotencyService,
    notify,
    vocReadService,
    // #168 (FO ADR-0034 D6). Disabled provider → the enqueuer is a no-op, so a
    // key-less environment creates no embedding jobs at all.
    embeddingEnqueuer: createVocEmbeddingEnqueuer({
      ...(boss ? { boss } : {}),
      embeddingEnabled: isEmbeddingEnabled(config),
      log: { error: (msg, meta) => app.log.error(meta ?? {}, msg) },
    }),
  });
  const conversationService = createConversationService({
    recoveryRecorder,
    db: dbHandle.db,
    auditService,
    checkService,
    idempotencyService,
    notify,
    vocReadService,
  });
  const publicUpdateReviewCandidateService = createPublicUpdateReviewCandidateService({
    db: dbHandle.db,
    auditService,
    checkService,
    conversationService,
    vocReadService,
  });

  const notificationService = createNotificationService({
    db: dbHandle.db,
    notificationDispatcher,
    resolveSubjectReference: createSubjectReferenceResolver(
      {
        voc: async (actor, vocId) => {
          const reference = await vocReadService.resolveVocReference({ actor, vocId });
          return reference.visibility_state === 'allowed'
            ? { displayId: reference.display_id, title: reference.title }
            : null;
        },
        task: async (actor, id) => {
          const summary = await entityLinksService.resolveReadableEndpointSummary({ actor, endpoint: { type: 'task', id } });
          return summary?.type === 'task' ? { displayId: summary.display_id, title: summary.title } : null;
        },
        task_request: async (actor, id) => {
          const summary = await entityLinksService.resolveReadableEndpointSummary({
            actor,
            endpoint: { type: 'task_request', id },
          });
          if (summary?.type !== 'task_request') return null;
          const title = summary.requested_outcome.trim() || summary.evidence_summary.trim();
          return { displayId: summary.display_id, title };
        },
        permission_request: async (actor, id) => {
          const request = await requestService.resolveNotificationReference(actor, id);
          return request ? { displayId: request.id.slice(0, 8), title: request.requested_capability } : null;
        },
        permission_grant: async (actor, id) => {
          const grant = await grantAdminService.resolveNotificationReference(actor, id);
          return grant ? { displayId: grant.id.slice(0, 8), title: grant.capability } : null;
        },
        public_update_review_candidate: async (actor, id) => {
          const reference = await publicUpdateReviewCandidateService.resolveNotificationReference(actor, id);
          return reference?.visibility_state === 'allowed'
            ? { displayId: reference.display_id, title: reference.title }
            : null;
        },
      },
      opts.notificationSubjects ?? [],
      { db: dbHandle.db, checkService },
    ),
  });

  // ── VOC Cluster module — Slice 5 issue #126 ───────────────────────────────
  const vocClustersService = createVocClustersService({
    recoveryRecorder,
    db: dbHandle.db,
    auditService,
    checkService,
    idempotencyService,
    postPublicUpdate: conversationService.postPublicUpdate,
  });
  await app.register(vocClustersRoutes, {
    sessionService,
    vocClustersService,
    taskRequestsService,
    workspaceId,
    rateLimitConfig: {
      mutation: app.rateLimitConfig.mutation,
      read: app.rateLimitConfig.read,
    },
  });
  const navCountsService =
    opts.navCountsService ??
    createNavCountsService({
      checkService,
      vocReadService,
      findingsService,
      surveysService,
      vocClustersService,
    });
  const navResolveService =
    opts.navResolveService ??
    createNavResolveService({
      vocReadService,
      findingsService,
      tasksService,
      taskRequestsService,
    });
  // ── Platform port — #620, platform ADR-0069 ──────────────────────────────────────
  // This server's own permission rules; menu permissions are bound after registry assembly below.
  const platformPermissions = createPlatformPermissionResolver();

  // Saved views share the platform prefix with the platform port; the sub-paths do not overlap (#1105, ADR-0099).
  await app.register(platformSavedViewRoutes, {
    menuSpaces: opts.menuSpaces,
    prefix: PLATFORM_PORT_PREFIX,
    sessionService,
    checkService,
    workspaceId,
    db: dbHandle.db,
  });
  await app.register(platformShareSnapshotRoutes, {
    prefix: PLATFORM_PORT_PREFIX,
    sessionService,
    checkService,
    workspaceId,
    db: dbHandle.db,
  });
  await app.register(platformAddressStateRoutes, {
    prefix: PLATFORM_PORT_PREFIX,
    sessionService,
    workspaceId,
    db: dbHandle.db,
    now: opts.addressStateNow,
    putTier: app.rateLimitConfig.addressStatePut,
  });
  // The business menu ports (#1106 menu-query, #1193 menu-action): one declaration registry that
  // modules contribute to. Registration problems throw here and stop the boot.
  const menuRegistry = createMenuDispatchRegistry([
    homeNoticesContribution({ db: dbHandle.db, checkService }),
    ...(opts.menuContributions?.({
      db: dbHandle.db,
      pool: dbHandle.pool,
      auditService,
      checkService,
      notify,
      ...(scopeResolver ? { scopeResolver } : {}),
      entityLinks: entityLinksService,
      tokenIsActive: apiTokenService.isActive,
      attachments: requestTimeAttachments,
      log: toJobLog(app.log),
      onClose: (close) => app.addHook('onClose', close),
    }) ?? []),
    ...(opts.menuDispatch ?? []),
  ], {
    ...(scopeResolver ? { scopeResolver } : {}),
    ...(opts.timeDomainAssertions ? { timeDomainAssertions: opts.timeDomainAssertions } : {}),
  });
  // #1846: compare only after built-in and deployment contributions share one registry. Warn only;
  // the same findings feed the console read, and the declarations below feed the session resolver.
  const menuPermissionFindings = undeclaredMenuPermissions(opts.menuRequirements ?? [], menuRegistry.permissions.map(row => row.permission));
  for (const line of undeclaredMenuPermissionLines(menuPermissionFindings)) app.log.warn(line);
  await app.register(platformPortRoutes, {
    ...scopeDeps,
    prefix: PLATFORM_PORT_PREFIX,
    permissions: platformPermissions,
    ...(menuPermissionFindings.length ? { undeclaredMenuPermissions: menuPermissionFindings } : {}),
    sessionService,
    checkService,
    workspaceId,
    db: dbHandle.db,
    entityReadProviders: buildEntityReadProviders({
      vocReadService,
      findingsService,
      tasksService,
    }),
  });
  // The menu permissions the modules declared are what this server's bootstrap, session-state and access directory resolve (#1667).
  // Every one must name a capability of this server's registry (ADR-0157): a judgment never meets an unregistered name.
  for (const declaration of menuRegistry.permissions) {
    if (!capabilities.has(declaration.capability)) {
      throw new Error(`menu permission ${declaration.permission}: capability ${declaration.capability} is not in this server's registry`);
    }
  }
  platformPermissions.use(menuRegistry.permissions);
  {
    // ADR-0157 decisions 7, 8, 10: on every boot, mirror the declared rows for the audit projection (one transaction),
    // then log the counts. A bundle without the `capabilities` field, or no bundle at all, is the empty registry: the
    // table is emptied and the rows still naming retired declarations are counted. Never a boot failure for those rows.
    await syncDeclaredCapabilities(dbHandle.db, capabilities);
    const declared = capabilities.declaredList();
    app.log.info({ declared: declared.length, relaxed: declared.filter(relaxesDefaults).length }, 'Declared capabilities');
    const undeclared = await countUndeclaredPermissionRows(dbHandle.db, capabilities);
    const tokens = await apiTokenService.countUndeclaredScopeTokens();
    if (undeclared.grants + undeclared.denies + undeclared.requests + tokens > 0) {
      app.log.warn({ ...undeclared, tokens }, 'Permission rows name capabilities the bundle no longer declares');
    }
  }
  // The dispatch identity token's `sv` claim must equal the `/bootstrap` `sessionVersion` (#1729 h):
  // one snapshot factory (platform-port/session-snapshot.ts) feeds both hashes.
  const buildMenuSession = createSessionState({ permissions: platformPermissions, checkService, ...scopeDeps, scopeWarning: () => app.log.warn('Scope resolution failed') });
  const menuSessionVersionOf = async (loaded: LoadedSession, reads?: RequestReads) => (await buildMenuSession(loaded, reads)).version;
  await mountRoutePlugins('before-menu-dispatch');
  await app.register(menuQueryRoutes, {
    prefix: MENU_QUERY_PREFIX,
    sessionService,
    checkService,
    workspaceId,
    db: dbHandle.db,
    registry: menuRegistry,
    sessionVersionOf: menuSessionVersionOf,
    requestReadsFor: actor => createRequestReads(checkService, actor, menuRegistry.permissions, scopeResolver),
  });
  await app.register(menuActionRoutes, {
    prefix: MENU_ACTION_PREFIX,
    sessionService,
    workspaceId,
    db: dbHandle.db,
    registry: menuRegistry,
    sessionVersionOf: menuSessionVersionOf,
    tokenIsActive: apiTokenService.isActive,
  });
  await mountRoutePlugins('after-menu-dispatch');
  await app.register(navRoutes, {
    sessionService,
    navCountsService,
    navResolveService,
    workspaceId,
    rateLimitConfig: { read: app.rateLimitConfig.read },
  });
  const dashboardService = createDashboardService({
    ...(opts.recoveryClock ? { recoveryClock: opts.recoveryClock } : {}),
    recoveryReaders: {
      vocRecoveryProjection,
      vocRecoveryRepairScope,
      findingRecoveryProjection,
      findingRecoveryRepairScope,
      taskRecoveryProjection,
      permissionRecoveryProjection,
      surveyRecoveryProjection,
      readTaskRecoveryVocs,
    },
    db: dbHandle.db,
    checkService,
    requestService,
    vocReadService,
  });
  await app.register(dashboardRoutes, {
    sessionService,
    dashboardService,
    workspaceId,
    rateLimitConfig: { read: app.rateLimitConfig.read, mutation: app.rateLimitConfig.mutation },
  });
  await app.register(notificationRoutes, {
    sessionService,
    notificationService,
    workspaceId,
    rateLimitConfig: {
      read: app.rateLimitConfig.read,
      notificationState: app.rateLimitConfig.notificationState,
    },
  });

  // #143 actor-private persisted list filters. This is intentionally a root
  // prefix (rather than /nav) because it is a CRUD resource, not navigation's
  // read-only badge aggregation.
  const savedViewsService = createSavedViewsService({ db: dbHandle.db });
  await app.register(savedViewsRoutes, {
    sessionService,
    savedViewsService,
    workspaceId,
    rateLimitConfig: { mutation: app.rateLimitConfig.mutation, read: app.rateLimitConfig.read },
  });

  const vocRecommendationsService = createVocRecommendationsService({
    db: dbHandle.db,
    auditService,
    embeddingVersion: config.EMBEDDING_VERSION,
    embeddingEnabled: isEmbeddingEnabled(config),
    createClustersService: (db) =>
      createVocClustersService({
        recoveryRecorder,
        db,
        auditService,
        checkService,
        idempotencyService,
        postPublicUpdate: conversationService.postPublicUpdate,
      }),
  });
  await app.register(vocRecommendationsRoutes, {
    sessionService,
    vocRecommendationsService,
    workspaceId,
    rateLimitConfig: { mutation: app.rateLimitConfig.mutation, read: app.rateLimitConfig.read },
  });
  const clusterSuggestionsService = createVocClusterSuggestionsService({
    db: dbHandle.db,
    auditService,
    checkService,
    idempotencyService,
    embeddingVersion: config.EMBEDDING_VERSION,
    embeddingEnabled: isEmbeddingEnabled(config),
    embeddingIdentity: embeddingProvider.identity(),
    ...(opts.suggestionPageSize !== undefined
      ? { suggestionPageSize: opts.suggestionPageSize }
      : {}),
    ...(opts.suggestionReadScanCeiling !== undefined
      ? { suggestionReadScanCeiling: opts.suggestionReadScanCeiling }
      : {}),
    createClustersService: (db) =>
      createVocClustersService({
        db,
        auditService,
        checkService,
        idempotencyService,
        recoveryRecorder,
        postPublicUpdate: conversationService.postPublicUpdate,
      }),
  });
  await app.register(vocClusterSuggestionsRoutes, {
    service: clusterSuggestionsService,
    sessionService,
    workspaceId,
    rateLimitConfig: { mutation: app.rateLimitConfig.mutation, read: app.rateLimitConfig.read },
  });
  const preSubmitVocPeersService = createPreSubmitVocPeersService({ db: dbHandle.db });
  await app.register(similarityPreviewRoutes, {
    sessionService,
    workspaceId,
    rateLimitConfig: app.rateLimitConfig.similarityPreview,
    readRateLimitConfig: app.rateLimitConfig.read,
    service: createSimilarityPreviewService({
      db: dbHandle.db,
      config,
      provider: embeddingProvider,
      log: toJobLog(app.log),
      ...(opts.similarityPreviewDeadlineMs !== undefined
        ? { deadlineMs: opts.similarityPreviewDeadlineMs }
        : {}),
      ...(opts.similarityPreviewClock ? { clock: opts.similarityPreviewClock } : {}),
    }),
  });

  await app.register(preSubmitVocPeersRoutes, {
    sessionService,
    preSubmitVocPeersService,
    workspaceId,
    rateLimitConfig: { read: app.rateLimitConfig.read },
  });

  // ── VOC module — Slice 3 issue #13 / #14 / #15 / #16 ──────────────────────
  await app.register(vocRoutes, {
    sessionService,
    vocService,
    vocReadService,
    vocPublicReadService,
    findingsService,
    taskRequestsService,
    conversationService,
    publicUpdateReviewCandidateService,
    workspaceId,
    rateLimitConfig: {
      mutation: app.rateLimitConfig.mutation,
      read: app.rateLimitConfig.read,
      triage: app.rateLimitConfig.triage,
      reporterEdit: app.rateLimitConfig.reporterEdit,
    },
  });

  // ── Attachments module — Slice 3 #22 / PLAN-22 C3a + C3b ────────────────
  // `attachmentsStorage` is resolved once above the health probes.
  const previewSigningKey = previewResumeSigningKey(config);
  if (!previewSigningKey) {
    app.log.info('ATTACHMENT_PREVIEW_RESUME_KEY is unset: text-preview resume tokens use a per-process key, so a token from another instance or before a restart reads from the start');
  }
  const attachmentsService = createAttachmentsService({
    storage: attachmentsStorage,
    auditService,
    db: dbHandle.db,
    transactionUntil: signal => transactionUntil(dbHandle.pool, signal),
    idempotencyService,
    vocReadService,
    ...(previewSigningKey ? { previewSigningKey } : {}),
    vocPublicAttachmentReader: vocPublicReadService,
    // Parent kinds other than `voc` (#1451); a linked row whose kind is not listed here is denied.
    parents: attachmentParents,
    log: toJobLog(app.log),
  });
  // One admission for both upload routes: they buffer into the same memory budget (ATTACHMENT_UPLOAD_CONCURRENCY).
  const uploadAdmission = createUploadAdmission(config.ATTACHMENT_UPLOAD_CONCURRENCY);
  await app.register(attachmentsRoutes, {
    sessionService,
    attachmentsService,
    workspaceId,
    uploadAdmission,
    rateLimitConfig: {
      attachmentMutation: app.rateLimitConfig.attachmentMutation,
    },
  });
  // The generic upload of the platform port (#1741): registered here, after the attachments service exists.
  await app.register(platformFilesRoutes, {
    prefix: PLATFORM_PORT_PREFIX,
    sessionService,
    checkService,
    attachmentsService,
    ...(receivedLogUploadPermission === undefined ? {} : {
      canUploadLogArchive: actor => platformPermissions.holds(checkService, actor, receivedLogUploadPermission),
    }),
    uploadAdmission,
    workspaceId,
    rateLimitConfig: {
      attachmentMutation: app.rateLimitConfig.attachmentMutation,
      receivedLogUpload: app.rateLimitConfig.receivedLogUpload,
    },
  });

  // When `loggerInstance` is supplied, Fastify types the instance with the
  // concrete pino `Logger`; TS cannot prove it satisfies the default
  // FastifyBaseLogger-typed `FastifyInstance` contract, but at runtime the
  // pino logger IS a superset of that contract — hence the unknown cast.
  return app as unknown as FastifyInstance;
}
