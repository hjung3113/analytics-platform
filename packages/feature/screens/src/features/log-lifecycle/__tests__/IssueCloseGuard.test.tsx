import { useEffect, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Presentation, Project, ReadState, RoundDetail, ScreenProps, ValidationIssueRow } from '../contracts';
import { RoundFrame } from '../RoundScreen';
import { fakeUi, Table } from './presentation';

// #3763: leaving a 사람 등록 항목 with an unsaved state change asks first. «머무르기» keeps the issue open and the screen as it
// was: the Gate and the composer stay as they were, and the open issue's row stays the focus return target, also after a list
// refresh replaced the row's button.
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
const issueRow = (id: string, displayNo: number, title: string): ValidationIssueRow => ({
  id, displayNo, projectId: project.id, firstRoundId: round.id, title, reporterActorId: 'actor', createdAt: '2026-12-01T00:20:00Z',
  lastActivityAt: '2026-12-01T00:20:00Z', commentCount: 0, occurrenceCount: 0, roundCount: 1, state: 'reported', assigneeActorId: null,
});
const first = issueRow('issue-1', 7, '합성 토론 항목');
const second = issueRow('issue-2', 8, '다른 합성 항목');

type IssueDetailParts = Parameters<NonNullable<Presentation['issueDetail']>>[0];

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

function setup(options: { canGate?: boolean; canContribute?: boolean } = {}) {
  // The host's address guard: with an unsaved state change, leaving the issue asks first; the answer is set per move.
  const guard = { dirty: false, answer: 'stay' as 'stay' | 'discard' };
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
    const props: ScreenProps = {
      ui, state, actorId: 'actor', canProject: false, canRound: false, canGate: options.canGate ?? false, canContribute: options.canContribute ?? false, setSelection: vi.fn(),
      setState: patch => {
        const leaving = state.issue !== undefined && 'issue' in patch && patch.issue !== state.issue;
        if (leaving && guard.dirty) {
          if (guard.answer === 'stay') return;
          guard.dirty = false;
        }
        setState(old => Object.fromEntries(Object.entries({ ...old, ...patch }).filter((entry): entry is [string, string] => entry[1] !== undefined)));
      },
      api: {
        useRead: <T,>(name: string): ReadState<T> => {
          const values: Record<string, unknown> = { roundDetail: round, requests: { rows: [request], total: 1 }, requestDetail: request, ruleResults: { rows: [], total: 0 }, validationIssues: { rows: [first, second] } };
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
/** Opens the first issue from its row and starts an unsaved state change in it. */
function openWithDraft() {
  fireEvent.click(screen.getByRole('button', { name: first.title }));
  fireEvent.click(within(drawer()).getByRole('button', { name: '상태 변경 사유 입력' }));
}
afterEach(cleanup);

it('keeps the issue row as the focus return after «머무르기», and returns focus there on the later discard', () => {
  const { guard, replaceRows } = setup();
  openWithDraft();

  // The first close asks; «머무르기» keeps the issue open.
  fireEvent.click(within(drawer()).getByRole('button', { name: '상세 닫기' }));
  expect(drawer()).toBeVisible();

  // While it stays open, a list refresh draws a new button for the same row.
  replaceRows();

  // The later close discards the change: the issue closes and focus returns to the row's current button.
  guard.answer = 'discard';
  fireEvent.click(within(drawer()).getByRole('button', { name: '상세 닫기' }));
  expect(screen.queryByRole('dialog', { name: '사람 등록 항목' })).toBeNull();
  expect(screen.getByRole('button', { name: first.title })).toHaveFocus();
});

it('a held move to another issue leaves the open issue\'s row as the focus return', () => {
  const { guard } = setup();
  openWithDraft();
  fireEvent.click(screen.getByRole('button', { name: second.title }));
  expect(within(drawer()).getByText(first.id)).toBeVisible();

  guard.answer = 'discard';
  fireEvent.click(within(drawer()).getByRole('button', { name: '상세 닫기' }));
  expect(screen.getByRole('button', { name: first.title })).toHaveFocus();
});

it('«머무르기» on opening another issue keeps the Gate open', () => {
  setup({ canGate: true });
  openWithDraft();
  fireEvent.click(screen.getByRole('button', { name: 'Gate 결정' }));
  expect(screen.getByRole('dialog', { name: 'Gate 결정' })).toBeVisible();

  fireEvent.click(screen.getByRole('button', { name: second.title }));
  expect(screen.getByRole('dialog', { name: 'Gate 결정' })).toBeVisible();
});

it('«머무르기» on «항목 등록» keeps the issue open and opens no composer; the discard opens it', () => {
  const { guard } = setup({ canContribute: true });
  openWithDraft();
  fireEvent.click(screen.getByRole('button', { name: '항목 등록' }));
  expect(drawer()).toBeVisible();
  expect(screen.queryByRole('dialog', { name: '항목 등록' })).toBeNull();

  guard.answer = 'discard';
  fireEvent.click(screen.getByRole('button', { name: '항목 등록' }));
  expect(screen.queryByRole('dialog', { name: '사람 등록 항목' })).toBeNull();
  expect(screen.getByRole('dialog', { name: '항목 등록' })).toBeVisible();
});
