import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import type { Attempt, CursorPage, DiscussionComment, Project, ReadState, RequestDetail, RoundDetail, RuleResult, ScreenProps, Presentation, ValidationIssueRow, WriteResult } from '../contracts';
import { fakeUi, RoundScreen } from './presentation';

const ROUND = '00000000-0000-4000-8000-000000000003';
const ISSUE = '00000000-0000-4000-8000-000000000501';
const project = { id: 'project', model: { code: 'SYN-300' }, softwareLabel: '3.2.1' } as Project;
const attempt: Attempt = { id: 'attempt', attemptNo: 2, outcome: 'succeeded', verdict: 'fail', workerActorId: 'actor', manifestMatches: true, counts: { FAIL: 1 }, requiredUnchecked: 0, ruleCount: 1, startedAt: '', endedAt: '', ruleSetRevision: null, inputManifestDigest: '' };
const request = { id: 'request', roundId: ROUND, projectId: project.id, state: 'succeeded', attempts: [attempt] } as RequestDetail;
const sha = 'a'.repeat(64);
const rule: RuleResult = { id: 'rule-result', ruleId: 'SYN-R001', result: 'FAIL', required: true, expected: '종료 이벤트', observed: '종료 이벤트 없음', evidence: [{ fileRef: 'synthetic/sample-01.log', line: 7, fileSha256: sha, hasExcerpt: true }], hasExcerpt: true };
const round: RoundDetail = { id: ROUND, projectId: 'project', seq: 3, stage: 'alpha', status: 'open', version: '1', createdAt: '', specPin: null, sampleManifestDigest: '', note: null, sampleSet: { sourceOwner: 'synthetic', files: [{ fileRef: 'synthetic/sample-01.log', order: 1, sha256: sha }] }, gateDecisions: [], gateAvailability: { targetStage: 'beta', projectVersion: '1', reasons: [], decisions: { approved: { allowed: false, reasons: [] }, rejected: { allowed: true, reasons: [] }, exception: { allowed: true, reasons: [] } }, basis: {} } };
const issueRow: ValidationIssueRow = { id: ISSUE, projectId: 'project', firstRoundId: ROUND, title: '합성 관찰 항목', reporterActorId: 'actor', createdAt: '2026-11-07T00:00:00Z', lastActivityAt: '2026-11-07T00:00:00Z', commentCount: 1, occurrenceCount: 1, roundCount: 1, displayNo: 1, state: 'reported', assigneeActorId: null };
const comment = (id: string, body: string, author = 'other-actor-id'): DiscussionComment => ({ id, authorActorId: author, body, correctsCommentId: null, createdAt: '2026-11-07T00:00:00Z' });

