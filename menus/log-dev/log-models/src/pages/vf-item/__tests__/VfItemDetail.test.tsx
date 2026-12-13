// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VfDecision, VfReference } from '@ap/feature-screens/operator-screens/log-lifecycle';
import type { VfDetail, VfReview } from '../../../endpoints';
import { installVfDom, mountVfRound, ok, vfDialog, vfFixture } from './test-support';

const { id: ID, at: AT } = vfFixture;
const ISSUE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const binding = {
  verdictRevision: 'rev-1', snapshotDigest: 'a'.repeat(64), claimDigest: 'b'.repeat(64),
  membershipDigest: 'c'.repeat(64), evidenceDigest: 'd'.repeat(64), ruleDigest: 'e'.repeat(64),
};
const ref = (locator: string): VfReference => ({ artifactId: locator, sha256: 'f'.repeat(64), mediaType: 'application/json', locator, contentClass: 'synthetic' });
const decision = (choice: VfDecision['choice'], version: number, name: string): VfDecision & { reason: string } => ({
  decisionId: `decision-${version}`, choice, actor: { id: ID, displayName: name }, recordedAt: AT, version, reason: `사유 ${version}`,
});
function detail(overrides: Partial<VfDetail> = {}): VfDetail {
  return {
    roundId: ID, requestId: ID, attemptId: ID, projectId: ID, modelId: ID, modelCode: 'SYN-300', softwareLabel: null, roundSeq: 3,
    itemId: 'VF-002', itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'decidable', stale: false, pending: true,
    waitingReason: 'undecided', currentDecision: null, previousDecision: null, decisionVersion: 0, validationIssueId: null, issueLink: 'none',
    confirmedDefect: false, staleReconfirmEligible: false, applyState: 'unapplied', reasonReentryRequired: false,
    binding, reason: null, candidateReasonCode: 'end_event_missing', evidenceRefs: [], ruleResultIds: ['rule-1'], checkIds: ['VF-002'],
    memberCount: 1, decisions: [], hasMoreDecisions: false, ...overrides,
  };
}
function review(selected: VfDetail): VfReview {
  return {
    verdictRevision: 'rev-1', decisionSetDigest: 'f'.repeat(64), counts: { all: 1, pending: 1, stale: 0, hold: 0, missing: 0 },
    rows: [selected], selected, nextCursor: null,
    followups: { open: null, lastSuccessfulApply: null, history: [], hasMoreHistory: false, updateNeeded: false },
    apply: { included: [], excluded: [], missingCount: 0 }, canDecide: true, canRequestFollowup: false,
  };
}
const mount = (item: VfDetail, options: Omit<Parameters<typeof mountVfRound>[0], 'review'> = {}) =>
  mountVfRound({ review: () => ({ status: 'done', data: review(item) }), ...options });
const region = (name: 'body' | 'properties' | 'activity') => {
  const node = vfDialog()?.querySelector<HTMLElement>(`[data-detail-region="${name}"]`);
  if (!node) throw new Error(`no ${name} region`);
  return within(node);
};
/** Text a person can see: text under a `hidden` element is out of the page. */
function visibleText(root: Element): string {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let text = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) if (!node.parentElement?.closest('[hidden]')) text += node.textContent;
  return text;
}
/** The value of one property row, read by its label. */
const property = (label: string) => region('properties').getByText(label, { selector: 'dt' }).nextElementSibling as HTMLElement;

