import { describe, expect, it } from 'vitest';

import { deriveVfReview, deriveVfReviewItem, matchesVfReviewFilter } from '../domain/vf-review-derive.js';

const binding = { snapshotDigest: 's', claimDigest: 'c', membershipDigest: 'm', evidenceDigest: 'e', ruleDigest: 'r' };
const snapshot = { ...binding, verdictRevision: 'rev-2' };
const item = { ...binding, itemId: 'a', itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'decidable' } as const;
const confirm = { ...snapshot, itemId: item.itemId, decisionId: 'd1', decisionVersion: 1, decisionDigest: 'digest', choice: 'confirm', reason: 'Confirmed' } as const;
const frozen = [confirm];

describe('VF review derivations', () => {
  it('keeps a legacy decision visible and editable while excluding it from apply', () => {
    const legacy = { ...confirm, reason: ' Leading space' };
    const review = deriveVfReview(snapshot, [item], [], [legacy], 'open', null);
    expect(review.rows[0]).toMatchObject({
      currentDecision: legacy, decisionVersion: 1, canDecide: true, reasonReentryRequired: true,
    });
    expect(review.apply).toMatchObject({ included: [], excluded: [{ itemId: item.itemId, reason: 'reason_reentry_required' }] });
  });

  it('reads a refused stored reason as changed, not applied, when its decision was already applied', () => {
    // Every consumer of one item derivation (review read, workspace queues) sees the flag, with the same exclusions as `stale`.
    const legacy = { ...confirm, reason: ' Leading space' };
    expect(deriveVfReviewItem(item, snapshot, legacy, 'open', confirm)).toMatchObject({
      reasonReentryRequired: true, applyDecision: null, applyExclusionReason: 'reason_reentry_required', applyState: 'changed',
      currentDecision: legacy, canDecide: true,
    });
    expect(deriveVfReviewItem(item, snapshot, confirm, 'open', confirm)).toMatchObject({
      reasonReentryRequired: false, applyExclusionReason: null, applyState: 'applied',
    });
  });

  it.each([
    { name: 'no pointer', reviewState: 'decidable', decision: null, pending: 'undecided', exclusion: 'pending', confirmed: false, reconfirm: false, current: false },
    { name: 'a valid confirm', reviewState: 'decidable', decision: confirm, pending: null, exclusion: null, confirmed: true, reconfirm: false, current: true },
    { name: 'older revision only', reviewState: 'decidable', decision: { ...confirm, verdictRevision: 'rev-1' }, pending: null, exclusion: 'stale', confirmed: true, reconfirm: false, current: true },
    { name: 'changed binding', reviewState: 'decidable', decision: { ...confirm, ruleDigest: 'old' }, pending: 'binding_changed', exclusion: 'stale', confirmed: false, reconfirm: true, current: false },
    { name: 'hold before stale', reviewState: 'hold', decision: { ...confirm, ruleDigest: 'old' }, pending: null, exclusion: 'hold', confirmed: false, reconfirm: false, current: false },
    { name: 'matching hold', reviewState: 'hold', decision: confirm, pending: null, exclusion: 'hold', confirmed: false, reconfirm: false, current: true },
    { name: 'missing before stale', reviewState: 'missing', decision: confirm, pending: null, exclusion: 'missing', confirmed: false, reconfirm: false, current: false },
  ] as const)('derives $name', ({ reviewState, decision, pending, exclusion, confirmed, reconfirm, current }) => {
    const row = deriveVfReviewItem({ ...item, reviewState }, snapshot, decision, 'open', confirm);
    expect(row).toMatchObject({
      reviewState, waitingReason: pending, applyExclusionReason: exclusion,
      confirmedDefect: confirmed, staleReconfirmEligible: reconfirm,
      currentDecision: current ? decision : null, previousDecision: current ? null : decision,
      decisionVersion: decision?.decisionVersion ?? 0, applyState: exclusion === null ? 'applied' : 'changed',
      stale: decision?.ruleDigest === 'old', canDecide: reviewState === 'decidable',
    });
  });

  it.each(['snapshotDigest', 'claimDigest', 'membershipDigest', 'evidenceDigest', 'ruleDigest'] as const)(
    'invalidates a decision for review and apply when %s changes',
    (field) => {
      const row = deriveVfReviewItem(item, snapshot, { ...confirm, [field]: 'changed' }, 'open');
      expect(row).toMatchObject({
        stale: true, waitingReason: 'binding_changed', confirmedDefect: false,
        applyState: 'unapplied', applyExclusionReason: 'stale', applyDecision: null,
      });
    },
  );

  it.each([
    { reviewKind: 'defect_candidate', choice: 'reject' },
    { reviewKind: 'defect_candidate', choice: 'close_unverified' },
    { reviewKind: 'review_candidate', choice: 'confirm' },
  ] as const)('includes $choice for $reviewKind in apply without confirming a defect', ({ reviewKind, choice }) => {
    const row = deriveVfReviewItem({ ...item, reviewKind }, snapshot, { ...confirm, choice, decisionVersion: 2 }, 'closed', confirm);
    expect(row).toMatchObject({ confirmedDefect: false, canDecide: false, waitingReason: null, applyExclusionReason: null, applyState: 'changed' });
  });

  it('keeps counts independent of the union of chips intersected with the pending filter', () => {
    const decision = { ...confirm, ruleDigest: 'old' };
    const review = deriveVfReview(snapshot, [
      { ...item, itemId: 'plain' }, item, { ...item, itemId: 'held', reviewState: 'hold' },
    ], [{ ...item, itemId: 'gone' }], [decision, { ...confirm, itemId: 'gone' }], 'open', null);
    expect(review.counts).toEqual({ all: 4, pending: 2, stale: 1, hold: 1, missing: 1 });
    expect(review.rows.filter(row => matchesVfReviewFilter(row, 'all', ['hold', 'missing'])).map(row => row.itemId)).toEqual(['gone', 'held']);
    expect(review.rows.filter(row => matchesVfReviewFilter(row, 'pending', ['stale', 'hold'])).map(row => row.itemId)).toEqual(['a']);
    expect(review.apply.missingCount).toBe(1);
    expect(review.apply.excluded.map(row => row.itemId)).toEqual(['a', 'held', 'plain']);
  });

  it('marks the request for update if either the frozen revision or the set digest changed', () => {
    const read = (lastApply: Parameters<typeof deriveVfReview>[5]) =>
      deriveVfReview(snapshot, [item], [], [confirm], 'open', lastApply);
    const { decisionSetDigest } = read(null);
    expect(read(null).updateNeeded).toBe(false);
    const lastApply = { verdictRevision: 'rev-2', decisionSetDigest, frozenDecisions: frozen };
    expect(read(lastApply).updateNeeded).toBe(false);
    expect(read({ ...lastApply, verdictRevision: 'rev-1' }).updateNeeded).toBe(true);
    expect(read({ ...lastApply, decisionSetDigest: 'different' }).updateNeeded).toBe(true);
  });
});
