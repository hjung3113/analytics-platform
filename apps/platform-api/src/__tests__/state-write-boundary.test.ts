import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(__dirname, '..');
const SOURCE_SCAN_TIMEOUT_MS = 30_000;
const SCALE_FIXTURES = 'seed/scale-fixtures.ts';

type WriterImports = Record<string, readonly string[]>;

interface WriterFile {
  file: string;
  writers: WriterImports;
}

type StateWriteBoundary = {
  schema: string;
  table: string;
  tableSource: string;
  tableExport: string;
  includeInserts?: boolean;
  writeExceptions: readonly string[];
} & (
  | { writerFile: string; writers: WriterImports }
  | { writerFiles: readonly [WriterFile, WriterFile]; splitReason: string }
);

function configuredWriterFiles(boundary: StateWriteBoundary): readonly WriterFile[] {
  if ('writerFiles' in boundary) return boundary.writerFiles;
  return [{ file: boundary.writerFile, writers: boundary.writers }];
}

const boundaries: readonly StateWriteBoundary[] = [
  {
    schema: 'improvement',
    table: 'item',
    tableSource: 'db/schema/improvement.ts',
    tableExport: 'improvementItems',
    writerFile: 'modules/improvement-items/repositories/item-write.ts',
    includeInserts: true,
    writers: {
      insertItem: ['modules/improvement-items/item-actions.ts'],
      patchItem: ['modules/improvement-items/item-actions.ts'],
    },
    writeExceptions: [],
  },
  {
    schema: 'improvement',
    table: 'item_target',
    tableSource: 'db/schema/improvement.ts',
    tableExport: 'improvementItemTargets',
    writerFile: 'modules/improvement-items/repositories/item-write.ts',
    includeInserts: true,
    writers: {
      insertTargets: ['modules/improvement-items/item-actions.ts'],
      replaceTargets: ['modules/improvement-items/item-actions.ts'],
    },
    writeExceptions: [],
  },
  {
    schema: 'improvement',
    table: 'item_event',
    tableSource: 'db/schema/improvement.ts',
    tableExport: 'improvementItemEvents',
    writerFile: 'modules/improvement-items/repositories/item-write.ts',
    includeInserts: true,
    writers: { insertEvent: ['modules/improvement-items/item-actions.ts'] },
    writeExceptions: [],
  },
  {
    schema: 'improvement',
    table: 'item_counter',
    tableSource: 'db/schema/improvement.ts',
    tableExport: 'improvementItemCounters',
    writerFile: 'modules/improvement-items/repositories/item-number.ts',
    includeInserts: true,
    writers: {
      allocateImprovementItemNo: [
        'modules/improvement-items/index.ts',
        'modules/improvement-items/item-actions.ts',
      ],
    },
    writeExceptions: [],
  },
  {
    schema: 'task',
    table: 'tasks',
    tableSource: 'db/schema/task.ts',
    tableExport: 'tasks',
    writerFile: 'modules/tasks/repo.ts',
    includeInserts: true,
    writers: {
      insertTask: ['modules/tasks/service.ts'],
      insertTaskScaleFixture: ['modules/tasks/index.ts', 'seed/scale-fixtures.ts'],
      updateTaskMilestone: ['modules/tasks/service.ts'],
      updateTaskResponsibility: ['modules/tasks/service.ts'],
      updateTaskStatus: ['modules/tasks/service.ts'],
    },
    writeExceptions: [],
  },
  {
    schema: 'task',
    table: 'task_comments',
    tableSource: 'db/schema/task.ts',
    tableExport: 'taskComments',
    writerFile: 'modules/tasks/repo.ts',
    includeInserts: true,
    writers: { insertTaskComment: ['modules/tasks/service.ts'] },
    writeExceptions: [],
  },
  {
    schema: 'task',
    table: 'milestones',
    tableSource: 'db/schema/task.ts',
    tableExport: 'milestones',
    writerFile: 'modules/milestones/repo.ts',
    includeInserts: true,
    writers: {
      insertMilestone: ['modules/milestones/service.ts'],
      insertMilestoneScaleFixture: ['modules/milestones/index.ts', 'seed/scale-fixtures.ts'],
      updateMilestone: ['modules/milestones/service.ts'],
    },
    writeExceptions: [],
  },
  {
    schema: 'task_request',
    table: 'task_requests',
    tableSource: 'db/schema/task-request.ts',
    tableExport: 'taskRequests',
    writerFile: 'modules/task-requests/repo.ts',
    includeInserts: true,
    writers: {
      alignConvertedTaskRequestScaleFixtureTimestamp: ['modules/task-requests/index.ts', 'seed/scale-fixtures.ts'],
      insertTaskRequest: ['modules/task-requests/service.ts'],
      insertTaskRequestScaleFixture: ['modules/task-requests/index.ts', 'seed/scale-fixtures.ts'],
      markTaskRequestConverted: ['modules/task-requests/commands.ts'],
      updateAssignedReviewer: ['modules/task-requests/service.ts'],
      updateTaskRequestDecision: ['modules/task-requests/service.ts'],
    },
    writeExceptions: [],
  },
  {
    schema: 'finding',
    table: 'findings',
    tableSource: 'db/schema/finding.ts',
    tableExport: 'findings',
    writerFile: 'modules/findings/repo.ts',
    writers: {
      incrementFindingEvidenceCount: ['modules/findings/creation.ts', 'modules/findings/evidence.ts'],
      updateFindingLinkedTask: [
        'modules/findings/commands.ts',
        'modules/findings/execution-projection.ts',
        'modules/findings/record.ts',
      ],
      updateFindingOwner: ['modules/findings/record.ts'],
      updateFindingStatus: ['modules/findings/record.ts'],
    },
    // The throwaway preview scale seed builds historical Finding-to-Task conversions.
    writeExceptions: ['seed/scale-fixtures.ts'],
  },
  {
    schema: 'voc',
    table: 'vocs',
    tableSource: 'db/schema/voc.ts',
    tableExport: 'vocs',
    writerFile: 'modules/voc/repo.ts',
    includeInserts: true,
    writers: {
      insertVoc: ['modules/voc/commands/create.ts'],
      insertVocScaleFixture: ['modules/voc/index.ts', SCALE_FIXTURES],
      updateVocDescriptionFields: ['modules/voc/commands/edit-description.ts'],
      updateVocReporterStatus: ['modules/voc/conversation-service.ts'],
      updateVocTriage: ['modules/voc/commands/update-triage.ts'],
    },
    // The dev seed inserts and refreshes fixture VOCs outside product commands.
    writeExceptions: ['seed/voc-fixtures.ts'],
  },
  {
    schema: 'voc',
    table: 'voc_recommendation_decisions',
    tableSource: 'db/schema/voc.ts',
    tableExport: 'vocRecommendationDecisions',
    writerFile: 'modules/voc/recommendations/repo.ts',
    includeInserts: true,
    writers: {
      insertRecommendationDismissal: ['modules/voc/recommendations/service.ts'],
      upsertRecommendationConfirmation: ['modules/voc/recommendations/service.ts'],
    },
    writeExceptions: [],
  },
  {
    schema: 'voc',
    table: 'public_update_review_candidates',
    tableSource: 'db/schema/voc.ts',
    tableExport: 'publicUpdateReviewCandidates',
    writerFile: 'modules/voc/public-update-review-candidates/repo.ts',
    includeInserts: true,
    writers: {
      insertPublicUpdateReviewCandidate: ['modules/voc/public-update-review-candidates/service.ts'],
      actionPublicUpdateReviewCandidate: ['modules/voc/public-update-review-candidates/review-service.ts'],
      dismissPublicUpdateReviewCandidate: ['modules/voc/public-update-review-candidates/review-service.ts'],
    },
    writeExceptions: [],
  },
  {
    schema: 'voc',
    table: 'voc_attachments',
    tableSource: 'db/schema/voc.ts',
    tableExport: 'vocAttachments',
    writerFile: 'modules/attachments/repo.ts',
    includeInserts: true,
    writers: {
      insertAttachment: ['modules/attachments/service.ts'],
      linkAttachments: [
        'modules/attachments/index.ts',
        'modules/log-knowledge/repositories/item-attachments.ts',
        'modules/log-lifecycle/project-material-actions.ts',
        'modules/log-lifecycle/repositories/validation-issue-attachments.ts',
        'modules/log-lifecycle/round-actions.ts',
        'modules/voc/commands/create.ts',
        'modules/voc/commands/edit-description.ts',
        'modules/voc/conversation-service.ts',
      ],
      eraseLinkedAttachment: ['modules/attachments/delete-parent-file.ts'],
      claimUnlinkedAttachment: [
        'modules/attachments/index.ts',
        'modules/attachments/purge-unlinked-attachments.ts',
      ],
      deleteClaimedUnlinkedAttachment: [
        'modules/attachments/index.ts',
        'modules/attachments/purge-unlinked-attachments.ts',
      ],
      markAttachmentBytesErased: [
        'modules/attachments/index.ts',
        'modules/attachments/purge-unlinked-attachments.ts',
      ],
    },
    writeExceptions: [],
  },
  {
    schema: 'voc',
    table: 'voc_cluster_suggestions',
    tableSource: 'db/schema/voc.ts',
    tableExport: 'vocClusterSuggestions',
    writerFile: 'modules/voc/cluster-suggestions/repo.ts',
    includeInserts: true,
    writers: {
      discardSuggestion: ['modules/voc/cluster-suggestions/service.ts'],
      confirmSuggestion: ['modules/voc/cluster-suggestions/service.ts'],
      restoreSuggestion: ['modules/voc/cluster-suggestions/service.ts'],
      upsertPendingSuggestion: ['modules/voc/jobs/cluster-suggestions.ts'],
    },
    writeExceptions: [],
  },
  {
    schema: 'voc',
    table: 'voc_similarity_preview_requests',
    tableSource: 'db/schema/voc.ts',
    tableExport: 'vocSimilarityPreviewRequests',
    writerFile: 'modules/voc/similarity-preview/repo.ts',
    includeInserts: true,
    writers: {
      reserve: ['modules/voc/similarity-preview/service.ts'],
      complete: ['modules/voc/similarity-preview/service.ts'],
      cleanupPreview: ['modules/voc/similarity-preview/cleanup.ts'],
    },
    writeExceptions: [],
  },
  {
    schema: 'voc',
    table: 'no_follow_up_decisions',
    tableSource: 'db/schema/voc.ts',
    tableExport: 'vocNoFollowUpDecisions',
    writerFile: 'modules/voc/no-follow-up-repository.ts',
    includeInserts: true,
    writers: {
      recordVocNoFollowUp: ['modules/voc/commands/no-follow-up.ts'],
      withdrawVocNoFollowUp: ['modules/voc/commands/no-follow-up.ts'],
    },
    writeExceptions: [],
  },
  {
    schema: 'log_lifecycle',
    table: 'validation_issue_transition',
    tableSource: 'db/schema/log-lifecycle.ts',
    tableExport: 'validationIssueTransitions',
    writerFile: 'modules/log-lifecycle/validation-issue-service.ts',
    includeInserts: true,
    writers: {
      createValidationIssueService: [
        'modules/log-lifecycle/validation-issue-actions.ts',
        'modules/log-lifecycle/vf-item-issue-actions.ts',
      ],
    },
    writeExceptions: [],
  },
  {
    schema: 'log_lifecycle',
    table: 'development_project',
    tableSource: 'db/schema/log-lifecycle.ts',
    tableExport: 'developmentProjects',
    writerFile: 'modules/log-lifecycle/repositories/lifecycle-write.ts',
    includeInserts: true,
    writers: {
      insertProject: ['modules/log-lifecycle/project-actions.ts'],
      patchProject: ['modules/log-lifecycle/gate-actions.ts', 'modules/log-lifecycle/project-actions.ts'],
    },
    writeExceptions: [],
  },
  {
    schema: 'log_lifecycle',
    table: 'validation_round',
    tableSource: 'db/schema/log-lifecycle.ts',
    tableExport: 'validationRounds',
    writerFile: 'modules/log-lifecycle/repositories/lifecycle-write.ts',
    includeInserts: true,
    writers: {
      insertRound: ['modules/log-lifecycle/round-actions.ts'],
      closeRound: ['modules/log-lifecycle/round-actions.ts'],
    },
    writeExceptions: [],
  },
  {
    schema: 'log_lifecycle',
    table: 'execution_request',
    tableSource: 'db/schema/log-lifecycle.ts',
    tableExport: 'executionRequests',
    writerFile: 'modules/log-lifecycle/repositories/queue-write.ts',
    includeInserts: true,
    writers: {
      insertRequest: ['modules/log-lifecycle/request-actions.ts', 'modules/log-lifecycle/suite-request-port.ts'],
      cancelRequest: ['modules/log-lifecycle/request-actions.ts'],
      restoreRequest: ['modules/log-lifecycle/request-actions.ts'],
      requeueExpiredLeases: ['modules/log-lifecycle/queue-service.ts'],
      claimNext: ['modules/log-lifecycle/queue-service.ts'],
      extendLease: ['modules/log-lifecycle/queue-service.ts'],
      reclaimLease: ['modules/log-lifecycle/queue-service.ts'],
      finishRequest: ['modules/log-lifecycle/queue-service.ts'],
    },
    writeExceptions: [],
  },
  {
    schema: 'log_lifecycle',
    table: 'execution_attempt',
    tableSource: 'db/schema/log-lifecycle.ts',
    tableExport: 'executionAttempts',
    writerFile: 'modules/log-lifecycle/repositories/queue-write.ts',
    includeInserts: true,
    writers: {
      cancelRequest: ['modules/log-lifecycle/request-actions.ts'],
      requeueExpiredLeases: ['modules/log-lifecycle/queue-service.ts'],
      claimNext: ['modules/log-lifecycle/queue-service.ts'],
      reclaimLease: ['modules/log-lifecycle/queue-service.ts'],
      finishAttemptFailed: ['modules/log-lifecycle/queue-service.ts'],
      finishAttemptSucceeded: ['modules/log-lifecycle/queue-service.ts'],
    },
    writeExceptions: [],
  },
  {
    schema: 'log_datasets',
    table: 'dataset',
    tableSource: 'db/schema/log-datasets.ts',
    tableExport: 'datasets',
    writerFile: 'modules/log-datasets/repositories/dataset-write.ts',
    includeInserts: true,
    writers: {
      insertDataset: ['modules/log-datasets/dataset-actions.ts'],
      patchDataset: ['modules/log-datasets/dataset-actions.ts'],
    },
    writeExceptions: [],
  },
  {
    schema: 'log_datasets',
    table: 'dataset_candidate',
    tableSource: 'db/schema/log-datasets.ts',
    tableExport: 'datasetCandidates',
    writerFile: 'modules/log-datasets/repositories/dataset-write.ts',
    includeInserts: true,
    writers: {
      insertCandidate: ['modules/log-datasets/dataset-actions.ts'],
      decideCandidate: ['modules/log-datasets/dataset-actions.ts'],
    },
    writeExceptions: [],
  },
  {
    schema: 'log_datasets',
    table: 'expected_baseline',
    tableSource: 'db/schema/log-datasets.ts',
    tableExport: 'expectedBaselines',
    writerFile: 'modules/log-datasets/repositories/baseline-write.ts',
    includeInserts: true,
    writers: {
      insertDraft: ['modules/log-datasets/baseline-actions.ts'],
      patchDraft: ['modules/log-datasets/baseline-actions.ts'],
      markSuperseded: ['modules/log-datasets/baseline-actions.ts'],
      markApproved: ['modules/log-datasets/baseline-actions.ts'],
    },
    writeExceptions: [],
  },
  {
    schema: 'log_explorer',
    table: 'investigation',
    tableSource: 'db/schema/log-explorer.ts',
    tableExport: 'investigations',
    writerFile: 'modules/log-explorer/repositories/investigation-write.ts',
    includeInserts: true,
    writers: {
      insertInvestigation: ['modules/log-explorer/investigation-actions.ts'],
      patchInvestigation: [
        'modules/log-explorer/investigation-actions.ts',
        'modules/log-explorer/investigation-handoff.ts',
      ],
    },
    writeExceptions: [],
  },
  {
    schema: 'log_rules',
    table: 'catalog_report',
    tableSource: 'db/schema/log-rules.ts',
    tableExport: 'catalogReports',
    writerFile: 'modules/log-rules/repositories/report-write.ts',
    includeInserts: true,
    writers: {
      insertRejected: ['modules/log-rules/report-service.ts'],
      insertAccepted: ['modules/log-rules/report-service.ts'],
    },
    writeExceptions: [],
  },
  {
    schema: 'knowledge',
    table: 'draft',
    tableSource: 'db/schema/knowledge.ts',
    tableExport: 'knowledgeDrafts',
    writerFile: 'modules/log-knowledge/repositories/draft-write.ts',
    includeInserts: true,
    writers: {
      insertDraft: ['modules/log-knowledge/draft-core.ts'],
      patchDraft: [
        'modules/log-knowledge/draft-actions.ts',
        'modules/log-knowledge/draft-core.ts',
        'modules/log-knowledge/review-actions.ts',
      ],
    },
    writeExceptions: [],
  },
  {
    schema: 'knowledge',
    table: 'spec_concept_mapping',
    tableSource: 'db/schema/knowledge.ts',
    tableExport: 'specConceptMappings',
    writerFile: 'modules/log-knowledge/repositories/concept.ts',
    includeInserts: true,
    writers: {
      insertMapping: ['modules/log-knowledge/concept-actions.ts'],
      reviewMapping: ['modules/log-knowledge/concept-actions.ts'],
    },
    writeExceptions: [],
  },
  {
    schema: 'knowledge',
    table: 'spec_sw_change',
    tableSource: 'db/schema/knowledge.ts',
    tableExport: 'specSwChanges',
    writerFile: 'modules/log-knowledge/repositories/spec-change.ts',
    includeInserts: true,
    writers: {
      insertChange: ['modules/log-knowledge/spec-change-actions.ts'],
      retireChange: ['modules/log-knowledge/spec-change-actions.ts'],
      confirmChange: ['modules/log-knowledge/spec-change-actions.ts'],
      flagTouched: ['modules/log-knowledge/spec-actions.ts'],
    },
    writeExceptions: [],
  },
  {
    schema: 'eqv',
    table: 'sample_window',
    tableSource: 'db/schema/eqv.ts',
    tableExport: 'sampleWindows',
    writerFile: 'modules/eqv/repositories/window-write.ts',
    includeInserts: true,
    writers: {
      insertWindow: ['modules/eqv/window-actions.ts'],
      setWindowState: ['modules/eqv/window-actions.ts'],
    },
    writeExceptions: [],
  },
  {
    schema: 'eqv',
    table: 'binding',
    tableSource: 'db/schema/eqv.ts',
    tableExport: 'bindings',
    writerFile: 'modules/eqv/repositories/onboarding-write.ts',
    includeInserts: true,
    writers: {
      insertBinding: ['modules/eqv/onboarding-actions.ts'],
      closeBinding: ['modules/eqv/onboarding-actions.ts'],
    },
    writeExceptions: [],
  },
  {
    schema: 'log_lifecycle',
    table: 'vf_followup_request',
    tableSource: 'db/schema/log-lifecycle.ts',
    tableExport: 'vfFollowupRequests',
    writerFiles: [
      {
        file: 'modules/log-lifecycle/repositories/vf-followup-worker.ts',
        writers: {
          expireVfFollowup: ['modules/log-lifecycle/vf-followup-worker-service.ts'],
          setVfFollowupLease: ['modules/log-lifecycle/vf-followup-worker-service.ts'],
          finishVfFollowup: ['modules/log-lifecycle/vf-followup-admission.ts'],
        },
      },
      {
        file: 'modules/log-lifecycle/repositories/vf-followups.ts',
        writers: {
          insertVfFollowup: ['modules/log-lifecycle/vf-followup-actions.ts'],
          cancelVfFollowup: [
            'modules/log-lifecycle/vf-followup-actions.ts',
            'modules/log-lifecycle/vf-followup-worker-service.ts',
          ],
        },
      },
    ],
    splitReason: 'Request creation and cancellation use the requester repository. Lease and completion writes use the worker repository.',
    includeInserts: true,
    writeExceptions: [],
  },
  {
    schema: 'permission',
    table: 'permission_requests',
    tableSource: 'db/schema/permission.ts',
    tableExport: 'permissionRequests',
    writerFiles: [
      {
        file: 'modules/permissions/decision-service.ts',
        writers: {
          createDecisionService: [
            'composition/core-server.ts',
            'modules/permissions/index.ts',
            'modules/permissions/services.ts',
          ],
        },
      },
      {
        file: 'modules/permissions/request-service.ts',
        writers: {
          createRequestService: [
            'composition/core-server.ts',
            'modules/permissions/index.ts',
            'modules/permissions/services.ts',
          ],
        },
      },
    ],
    splitReason: 'Requester transitions and administrator decisions have separate authority checks.',
    includeInserts: true,
    writeExceptions: [],
  },
  {
    schema: 'knowledge',
    table: 'catalog_import_job',
    tableSource: 'db/schema/knowledge.ts',
    tableExport: 'catalogImportJobs',
    writerFiles: [
      {
        file: 'modules/log-knowledge/repositories/import-apply-repo.ts',
        writers: {
          markJobSealed: ['modules/log-knowledge/import-apply-service.ts'],
          startRetryPass: ['modules/log-knowledge/import-apply-service.ts'],
          finishJob: ['modules/log-knowledge/import-apply-service.ts'],
        },
      },
      {
        file: 'modules/log-knowledge/repositories/import-repo.ts',
        writers: {
          insertJob: [
            'modules/log-knowledge/import-intake-actions.ts',
            'modules/log-knowledge/import-routes.ts',
          ],
          touchPlan: ['modules/log-knowledge/import-actions.ts'],
          setJobStatus: ['modules/log-knowledge/import-actions.ts'],
          saveMapping: ['modules/log-knowledge/import-actions.ts'],
          saveValidation: ['modules/log-knowledge/import-actions.ts'],
        },
      },
    ],
    splitReason: 'Intake and preparation maintain the import plan. Sealing and applying it have their own lifecycle transitions.',
    includeInserts: true,
    writeExceptions: [],
  },
  {
    schema: 'knowledge',
    table: 'catalog_import_row',
    tableSource: 'db/schema/knowledge.ts',
    tableExport: 'catalogImportRows',
    writerFiles: [
      {
        file: 'modules/log-knowledge/repositories/import-apply-repo.ts',
        writers: {
          sealRows: ['modules/log-knowledge/import-apply-service.ts'],
          setRowResult: ['modules/log-knowledge/import-apply-service.ts'],
        },
      },
      {
        file: 'modules/log-knowledge/repositories/import-repo.ts',
        writers: {
          insertRows: [
            'modules/log-knowledge/import-intake-actions.ts',
            'modules/log-knowledge/import-routes.ts',
          ],
          saveMapping: ['modules/log-knowledge/import-actions.ts'],
          saveValidation: ['modules/log-knowledge/import-actions.ts'],
        },
      },
    ],
    splitReason: 'Intake and preparation maintain row data and validation. Sealing and applying the plan update row execution state.',
    includeInserts: true,
    writeExceptions: [],
  },
];