beforeEach(() => installVfDom());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('VF 검토 항목 detail in the item detail frame (#3809)', () => {
  // Support and downstream lookups need the full identifier even though the title is abbreviated.
  it('uses a short UUID in the drawer title while reading the full item ID', async () => {
    const itemId = 'af038e23-68bd-4da9-b2f3-43cbe63a256c';
    const artifactId = 'c0b75f16-9f03-4344-97be-373b68c05522';
    mount(detail({ itemId, contentRef: ref(`artifact:${artifactId}`) }), { itemId });
    const drawer = await screen.findByRole('dialog');
    expect(drawer).not.toHaveTextContent(itemId);
    expect(within(drawer).getByText('af038e23…')).toBeVisible();
    expect(within(drawer).getByText(`artifact:${artifactId}`)).toBeVisible();
    expect(within(drawer).getByTestId('vf-review-drawer')).toHaveAttribute('data-vf-item', itemId);
  });
  it('opens the Round tab\'s item in the frame with body, properties and activity regions', () => {
    mount(detail({ decisions: [decision('confirm', 1, '검토자 A')], currentDecision: decision('confirm', 1, '검토자 A'), decisionVersion: 1, pending: false, reason: '사유 1', applyState: 'applied' }));
    const dialog = vfDialog() as HTMLElement;
    expect(within(dialog).getByRole('heading', { name: 'VF-002' })).toBeVisible();

    expect(region('body').getByText('분류').nextElementSibling).toHaveTextContent('결함 후보');
    expect(region('body').getByText('설명').nextElementSibling).toHaveTextContent('end_event_missing');
    expect(region('body').getByRole('button', { name: '규칙 결과 열기' })).toBeVisible();
    expect(region('body').getByRole('button', { name: '결정 바꾸기' })).toBeVisible();

    expect(property('종류')).toHaveTextContent('단일');
    expect(property('결정 가능 여부')).toHaveTextContent('결정 가능');
    expect(visibleText(property('현재 결정'))).toBe('확인검토자 A');
    expect(property('적용 상태')).toHaveTextContent('적용됨');
    expect(property('Round · 시도')).toHaveTextContent('Round 3 · 시도 #1');
    expect(property('사람 등록 항목')).toHaveTextContent('없음');

    expect(region('activity').getByRole('heading', { name: '활동' })).toBeVisible();
    expect(region('activity').getByRole('listitem')).toHaveTextContent(/^확인검토자 A.*사유 1$/);
  });

  it.each([
    { label: '현재 결정', state: { currentDecision: decision('confirm', 1, '검토자 A'), pending: false } },
    { label: '이전 결정', state: { previousDecision: decision('confirm', 1, '검토자 A'), stale: true, waitingReason: 'binding_changed' as const } },
  ])('shows the decision and actor in the $label property and keeps the time and reason in activity', ({ label, state }) => {
    mount(detail({ ...state, decisions: [decision('confirm', 1, '검토자 A')], decisionVersion: 1, reason: '사유 1' }));
    const cell = property(label);
    expect(cell).toHaveTextContent(/^확인/);
    expect(cell).toHaveTextContent('검토자 A');
    expect(cell).not.toHaveTextContent('사유 1');
    expect(cell.querySelector('time')).toBeNull();

    const entry = region('activity').getByRole('listitem');
    expect(entry).toHaveTextContent(/^확인검토자 A.*사유 1$/);
    expect(entry.querySelector(`time[datetime="${AT}"]`)).not.toBeNull();
  });

  it('lists the decisions newest-last with no composer and no filter, and says when only the latest 50 are shown', () => {
    // The server answers newest first.
    const decisions = [decision('close_unverified', 3, '검토자 C'), decision('reject', 2, '검토자 B'), decision('confirm', 1, '검토자 A')];
    const view = mount(detail({ decisions, hasMoreDecisions: true }));
    const activity = region('activity');
    expect(activity.getAllByRole('listitem').map(item => item.textContent)).toEqual([
      expect.stringMatching(/^확인검토자 A.*사유 1$/), expect.stringMatching(/^거절검토자 B.*사유 2$/), expect.stringMatching(/^미확인 종료검토자 C.*사유 3$/),
    ]);
    expect(activity.queryByRole('radiogroup')).toBeNull();
    expect(activity.queryByRole('textbox')).toBeNull();
    expect(vfDialog()?.querySelector('[data-detail-region="activity"] [contenteditable]')).toBeNull();
    expect(activity.queryByRole('button', { name: '이전 활동' })).toBeNull();
    expect(activity.getByText('최근 50건만 표시합니다.')).toBeVisible();
    view.unmount();

    mount(detail({ decisions, hasMoreDecisions: false }));
    expect(region('activity').queryByText('최근 50건만 표시합니다.')).toBeNull();
  });

  it('drops the draft of an item a re-read no longer lists, so it does not return with the item (README §14 missing)', () => {
    let gone = false;
    const item = detail();
    mountVfRound({ review: () => ({ status: 'done', data: { ...review(item), selected: gone ? null : item } }) });
    const reason = () => within(vfDialog() as HTMLElement).getByLabelText(/사유 \(한 줄\)/);
    fireEvent.change(reason(), { target: { value: '사라질 초안' } });
    const reopen = () => {
      fireEvent.click(within(vfDialog() as HTMLElement).getByRole('button', { name: '상세 닫기' }));
      fireEvent.click(within(document.querySelector('[data-testid="vf-review-items"]') as HTMLElement).getByRole('button', { name: 'VF-002' }));
    };
    reopen();
    expect(reason()).toHaveValue('사라질 초안');

    gone = true;
    reopen();
    expect(vfDialog()).toBeNull();
    expect(document.querySelector('[data-testid="vf-review-items"]')).toHaveTextContent('로그 검증 항목을 찾을 수 없거나 읽을 수 없습니다.');
    gone = false;
    fireEvent.click(within(document.querySelector('[data-testid="vf-review-items"]') as HTMLElement).getByRole('button', { name: 'VF-002' }));
    expect(reason()).toHaveValue('');
  });

  it('clears the Round item selection when the first detail answer has no selected item', () => {
    const item = detail();
    const round = mountVfRound({ review: params => ({
      status: 'done', data: { ...review(item), selected: params.itemId ? null : item },
    }) });
    expect(round.state().vfItem).toBeUndefined();
    expect(vfDialog()).toBeNull();
    expect(screen.getByRole('button', { name: 'VF-002' })).toBeVisible();
  });

  it('clears the Round item selection when the first detail read is refused', () => {
    const item = detail();
    const round = mountVfRound({ review: params => params.itemId
      ? { status: 'error', data: null, denied: true }
      : { status: 'done', data: review(item) } });
    expect(round.state().vfItem).toBeUndefined();
    expect(vfDialog()).toBeNull();
  });

  it('shows and copies each UUID locator exactly', () => {
    const content = 'artifact:af038e23-68bd-4da9-b2f3-43cbe63a256c';
    const members = 'artifact:c0b75f16-9f03-4344-97be-373b68c05522';
    const evidence = 'artifact:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    mount(detail({ contentRef: ref(content), membersRef: ref(members), evidenceRefs: [ref(content), ref(evidence)] }));
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('isSecureContext', true);
    const original = navigator;
    vi.stubGlobal('navigator', new Proxy(original, {
      get(target, key) { return key === 'clipboard' ? { writeText } : Reflect.get(target, key, target); },
    }));
    for (const locator of [content, members, evidence]) {
      expect(region('body').getByText(locator)).toHaveClass('break-all');
      fireEvent.click(region('body').getByRole('button', { name: `산출물 위치 복사 · ${locator}` }));
      expect(writeText).toHaveBeenLastCalledWith(locator);
    }
  });

  it('shows VF references as de-duplicated locator text with no source opener', () => {
    mount(detail({ contentRef: ref('artifact:vf.content'), membersRef: ref('artifact:vf.members'), evidenceRefs: [ref('artifact:vf.content'), ref('artifact:vf.evidence')] }));
    for (const locator of ['artifact:vf.content', 'artifact:vf.members', 'artifact:vf.evidence']) {
      expect(region('body').getByText(locator)).toBeVisible();
    }
    expect(region('body').queryByRole('link')).toBeNull();
    expect(region('body').queryByRole('button', { name: /원본에서 보기/ })).toBeNull();
  });
});

