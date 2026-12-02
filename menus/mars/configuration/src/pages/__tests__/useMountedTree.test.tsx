// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Settings } from 'lucide-react';
import { groupId, menuPermission, spaceId, type ApiResponse } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { settleQueries, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { configurationTreeEndpoint, type PivotParams, type TreePage, type TreeParams } from '../../endpoints';
import { manifests } from '../../index';
import { useMatrixQueries, useMatrixRequests, useMountedTree } from '../useMatrixRequests';

const UNITS = ['PHOTO0103', 'PHOTO0108'];
const registry = createRegistry({
  permissions: [menuPermission('analytics:view')], spaces: [testSpace({ homeMenuId: 'configuration' })],
  groups: [{ id: groupId('configuration'), label: { ko: '설정', en: 'Configuration' }, icon: Settings, space: spaceId('mars') }],
  menus: manifests,
});
const ok = <T,>(data: T): ApiResponse<T> => ({ outcome: 'ok', data, assessments: [{ kind: 'collection', state: 'unknown', reason: 'source_unavailable' }, { kind: 'coverage', state: 'unknown', reason: 'source_unavailable' }], trust: null, correlationId: 'mounted-tree-test' });
// `expanded` names the search the page answers, so a test can tell whose rows are on screen.
const rowsOf = ({ offset, q }: TreeParams): TreePage => ({ equipment: UNITS, nodes: [], offset, totalVisible: offset, totalItems: 0, expanded: [`rows:${q}`], sameColumns: [], firstItem: null, counts: { all: 0, review: 0, diff: 0, missing: 0, violation: 0 } });
const timeout: ApiResponse<null> = { ...ok(null), outcome: 'timeout', recovery: { retryable: true } };
const searching = (q = ''): PivotParams => ({ mode: 'all', asOf: 'latest', status: 'all', q, coreOnly: false, levels: ['module'], filters: [] });

type Tree = ReturnType<typeof useMatrixQueries>['tree'];
let host: HTMLDivElement;
let root: Root;
/** What the page's query holds, and every render of the matrix that is mounted now (a new mount starts a new list). */
let page: Tree;
let renders: Tree[];
const mounted = () => renders.at(-1)!;
function Matrix({ tree }: { tree: Tree }) {
  renders.push(useMountedTree(tree));
  return null;
}
/** The page holds the queries; `matrix` is the mount of the matrix (another number is another mount, null is no matrix). */
function Page({ q, matrix }: { q: string; matrix: number | null }) {
  const requests = useMatrixRequests(searching(q), q);
  page = useMatrixQueries(requests, 'item', true).tree;
  return matrix === null ? null : <Matrix key={matrix} tree={page} />;
}
let adapter: ReturnType<typeof testAdapter>;
let reads: ReturnType<typeof vi.fn<(request: { endpoint: string; params: unknown }) => Promise<ApiResponse<unknown>>>>;
/** Answers each search from `answers`; a search with no entry is held until `answer` resolves it. */
const held = new Map<string, (answer: ApiResponse<unknown>) => void>();
function serve(answers: Record<string, (params: TreeParams) => ApiResponse<unknown>>) {
  const session = testSession(['analytics:view']);
  reads = vi.fn(async ({ params }) => {
    const asked = params as TreeParams;
    return answers[asked.q]?.(asked) ?? new Promise<ApiResponse<unknown>>(resolve => { held.set(asked.q, resolve); });
  });
  adapter = testAdapter({ session: () => session, menuQuery: reads });
}
async function render(q: string, matrix: number | null) {
  await act(async () => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Page q={q} matrix={matrix} /></PlatformProvider></I18nProvider>));
  await settleQueries();
}
/** A new mount of the matrix on search `q`: the earlier one unmounts first, as behind a recipe view. */
async function remount(q: string, matrix: number) {
  await render(q, null);
  renders = [];
  await render(q, matrix);
}
async function answer(q: string, response: ApiResponse<unknown>) {
  await act(async () => held.get(q)!(response));
  await settleQueries();
}
const searched = () => reads.mock.calls.filter(([request]) => request.endpoint === configurationTreeEndpoint.id).map(([request]) => (request.params as TreeParams).q);
const rows = (q: string) => ({ outcome: 'ok', data: { expanded: [`rows:${q}`] } });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  window.history.replaceState(null, '', '/mars/configuration?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00');
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  renders = []; held.clear();
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe('The tree query as one mounted matrix shows it', () => {
  it('loads in a new mount whose search is pending, in every render, while the page still keeps the earlier rows; then keeps its own', async () => {
    serve({ '': params => ok(rowsOf(params)) });
    await render('', 1);
    expect(mounted().response).toMatchObject(rows(''));

    // The mount that showed the rows keeps them through its search.
    await render('pump', 1);
    expect(mounted()).toMatchObject({ status: 'refreshing', showingPrevious: true, response: rows('') });

    await remount('pump', 2);
    // The page's query has not changed: it keeps the rows, and the search in flight is not asked again.
    expect(page).toMatchObject({ status: 'refreshing', showingPrevious: true, response: rows('') });
    expect(searched()).toEqual(['', 'pump']);
    expect(renders.length).toBeGreaterThan(0);
    for (const shown of renders) {
      expect(shown).toMatchObject({ status: 'loading', response: null, completedAt: null, showingPrevious: false });
      expect(shown.resultParams).toBeUndefined();
    }

    await answer('pump', ok(rowsOf({ ...searching('pump'), expanded: [], offset: 0, limit: 0 })));
    expect(mounted()).toMatchObject({ status: 'done', showingPrevious: false, response: rows('pump') });

    // Rows this mount has shown stay through its next search.
    await render('valve', 2);
    expect(mounted()).toMatchObject({ status: 'refreshing', showingPrevious: true, response: rows('pump') });
    expect(searched()).toEqual(['', 'pump', 'valve']);
  });

  it('shows a new mount the answer the page already has for its request, with no read, and keeps it through that mount\'s search', async () => {
    serve({ '': params => ok(rowsOf(params)) });
    await render('', 1);
    await remount('', 2);
    for (const shown of renders) expect(shown).toMatchObject({ status: 'done', showingPrevious: false, response: rows('') });
    expect(searched()).toEqual(['']);

    await render('pump', 2);
    expect(mounted()).toMatchObject({ status: 'refreshing', showingPrevious: true, response: rows('') });
  });

  it('offers a last good result only from rows the mount has shown: not an earlier mount\'s, also after an answer of its own without rows', async () => {
    serve({ '': params => ok(rowsOf(params)), none: params => ({ ...ok(rowsOf(params)), outcome: 'empty' }), slow: () => timeout });
    await render('', 1);
    await remount('pump', 2);
    await answer('pump', timeout);
    // The page's query offers the earlier mount's rows on this timeout; the mount does not.
    expect(page).toMatchObject({ status: 'done', response: { outcome: 'timeout' }, previousResult: { response: rows('') } });
    expect(mounted()).toMatchObject({ status: 'done', response: { outcome: 'timeout' } });
    for (const shown of renders) expect(shown.previousResult).toBeUndefined();

    // An empty answer is the mount's own, and it keeps it through the next search; the rows before it are still not its own.
    await render('none', 2);
    expect(mounted()).toMatchObject({ status: 'done', response: { outcome: 'empty' } });
    await render('valve', 2);
    expect(mounted()).toMatchObject({ status: 'refreshing', showingPrevious: true, response: { outcome: 'empty' } });
    await render('slow', 2);
    expect(page).toMatchObject({ response: { outcome: 'timeout' }, previousResult: { response: rows('') } });
    expect(mounted()).toMatchObject({ response: { outcome: 'timeout' } });
    for (const shown of renders) expect(shown.previousResult).toBeUndefined();

    // Rows of its own, then a timeout: now the last good result is this mount's.
    await render('', 2);
    expect(mounted().response).toMatchObject(rows(''));
    await render('slow', 2);
    expect(mounted()).toMatchObject({ response: { outcome: 'timeout' }, previousResult: { response: rows('') } });
  });
});