const compilerOptions: ts.CompilerOptions = {
  module: ts.ModuleKind.NodeNext,
  noLib: true,
  noResolve: true,
  types: [],
};

function unalias(checker: ts.TypeChecker, symbol: ts.Symbol | undefined): ts.Symbol | undefined {
  return symbol && (symbol.flags & ts.SymbolFlags.Alias) ? checker.getAliasedSymbol(symbol) : symbol;
}

function exportedSymbol(checker: ts.TypeChecker, source: ts.SourceFile, name: string) {
  const module = checker.getSymbolAtLocation(source);
  const symbol = module && checker.getExportsOfModule(module).find((item) => item.name === name);
  return unalias(checker, symbol);
}

function memberName(node: ts.Expression): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return node.argumentExpression.text;
  }
  return undefined;
}

function tableArgumentSymbol(
  checker: ts.TypeChecker,
  node: ts.Expression,
  seen?: Set<ts.Symbol>,
): ts.Symbol | undefined {
  let argument = node;
  while (ts.isParenthesizedExpression(argument)) argument = argument.expression;
  const location = ts.isElementAccessExpression(argument) && ts.isStringLiteralLike(argument.argumentExpression)
    ? argument.argumentExpression
    : argument;
  const symbol = unalias(checker, checker.getSymbolAtLocation(location));
  const declaration = symbol?.valueDeclaration;
  if (!symbol || !declaration || !ts.isVariableDeclaration(declaration) ||
    !ts.isVariableDeclarationList(declaration.parent) || !(declaration.parent.flags & ts.NodeFlags.Const)
  ) {
    return symbol;
  }

  let initializer = declaration.initializer;
  while (initializer && ts.isParenthesizedExpression(initializer)) initializer = initializer.expression;
  if (!initializer || !(ts.isIdentifier(initializer) || memberName(initializer) !== undefined)) return symbol;

  const visited = seen ?? new Set<ts.Symbol>();
  if (visited.has(symbol)) return undefined;
  visited.add(symbol);
  return tableArgumentSymbol(checker, initializer, visited);
}

