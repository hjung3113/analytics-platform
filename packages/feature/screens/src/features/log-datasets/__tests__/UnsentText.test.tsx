// Unsent text of the Baseline approval and the result review label (#4801): what drops it asks first, and nothing else does.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DatasetScreen } from '../DatasetScreen';
import type { Baseline, Comparison, DatasetApi, DatasetDetail, Params, Presentation, Revision, ScreenProps } from '../contracts';

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.scrollIntoView ??= () => {};
});
afterEach(cleanup);

const AT = '2026-12-01T00:00:00Z', TEXT = '보내지 않은 글';
const owner = { id: 'me', displayName: '김검토' };
const revision = (seq: number): Revision => ({ id: `rev-${seq}`, seq, sourceOwner: 'team', fileCount: 1, digest: 'digest', inputMeta: {}, note: null, createdBy: owner, createdAt: AT, availability: 'available', availabilityChecked: true, baselines: { draftCount: 2, supersededCount: 0, approved: null } });
const dataset: DatasetDetail = { id: 'ds', name: '합성 데이터셋', purpose: null, owner, shareScope: 'private', modelIds: [], scenarioTags: [], status: 'active', synthetic: true, revisionCount: 2, latestRevisionSeq: 3, version: '1', createdAt: AT, updatedAt: AT, revisions: [revision(3), revision(2)] };
const baseline = (id: string): Baseline => ({ id, datasetId: 'ds', datasetRevisionId: 'rev-3', revisionSeq: 3, seq: Number(id.slice(-1)), status: 'draft', profilePin: {}, expectationCount: 1, scopeCount: 1, author: owner, approvedBy: null, approvedAt: null, version: '4', stale: null, expectedScope: [], expectations: [{ ruleId: 'R-01', expected: 'PASS' }], events: [] });
const suite = (id: string) => ({ id, name: `Suite ${id}`, engineProfileRef: null, items: [], version: '1' });
const item = (ordinal: number) => ({ ordinal, restricted: false, datasetId: 'ds', datasetName: dataset.name, datasetRevisionId: 'rev-3', revisionSeq: 3, baselineId: 'b-2', baselineSeq: ordinal, requestState: 'succeeded', baselineStale: null, observed: { attemptId: 'attempt', attemptNo: 1, ruleSetRevision: 'rs' }, counts: { regressed: 0, new: 0, fixed: 0, not_comparable: 2, missing: 0, unchanged: 0 }, coverage: { scopeCount: 1, executedCount: 1, notExecutedCount: 0, requiredGapCount: 0, ratio: 1, notExecuted: [] }, labelCount: 0 });
const comparison = (ordinal: number) => ({
  run: { id: 'run', suiteId: 'A', state: 'succeeded', createdAt: AT }, items: [item(1), item(2)], labels: { total: 0 },
  rules: { total: 60, rows: ['R-01', 'R-02'].map(ruleId => ({ ordinal, ruleId, expected: 'PASS', observed: 'FAIL', classification: 'not_comparable', required: true, label: null })) },
}) as unknown as Comparison;
const ui: Presentation = {
  page: ({ children }) => <div>{children}</div>,
  cellLink: ({ children, onClick, label }) => <button type="button" aria-label={label} onClick={onClick}>{children}</button>,
  table: ({ title, rows, columns, pageControls, pagination }) => <section aria-label={title}>{pageControls}{rows.map(r => <div key={r.id}>{columns.map(c => <span key={c.id}>{c.cell(r)}</span>)}</div>)}{pagination}</section>,
  drawer: ({ title, body, footer, requestClose }) => <div role="dialog" aria-label={String(title)}><button type="button" onClick={requestClose}>닫기</button>{body}{footer}</div>,
  timeline: () => null,
  trust: () => null,
};
function mount(suiteRunId?: string) {
  const run = vi.fn().mockResolvedValue({ outcome: 'ok', data: {}, version: null, fieldErrors: [] });
  const reads: Record<string, (params: Params) => unknown> = {
    datasetDetail: () => dataset,
    baselines: () => ({ rows: [baseline('b-2'), baseline('b-1')], total: 2 }),
    baselineDetail: params => baseline(String(params.baselineId)),
    suites: () => ({ rows: [suite('A'), suite('B')], total: 2 }),
    suiteDetail: params => suite(String(params.suiteId)),
    suiteRuns: () => ({ rows: [], total: 0 }),
    comparison: params => comparison(Number(params.ordinal ?? 1)),
  };
  const api: DatasetApi = {
    useRead: <T,>(name: string, params: Params, enabled = true) => ({ status: 'done', data: (enabled ? reads[name]?.(params) ?? null : null) as T | null, completedAt: 0, retry: vi.fn() }),
    useAction: () => ({ pending: false, run }),
  };
  const props: ScreenProps = { api, ui, actorId: 'me', canManage: true, canApprove: true, canRun: true, navigate: vi.fn() };
  render(<DatasetScreen {...props} datasetId="ds" {...(suiteRunId ? { suiteRunId } : {})} />);
  return { run, navigate: props.navigate, user: userEvent.setup() };
}
type User = ReturnType<typeof userEvent.setup>;
const QUESTION = { name: '작성 중인 내용을 버릴까요?' };
const asking = () => screen.queryByRole('alertdialog', QUESTION);
const answer = (name: '계속 작성' | '버리기') => fireEvent.click(within(screen.getByRole('alertdialog', QUESTION)).getByRole('button', { name }));
const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
const tab = (name: string) => (user: User) => user.click(screen.getByRole('tab', { name }));
const choose = (label: string, name: RegExp) => async (user: User) => {
  await user.click(screen.getByRole('combobox', { name: label }));
  await user.click(screen.getByRole('option', { name }));
};

