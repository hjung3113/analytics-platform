import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import type { Attempt, CursorPage, DiscussionComment, Project, ReadState, RequestDetail, RoundDetail, RuleResult, ScreenProps, ValidationIssueDetail, ValidationIssueRow, WriteResult } from '../contracts';
import { RoundScreen } from '../RoundScreen';
import { fakeUi } from './presentation';

const ROUND = '00000000-0000-4000-8000-000000000003';
const ISSUE = '00000000-0000-4000-8000-000000000501';
const project = { id: 'project', model: { code: 'SYN-300' }, softwareLabel: '3.2.1' } as Project;
const attempt: Attempt = { id: 'attempt', attemptNo: 2, outcome: 'succeeded', verdict: 'fail', workerActorId: 'actor', manifestMatches: true, counts: { FAIL: 1 }, requiredUnchecked: 0, ruleCount: 1, startedAt: '', endedAt: '', ruleSetRevision: null, inputManifestDigest: '' };
const request = { id: 'request', roundId: ROUND, state: 'succeeded', attempts: [attempt] } as RequestDetail;
const sha = 'a'.repeat(64);
const rule: RuleResult = { id: 'rule-result', ruleId: 'SYN-R001', result: 'FAIL', required: true, expected: '종료 이벤트', observed: '종료 이벤트 없음', evidence: [{ fileRef: 'synthetic/sample-01.log', line: 7, fileSha256: sha, hasExcerpt: true }], hasExcerpt: true };
const round: RoundDetail = { id: ROUND, projectId: 'project', seq: 3, stage: 'alpha', status: 'open', version: '1', createdAt: '', specPin: null, sampleManifestDigest: '', note: null, sampleSet: { sourceOwner: 'synthetic', files: [{ fileRef: 'synthetic/sample-01.log', order: 1, sha256: sha }] }, gateDecisions: [], gateAvailability: { targetStage: 'beta', projectVersion: '1', reasons: [], decisions: { approved: { allowed: false, reasons: [] }, rejected: { allowed: true, reasons: [] }, exception: { allowed: true, reasons: [] } }, basis: {} } };
const issueRow: ValidationIssueRow = { id: ISSUE, projectId: 'project', firstRoundId: ROUND, title: '합성 관찰 항목', reporterActorId: 'actor', createdAt: '2026-11-07T00:00:00Z', lastActivityAt: '2026-11-07T00:00:00Z', commentCount: 1, occurrenceCount: 1, roundCount: 1 };
const detail: ValidationIssueDetail = { ...issueRow, body: '합성 설명 본문', expected: null, actual: '합성 실제', repro: null, occurrences: { rows: [{ id: 'occ', roundId: ROUND, attemptId: 'attempt', ruleResultId: 'rule-result', linkerActorId: 'other-actor-id', createdAt: '2026-11-07T00:00:00Z', evidence: [{ fileRef: 'synthetic/sample-01.log', line: 7, fileSha256: sha }] }] } };
const comment = (id: string, body: string, author = 'other-actor-id'): DiscussionComment => ({ id, authorActorId: author, body, correctsCommentId: null, createdAt: '2026-11-07T00:00:00Z' });
const ui = fakeUi();
type Read = unknown;
/** Marks a read state (status/denied) rather than data; RoundDetail itself has a `status` field. */
const state = (value: Partial<ReadState<unknown>>) => ({ readState: value });
type Options = { canContribute?: boolean; canLink?: boolean; reads?: Record<string, (params: Record<string, unknown>) => Read>; answers?: Record<string, (input: Record<string, unknown>) => Promise<WriteResult>> };
const ok = (data: Record<string, unknown>): WriteResult => ({ outcome: 'ok', data, version: null, fieldErrors: [] });
const page = <T,>(rows: T[], nextCursor?: string): CursorPage<T> => ({ rows, ...(nextCursor ? { nextCursor } : {}) });
const base: Record<string, (params: Record<string, unknown>) => Read> = {
  roundDetail: () => round, requests: () => ({ rows: [request], total: 1 }), requestDetail: () => request, ruleResults: () => ({ rows: [rule], total: 1 }),
  validationIssues: () => page([issueRow]), validationIssueDetail: () => detail, validationIssueThread: () => page([comment('c1', '항목 댓글 하나')]), validationIssueHistory: () => page([]),
  roundDiscussion: () => page([comment('r1', 'Round 전체 의견')]),
};
function setup(options: Options = {}) {
  const calls: { name: string; params: Record<string, unknown> }[] = [];
  const runs: { name: string; input: Record<string, unknown> }[] = [];
  function Host() {
    const [state, setState] = useState<Record<string, string>>({});
    const props: ScreenProps = {
      ui, actorId: 'actor', canProject: false, canRound: false, canGate: false, canContribute: options.canContribute ?? false, canLink: options.canLink ?? false, state, setSelection: vi.fn(),
      setState: patch => setState(previous => { const next = { ...previous }; for (const [key, value] of Object.entries(patch)) { if (value === undefined) delete next[key]; else next[key] = value; } return next; }),
      api: {
        useRead: <T,>(name: string, params: Record<string, unknown>, enabled = true): ReadState<T> => {
          if (enabled) calls.push({ name, params });
          const value = (options.reads?.[name] ?? base[name])?.(params) ?? null;
          const shaped = value && typeof value === 'object' && 'readState' in value ? (value as { readState: Partial<ReadState<T>> }).readState : { status: 'done' as const, data: value as T };
          return { status: 'done', data: null, retry: vi.fn(), ...shaped } as ReadState<T>;
        },
        useAction: (name: string) => ({ pending: false, run: (input: Record<string, unknown>) => { runs.push({ name, input }); return options.answers?.[name]?.(input) ?? Promise.resolve(ok({ id: 'new' })); } }),
      },
    };
    return <RoundScreen {...props} project={project} roundId={ROUND} />;
  }
  const view = render(<Host />);
  return { ...view, refresh: () => view.rerender(<Host />), calls, runs };
}
afterEach(cleanup);
const tab = (name: string) => fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 });
/** The control is invalid, described by the visible error (no live role: focus announces it) and marked required. */
function expectFieldError(control: HTMLElement, message: string) {
  const error = screen.getByText(message);
  expect(control).toHaveAttribute('aria-invalid', 'true');
  expect(control).toHaveAttribute('aria-describedby', expect.stringContaining(error.id));
  expect(control).toHaveAttribute('aria-required', 'true');
  expect(error).not.toHaveAttribute('role');
}

