// @vitest-environment jsdom
// Moved from @ap/feature-screens `log-lifecycle/__tests__/VfReview.test.tsx` (#3809): the tests whose subject is the item
// detail, which now ships in the menu's VfItemDetail. Only the harness changed (the Round through `ProjectScreen`, the real
// detail in the platform frame, the detail dialog found in the detail slot); every assertion is the original one.
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type Project, type ReadState, type RoundDetail, type ScreenProps } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { installVfDom, vfDialog, vfUi, VfProviders, ProjectScreen } from './test-support';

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
const base = { verdictRevision: 'revision-1', counts: { all: 9, pending: 4, stale: 2, hold: 1, missing: 1 }, rows: [], selected: null, nextCursor: 'page-2', followups: { updateNeeded: true } };
const owner = { projectId: project.id, roundId: round.id, requestId: request.id, attemptId: attempt.id };
const held = { ...owner, itemId: 'VF-003', itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'hold', holdReasonCode: 'synthetic_hold', evidenceRefs: [], ruleResultIds: ['rule-result'], decisions: [] };
const done = (data: unknown) => ({ status: 'done' as const, data });
const initialLink = { request: request.id, attempt: attempt.id, vfItem: held.itemId };
const title = /로그 검증 항목/;
const tab = () => screen.getByRole('tab', { name: title });
const panel = () => within(screen.getByRole('tabpanel', { name: title }));

function setup(initial: Record<string, string> = {}, read: (params: Record<string, unknown>) => { status: 'done' | 'error'; data: unknown; denied?: boolean; code?: string } = () => done(base)) {
  const vfRead = vi.fn(read);
  let currentApi: ScreenProps['api'] | undefined;
  const ui = vfUi(() => { if (!currentApi) throw new Error('api before render'); return currentApi; });
  function Host() {
    const [state, setState] = useState(initial);
    const props: ScreenProps = {
      ui, state, actorId: 'actor', canProject: false, canRound: false, canGate: true, setSelection: vi.fn(),
      // The host calls a write's `onWritten` once it lands (`ScreenProps.setState`).
      setState: (patch, options) => { setState(old => Object.fromEntries(Object.entries({ ...old, ...patch }).filter((entry): entry is [string, string] => entry[1] !== undefined))); options?.onWritten?.(); },
      api: {
        useRead: <T,>(name: string, params: Record<string, unknown>, enabled = true): ReadState<T> => {
          const values: Record<string, unknown> = { projectDetail: project, roundDetail: round, requests: { rows: [request], total: 1 }, requestDetail: request, ruleResults: { rows: [], total: 0 }, validationIssues: { rows: [] } };
          const result = enabled && name === 'vfReviewItems' ? vfRead(params) : done(values[name] ?? null);
          return { ...result, data: result.data as T | null, retry: vi.fn() };
        },
        useAction: () => ({ pending: false, run: vi.fn() }),
      },
    };
    currentApi = props.api;
    return <ProjectScreen {...props} roundId={round.id} projectId={project.id} />;
  }
  render(<Host />, { wrapper: VfProviders });
  return vfRead;
}
beforeEach(() => installVfDom());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('shows the item title in the Round and drawer with the full ID in their tooltips', () => {
  const titled = { ...held, title: '합성 공정 검수' };
  setup(initialLink, params => done({ ...base, rows: [titled], selected: params.itemId ? titled : null }));

  expect(panel().getByRole('button', { name: titled.title })).toBeVisible();
  const drawer = within(vfDialog() as HTMLElement);
  expect(drawer.getByText(titled.title)).toHaveAttribute('title', held.itemId);
});

it('distinguishes repeated titles and opens each exact Round item', () => {
  const rows = ['signal-a', 'signal-b'].map(itemId => ({ ...held, itemId, title: '합성 공정 검수' }));
  const read = setup({ view: 'vf-review' }, params => done({ ...base, rows, selected: rows.find(row => row.itemId === params.itemId) ?? null }));

  for (const { itemId, title } of rows) {
    fireEvent.click(panel().getByRole('button', { name: `${title} · ${itemId}` }));
    expect(read).toHaveBeenCalledWith(expect.objectContaining({ itemId }));
    expect(within(vfDialog() as HTMLElement).getByText(title)).toHaveAttribute('title', itemId);
  }
});

it('reserves authored Round names and numbered names before opening each exact item', () => {
  const fixtures = [
    ['signal-a', 'Seal  check', 'Seal check · signal-a · 3'],
    ['signal-b', 'Seal check', 'Seal check · signal-b'],
    ['signal-c', 'Seal check · signal-a', 'Seal check · signal-a'],
    ['signal-d', 'Seal check · signal-a · 2', 'Seal check · signal-a · 2'],
  ] as const;
  const rows = fixtures.map(([itemId, title]) => ({ ...held, itemId, title }));
  const read = setup({ view: 'vf-review' }, params => done({ ...base, rows, selected: rows.find(row => row.itemId === params.itemId) ?? null }));

  for (const [itemId, title, name] of fixtures) {
    const button = panel().getByRole('button', { name });
    expect(button.querySelector('[title]')).toHaveTextContent(/^Seal/);
    if (itemId === 'signal-a') expect(button.textContent).toBe('Seal  check · signal-a · 3');
    fireEvent.click(button);
    expect(read).toHaveBeenCalledWith(expect.objectContaining({ itemId }));
    expect(within(vfDialog() as HTMLElement).getByText(title, { normalizer: value => value })).toHaveAttribute('title', itemId);
  }
});

it('opens a linked hold outside the pending list and displays its reason and rule link', () => {
  const read = setup(initialLink, params => done({ ...base, selected: params.itemId ? held : null }));
  expect(tab()).toHaveAttribute('aria-selected', 'true');
  expect(panel().getByRole('radio', { name: '결정 필요 4' })).toHaveAttribute('aria-checked', 'true');
  expect(read).toHaveBeenCalledWith(expect.objectContaining({ ...{ roundId: round.id, requestId: request.id, attemptId: attempt.id }, itemId: held.itemId }));
  const drawer = within(vfDialog() as HTMLElement);
  expect(drawer.getByText(/synthetic_hold.*로그 검증 재병합/)).toBeVisible();
  expect(drawer.queryByRole('button', { name: '결정 기록' })).toBeNull();
  fireEvent.click(drawer.getByRole('button', { name: '규칙 결과 열기' }));
  expect(screen.getByRole('tab', { name: '결과·결함' })).toHaveAttribute('aria-selected', 'true');
});

it.each([null, base])('surfaces a missing link target from %s', data => {
  setup(initialLink, params => done(params.itemId ? data : base));
  expect(panel().getByText('로그 검증 항목을 찾을 수 없거나 읽을 수 없습니다.')).toBeVisible();
  expect(panel().queryByText('이 시도의 로그 검증 항목이 없습니다.')).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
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


it('marks a stale item\'s decision as previous in the table and the drawer', () => {
  const stale = { ...row, stale: true, pending: true, currentDecision: null, previousDecision: decided('confirm', '합성 검토자 B') };
  setup({ view: 'vf-review' }, params => done({ ...base, rows: [stale], selected: params.itemId ? { ...stale, ...owner, evidenceRefs: [], ruleResultIds: [], decisions: [], reason: null } : null }));
  expect(panel().getByText('확인(이전)')).toBeVisible();
  expect(panel().getByText('근거 변경 · 다시 결정')).toBeVisible();
  fireEvent.click(panel().getByRole('button', { name: 'VF-001' }));
  expect(within(vfDialog() as HTMLElement).getByText('확인(이전)')).toBeVisible();
});
