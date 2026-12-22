// The Reference product's contributions to the server and runner (#4466 slice 3-2), one export per seam: VOC, VOC
// clusters, Findings, Surveys, Task Requests, Tasks, Milestones, navigation, dashboard and saved views. Only the shipped
// assembly (`../server.ts`, `../entrypoints/run-server.ts`) imports this file.
//
// Each seam gets the core's objects when its consumer is built, so a service two seams need is built once per seam, from
// the one function below. Those services hold nothing but their dependencies: no cache, timer or connection.

import pg from 'pg';

import type { AppConfig } from '../config.js';
import { attachPoolErrorListener } from '../db/client.js';
import { toJobLog } from '../lib/job-log.js';
import { createSensitiveActorRateLimit } from '../lib/rate-limit-pg-store.js';
import { CORE_AUDIT_EVENTS, createAuditService, joinAuditEvents } from '../modules/core/audit/index.js';
import { createDashboardService, dashboardRoutes } from '../modules/dashboard/index.js';
import { RECOVERY_RECONCILE_QUEUE, registerDashboardJobs } from '../modules/dashboard/jobs/index.js';
import { createOwnerRecoveryRecorder } from '../modules/dashboard/truth.js';
import type { EntityLinkProvider } from '../modules/entity-links/provider-types.js';
import { FINDING_AUDIT_EVENTS } from '../modules/findings/audit-events.js';
import { findingEntityLinkProvider } from '../modules/findings/entity-link-provider.js';
import { createFindingEntityReadProvider } from '../modules/findings/entity-read-provider.js';
import {
  createFindingsService,
  findingRecoveryProjection,
  findingRecoveryRepairScope,
  findingsRoutes,
} from '../modules/findings/index.js';
import { MILESTONE_AUDIT_EVENTS } from '../modules/milestones/audit-events.js';
import { createMilestonesService, milestonesRoutes } from '../modules/milestones/index.js';
import {
  type NavCountsService,
  type NavResolveService,
  createNavCountsService,
  createNavResolveService,
  navRoutes,
} from '../modules/nav/index.js';
import { permissionRecoveryProjection } from '../modules/permissions/index.js';
import type { PermissionSourceSummaryProvider } from '../modules/permissions/source-summary-provider.js';
import { createSavedViewsService, savedViewsRoutes } from '../modules/saved-views/index.js';
import { SURVEY_AUDIT_EVENTS } from '../modules/surveys/audit-events.js';
import { surveyEntityLinkProvider } from '../modules/surveys/entity-link-provider.js';
import { createSurveysService, surveyRecoveryProjection, surveysRoutes } from '../modules/surveys/index.js';
import { createOutcomeRecoveryRecorder } from '../modules/surveys/recovery-presentation.js';
import { TASK_REQUEST_AUDIT_EVENTS } from '../modules/task-requests/audit-events.js';
import { taskRequestEntityLinkProvider } from '../modules/task-requests/entity-link-provider.js';
import { createTaskRequestsService, taskRequestsRoutes } from '../modules/task-requests/index.js';
import { TASK_AUDIT_EVENTS } from '../modules/tasks/audit-events.js';
import { taskEntityLinkProvider } from '../modules/tasks/entity-link-provider.js';
import { createTaskEntityReadProvider } from '../modules/tasks/entity-read-provider.js';
import { createTasksService, taskRecoveryProjection, tasksRoutes } from '../modules/tasks/index.js';
import { taskSourceSummaryProvider } from '../modules/tasks/permission-source-projection.js';
import { VOC_CLUSTER_AUDIT_EVENTS } from '../modules/voc-clusters/audit-events.js';
import { vocClusterEntityLinkProvider } from '../modules/voc-clusters/entity-link-provider.js';
import { createVocClustersService, vocClustersRoutes } from '../modules/voc-clusters/index.js';
import { VOC_AUDIT_EVENTS } from '../modules/voc/audit-events.js';
import { vocClusterSuggestionsRoutes } from '../modules/voc/cluster-suggestions/routes.js';
import { createVocClusterSuggestionsService } from '../modules/voc/cluster-suggestions/service.js';
import { createEmbeddingProvider, isEmbeddingEnabled } from '../modules/voc/embedding/factory.js';
import type { EmbeddingProvider } from '../modules/voc/embedding/port.js';
import { vocEntityLinkProvider } from '../modules/voc/entity-link-provider.js';
import { createVocEntityReadProvider } from '../modules/voc/entity-read-provider.js';
import {
  VOC_JOB_QUEUES,
  createConversationService,
  createPublicUpdateReviewCandidateService,
  createVocEmbeddingEnqueuer,
  createVocPublicReadService,
  createVocReadService,
  createVocRecommendationsService,
  createVocService,
  readTaskRecoveryVocs,
  registerVocJobs,
  vocRecommendationsRoutes,
  vocRecoveryProjection,
  vocRecoveryRepairScope,
  vocRoutes,
} from '../modules/voc/index.js';
import { vocSourceSummaryProvider } from '../modules/voc/permission-source-projection.js';
import { createPreSubmitVocPeersService, preSubmitVocPeersRoutes } from '../modules/voc/pre-submit-peers/index.js';
import { createPublicUpdateReviewCandidatesService } from '../modules/voc/public-update-review-candidates/service.js';
import { similarityPreviewRoutes } from '../modules/voc/similarity-preview/routes.js';
import { createSimilarityPreviewService } from '../modules/voc/similarity-preview/service.js';
import { getResolvedWorkspaceSettings } from '../modules/workspace-settings/index.js';
import type {
  EntityReadProviderContribution,
  JobRegistrarContribution,
  LaterRoutes,
  NotificationSubjectContribution,
  ProductServiceDeps,
  RoutePluginContribution,
  RoutePluginDeps,
  VocAttachmentReaders,
} from './contributions.js';
import type { CoreFastifyInstance } from './core-transport.js';

