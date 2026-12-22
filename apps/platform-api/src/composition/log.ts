// The Log product's contributions to the server and runner (#4466 slice 2a), one export per seam. Only the shipped
// assembly (`../server.ts`, `../entrypoints/run-server.ts`, `../menu-contributions.ts`) imports this file.

import { attachPoolErrorListener } from '../db/client.js';
import { createAuditService } from '../modules/core/audit/index.js';
import type { EntityLinkProvider } from '../modules/entity-links/provider-types.js';
import { IMPROVEMENT_AUDIT_EVENTS } from '../modules/improvement-items/audit-events.js';
import { IMPROVEMENT_STATUS_LABELS, getItemReference, improvementItemsContribution } from '../modules/improvement-items/index.js';
import { LOG_DATASETS_AUDIT_EVENTS } from '../modules/log-datasets/audit-events.js';
import { type DatasetSourceRead, logDatasetsContribution } from '../modules/log-datasets/index.js';
import { LOG_EXPLORER_AUDIT_EVENTS } from '../modules/log-explorer/audit-events.js';
import {
  type LogExplorerExportDeps,
  type LogExplorerReadDeps,
  type SourceOwnerAccess,
  type SourceReadPort,
  type UsageStore,
  LOG_EXPLORER_ROUTE_PREFIX,
  denyAllSourceOwners,
  guardSourceReadPort,
  investigationContribution,
  logExplorerContribution,
  logExplorerExportRoutes,
} from '../modules/log-explorer/index.js';
import { LOG_KNOWLEDGE_AUDIT_EVENTS } from '../modules/log-knowledge/audit-events.js';
import {
  type ImportApplyHooks,
  IMPORT_APPLY_BUDGET_MS,
  LOG_KNOWLEDGE_ROUTE_PREFIX,
  SEARCH_BACKFILL_QUEUE,
  SEARCH_DRAIN_QUEUE,
  createApplyRunnerPool,
  draftEvidenceIntake,
  importRoutes,
  knowledgeItemAttachmentParent,
  knowledgeLookup,
  logKnowledgeContribution,
  registerSearchIndexJobs,
} from '../modules/log-knowledge/index.js';
import { LOG_LIFECYCLE_AUDIT_EVENTS } from '../modules/log-lifecycle/audit-events.js';
import { validationRoundEntityLinkProvider } from '../modules/log-lifecycle/entity-link-provider.js';
import {
  EXCERPT_PURGE_QUEUE,
  LIFECYCLE_ROUND_MENU_PERMISSION,
  VALIDATION_QUEUE_ROUTE_PREFIX,
  createQueueService,
  createVfFollowupWorkerService,
  createVfReviewSnapshotService,
  createWorkerRoundLogReader,
  issueAttachmentParent,
  lifecycleEvidenceRead,
  lifecycleRoundRead,
  lifecycleSuiteRequests,
  lifecycleSuiteResults,
  logLifecycleContribution,
  projectAttachmentParent,
  registerExcerptPurge,
  roundAttachmentParent,
  roundEvidenceRefIntake,
  roundLogAttachmentParent,
  workerRoutes,
} from '../modules/log-lifecycle/index.js';
import { LOG_RULES_AUDIT_EVENTS } from '../modules/log-rules/audit-events.js';
import { catalogReportRoutes, createRuleCoveragePort, logRulesContribution } from '../modules/log-rules/index.js';
import type { MenuDispatchContribution } from '../modules/menu-dispatch/index.js';
import { holdsPlatformPermission } from '../modules/platform-port/permissions.js';
import type {
  AttachmentParentContribution,
  JobRegistrarContribution,
  MenuContributionDeps,
  NotificationSubjectContribution,
  RoutePluginContribution,
} from './contributions.js';

/** Log options of the shipped server. */
export interface LogServerOptions {
  /** Clock of the validation queue's run-window judgment (#1445 d); leases use the database clock. Tests inject it. */
  validationQueueClock?: () => Date;
  /**
   * Log explorer Source seams (#1469). Production defaults to neither; an explicit Source provider configuration enables the adapter. Without it every read answers
   * `source_absent` (`source_not_connected`) and no Source owner is granted. The dev/test assembly injects the synthetic adapter
   * (`test-support/log-explorer-dev-assembly.ts`); the production graph check keeps it out of the production entry.
   */
  logExplorer?: {
    sourceReadPort?: SourceReadPort;
    sourceOwnerAccess?: SourceOwnerAccess;
    cursorKey?: Buffer;
    clock?: () => Date;
    /** Test seams of the token budget and the export stream (#1472): counters, chunk size, a hook before each chunk, the export time cap. */
    usage?: UsageStore;
    exportChunkBytes?: number;
    beforeExportChunk?: LogExplorerExportDeps['beforeExportChunk'];
    exportTotalMs?: number;
    /** Test seam of the evidence handoff (#1474): a shorter wall-clock cap of its Source checks. */
    handoffSourceTotalMs?: number;
  };
  /** Test seam of the log test datasets (#1477): the Source read port that settles file availability. Production injects none until a real adapter exists, so availability is `unverified`. */
  logDatasets?: { sourceRead?: DatasetSourceRead; sourceOwnerAccess?: SourceOwnerAccess };
  /** Test seam of the catalog import apply (#1195 b): a shorter time budget and failure/barrier hooks. */
  logKnowledgeImport?: { applyBudgetMs?: number; hooks?: ImportApplyHooks & { afterApply?(): Promise<void> } };
}

