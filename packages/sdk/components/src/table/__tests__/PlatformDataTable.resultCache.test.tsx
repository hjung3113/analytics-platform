import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { Activity, useLayoutEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, spaceId, type TableQuery } from '@ap/contracts';
import { stubCompactTableGeometry } from '../../testing';
import { PanelPreviewContext } from '../../workspace/panelPreview';
import { PlatformDataTable, type TableLoadPage } from '../PlatformDataTable';

// #2380: a table remounted by a tab switch shows the page the Kernel query engine keeps under its cacheKey, with no request and no loading state.
type Row = { id: string };
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'management', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});
const session = testSession(['platform:view'], { user: { id: 'user-a' } });
const columns = [{ id: 'id', header: 'ID', sortable: false, cell: (r: Row) => r.id }];
let restore: (() => void) | undefined;
beforeEach(() => { restore = stubCompactTableGeometry(800); });
afterEach(() => { cleanup(); restore?.(); });

type Tab = 'a' | 'b';
const ok = (tab: string, n: number, total = 1) => ({ outcome: 'ok' as const, data: { rows: [{ id: `${tab}${n}` }], total }, assessments: [], trust: null, correlationId: 'c' });
type Opts = { cached?: boolean; total?: number; sizes?: Partial<Record<Tab, number>>; sharedKey?: boolean; keyOnly?: boolean };
function setup({ cached = true, total = 1, sizes = {}, sharedKey = false, keyOnly = false }: Opts = {}) {
  const loads: { tab: Tab; query: TableQuery }[] = [];
  const pending: (() => void)[] = [];
  let calls = 0;
  const loader = (tab: Tab): TableLoadPage<Row> => (query) => new Promise(resolve => { loads.push({ tab, query }); const n = ++calls; pending.push(() => resolve(ok(tab, n, total))); });
  const control: { tab: (t: Tab) => void; version: (v: number) => void } = { tab: () => {}, version: () => {} };
  function Screen() {
    const [tab, setTab] = useState<Tab>('a');
    const [version, setVersion] = useState(0);
    control.tab = setTab; control.version = setVersion;
    // Remounted per tab, like a tabbed screen whose tab owns its table.
    return <PlatformDataTable<Row> key={keyOnly ? tab : `${tab}:${version}`} title={`T ${tab}`} ariaLabel={`table ${tab}`} columns={columns} getRowId={r => r.id} loadPage={loader(tab)}
      preferenceKey={`cache-${tab}`} pageSize={sizes[tab] ?? 10} height={200} {...(cached ? { cacheKey: sharedKey ? 'test:shared' : `test:${tab}:${version}` } : {})} />;
  }
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry}><Screen /></PlatformProvider></I18nProvider>);
  return {
    loads,
    answer: async () => { await act(async () => { pending.shift()!(); }); },
    to: (t: Tab) => act(() => { control.tab(t); }),
    bump: () => act(() => { control.version(1); }),
  };
}
const table = (tab: Tab) => screen.getByRole('table', { name: `table ${tab}` });

it('resets the viewport before reporting a kept page ready after a Context change', async () => {
  const adapter = testAdapter({ session: () => session });
  const loadA = vi.fn<TableLoadPage<Row>>(async () => ok('a', 1));
  const loadB = vi.fn<TableLoadPage<Row>>(async () => ok('b', 1));
  const fixture = (filterKey: Tab, onPageReadyChange?: (ready: boolean) => void) => <I18nProvider>
    <PlatformProvider adapter={adapter} registry={registry}>
      <PlatformDataTable title="T" ariaLabel="table" columns={columns} getRowId={row => row.id}
        loadPage={filterKey === 'a' ? loadA : loadB} filterKey={filterKey} cacheKey="context-ready-scroll"
        preferenceKey="context-ready-scroll" height={200} {...(onPageReadyChange ? { onPageReadyChange } : {})} />
    </PlatformProvider>
  </I18nProvider>;
  const view = render(fixture('a'));
  await screen.findByText('a1');
  view.rerender(fixture('b'));
  await screen.findByText('b1');
  const port = screen.getByRole('table').closest<HTMLElement>('.scrollbar-panel.overflow-auto')!;
  const scrolledTop = 100;
  port.scrollTop = scrolledTop;
  fireEvent.scroll(port);
  expect(port.scrollTop).toBe(scrolledTop);

  const readyPositions: number[] = [];
  view.rerender(fixture('a', ready => { if (ready) readyPositions.push(port.scrollTop); }));
  expect(screen.getByText('a1')).toBeInTheDocument();
  expect(loadA).toHaveBeenCalledTimes(1);
  expect(port.scrollTop).toBe(0);
  expect(readyPositions).toEqual([0]);
});

