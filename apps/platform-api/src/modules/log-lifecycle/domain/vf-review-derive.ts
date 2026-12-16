import type { VfApplyState, VfDecisionClass, VfReviewException, VfReviewKind, VfWaitingReason } from '@ap/feature-shared';

import { applicableVfDecision, sameVfReviewBinding, vfDecisionSetDigest, type VfFrozenDecision } from './vf-followup.js';
import { vfReasonNeedsReentry } from './vf-human-input.js';
import { isVfDefectDecision, type VfDecisionInput } from './vf-item-decision.js';
import type { VfReviewItem } from './vf-review-snapshot.js';

type Item = Parameters<typeof applicableVfDecision>[0] & Pick<VfReviewItem, 'itemKind'> & { reviewKind: VfReviewKind; title?: string | null | undefined };
type ReviewState = Item['reviewState'] | 'missing';
type ClassifiedItem = Item | (Omit<Item, 'reviewState'> & { reviewState: 'missing' });
/**
 * `decidedReviewKind`: the raw `review_kind` of the item row at the decision's own `verdictRevision` (`null`: no such row). Every
 * production read supplies it; when it is absent the decision was made against this very item row, so the item's own kind is it.
 */
type Decision = NonNullable<Parameters<typeof applicableVfDecision>[1]> & Pick<VfDecisionInput, 'choice'> & {
  classification?: VfDecisionClass | null | undefined; decidedReviewKind?: VfReviewKind | null | undefined;
};
type RoundState = 'open' | 'closed';
type ApplyExclusionReason = 'missing' | 'hold' | 'stale' | 'pending' | 'reason_reentry_required';
type ApplyState = VfApplyState;
type WaitingReason = VfWaitingReason;

type LastApply = { verdictRevision: string; decisionSetDigest: string | null; frozenDecisions: readonly VfFrozenDecision[] | null };

function itemApplyState(frozen: VfFrozenDecision | undefined, applicable: VfFrozenDecision | null): ApplyState {
  if (!frozen) return 'unapplied';
  return applicable?.decisionId === frozen.decisionId && applicable.decisionVersion === frozen.decisionVersion
    ? 'applied' : 'changed';
}

/** `reason` is the pointer's stored reason; a pointer without one (a read that does not select it) never reads as refused. */
export function deriveVfReviewItem<D extends Decision & { reason?: string }>(
  item: ClassifiedItem, pointer: D | null, roundStatus: RoundState, frozen?: VfFrozenDecision,
) {
  const { itemId, title, itemKind, reviewKind, reviewState } = item;
  const stale = reviewState !== 'missing' && pointer !== null &&
    !sameVfReviewBinding(item, pointer);
  const currentDecision = reviewState !== 'missing' && !stale ? pointer : null;
  const previousDecision = currentDecision ? null : pointer;
  const pending = reviewState === 'decidable' && currentDecision === null;
  let waitingReason: WaitingReason | null = null;
  if (pending) waitingReason = stale ? 'binding_changed' : 'undecided';

  let applyDecision: VfFrozenDecision | null = null;
  let applyExclusionReason: ApplyExclusionReason | null = null;
  let reasonReentryRequired = false;
  if (reviewState === 'decidable') {
    applyDecision = applicableVfDecision(item, pointer);
    if (!applyDecision) applyExclusionReason = pointer ? 'stale' : 'pending';
    else if (pointer?.reason !== undefined && vfReasonNeedsReentry(pointer.reason)) {
      // The decision stays current and editable; only the apply set refuses its stored reason (LLC-18).
      reasonReentryRequired = true;
      applyDecision = null;
      applyExclusionReason = 'reason_reentry_required';
    }
  } else {
    applyExclusionReason = reviewState;
  }

  const decidableDefect = reviewState === 'decidable' && pointer !== null &&
    isVfDefectDecision(pointer, pointer.decidedReviewKind === undefined ? reviewKind : pointer.decidedReviewKind);
  return {
    itemId, ...(title == null ? {} : { title }), itemKind, reviewKind, reviewState, stale, pending, waitingReason, currentDecision, previousDecision,
    decisionVersion: pointer?.decisionVersion ?? 0, canDecide: roundStatus === 'open' && reviewState === 'decidable',
    confirmedDefect: decidableDefect && currentDecision !== null,
    staleReconfirmEligible: decidableDefect && stale,
    applyDecision, applyExclusionReason, reasonReentryRequired, applyState: itemApplyState(frozen, applyDecision),
  };
}

export function emptyVfReviewCounts() {
  return { all: 0, pending: 0, stale: 0, hold: 0, missing: 0 };
}

export function deriveVfReview<D extends Decision & { reason: string }>(
  current: readonly Item[], missing: readonly Item[],
  decisions: readonly D[], roundStatus: RoundState, lastApply: LastApply | null,
) {
  const pointers = new Map(decisions.map(decision => [decision.itemId, decision]));
  const frozen = new Map(lastApply?.frozenDecisions?.map(decision => [decision.itemId, decision]));
  const items: ClassifiedItem[] = [...current, ...missing.map(item => ({ ...item, reviewState: 'missing' as const }))];
  const rows = items.sort(compareVfItemId).map(item =>
    deriveVfReviewItem(item, pointers.get(item.itemId) ?? null, roundStatus, frozen.get(item.itemId)),
  );

  const counts = emptyVfReviewCounts();
  const included = [];
  const excluded = [];
  const applicable = [];
  for (const row of rows) {
    counts.all++;
    if (row.pending) counts.pending++;
    if (row.pending && row.stale) counts.stale++;
    if (row.reviewState === 'hold') counts.hold++;
    if (row.reviewState === 'missing') {
      counts.missing++;
      continue;
    }
    const { itemId, itemKind, reviewKind, applyDecision, applyExclusionReason } = row;
    if (applyExclusionReason !== null) {
      excluded.push({ itemId, itemKind, reviewKind, reason: applyExclusionReason });
    } else if (applyDecision) {
      applicable.push(applyDecision);
      included.push({ itemId, itemKind, reviewKind, decision: row.currentDecision });
    }
  }

  const decisionSetDigest = vfDecisionSetDigest(applicable);
  const updateNeeded = lastApply !== null && lastApply.decisionSetDigest !== decisionSetDigest;
  return { rows, counts, decisionSetDigest, updateNeeded, apply: { included, excluded, missingCount: counts.missing } };
}

export function compareVfItemId(a: { itemId: string }, b: { itemId: string }): number {
  if (a.itemId === b.itemId) return 0;
  return a.itemId < b.itemId ? -1 : 1;
}

export function matchesVfReviewFilter(
  row: { pending: boolean; stale: boolean; reviewState: ReviewState },
  filter: 'all' | 'pending', exceptions: readonly VfReviewException[],
): boolean {
  if (filter === 'pending' && !row.pending) return false;
  return exceptions.length === 0 || exceptions.some(chip =>
    chip === 'stale' ? row.pending && row.stale : chip === row.reviewState,
  );
}