function sqlStringArgument(checker: ts.TypeChecker, arg: ts.Expression): ts.Expression | undefined {
  if (!ts.isIdentifier(arg)) return arg;

  const declaration = checker.getSymbolAtLocation(arg)?.valueDeclaration;
  if (declaration && ts.isVariableDeclaration(declaration) &&
    ts.isVariableDeclarationList(declaration.parent) && declaration.parent.flags & ts.NodeFlags.Const
  ) {
    return declaration.initializer;
  }
  return undefined;
}

type SqlText = string | {
  head: string;
  spans: { symbol: ts.Symbol | undefined; raw: string | undefined; text: string }[];
};

type WriteTarget =
  | { kind: 'table'; symbol: ts.Symbol; insert: boolean }
  | { kind: 'sql'; text: SqlText };

function isSqlReference(checker: ts.TypeChecker, expression: ts.Expression): boolean {
  // Preserve the original local-name check for tags and raw receivers.
  if (ts.isIdentifier(expression) && expression.text === 'sql') return true;

  const namespaceAccess = ts.isPropertyAccessExpression(expression);
  if (namespaceAccess && expression.name.text !== 'sql') return false;
  const identifier = namespaceAccess ? expression.expression : expression;
  if (!ts.isIdentifier(identifier)) return false;

  // The program uses noResolve, so check the local binding's import declaration.
  const binding = checker.getSymbolAtLocation(identifier)?.declarations?.[0];
  if (!binding) return false;
  let importClause: ts.ImportClause;
  if (namespaceAccess && ts.isNamespaceImport(binding)) {
    importClause = binding.parent;
  } else if (!namespaceAccess && ts.isImportSpecifier(binding) &&
    (binding.propertyName ?? binding.name).text === 'sql'
  ) {
    importClause = binding.parent.parent;
  } else {
    return false;
  }

  const declaration = importClause.parent;
  if (!ts.isImportDeclaration(declaration) || !ts.isStringLiteral(declaration.moduleSpecifier)) return false;
  const moduleName = declaration.moduleSpecifier.text;
  return moduleName === 'drizzle-orm' || moduleName === 'drizzle-orm/sql' || moduleName === 'drizzle-orm/sql/sql';
}