/** Single-valued Reference ports, handed on as they are. */
export { createTaskAssigneeCandidatesReader as referenceTaskAssigneesReader } from '../modules/tasks/index.js';
export { reconcileFindingExecution } from '../modules/findings/index.js';
export { vocFollowUpReader } from '../modules/voc/follow-up-reader.js';

/** Reference options of the shipped server. */
export interface ReferenceServerOptions {
  config: AppConfig;
  /** The runner passes the provider its jobs use, so one process holds one. Absent = built from `config`. */
  embeddingProvider?: EmbeddingProvider;
  similarityPreviewDeadlineMs?: number;
  suggestionPageSize?: number;
  suggestionReadScanCeiling?: number;
  similarityPreviewClock?: () => Date;
  recoveryClock?: () => Date;
  /** Route-test seam; production constructs the navigation read model below. */
  navCountsService?: NavCountsService;
  /** Route-test seam; production constructs the navigation resolve service below. */
  navResolveService?: NavResolveService;
}

export const referenceRecoveryRecorder = createOwnerRecoveryRecorder();

export const referenceAuditEvents = [
  VOC_AUDIT_EVENTS,
  VOC_CLUSTER_AUDIT_EVENTS,
  FINDING_AUDIT_EVENTS,
  SURVEY_AUDIT_EVENTS,
  TASK_REQUEST_AUDIT_EVENTS,
  TASK_AUDIT_EVENTS,
  MILESTONE_AUDIT_EVENTS,
] as const;

// With the core's events: a product write that also makes an entity link records `entity_link.*` itself.
const auditService = createAuditService(joinAuditEvents(CORE_AUDIT_EVENTS, ...referenceAuditEvents));

const vocReadServiceOf = ({ db, checkService, entityLinks }: ProductServiceDeps) =>
  createVocReadService({ db, checkService, entityLinksService: entityLinks });

// ADR-0110 decision 3: the public part of a VOC; its own rule, never the FO ADR-0031 one.
const vocPublicReadServiceOf = ({ db }: ProductServiceDeps) => createVocPublicReadService({ db });

const findingsServiceOf = ({ db, checkService, idempotencyService, entityLinks }: ProductServiceDeps) =>
  createFindingsService({
    outcomeRecoveryRecorder: createOutcomeRecoveryRecorder(),
    recoveryRecorder: referenceRecoveryRecorder,
    db,
    auditService,
    checkService,
    idempotencyService,
    entityLinksService: entityLinks,
  });