export const logAuditEvents = [
  LOG_KNOWLEDGE_AUDIT_EVENTS,
  IMPROVEMENT_AUDIT_EVENTS,
  LOG_LIFECYCLE_AUDIT_EVENTS,
  LOG_EXPLORER_AUDIT_EVENTS,
  LOG_RULES_AUDIT_EVENTS,
  LOG_DATASETS_AUDIT_EVENTS,
] as const;

function logExplorerReadDeps(
  { logExplorer }: LogServerOptions,
  { db, checkService }: Pick<MenuContributionDeps, 'db' | 'checkService'>,
) {
  return {
    db,
    checkService,
    audit: createAuditService(LOG_EXPLORER_AUDIT_EVENTS),
    clock: logExplorer?.clock ?? (() => new Date()),
    sourceReadPort: logExplorer?.sourceReadPort ?? null,
    sourceOwnerAccess: logExplorer?.sourceOwnerAccess ?? denyAllSourceOwners,
    lifecycleEvidence: lifecycleEvidenceRead,
    lifecycleRead: lifecycleRoundRead,
    ...(logExplorer?.cursorKey ? { cursorKey: logExplorer.cursorKey } : {}),
    ...(logExplorer?.usage ? { usage: logExplorer.usage } : {}),
  } satisfies LogExplorerReadDeps;
}

export function logRoutePlugins(opts: LogServerOptions): readonly RoutePluginContribution[] {
  const { logExplorer, logKnowledgeImport, validationQueueClock } = opts;
  return [
    {
      // Log rules (#1491): the token-submitted rule catalog report (design log-rules §5.1, ADR-0122).
      key: 'log-rules.catalog-report',
      mount: 'after-api-tokens',
      register: async (app, deps) => {
        await app.register(catalogReportRoutes, {
          db: deps.db,
          checkService: deps.checkService,
          auditService: createAuditService(LOG_RULES_AUDIT_EVENTS),
          tokenIsActive: deps.tokenIsActive,
          sessionService: deps.sessionService,
          workspaceId: deps.workspaceId,
          rateLimitConfig: { mutation: deps.rateLimitConfig.mutation },
        });
      },
    },
    {
      // The export (#1472) is a streamed download, which the JSON menu envelope cannot carry: its own REST route, session or token.
      key: 'log-explorer.export',
      mount: 'before-menu-dispatch',
      register: async (app, deps) => {
        const readDeps = logExplorerReadDeps(opts, deps);
        await app.register(logExplorerExportRoutes, {
          prefix: LOG_EXPLORER_ROUTE_PREFIX,
          deps: {
            ...readDeps,
            tokenActive: (tokenId) => deps.tokenIsActive(tokenId),
            ...(logExplorer?.exportChunkBytes !== undefined ? { exportChunkBytes: logExplorer.exportChunkBytes } : {}),
            ...(logExplorer?.beforeExportChunk ? { beforeExportChunk: logExplorer.beforeExportChunk } : {}),
            ...(logExplorer?.exportTotalMs !== undefined ? { exportTotalMs: logExplorer.exportTotalMs } : {}),
          },
          port: readDeps.sourceReadPort ? guardSourceReadPort(readDeps.sourceReadPort) : null,
          sessionService: deps.sessionService,
          workspaceId: deps.workspaceId,
        });
      },
    },
    {
      // The catalog import upload (#1195 a) is a multipart route, which the menu-action port cannot carry.
      key: 'log-knowledge.import',
      mount: 'before-menu-dispatch',
      register: async (app, deps) => {
        await app.register(importRoutes, {
          prefix: LOG_KNOWLEDGE_ROUTE_PREFIX,
          sessionService: deps.sessionService,
          checkService: deps.checkService,
          idempotencyService: deps.idempotencyService,
          db: deps.db,
          pool: deps.pool,
          tokenIsActive: deps.tokenIsActive,
          workspaceId: deps.workspaceId,
          ...(logKnowledgeImport?.applyBudgetMs !== undefined ? { applyBudgetMs: logKnowledgeImport.applyBudgetMs } : {}),
          ...(logKnowledgeImport?.hooks ? { applyHooks: logKnowledgeImport.hooks } : {}),
        });
      },
    },
    {
      // The validation request queue worker REST (#1445 d, ADR-0117): token-only, `validation.worker` scope.
      key: 'log-lifecycle.validation-queue',
      mount: 'after-menu-dispatch',
      register: async (app, { db, tokenIsActive, sessionService, workspaceId, attachments }) => {
        await app.register(workerRoutes, {
          prefix: VALIDATION_QUEUE_ROUTE_PREFIX,
          sessionService,
          workspaceId,
          queue: createQueueService({ db, tokenIsActive, ...(validationQueueClock ? { now: validationQueueClock } : {}) }),
          roundLog: createWorkerRoundLogReader({ db, tokenIsActive, streamWorkerRoundLog: attachments.streamWorkerRoundLog }),
          vfSnapshots: createVfReviewSnapshotService({ db, tokenIsActive }),
          vfFollowups: createVfFollowupWorkerService({ db, tokenIsActive }),
        });
      },
    },
  ];
}