function isSqlRaw(checker: ts.TypeChecker, callee: ts.Expression): boolean {
  return ts.isPropertyAccessExpression(callee) && callee.name.text === 'raw' &&
    isSqlReference(checker, callee.expression);
}

function literalSqlRaw(checker: ts.TypeChecker, node: ts.Expression): string | undefined {
  if (!ts.isCallExpression(node) || !isSqlRaw(checker, node.expression)) return undefined;
  const arg = node.arguments[0];
  return arg && ts.isStringLiteralLike(arg) ? arg.text : undefined;
}

function writeTarget(checker: ts.TypeChecker, node: ts.Node): WriteTarget | undefined {
  const taggedSql = ts.isTaggedTemplateExpression(node) && isSqlReference(checker, node.tag);
  let sql: ts.Expression | undefined;
  if (taggedSql) {
    sql = node.template;
  } else if (ts.isCallExpression(node)) {
    const callee = node.expression;
    const method = memberName(callee);
    const arg = node.arguments[0];
    if (!arg) return undefined;
    if (method === 'update' || method === 'delete' || method === 'insert') {
      const symbol = tableArgumentSymbol(checker, arg);
      return symbol && { kind: 'table', symbol, insert: method === 'insert' };
    }
    if (method === 'query' || method === 'execute' || isSqlRaw(checker, callee)) sql = sqlStringArgument(checker, arg);
  }

  if (!sql) return undefined;
  if (ts.isStringLiteralLike(sql)) return { kind: 'sql', text: sql.text };
  if (!ts.isTemplateExpression(sql)) return undefined;
  return {
    kind: 'sql',
    text: {
      head: sql.head.text,
      spans: sql.templateSpans.map((span) => ({
        symbol: taggedSql ? tableArgumentSymbol(checker, span.expression) : undefined,
        raw: taggedSql ? literalSqlRaw(checker, span.expression) : undefined,
        text: span.literal.text,
      })),
    },
  };
}

