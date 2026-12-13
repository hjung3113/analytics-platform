import type { PatchVocRequest } from '@ap/feature-shared';
import type { VocTriageState } from '@ap/feature-shared/enums';

type ReviewRequest = Pick<
  PatchVocRequest,
  'postpone_review' | 'restore_review_postponed_at' | 'triage_state'
>;

export function judgeReviewRequest(current: VocTriageState, input: ReviewRequest) {
  if (input.postpone_review !== undefined && input.triage_state !== undefined) {
    return 'combined_postpone_and_triage';
  }
  if (input.restore_review_postponed_at !== undefined) {
    if (input.triage_state !== 'untriaged') return 'restore_requires_untriaged';
    if (current === 'untriaged') return 'restore_requires_previous_triage';
  }
  if (input.postpone_review === true && current !== 'untriaged') return 'cannot_postpone';
  return 'allowed';
}

export function reviewPostponeOutcome(
  current: VocTriageState,
  postponedAt: Date | null,
  input: ReviewRequest,
) {
  if (input.restore_review_postponed_at !== undefined) return 'restore';
  if (input.postpone_review === true) return 'set';
  if (input.postpone_review === false && current === 'untriaged' && postponedAt !== null) {
    return 'explicit_clear';
  }
  if (input.triage_state !== undefined && input.triage_state !== current && input.triage_state !== 'untriaged') {
    return 'clear_on_transition';
  }
  return 'unchanged';
}

export function canEditVocDescription(current: VocTriageState): boolean {
  return current === 'untriaged';
}