/** The readers judge the download path; `validation_round` also judges the 수동 검증 첨부 link end (ADR-0123). */
export const logAttachmentParents: readonly AttachmentParentContribution[] = [
  { kind: 'validation_round', create: roundAttachmentParent },
  // The issue and 지식 Item readers (ADR-0182, #3808 f) also audit each read.
  { kind: 'validation_issue', create: issueAttachmentParent },
  { kind: 'knowledge_item', create: knowledgeItemAttachmentParent },
  { kind: 'development_project', create: projectAttachmentParent },
  { kind: 'validation_round_log', create: roundLogAttachmentParent },
];

export const logEntityLinkProviders: readonly EntityLinkProvider[] = [validationRoundEntityLinkProvider];

export const logNotificationSubjects: readonly NotificationSubjectContribution[] = [
  {
    subjectType: 'improvement_item',
    // The same read right and workspace rule as `improvement.itemDetail` (`platform:view`, the actor's workspace).
    // The reference is the `IM-<n>` identity and the status display name only: never the problem/action text.
    create: ({ db, checkService }) => async (actor, subjectId) => {
      if (!(await holdsPlatformPermission(checkService, actor, 'platform:view'))) return null;
      const item = await getItemReference(db, actor.workspace_id, subjectId);
      return item ? { displayId: `IM-${item.itemNo}`, title: IMPROVEMENT_STATUS_LABELS[item.status] ?? '' } : null;
    },
  },
];

export const LOG_RECEIVED_LOG_UPLOAD_PERMISSION = LIFECYCLE_ROUND_MENU_PERMISSION;

export const logJobRegistrars: readonly JobRegistrarContribution[] = [
  {
    queues: [EXCERPT_PURGE_QUEUE],
    position: 'after-core-jobs',
    register: ({ boss, db, log }) => registerExcerptPurge(boss, { db, log }),
  },
  {
    queues: [SEARCH_DRAIN_QUEUE, SEARCH_BACKFILL_QUEUE],
    position: 'after-core-jobs',
    register: ({ boss, db, log }) => registerSearchIndexJobs(boss, { db, log }),
  },
];

type KnowledgeDeps = Parameters<typeof logKnowledgeContribution>[0];
type LifecycleDeps = Parameters<typeof logLifecycleContribution>[0];
type ImprovementDeps = Parameters<typeof improvementItemsContribution>[0];
type DatasetDeps = Parameters<typeof logDatasetsContribution>[0];

export interface LogMenuDependencies extends Pick<KnowledgeDeps, 'applyBudgetMs' | 'applyHooks'> {
  logExplorer: LogExplorerReadDeps & { lifecycleRead: NonNullable<LogExplorerReadDeps['lifecycleRead']> };
  ruleCoverage: ReturnType<typeof createRuleCoveragePort>;
  attachmentPreview: LifecycleDeps['attachmentPreview'];
  log: NonNullable<KnowledgeDeps['log']>;
  knowledgeLookup: LifecycleDeps['knowledgeLookup'];
  entityLinks: LifecycleDeps['entityLinks'];
  notify: ImprovementDeps['notify'];
  scopeResolver?: NonNullable<ImprovementDeps['scopeResolver']>;
  importRunnerPool: NonNullable<KnowledgeDeps['runnerPool']>;
  tokenIsActive: NonNullable<KnowledgeDeps['tokenIsActive']>;
  handoffSourceTotalMs?: number;
  datasetSourceRead: DatasetDeps['sourceRead'];
  datasetSourceOwnerAccess: DatasetDeps['sourceOwnerAccess'];
}