// A helper that writes a table it received (`nextItemNo(tx, itemCounters, …)`) hides the table from its own write
// site, so the call that hands it the table counts as the write.
function parameterWrites(checker: ts.TypeChecker, node: ts.Node): WriteTarget[] {
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return [];
  const declaration = unalias(checker, checker.getSymbolAtLocation(node.expression))?.valueDeclaration;
  const callee = declaration && ts.isVariableDeclaration(declaration) ? declaration.initializer : declaration;
  if (!callee || !(ts.isFunctionDeclaration(callee) || ts.isArrowFunction(callee) || ts.isFunctionExpression(callee))) {
    return [];
  }
  return node.arguments.flatMap((arg, index): WriteTarget[] => {
    const parameter = callee.parameters[index];
    const symbol = parameter && tableArgumentSymbol(checker, arg);
    if (!symbol) return [];
    const received = checker.getSymbolAtLocation(parameter.name);
    const inserts = new Set<boolean>();
    const visit = (inner: ts.Node): void => {
      const target = writeTarget(checker, inner);
      if (target?.kind === 'table' && target.symbol === received) inserts.add(target.insert);
      ts.forEachChild(inner, visit);
    };
    if (callee.body) visit(callee.body);
    return [...inserts].map((insert) => ({ kind: 'table', symbol, insert }));
  });
}

