// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Settings } from 'lucide-react';
import { groupId, menuPermission, spaceId, type ApiResponse } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { settleQueries, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { configurationPivotEndpoint, configurationTreeEndpoint, type CompareStatus, type PivotParams, type TreePage, type TreeParams } from '../../endpoints';
import { manifests } from '../../index';
import type { TargetAxis } from '../target-state';
import { useMatrixQueries, useMatrixRequests } from '../useMatrixRequests';

const UNITS = ['PHOTO0103', 'PHOTO0108'];
const registry = createRegistry({
  permissions: [menuPermission('analytics:view')], spaces: [testSpace({ homeMenuId: 'configuration' })],
  groups: [{ id: groupId('configuration'), label: { ko: '설정', en: 'Configuration' }, icon: Settings, space: spaceId('mars') }],
  menus: manifests,
});
const ok = <T,>(data: T): ApiResponse<T> => ({ outcome: 'ok', data, assessments: [{ kind: 'collection', state: 'unknown', reason: 'source_unavailable' }, { kind: 'coverage', state: 'unknown', reason: 'source_unavailable' }], trust: null, correlationId: 'matrix-queries-test' });
const treePage = ({ offset, q, status }: TreeParams): TreePage => ({ equipment: UNITS, nodes: [], offset, totalVisible: offset, totalItems: 0, expanded: [`${status}:${q}`], sameColumns: [], firstItem: null, counts: { all: 0, review: 0, diff: 0, missing: 0, violation: 0 } });
const timeout: ApiResponse<null> = { ...ok(null), outcome: 'timeout', recovery: { retryable: true } };
const pageParams = (q = '', status: CompareStatus = 'all'): PivotParams => ({ mode: 'all', asOf: 'latest', status, q, coreOnly: false, levels: ['module'], filters: [] });

type Request = { endpoint: string; params: unknown };
type Probed = { requests: ReturnType<typeof useMatrixRequests>; queries: ReturnType<typeof useMatrixQueries> };
let host: HTMLDivElement;
let root: Root;
let current: Probed;
type ProbeProps = { params: PivotParams; conditions: string; axis?: TargetAxis; asked?: boolean };
function Probe({ params, conditions, axis = 'item', asked = true }: ProbeProps) {
  const requests = useMatrixRequests(params, conditions);
  current = { requests, queries: useMatrixQueries(requests, axis, asked) };
  return null;
}
let adapter: ReturnType<typeof testAdapter>;
async function render(props: ProbeProps) {
  await act(async () => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Probe {...props} /></PlatformProvider></I18nProvider>));
  await settleQueries();
}
function mountWith(menuQuery: (request: Request) => Promise<ApiResponse<unknown>>) {
  const session = testSession(['analytics:view']);
  const spy = vi.fn(menuQuery);
  adapter = testAdapter({ session: () => session, menuQuery: spy });
  return spy;
}
const asked = (spy: { mock: { calls: [Request, ...unknown[]][] } }, endpoint: string) => spy.mock.calls.filter(([request]) => request.endpoint === endpoint).map(([request]) => request.params as TreeParams);
const tree = (spy: Parameters<typeof asked>[0]) => asked(spy, configurationTreeEndpoint.id);
const pivot = (spy: Parameters<typeof asked>[0]) => asked(spy, configurationPivotEndpoint.id);
function delayedAnswer() {
  let resolve!: (answer: ApiResponse<unknown>) => void;
  const promise = new Promise<ApiResponse<unknown>>(finish => { resolve = finish; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  window.history.replaceState(null, '', '/mars/configuration?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00');
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe('The page-owned matrix queries', () => {
  it('asks the tree once on the item axis and the pivot only on the equipment axis, and reads nothing from a query that is off', async () => {
    const spy = mountWith(async ({ endpoint, params }) => endpoint === configurationTreeEndpoint.id ? ok(treePage(params as TreeParams)) : timeout);
    const params = pageParams();
    await render({ params, conditions: 'a' });
    expect(tree(spy)).toEqual([current.requests.treeParams]);
    expect(pivot(spy)).toEqual([]);
    expect(current.queries.answers.tree).toMatchObject({ outcome: 'ok', data: { equipment: UNITS } });
    expect(current.queries.answers.pivot).toBeNull();

    spy.mockClear();
    await render({ params, conditions: 'a', axis: 'equipment' });
    // The tree's request has not changed: only the pivot is asked.
    expect(tree(spy)).toEqual([]);
    expect(pivot(spy)).toEqual([params]);
    expect(current.queries.answers.pivot).toMatchObject({ outcome: 'timeout' });

    // Back on the item axis the pivot is off: its timeout is not an answer any more, whatever the query still holds.
    await render({ params, conditions: 'a' });
    expect(current.queries.answers.pivot).toBeNull();
    expect(current.queries.answers.tree).toMatchObject({ outcome: 'ok' });
  });

  it('asks nothing and answers nothing while the page gate is closed, holds the window, and asks only the first window when it reopens', async () => {
    const reopened = delayedAnswer();
    let hold = false;
    const spy = mountWith(async ({ endpoint, params }) => hold && endpoint === configurationTreeEndpoint.id ? reopened.promise : ok(treePage(params as TreeParams)));
    const params = pageParams();
    await render({ params, conditions: 'a', axis: 'equipment', asked: false });
    expect(spy).not.toHaveBeenCalled();
    expect(current.queries.answers).toEqual({ tree: null, pivot: null });

    await render({ params, conditions: 'a', axis: 'equipment' });
    await act(async () => current.requests.setWindow({ expanded: ['PM1'], offset: 160 }));
    await settleQueries();
    expect(current.queries.answers.tree).toMatchObject({ data: { offset: 160 } });
    const moved = current.requests;

    // Closing the gate (a page-key warning) changes no request: the window, and with it the identity a refusal is bound to, stay.
    spy.mockClear();
    await render({ params, conditions: 'a', axis: 'equipment', asked: false });
    expect(current.requests.treeParams).toBe(moved.treeParams);
    expect(current.requests.request).toBe(moved.request);
    expect(current.queries.answers).toEqual({ tree: null, pivot: null });
    // Retry of a closed query sends nothing.
    await act(async () => { current.queries.refetch('tree'); current.queries.refetch('pivot'); });
    await settleQueries();
    expect(spy).not.toHaveBeenCalled();

    // Reopening starts at the top: the window the earlier matrix left is not read. The first window was answered before
    // the gate closed; a reopened gate shows nothing it read before (06 §19), so the matrix loads until the new read answers.
    hold = true;
    await render({ params, conditions: 'a', axis: 'equipment' });
    expect(tree(spy).map(({ expanded, offset }) => [expanded, offset])).toEqual([[[], 0]]);
    expect(pivot(spy)).toEqual([params]);
    expect(current.requests.treeParams).toMatchObject({ expanded: [], offset: 0 });
    expect(current.queries.tree).toMatchObject({ status: 'loading', response: null });
    expect(current.queries.answers.tree).toBeNull();
    await act(async () => reopened.resolve(ok(treePage(current.requests.treeParams))));
    await settleQueries();
    expect(current.queries.answers.tree).toMatchObject({ data: { offset: 0 } });
    expect(tree(spy)).toHaveLength(1);
  });

  it('re-asks one source on refetch with no matrix mounted: the current request of that source, once', async () => {
    let fail = true;
    const spy = mountWith(async ({ params }) => fail ? timeout : ok(treePage(params as TreeParams)));
    const params = pageParams();
    await render({ params, conditions: 'a', axis: 'equipment' });
    await act(async () => current.requests.setWindow({ expanded: [], offset: 80 }));
    await settleQueries();
    expect(current.queries.answers).toMatchObject({ tree: { outcome: 'timeout' }, pivot: { outcome: 'timeout' } });

    spy.mockClear();
    fail = false;
    await act(async () => current.queries.refetch('tree'));
    await settleQueries();
    expect(tree(spy)).toEqual([current.requests.treeParams]);
    expect(current.requests.treeParams.offset).toBe(80);
    expect(pivot(spy)).toEqual([]);
    expect(current.queries.answers).toMatchObject({ tree: { outcome: 'ok' }, pivot: { outcome: 'timeout' } });

    spy.mockClear();
    await act(async () => current.queries.refetch('pivot'));
    await settleQueries();
    expect(tree(spy)).toEqual([]);
    expect(pivot(spy)).toEqual([params]);
  });

  it('keeps the rows across the search and the row window of one matrix, and shows none of another matrix', async () => {
    const held = delayedAnswer();
    let hold = false;
    const spy = mountWith(async ({ params }) => hold ? held.promise : ok(treePage(params as TreeParams)));
    await render({ params: pageParams(), conditions: 'all' });
    const first = current.queries.tree.response;
    expect(first).toMatchObject({ outcome: 'ok', data: { expanded: ['all:'] } });

    // Another window, then another search, of the same matrix: the earlier rows stay on screen and are no answer.
    hold = true;
    await act(async () => current.requests.setWindow({ expanded: [], offset: 80 }));
    await settleQueries();
    expect(current.queries.tree).toMatchObject({ status: 'refreshing', showingPrevious: true, response: first });
    expect(current.queries.answers.tree).toBeNull();
    await render({ params: pageParams('pump'), conditions: 'all:pump' });
    expect(current.queries.tree).toMatchObject({ status: 'refreshing', showingPrevious: true, response: first, resultParams: { q: '', offset: 0 } });
    expect(current.queries.answers.tree).toBeNull();

    // Another status is another matrix (the page remounts it): it shows loading, not the earlier matrix's rows.
    await render({ params: pageParams('pump', 'diff'), conditions: 'diff:pump' });
    expect(tree(spy).at(-1)).toMatchObject({ status: 'diff', q: 'pump', offset: 0 });
    expect(current.queries.tree).toMatchObject({ status: 'loading', response: null, showingPrevious: false });
    expect(current.queries.tree.resultParams).toBeUndefined();
    expect(current.queries.answers.tree).toBeNull();

    // Its own timeout does not offer the earlier matrix's rows as the last good result either.
    await act(async () => held.resolve(timeout));
    await settleQueries();
    expect(current.queries.tree).toMatchObject({ status: 'done', response: { outcome: 'timeout' } });
    expect(current.queries.tree.previousResult).toBeUndefined();
    expect(current.queries.answers.tree).toMatchObject({ outcome: 'timeout' });
  });
});
