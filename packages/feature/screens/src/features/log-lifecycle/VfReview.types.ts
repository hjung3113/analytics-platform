import {
  VF_DECISION_CONFLICT_CODES, VF_ITEM_DECISION_CHOICES, VF_REVIEW_EXCEPTIONS,
  type VfApplyState, type VfDecisionConflictCode, type VfLogRef, type VfReadDecisionClass, type VfRecommendation, type VfReviewKind, type VfReviewState, type VfWaitingReason,
} from '@ap/feature-shared';

/** The server's exception chips (`VF_REVIEW_EXCEPTIONS`, shared with its request schema). */
export const VF_EXCEPTIONS = VF_REVIEW_EXCEPTIONS;
export type VfException = typeof VF_EXCEPTIONS[number];
export type VfFilter = 'all' | 'pending';
/** Why every VF surface of a target is withdrawn: a read of it was refused, or the whole target answered `ok/null`. */
export type VfBlock = 'denied' | 'hidden';
export type VfTarget = { roundId: string; requestId: string; attemptId: string };
/** The server's decision choices (`VF_ITEM_DECISION_CHOICES`, shared with its schema and audit log); never a second list. */
export const VF_CHOICES = VF_ITEM_DECISION_CHOICES;
export type VfChoice = typeof VF_CHOICES[number];
/** The server's item-decision conflict codes (`VF_DECISION_CONFLICT_CODES`). */
export const VF_CONFLICT_CODES = VF_DECISION_CONFLICT_CODES;
export type VfConflictCode = VfDecisionConflictCode;
/** A memory-only draft, held by the Round's VF write controller for one generation (K6). */
export type VfDraft = { choice: VfChoice | ''; reason: string; baseVersion: number; baseBinding: VfBinding | null; conflict?: VfConflictCode | undefined };
export type VfDecision = { decisionId: string; choice: VfChoice; classification?: VfReadDecisionClass; actor: { id: string; displayName: string }; recordedAt: string; version: number };
export type VfBinding = {
  verdictRevision: string; snapshotDigest: string; claimDigest: string; membershipDigest: string; evidenceDigest: string; ruleDigest: string;
};
export type VfReference = {
  artifactId: string; sha256: string; mediaType: string; locator: string; contentClass: 'internal' | 'synthetic'; lineRange?: { start: number; end: number };
};
type Classification = { itemId: string; itemKind: 'single' | 'group'; reviewKind: VfReviewKind };
export type VfRow = VfTarget & Classification & {
  title?: string;
  projectId: string; modelId: string; modelCode: string; softwareLabel: string | null; roundSeq: number;
  reviewState: VfReviewState | 'missing'; stale: boolean; pending: boolean; waitingReason: VfWaitingReason | null;
  reasonReentryRequired: boolean;
  currentDecision: VfDecision | null; previousDecision: VfDecision | null; decisionVersion: number; validationIssueId: string | null;
  confirmedDefect: boolean; staleReconfirmEligible: boolean; applyState: VfApplyState;
};
export type VfDetail = VfRow & {
  binding: VfBinding; reason: string | null; holdReasonCode?: string | null; candidateReasonCode?: string | null;
  stableKey?: string | null; recommendation?: VfRecommendation | null; logRefs?: VfLogRef[];
  contentRef?: VfReference | null; membersRef?: VfReference | null; evidenceRefs: VfReference[];
  ruleResultIds: string[]; checkIds: string[]; memberCount: number; decisions: (VfDecision & { reason: string })[]; hasMoreDecisions: boolean;
};
export type VfCounts = Record<VfFilter | VfException, number>;
export type VfFrozenDecision = { itemId: string; decisionId: string; decisionVersion: number; decisionDigest: string };
export type VfFollowup = {
  followupId: string; kind: 'apply' | 'remerge'; state: 'queued' | 'claimed' | 'succeeded' | 'failed' | 'expired' | 'cancelled' | 'reason_reentry_required';
  verdictRevision: string; decisionSetDigest: string | null; createdAt: string; requestedByActorId: string;
  cancelledAt: string | null; cancelledByActorId: string | null; attemptNo: number; waitingReason?: 'worker_capability' | null; failureCode: string | null;
  unchanged: boolean; late: boolean; exportDigest: string | null; reportRef: VfReference | null; frozenDecisions: VfFrozenDecision[] | null;
};
export type VfReview = {
  verdictRevision: string | null; decisionSetDigest: string | null; counts: VfCounts; rows: VfRow[]; selected: VfDetail | null; nextCursor: string | null;
  followups: { open: VfFollowup | null; lastSuccessfulApply: VfFollowup | null; history: VfFollowup[]; hasMoreHistory: boolean; updateNeeded: boolean };
  apply: { included: (Classification & { decision: VfDecision | null })[]; excluded: (Classification & { reason: VfException | 'pending' | 'reason_reentry_required' })[]; missingCount: number };
  canDecide: boolean; canRequestFollowup: boolean;
};
/** What the badge and the header/Gate summaries draw: one answered revision, of the VF tab's own read while it is open, else of the summary read. */
export type VfOverview = { verdictRevision: string; counts: VfCounts; updateNeeded: boolean };