// #378: Task detail resolves its source VOC's visibility through the canonical VOC read-authority path.
const tasksServiceOf = (deps: ProductServiceDeps) =>
  createTasksService({
    recoveryRecorder: referenceRecoveryRecorder,
    db: deps.db,
    auditService,
    checkService: deps.checkService,
    idempotencyService: deps.idempotencyService,
    vocReadService: vocReadServiceOf(deps),
    notify: deps.notify,
    ...(deps.boss ? { boss: deps.boss } : {}),
  });

const conversationServiceOf = (deps: ProductServiceDeps) =>
  createConversationService({
    recoveryRecorder: referenceRecoveryRecorder,
    db: deps.db,
    auditService,
    checkService: deps.checkService,
    idempotencyService: deps.idempotencyService,
    notify: deps.notify,
    vocReadService: vocReadServiceOf(deps),
  });

const publicUpdateReviewCandidateServiceOf = (deps: ProductServiceDeps) =>
  createPublicUpdateReviewCandidateService({
    db: deps.db,
    auditService,
    checkService: deps.checkService,
    conversationService: conversationServiceOf(deps),
    vocReadService: vocReadServiceOf(deps),
  });

export const referenceVocAttachmentReaders = (deps: ProductServiceDeps): VocAttachmentReaders => ({
  entitlement: vocReadServiceOf(deps),
  publicRead: vocPublicReadServiceOf(deps),
});

export const referenceEntityLinkProviders: readonly EntityLinkProvider[] = [
  vocEntityLinkProvider,
  surveyEntityLinkProvider,
  findingEntityLinkProvider,
  vocClusterEntityLinkProvider,
  taskRequestEntityLinkProvider,
  taskEntityLinkProvider,
];

export const referenceEntityReadProviders: readonly EntityReadProviderContribution[] = [
  { type: 'voc', create: (deps) => createVocEntityReadProvider(vocReadServiceOf(deps)) },
  { type: 'finding', create: (deps) => createFindingEntityReadProvider(findingsServiceOf(deps)) },
  { type: 'task', create: (deps) => createTaskEntityReadProvider(tasksServiceOf(deps)) },
];

export const referencePermissionSourceSummaries: readonly PermissionSourceSummaryProvider[] = [
  taskSourceSummaryProvider,
  vocSourceSummaryProvider,
];

export const referenceNotificationSubjects: readonly NotificationSubjectContribution[] = [
  {
    subjectType: 'voc',
    create: (deps) => {
      const vocReadService = vocReadServiceOf(deps);
      return async (actor, vocId) => {
        const reference = await vocReadService.resolveVocReference({ actor, vocId });
        return reference.visibility_state === 'allowed'
          ? { displayId: reference.display_id, title: reference.title }
          : null;
      };
    },
  },
  {
    subjectType: 'task',
    create: ({ entityLinks }) => async (actor, id) => {
      const summary = await entityLinks.resolveReadableEndpointSummary({ actor, endpoint: { type: 'task', id } });
      return summary?.type === 'task' ? { displayId: summary.display_id, title: summary.title } : null;
    },
  },
  {
    subjectType: 'task_request',
    create: ({ entityLinks }) => async (actor, id) => {
      const summary = await entityLinks.resolveReadableEndpointSummary({ actor, endpoint: { type: 'task_request', id } });
      if (summary?.type !== 'task_request') return null;
      const title = summary.requested_outcome.trim() || summary.evidence_summary.trim();
      return { displayId: summary.display_id, title };
    },
  },
  {
    subjectType: 'public_update_review_candidate',
    create: (deps) => {
      const candidates = publicUpdateReviewCandidateServiceOf(deps);
      return async (actor, id) => {
        const reference = await candidates.resolveNotificationReference(actor, id);
        return reference?.visibility_state === 'allowed'
          ? { displayId: reference.display_id, title: reference.title }
          : null;
      };
    },
  },
];

/** One plugin, so the services its routes share are built once. Its routes keep three places among the core's. */
export function referenceRoutePlugins(opts: ReferenceServerOptions): readonly RoutePluginContribution[] {
  return [
    {
      key: 'reference',
      mount: 'after-entity-links',
      register: (app, deps) => registerReferenceRoutes(app, deps, opts),
    },
  ];
}

