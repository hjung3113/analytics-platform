import { roundLogEntryPreviewEndpoint } from './round-log-entry-preview.js';
import { roundLogFileDeleteAction } from './round-log-file-delete.js';
import { roundLogInspectEndpoint } from './round-log-inspect.js';
import { projectMaterialActions } from './project-material-actions.js';
import { vfReviewEndpoint } from './vf-review-endpoint.js';
import { vfWorkspaceQueueEndpoints } from './vf-workspace-queue-endpoints.js';
import { vfItemDecisionAction, VF_ITEM_DECIDE_PERMISSION } from './vf-item-decision-action.js';
import { vfFollowupActions, VF_FOLLOWUP_REQUEST_PERMISSION } from './vf-followup-actions.js';
import { validationIssueActions, VALIDATION_ISSUE_PERMISSIONS } from './validation-issue-actions.js';
import { issueAttachmentPreviewEndpoint } from './validation-issue-preview.js';
import { vfItemIssueActions } from './vf-item-issue-actions.js';
import { lifecycleReplayJudges } from './replay-judges.js';
import type { MenuDispatchContribution } from '../menu-dispatch/types.js';
import type { LogLifecycleContributionDeps } from './deps.js';
import { LIFECYCLE_GATE_MENU_PERMISSION, LIFECYCLE_GATE_PERMISSION, gateActions } from './gate-actions.js';
import { lifecycleEndpoints } from './lifecycle-endpoints.js';
import { LIFECYCLE_PROJECT_MENU_PERMISSION, LIFECYCLE_PROJECT_PERMISSION, projectActions } from './project-actions.js';
import { requestActions } from './request-actions.js';
import { requestEndpoints } from './request-endpoints.js';
import { LIFECYCLE_ROUND_MENU_PERMISSION, LIFECYCLE_ROUND_PERMISSION, roundActions } from './round-actions.js';

export function buildLogLifecycleContribution(deps: LogLifecycleContributionDeps) {
  return {
    endpoints: [
      ...lifecycleEndpoints(deps),
      ...requestEndpoints(deps),
      vfReviewEndpoint(deps),
      ...vfWorkspaceQueueEndpoints(deps),
      issueAttachmentPreviewEndpoint(deps),
      roundLogInspectEndpoint(deps),
      roundLogEntryPreviewEndpoint(deps),
    ],
    replayJudges: lifecycleReplayJudges,
    actions: [
      ...projectActions(deps), ...roundActions(deps), ...requestActions(deps), ...gateActions(deps),
      ...validationIssueActions(deps),
      ...projectMaterialActions(deps),
      roundLogFileDeleteAction(deps),
      vfItemDecisionAction(deps),
      ...vfItemIssueActions(deps),
      ...vfFollowupActions(deps),
    ],
    permissions: [
      { permission: LIFECYCLE_PROJECT_MENU_PERMISSION, capability: LIFECYCLE_PROJECT_PERMISSION },
      { permission: LIFECYCLE_ROUND_MENU_PERMISSION, capability: LIFECYCLE_ROUND_PERMISSION },
      { permission: LIFECYCLE_GATE_MENU_PERMISSION, capability: LIFECYCLE_GATE_PERMISSION },
      ...VALIDATION_ISSUE_PERMISSIONS,
      VF_ITEM_DECIDE_PERMISSION,
      VF_FOLLOWUP_REQUEST_PERMISSION,
    ],
  } satisfies MenuDispatchContribution;
}

export const logLifecycleContribution: (deps: LogLifecycleContributionDeps) => MenuDispatchContribution = buildLogLifecycleContribution;

export { issueAttachmentParent, projectAttachmentParent, roundAttachmentParent, roundLogAttachmentParent } from './attachment-parent.js';
export type { LogLifecycleContributionDeps, LogLifecycleDeps } from './deps.js';
export { sampleManifestDigest, parseSampleSet } from './domain/sample-set.js';
export type { SampleSet } from './domain/sample-set.js';
export { LOG_MODELS_MENU_ID, LOG_VALIDATION_REQUESTS_MENU_ID } from './menu.js';
export { VALIDATION_QUEUE_ROUTE_PREFIX, VALIDATION_WORKER_SCOPE, workerRoutes } from './worker-routes.js';
export { attemptOwner } from './repositories/queue-write.js';
export { createQueueService } from './queue-service.js';
export type { QueueService } from './queue-service.js';
export { LIFECYCLE_PROJECT_MENU_PERMISSION, LIFECYCLE_PROJECT_PERMISSION } from './project-actions.js';
export { LIFECYCLE_ROUND_MENU_PERMISSION, LIFECYCLE_ROUND_PERMISSION } from './round-actions.js';
export { LIFECYCLE_GATE_MENU_PERMISSION, LIFECYCLE_GATE_PERMISSION } from './gate-actions.js';
export { readRoundEvidenceLinks, type RoundEvidenceLink } from './round-evidence-links.js';
export { EXCERPT_PURGE_CRON, EXCERPT_PURGE_QUEUE, purgeExpiredExcerpts, registerExcerptPurge } from './excerpt-purge-job.js';
export { roundEvidenceRefIntake } from './round-evidence-ref-intake.js';
export type {
  RoundEvidenceRefAttachInput,
  RoundEvidenceRefAttachResult,
  RoundEvidenceRefIntake,
  RoundEvidenceRefIntakeDeps,
} from './round-evidence-ref-intake.js';
export type { RoundEvidenceRefInput } from './domain/evidence-ref-intake.js';
export { lifecycleRoundRead } from './round-read-port.js';
export type { LifecycleRoundRead } from './round-read-port.js';
export { lifecycleEvidenceRead } from './evidence-link-read-port.js';
export type { EvidenceLinkResult, EvidenceLinkRound, EvidenceLinks, LifecycleEvidenceRead } from './evidence-link-read-port.js';
export { EVIDENCE_LINK_PAGE_SIZE_MAX, EVIDENCE_LINK_PARAM_KEYS, parseEvidenceLinkParams } from './domain/evidence-link-params.js';
export type { EvidenceLinkQuery } from './domain/evidence-link-params.js';
export { SUITE_REQUEST_PRIORITY, lifecycleSuiteRequests, suiteRequestDigest } from './suite-request-port.js';
export type { SuiteRequestPort, SuiteRequestRegistration, SuiteRequestState } from './suite-request-port.js';
export { lifecycleSuiteResults } from './suite-result-read-port.js';
export type { SuiteObservedResult, SuiteObservedRule, SuiteResultReadPort } from './suite-result-read-port.js';
export { createVfFollowupWorkerService } from './vf-followup-worker-service.js';
export { createVfReviewSnapshotService } from './vf-review-snapshot-service.js';
export { currentVfReviewSnapshot, vfReviewItemsById } from './repositories/vf-review-snapshots.js';
export type { VfReviewSnapshotRow, VfReviewItemRow } from './repositories/vf-review-snapshots.js';
export type { VfArtifactRef, VfReviewItem, VfReviewSnapshotBody, VfReviewSnapshotReceipt } from './domain/vf-review-snapshot.js';
export { currentVfDecisionBindings, currentVfItemDecisions } from './repositories/vf-item-decisions.js';
export { readVfFollowups } from './repositories/vf-followups.js';
export { applicableVfDecisions, vfDecisionSetDigest } from './domain/vf-followup.js';

export { createWorkerRoundLogReader } from './worker-round-log.js';
