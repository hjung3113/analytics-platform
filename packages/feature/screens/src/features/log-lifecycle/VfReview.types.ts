import { VF_ITEM_DECISION_CHOICES } from '@ap/feature-shared';

export const VF_EXCEPTIONS = ['stale', 'hold', 'missing'] as const;
export type VfException = typeof VF_EXCEPTIONS[number];
export type VfFilter = 'all' | 'pending';
export type VfTarget = { roundId: string; requestId: string; attemptId: string };
/** The server's decision choices (`VF_ITEM_DECISION_CHOICES`, shared with its schema and audit log); never a second list. */
export const VF_CHOICES = VF_ITEM_DECISION_CHOICES;
export type VfChoice = typeof VF_CHOICES[number];
export const VF_CONFLICT_CODES = ['decision_id_reused', 'item_not_decidable', 'binding_stale', 'supersedes_mismatch'] as const;
export type VfConflictCode = typeof VF_CONFLICT_CODES[number];
/** One target's draft owner: drafts are keyed by session, Workspace, request and attempt (and item), and die with the target. */
export type VfDraftScope = { sessionGeneration: string; workspaceId: string; requestId: string; attemptId: string };
export type VfDraft = { choice: VfChoice | ''; reason: string; baseVersion: number; baseBinding: VfBinding | null; conflict?: VfConflictCode | undefined };
/**
 * What a saved decision shows until the next item opens: `next` (the scan opened a pending item), `done` (the latest read
 * confirms `counts.pending === 0`), `saved` (nothing found, but pending items remain) or `scanFailed` (the scan's read failed).
 */
export type VfCompletion = { itemId: string; status: 'next' | 'done' | 'saved' | 'scanFailed' };
export type VfDecision = { decisionId: string; choice: VfChoice; actor: { id: string; displayName: string }; recordedAt: string; version: number };
export type VfBinding = {
  verdictRevision: string; snapshotDigest: string; claimDigest: string; membershipDigest: string; evidenceDigest: string; ruleDigest: string;
};
export type VfReference = {
  artifactId: string; sha256: string; mediaType: string; locator: string; contentClass: 'internal' | 'synthetic'; lineRange?: { start: number; end: number };
};
type Classification = { itemId: string; itemKind: 'single' | 'group'; reviewKind: 'defect_candidate' | 'review_candidate' };
export type VfRow = VfTarget & Classification & {
  projectId: string; modelId: string; modelCode: string; softwareLabel: string | null; roundSeq: number;
  reviewState: 'decidable' | 'hold' | 'missing'; stale: boolean; pending: boolean; waitingReason: 'undecided' | 'binding_changed' | null;
  currentDecision: VfDecision | null; previousDecision: VfDecision | null; decisionVersion: number; validationIssueId: string | null;
  confirmedDefect: boolean; staleReconfirmEligible: boolean; applyState: 'unapplied' | 'applied' | 'changed';
};
export type VfDetail = VfRow & {
  binding: VfBinding; reason: string | null; holdReasonCode?: string | null; candidateReasonCode?: string | null;
  contentRef?: VfReference | null; membersRef?: VfReference | null; evidenceRefs: VfReference[];
  ruleResultIds: string[]; checkIds: string[]; memberCount: number; decisions: (VfDecision & { reason: string })[]; hasMoreDecisions: boolean;
};
export type VfCounts = Record<VfFilter | VfException, number>;
export type VfFrozenDecision = { itemId: string; decisionId: string; decisionVersion: number; decisionDigest: string };
export type VfFollowup = {
  followupId: string; kind: 'apply' | 'remerge'; state: 'queued' | 'claimed' | 'succeeded' | 'failed' | 'expired' | 'cancelled';
  verdictRevision: string; decisionSetDigest: string | null; createdAt: string; requestedByActorId: string;
  cancelledAt: string | null; cancelledByActorId: string | null; attemptNo: number; failureCode: string | null;
  unchanged: boolean; late: boolean; exportDigest: string | null; reportRef: VfReference | null; frozenDecisions: VfFrozenDecision[] | null;
};
export type VfReview = {
  verdictRevision: string | null; decisionSetDigest: string | null; counts: VfCounts; rows: VfRow[]; selected: VfDetail | null; nextCursor: string | null;
  followups: { open: VfFollowup | null; lastSuccessfulApply: VfFollowup | null; history: VfFollowup[]; hasMoreHistory: boolean; updateNeeded: boolean };
  apply: { included: (Classification & { decision: VfDecision | null })[]; excluded: (Classification & { reason: VfException | 'pending' })[]; missingCount: number };
  canDecide: boolean; canRequestFollowup: boolean;
};
/** What the badge and the header/Gate summaries draw: one answered revision, of the VF tab's own read while it is open, else of the summary read. */
export type VfOverview = { verdictRevision: string; counts: VfCounts; updateNeeded: boolean };
