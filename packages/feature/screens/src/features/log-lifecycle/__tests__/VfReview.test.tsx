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
const title = /로그 검증 항목/;
const tab = () => screen.getByRole('tab', { name: title });
const panel = () => within(screen.getByRole('tabpanel', { name: title }));

function setup(initial: Record<string, string> = {}, read: (params: Record<string, unknown>) => { status: 'done' | 'error'; data: unknown; denied?: boolean; code?: string } = () => done(base)) {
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
  expect(tab()).toHaveTextContent(pending ? '로그 검증 항목4' : /^로그 검증 항목$/);
});

it('has a distinct no-snapshot state', () => {
  setup({ view: 'vf-review' }, () => done({ ...base, verdictRevision: null }));
  expect(panel().getByText('이 시도의 로그 검증 항목이 없습니다.')).toBeVisible();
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
  const drawer = within(screen.getByRole('dialog', { name: '로그 검증 항목 상세' }));
  expect(drawer.getByText(/synthetic_hold.*로그 검증 재병합/)).toBeVisible();
  expect(drawer.queryByRole('button', { name: '결정 기록' })).toBeNull();
  fireEvent.click(drawer.getByRole('button', { name: 'rule-result 열기' }));
  expect(screen.getByRole('tab', { name: '결과·결함' })).toHaveAttribute('aria-selected', 'true');
});