describe('PlatformDataTable cacheKey (#2380)', () => {
  it('a revisited table shows its kept page at once: no request, not busy', async () => {
    const t = setup();
    await t.answer();
    expect(screen.getByText('a1')).toBeTruthy();
    t.to('b');
    expect(table('b')).toHaveAttribute('aria-busy', 'true');
    await t.answer();
    expect(screen.getByText('b2')).toBeTruthy();
    t.to('a');
    expect(table('a')).toHaveAttribute('aria-busy', 'false');
    expect(screen.getByText('a1')).toBeTruthy();
    expect(t.loads.map(l => l.tab)).toEqual(['a', 'b']);
  });
  it('without cacheKey a revisit reads again (default unchanged)', async () => {
    const t = setup({ cached: false });
    await t.answer();
    t.to('b'); await t.answer();
    t.to('a');
    expect(table('a')).toHaveAttribute('aria-busy', 'true');
    expect(t.loads.map(l => l.tab)).toEqual(['a', 'b', 'a']);
  });
  it('a new key (the screen wrote) reads again', async () => {
    const t = setup();
    await t.answer();
    t.bump();
    expect(table('a')).toHaveAttribute('aria-busy', 'true');
    await t.answer();
    expect(screen.getByText('a2')).toBeTruthy();
    expect(t.loads.map(l => l.tab)).toEqual(['a', 'a']);
  });
  it('a new key on the same mounted table reads again and keeps the rows while it loads', async () => {
    const t = setup({ keyOnly: true });
    await t.answer();
    t.bump();
    expect(table('a')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText('a1')).toBeTruthy();
    await t.answer();
    expect(table('a')).toHaveAttribute('aria-busy', 'false');
    expect(screen.getByText('a2')).toBeTruthy();
    expect(t.loads.map(l => l.tab)).toEqual(['a', 'a']);
  });
  it('a new key drops the read started under the old key', async () => {
    const t = setup({ keyOnly: true });
    t.bump();
    await t.answer(); // the first read, started before the write: discarded
    expect(table('a')).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByText('a1')).toBeNull();
    await t.answer();
    expect(screen.getByText('a2')).toBeTruthy();
  });
  it('a page of another size is another answer', async () => {
    // Same key and request identity, other page size: the 10-row answer must not stand for a 25-row page.
    const t = setup({ sizes: { a: 10, b: 25 }, sharedKey: true });
    await t.answer();
    t.to('b');
    expect(table('b')).toHaveAttribute('aria-busy', 'true');
    expect(t.loads.map(l => l.query.pageSize)).toEqual([10, 25]);
  });
  it('after a kept page, the next uncached page keeps showing it while it loads', async () => {
    const t = setup({ total: 30 });
    await t.answer();
    t.to('b'); await t.answer();
    t.to('a');
    expect(screen.getByText('a1')).toBeTruthy();
    await act(async () => { screen.getByRole('button', { name: /다음/ }).click(); });
    expect(table('a')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText('a1')).toBeTruthy();
    await t.answer();
    expect(screen.getByText('a3')).toBeTruthy();
  });
  it('a kept page past the end clamps once per mount', async () => {
    // 54 rows of 20 is 3 pages; the consumer ignores the clamp to page 9, so each response is notified exactly once.
    const onChange = vi.fn();
    const loadPage = vi.fn(async () => ok('p', 1, 54));
    const control: { show: (v: boolean) => void } = { show: () => {} };
    function Screen() {
      const [show, setShow] = useState(true);
      control.show = setShow;
      return show ? <PlatformDataTable<Row> title="T" ariaLabel="table" columns={columns} getRowId={r => r.id} preferenceKey="clamp-kept" pageSize={20} height={200}
        loadPage={loadPage} cacheKey="clamp" urlState={{ page: 9, sorting: [], onChange }} /> : null;
    }
    render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry}><Screen /></PlatformProvider></I18nProvider>);
    await act(async () => {});
    expect(onChange).toHaveBeenCalledTimes(1);
    act(() => { control.show(false); });
    act(() => { control.show(true); });
    await act(async () => {});
    expect(loadPage).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith({ sorting: [], page: 3 }, 'clamp');
  });
  it('a failed read is not kept', async () => {
    const loads: number[] = [];
    const control: { set: (t: Tab) => void } = { set: () => {} };
    function Screen() {
      const [tab, setTab] = useState<Tab>('a');
      control.set = setTab;
      return <PlatformDataTable<Row> key={tab} title="T" ariaLabel={`table ${tab}`} columns={columns} getRowId={r => r.id} preferenceKey={`f-${tab}`} pageSize={10} height={200}
        loadPage={async () => { loads.push(1); return { outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'e' }; }} cacheKey={`fail:${tab}`} />;
    }
    render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry}><Screen /></PlatformProvider></I18nProvider>);
    await act(async () => {});
    act(() => { control.set('b'); });
    await act(async () => {});
    act(() => { control.set('a'); });
    await act(async () => {});
    expect(loads).toHaveLength(3);
    vi.restoreAllMocks();
  });
});