describe('the Baseline approval reason', () => {
  const field = () => screen.getByRole('textbox', { name: '승인 사유' });
  async function open(text = TEXT) {
    const screenProps = mount();
    await tab('Baseline')(screenProps.user);
    if (text) await screenProps.user.type(field(), text);
    return screenProps;
  }
  const moves: Record<string, (user: User) => Promise<unknown>> = {
    'another tab': tab('개요'),
    'another Revision': choose('Baseline Revision', /r2/),
    'another Baseline': choose('Baseline 선택', /^b1/),
  };

  it.each(Object.entries(moves))('asks before %s, and «계속 작성» keeps it', async (_name, move) => {
    const { user } = await open();
    await move(user);
    expect(asking()).toBeVisible();
    answer('계속 작성');
    await waitFor(() => expect(asking()).toBeNull());
    expect(field()).toHaveValue(TEXT);
    await move(user);
    answer('버리기');
    await waitFor(() => expect(screen.queryByDisplayValue(TEXT)).toBeNull());
    expect(reloadAsks()).toBe(false);
  });

  // The question gives focus back to the tab that was tried. That focus must not try the tab again.
  it.each<[string, string]>([['{ArrowRight}', '회귀 실행'], ['{ArrowLeft}', 'Revision']])('ends with «계속 작성» when %s tried another tab', async (key, tried) => {
    const { user } = await open();
    act(() => screen.getByRole('tab', { name: 'Baseline' }).focus());
    await user.keyboard(key);
    await waitFor(() => expect(asking()).toBeVisible());
    answer('계속 작성');
    await waitFor(() => expect(screen.getByRole('tab', { name: tried })).toHaveFocus());
    expect(asking()).toBeNull();
    expect(field()).toHaveValue(TEXT);
    await user.keyboard('{Enter}');
    expect(asking()).toBeVisible();
    answer('버리기');
    await waitFor(() => expect(screen.getByRole('tab', { name: tried })).toHaveAttribute('aria-selected', 'true'));
  });

  it('asks before the page goes away', async () => {
    await open();
    expect(reloadAsks()).toBe(true);
  });

  it.each(Object.entries(moves))('asks nothing before %s when only spaces were typed', async (_name, move) => {
    const { user } = await open('  ');
    expect(reloadAsks()).toBe(false);
    await move(user);
    expect(asking()).toBeNull();
    expect(screen.queryByDisplayValue('  ')).toBeNull();
  });

  it('asks nothing once the approval is saved', async () => {
    const { user, run } = await open();
    await user.click(screen.getByRole('button', { name: '초안 b2 승인' }));
    expect(run).toHaveBeenCalledExactlyOnceWith({ id: 'b-2', reason: TEXT }, { expectedVersion: '4' });
    expect(await screen.findByText('Baseline을 승인했습니다.')).toBeVisible();
    expect(reloadAsks()).toBe(false);
    await tab('개요')(user);
    expect(asking()).toBeNull();
  });
});

describe('the result review reason', () => {
  const field = () => screen.getByRole('textbox', { name: '검토 사유' });
  const drawer = () => screen.queryByRole('dialog', { name: '결과 검토 라벨' });
  const openRow = (rule: string) => fireEvent.click(screen.getByRole('button', { name: `${rule} 검토 전` }));
  async function open(text = TEXT) {
    const screenProps = mount('run');
    openRow('R-01');
    if (text) await screenProps.user.type(field(), text);
    return screenProps;
  }
  const button = (name: string | RegExp) => async () => { fireEvent.click(screen.getByRole('button', { name })); };
  const moves: Record<string, (user: User) => Promise<unknown>> = {
    close: button('닫기'),
    'another row': async () => openRow('R-02'),
    'another compared item': choose('비교 항목', /b2/),
    'another classification': button(/^regressed/),
    'another page': button('다음'),
    'another tab': tab('개요'),
    'another Suite': choose('회귀 Suite', /Suite B/),
  };

  it.each(Object.entries(moves))('asks before %s, and «계속 작성» keeps it', async (_name, move) => {
    const { user, navigate } = await open();
    await move(user);
    expect(asking()).toBeVisible();
    answer('계속 작성');
    await waitFor(() => expect(asking()).toBeNull());
    expect(field()).toHaveValue(TEXT);
    expect(navigate).not.toHaveBeenCalled();
  });

  it.each(['close', 'another row', 'another tab'])('goes on to %s once discarded', async name => {
    const { user } = await open();
    await moves[name]?.(user);
    answer('버리기');
    await waitFor(() => expect(screen.queryByDisplayValue(TEXT)).toBeNull());
    if (name === 'another row') expect(drawer()).toHaveTextContent('R-02');
    else expect(drawer()).toBeNull();
    expect(reloadAsks()).toBe(false);
  });

  it('asks before the page goes away, and not for the row it already shows', async () => {
    await open();
    expect(reloadAsks()).toBe(true);
    openRow('R-01');
    expect(asking()).toBeNull();
    expect(field()).toHaveValue(TEXT);
  });

  it.each(Object.entries(moves))('asks nothing before %s when nothing was typed', async (_name, move) => {
    const { user } = await open('');
    expect(reloadAsks()).toBe(false);
    await move(user);
    expect(asking()).toBeNull();
  });

  it('asks nothing once the label is saved', async () => {
    const { user, run } = await open();
    await user.click(screen.getByRole('button', { name: '결과 검토 라벨 남기기' }));
    await waitFor(() => expect(run).toHaveBeenCalledOnce());
    await waitFor(() => expect(reloadAsks()).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    expect(asking()).toBeNull();
    expect(drawer()).toBeNull();
  });
});