type Read = unknown;
/** Marks a read state (status/denied) rather than data; RoundDetail itself has a `status` field. */
const state = (value: Partial<ReadState<unknown>>) => ({ readState: value });
type Options = { /** Labels the host's rule gives (3763i); omitted, the host gives no labels. */ people?: Record<string, string>; source?: boolean; issueDetail?: Presentation['issueDetail'] | null; canContribute?: boolean; canLink?: boolean; pendingActions?: ReadonlySet<string>; reads?: Record<string, (params: Record<string, unknown>) => Read>; answers?: Record<string, (input: Record<string, unknown>) => Promise<WriteResult>> };
const ok = (data: Record<string, unknown>): WriteResult => ({ outcome: 'ok', data, version: null, fieldErrors: [] });
const page = <T,>(rows: T[], nextCursor?: string): CursorPage<T> => ({ rows, ...(nextCursor ? { nextCursor } : {}) });
const base: Record<string, (params: Record<string, unknown>) => Read> = {
  roundDetail: () => round, requests: () => ({ rows: [request], total: 1 }), requestDetail: () => request, ruleResults: () => ({ rows: [rule], total: 1 }),
  validationIssues: () => page([issueRow]),
  roundDiscussion: () => page([comment('r1', 'Round 전체 의견')]),
};
function setup(options: Options = {}) {
  const calls: { name: string; params: Record<string, unknown> }[] = [];
  const runs: { name: string; input: Record<string, unknown> }[] = [];
  const asked: (readonly string[])[] = [];
  function Host() {
    const [state, setState] = useState<Record<string, string>>({});
    const props: ScreenProps = {
      ui: fakeUi({
        ...(options.source === false ? { sourceView: undefined } : {}),
        issueDetail: options.issueDetail === null ? undefined : options.issueDetail ?? (parts => <section role="dialog" aria-label="합성 관찰 항목"><span>{parts.issueId}</span><button type="button" onClick={parts.onClose}>상세 닫기</button></section>),
      }), actorId: 'actor', canProject: false, canRound: false, canGate: false, canContribute: options.canContribute ?? false, canLink: options.canLink ?? false, state, setSelection: vi.fn(),
      // The host calls a write's `onWritten` once it lands (`ScreenProps.setState`).
      setState: (patch, options) => { setState(previous => { const next = { ...previous }; for (const [key, value] of Object.entries(patch)) { if (value === undefined) delete next[key]; else next[key] = value; } return next; }); options?.onWritten?.(); },
      api: {
        useRead: <T,>(name: string, params: Record<string, unknown>, enabled = true): ReadState<T> => {
          if (enabled) calls.push({ name, params });
          const value = (options.reads?.[name] ?? base[name])?.(params) ?? null;
          const shaped = value && typeof value === 'object' && 'readState' in value ? (value as { readState: Partial<ReadState<T>> }).readState : { status: 'done' as const, data: value as T };
          return { status: 'done', data: null, retry: vi.fn(), ...shaped } as ReadState<T>;
        },
        ...(options.people ? { useActorLabels: (ids: readonly string[]) => { asked.push(ids); return (id: string) => options.people?.[id] ?? `fallback ${id}`; } } : {}),
        useAction: (name: string) => ({ pending: options.pendingActions?.has(name) ?? false, run: (input: Record<string, unknown>) => { runs.push({ name, input }); return options.answers?.[name]?.(input) ?? Promise.resolve(ok({ id: 'new' })); } }),
      },
    };
    return <RoundScreen {...props} project={project} roundId={ROUND} />;
  }
  const view = render(<Host />);
  return { ...view, refresh: () => view.rerender(<Host />), calls, runs, asked };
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
  expect(issues().getByRole('button', { name: '다음' })).toHaveAttribute('aria-disabled', 'true');
  expect(issues().getByRole('button', { name: '다음' })).not.toBeDisabled();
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
it.each([true, false])('hands the item UUID, project, focus and close to the host (source view: %s)', async source => {
  const issueDetail = vi.fn<NonNullable<Presentation['issueDetail']>>(parts => <section role="dialog">
    <button type="button" onClick={parts.onClose}>상세 닫기</button>
    {parts.source ? <button type="button" onClick={() => parts.source?.open(1, 7)}>Open evidence</button> : null}
  </section>);
  const t = setup({ source, issueDetail });
  const user = userEvent.setup();
  const opener = screen.getByRole('button', { name: '합성 관찰 항목' });
  await user.click(opener);
  const parts = issueDetail.mock.lastCall?.[0];
  expect(parts?.issueId).toBe(ISSUE);
  expect(parts?.expectedProjectId).toBe('project');
  expect(parts?.hostRoundId).toBe(ROUND);
  expect(parts?.returnFocusRef.current === opener).toBe(true);
  if (source) expect(parts?.source).toMatchObject({ roundId: ROUND, files: round.sampleSet.files });
  else expect(parts).not.toHaveProperty('source');
  expect(t.calls.some(c => c.name === 'validationIssueDetail' || c.name === 'excerpt')).toBe(false);
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '상세 닫기' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  if (source) {
    await user.click(opener);
    await user.click(screen.getByRole('button', { name: 'Open evidence' }));
    expect(screen.getByText('합성 원본')).toBeVisible();
  }
});
it('does not open an item drawer when a host omits the seam', () => {
  const view = setup({ issueDetail: null });
  fireEvent.click(screen.getByRole('button', { name: '합성 관찰 항목' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(view.calls.some(call => call.name === 'validationIssueDetail')).toBe(false);
});

it('keeps Round discussion separate from issue threads and offers no compose action without the capability', () => {
  const t = setup();
  tab('차수 토론');
  const list = within(screen.getByRole('list', { name: '차수 전체 댓글' }));
  expect(list.getByText('Round 전체 의견')).toBeVisible();
  expect(screen.queryByText('항목 댓글 하나')).toBeNull();
  expect(screen.queryByRole('form', { name: '차수 전체 댓글' })).toBeNull();
  expect(screen.queryByRole('button', { name: '항목 등록' })).toBeNull();
  expect(t.calls.find(c => c.name === 'roundDiscussion')?.params).toMatchObject({ roundId: ROUND });
});
it('puts the comment submit at the end of the character-count row in the Round discussion composer', () => {
  setup({ canContribute: true });
  tab('차수 토론');
  const roundForm = within(screen.getByRole('form', { name: '차수 전체 댓글' }));
  const roundCount = roundForm.getByText('0 / 4000자');
  expect(roundCount.parentElement?.lastElementChild).toBe(roundForm.getByRole('button', { name: '댓글 남기기' }));
  expect(roundForm.getByRole('textbox')).toHaveAccessibleDescription('0 / 4000자');
});

it('enforces the comment limit before submit and keeps the draft across tab visits', async () => {
  const t = setup({ canContribute: true });
  tab('차수 토론');
  const box = screen.getByRole('textbox', { name: '차수 전체 댓글' });
  fireEvent.change(box, { target: { value: '가'.repeat(4001) } });
  expect(screen.getByText(/4001 \/ 4000자 · 상한을 넘어/)).toBeVisible();
  // #2574 follow-up C1: an over-limit submit shows the field error and focuses the box instead of a disabled button.
  fireEvent.click(screen.getByRole('button', { name: '댓글 남기기' }));
  expectFieldError(box, '4000자 이하로 줄여 주세요.');
  expect(box).toHaveFocus();
  expect(t.runs).toEqual([]);
  fireEvent.change(box, { target: { value: '합성 초안' } });
  expect(screen.queryByText('4000자 이하로 줄여 주세요.')).toBeNull();
  tab('원본'); tab('차수 토론');
  expect(screen.getByRole('textbox', { name: '차수 전체 댓글' })).toHaveValue('합성 초안');
  await userEvent.setup().click(screen.getByRole('button', { name: '댓글 남기기' }));
  expect(t.runs).toEqual([{ name: 'roundDiscussionComment', input: { roundId: ROUND, body: '합성 초안' } }]);
  expect(await screen.findByText('댓글을 남겼습니다.')).toBeVisible();
  expect(screen.getByRole('textbox', { name: '차수 전체 댓글' })).toHaveValue('');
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
  expect(within(screen.getByRole('dialog')).getByText(ISSUE)).toBeVisible();
});
it('keeps a standalone Round comment draft through a retryable Round read error', async () => {
  let answer: Read = round;
  const t = setup({ canContribute: true, reads: { roundDetail: () => answer } });
  tab('차수 토론');
  fireEvent.change(screen.getByRole('textbox', { name: '차수 전체 댓글' }), { target: { value: '합성 초안' } });
  answer = state({ status: 'error', data: null, retry: () => { answer = round; t.refresh(); } });
  t.refresh();
  expect(screen.queryByRole('textbox', { name: '차수 전체 댓글' })).toBeNull();
  await userEvent.setup().click(screen.getByRole('button', { name: '다시 시도' }));
  expect(screen.getByRole('textbox', { name: '차수 전체 댓글' })).toHaveValue('합성 초안');
});

it.each([
  ['denial', state({ status: 'error', denied: true, data: null })],
  ['missing Round', null],
  ['different Round', { ...round, id: 'different-round' }],
])('drops the standalone workbench after %s', (_, lost) => {
  let answer: Read = round;
  const t = setup({ canContribute: true, reads: { roundDetail: () => answer } });
  tab('차수 토론');
  fireEvent.change(screen.getByRole('textbox', { name: '차수 전체 댓글' }), { target: { value: '합성 초안' } });
  answer = lost;
  t.refresh();
  expect(screen.queryByRole('textbox', { name: '차수 전체 댓글' })).toBeNull();
  answer = round;
  t.refresh();
  expect(screen.getByRole('textbox', { name: '차수 전체 댓글' })).toHaveValue('');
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
  expect(list.getByText(/다른 차수에서 등록/)).toBeVisible();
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
it('omits the link section without the link capability', async () => {
  setup({ canContribute: true });
  await userEvent.setup().click(screen.getByRole('button', { name: 'SYN-R001 · 종료 이벤트 상세 열기' }));
  expect(within(screen.getByRole('dialog')).queryByText('사람 등록 항목 연결')).toBeNull();
});

it('waits for both steps of another rule link before allowing an evidence retry', async () => {
  const second = { ...rule, id: 'rule-result-b', ruleId: 'SYN-R002' };
  let finishOccurrenceB!: (result: WriteResult) => void;
  let finishEvidenceB!: (result: WriteResult) => void;
  const occurrenceB = new Promise<WriteResult>(resolve => { finishOccurrenceB = resolve; });
  const evidenceB = new Promise<WriteResult>(resolve => { finishEvidenceB = resolve; });
  const evidenceRetry = vi.fn(evidenceOk);
  const t = setup({
    canLink: true,
    reads: { ruleResults: () => ({ rows: [rule, second], total: 2 }) },
    answers: {
      validationIssueLinkOccurrence: input => input.ruleResultId === second.id ? occurrenceB : occurrenceOk(),
      validationIssueLinkEvidence: input => input.occurrenceId === 'occ-b' ? evidenceB
        : Promise.resolve({ outcome: 'unknown', data: null, version: null, fieldErrors: [], retry: evidenceRetry }),
    },
  });
  const user = userEvent.setup();
  const first = await openRuleAndPick(user);
  await user.click(first.getByRole('button', { name: '규칙 결과 연결' }));
  await first.findByRole('button', { name: '같은 요청 다시 확인' });
  await user.click(first.getByRole('button', { name: '상세 닫기' }));
  await user.click(screen.getByRole('button', { name: 'SYN-R002 · 종료 이벤트 상세 열기' }));
  const next = within(screen.getByRole('dialog'));
  await user.click(next.getByRole('button', { name: /합성 관찰 항목/ }));
  await user.click(next.getByRole('button', { name: '규칙 결과 연결' }));
  await user.click(next.getByRole('button', { name: '상세 닫기' }));
  await user.click(screen.getByRole('button', { name: 'SYN-R001 · 종료 이벤트 상세 열기' }));
  const retry = screen.getByRole('button', { name: '같은 요청 다시 확인' });
  expect(retry).toHaveAttribute('aria-disabled', 'true');
  expect(retry).not.toBeDisabled();
  await user.click(retry);
  expect(evidenceRetry).not.toHaveBeenCalled();
  finishOccurrenceB(ok({ id: 'occ-b', added: true }));
  await waitFor(() => expect(t.runs.filter(run => run.name === 'validationIssueLinkEvidence' && run.input.occurrenceId === 'occ-b')).toHaveLength(1));
  expect(retry).toHaveAttribute('aria-disabled', 'true');
  finishEvidenceB(ok({ id: 'occ-b', count: 1 }));
  await waitFor(() => expect(retry).not.toHaveAttribute('aria-disabled', 'true'));
  await user.click(retry);
  expect(evidenceRetry).toHaveBeenCalledTimes(1);
});

it('labels the Round discussion author and the issue table assignee through the host rule, asking with each person\'s id (3763i)', () => {
  const t = setup({ people: { 'other-actor-id': '김개발', 'assignee-actor': '이담당' }, reads: {
    validationIssues: () => page([{ ...issueRow, assigneeActorId: 'assignee-actor' }, { ...issueRow, id: 'b', title: '이름 없는 담당 항목', assigneeActorId: 'unnamed-actor' }]),
    roundDiscussion: () => page([comment('r1', 'Round 전체 의견'), comment('r2', '이름 없는 의견', 'unnamed-actor')]),
  } });
  const table = within(screen.getByRole('region', { name: '사람 등록 항목' }));
  expect(table.getByText('이담당')).toBeVisible();
  expect(table.getByText('fallback unnamed-actor')).toBeVisible();
  tab('차수 토론');
  const list = within(screen.getByRole('list', { name: '차수 전체 댓글' }));
  expect(list.getByText('Round 전체 의견').closest('article')).toHaveTextContent(/^김개발 · /);
  expect(list.getByText('이름 없는 의견').closest('article')).toHaveTextContent(/^fallback unnamed-actor · /);
  expect(t.asked.flat()).toEqual(expect.arrayContaining(['assignee-actor', 'other-actor-id', 'unnamed-actor']));
});

it('shows «이름 확인 불가» when the host gives no label rule (#4085)', () => {
  setup({ reads: { validationIssues: () => page([{ ...issueRow, assigneeActorId: 'actor' }]) } });
  expect(within(screen.getByRole('region', { name: '사람 등록 항목' })).getByText('이름 확인 불가')).toBeVisible();
  tab('차수 토론');
  expect(within(screen.getByRole('list', { name: '차수 전체 댓글' })).getByText('Round 전체 의견').closest('article')).toHaveTextContent(/^이름 확인 불가 · /);
});

it('keeps focus on issue pager buttons while loading and uses aria-disabled with guard at bounds (#4819)', async () => {
  let page2: Read = state({ status: 'loading', data: null });
  let page1: Read = page([issueRow], 'next');
  const { refresh, calls } = setup({ reads: {
    validationIssues: params => params.cursor ? page2 : page1,
  } });
  const user = userEvent.setup();
  const issues = () => within(screen.getByRole('region', { name: '사람 등록 항목' }));

  const prev = issues().getByRole('button', { name: '이전' });
  const next = issues().getByRole('button', { name: '다음' });
  expect(prev).toHaveAttribute('aria-disabled', 'true');
  expect(prev).not.toBeDisabled();

  next.focus();
  await user.keyboard('{Enter}');
  expect(document.activeElement).toBe(next);
  expect(next).toHaveAttribute('aria-disabled', 'true');
  expect(next).not.toBeDisabled();

  const callsWhileLoading = calls.filter(c => c.name === 'validationIssues').length;
  await user.click(next);
  expect(calls.filter(c => c.name === 'validationIssues')).toHaveLength(callsWhileLoading);

  page2 = page([{ ...issueRow, id: 'issue-2', title: '둘째 항목' }]);
  refresh();
  expect(issues().getByText('둘째 항목')).toBeVisible();
  expect(document.activeElement).toBe(next);
  expect(next).toHaveAttribute('aria-disabled', 'true');
  expect(next).not.toBeDisabled();

  const callsAtEnd = calls.filter(c => c.name === 'validationIssues').length;
  await user.click(next);
  expect(calls.filter(c => c.name === 'validationIssues')).toHaveLength(callsAtEnd);

  page1 = state({ status: 'loading', data: null });
  const prevOnPage2 = issues().getByRole('button', { name: '이전' });
  prevOnPage2.focus();
  await user.keyboard('{Enter}');
  expect(document.activeElement).toBe(prevOnPage2);
  page1 = page([issueRow], 'next');
  refresh();
  expect(document.activeElement).toBe(prevOnPage2);
  expect(prevOnPage2).toHaveAttribute('aria-disabled', 'true');
  expect(prevOnPage2).not.toBeDisabled();
});

it('does not steal focus moved elsewhere while the next issue page is loading (#4819)', async () => {
  let page2: Read = state({ status: 'loading', data: null });
  const { refresh } = setup({ reads: {
    validationIssues: params => params.cursor ? page2 : page([issueRow], 'next'),
  } });
  const user = userEvent.setup();
  const issues = () => within(screen.getByRole('region', { name: '사람 등록 항목' }));

  const next = issues().getByRole('button', { name: '다음' });
  next.focus();
  await user.keyboard('{Enter}');

  const jump = screen.getByRole('button', { name: '사람 등록 항목으로 이동' });
  jump.focus();
  expect(document.activeElement).toBe(jump);

  page2 = page([{ ...issueRow, id: 'issue-2', title: '둘째 항목' }]);
  refresh();
  expect(issues().getByText('둘째 항목')).toBeVisible();
  expect(document.activeElement).toBe(jump);
});

it('removes issue table on failed next page, announces error once, and moves focus to the issues region (#4819)', async () => {
  const page2: Read = state({ status: 'error', data: null });
  setup({ reads: {
    validationIssues: params => params.cursor ? page2 : page([issueRow], 'next'),
  } });
  const user = userEvent.setup();
  const region = screen.getByRole('region', { name: '사람 등록 항목' });
  const issues = () => within(region);

  const next = issues().getByRole('button', { name: '다음' });
  next.focus();
  await user.keyboard('{Enter}');

  expect(issues().queryByRole('table')).toBeNull();
  expect(issues().queryByRole('button', { name: '다음' })).toBeNull();
  expect(issues().getByRole('button', { name: '처음부터 다시 보기' })).toBeVisible();
  expect(issues().getAllByText(/다음 페이지를 읽지 못했습니다\./)).toHaveLength(1);
  expect(issues().getByRole('alert')).toHaveTextContent('다음 페이지를 읽지 못했습니다.');
  expect(document.activeElement).toBe(region);

  const restart = issues().getByRole('button', { name: '처음부터 다시 보기' });
  restart.focus();
  await user.keyboard('{Enter}');
  expect(issues().getByText('합성 관찰 항목')).toBeVisible();
  expect(document.activeElement).toBe(region);
});

it('removes former issue text on failure, refusal, and permission change (#4819-R)', () => {
  let issueState: Read = page([issueRow], 'next');
  const { refresh } = setup({ reads: { validationIssues: () => issueState } });
  const region = screen.getByRole('region', { name: '사람 등록 항목' });
  expect(within(region).getByText('합성 관찰 항목')).toBeVisible();

  issueState = state({ status: 'error', data: null });
  refresh();
  expect(within(region).queryByText('합성 관찰 항목')).toBeNull();
  expect(within(region).queryByRole('table')).toBeNull();

  issueState = state({ status: 'error', denied: true, data: null });
  refresh();
  expect(within(region).queryByText('합성 관찰 항목')).toBeNull();
  expect(within(region).queryByRole('table')).toBeNull();
});

it('keeps WriteError retry mounted with aria-disabled while pending and moves focus to submit on success in CommentComposer (#4819)', async () => {
  const pendingActions = new Set<string>();
  let resolveRetry!: (result: WriteResult) => void;
  let refreshView: () => void = () => {};
  const retry = vi.fn(() => {
    pendingActions.add('roundDiscussionComment');
    refreshView();
    return new Promise<WriteResult>(resolve => {
      resolveRetry = value => { pendingActions.delete('roundDiscussionComment'); refreshView(); resolve(value); };
    });
  });
  const view = setup({
    canContribute: true,
    pendingActions,
    answers: {
      roundDiscussionComment: () => Promise.resolve({ outcome: 'unknown', data: null, version: null, fieldErrors: [], retry }),
    },
  });
  refreshView = view.refresh;
  const user = userEvent.setup();
  tab('차수 토론');
  const form = screen.getByRole('form', { name: '차수 전체 댓글' });
  await user.type(within(form).getByRole('textbox'), '첫 번째 댓글');
  await user.click(within(form).getByRole('button', { name: '댓글 남기기' }));

  const retryButton = await within(form).findByRole('button', { name: '같은 요청 다시 확인' });
  retryButton.focus();
  await user.keyboard('{Enter}');

  // While retry is in flight: alert and button stay mounted, aria-disabled (not native disabled), and second press does nothing.
  expect(within(form).getByRole('alert')).toBeVisible();
  expect(retryButton).toBeInTheDocument();
  expect(document.activeElement).toBe(retryButton);
  expect(retryButton).toHaveAttribute('aria-disabled', 'true');
  expect(retryButton).not.toBeDisabled();
  await user.click(retryButton);
  expect(retry).toHaveBeenCalledTimes(1);

  resolveRetry(ok({ id: 'comment-1' }));
  await waitFor(() => expect(within(form).queryByRole('button', { name: '같은 요청 다시 확인' })).toBeNull());
  expect(document.activeElement).toBe(form);
});

it('focuses CommentComposer form region on retry success even when submit is disabled (#4819-R)', async () => {
  let resolveRetry!: (result: WriteResult) => void;
  const retry = vi.fn(() => new Promise<WriteResult>(resolve => { resolveRetry = resolve; }));
  const view = setup({
    canContribute: true,
    answers: {
      roundDiscussionComment: async () => ({ outcome: 'unknown', data: null, version: null, fieldErrors: [], retry }),
    },
  });
  const user = userEvent.setup();
  tab('차수 토론');
  const form = screen.getByRole('form', { name: '차수 전체 댓글' });
  await user.type(within(form).getByRole('textbox'), '잠긴 댓글');
  await user.click(within(form).getByRole('button', { name: '댓글 남기기' }));

  const retryButton = await within(form).findByRole('button', { name: '같은 요청 다시 확인' });
  retryButton.focus();
  await user.keyboard('{Enter}');

  // While retry settles, keep submit disabled (e.g. awaiting refresh / locked) -> focus still lands on form region.
  resolveRetry(ok({ id: 'comment-2' }));
  await waitFor(() => expect(within(form).queryByRole('button', { name: '같은 요청 다시 확인' })).toBeNull());
  expect(document.activeElement).toBe(form);
  view.unmount();
});

it('does not steal focus when the user moves away while WriteError retry is pending in CommentComposer (#4819)', async () => {
  let resolveRetry!: (result: WriteResult) => void;
  const retry = vi.fn(() => new Promise<WriteResult>(resolve => { resolveRetry = resolve; }));
  setup({
    canContribute: true,
    answers: {
      roundDiscussionComment: () => Promise.resolve({ outcome: 'unknown', data: null, version: null, fieldErrors: [], retry }),
    },
  });
  const user = userEvent.setup();
  tab('차수 토론');
  const form = screen.getByRole('form', { name: '차수 전체 댓글' });
  await user.type(within(form).getByRole('textbox'), '두 번째 댓글');
  await user.click(within(form).getByRole('button', { name: '댓글 남기기' }));

  const retryButton = await within(form).findByRole('button', { name: '같은 요청 다시 확인' });
  retryButton.focus();
  await user.keyboard('{Enter}');

  const otherTab = screen.getByRole('tab', { name: '결과·결함' });
  otherTab.focus();
  expect(document.activeElement).toBe(otherTab);

  resolveRetry(ok({ id: 'comment-2' }));
  await waitFor(() => expect(within(form).queryByRole('button', { name: '같은 요청 다시 확인' })).toBeNull());
  expect(document.activeElement).toBe(otherTab);
});
