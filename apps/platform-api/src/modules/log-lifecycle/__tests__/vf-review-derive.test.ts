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
    const review = deriveVfReview([item], [], [legacy], 'open', null);
    expect(review.rows[0]).toMatchObject({
      currentDecision: legacy, decisionVersion: 1, canDecide: true, reasonReentryRequired: true,
    });
    expect(review.apply).toMatchObject({ included: [], excluded: [{ itemId: item.itemId, reason: 'reason_reentry_required' }] });
  });

  it('reads a refused stored reason as changed, not applied, when its decision was already applied', () => {
    // Every consumer of one item derivation (review read, workspace queues) sees the flag, with the same exclusions as `stale`.
    const legacy = { ...confirm, reason: ' Leading space' };
    expect(deriveVfReviewItem(item, legacy, 'open', confirm)).toMatchObject({
      reasonReentryRequired: true, applyDecision: null, applyExclusionReason: 'reason_reentry_required', applyState: 'changed',
      currentDecision: legacy, canDecide: true,
    });
    expect(deriveVfReviewItem(item, confirm, 'open', confirm)).toMatchObject({
      reasonReentryRequired: false, applyExclusionReason: null, applyState: 'applied',
    });
  });

  it.each([
    { name: 'no pointer', reviewState: 'decidable', decision: null, pending: 'undecided', exclusion: 'pending', confirmed: false, reconfirm: false, current: false },
    { name: 'a valid confirm', reviewState: 'decidable', decision: confirm, pending: null, exclusion: null, confirmed: true, reconfirm: false, current: true },
    { name: 'older revision only', reviewState: 'decidable', decision: { ...confirm, verdictRevision: 'rev-1' }, pending: null, exclusion: null, confirmed: true, reconfirm: false, current: true },
    { name: 'changed binding', reviewState: 'decidable', decision: { ...confirm, ruleDigest: 'old' }, pending: 'binding_changed', exclusion: 'stale', confirmed: false, reconfirm: true, current: false },
    { name: 'hold before stale', reviewState: 'hold', decision: { ...confirm, ruleDigest: 'old' }, pending: null, exclusion: 'hold', confirmed: false, reconfirm: false, current: false },
    { name: 'matching hold', reviewState: 'hold', decision: confirm, pending: null, exclusion: 'hold', confirmed: false, reconfirm: false, current: true },
    { name: 'missing before stale', reviewState: 'missing', decision: confirm, pending: null, exclusion: 'missing', confirmed: false, reconfirm: false, current: false },
  ] as const)('derives $name', ({ reviewState, decision, pending, exclusion, confirmed, reconfirm, current }) => {
    const row = deriveVfReviewItem({ ...item, reviewState }, decision, 'open', confirm);
    expect(row).toMatchObject({
      reviewState, waitingReason: pending, applyExclusionReason: exclusion,
      confirmedDefect: confirmed, staleReconfirmEligible: reconfirm,
      currentDecision: current ? decision : null, previousDecision: current ? null : decision,
      decisionVersion: decision?.decisionVersion ?? 0, applyState: exclusion === null ? 'applied' : 'changed',
      stale: decision?.ruleDigest === 'old', canDecide: reviewState === 'decidable',
    });
  });

  it.each(['claimDigest', 'membershipDigest', 'evidenceDigest', 'ruleDigest'] as const)(
    'invalidates a decision for review and apply when %s changes',
    (field) => {
      const row = deriveVfReviewItem(item, { ...confirm, [field]: 'changed' }, 'open');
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
    const row = deriveVfReviewItem({ ...item, reviewKind }, { ...confirm, choice, decisionVersion: 2 }, 'closed', confirm);
    expect(row).toMatchObject({ confirmedDefect: false, canDecide: false, waitingReason: null, applyExclusionReason: null, applyState: 'changed' });
  });

  it('keeps counts independent of the union of chips intersected with the pending filter', () => {
    const decision = { ...confirm, ruleDigest: 'old' };
    const review = deriveVfReview([
      { ...item, itemId: 'plain' }, item, { ...item, itemId: 'held', reviewState: 'hold' },
    ], [{ ...item, itemId: 'gone' }], [decision, { ...confirm, itemId: 'gone' }], 'open', null);
    expect(review.counts).toEqual({ all: 4, pending: 2, stale: 1, hold: 1, missing: 1 });
    expect(review.rows.filter(row => matchesVfReviewFilter(row, 'all', ['hold', 'missing'])).map(row => row.itemId)).toEqual(['gone', 'held']);
    expect(review.rows.filter(row => matchesVfReviewFilter(row, 'pending', ['stale', 'hold'])).map(row => row.itemId)).toEqual(['a']);
    expect(review.apply.missingCount).toBe(1);
    expect(review.apply.excluded.map(row => row.itemId)).toEqual(['a', 'held', 'plain']);
  });

  it('marks the request for update only if the frozen set digest changed', () => {
    const read = (lastApply: Parameters<typeof deriveVfReview>[4]) =>
      deriveVfReview([item], [], [confirm], 'open', lastApply);
    const { decisionSetDigest } = read(null);
    expect(read(null).updateNeeded).toBe(false);
    const lastApply = { verdictRevision: 'rev-2', decisionSetDigest, frozenDecisions: frozen };
    expect(read(lastApply).updateNeeded).toBe(false);
    expect(read({ ...lastApply, verdictRevision: 'rev-1' }).updateNeeded).toBe(false);
    expect(read({ ...lastApply, decisionSetDigest: 'different' }).updateNeeded).toBe(true);
  });
});


