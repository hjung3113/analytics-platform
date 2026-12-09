import { useEffect, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Presentation, Project, ReadState, RoundDetail, RuleResult, ScreenProps, ValidationIssueRow } from '../contracts';
import { RoundFrame } from '../RoundScreen';
import { fakeUi, Table } from './presentation';

// #3763: leaving a 사람 등록 항목 with an unsaved state change asks first. Every action that moves off the issue is one address
// write, and what it does on the screen (close the issue, open the Gate, the composer or a rule, set the focus return) happens only
// when that write lands. «머무르기» leaves the screen as it was; a later, different move never picks up a kept-out one.
const project = { id: 'project', model: { code: 'SYN-300' } } as Project;
const round = {
  id: 'round', projectId: 'project', seq: 3, status: 'open', gateDecisions: [],
  sampleSet: { files: [] }, gateAvailability: {
    projectVersion: '1', targetStage: null, reasons: [], basis: null,
    decisions: { approved: { allowed: false, reasons: [] }, rejected: { allowed: false, reasons: [] }, exception: { allowed: false, reasons: [] } },
  },
} as unknown as RoundDetail;
const attempt = { id: 'attempt', attemptNo: 1, outcome: 'succeeded', counts: {}, manifestMatches: true };
const request = { id: 'request', roundId: round.id, attempts: [attempt] };
const rule = { id: 'rule-result', ruleId: 'SYN-R001', result: 'FAIL', required: true, expected: '종료 이벤트', observed: '종료 이벤트 없음', evidence: [], hasExcerpt: false } as unknown as RuleResult;
const issueRow = (id: string, displayNo: number, title: string): ValidationIssueRow => ({
  id, displayNo, projectId: project.id, firstRoundId: round.id, title, reporterActorId: 'actor', createdAt: '2026-12-01T00:20:00Z',
  lastActivityAt: '2026-12-01T00:20:00Z', commentCount: 0, occurrenceCount: 0, roundCount: 1, state: 'reported', assigneeActorId: null,
});
const first = issueRow('issue-1', 7, '합성 토론 항목');
const second = issueRow('issue-2', 8, '다른 합성 항목');

type IssueDetailParts = Parameters<NonNullable<Presentation['issueDetail']>>[0];
type Write = { patch: Record<string, string | undefined>; options?: { onWritten?(): void } };

/** The platform drawer hands focus to `returnFocusRef` when it goes away. */
function IssueDrawer({ parts, onDraft }: { parts: IssueDetailParts; onDraft(): void }) {
  const { returnFocusRef } = parts;
  useEffect(() => () => returnFocusRef.current?.focus(), [returnFocusRef]);
  return <section role="dialog" aria-label="사람 등록 항목">
    <span>{parts.issueId}</span>
    <button type="button" onClick={onDraft}>상태 변경 사유 입력</button>
    <button type="button" onClick={parts.onClose}>상세 닫기</button>
  </section>;
}

/**
 * The host as the Kernel runs it: with a draft, an address write is held (the first one only; a later one is dropped), «머무르기»
 * drops it, and the confirm writes it and only then calls its `onWritten` (`@ap/kernel` `setPage`).
 */
function setup(options: { canGate?: boolean; canContribute?: boolean } = {}) {
  const guard = { dirty: false, held: null as Write | null, stay: () => {}, discard: () => {} };
  let replaceRows = () => {};
  let generation = 0;
  const ui = fakeUi({
    issueDetail: parts => <IssueDrawer parts={parts} onDraft={() => { guard.dirty = true; }} />,
    // A protected list refresh replaces the row buttons even when the same issue stays open.
    table: parts => <Table key={generation} {...parts} />,
  });
  function Host() {
    const [state, setState] = useState<Record<string, string>>({ request: request.id, attempt: attempt.id });
    const [, setGeneration] = useState(0);
    replaceRows = () => { generation += 1; setGeneration(generation); };
    // A write that changes nothing is refused and calls nothing, as on the Kernel.
    const write = ({ patch, options: written }: Write) => {
      if (Object.entries(patch).every(([key, value]) => state[key] === value)) return;
      setState(old => Object.fromEntries(Object.entries({ ...old, ...patch }).filter((entry): entry is [string, string] => entry[1] !== undefined)));
      written?.onWritten?.();
    };
    guard.stay = () => act(() => { guard.held = null; });
    guard.discard = () => act(() => { const held = guard.held; guard.held = null; guard.dirty = false; if (held) write(held); });
    const props: ScreenProps = {
      ui, state, actorId: 'actor', canProject: false, canRound: false, canGate: options.canGate ?? false, canContribute: options.canContribute ?? false, setSelection: vi.fn(),
      setState: (patch, written) => {
        if (guard.dirty) { guard.held ??= { patch, ...(written ? { options: written } : {}) }; return; }
        write({ patch, ...(written ? { options: written } : {}) });
      },
      api: {
        useRead: <T,>(name: string): ReadState<T> => {
          const values: Record<string, unknown> = { roundDetail: round, requests: { rows: [request], total: 1 }, requestDetail: request, ruleResults: { rows: [rule], total: 1 }, validationIssues: { rows: [first, second] } };
          return { status: 'done', data: (values[name] ?? null) as T | null, retry: vi.fn() };
        },
        useAction: () => ({ pending: false, run: vi.fn() }),
      },
    };
    return <RoundFrame {...props} roundId={round.id} projectId={project.id} projectQuery={{ status: 'done', data: project, retry: vi.fn() }} />;
  }
  render(<Host />);
  fireEvent.mouseDown(screen.getByRole('tab', { name: '결과·결함' }), { button: 0 });
  return { guard, replaceRows: () => act(() => replaceRows()) };
}
const drawer = () => screen.getByRole('dialog', { name: '사람 등록 항목' });
const noIssue = () => expect(screen.queryByRole('dialog', { name: '사람 등록 항목' })).toBeNull();
/** Opens the first issue from its row and starts an unsaved state change in it. */
function openWithDraft() {
  fireEvent.click(screen.getByRole('button', { name: first.title }));
  fireEvent.click(within(drawer()).getByRole('button', { name: '상태 변경 사유 입력' }));
}
afterEach(cleanup);