async function registerReferenceRoutes(
  app: CoreFastifyInstance,
  deps: RoutePluginDeps,
  opts: ReferenceServerOptions,
): Promise<LaterRoutes> {
  const { config } = opts;
  const { db, checkService, idempotencyService, notify, boss, sessionService, workspaceId } = deps;
  const { mutation, read, triage, reporterEdit, similarityPreview } = deps.rateLimitConfig;
  const recoveryRecorder = referenceRecoveryRecorder;
  const embeddingProvider = opts.embeddingProvider ?? createEmbeddingProvider(config);
  const embeddingVersion = config.EMBEDDING_VERSION;
  const embeddingEnabled = isEmbeddingEnabled(config);

  // ── Findings module — Slice 5 issue #122 ─────────────────────────────────
  const findingsService = findingsServiceOf(deps);
  await app.register(findingsRoutes, { sessionService, findingsService, workspaceId, rateLimitConfig: { mutation, read } });

  const surveysService = createSurveysService({
    ...(opts.recoveryClock ? { recoveryClock: opts.recoveryClock } : {}),
    recoveryRecorder,
    db,
    auditService,
    checkService,
    idempotencyService,
    entityLinksService: deps.entityLinks,
    resolveWorkspaceSettings: getResolvedWorkspaceSettings,
  });
  await app.register(surveysRoutes, {
    sessionService,
    surveysService,
    findingsService,
    workspaceId,
    rateLimitConfig: { mutation, read },
  });

  // ── Task Requests module — Slice 6 issue #132 ─────────────────────────────
  // The independent increment runs while the command holds a transaction
  // connection. A separate bounded pool prevents command-pool starvation.
  // `pool.options` carries the runtime time budgets (statement/lock/idle-tx
  // timeouts), so this pool inherits them; only size and acquire timeout differ.
  const selfApprovalPool = new pg.Pool({
    ...deps.pool.options,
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
    db,
    auditService,
    checkService,
    idempotencyService,
    notify,
  });
  await app.register(taskRequestsRoutes, {
    sessionService,
    taskRequestsService,
    workspaceId,
    rateLimitConfig: { mutation, read },
  });

  // ── Tasks module — Slice 6 issue #134 ────────────────────────────────────
  const vocReadService = vocReadServiceOf(deps);
  const tasksService = tasksServiceOf(deps);
  await app.register(tasksRoutes, { sessionService, tasksService, workspaceId, rateLimitConfig: { mutation, read } });

  // ── Milestones module — #514 ─────────────────────────────────────────────
  await app.register(milestonesRoutes, {
    sessionService,
    milestonesService: createMilestonesService({ db, auditService, checkService, idempotencyService }),
    workspaceId,
    rateLimitConfig: { mutation, read },
  });

  // ── VOC Cluster module — Slice 5 issue #126 ───────────────────────────────
  // Cluster candidate apply delegates each selected VOC to the canonical per-VOC conversation command.
  const conversationService = conversationServiceOf(deps);
  const createClustersService = (clusterDb: typeof db) =>
    createVocClustersService({
      recoveryRecorder,
      db: clusterDb,
      auditService,
      checkService,
      idempotencyService,
      postPublicUpdate: conversationService.postPublicUpdate,
    });
  const vocClustersService = createClustersService(db);
  await app.register(vocClustersRoutes, {
    sessionService,
    vocClustersService,
    taskRequestsService,
    workspaceId,
    rateLimitConfig: { mutation, read },
  });

  return {
    'after-menu-dispatch': async () => {
      await app.register(navRoutes, {
        sessionService,
        navCountsService:
          opts.navCountsService ??
          createNavCountsService({ checkService, vocReadService, findingsService, surveysService, vocClustersService }),
        navResolveService:
          opts.navResolveService ??
          createNavResolveService({ vocReadService, findingsService, tasksService, taskRequestsService }),
        workspaceId,
        rateLimitConfig: { read },
      });

      await app.register(dashboardRoutes, {
        sessionService,
        dashboardService: createDashboardService({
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
          db,
          checkService,
          requestService: deps.permissionRequests,
          vocReadService,
        }),
        workspaceId,
        rateLimitConfig: { read, mutation },
      });
    },
    'after-notifications': async () => {
      // #143 actor-private persisted list filters. This is intentionally a root
      // prefix (rather than /nav) because it is a CRUD resource, not navigation's
      // read-only badge aggregation.
      await app.register(savedViewsRoutes, {
        sessionService,
        savedViewsService: createSavedViewsService({ db }),
        workspaceId,
        rateLimitConfig: { mutation, read },
      });

      await app.register(vocRecommendationsRoutes, {
        sessionService,
        vocRecommendationsService: createVocRecommendationsService({
          db,
          auditService,
          embeddingVersion,
          embeddingEnabled,
          createClustersService,
        }),
        workspaceId,
        rateLimitConfig: { mutation, read },
      });
      await app.register(vocClusterSuggestionsRoutes, {
        service: createVocClusterSuggestionsService({
          db,
          auditService,
          checkService,
          idempotencyService,
          embeddingVersion,
          embeddingEnabled,
          embeddingIdentity: embeddingProvider.identity(),
          ...(opts.suggestionPageSize !== undefined ? { suggestionPageSize: opts.suggestionPageSize } : {}),
          ...(opts.suggestionReadScanCeiling !== undefined
            ? { suggestionReadScanCeiling: opts.suggestionReadScanCeiling }
            : {}),
          createClustersService,
        }),
        sessionService,
        workspaceId,
        rateLimitConfig: { mutation, read },
      });
      await app.register(similarityPreviewRoutes, {
        sessionService,
        workspaceId,
        rateLimitConfig: similarityPreview,
        readRateLimitConfig: read,
        service: createSimilarityPreviewService({
          db,
          config,
          provider: embeddingProvider,
          log: toJobLog(app.log),
          ...(opts.similarityPreviewDeadlineMs !== undefined ? { deadlineMs: opts.similarityPreviewDeadlineMs } : {}),
          ...(opts.similarityPreviewClock ? { clock: opts.similarityPreviewClock } : {}),
        }),
      });

      await app.register(preSubmitVocPeersRoutes, {
        sessionService,
        preSubmitVocPeersService: createPreSubmitVocPeersService({ db }),
        workspaceId,
        rateLimitConfig: { read },
      });

      // ── VOC module — Slice 3 issue #13 / #14 / #15 / #16 ──────────────────────
      await app.register(vocRoutes, {
        sessionService,
        vocService: createVocService({
          recoveryRecorder,
          db,
          auditService,
          checkService,
          idempotencyService,
          notify,
          vocReadService,
          // #168 (FO ADR-0034 D6). Disabled provider → the enqueuer is a no-op, so a
          // key-less environment creates no embedding jobs at all.
          embeddingEnqueuer: createVocEmbeddingEnqueuer({
            ...(boss ? { boss } : {}),
            embeddingEnabled,
            log: { error: (msg, meta) => app.log.error(meta ?? {}, msg) },
          }),
        }),
        vocReadService,
        vocPublicReadService: vocPublicReadServiceOf(deps),
        findingsService,
        taskRequestsService,
        conversationService,
        publicUpdateReviewCandidateService: publicUpdateReviewCandidateServiceOf(deps),
        workspaceId,
        rateLimitConfig: { mutation, read, triage, reporterEdit },
      });
    },
  };
}

/** `embeddingProvider` is the one the server's routes use. */
export function referenceJobRegistrars({
  config,
  embeddingProvider,
}: {
  config: AppConfig;
  embeddingProvider: EmbeddingProvider;
}): readonly JobRegistrarContribution[] {
  return [
    {
      queues: [RECOVERY_RECONCILE_QUEUE],
      position: 'before-core-jobs',
      register: ({ boss, db, workspaceId, log }) => registerDashboardJobs(boss, { db, workspaceId, log }),
    },
    {
      // #168 (FO ADR-0034 D6). The VOC registrar runs even when the provider is disabled:
      // the backfill cron row must exist so enabling a provider is a config change, not
      // a queue-registration change. Both handlers no-op while disabled.
      queues: VOC_JOB_QUEUES,
      position: 'after-core-jobs',
      register: ({ boss, db, notify, log }) =>
        registerVocJobs(boss, {
          db,
          provider: embeddingProvider,
          embeddingVersion: config.EMBEDDING_VERSION,
          embeddingEnabled: isEmbeddingEnabled(config),
          publicUpdateReviewCandidatesService: createPublicUpdateReviewCandidatesService({
            db,
            auditService,
            notify,
          }),
          log,
        }),
    },
  ];
}