it.each([
  ['a complete page', () => page([issueRow, { ...issueRow, id: 'b' }])],
  ['a page with more pages (101+ issues)', () => page(Array.from({ length: 100 }, (_, i) => ({ ...issueRow, id: `i${i}` })), 'next')],
  ['an empty page', () => page([])],
  ['a denied read', () => state({ status: 'error', denied: true, data: null })],
  ['a failed read', () => state({ status: 'error', data: null })],
  ['a loading read', () => state({ status: 'loading', data: null })],
] as const)('shows only «집계 불가» in the header for %s: page lengths are never a total (no server count yet)', (_, read) => {
  setup({ reads: { validationIssues: read } });
  expect(screen.getByRole('button', { name: '사람 등록 항목으로 이동' })).toBeVisible();
  expect(screen.queryByText(/사람 등록 항목 \d+건/)).toBeNull();
  expect(screen.queryByText(/건 이상/)).toBeNull();
});
// #3728: the header control used to read «사람 등록 항목 집계 불가», a status, in every state (an empty list too). Its text names what it does.
it('names the header jump by its action in every state, an empty issue list included (#3728)', () => {
  setup({ reads: { validationIssues: () => page([]) } });
  const jump = screen.getByRole('button', { name: '사람 등록 항목으로 이동' });
  expect(jump).toHaveTextContent(/^사람 등록 항목으로 이동$/);
  // A real bordered button like the other header actions, not text-like ghost chrome.
  expect(jump.className).toContain('border-border-subtle');
  expect(screen.getByText('사람 등록 항목 없음')).toBeVisible();
});
it.each([
  ['empty', () => page([]), '사람 등록 항목 없음'],
  ['loading', () => state({ status: 'loading', data: null }), '불러오는 중…'],
  ['failed', () => state({ status: 'error', data: null }), '데이터를 불러오지 못했습니다.'],
  ['denied', () => state({ status: 'error', denied: true, data: null }), '읽기 권한이 없습니다. 관리자에게 요청해 주세요.'],
] as const)('keeps the title, registration action and description ahead of the %s issue state', async (_, read, message) => {
  setup({ canContribute: true, reads: { validationIssues: read } });
  const issues = within(screen.getByRole('region', { name: '사람 등록 항목' }));
  const heading = issues.getByRole('heading', { name: '사람 등록 항목' });
  const register = issues.getByRole('button', { name: '항목 등록' });
  const description = issues.getByText('사람이 등록한 관찰·검토 항목입니다. 규칙 결과·판정·Gate와 별개입니다.');
  expect(heading.compareDocumentPosition(register)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(register.compareDocumentPosition(description)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(description.compareDocumentPosition(issues.getByText(message))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  register.focus();
  await userEvent.setup().keyboard('{Enter}');
  expect(screen.getByRole('dialog', { name: '항목 등록' })).toBeVisible();
});
it('moves keyboard focus to the issue table from the header', async () => {
  setup();
  screen.getByRole('button', { name: '사람 등록 항목으로 이동' }).focus();
  await userEvent.setup().keyboard('{Enter}');
  expect(screen.getByRole('region', { name: '사람 등록 항목' })).toHaveFocus();
  expect(within(screen.getByRole('table', { name: '사람 등록 항목' })).getByText('합성 관찰 항목')).toBeVisible();
});
it('shows the cursor pager only when the human-registered list can move to another page', async () => {
  const user = userEvent.setup();
  const first = setup();
  const issues = () => within(screen.getByRole('region', { name: '사람 등록 항목' }));
  expect(issues().getByText('사람 등록 항목 집계 불가 · 최근 활동순')).toBeVisible();
  expect(issues().queryByRole('button', { name: '다음' })).toBeNull();
  first.unmount();

  const { calls } = setup({ reads: {
    validationIssues: params => params.cursor ? page([{ ...issueRow, title: '둘째 항목' }]) : page([issueRow], 'next'),
  } });
  await user.click(issues().getByRole('button', { name: '다음' }));
  expect(issues().getByText('둘째 항목')).toBeVisible();
  expect(issues().getByRole('button', { name: '다음' })).toBeDisabled();
  expect(calls.filter(call => call.name === 'validationIssues').at(-1)?.params).toHaveProperty('cursor', 'next');
  await user.click(issues().getByRole('button', { name: '이전' }));
  expect(issues().getByText('합성 관찰 항목')).toBeVisible();
});
it('returns to the first issue page while the second read is still pending', async () => {
  const { calls } = setup({ reads: {
    validationIssues: params => params.cursor ? state({ status: 'loading', data: null }) : page([issueRow], 'next'),
  } });
  const user = userEvent.setup();
  const issues = within(screen.getByRole('region', { name: '사람 등록 항목' }));
  expect(issues.queryByRole('button', { name: '처음부터 다시 보기' })).toBeNull();

  await user.click(issues.getByRole('button', { name: '다음' }));
  expect(calls.filter(call => call.name === 'validationIssues').at(-1)?.params).toHaveProperty('cursor', 'next');
  expect(issues.getByRole('status')).toHaveTextContent('불러오는 중…');
  await user.click(issues.getByRole('button', { name: '처음부터 다시 보기' }));

  expect(calls.filter(call => call.name === 'validationIssues').at(-1)?.params).not.toHaveProperty('cursor');
  expect(issues.getByText('합성 관찰 항목')).toBeVisible();
  expect(issues.queryByRole('button', { name: '처음부터 다시 보기' })).toBeNull();
});
it('keeps keyboard focus on the registration action as the loading card becomes a table', async () => {
  let answer: Read = state({ status: 'loading', data: null });
  const { refresh } = setup({ canContribute: true, reads: { validationIssues: () => answer } });
  const user = userEvent.setup();
  const region = screen.getByRole('region', { name: '사람 등록 항목' });
  const issues = within(region);
  const loadingButton = issues.getByRole('button', { name: '항목 등록' });
  region.focus();
  await user.tab();
  expect(loadingButton).toHaveFocus();

  answer = page([issueRow]);
  refresh();
  expect(issues.getByRole('table', { name: '사람 등록 항목' })).toBeVisible();
  expect(loadingButton).not.toBeInTheDocument();
  await waitFor(() => expect(issues.getByRole('button', { name: '항목 등록' })).toHaveFocus());
});
it('opens the issue drawer with description, reference-only evidence, its own thread and history', async () => {
  const t = setup();
  await userEvent.setup().click(screen.getByRole('button', { name: '합성 관찰 항목' }));
  const drawer = within(screen.getByRole('dialog', { name: '합성 관찰 항목' }));
  expect(drawer.getByText('합성 설명 본문')).toBeVisible();
  expect(drawer.getByText('synthetic/sample-01.log:7')).toBeVisible();
  expect(drawer.getByText('항목 댓글 하나')).toBeVisible();
  expect(drawer.getByText('정정 이력 없음')).toBeVisible();
  expect(drawer.queryByText('Round 전체 의견')).toBeNull();
  expect(t.calls.some(c => c.name === 'excerpt')).toBe(false);
  expect(drawer.queryByRole('form', { name: '항목 댓글' })).toBeNull();
});
it('pages a thread with «더 보기» using the server cursor', async () => {
  const t = setup({ reads: { validationIssueThread: p => p.cursor === 'c-2' ? page([comment('c2', '두 번째 페이지 댓글')]) : page([comment('c1', '첫 페이지 댓글')], 'c-2') } });
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '합성 관찰 항목' }));
  const thread = within(screen.getByRole('list', { name: '항목 댓글' }));
  await user.click(thread.getByRole('button', { name: '더 보기' }));
  expect(thread.getByText('첫 페이지 댓글')).toBeVisible();
  expect(thread.getByText('두 번째 페이지 댓글')).toBeVisible();
  expect(thread.queryByRole('button', { name: '더 보기' })).toBeNull();
  expect(t.calls.find(c => c.name === 'validationIssueThread' && c.params.cursor === 'c-2')?.params).toMatchObject({ issueId: ISSUE, limit: 50 });
});
it.each([['denied', state({ status: 'error', denied: true, data: null }), /읽기 권한이 없습니다/], ['hidden', null, /찾을 수 없거나 읽을 수 없습니다/]] as const)('shows no issue body when the detail read is %s', async (_, value, feedback) => {
  setup({ reads: { validationIssueDetail: () => value } });
  await userEvent.setup().click(screen.getByRole('button', { name: '합성 관찰 항목' }));
  const drawer = within(screen.getByRole('dialog'));
  expect(drawer.getByText(feedback)).toBeVisible();
  expect(drawer.queryByText('합성 설명 본문')).toBeNull();
});
it('keeps Round discussion separate from issue threads and offers no compose action without the capability', () => {
  const t = setup();
  tab('Round 토론');
  const list = within(screen.getByRole('list', { name: 'Round 전체 댓글' }));
  expect(list.getByText('Round 전체 의견')).toBeVisible();
  expect(screen.queryByText('항목 댓글 하나')).toBeNull();
  expect(screen.queryByRole('form', { name: 'Round 전체 댓글' })).toBeNull();
  expect(screen.queryByRole('button', { name: '항목 등록' })).toBeNull();
  expect(t.calls.find(c => c.name === 'roundDiscussion')?.params).toMatchObject({ roundId: ROUND });
});
it('puts the comment submit at the end of the character-count row in both thread composers', async () => {
  setup({ canContribute: true });
  tab('Round 토론');
  const roundForm = within(screen.getByRole('form', { name: 'Round 전체 댓글' }));
  const roundCount = roundForm.getByText('0 / 4000자');
  expect(roundCount.parentElement?.lastElementChild).toBe(roundForm.getByRole('button', { name: '댓글 남기기' }));
  expect(roundForm.getByRole('textbox')).toHaveAccessibleDescription('0 / 4000자');

  tab('결과·결함');
  await userEvent.setup().click(screen.getByRole('button', { name: '합성 관찰 항목' }));
  const issue = within(screen.getByRole('dialog'));
  expect(issue.getByText('0 / 4000자').parentElement?.lastElementChild).toBe(issue.getByRole('button', { name: '댓글 남기기' }));
});

