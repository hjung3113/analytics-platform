// @vitest-environment jsdom
// Moved from @ap/feature-screens `log-lifecycle/__tests__/EnglishMode.test.tsx` (#3722 «VfReviewDrawer …» tests, #3809): the
// item detail now ships in the menu's VfItemDetail. The Round renders it through `ProjectScreen`; the language is the Kernel's,
// which the screen host follows. Assertions changed only where #3809 moved a part of the detail (listed in the report):
// the decision history is the activity region, not a «Decision history» disclosure; Round · attempt is a property, not the
// drawer subtitle; the decision record (who, reason) is the property value, not a `dd` of an inline list.
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VfBinding, VfDetail, VfReview, VfRow } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { installVfDom, mountVfRound, setVfLanguage, vfDialog, vfFixture } from './test-support';

const { id: ID, at: AT } = vfFixture;
const HANGUL = /[가-힣ㄱ-ㆎ]/;
const vfBinding: VfBinding = {
  verdictRevision: 'rev-1', snapshotDigest: 'a'.repeat(64), claimDigest: 'b'.repeat(64),
  membershipDigest: 'c'.repeat(64), evidenceDigest: 'd'.repeat(64), ruleDigest: 'e'.repeat(64),
};
const vfRow = (itemId: string, overrides: Partial<VfRow> = {}): VfRow => ({
  roundId: ID, requestId: ID, attemptId: ID, projectId: ID, modelId: ID, modelCode: 'ETCH-300',
  softwareLabel: '1.0', roundSeq: 3, itemId, itemKind: 'single', reviewKind: 'defect_candidate',
  reviewState: 'decidable', stale: false, pending: true, waitingReason: 'undecided',
  currentDecision: null, previousDecision: null, decisionVersion: 0, validationIssueId: null,
  confirmedDefect: false, staleReconfirmEligible: false, applyState: 'unapplied', reasonReentryRequired: false,
  ...overrides,
});
const vfDetail = (itemId: string, overrides: Partial<VfDetail> = {}): VfDetail => ({
  ...vfRow(itemId, overrides), binding: vfBinding, reason: null,
  candidateReasonCode: 'end_event_missing',
  evidenceRefs: [{ artifactId: 'vf-review', sha256: 'a'.repeat(64), locator: `artifact:vf-review.${itemId}`, contentClass: 'synthetic', mediaType: 'application/json' }],
  ruleResultIds: ['rule-1'], checkIds: [itemId], memberCount: 1, decisions: [], hasMoreDecisions: false,
  ...overrides,
});
const review = (selected: VfDetail | null, overrides: Partial<VfReview> = {}): VfReview => ({
  verdictRevision: 'rev-1', decisionSetDigest: 'f'.repeat(64),
  counts: { all: 1, pending: 1, stale: 0, hold: 0, missing: 0 }, rows: selected ? [selected] : [], selected, nextCursor: null,
  followups: { open: null, lastSuccessfulApply: null, history: [], hasMoreHistory: false, updateNeeded: false },
  apply: { included: [], excluded: [], missingCount: 0 }, canDecide: true, canRequestFollowup: true, ...overrides,
});
/** The rule the attempt's results name, so the rule link reads its rule id as before. */
const ruleRow = { id: 'rule-1', ruleId: 'HEAD-005', result: 'FAIL', required: true, expected: null, observed: null, evidence: [], hasExcerpt: false };

/** Hangul only in the person-entered values the test names (actors, reasons), as in the original check. */
function assertNoHangulInDetail(values: readonly string[]) {
  const dialog = vfDialog();
  if (!dialog) throw new Error('detail not open');
  let text = dialog.textContent ?? '';
  for (const value of values) text = text.split(value).join('');
  expect(text).not.toMatch(HANGUL);
  for (const element of dialog.querySelectorAll('*')) expect(element).not.toHaveAccessibleName(HANGUL);
}

