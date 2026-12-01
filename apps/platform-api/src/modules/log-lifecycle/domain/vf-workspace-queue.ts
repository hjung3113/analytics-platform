import { sameVfReviewBinding } from './vf-followup.js';

type WaitingBinding = Parameters<typeof sameVfReviewBinding>[2] & { recordedAt: Date };
type PriorWaitingBinding = WaitingBinding & { distance: number; reviewState: 'decidable' | 'hold' };

/** Ancestors are nearest first. A missing item leaves a gap in chain distance. */
export function vfWaitingSince(tip: WaitingBinding, ancestors: readonly PriorWaitingBinding[]): Date {
  let since = tip.recordedAt;
  let distance = 1;
  for (const ancestor of ancestors) {
    if (ancestor.distance !== distance || ancestor.reviewState !== 'decidable' ||
        !sameVfReviewBinding(ancestor, ancestor, tip)) break;
    since = ancestor.recordedAt;
    distance++;
  }
  return since;
}

export function vfQueueReconfirmation<D>(
  row: { staleReconfirmEligible: boolean; previousDecision: D | null }, roundStatus: 'open' | 'closed',
) {
  return row.staleReconfirmEligible && row.previousDecision
    ? { decision: row.previousDecision, roundClosed: roundStatus === 'closed' }
    : null;
}