it('clamps for both a kept answer and its own in-flight answer for the same page', async () => {
  const answers: Partial<Record<Tab, (response: ReturnType<typeof ok>) => void>> = {};
  const loader = (tab: Tab): TableLoadPage<Row> => () => new Promise(resolve => { answers[tab] = resolve; });
  const loadA = loader('a');
  const loadB = loader('b');
  const onChange = vi.fn();
  const urlA = { page: 9, sorting: [], onChange };
  const urlB = { page: 9, sorting: [], onChange: vi.fn() };
  const props = { columns, getRowId: (row: Row) => row.id, pageSize: 20, height: 200, cacheKey: 'shared-clamp' };
  const adapter = testAdapter({ session: () => session });
  const fixture = (titleA: string) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    <PlatformDataTable {...props} title={titleA} ariaLabel="table a" preferenceKey="clamp-a" loadPage={loadA} urlState={urlA} />
    <PlatformDataTable {...props} title="B" ariaLabel="table b" preferenceKey="clamp-b" loadPage={loadB} urlState={urlB} />
  </PlatformProvider></I18nProvider>;

  const view = render(fixture('A'));
  await act(async () => { answers.b!(ok('b', 1, 54)); });
  expect(onChange).not.toHaveBeenCalled();
  view.rerender(fixture('A renamed'));
  const clamp = [{ sorting: [], page: 3 }, 'clamp'];
  expect(onChange.mock.calls).toEqual([clamp]);

  await act(async () => { answers.a!(ok('a', 1, 54)); });
  expect(onChange.mock.calls).toEqual([clamp, clamp]);
});

it('refetches an uncached page when Activity reconnects the load effect', async () => {
  const loadPage = vi.fn<TableLoadPage<Row>>()
    .mockResolvedValueOnce(ok('a', 1))
    .mockResolvedValueOnce(ok('a', 2));
  const adapter = testAdapter({ session: () => session });
  const fixture = (mode: 'visible' | 'hidden') => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    <Activity mode={mode}>
      <PlatformDataTable title="T" ariaLabel="table a" columns={columns} getRowId={row => row.id}
        preferenceKey="activity-read" height={200} loadPage={loadPage} />
    </Activity>
  </PlatformProvider></I18nProvider>;

  const view = render(fixture('visible'));
  expect(await screen.findByText('a1')).toBeInTheDocument();
  expect(loadPage).toHaveBeenCalledTimes(1);
  view.rerender(fixture('hidden'));
  view.rerender(fixture('visible'));
  expect(loadPage).toHaveBeenCalledTimes(2);
  expect(await screen.findByText('a2')).toBeInTheDocument();
  expect(screen.queryByText('a1')).not.toBeInTheDocument();
});

