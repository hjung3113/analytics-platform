// Single source of truth for shared API types, zod schemas, and enum constants.
// Apps consume from @ap/feature-shared. Slice 0 is intentionally empty; Slice 1 fills
// in core.Workspace, core.Actor, core.RoleLevel, core.PermissionScope.
export * from './enums/index.js';
export * from './enums/capabilities.js';
export { CAPABILITY_LABELS, CAPABILITY_LABELS_EN } from './enums/capability-labels.js';
export * from './enums/audit-events.js';
export * from './errors/codes.js';
export * from './entity-links.js';
export * from './permissions/index.js';
export { isClosedProjectStage, VALIDATION_ISSUE_STATES } from './audit/log-lifecycle.js';
export type {
  DiagnosticBodyState, DiagnosticIdentity, DiagnosticItem, DiagnosticList, DiagnosticListRow, DiagnosticTable,
  EvidenceStateRow, ExcerptState, OpinionEvidence, OpinionScale, SourceState,
} from './lifecycle-request-reads.js';
export * from './audit/voc.js';
export * from './audit/attachments.js';
export * from './audit/survey.js';
export * from './audit/analytics-area.js';
export * from './audit/log-knowledge-catalog.js';
export * from './audit/entity-link.js';
export * from './audit/finding.js';
export * from './audit/managed-system.js';
export * from './audit/permission.js';
export * from './audit/task-request.js';
export * from './audit/task.js';
export * from './audit/milestone.js';
export * from './audit/voc-cluster.js';
export * from './audit/voc-cluster-suggestion.js';
export * from './audit/workspace-settings.js';
export * from './audit/platform-saved-view.js';
export * from './audit/platform-share-snapshot.js';
export * from './audit/log-explorer.js';
export * from './audit/eqv.js';
export * from './entity-links.js';
export * from './platform-systems.js';
export {
  VALIDATION_ISSUE_ACTIVITY_CATEGORIES,
  VALIDATION_ISSUE_ACTIVITY_KINDS_BY_CATEGORY,
  type ValidationIssueActivityCategory,
  type ValidationIssueActivityEntry,
  type ValidationIssueActivityPage,
  type ValidationIssueActivityParams,
  type ValidationIssueActivityResponse,
} from './validation-issue-activity.js';
export * from './validation-issue-limits.js';
export * from './project-materials.js';
export { FILE_NAME_MATCH_MIN_CHARS, fileDeleteReason, projectMaterialDeleteReason, reasonHasEmail, reasonNamesFile } from './file-delete-reason.js';
export { prose } from './prose.js';
export { parseResultRecipient } from './result-recipient.js';
export { SECRET_PATTERNS, cleanText, findSecretPattern, looksSecret, oneLine } from './secret-text.js';
export { unsafeText } from './text-safety.js';
export {
  KNOWLEDGE_ITEM_ACTIVITY_CATEGORIES,
  KNOWLEDGE_ITEM_ACTIVITY_KINDS_BY_CATEGORY,
  KNOWLEDGE_ITEM_ACTIVITY_LIMITS,
  KNOWLEDGE_ITEM_FILES_PER_ATTACH,
  type KnowledgeItemActivityCategory,
  type KnowledgeItemActivityEntry,
  type KnowledgeItemActivityPage,
  type KnowledgeItemActivityParams,
  type KnowledgeItemActivityResponse,
  type KnowledgeItemAttachFilesInput,
  type KnowledgeItemAttachFilesResult,
  type KnowledgeItemCommentInput,
  type KnowledgeItemCommentResult,
} from './knowledge-item-activity.js';
export * from './vf-review.js';
export * from './findings/index.js';
export * from './task-requests/index.js';
export * from './tasks/index.js';
export * from './milestones/index.js';
export * from './voc-clusters/index.js';
export * from './vocs/index.js';
export * from './rich-content/index.js';
export * from './auth/list-actors.js';
export * from './surveys/results.js';
export * from './surveys/dto.js';
export * from './surveys/list.js';
export * from './surveys/starting-point.js';
export * from './surveys/templates.js';
export * from './surveys/copy-source.js';
export * from './surveys/respondent.js';
export * from './surveys/create-finding.js';
export * from './surveys/follow-up.js';
export * from './dashboard.js';
export * from './notifications.js';
export * from './nav.js';

export * from './list-page.js';

export * from './managed-system-diagnostics.js';
export * from './registry-lists.js';
export * from './surveys/evidence-candidates.js';
export * from './enums/api-token-bundles.js';
export * from './api-tokens.js';
