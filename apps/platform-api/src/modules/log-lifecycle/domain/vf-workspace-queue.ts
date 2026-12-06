import { sameVfReviewBinding } from './vf-followup.js';

type BindingDigests = Parameters<typeof sameVfReviewBinding>[2];
export type WaitingItemBinding = BindingDigests & { reviewState: 'decidable' | 'hold' };
export type PredecessorWaitingItem = WaitingItemBinding & { waitingSince: Date };

/** O(1) waiting-run start at snapshot publication: inherit from the immediate predecessor when decidable and all five digests match. */
export function vfNextWaitingSince(
  current: WaitingItemBinding & { recordedAt: Date },
  predecessor: PredecessorWaitingItem | null | undefined,
): Date {
  if (
    current.reviewState === 'decidable' &&
    predecessor?.reviewState === 'decidable' &&
    sameVfReviewBinding(predecessor, predecessor, current)
  ) {
    return predecessor.waitingSince;
  }
  return current.recordedAt;
}

export function vfQueueReconfirmation<D>(
  row: { staleReconfirmEligible: boolean; previousDecision: D | null }, roundStatus: 'open' | 'closed',
) {
  return row.staleReconfirmEligible && row.previousDecision
    ? { decision: row.previousDecision, roundClosed: roundStatus === 'closed' }
    : null;
}