it('uses a render-time kept page even when its cache entry expires before the load effect', async () => {
  vi.useFakeTimers();
  const loadPage = vi.fn<TableLoadPage<Row>>().mockResolvedValue(ok('a', 1));
  function Screen({ visit }: { visit: 'first' | 'away' | 'return' }) {
    useLayoutEffect(() => {
      // The returning table has rendered the kept page. Evict it before passive effects.
      if (visit === 'return') vi.advanceTimersByTime(5 * 60 * 1000);
    }, [visit]);
    return visit !== 'away' && <PlatformDataTable title="T" ariaLabel="table a" columns={columns}
      getRowId={row => row.id} preferenceKey="expiring-kept-page" height={200} loadPage={loadPage} cacheKey="expiring" />;
  }
  const adapter = testAdapter({ session: () => session });
  const fixture = (visit: 'first' | 'away' | 'return') => <I18nProvider>
    <PlatformProvider adapter={adapter} registry={registry}><Screen visit={visit} /></PlatformProvider>
  </I18nProvider>;
  try {
    const view = render(fixture('first'));
    await act(async () => {});
    expect(screen.getByText('a1')).toBeInTheDocument();
    view.rerender(fixture('away'));
    view.rerender(fixture('return'));
    expect(table('a')).toHaveAttribute('aria-busy', 'false');
    expect(screen.getByText('a1')).toBeInTheDocument();
    expect(loadPage).toHaveBeenCalledTimes(1);

    // A later mount has no render hit, confirming the cache really expired.
    view.rerender(fixture('away'));
    view.rerender(fixture('first'));
    expect(loadPage).toHaveBeenCalledTimes(2);
    await act(async () => {});
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

it('replaces the read when a render-time clamp returns to the committed request (#3567 C7)', async () => {
  // A same-render clamp can leave the committed request identity unchanged while its epoch advanced: the read of the
  // earlier epoch cannot settle the table, so the effect must replace it (uncontrolled → controlled → uncontrolled).
  const reads: { page: number; signal: AbortSignal; resolve: (r: ReturnType<typeof ok>) => void; reject: (e: unknown) => void }[] = [];
  const loadPage: TableLoadPage<Row> = (query, signal) => new Promise((resolve, reject) => { reads.push({ page: query.page, signal, resolve, reject }); });
  const onChange = vi.fn();
  type Props = { url: { page: number } | null; cacheKey: string };
  const adapter = testAdapter({ session: () => session });
  const fixture = ({ url, cacheKey }: Props) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    <PlatformDataTable<Row> title="T" ariaLabel="table a" columns={columns} getRowId={r => r.id} preferenceKey="clamp-epoch" pageSize={10} height={200}
      loadPage={loadPage} cacheKey={cacheKey} {...(url ? { urlState: { page: url.page, sorting: [], onChange } } : {})} />
  </PlatformProvider></I18nProvider>;
  const view = render(fixture({ url: null, cacheKey: 'k0' }));
  await act(async () => { reads[0]!.resolve(ok('a', 1, 25)); });
  await waitFor(() => expect(screen.getByRole('button', { name: '다음' })).not.toHaveAttribute('aria-disabled'));
  fireEvent.click(screen.getByRole('button', { name: '다음' }));
  expect(reads.at(-1)!.page).toBe(1);
  // The URL takes over at page 2 under a new key; that answer fits one page and is kept (the owner ignores the clamp).
  view.rerender(fixture({ url: { page: 2 }, cacheKey: 'k1' }));
  await act(async () => { reads.at(-1)!.resolve(ok('b', 2, 5)); });
  // Page 1 under k1 is not kept: read A starts.
  view.rerender(fixture({ url: { page: 1 }, cacheKey: 'k1' }));
  const a = reads.at(-1)!;
  expect(a.page).toBe(0);
  const before = reads.length;
  // Uncontrolled again: the first pass adopts the kept page 2 and clamps to page 1 in the same render.
  view.rerender(fixture({ url: null, cacheKey: 'k1' }));
  expect(a.signal.aborted).toBe(true);
  expect(reads).toHaveLength(before + 1);
  const replacement = reads.at(-1)!;
  expect(replacement.page).toBe(0);
  await act(async () => { replacement.reject(new DOMException('signal timed out', 'TimeoutError')); });
  expect(document.querySelector('section > div[aria-busy]')).toHaveAttribute('aria-busy', 'false');
  expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
});

it('keeps a preview’s controlled sort and filters while clamping locally and staying silent through teardown', async () => {
  const load = vi.fn<TableLoadPage<Row>>(async () => ok('preview', 1));
  const onChange = vi.fn();
  const onPageReadyChange = vi.fn();
  const { unmount } = render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry}>
    <PanelPreviewContext.Provider value>
      <PlatformDataTable title="Preview" ariaLabel="preview" columns={columns} getRowId={row => row.id} pageSize={10}
        preferenceKey="preview" loadPage={load} onPageReadyChange={onPageReadyChange}
        urlState={{ page: 7, sorting: [{ id: 'id', desc: true }], filters: [{ id: 'id', op: 'contains', value: 'preview' }], onChange }} />
    </PanelPreviewContext.Provider>
  </PlatformProvider></I18nProvider>);
  await screen.findByText('preview1');
  unmount();
  expect.soft(onChange).not.toHaveBeenCalled();
  expect.soft(onPageReadyChange).not.toHaveBeenCalled();
  expect(load.mock.calls.map(([query]) => query)).toEqual([6, 0].map(page => ({
    page, pageSize: 10, sorting: [{ id: 'id', desc: true }], filters: [{ id: 'id', op: 'contains', value: 'preview' }],
  })));
});

it('drops a preview page clamp when the page size or filter key changes', async () => {
  const load = vi.fn<TableLoadPage<Row>>(async query => ok('preview-page-', query.page, 1));
  const adapter = testAdapter({ session: () => session });
  const onChange = vi.fn();
  const fixture = (pageSize: number, filterKey: string) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    <PanelPreviewContext.Provider value>
      <PlatformDataTable title="Preview" ariaLabel="preview" columns={columns} getRowId={row => row.id}
        preferenceKey="preview" loadPage={load} pageSize={pageSize} filterKey={filterKey}
        urlState={{ page: 7, sorting: [], onChange }} />
    </PanelPreviewContext.Provider>
  </PlatformProvider></I18nProvider>;
  const view = render(fixture(100, 'original'));
  await screen.findByText('preview-page-0');
  const pages = () => load.mock.calls.map(([query]) => query.page);
  expect(pages()).toEqual([6, 0]);

  load.mockClear();
  view.rerender(fixture(10, 'original'));
  await waitFor(() => expect(pages().at(-1)).toBe(0));
  expect.soft(pages()).toEqual([6, 0]);

  load.mockClear();
  load.mockImplementation(async query => ok('new-page-', query.page, 100));
  view.rerender(fixture(10, 'new filter'));
  await waitFor(() => expect(load).toHaveBeenCalled());
  expect(pages()).toEqual([6]);
  expect(onChange).not.toHaveBeenCalled();
});

it.each(['publish', 'prune'])('keeps preview pages from changing the normal cache (%s)', async operation => {
  const adapter = testAdapter({ session: () => session });
  const current = vi.fn<TableLoadPage<Row>>(async () => ok('live', 1));
  const preview = vi.fn<TableLoadPage<Row>>(async () => ok('preview', 1));
  const filterKey = operation === 'publish' ? 'preview-filters' : '';
  const fixture = (mode: 'live' | 'preview' | 'again') => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    {mode === 'preview' ? <PanelPreviewContext.Provider value>
      <PlatformDataTable key="preview" title="Preview" ariaLabel="preview" columns={columns} getRowId={row => row.id}
        preferenceKey="preview" loadPage={preview} cacheKey="shared-preview" filterKey={filterKey}
        {...(operation === 'prune' ? { refreshOn: [{ id: 'preview-endpoint' }] } : {})} />
    </PanelPreviewContext.Provider> : <>
      <PlatformDataTable key={mode} title="Live" ariaLabel="live" columns={columns} getRowId={row => row.id}
        preferenceKey="live" loadPage={current} cacheKey="shared-preview" {...(mode === 'again' ? { filterKey } : {})} />
      {mode === 'again' && <PlatformDataTable key="live-again" title="Reopened" ariaLabel="reopened" columns={columns} getRowId={row => row.id}
        preferenceKey="live" loadPage={current} cacheKey="shared-preview" />}
    </>}
  </PlatformProvider></I18nProvider>;
  const view = render(fixture('live'));
  await screen.findByText('live1');
  view.rerender(fixture('preview'));
  await screen.findByText('preview1');
  view.rerender(fixture('again'));
  if (operation === 'prune') {
    expect(within(screen.getByRole('table', { name: 'reopened' })).queryByText('live1')).toBeInTheDocument();
  } else {
    expect(within(screen.getByRole('table', { name: 'live' })).queryByText('preview1')).toBeNull();
    expect(current).toHaveBeenCalledTimes(2);
  }
});