function writesTable(boundary: StateWriteBoundary, tableSymbol: ts.Symbol) {
  const { schema, table, includeInserts } = boundary;
  const qualifiedName = `(?:"${schema}"|${schema})\\s*\\.\\s*(?:"${table}"|${table})`;
  const updateOrDelete = '(?:UPDATE|DELETE\\s+FROM)(?:\\s+ONLY)?';
  const writeVerbs = includeInserts ? `${updateOrDelete}|INSERT\\s+INTO` : updateOrDelete;
  const write = new RegExp(
    `\\b(?:${writeVerbs})\\s+${qualifiedName}(?![\\w$"])`,
    'i',
  );

  return (target: WriteTarget): boolean => {
    if (target.kind === 'table') {
      return target.symbol === tableSymbol && (!target.insert || boundary.includeInserts === true);
    }
    const sql = target.text;
    let text: string;
    if (typeof sql === 'string') text = sql;
    else {
      text = sql.head;
      for (const span of sql.spans) {
        // Drizzle qualifies schema tables and inserts raw literals verbatim.
        const value = span.symbol === tableSymbol ? `"${schema}"."${table}"` : span.raw;
        text += (value ?? '\0') + span.text;
      }
    }
    // Ignore SQL and TypeScript line comments inside literal text.
    return write.test(text.replace(/^[ \t]*(?:--|\/\/).*$/gm, ''));
  };
}

function importedSymbol(checker: ts.TypeChecker, node: ts.Node): ts.Symbol | undefined {
  if (ts.isImportSpecifier(node) || ts.isExportSpecifier(node)) {
    return checker.getSymbolAtLocation(node.name);
  }
  if (ts.isImportClause(node) && node.name) {
    return checker.getSymbolAtLocation(node.name);
  }

  let moduleSpecifier: ts.Expression | undefined;
  if (ts.isImportDeclaration(node) && node.importClause?.namedBindings &&
    ts.isNamespaceImport(node.importClause.namedBindings)
  ) {
    moduleSpecifier = node.moduleSpecifier;
  } else if (ts.isExportDeclaration(node) && (!node.exportClause || ts.isNamespaceExport(node.exportClause))) {
    moduleSpecifier = node.moduleSpecifier;
  } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
    moduleSpecifier = node.arguments[0];
  }

  if (!moduleSpecifier || !ts.isStringLiteralLike(moduleSpecifier)) return undefined;
  return checker.getSymbolAtLocation(moduleSpecifier);
}

// Resolve exports by symbol, so a barrel can rename a writer without concealing it.
// A namespace import or literal import() receives every writer exported by the
// namespace, even when the caller never selects a particular member.
interface Writer {
  source: ts.SourceFile;
  label: string;
  expected: readonly string[];
  importers: Set<string>;
  written: boolean;
}

function importedWriters(checker: ts.TypeChecker, writers: ReadonlyMap<ts.Symbol, Writer>) {
  const cache = new Map<ts.Symbol, readonly Writer[]>();
  function referencedWriters(symbol: ts.Symbol, seen: Set<ts.Symbol>): Writer[] {
    const target = unalias(checker, symbol);
    if (!target) return [];
    const writer = writers.get(target);
    if (writer) return [writer];
    if (!(target.flags & ts.SymbolFlags.Module) || seen.has(target)) return [];
    seen.add(target);
    return checker.getExportsOfModule(target).flatMap((item) => referencedWriters(item, seen));
  }

  return (symbol: ts.Symbol): readonly Writer[] => {
    const cached = cache.get(symbol);
    if (cached) return cached;
    const found = referencedWriters(symbol, new Set());
    cache.set(symbol, found);
    return found;
  };
}

interface SourceSites {
  source: ts.SourceFile;
  file: string;
  writes: { node: ts.Node; target: WriteTarget; owner: ts.Symbol | undefined }[];
  imports: Set<ts.Symbol>;
}

function scanSources(program: ts.Program, root: string, rows: readonly StateWriteBoundary[]): SourceSites[] {
  const checker = program.getTypeChecker();
  const writerSources = new Set(rows.flatMap(configuredWriterFiles)
    .map(({ file }) => program.getSourceFile(path.join(root, file))));
  const sites: SourceSites[] = [];
  for (const source of program.getSourceFiles()) {
    const file = path.relative(root, source.fileName).split(path.sep).join('/');
    const writes: SourceSites['writes'] = [];
    const imports: SourceSites['imports'] = new Set();
    function visit(node: ts.Node, owner?: ts.Symbol): void {
      const target = writeTarget(checker, node);
      if (target) writes.push({ node, target, owner });
      for (const forwarded of parameterWrites(checker, node)) writes.push({ node, target: forwarded, owner });
      const imported = importedSymbol(checker, node);
      if (imported) imports.add(imported);
      ts.forEachChild(node, (child) => visit(child, owner));
    }

    for (const statement of source.statements) {
      // A repo writer is declared as a top-level function or exported variable.
      if (writerSources.has(source) && ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          visit(declaration, checker.getSymbolAtLocation(declaration.name));
        }
      } else {
        const owner = writerSources.has(source) && ts.isFunctionDeclaration(statement) && statement.name
          ? checker.getSymbolAtLocation(statement.name)
          : undefined;
        visit(statement, owner);
      }
    }
    if (writes.length || imports.size) sites.push({ source, file, writes, imports });
  }
  return sites;
}

function verifyBoundary(
  program: ts.Program,
  root: string,
  boundary: StateWriteBoundary,
  sites = scanSources(program, root, [boundary]),
): string[] {
  const checker = program.getTypeChecker();
  const table = `${boundary.schema}.${boundary.table}`;
  const tableSource = program.getSourceFile(path.join(root, boundary.tableSource));
  const tableSymbol = tableSource && exportedSymbol(checker, tableSource, boundary.tableExport);
  if (!tableSymbol) return [`${table}: fix the missing table export in ${boundary.tableSource}`];

  const writerFiles = configuredWriterFiles(boundary);
  const files = writerFiles.map(({ file }) => file);
  if (new Set(files).size !== files.length) return [`${table}: list distinct writer files`];

  const problems: string[] = [];
  const writers = new Map<ts.Symbol, Writer>();
  const configured: Writer[] = [];
  for (const { file, writers: imports } of writerFiles) {
    const source = program.getSourceFile(path.join(root, file));
    if (!source) return [`${table}: fix the missing writer file ${file}`];
    for (const [name, expected] of Object.entries(imports)) {
      const label = writerFiles.length === 1 ? name : `${name} (${file})`;
      const writer: Writer = { source, label, expected, importers: new Set(), written: false };
      configured.push(writer);
      const symbol = exportedSymbol(checker, source, name);
      if (symbol?.valueDeclaration?.getSourceFile() === source) writers.set(symbol, writer);
      else problems.push(`${table}: restore ${label} or remove its stale writer row`);
    }
  }

  const matchesTable = writesTable(boundary, tableSymbol);
  const matchesWriters = importedWriters(checker, writers);
  for (const { source, file, writes, imports } of sites) {
    for (const { node, target, owner } of writes) {
      if (!matchesTable(target)) continue;
      const writer = owner && writers.get(owner);
      if (writer?.source === source) writer.written = true;
      else if (!boundary.writeExceptions.includes(file)) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
        problems.push(`${file}:${line + 1}: route the ${table} write through a listed writer in ${files.join(' or ')}`);
      }
    }

    for (const symbol of imports) {
      for (const writer of matchesWriters(symbol)) writer.importers.add(file);
    }
  }

  for (const { label, expected, importers: actual, written } of configured) {
    if (!written) problems.push(`${table}: restore the write in ${label} or remove its stale writer row`);
    for (const file of actual) {
      if (!expected.includes(file)) problems.push(`${file}: remove the import or re-export of ${label}; use the owning module's application seam`);
    }
    for (const file of expected) {
      if (!actual.has(file)) problems.push(`${file}: restore the import of ${label} or remove this stale importer row`);
    }
  }
  return problems.sort();
}

