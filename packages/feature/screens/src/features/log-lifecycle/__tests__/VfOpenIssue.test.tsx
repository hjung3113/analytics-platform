import { useEffect, useRef, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Project, ReadState, RoundDetail, ScreenProps, ValidationIssueRow } from '../contracts';
import { fakeUi, RoundFrame } from './presentation';

// #3809 (lead triage Q36): a VF item's linked 사람 등록 항목 opens in one page-state change, and its detail hands focus back
// to the issue's row in the Round's 사람 등록 항목 table, or to that table when the row is not on the page.
const project = { id: 'project', model: { code: 'SYN-300' } } as Project;
const round = {
  id: 'round', projectId: 'project', seq: 3, status: 'open', gateDecisions: [],
  sampleSet: { files: [] }, gateAvailability: {
    projectVersion: '1', targetStage: null, reasons: [], basis: null,
    decisions: { approved: { allowed: false, reasons: [] }, rejected: { allowed: false, reasons: [] }, exception: { allowed: false, reasons: [] } },
  },
} as unknown as RoundDetail;
const attempt = { id: 'attempt', attemptNo: 1, outcome: 'succeeded', counts: {}, manifestMatches: true };
const request = { id: 'request', roundId: round.id, projectId: project.id, attempts: [attempt] };
const review = { verdictRevision: 'revision-1', counts: { all: 1, pending: 1, stale: 0, hold: 0, missing: 0 }, rows: [], selected: null, nextCursor: null, followups: { updateNeeded: false } };
const issueRow = (id: string, title: string): ValidationIssueRow => ({
  id, displayNo: 7, projectId: project.id, firstRoundId: round.id, title, reporterActorId: 'actor', createdAt: '2026-12-01T00:20:00Z',
  lastActivityAt: '2026-12-01T00:20:00Z', commentCount: 0, occurrenceCount: 0, roundCount: 1, state: 'reported', assigneeActorId: null,
});

function setup(issues: ValidationIssueRow[]) {
  const writes: Record<string, string | undefined>[] = [];
  const ui = fakeUi({
    vfItemDetail: parts => <section role="dialog" aria-label="VF 항목"><button type="button" onClick={() => parts.onOpenIssue('issue-1')}>연결된 항목 열기</button></section>,
    issueDetail: parts => <section role="dialog" aria-label="사람 등록 항목">
      <span>{parts.issueId}</span>
      {/* The platform drawer returns focus to `returnFocusRef` when it closes. */}
      <button type="button" onClick={() => { parts.returnFocusRef.current?.focus(); parts.onClose(); }}>상세 닫기</button>
    </section>,
  });
  function Host() {
    const [state, setState] = useState<Record<string, string>>({ request: request.id, attempt: attempt.id, vfItem: 'VF-002' });
    const props: ScreenProps = {
      ui, state, actorId: 'actor', canProject: false, canRound: false, canGate: false, setSelection: vi.fn(),
      // The host calls a write's `onWritten` once it lands (`ScreenProps.setState`).
      setState: (patch, options) => { writes.push(patch); setState(old => Object.fromEntries(Object.entries({ ...old, ...patch }).filter((entry): entry is [string, string] => entry[1] !== undefined))); options?.onWritten?.(); },
      api: {
        useRead: <T,>(name: string): ReadState<T> => {
          const values: Record<string, unknown> = { roundDetail: round, requests: { rows: [request], total: 1 }, requestDetail: request, ruleResults: { rows: [], total: 0 }, validationIssues: { rows: issues }, vfReviewItems: review };
          return { status: 'done', data: (values[name] ?? null) as T | null, retry: vi.fn() };
        },
        useAction: () => ({ pending: false, run: vi.fn() }),
      },
    };
    return <RoundFrame {...props} roundId={round.id} projectId={project.id} projectQuery={{ status: 'done', data: project, retry: vi.fn() }} />;
  }
  render(<Host />);
  return writes;
}
afterEach(cleanup);