it('carries the original decision and frozen membership through a metadata-only remerge', () => {
  const decisionSetDigest = deriveVfReview([item], [], [confirm], 'open', null).decisionSetDigest;
  const lastApply = { verdictRevision: snapshot.verdictRevision, decisionSetDigest, frozenDecisions: frozen };
  const metadataOnly = { ...item, stableKey: 'demo-rule|another-target', recommendation: { recommendedClass: 'practice' } };
  const review = deriveVfReview([metadataOnly, { ...item, itemId: 'another' }], [], [confirm], 'open', lastApply);
  expect(review).toMatchObject({
    decisionSetDigest, updateNeeded: false,
    apply: { included: [{ itemId: item.itemId, decision: confirm }] },
    rows: [{ currentDecision: confirm, stale: false, applyState: 'applied' }, { pending: true }],
  });
});

it.each([
  ['defect', 'confirm', 'review_candidate', true],
  ['practice', 'reject', 'defect_candidate', false],
  ['false_positive', 'reject', 'defect_candidate', false],
] as const)('uses new class %s independently of review kind', (classification, choice, reviewKind, confirmedDefect) => {
  const decision = { ...confirm, classification, choice };
  expect(deriveVfReviewItem({ ...item, reviewKind }, decision, 'open'))
    .toMatchObject({ confirmedDefect, applyExclusionReason: null });
  expect(deriveVfReviewItem({ ...item, reviewKind, ruleDigest: 'changed' }, decision, 'open'))
    .toMatchObject({ confirmedDefect: false, staleReconfirmEligible: confirmedDefect });
});

// A legacy decision (no class) is a defect when its choice is confirm and the item row of the decision's own revision was a
// defect_candidate; the item's current kind does not matter (a remerge with a recommendation can change it).
it.each([
  ['defect_candidate', 'defect_candidate', 'confirm', true],
  ['review_candidate', 'defect_candidate', 'confirm', true],
  ['defect_candidate', 'review_candidate', 'confirm', false],
  ['review_candidate', 'review_candidate', 'confirm', false],
  ['defect_candidate', null, 'confirm', false],
  ['defect_candidate', 'defect_candidate', 'reject', false],
  ['review_candidate', 'defect_candidate', 'close_unverified', false],
] as const)('a legacy decision on a %s item decided against a %s row with choice %s confirms a defect: %s', (reviewKind, decidedReviewKind, choice, confirmedDefect) => {
  const decision = { ...confirm, choice, decidedReviewKind };
  expect(deriveVfReviewItem({ ...item, reviewKind }, decision, 'open')).toMatchObject({ confirmedDefect });
  expect(deriveVfReviewItem({ ...item, reviewKind, ruleDigest: 'changed' }, decision, 'open'))
    .toMatchObject({ confirmedDefect: false, staleReconfirmEligible: confirmedDefect });
});