function genericFixtureTables(program: ts.Program): string[] {
  const source = program.getSourceFile(path.join(SRC, SCALE_FIXTURES));
  const alias = source?.statements.find(
    (statement) => ts.isTypeAliasDeclaration(statement) && statement.name.text === 'GenericFixtureTable',
  );
  if (!alias || !ts.isTypeAliasDeclaration(alias)) {
    throw new Error(`${SCALE_FIXTURES}: restore the GenericFixtureTable declaration or update its boundary check`);
  }
  const names = ts.isUnionTypeNode(alias.type) ? alias.type.types : [alias.type];
  return names.map((name) => {
    if (ts.isLiteralTypeNode(name) && ts.isStringLiteral(name.literal) &&
      /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/.test(name.literal.text)
    ) {
      return name.literal.text;
    }
    throw new Error(`${SCALE_FIXTURES}: GenericFixtureTable must list literal schema.table names`);
  });
}

describe('state write boundary (#4031)', () => {
  let program: ts.Program | undefined;
  let sites: SourceSites[] | undefined;
  let seedTables: string[] | undefined;
  it.each(boundaries.map((boundary) => [`${boundary.schema}.${boundary.table}`, boundary] as const))(
    'pins %s writes and writer imports',
    (table, boundary) => {
      // Use product and seed sources as roots so both scans skip test fixtures
      // while the checker can still follow local schema and writer re-exports.
      program ??= ts.createProgram(
        ts.sys.readDirectory(SRC, ['.ts', '.tsx', '.mts', '.cts'], ['**/__tests__/**', '**/test-support/**']),
        compilerOptions,
      );
      sites ??= scanSources(program, SRC, boundaries);
      expect(verifyBoundary(program, SRC, boundary, sites)).toEqual([]);
      seedTables ??= genericFixtureTables(program);
      expect(
        seedTables,
        `${SCALE_FIXTURES}: remove ${table} from GenericFixtureTable and use a dedicated insert`,
      ).not.toContain(table);
    },
    SOURCE_SCAN_TIMEOUT_MS,
  );
});

