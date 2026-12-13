import type { TaskRequestStatus } from '@ap/feature-shared/enums';

export type TaskRequestDecisionAction = 'approve' | 'reject' | 'request_more_evidence';

const reviewTransitions: Record<
  TaskRequestDecisionAction,
  { targetStatus: TaskRequestStatus; allowedSources: readonly TaskRequestStatus[] }
> = {
  approve: { targetStatus: 'approved', allowedSources: ['pending_review', 'needs_more_evidence'] },
  reject: { targetStatus: 'rejected', allowedSources: ['pending_review', 'needs_more_evidence'] },
  request_more_evidence: { targetStatus: 'needs_more_evidence', allowedSources: ['pending_review'] },
};

export function decideTaskRequestReview(
  from: TaskRequestStatus,
  action: TaskRequestDecisionAction,
): { targetStatus: TaskRequestStatus; verdict: 'allowed' | 'unchanged' | 'invalid_transition' } {
  const { targetStatus, allowedSources } = reviewTransitions[action];
  if (from === targetStatus) return { targetStatus, verdict: 'unchanged' };
  return { targetStatus, verdict: allowedSources.includes(from) ? 'allowed' : 'invalid_transition' };
}