it.each([null, base])('surfaces a missing link target from %s', data => {
  setup(initialLink, params => done(params.itemId ? data : base));
  expect(panel().getByText('로그 검증 항목을 찾을 수 없거나 읽을 수 없습니다.')).toBeVisible();
  expect(panel().queryByText('이 시도의 로그 검증 항목이 없습니다.')).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('shows forbidden feedback instead of an empty list', () => {
  setup({ view: 'vf-review' }, () => ({ status: 'error', denied: true, data: base }));
  expect(panel().getByText(/읽기 권한이 없습니다/)).toBeVisible();
  expect(panel().queryByText(/이 시도의 로그 검증 항목이 없습니다/)).toBeNull();
  expect(panel().queryByRole('table')).toBeNull();
});

it('uses the cursor then drops a failed page and re-reads page one', () => {
  const read = setup({ view: 'vf-review' }, params => params.cursor ? { status: 'error', data: null, code: 'cursor_invalid' } : done(base));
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
  } else fireEvent.click(screen.getByRole('button', { name: '로그 검증 결정 필요 4 · 근거 변경 2 · 적용 갱신 필요' }));
  expect(tab()).toHaveAttribute('aria-selected', 'true');
});

// Review 1 (F1–F4). Every VF surface reads one source: the table's read of the target.
const decided = (choice: string, displayName: string) => ({ decisionId: 'decision', choice, actor: { id: 'actor', displayName }, recordedAt: '2026-12-01T00:20:00Z', version: 1 });
const row = { itemId: 'VF-001', itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'decidable', stale: false, pending: false, currentDecision: decided('confirm', '합성 검토자 B'), previousDecision: null };
const listed = { ...base, rows: [row] };
const summaries = () => [
  screen.queryByRole('button', { name: /^로그 검증 결정 필요/ }),
  screen.queryByText(/Gate 결정과 별개/),
];

it.each([
  ['denied', { status: 'error' as const, denied: true, data: null }],
  ['hidden (ok/null)', done(null)],
])('drops the table, badge and summaries once a re-read of the same target is %s', (_label, answer) => {
  setup({ view: 'vf-review' }, params => params.itemId ? answer : done(listed));
  expect(panel().getByText('합성 검토자 B')).toBeVisible();
  expect(tab()).toHaveTextContent('4');
  fireEvent.click(panel().getByRole('button', { name: 'VF-001' }));
  expect(screen.queryByText('합성 검토자 B')).toBeNull();
  expect(tab()).toHaveTextContent(/^로그 검증 항목$/);
  expect(summaries()).toEqual([null, null]);
  expect(panel().queryByRole('table')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Gate 결정' }));
  expect(within(screen.getByRole('dialog', { name: 'Gate 결정' })).queryByText(/로그 검증 항목/)).toBeNull();
  expect(screen.queryByText('합성 검토자 B')).toBeNull();
});

it('keeps the list when only the linked item is missing from a readable snapshot', () => {
  setup({ view: 'vf-review' }, params => done(params.itemId ? { ...listed, selected: null } : listed));
  fireEvent.click(panel().getByRole('button', { name: 'VF-001' }));
  expect(panel().getByText('로그 검증 항목을 찾을 수 없거나 읽을 수 없습니다.')).toBeVisible();
  expect(panel().getByText('합성 검토자 B')).toBeVisible();
  expect(tab()).toHaveTextContent('4');
});

it('shows the revision the table read in the badge and both summaries', () => {
  const newer = { ...base, verdictRevision: 'revision-2', counts: { all: 9, pending: 3, stale: 1, hold: 2, missing: 1 }, followups: { updateNeeded: false } };
  // The pending read answers the newer revision first; once it is published, every read of the target answers it.
  let published = false;
  setup({ view: 'vf-review' }, params => done(published || params.filter === 'pending' ? newer : base));
  expect(screen.getByRole('button', { name: '로그 검증 결정 필요 4 · 근거 변경 2 · 적용 갱신 필요' })).toBeVisible();
  fireEvent.click(panel().getByRole('radio', { name: '결정 필요 4' }));
  expect(panel().getByRole('radio', { name: '결정 필요 3' })).toBeVisible();
  expect(tab()).toHaveTextContent(/^로그 검증 항목3$/);
  expect(screen.getByRole('button', { name: '로그 검증 결정 필요 3 · 근거 변경 1' })).toBeVisible();
  published = true;
  fireEvent.click(screen.getByRole('button', { name: 'Gate 결정' }));
  expect(within(screen.getByRole('dialog', { name: 'Gate 결정' })).getByRole('button', { name: /결정 필요 3 · 보류 2 · Gate 결정과 별개/ })).toBeVisible();
});

it.each(['client_timeout', 'http_429'])('keeps page two and offers a retry after %s, without stale summaries', code => {
  const read = setup({ view: 'vf-review' }, params => params.cursor ? { status: 'error', data: null, code } : done(base));
  fireEvent.click(panel().getByRole('button', { name: '다음' }));
  const reads = read.mock.calls.map(([params]) => params).filter(params => params.limit === 25);
  const pageTwo = reads.findIndex(params => params.cursor === 'page-2');
  expect(pageTwo).toBeGreaterThan(0);
  expect(reads.slice(pageTwo).every(params => params.cursor === 'page-2')).toBe(true);
  expect(panel().getByText('데이터를 불러오지 못했습니다.')).toBeVisible();
  expect(panel().getByRole('button', { name: '다시 시도' })).toBeVisible();
  expect(tab()).toHaveTextContent(/^로그 검증 항목$/);
  expect(summaries()).toEqual([null, null]);
});

it('marks a stale item\'s decision as previous in the table and the drawer', () => {
  const stale = { ...row, stale: true, pending: true, currentDecision: null, previousDecision: decided('confirm', '합성 검토자 B') };
  setup({ view: 'vf-review' }, params => done({ ...base, rows: [stale], selected: params.itemId ? { ...stale, evidenceRefs: [], ruleResultIds: [], decisions: [], reason: null } : null }));
  expect(panel().getByText('확인(이전)')).toBeVisible();
  expect(panel().getByText('근거 변경 · 다시 결정')).toBeVisible();
  fireEvent.click(panel().getByRole('button', { name: 'VF-001' }));
  expect(within(screen.getByRole('dialog', { name: '로그 검증 항목 상세' })).getByText('확인(이전)')).toBeVisible();
});