it('keeps the issue row as the focus return after «머무르기», and returns focus there on the later discard', () => {
  const { guard, replaceRows } = setup();
  openWithDraft();
  fireEvent.click(within(drawer()).getByRole('button', { name: '상세 닫기' }));
  guard.stay();
  expect(drawer()).toBeVisible();
  // While it stays open, a list refresh draws a new button for the same row.
  replaceRows();
  fireEvent.click(within(drawer()).getByRole('button', { name: '상세 닫기' }));
  guard.discard();
  noIssue();
  expect(screen.getByRole('button', { name: first.title })).toHaveFocus();
});

it('a kept-out move to another issue leaves the open issue\'s row as the focus return', () => {
  const { guard } = setup();
  openWithDraft();
  fireEvent.click(screen.getByRole('button', { name: second.title }));
  guard.stay();
  expect(within(drawer()).getByText(first.id)).toBeVisible();
  fireEvent.click(within(drawer()).getByRole('button', { name: '상세 닫기' }));
  guard.discard();
  expect(screen.getByRole('button', { name: first.title })).toHaveFocus();
});

it('the Gate opens only by the write that closes the issue: «머무르기» keeps the issue, the discard opens the Gate (C1)', () => {
  const { guard } = setup({ canGate: true });
  openWithDraft();
  fireEvent.click(screen.getByRole('button', { name: 'Gate 결정' }));
  expect(guard.held?.patch).toMatchObject({ issue: undefined });
  expect(drawer()).toBeVisible();
  expect(screen.queryByRole('dialog', { name: 'Gate 결정' })).toBeNull();
  guard.stay();
  expect(drawer()).toBeVisible();
  expect(screen.queryByRole('dialog', { name: 'Gate 결정' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Gate 결정' }));
  guard.discard();
  noIssue();
  expect(screen.getByRole('dialog', { name: 'Gate 결정' })).toBeVisible();
});

it('the Gate opens at once when no issue is open (nothing to write)', () => {
  setup({ canGate: true });
  fireEvent.click(screen.getByRole('button', { name: 'Gate 결정' }));
  expect(screen.getByRole('dialog', { name: 'Gate 결정' })).toBeVisible();
});

it('«머무르기» on «항목 등록» opens no composer, and a later close does not bring it back (C2)', () => {
  const { guard } = setup({ canContribute: true });
  openWithDraft();
  fireEvent.click(screen.getByRole('button', { name: '항목 등록' }));
  guard.stay();
  expect(drawer()).toBeVisible();
  expect(screen.queryByRole('dialog', { name: '항목 등록' })).toBeNull();

  // The drawer's own close is a different move: discarding it closes the issue and nothing else.
  fireEvent.click(within(drawer()).getByRole('button', { name: '상세 닫기' }));
  guard.discard();
  noIssue();
  expect(screen.queryByRole('dialog', { name: '항목 등록' })).toBeNull();
});

it('«항목 등록» confirmed opens the composer in place of the issue', () => {
  const { guard } = setup({ canContribute: true });
  openWithDraft();
  fireEvent.click(screen.getByRole('button', { name: '항목 등록' }));
  guard.discard();
  noIssue();
  expect(screen.getByRole('dialog', { name: '항목 등록' })).toBeVisible();
});

it('opening a rule is one write: the discard closes the issue and opens that rule (C3)', () => {
  const { guard } = setup();
  openWithDraft();
  fireEvent.click(screen.getByRole('button', { name: /^SYN-R001 · 종료 이벤트 상세 열기$/ }));
  expect(guard.held?.patch).toMatchObject({ rule: rule.id, issue: undefined });
  guard.stay();
  expect(drawer()).toBeVisible();
  expect(screen.queryByRole('dialog', { name: '규칙 상세' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: /^SYN-R001 · 종료 이벤트 상세 열기$/ }));
  guard.discard();
  noIssue();
  expect(screen.getByRole('dialog', { name: '규칙 상세' })).toBeVisible();
});