it('opens the linked issue in one page-state change and returns focus to its row (#3809 Q36)', () => {
  const writes = setup([issueRow('issue-1', '합성 토론 항목')]);
  fireEvent.click(within(screen.getByRole('dialog', { name: 'VF 항목' })).getByRole('button', { name: '연결된 항목 열기' }));
  expect(writes).toEqual([{ view: undefined, vfItem: undefined, request: request.id, attempt: attempt.id, rule: undefined, issue: 'issue-1' }]);
  expect(screen.getByRole('tab', { name: '결과·결함' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.queryByRole('dialog', { name: 'VF 항목' })).toBeNull();
  const issue = screen.getByRole('dialog', { name: '사람 등록 항목' });
  expect(within(issue).getByText('issue-1')).toBeVisible();

  fireEvent.click(within(issue).getByRole('button', { name: '상세 닫기' }));
  expect(screen.queryByRole('dialog', { name: '사람 등록 항목' })).toBeNull();
  expect(screen.getByRole('button', { name: '합성 토론 항목' })).toHaveFocus();
  expect(writes).toHaveLength(2);
});

it('returns focus to the 사람 등록 항목 table when the linked issue is not on its page (#3809 Q36)', () => {
  setup([issueRow('issue-other', '다른 항목')]);
  fireEvent.click(screen.getByRole('button', { name: '연결된 항목 열기' }));
  fireEvent.click(within(screen.getByRole('dialog', { name: '사람 등록 항목' })).getByRole('button', { name: '상세 닫기' }));
  expect(screen.getByRole('region', { name: '사람 등록 항목' })).toHaveFocus();
});

it('re-reads the Gate\'s issue read and the issue table when a VF item reports a changed link (#3809 recheck R2-2)', () => {
  // Each enabled activation answers once. A remount or read-key change activates a fresh read.
  const reads: Record<string, unknown>[] = [];
  let changed: (() => void) | undefined;
  const ui = fakeUi({ vfItemDetail: parts => { changed = parts.onIssueChanged; return <section role="dialog" aria-label="VF 항목" />; } });
  function Host() {
    const [state, setState] = useState<Record<string, string>>({ request: request.id, attempt: attempt.id, vfItem: 'VF-002' });
    const props: ScreenProps = {
      ui, state, actorId: 'actor', canProject: false, canRound: false, canGate: true, setSelection: vi.fn(),
      setState: (patch, options) => { setState(old => Object.fromEntries(Object.entries({ ...old, ...patch }).filter((entry): entry is [string, string] => entry[1] !== undefined))); options?.onWritten?.(); },
      api: {
        useRead: <T,>(name: string, params: Record<string, unknown>, enabled = true, readKey?: string): ReadState<T> => {
          const seen = useRef<string | null>(null);
          const key = enabled ? JSON.stringify([name, params, readKey]) : null;
          useEffect(() => {
            if (name === 'validationIssues' && key !== null && seen.current !== key) reads.push(params);
            seen.current = key;
          }, [key, name, params]);
          if (!enabled) return { status: 'loading', data: null, retry: vi.fn() };
          const values: Record<string, unknown> = { roundDetail: round, requests: { rows: [request], total: 1 }, requestDetail: request, ruleResults: { rows: [], total: 0 }, validationIssues: { rows: [] }, vfReviewItems: review };
          return { status: 'done', data: (values[name] ?? null) as T | null, retry: vi.fn() };
        },
        useAction: () => ({ pending: false, run: vi.fn() }),
      },
    };
    return <RoundFrame {...props} roundId={round.id} projectId={project.id} projectQuery={{ status: 'done', data: project, retry: vi.fn() }} />;
  }
  render(<Host />);
  expect(changed).toBeDefined();
  // The Gate drawer opens in the results view; the VF detail's last report arrives while it is open.
  fireEvent.mouseDown(screen.getByRole('tab', { name: '결과·결함' }), { button: 0 });
  fireEvent.click(screen.getByRole('button', { name: 'Gate 결정' }));
  expect(screen.getByRole('dialog', { name: 'Gate 결정' })).toBeVisible();
  const gateReads = () => reads.filter(params => params.limit === 10).length;
  const tableReads = () => reads.filter(params => params.limit === 50).length;
  const [gate, table] = [gateReads(), tableReads()];
  act(() => changed?.());
  expect(gateReads()).toBe(gate + 1);
  expect(tableReads()).toBe(table + 1);
});