it('enforces the comment limit before submit and keeps the draft across tab visits', async () => {
  const t = setup({ canContribute: true });
  tab('Round 토론');
  const box = screen.getByRole('textbox', { name: 'Round 전체 댓글' });
  fireEvent.change(box, { target: { value: '가'.repeat(4001) } });
  expect(screen.getByText(/4001 \/ 4000자 · 상한을 넘어/)).toBeVisible();
  // #2574 follow-up C1: an over-limit submit shows the field error and focuses the box instead of a disabled button.
  fireEvent.click(screen.getByRole('button', { name: '댓글 남기기' }));
  expectFieldError(box, '4000자 이하로 줄여 주세요.');
  expect(box).toHaveFocus();
  expect(t.runs).toEqual([]);
  fireEvent.change(box, { target: { value: '합성 초안' } });
  expect(screen.queryByText('4000자 이하로 줄여 주세요.')).toBeNull();
  tab('원본'); tab('Round 토론');
  expect(screen.getByRole('textbox', { name: 'Round 전체 댓글' })).toHaveValue('합성 초안');
  await userEvent.setup().click(screen.getByRole('button', { name: '댓글 남기기' }));
  expect(t.runs).toEqual([{ name: 'roundDiscussionComment', input: { roundId: ROUND, body: '합성 초안' } }]);
  expect(await screen.findByText('댓글을 남겼습니다.')).toBeVisible();
  expect(screen.getByRole('textbox', { name: 'Round 전체 댓글' })).toHaveValue('');
});
// #2574 follow-up C1: the required mark is «· 필수» (aria-hidden), and a blank comment is reported on submit.
it('marks the comment required with «· 필수», reports a blank submit on the box and clears the error on typing', async () => {
  const t = setup({ canContribute: true });
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '합성 관찰 항목' }));
  const box = screen.getByRole('textbox', { name: '항목 댓글' });
  expect(document.querySelector(`label[for="${box.id}"]`)?.textContent).toBe('항목 댓글· 필수');
  expect(box).toHaveAccessibleDescription('0 / 4000자');
  const submit = screen.getByRole('button', { name: '댓글 남기기' });
  expect(submit).toBeEnabled();
  await user.click(submit);
  expectFieldError(box, '댓글을 입력해 주세요.');
  expect(box).toHaveFocus();
  expect(t.runs).toEqual([]);
  await user.type(box, '합성');
  expect(box).not.toHaveAttribute('aria-invalid');
  expect(screen.queryByText('댓글을 입력해 주세요.')).toBeNull();
});
it('keeps the draft on a rejected comment and surfaces the server field error', async () => {
  setup({ canContribute: true, answers: { validationIssueComment: () => Promise.resolve({ outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['body'], code: 'secret_detected' }] }) } });
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '합성 관찰 항목' }));
  await user.type(screen.getByRole('textbox', { name: '항목 댓글' }), '토큰 같은 값');
  await user.click(screen.getByRole('button', { name: '댓글 남기기' }));
  expect(await screen.findByText('내용: 비밀 정보로 보이는 값은 저장할 수 없습니다.')).toBeVisible();
  expect(screen.getByRole('textbox', { name: '항목 댓글' })).toHaveValue('토큰 같은 값');
});
it('locks the draft after an unknown answer and resends the same request on retry', async () => {
  const retry = vi.fn(() => Promise.resolve(ok({ id: 'c9', issueId: ISSUE })));
  const t = setup({ canContribute: true, answers: { validationIssueComment: () => Promise.resolve({ outcome: 'unknown', data: null, version: null, fieldErrors: [], retry }) } });
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '합성 관찰 항목' }));
  await user.type(screen.getByRole('textbox', { name: '항목 댓글' }), '재시도 초안');
  await user.click(screen.getByRole('button', { name: '댓글 남기기' }));
  expect(await screen.findByText(/처리 결과를 확인하지 못했습니다/)).toBeVisible();
  expect(screen.getByRole('textbox', { name: '항목 댓글' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '댓글 남기기' })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: '같은 요청 다시 확인' }));
  expect(retry).toHaveBeenCalledTimes(1);
  expect(t.runs).toHaveLength(1);
  expect(await screen.findByText('댓글을 남겼습니다.')).toBeVisible();
});
it('registers an issue without a rule and opens its thread', async () => {
  const t = setup({ canContribute: true, answers: { validationIssueRegister: () => Promise.resolve(ok({ id: ISSUE })) } });
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '항목 등록' }));
  const form = within(screen.getByRole('dialog', { name: '항목 등록' }));
  // #2574 follow-up C1: a blank submit marks both required fields and focuses the first one instead of a disabled button.
  await user.click(form.getByRole('button', { name: '항목 등록' }));
  const title = form.getByRole('textbox', { name: '제목' }), body = form.getByRole('textbox', { name: '설명' });
  expectFieldError(title, '제목을 입력해 주세요.');
  expectFieldError(body, '설명을 입력해 주세요.');
  expect(title).toHaveFocus();
  expect(t.runs).toEqual([]);
  await user.type(title, '규칙 밖 관찰');
  expect(title).not.toHaveAttribute('aria-invalid');
  expect(body).toHaveAttribute('aria-invalid', 'true');
  await user.type(body, '자유 설명');
  await user.click(form.getByRole('button', { name: '항목 등록' }));
  expect(t.runs).toEqual([{ name: 'validationIssueRegister', input: { projectId: 'project', firstRoundId: ROUND, title: '규칙 밖 관찰', body: '자유 설명' } }]);
  expect(await screen.findByRole('dialog', { name: '합성 관찰 항목' })).toBeVisible();
  expect(t.calls.some(c => c.name === 'validationIssueDetail' && c.params.issueId === ISSUE)).toBe(true);
});
const occurrenceOk = () => Promise.resolve(ok({ id: 'occ-new', issueId: ISSUE, added: true }));
const evidenceOk = () => Promise.resolve(ok({ id: 'occ-new', issueId: ISSUE, count: 1 }));
const occurrenceInput = { issueId: ISSUE, roundId: ROUND, attemptId: 'attempt', ruleResultId: 'rule-result' };
const evidenceInput = { occurrenceId: 'occ-new', refs: [{ fileRef: 'synthetic/sample-01.log', line: 7, fileSha256: sha }] };
async function openRuleAndPick(user: ReturnType<typeof userEvent.setup>, title = '합성 관찰 항목') {
  await user.click(screen.getByRole('button', { name: 'SYN-R001 · 종료 이벤트 상세 열기' }));
  const drawer = within(screen.getByRole('dialog'));
  await user.click(within(drawer.getByRole('list', { name: '연결할 사람 등록 항목' })).getByRole('button', { name: new RegExp(title) }));
  return drawer;
}
it('puts the link submit at the end of the evidence-choice row', async () => {
  setup({ canLink: true });
  const drawer = await openRuleAndPick(userEvent.setup());
  const evidence = drawer.getByRole('checkbox', { name: /근거 위치 1개도 연결/ });
  expect(evidence.closest('label')?.parentElement?.lastElementChild).toBe(drawer.getByRole('button', { name: '규칙 결과 연결' }));
});
it('links the selected rule result and its evidence locations by reference only, with the link capability', async () => {
  const t = setup({ canLink: true, answers: { validationIssueLinkOccurrence: occurrenceOk, validationIssueLinkEvidence: evidenceOk } });
  const user = userEvent.setup();
  const drawer = await openRuleAndPick(user);
  await user.click(drawer.getByRole('button', { name: '규칙 결과 연결' }));
  expect(await drawer.findByText(/규칙 결과를 연결했습니다. 근거 위치 1개 추가./)).toBeVisible();
  expect(t.runs).toEqual([{ name: 'validationIssueLinkOccurrence', input: occurrenceInput }, { name: 'validationIssueLinkEvidence', input: evidenceInput }]);
  expect(JSON.stringify(t.runs)).not.toContain('종료 이벤트 없음');
});
it('offers link candidates from the whole development project with «더 보기», including an issue only an earlier Round has', async () => {
  const earlier = { ...issueRow, id: 'earlier-issue', firstRoundId: 'earlier-round', title: '이전 Round 항목' };
  const t = setup({ canLink: true, reads: { validationIssues: p => p.projectId ? p.cursor === 'p-2' ? page([earlier]) : page(Array.from({ length: 50 }, (_, i) => ({ ...issueRow, id: `p${i}`, title: `후보 ${i}` })), 'p-2') : page([]) } });
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'SYN-R001 · 종료 이벤트 상세 열기' }));
  const drawer = within(screen.getByRole('dialog'));
  const list = within(drawer.getByRole('list', { name: '연결할 사람 등록 항목' }));
  expect(list.queryByText('이전 Round 항목')).toBeNull();
  await user.click(list.getByRole('button', { name: '더 보기' }));
  await user.click(list.getByRole('button', { name: /이전 Round 항목/ }));
  expect(list.getByRole('button', { name: /이전 Round 항목/ })).toHaveAttribute('aria-pressed', 'true');
  expect(list.getByText(/다른 Round에서 등록/)).toBeVisible();
  await user.click(drawer.getByRole('button', { name: '규칙 결과 연결' }));
  expect(t.runs[0]).toEqual({ name: 'validationIssueLinkOccurrence', input: { ...occurrenceInput, issueId: 'earlier-issue' } });
  const reads = t.calls.filter(c => c.name === 'validationIssues' && c.params.projectId);
  expect(reads.every(c => c.params.projectId === 'project' && !('roundId' in c.params) && c.params.limit === 50)).toBe(true);
  expect(reads.some(c => c.params.cursor === 'p-2')).toBe(true);
});
it('continues to the selected evidence after the occurrence step succeeds on a same-request retry', async () => {
  const occurrenceRetry = vi.fn(occurrenceOk);
  const t = setup({ canLink: true, answers: { validationIssueLinkOccurrence: () => Promise.resolve({ outcome: 'unknown', data: null, version: null, fieldErrors: [], retry: occurrenceRetry }), validationIssueLinkEvidence: evidenceOk } });
  const user = userEvent.setup();
  const drawer = await openRuleAndPick(user);
  await user.click(drawer.getByRole('button', { name: '규칙 결과 연결' }));
  await user.click(await drawer.findByRole('button', { name: '같은 요청 다시 확인' }));
  expect(await drawer.findByText(/규칙 결과를 연결했습니다. 근거 위치 1개 추가./)).toBeVisible();
  expect(occurrenceRetry).toHaveBeenCalledTimes(1);
  expect(t.runs).toEqual([{ name: 'validationIssueLinkOccurrence', input: occurrenceInput }, { name: 'validationIssueLinkEvidence', input: evidenceInput }]);
});
it('reports the finished link after an evidence retry, even when the rule drawer was closed and reopened in between', async () => {
  const evidenceRetry = vi.fn(evidenceOk);
  const t = setup({ canLink: true, answers: { validationIssueLinkOccurrence: occurrenceOk, validationIssueLinkEvidence: () => Promise.resolve({ outcome: 'unknown', data: null, version: null, fieldErrors: [], retry: evidenceRetry }) } });
  const user = userEvent.setup();
  const drawer = await openRuleAndPick(user);
  await user.click(drawer.getByRole('button', { name: '규칙 결과 연결' }));
  await drawer.findByRole('button', { name: '같은 요청 다시 확인' });
  await user.click(drawer.getByRole('button', { name: '상세 닫기' }));
  await user.click(screen.getByRole('button', { name: 'SYN-R001 · 종료 이벤트 상세 열기' }));
  const reopened = within(screen.getByRole('dialog'));
  expect(reopened.getByRole('button', { name: '규칙 결과 연결' })).toBeDisabled();
  await user.click(reopened.getByRole('button', { name: '같은 요청 다시 확인' }));
  expect(await reopened.findByText(/규칙 결과를 연결했습니다. 근거 위치 1개 추가./)).toBeVisible();
  expect(evidenceRetry).toHaveBeenCalledTimes(1);
  expect(t.runs.map(r => r.name)).toEqual(['validationIssueLinkOccurrence', 'validationIssueLinkEvidence']);
});
it('drops later cursor pages when the first page is answered again after a comment, so the new comment is reachable', async () => {
  const comments = [comment('c1', '첫 댓글'), comment('c2', '둘째 댓글')];
  let generation = 1;
  // Each answer generation is a server snapshot: an old cursor never sees comments written after its first page.
  const thread = (p: Record<string, unknown>) => {
    const done = (data: CursorPage<DiscussionComment>) => state({ status: 'done', data, completedAt: generation });
    if (p.cursor === 'g1-2') return done(page(comments.slice(1, 2)));
    if (p.cursor === 'g2-2') return done(page(comments.slice(1)));
    return done(page(comments.slice(0, 1), `g${generation}-2`));
  };
  setup({ canContribute: true, reads: { validationIssueThread: thread }, answers: { validationIssueComment: input => { comments.push(comment('c3', String(input.body), 'actor')); generation = 2; return Promise.resolve(ok({ id: 'c3', issueId: ISSUE })); } } });
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '합성 관찰 항목' }));
  const list = () => within(screen.getByRole('list', { name: '항목 댓글' }));
  await user.click(list().getByRole('button', { name: '더 보기' }));
  expect(list().getByText('둘째 댓글')).toBeVisible();
  expect(list().queryByRole('button', { name: '더 보기' })).toBeNull();
  await user.type(screen.getByRole('textbox', { name: '항목 댓글' }), '셋째 댓글');
  await user.click(screen.getByRole('button', { name: '댓글 남기기' }));
  await user.click(await list().findByRole('button', { name: '더 보기' }));
  expect(list().getByText('셋째 댓글')).toBeVisible();
  expect(list().getAllByText('둘째 댓글')).toHaveLength(1);
});
it('offers a restart from the first page when a later cursor page fails', async () => {
  let failed = 0;
  setup({ reads: { validationIssueThread: p => p.cursor === 'c-2' ? (failed += 1, state({ status: 'error', data: null })) : page([comment('c1', '첫 댓글')], 'c-2') } });
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '합성 관찰 항목' }));
  const list = within(screen.getByRole('list', { name: '항목 댓글' }));
  await user.click(list.getByRole('button', { name: '더 보기' }));
  expect(list.getByText(/다음 페이지를 읽지 못했습니다/)).toBeVisible();
  await user.click(list.getByRole('button', { name: '처음부터 다시 보기' }));
  expect(list.getByRole('button', { name: '더 보기' })).toBeVisible();
  expect(list.queryByText(/다음 페이지를 읽지 못했습니다/)).toBeNull();
  expect(failed).toBeGreaterThan(0);
});
it('omits the link section without the link capability', async () => {
  setup({ canContribute: true });
  await userEvent.setup().click(screen.getByRole('button', { name: 'SYN-R001 · 종료 이벤트 상세 열기' }));
  expect(within(screen.getByRole('dialog')).queryByText('사람 등록 항목 연결')).toBeNull();
});


it('MEN-50 validates the issue project before displaying its body or composer', async () => {
  const t = setup({ canContribute: true, reads: { validationIssueDetail: () => ({ ...detail, projectId: 'other-project' }) } });
  await userEvent.setup().click(screen.getByRole('button', { name: '합성 관찰 항목' }));
  expect(screen.getByText('이 개발 건에 속한 사람 등록 항목이 아닙니다.')).toBeVisible();
  expect(screen.queryByText('합성 설명 본문')).toBeNull();
  expect(screen.queryByRole('form', { name: '항목 댓글' })).toBeNull();
  expect(t.calls.some(c => c.name === 'validationIssueThread')).toBe(false);
});
