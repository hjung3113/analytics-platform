import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { useLayoutEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry, useMenuAction } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { defineAction, defineEndpoint, groupId, spaceId, type ActionResponse, type MenuAction, type TableQuery } from '@ap/contracts';
import { stubCompactTableGeometry } from '../../testing';
import { PlatformDataTable, type TableLoadPage } from '../PlatformDataTable';

// #1672: a table re-reads the endpoints it lists in `refreshOn` after a write that invalidates them; page, selection and rows stay.
type Row = { id: string; n: number };
const endpoint = (id: string) => defineEndpoint<{ page: number }, Row>({ id, menuId: 'home', paramKeys: { page: true }, permission: 'platform:view', requiresScope: false, context: {}, kinds: [], mergeTimeDomain: false });
const list = endpoint('fx.list');
const other = endpoint('fx.other');
const save = (invalidates: (typeof list)[]) => defineAction<{ text: string }, { id: string }>({ id: 'fx.save', menuId: 'home', inputKeys: { text: true }, permission: 'platform:view', requiresScope: false, concurrency: 'none', invalidates });
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'management', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});
const session = testSession(['platform:view'], { user: { id: 'user-a' } });
const columns = [{ id: 'n', header: 'N', sortable: false, cell: (r: Row) => r.id }];
let restore: (() => void) | undefined;
beforeEach(() => { restore = stubCompactTableGeometry(800); });
afterEach(() => { cleanup(); restore?.(); vi.unstubAllGlobals(); vi.useRealTimers(); });

function Harness({ loadPage, refreshOn, invalidates, run, cacheKey, mounted = true }: { loadPage: TableLoadPage<Row>; refreshOn?: readonly { id: string }[] | undefined; invalidates: (typeof list)[]; run: { current: () => Promise<unknown> }; cacheKey?: string | undefined; mounted?: boolean }) {
  const action = useMenuAction(save(invalidates));
  run.current = () => action.run({ text: 'x' });
  return mounted ? <PlatformDataTable<Row> title="T" ariaLabel="table" columns={columns} getRowId={r => r.id} loadPage={loadPage} refreshOn={refreshOn}
    preferenceKey="refresh-table" pageSize={2} height={200} bulkActions={ids => <span data-testid="ids">{ids.join(',')}</span>} {...(cacheKey ? { cacheKey } : {})} /> : null;
}
function setup(refreshOn: readonly { id: string }[] | undefined, invalidates: (typeof list)[], cacheKey?: string, mounted = true) {
  const pending: ((rows: Row[]) => void)[] = [];
  const queries: TableQuery[] = [];
  const loadPage = vi.fn((q: TableQuery) => new Promise<Awaited<ReturnType<TableLoadPage<Row>>>>(resolve => {
    queries.push(q);
    pending.push(rows => resolve({ outcome: 'ok', data: { rows, total: 6 }, assessments: [], trust: null, correlationId: 'c' }));
  }));
  const writes: ((r: ActionResponse<{ id: string }>) => void)[] = [];
  const adapter = testAdapter({
    session: () => session,
    menuAction: vi.fn((_r: MenuAction) => new Promise<ActionResponse<unknown>>(resolve => { writes.push(resolve as never); })),
  });
  const run = { current: () => Promise.resolve() as Promise<unknown> };
  const tree = (props: { refreshOn: readonly { id: string }[] | undefined; invalidates: (typeof list)[]; mounted?: boolean; cacheKey?: string }) =>
    <I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Harness loadPage={loadPage} refreshOn={props.refreshOn} invalidates={props.invalidates} run={run} cacheKey={props.cacheKey ?? cacheKey} mounted={props.mounted ?? true} /></PlatformProvider></I18nProvider>;
  const { rerender } = render(tree({ refreshOn, invalidates, mounted }));
  const rowsOf = (page: number) => [{ id: `p${page}a`, n: page }, { id: `p${page}b`, n: page }];
  return {
    loadPage, queries, rowsOf, pending,
    rerender: (props: Parameters<typeof tree>[0]) => { act(() => { rerender(tree(props)); }); },
    answer: async (rows: Row[]) => { await act(async () => { pending.shift()!(rows); }); },
    write: async () => { let done!: Promise<unknown>; act(() => { done = run.current(); }); await act(async () => { writes.shift()!({ outcome: 'ok', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'w' }); await done; }); },
  };
}
async function toPageTwoWithSelection(t: ReturnType<typeof setup>) {
  await t.answer(t.rowsOf(1));
  await waitFor(() => expect(screen.getByRole('button', { name: '다음' })).not.toHaveAttribute('aria-disabled'));
  fireEvent.click(screen.getByRole('button', { name: '다음' }));
  await t.answer(t.rowsOf(2));
  fireEvent.click(screen.getByRole('checkbox', { name: '선택 p2a' }));
  expect(screen.getByTestId('ids')).toHaveTextContent('p2a');
}