beforeEach(() => installVfDom('en'));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Scope C screens in English mode (#3722)', () => {
  it('keeps the Round rule code and shows its description when loaded', () => {
    const describedRule = { ...ruleRow, id: 'rule-2', ruleId: 'TIME-001', expected: 'Events in specification order' };
    const detail = vfDetail('VF-002', { ruleResultIds: [ruleRow.id, describedRule.id] });
    mountVfRound({
      review: params => ({ status: 'done', data: review(params.itemId ? detail : null) }),
      reads: { ruleResults: { rows: [ruleRow, describedRule], total: 2 } },
    });
    const drawer = within(vfDialog() as HTMLElement);
    expect(drawer.getByRole('button', { name: 'Open HEAD-005' })).toBeVisible();
    expect(drawer.getByRole('button', { name: 'TIME-001 · Events in specification order' })).toBeVisible();
  });

  it('VfReviewDrawer renders detail, decide form, validation errors and switches lang cleanly (#3722)', () => {
    installVfDom('ko');
    const detail = vfDetail('VF-002', {
      decisions: [{ decisionId: 'd-0', choice: 'reject', actor: { id: 'a-1', displayName: '검토자 A' }, recordedAt: AT, version: 1, reason: '기존 사유' }],
      hasMoreDecisions: true,
    });
    mountVfRound({ review: params => ({ status: 'done', data: review(params.itemId ? detail : null) }), reads: { ruleResults: { rows: [ruleRow], total: 1 } } });
    const koDrawer = within(vfDialog() as HTMLElement);
    fireEvent.click(koDrawer.getByRole('button', { name: '결정 기록' }));
    expect(koDrawer.getByText('결정을 선택해 주세요.')).toBeTruthy();
    expect(koDrawer.getByText('결정 사유를 입력해 주세요.')).toBeTruthy();

    setVfLanguage('en');
    const enDrawer = within(vfDialog() as HTMLElement);
    expect(enDrawer.getByText('Round 3 · attempt #1')).toBeTruthy();
    expect(enDrawer.getByRole('region', { name: 'Log validation evidence' })).toBeTruthy();
    expect(enDrawer.getByRole('button', { name: 'Open HEAD-005' })).toBeTruthy();
    expect(enDrawer.getByRole('radiogroup', { name: 'Decision' })).toBeTruthy();
    expect(enDrawer.getByRole('radio', { name: 'Confirm' })).toBeTruthy();
    expect(enDrawer.getByRole('radio', { name: 'Reject' })).toBeTruthy();
    expect(enDrawer.getByRole('radio', { name: 'Close unverified' })).toBeTruthy();
    expect(enDrawer.getByText('Confirmed defect (shown in Log validation defects)')).toBeTruthy();
    expect(enDrawer.getByText(/Reason \(one line\)/)).toBeTruthy();
    expect(enDrawer.getByText('· Required')).toBeTruthy();
    expect(enDrawer.getByText('Select a decision.')).toBeTruthy();
    expect(enDrawer.getByText('Enter a decision reason.')).toBeTruthy();
    expect(enDrawer.getByRole('button', { name: 'Record decision' })).toBeTruthy();
    // #3809: the decision history is the activity region (newest 50 with a note), no longer a «Decision history» disclosure.
    expect(enDrawer.getByText('Showing the latest 50 only.')).toBeTruthy();
    assertNoHangulInDetail(['검토자 A', '기존 사유']);
  });

  it('VfReviewDrawer renders conflict, hold and missing states without Hangul (#3722)', async () => {
    const conflictItem = vfDetail('VF-001', {
      decisionVersion: 1,
      currentDecision: { decisionId: 'd-1', choice: 'reject', actor: { id: 'a-1', displayName: '검토자 A' }, recordedAt: AT, version: 1 },
      reason: '기존 사유',
    });
    const holdItem = vfDetail('VF-003', { reviewState: 'hold', pending: false, waitingReason: null, holdReasonCode: 'synthetic_hold' });
    const missingItem = vfDetail('VF-006', { reviewState: 'missing', pending: false, waitingReason: null });
    const items = [conflictItem, holdItem, missingItem];
    let conflictRead = false;
    const round = mountVfRound({
      itemId: 'VF-001',
      review: params => ({ status: 'done', data: review(items.find(item => item.itemId === params.itemId) ?? null, { rows: items }) }),
      // The decision answers `supersedes_mismatch`: the detail shows the latest decision beside the person's draft.
      actions: { itemDecide: async () => { conflictRead = true; return { outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['expectedVersion'], code: 'supersedes_mismatch' }] }; } },
    });
    const conflictDrawer = within(vfDialog() as HTMLElement);
    fireEvent.click(conflictDrawer.getByRole('button', { name: 'Change decision' }));
    fireEvent.click(conflictDrawer.getByRole('radio', { name: 'Confirm' }));
    fireEvent.change(conflictDrawer.getByLabelText(/Reason \(one line\)/), { target: { value: 'My reason' } });
    fireEvent.click(conflictDrawer.getByRole('button', { name: 'Record decision' }));
    await waitFor(() => expect(conflictRead).toBe(true));
    const drawer = () => within(vfDialog() as HTMLElement);
    await waitFor(() => expect(drawer().getByText('검토자 A already recorded ‘Reject’.')).toBeTruthy());
    expect(drawer().getByText('Latest decision: Reject · 검토자 A · 기존 사유')).toBeTruthy();
    expect(drawer().getByText('Your selection: Confirm · Reason: My reason')).toBeTruthy();
    expect(drawer().getByRole('button', { name: 'Re-record my decision' })).toBeTruthy();
    expect(drawer().getByRole('button', { name: 'Cancel' })).toBeTruthy();
    assertNoHangulInDetail(['검토자 A', '기존 사유']);

    fireEvent.click(drawer().getByRole('button', { name: 'Close details' }));
    fireEvent.click(screen.getByRole('button', { name: 'VF-003' }));
    expect(drawer().getByText('Hold reason')).toBeTruthy();
    expect(drawer().getByText(/Cannot decide now\. You can review again after log validation remerge\./)).toBeTruthy();
    assertNoHangulInDetail([]);
    fireEvent.click(drawer().getByRole('button', { name: 'Close details' }));
    fireEvent.click(screen.getByRole('button', { name: 'VF-006' }));
    expect(drawer().getByText(/missing from the current log validation results/)).toBeTruthy();
    assertNoHangulInDetail([]);
    expect(round.run('itemDecide')).toHaveBeenCalledTimes(1);
  });
});
