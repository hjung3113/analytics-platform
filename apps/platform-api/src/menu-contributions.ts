import type { Tx } from './db/tx.js';
import { eqvContribution } from './modules/eqv/index.js';
import { improvementItemsContribution } from './modules/improvement-items/index.js';
import { logDatasetsContribution } from './modules/log-datasets/index.js';
import { investigationContribution, logExplorerContribution, type LogExplorerReadDeps } from './modules/log-explorer/index.js';
import { draftEvidenceIntake, logKnowledgeContribution } from './modules/log-knowledge/index.js';
import { lifecycleSuiteRequests, lifecycleSuiteResults, logLifecycleContribution, roundEvidenceRefIntake } from './modules/log-lifecycle/index.js';
import { logRulesContribution, type createRuleCoveragePort } from './modules/log-rules/index.js';
import type { MenuDispatchContribution } from './modules/menu-dispatch/types.js';
import { homeNoticesContribution } from './modules/menu-query/index.js';

type KnowledgeDeps = Parameters<typeof logKnowledgeContribution>[0];
type LifecycleDeps = Parameters<typeof logLifecycleContribution>[0];
type ImprovementDeps = Parameters<typeof improvementItemsContribution>[0];
type DatasetDeps = Parameters<typeof logDatasetsContribution>[0];

interface BuiltInMenuDependencies extends Pick<KnowledgeDeps, 'applyBudgetMs' | 'applyHooks'> {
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
  uploads: Parameters<typeof eqvContribution>[0]['uploads'];
  handoffSourceTotalMs?: number;
  tokenIsActive?: (tokenId: string, tx?: Tx) => Promise<boolean>;
  datasetSourceRead: DatasetDeps['sourceRead'];
  datasetSourceOwnerAccess: DatasetDeps['sourceOwnerAccess'];
}

export function builtInMenuContributions(deps: BuiltInMenuDependencies): readonly MenuDispatchContribution[] {
  const { logExplorer, knowledgeLookup, ruleCoverage, attachmentPreview, scopeResolver } = deps;
  const { db, checkService, lifecycleRead, sourceReadPort, sourceOwnerAccess } = logExplorer;
  return [
    homeNoticesContribution({ db, checkService }),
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
        ...(deps.tokenIsActive ? { tokenIsActive: deps.tokenIsActive } : {}),
        ...(deps.handoffSourceTotalMs !== undefined ? { sourceTotalMs: deps.handoffSourceTotalMs } : {}),
      },
    }),
    eqvContribution({ db, checkService, knowledgeLookup, uploads: deps.uploads }),
    logDatasetsContribution({
      db, checkService, knowledgeLookup, ruleCoverage,
      lifecycleRequests: lifecycleSuiteRequests,
      lifecycleResults: lifecycleSuiteResults,
      sourceRead: deps.datasetSourceRead,
      sourceOwnerAccess: deps.datasetSourceOwnerAccess,
    }),
  ];
}