describe('사람 등록 항목 row of a VF item (#3809)', () => {
  it('opens a visible linked issue through the Round', () => {
    const view = mount(detail({ issueLink: 'visible', validationIssueId: ISSUE }), { issueRights: { create: true, link: true } });
    expect(within(property('사람 등록 항목')).queryByRole('button', { name: '사람 등록 항목으로 토론' })).toBeNull();
    fireEvent.click(within(property('사람 등록 항목')).getByRole('button', { name: '연결된 항목 열기' }));
    expect(view.writes.at(-1)).toMatchObject({ issue: ISSUE, vfItem: undefined, view: undefined });
  });

  it('draws no row for a link to an issue the viewer cannot see', () => {
    mount(detail({ issueLink: 'hidden' }), { issueRights: { create: true, link: true } });
    expect(region('properties').queryByText('사람 등록 항목')).toBeNull();
    expect(vfDialog()?.textContent).not.toContain('사람 등록 항목으로 토론');
  });

  it('offers create and link only to holders of each right', () => {
    const none = mount(detail());
    expect(property('사람 등록 항목')).toHaveTextContent('없음');
    expect(within(property('사람 등록 항목')).queryByRole('button', { name: '사람 등록 항목으로 토론' })).toBeNull();
    none.unmount();

    const createOnly = mount(detail(), { issueRights: { create: true, link: false } });
    fireEvent.click(within(property('사람 등록 항목')).getByRole('button', { name: '사람 등록 항목으로 토론' }));
    expect(within(property('사람 등록 항목')).getByRole('textbox', { name: /새 항목 제목/ })).toBeVisible();
    expect(within(property('사람 등록 항목')).queryByRole('textbox', { name: /기존 항목 번호/ })).toBeNull();
    createOnly.unmount();

    mount(detail(), { issueRights: { create: false, link: true } });
    fireEvent.click(within(property('사람 등록 항목')).getByRole('button', { name: '사람 등록 항목으로 토론' }));
    expect(within(property('사람 등록 항목')).getByRole('textbox', { name: /기존 항목 번호/ })).toBeVisible();
    expect(within(property('사람 등록 항목')).queryByRole('textbox', { name: /새 항목 제목/ })).toBeNull();
  });

  // An `ok` create or link closes the offer and clears its input, so the create and the link each start from a fresh mount.
  const mountOffer = () => mount(detail(), { issueRights: { create: true, link: true }, actions: { vfItemCreateIssue: async () => ok({ issueId: ISSUE }), vfItemLinkIssue: async () => ok({ issueId: ISSUE }) } });

  it('creates with a title on the unlinked version', async () => {
    const view = mountOffer();
    const row = () => within(property('사람 등록 항목'));
    fireEvent.click(row().getByRole('button', { name: '사람 등록 항목으로 토론' }));

    fireEvent.click(row().getByRole('button', { name: '만들어 연결' }));
    expect(row().getByText('제목을 입력해 주세요.')).toBeVisible();
    expect(view.run('vfItemCreateIssue')).not.toHaveBeenCalled();
    fireEvent.change(row().getByRole('textbox', { name: /새 항목 제목/ }), { target: { value: '  타이밍 토론  ' } });
    fireEvent.click(row().getByRole('button', { name: '만들어 연결' }));
    await waitFor(() => expect(view.run('vfItemCreateIssue')).toHaveBeenCalledWith({ requestId: ID, itemId: 'VF-002', title: '타이밍 토론' }, { expectedVersion: 'unlinked' }));
  });

  it('links an existing item on the unlinked version', async () => {
    const view = mountOffer();
    const row = () => within(property('사람 등록 항목'));
    fireEvent.click(row().getByRole('button', { name: '사람 등록 항목으로 토론' }));

    fireEvent.change(row().getByRole('textbox', { name: /기존 항목 번호/ }), { target: { value: 'VI-x' } });
    fireEvent.click(row().getByRole('button', { name: '연결' }));
    await waitFor(() => expect(row().getByText('VI 번호(예: VI-12) 또는 항목 ID를 입력해 주세요.')).toBeVisible());
    expect(view.run('vfItemLinkIssue')).not.toHaveBeenCalled();
    fireEvent.change(row().getByRole('textbox', { name: /기존 항목 번호/ }), { target: { value: ISSUE } });
    fireEvent.click(row().getByRole('button', { name: '연결' }));
    await waitFor(() => expect(view.run('vfItemLinkIssue')).toHaveBeenCalledWith({ requestId: ID, itemId: 'VF-002', issueId: ISSUE }, { expectedVersion: 'unlinked' }));
  });

  it('re-reads the Round\'s 사람 등록 항목 list after a create, names the link by its VI number and moves focus to it', async () => {
    let created = false;
    const row = {
      id: ISSUE, displayNo: 7, projectId: ID, firstRoundId: ID, title: '타이밍 토론', reporterActorId: ID, createdAt: AT, lastActivityAt: AT,
      commentCount: 0, occurrenceCount: 0, roundCount: 1, state: 'reported', assigneeActorId: null,
    };
    const item = () => detail(created ? { issueLink: 'visible', validationIssueId: ISSUE } : {});
    mountVfRound({
      review: () => ({ status: 'done', data: review(item()) }),
      live: { validationIssues: () => ({ rows: created ? [row] : [] }) },
      issueRights: { create: true, link: false },
      actions: { vfItemCreateIssue: async () => { created = true; return ok({ issueId: ISSUE }); } },
      ui: {
        issueDetail: parts => <section role="dialog" aria-label="사람 등록 항목 상세">
          <button type="button" onClick={() => { parts.returnFocusRef.current?.focus(); parts.onClose(); }}>항목 닫기</button>
        </section>,
      },
    });
    fireEvent.click(within(property('사람 등록 항목')).getByRole('button', { name: '사람 등록 항목으로 토론' }));
    fireEvent.change(within(property('사람 등록 항목')).getByRole('textbox', { name: /새 항목 제목/ }), { target: { value: '타이밍 토론' } });
    fireEvent.click(within(property('사람 등록 항목')).getByRole('button', { name: '만들어 연결' }));

    await waitFor(() => expect(within(property('사람 등록 항목')).getByRole('button', { name: 'VI-7 타이밍 토론' })).toHaveFocus());
    fireEvent.click(within(property('사람 등록 항목')).getByRole('button', { name: 'VI-7 타이밍 토론' }));
    const rowLink = screen.getByRole('button', { name: '타이밍 토론' });
    fireEvent.click(within(screen.getByRole('dialog', { name: '사람 등록 항목 상세' })).getByRole('button', { name: '항목 닫기' }));
    expect(rowLink).toHaveFocus();
  });

  it.each([
    { label: 'a refusal', run: async () => ({ outcome: 'forbidden', data: null, version: null, fieldErrors: [] }), says: '사람 등록 항목을 만들거나 연결할 권한이 없습니다.' },
    { label: 'a rejected delivery', run: async () => { throw new DOMException('owner gone', 'AbortError'); }, says: '연결하지 못했습니다. 다시 시도해 주세요.' },
  ])('after $label, which re-reads nothing, a later read that finds the item linked leaves focus where it was', async ({ run, says }) => {
    let linkedElsewhere = false;
    mountVfRound({
      review: () => ({ status: 'done', data: review(detail(linkedElsewhere ? { issueLink: 'visible', validationIssueId: ISSUE } : {})) }),
      issueRights: { create: false, link: true },
      actions: { vfItemLinkIssue: run },
    });
    const row = () => within(property('사람 등록 항목'));
    fireEvent.click(row().getByRole('button', { name: '사람 등록 항목으로 토론' }));
    fireEvent.change(row().getByRole('textbox', { name: /기존 항목 번호/ }), { target: { value: ISSUE } });
    fireEvent.click(row().getByRole('button', { name: '연결' }));
    await waitFor(() => expect(row().getByText(says)).toBeVisible());

    // Someone else links the item; the next read of it (here the offer's own redraw, as the fake reads on every render) draws the link.
    linkedElsewhere = true;
    fireEvent.click(row().getByRole('button', { name: '사람 등록 항목으로 토론' }));
    const link = await waitFor(() => row().getByRole('button', { name: '연결된 항목 열기' }));
    expect(link).not.toHaveFocus();
  });

  it('keeps the input and says why when the server refuses the title', async () => {
    mount(detail(), {
      issueRights: { create: true, link: false },
      actions: { vfItemCreateIssue: async () => ({ outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['title'], code: 'too_long' }] }) },
    });
    const row = () => within(property('사람 등록 항목'));
    fireEvent.click(row().getByRole('button', { name: '사람 등록 항목으로 토론' }));
    fireEvent.change(row().getByRole('textbox', { name: /새 항목 제목/ }), { target: { value: '긴 제목' } });
    fireEvent.click(row().getByRole('button', { name: '만들어 연결' }));
    await waitFor(() => expect(row().getByText('제목이 글자 수 제한을 넘었습니다.')).toBeVisible());
    expect(row().getByRole('textbox', { name: /새 항목 제목/ })).toHaveValue('긴 제목');
    expect(row().getByRole('textbox', { name: /새 항목 제목/ })).toHaveFocus();
  });
});

describe('decision names are plain text (#3764)', () => {
  it('names the current decider without a tab stop or accessible id', () => {
    const decided = decision('confirm', 1, '검토자 A');
    mount(detail({ decisions: [decided], currentDecision: decided, decisionVersion: 1, pending: false }));
    const row = property('현재 결정');
    const name = within(row).getByText('검토자 A');
    expect(name).not.toHaveAttribute('tabindex');
    expect(name).not.toHaveAttribute('title');
    expect(name).not.toHaveAccessibleDescription();
    expect(row.textContent).not.toContain(ID);
  });

  it('names both decisions in the activity without a tab stop or accessible id', () => {
    const decisions = [decision('confirm', 1, '검토자 A'), decision('reject', 2, '검토자 A')];
    mount(detail({ decisions, currentDecision: decisions[1], decisionVersion: 2, pending: false }));
    const activity = region('activity');
    const names = activity.getAllByText('검토자 A');
    expect(names).toHaveLength(2);
    for (const name of names) {
      expect(name).not.toHaveAttribute('tabindex');
      expect(name).not.toHaveAttribute('title');
      expect(name).not.toHaveAccessibleDescription();
    }
  });
});
