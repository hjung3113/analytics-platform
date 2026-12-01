import { useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Project, ReadState, RoundDetail, ScreenProps } from '../contracts';
import { RoundFrame } from '../RoundScreen';
import { fakeUi } from './presentation';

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
const base = { verdictRevision: 'revision-1', counts: { all: 9, pending: 4, stale: 2, hold: 1, missing: 1 }, rows: [], selected: null, nextCursor: 'page-2', followups: { updateNeeded: true } };
const held = { itemId: 'VF-003', itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'hold', holdReasonCode: 'synthetic_hold', evidenceRefs: [], ruleResultIds: ['rule-result'], decisions: [] };
const done = (data: unknown) => ({ status: 'done' as const, data });
const initialLink = { request: request.id, attempt: attempt.id, vfItem: held.itemId };
const title = /VF 검토 항목/;
const tab = () => screen.getByRole('tab', { name: title });
const panel = () => within(screen.getByRole('tabpanel', { name: title }));

function setup(initial: Record<string, string> = {}, read: (params: Record<string, unknown>) => { status: 'done' | 'error'; data: unknown; denied?: boolean } = () => done(base)) {
  const vfRead = vi.fn(read);
  const ui = fakeUi();
  function Host() {
    const [state, setState] = useState(initial);
    const props: ScreenProps = {
      ui, state, actorId: 'actor', canProject: false, canRound: false, canGate: true, setSelection: vi.fn(),
      setState: patch => setState(old => Object.fromEntries(Object.entries({ ...old, ...patch }).filter((entry): entry is [string, string] => entry[1] !== undefined))),
      api: {
        useRead: <T,>(name: string, params: Record<string, unknown>, enabled = true): ReadState<T> => {
          const values: Record<string, unknown> = { roundDetail: round, requests: { rows: [request], total: 1 }, requestDetail: request, ruleResults: { rows: [], total: 0 }, validationIssues: { rows: [] } };
          const result = enabled && name === 'vfReviewItems' ? vfRead(params) : done(values[name] ?? null);
          return { ...result, data: result.data as T | null, retry: vi.fn() };
        },
        useAction: () => ({ pending: false, run: vi.fn() }),
      },
    };
    return <RoundFrame {...props} roundId={round.id} projectId={project.id} projectQuery={{ status: 'done', data: project, retry: vi.fn() }} />;
  }
  render(<Host />);
  return vfRead;
}
afterEach(cleanup);

it('defaults to 결과·결함', () => {
  setup();
  expect(screen.getByRole('tab', { name: '결과·결함' })).toHaveAttribute('aria-selected', 'true');
  expect(tab()).toHaveAttribute('aria-selected', 'false');
});

it.each([0, 4])('displays a badge only with a nonzero count (%i)', pending => {
  setup({}, () => done({ ...base, counts: { ...base.counts, pending } }));
  expect(tab()).toHaveTextContent(pending ? 'VF 검토 항목4' : /^VF 검토 항목$/);
});

it('has a distinct no-snapshot state', () => {
  setup({ view: 'vf-review' }, () => done({ ...base, verdictRevision: null }));
  expect(panel().getByText('이 시도의 VF 검토 항목이 없습니다.')).toBeVisible();
  expect(panel().queryByRole('table')).toBeNull();
});

it('sends at most the three exception chips and retains totals when filtered', () => {
  const read = setup({ view: 'vf-review' });
  for (const label of ['근거 변경 2', '보류 1', '빠진 항목 1']) {
    fireEvent.click(panel().getByRole('button', { name: label }));
  }
  expect(read).toHaveBeenCalledWith(expect.objectContaining({ exceptions: ['stale', 'hold', 'missing'], limit: 25 }));
  fireEvent.click(panel().getByRole('radio', { name: '결정 필요 4' }));
  expect(read).toHaveBeenCalledWith(expect.objectContaining({ filter: 'pending', exceptions: ['stale', 'hold', 'missing'] }));
  expect(panel().getByRole('radio', { name: '전체 9' })).toBeVisible();
  expect(tab()).toHaveTextContent('4');
});

it('opens a linked hold outside the pending list and displays its reason and rule link', () => {
  const read = setup(initialLink, params => done({ ...base, selected: params.itemId ? held : null }));
  expect(tab()).toHaveAttribute('aria-selected', 'true');
  expect(panel().getByRole('radio', { name: '결정 필요 4' })).toHaveAttribute('aria-checked', 'true');
  expect(read).toHaveBeenCalledWith(expect.objectContaining({ ...{ roundId: round.id, requestId: request.id, attemptId: attempt.id }, itemId: held.itemId }));
  const drawer = within(screen.getByRole('dialog', { name: 'VF 항목 상세' }));
  expect(drawer.getByText(/synthetic_hold.*VF 재병합/)).toBeVisible();
  expect(drawer.queryByRole('button', { name: '결정 기록' })).toBeNull();
  fireEvent.click(drawer.getByRole('button', { name: 'rule-result 열기' }));
  expect(screen.getByRole('tab', { name: '결과·결함' })).toHaveAttribute('aria-selected', 'true');
});

it.each([null, base])('surfaces a missing link target from %s', data => {
  setup(initialLink, params => done(params.itemId ? data : base));
  expect(panel().getByText('VF 검토 항목을 찾을 수 없거나 읽을 수 없습니다.')).toBeVisible();
  expect(panel().queryByText('이 시도의 VF 검토 항목이 없습니다.')).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('shows forbidden feedback instead of an empty list', () => {
  setup({ view: 'vf-review' }, () => ({ status: 'error', denied: true, data: base }));
  expect(panel().getByText(/읽기 권한이 없습니다/)).toBeVisible();
  expect(panel().queryByText(/이 시도의 VF 검토 항목이 없습니다/)).toBeNull();
  expect(panel().queryByRole('table')).toBeNull();
});

it('uses the cursor then drops a failed page and re-reads page one', () => {
  const read = setup({ view: 'vf-review' }, params => params.cursor ? { status: 'error', data: null } : done(base));
  fireEvent.click(panel().getByRole('button', { name: '다음' }));
  const reads = read.mock.calls.map(([params]) => params).filter(params => params.limit === 25);
  const pageTwo = reads.findIndex(params => params.cursor === 'page-2');
  expect(pageTwo).toBeGreaterThan(0);
  expect(reads.slice(pageTwo + 1).some(params => params.cursor === undefined)).toBe(true);
  expect(panel().getByText('1페이지')).toBeVisible();
});

it.each(['header', 'Gate'])('links to the tab from the %s summary', source => {
  setup();
  if (source === 'Gate') {
    fireEvent.click(screen.getByRole('button', { name: 'Gate 결정' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Gate 결정' })).getByRole('button', { name: /결정 필요 4 · 보류 1 · 적용 갱신 필요 · Gate 결정과 별개/ }));
    expect(screen.queryByRole('dialog', { name: 'Gate 결정' })).toBeNull();
  } else fireEvent.click(screen.getByRole('button', { name: 'VF 결정 필요 4 · 근거 변경 2 · 적용 갱신 필요' }));
  expect(tab()).toHaveAttribute('aria-selected', 'true');
});