describe('PlatformDataTable refreshOn', () => {
  it('reads the same page again after a listed endpoint is invalidated, keeping page, selection and old rows while loading', async () => {
    const t = setup([list], [list]);
    await toPageTwoWithSelection(t);
    expect(t.loadPage).toHaveBeenCalledTimes(2);
    await t.write();
    expect(t.loadPage).toHaveBeenCalledTimes(3);
    expect(t.queries[2]?.page).toBe(1);
    expect(screen.getByRole('table', { name: 'table' })).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('ids')).toHaveTextContent('p2a');
    await t.answer([{ id: 'p2a', n: 9 }, { id: 'p2c', n: 9 }]);
    expect(screen.getByRole('table', { name: 'table' })).toHaveAttribute('aria-busy', 'false');
    expect(screen.getByText('p2c')).toBeTruthy();
    expect(screen.getByTestId('ids')).toHaveTextContent('p2a');
  });

  it('does not read again for an endpoint that is not listed', async () => {
    const t = setup([list], [other]);
    await toPageTwoWithSelection(t);
    await t.write();
    expect(t.loadPage).toHaveBeenCalledTimes(2);
  });

  // Equal sums of endpoint revisions can hide a write and revive a stale cached page.
  it('discards the earlier set even when neither intervening read answers (T2)', async () => {
    const t = setup([list], [other], 'refresh:pending');
    await t.answer([{ id: 'first', n: 0 }]);
    t.rerender({ refreshOn: [list, other], invalidates: [other] });
    await t.write();
    t.rerender({ refreshOn: [list], invalidates: [other] });
    expect(screen.getByRole('table', { name: 'table' })).toHaveAttribute('aria-busy', 'true');
    expect(t.loadPage).toHaveBeenCalledTimes(4);
  });

  it('leaves an aborted read out of the cache when it answers after a set change (T3)', async () => {
    const t = setup([list], [other], 'refresh:aborted');
    t.rerender({ refreshOn: [list, other], invalidates: [other] });
    await t.write();
    await t.answer([{ id: 'late', n: 0 }]);
    await t.answer([{ id: 'both', n: 1 }]);
    await t.answer([{ id: 'after-b', n: 2 }]);
    t.rerender({ refreshOn: [list], invalidates: [other] });
    expect(screen.queryByText('late')).toBeNull();
    expect(t.loadPage).toHaveBeenCalledTimes(4);
  });

  it('keeps the returning set busy when the first read answers before passive cleanup (C5)', () => {
    type Answer = Awaited<ReturnType<TableLoadPage<Row>>>;
    const pending: ((id: string) => void)[] = [];
    const loadPage = vi.fn<TableLoadPage<Row>>((_query, signal) => ({
      // Deliver before passive cleanup, without waiting for a promise microtask.
      then(listener: (answer: Answer) => void) {
        pending.push(id => {
          expect(signal.aborted).toBe(false);
          listener({ outcome: 'ok', data: { rows: [{ id, n: 0 }], total: 1 }, assessments: [], trust: null, correlationId: 'c' });
        });
        return { catch: () => undefined };
      },
    }) as unknown as Promise<Answer>);
    function ReturningTable() {
      const [includeOther, setIncludeOther] = useState(false);
      useLayoutEffect(() => {
        if (!includeOther) return;
        pending[0]!('late');
        setIncludeOther(false);
      }, [includeOther]);
      return <>
        <button type="button" onClick={() => setIncludeOther(true)}>Watch both</button>
        <PlatformDataTable<Row> title="T" ariaLabel="table" columns={columns} getRowId={row => row.id}
          loadPage={loadPage} refreshOn={includeOther ? [list, other] : [list]} cacheKey="refresh:late-before-cleanup"
          preferenceKey="refresh-table" pageSize={2} height={200} />
      </>;
    }
    const adapter = testAdapter({ session: () => session });
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><ReturningTable /></PlatformProvider></I18nProvider>);

    fireEvent.click(screen.getByRole('button', { name: 'Watch both' }));
    expect(screen.getByRole('table', { name: 'table' })).toHaveAttribute('aria-busy', 'true');
    expect(loadPage).toHaveBeenCalledTimes(3);
    act(() => { pending[2]!('again'); });
    expect(screen.getByRole('table', { name: 'table' })).toHaveAttribute('aria-busy', 'false');
    expect(screen.getByText('again')).toBeTruthy();
    expect(screen.queryByText('late')).toBeNull();
  });

  it('does not revive the earlier set when its delayed answer would still be kept (T4)', async () => {
    vi.useFakeTimers();
    const t = setup([list], [other], 'refresh:expiry-sets');
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    await t.answer([{ id: 'first', n: 0 }]);
    t.rerender({ refreshOn: [list, other], invalidates: [other] });
    await t.answer([{ id: 'both', n: 1 }]);
    await t.write();
    await t.answer([{ id: 'after-b', n: 2 }]);
    await act(async () => { await vi.advanceTimersByTimeAsync(299_500); });
    t.rerender({ refreshOn: [list], invalidates: [other] });
    expect(screen.queryByText('first')).toBeNull();
    expect(t.loadPage).toHaveBeenCalledTimes(4);
  });

  it('reuses a late post-write page on two remounts after five minutes (T5)', async () => {
    vi.useFakeTimers();
    const t = setup([list], [list], 'refresh:expiry-write');
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    await t.answer([{ id: 'before', n: 0 }]);
    await act(async () => { await vi.advanceTimersByTimeAsync(199_000); });
    await t.write();
    await t.answer([{ id: 'after', n: 1 }]);
    t.rerender({ refreshOn: [list], invalidates: [list], mounted: false });
    await act(async () => { await vi.advanceTimersByTimeAsync(101_000); });
    t.rerender({ refreshOn: [list], invalidates: [list] });
    expect(screen.getByText('after')).toBeTruthy();
    expect(t.loadPage).toHaveBeenCalledTimes(2);
    t.rerender({ refreshOn: [list], invalidates: [list], mounted: false });
    t.rerender({ refreshOn: [list], invalidates: [list] });
    expect(t.loadPage).toHaveBeenCalledTimes(2);
  });

  it.each([
    { when: 'with an intervening write', writes: true, reads: 4 },
    { when: 'with only a mount', writes: false, reads: 3 },
  ])('discards the earlier set across remounts $when (T7)', async ({ writes, reads }) => {
    const t = setup([list], [other], 'refresh:remount-sets');
    await t.answer([{ id: 'first', n: 0 }]);
    t.rerender({ refreshOn: [list], invalidates: [other], mounted: false });
    t.rerender({ refreshOn: [list, other], invalidates: [other] });
    await t.answer([{ id: 'both', n: 1 }]);
    if (writes) {
      await t.write();
      await t.answer([{ id: 'after-b', n: 2 }]);
    }
    t.rerender({ refreshOn: [list, other], invalidates: [other], mounted: false });
    t.rerender({ refreshOn: [list], invalidates: [other] });
    expect(screen.queryByText('first')).toBeNull();
    expect(t.loadPage).toHaveBeenCalledTimes(reads);
  });

  it('reuses the earlier cache key when its set and counts still match (T9)', async () => {
    const t = setup([list], [other], 'refresh:x');
    await t.answer([{ id: 'x', n: 0 }]);
    t.rerender({ refreshOn: [list, other], invalidates: [other], cacheKey: 'refresh:y' });
    await t.answer([{ id: 'y', n: 1 }]);
    await t.write();
    await t.answer([{ id: 'after-b', n: 2 }]);
    t.rerender({ refreshOn: [list], invalidates: [other], cacheKey: 'refresh:x' });
    expect(screen.getByText('x')).toBeTruthy();
    expect(t.loadPage).toHaveBeenCalledTimes(3);
  });

  // #3567: a cacheKey keeps pages for one watched-counter snapshot.
  it('reads again when a cached table returns to an earlier refreshOn set after a bump of the set in between (A → A+B → B bump → A)', async () => {
    const t = setup([list], [other], 'refresh:cached');
    await t.answer([{ id: 'first', n: 0 }]);
    expect(screen.getByText('first')).toBeTruthy();
    t.rerender({ refreshOn: [list, other], invalidates: [other] });
    expect(t.loadPage).toHaveBeenCalledTimes(2);
    await t.answer([{ id: 'both', n: 1 }]);
    await t.write();
    await t.answer([{ id: 'after-b', n: 2 }]);
    expect(screen.getByText('after-b')).toBeTruthy();
    t.rerender({ refreshOn: [list], invalidates: [other] });
    // The page kept under the first set predates the write the table has already shown: it must not come back.
    expect(screen.queryByText('first')).toBeNull();
    expect(t.loadPage).toHaveBeenCalledTimes(4);
    await t.answer([{ id: 'again', n: 3 }]);
    expect(screen.getByText('again')).toBeTruthy();
    // A remount with the same set shows the latest kept page, not the first one, without a request.
    t.rerender({ refreshOn: [list], invalidates: [other], mounted: false });
    t.rerender({ refreshOn: [list], invalidates: [other] });
    expect(screen.getByText('again')).toBeTruthy();
    expect(t.loadPage).toHaveBeenCalledTimes(4);
  });

  it('reads the same page once when only the refreshOn set changes, keeping page, selection and old rows while loading', async () => {
    const t = setup([list], [list]);
    await toPageTwoWithSelection(t);
    t.rerender({ refreshOn: [list, other], invalidates: [list] });
    expect(t.loadPage).toHaveBeenCalledTimes(3);
    expect(t.queries[2]?.page).toBe(1);
    expect(screen.getByRole('table', { name: 'table' })).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('ids')).toHaveTextContent('p2a');
    expect(screen.getByText('p2b')).toBeTruthy();
    await t.answer(t.rowsOf(2));
    // The same set in another order or with a repeat is no change.
    t.rerender({ refreshOn: [other, list, other], invalidates: [list] });
    expect(t.loadPage).toHaveBeenCalledTimes(3);
  });

  it('a remounted cached table reuses the page answered after a write it watches, without a request', async () => {
    const t = setup([list], [list], 'refresh:fixed');
    await t.answer([{ id: 'before', n: 0 }]);
    await t.write();
    await t.answer([{ id: 'after', n: 1 }]);
    t.rerender({ refreshOn: [list], invalidates: [list], mounted: false });
    t.rerender({ refreshOn: [list], invalidates: [list] });
    expect(screen.queryByText('before')).toBeNull();
    expect(screen.getByText('after')).toBeTruthy();
    expect(t.loadPage).toHaveBeenCalledTimes(2);
    t.rerender({ refreshOn: [list], invalidates: [list], mounted: false });
    t.rerender({ refreshOn: [list], invalidates: [list] });
    expect(screen.getByText('after')).toBeTruthy();
    expect(t.loadPage).toHaveBeenCalledTimes(2);
  });

  it('a remounted cached table with another set never shows a page read before a write to an endpoint it watches', async () => {
    const t = setup([list, other], [other], 'refresh:sets', false);
    await t.write(); // other = 1 before the table mounts
    t.rerender({ refreshOn: [list, other], invalidates: [list] });
    await t.answer([{ id: 'old', n: 0 }]);
    t.rerender({ refreshOn: [list, other], invalidates: [list], mounted: false });
    await t.write(); // list = 1 while the table is away: the sum of the new set equals the sum the old page was kept under
    t.rerender({ refreshOn: [list], invalidates: [list] });
    expect(screen.queryByText('old')).toBeNull();
    expect(t.loadPage).toHaveBeenCalledTimes(2);
  });

  it('does not read again without refreshOn', async () => {
    const t = setup(undefined, [list]);
    await toPageTwoWithSelection(t);
    await t.write();
    expect(t.loadPage).toHaveBeenCalledTimes(2);
  });
});
void memoryStorage;