/** Builds what the Log menus need from the server, including the import runner pool the server closes. */
export function logMenuDependencies(opts: LogServerOptions, deps: MenuContributionDeps) {
  const { logExplorer, logDatasets, logKnowledgeImport } = opts;
  // `importApply` runs inside the action engine's transaction, which holds a command-pool connection: its runner
  // takes connections from a separate pool sized to the apply slots (like Reference's self-approval pool), so same-key
  // followers or a tiny DB_POOL_MAX cannot starve it. The apply route stays on the command pool (no outer connection).
  const importRunnerPool = createApplyRunnerPool(
    deps.pool.options,
    logKnowledgeImport?.applyBudgetMs ?? IMPORT_APPLY_BUDGET_MS,
  );
  attachPoolErrorListener(importRunnerPool, (err) =>
    deps.log.error('import apply runner pool error', { errName: err.name, code: (err as { code?: unknown }).code }),
  );
  deps.onClose(async () => importRunnerPool.end());
  const readDeps = logExplorerReadDeps(opts, deps);
  return {
    logExplorer: readDeps,
    knowledgeLookup,
    // The one RuleCoveragePort instance behind its three consumers (Round RuleSet link, Dataset rule-id check, spec badge; #1496).
    ruleCoverage: createRuleCoveragePort({ knowledgeLookup }),
    attachmentPreview: deps.attachments,
    notify: deps.notify,
    ...(deps.scopeResolver ? { scopeResolver: deps.scopeResolver } : {}),
    entityLinks: deps.entityLinks,
    importRunnerPool,
    tokenIsActive: deps.tokenIsActive,
    log: deps.log,
    ...(logKnowledgeImport?.applyBudgetMs !== undefined ? { applyBudgetMs: logKnowledgeImport.applyBudgetMs } : {}),
    ...(logKnowledgeImport?.hooks ? { applyHooks: logKnowledgeImport.hooks } : {}),
    ...(logExplorer?.handoffSourceTotalMs !== undefined ? { handoffSourceTotalMs: logExplorer.handoffSourceTotalMs } : {}),
    datasetSourceRead: logDatasets?.sourceRead ?? logExplorer?.sourceReadPort,
    datasetSourceOwnerAccess: logDatasets?.sourceOwnerAccess ?? readDeps.sourceOwnerAccess,
  } satisfies LogMenuDependencies;
}

/** Every Log menu but the test datasets, which the shipped order places after the equipment menus. */
export function logMenuContributions(deps: LogMenuDependencies): readonly MenuDispatchContribution[] {
  const { logExplorer, knowledgeLookup, ruleCoverage, attachmentPreview, scopeResolver } = deps;
  const { db, checkService, lifecycleRead, sourceReadPort, sourceOwnerAccess } = logExplorer;
  return [
    logKnowledgeContribution({
      db, checkService, ruleCoverage, attachmentPreview, runnerPool: deps.importRunnerPool, tokenIsActive: deps.tokenIsActive, log: deps.log,
      ...(deps.applyBudgetMs !== undefined ? { applyBudgetMs: deps.applyBudgetMs } : {}),
      ...(deps.applyHooks ? { applyHooks: deps.applyHooks } : {}),
    }),
    improvementItemsContribution({ db, checkService, notify: deps.notify, ...(scopeResolver ? { scopeResolver } : {}) }),
    logLifecycleContribution({ db, checkService, knowledgeLookup, entityLinks: deps.entityLinks, ruleCoverage, attachmentPreview }),
    logExplorerContribution(logExplorer),
    logRulesContribution({ db, checkService, knowledgeLookup }),
    investigationContribution({
      db, checkService, lifecycleRead,
      handoff: {
        roundIntake: roundEvidenceRefIntake({ checkService }),
        draftIntake: draftEvidenceIntake({ checkService }),
        knowledgeLookup,
        sourceReadPort,
        sourceOwnerAccess,
        tokenIsActive: deps.tokenIsActive,
        ...(deps.handoffSourceTotalMs !== undefined ? { sourceTotalMs: deps.handoffSourceTotalMs } : {}),
      },
    }),
  ];
}

export function logDatasetMenuContributions(deps: LogMenuDependencies): readonly MenuDispatchContribution[] {
  return [
    logDatasetsContribution({
      db: deps.logExplorer.db,
      checkService: deps.logExplorer.checkService,
      knowledgeLookup: deps.knowledgeLookup,
      ruleCoverage: deps.ruleCoverage,
      lifecycleRequests: lifecycleSuiteRequests,
      lifecycleResults: lifecycleSuiteResults,
      sourceRead: deps.datasetSourceRead,
      sourceOwnerAccess: deps.datasetSourceOwnerAccess,
    }),
  ];
}