describe('state write boundary SQL scan', () => {
  const boundary: StateWriteBoundary = {
    schema: 'finding',
    table: 'findings',
    tableSource: 'schema.ts',
    tableExport: 'findings',
    writerFile: 'schema.ts',
    writers: {},
    writeExceptions: [],
  };
  const boundaryWithInserts = { ...boundary, includeInserts: true };

  it.each([
    ['UPDATE with a direct table import', 'sql`UPDATE ${findings} SET status = ${status}`', true],
    ['DELETE with an aliased table import', 'sql`DELETE FROM ${aliasedFindings}`', true],
    ['UPDATE with a namespace table import', 'sql`UPDATE ${schema.findings} SET status = ${status}`', true],
    ['DELETE with a namespace element access', 'sql`DELETE FROM ${schema["findings"]}`', true],
    ['a table interpolation in a read', 'sql`SELECT * FROM ${findings} FOR UPDATE`', false],
    ['a Drizzle read through a local const chain', 'const table = findings; const alias = table; db.select().from(alias)', false],
    ['a Drizzle INSERT through a local const chain', 'const table = aliasedFindings; const alias = table; db.insert(alias)', true, boundaryWithInserts],
    ['a Drizzle UPDATE through a local const', 'const table = schema.findings; db.update(table)', true],
    ['a Drizzle DELETE through a local const', 'const table = findings; db.delete(table)', true],
    ['a table handed to a helper that writes it', 'function bump(tx, table) { return tx.insert(table); } bump(db, findings)', true, boundaryWithInserts],
    ['a table handed to a helper that reads it', 'const peek = (tx, table) => tx.select().from(table); peek(db, findings)', false, boundaryWithInserts],
    ['a different table symbol', 'sql`DELETE FROM ${schema.other}`', false],
    ['a diagnostic error', "throw new Error('Could not update finding.findings')", false],
    ['a diagnostic log', 'logger.error(`Could not update finding.findings: ${reason}`)', false],
    ['an unused SQL string', "const statement = 'DELETE FROM finding.findings'", false],
    ['a Drizzle tag with literal SQL', 'sql`UPDATE finding.findings SET status = ${status}`', true],
    ['a query string', 'pool.query(\'DELETE FROM "finding"."findings"\')', true],
    ['an execute template', 'db.execute(`UPDATE finding.findings SET status = ${status}`)', true],
    ['a query const', "const statement = 'DELETE FROM finding.findings'; pool.query(statement)", true],
    ['an execute const', 'const statement = `DELETE FROM finding.findings WHERE id = ${id}`; db.execute(statement)', true],
    ['a Drizzle raw string', "db.execute(sql.raw('DELETE FROM finding.findings'))", true],
    ['INSERT with a table import', 'sql`INSERT INTO ${findings} DEFAULT VALUES`', true, boundaryWithInserts],
    ['INSERT with a literal sql.raw table hole', "sql`INSERT INTO ${sql.raw('\"finding\".\"findings\"')} DEFAULT VALUES`", true, boundaryWithInserts],
    ['a read with a literal sql.raw table hole', "sql`SELECT * FROM ${sql.raw('finding.findings')}`", false, boundaryWithInserts],
    ['INSERT after a SQL line comment', 'sql`-- Seed a row\nINSERT INTO finding.findings DEFAULT VALUES`', true, boundaryWithInserts],
    ['an INSERT query const', `const statement = 'INSERT INTO "finding"."findings" DEFAULT VALUES'; pool.query(statement)`, true, boundaryWithInserts],
    ['an INSERT execute template', 'db.execute(`INSERT INTO finding.findings VALUES (${id})`)', true, boundaryWithInserts],
    ['an INSERT raw string', "db.execute(sql.raw('INSERT INTO finding.findings DEFAULT VALUES'))", true, boundaryWithInserts],
    ['a diagnostic INSERT string', "logger.error('INSERT INTO finding.findings failed')", false, boundaryWithInserts],
    ['an INSERT in a SQL line comment', 'sql`-- INSERT INTO finding.findings DEFAULT VALUES\nSELECT 1`', false, boundaryWithInserts],
    ['an INSERT for a boundary that only pins updates and deletes', 'sql`INSERT INTO finding.findings DEFAULT VALUES`', false],
    ['a named Drizzle alias', 'import { sql as statement } from "drizzle-orm"; statement`UPDATE "finding"."findings" SET status = ${status}`', true],
    ['a Drizzle namespace tag', 'import * as orm from "drizzle-orm"; orm.sql`DELETE FROM "finding"."findings"`', true],
    ['a direct raw call through a named Drizzle alias', 'import { sql as statement } from "drizzle-orm"; statement.raw(\'DELETE FROM "finding"."findings"\')', true],
    ['a raw table interpolation through a named Drizzle alias', 'import { sql as statement } from "drizzle-orm"; sql`DELETE FROM ${statement.raw(\'"finding"."findings"\')}`', true],
    ['a direct raw call through a Drizzle namespace', 'import * as orm from "drizzle-orm"; orm.sql.raw(\'DELETE FROM "finding"."findings"\')', true],
    ['a raw table interpolation through a Drizzle namespace', 'import * as orm from "drizzle-orm"; orm.sql`DELETE FROM ${orm.sql.raw(\'"finding"."findings"\')}`', true],
    ['a shadowed Drizzle alias', 'import { sql as statement } from "drizzle-orm"; function log(statement) { statement`DELETE FROM finding.findings`; statement.raw("DELETE FROM finding.findings"); }', false],
    ['a local namespace lookalike', 'const orm = { sql: logger }; orm.sql`DELETE FROM finding.findings`; orm.sql.raw("DELETE FROM finding.findings");', false],
    ['UPDATE ONLY with a qualified table', 'sql`UPDATE ONLY "finding"."findings" SET status = ${status}`', true],
    ['DELETE FROM ONLY with a qualified table', 'sql`DELETE FROM ONLY "finding"."findings"`', true],
    ['a tag imported from drizzle-orm/sql', 'import { sql as statement } from "drizzle-orm/sql"; statement`UPDATE "finding"."findings" SET status = ${status}`', true],
    ['a raw call imported from drizzle-orm/sql/sql', 'import { sql as statement } from "drizzle-orm/sql/sql"; statement.raw(\'DELETE FROM "finding"."findings"\')', true],
    ['a local const sql bound to the Drizzle import', 'import { sql as statement } from "drizzle-orm"; { const sql = statement; sql`DELETE FROM finding.findings`; }', true],
  ] as const)('scans %s', (_label, code, writes, scanBoundary: StateWriteBoundary = boundary) => {
    const sources = new Map([
      [path.join(SRC, boundary.tableSource), 'export const findings = {}; export const other = {};'],
      [path.join(SRC, 'consumer.ts'), `
        import { sql } from 'drizzle-orm';
        import { findings, findings as aliasedFindings } from './schema.js';
        import * as schema from './schema.js';
        ${code}
      `],
    ]);
    const host = ts.createCompilerHost(compilerOptions);
    const fileExists = host.fileExists;
    host.fileExists = (file) => sources.has(file) || fileExists(file);
    host.getSourceFile = (file, languageVersion) => {
      const source = sources.get(file);
      return source === undefined ? undefined : ts.createSourceFile(file, source, languageVersion);
    };
    const program = ts.createProgram([...sources.keys()], compilerOptions, host);

    expect(verifyBoundary(program, SRC, scanBoundary)).toEqual(
      writes ? [expect.stringContaining('route the finding.findings write')] : [],
    );
  });
});

describe('state write boundary writer identity', () => {
  const boundary: StateWriteBoundary = {
    schema: 'finding',
    table: 'findings',
    tableSource: 'schema.ts',
    tableExport: 'findings',
    writerFiles: [
      { file: 'request.ts', writers: { write: ['request-action.ts'] } },
      { file: 'decision.ts', writers: { write: ['decision-action.ts'] } },
    ],
    splitReason: 'Request and decision have separate authorities.',
    writeExceptions: [],
  };

  it.each([
    ['keeps same-named writers distinct', 'decision', true, []],
    ['rejects a same-named import from the wrong file', 'request', true, [
      'decision-action.ts: remove the import or re-export of write (request.ts); use the owning module\'s application seam',
      'decision-action.ts: restore the import of write (decision.ts) or remove this stale importer row',
    ]],
    ['requires a write by each listed declaration', 'decision', false, [
      'finding.findings: restore the write in write (decision.ts) or remove its stale writer row',
    ]],
  ] as const)('%s', (_label, decisionImport, decisionWrites, problems) => {
    const writer = "import { findings } from './schema.js'; export function write()";
    const body = '{ db.update(findings); }';
    const sources = new Map([
      [path.join(SRC, 'schema.ts'), 'export const findings = {};'],
      [path.join(SRC, 'request.ts'), writer + body],
      [path.join(SRC, 'decision.ts'), writer + (decisionWrites ? body : '{}')],
      [path.join(SRC, 'request-action.ts'), "import { write } from './request.js';"],
      [path.join(SRC, 'decision-action.ts'), `import { write } from './${decisionImport}.js';`],
    ]);
    const host = ts.createCompilerHost(compilerOptions);
    const fileExists = host.fileExists;
    host.fileExists = (file) => sources.has(file) || fileExists(file);
    host.getSourceFile = (file, languageVersion) => {
      const source = sources.get(file);
      return source === undefined ? undefined : ts.createSourceFile(file, source, languageVersion);
    };
    const program = ts.createProgram([...sources.keys()], compilerOptions, host);

    expect(verifyBoundary(program, SRC, boundary)).toEqual(problems);
  });
});
