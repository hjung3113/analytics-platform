import { useState } from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId, type MenuViewDraft, type SavedViewSupport, type TableViewState } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, usePlatform, useSavedViewSupport, useUnsavedGuard } from '../../index';
import { PaneScreenProvider, useLeaveRequest, useSavedViewTableState, useSavedViews, type LeaveRequest, type PaneScreen, type SavedViews } from '../../host';
import { createFakeSavedViewStore, noContext, testAdapter, testSavedView, testSpace } from '../../testing';

const support: SavedViewSupport = { menuId: 'home', menuSchemaVersion: 1, contextKeys: [], pageKeys: ['filter'] };
const registry = createRegistry({ spaces: [testSpace()], groups: [{ id: groupId('g'), label: { ko: 'G', en: 'G' }, icon: House, space: spaceId('mars') }], menus: [{ id: 'home', group: groupId('g'), primary: true, path: '/', icon: House, label: { ko: 'H', en: 'H' }, description: { ko: '', en: '' }, permission: 'platform:view', requiresScope: false, context: { ...noContext, time: 'apply' }, savedViews: 'screen', query: { mode: 'apply' }, pageType: 'analysis', pageKeys: ['filter'], features: { export: false, savedView: true, annotate: false, compare: false, board: true } }] });
const grouped: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:a', label: 'A', members: ['a'] }] } };
const row = (id: string, extra: Partial<MenuViewDraft> = {}) => testSavedView({ id, kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, context: {}, page: [], chartOptions: {}, layout: null, panels: null, ...extra });
let views: SavedViews; let setValue: (value: TableViewState) => void;
let setMounted: (on: boolean) => void; let setDirty: (on: boolean) => void; let request: LeaveRequest | null;
const applied = vi.fn(); const paneApplied = vi.fn();
function Table({ value }: { value: TableViewState }) { useSavedViewTableState('raw', { value, basis: '[]', apply: next => { applied(next); setValue(next); } }); return null; }
function PaneTable() { useSavedViewTableState('raw', { value: { groups: { basis: 'pane', items: [] } }, apply: paneApplied }); return null; }
function Probe() {
  const [value, update] = useState(grouped); setValue = update;
  const [mounted, mount] = useState(true); setMounted = mount;
  const [dirty, updateDirty] = useState(false); setDirty = updateDirty; useUnsavedGuard(dirty, { leaves: 'address' });
  useSavedViewSupport(support); views = useSavedViews(); request = useLeaveRequest();
  return <>{mounted && <Table value={value} />}<PaneScreenProvider paneId="board.1" screen={{ menuId: 'home', params: {}, query: '' }} onChange={() => {}} onLeave={() => {}}><PaneTable /></PaneScreenProvider></>;
}
async function mount(rows = [row('old'), row('clear', { tables: { raw: {} } }), row('group', { tables: { raw: grouped, hidden: {} } })], defaults?: Record<string, string>, url = '/') {
  window.history.replaceState(null, '', url);
  const store = createFakeSavedViewStore(rows, defaults);
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter()} savedViews={store}><Probe /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(views.status).toBe('ready'));
  return store;
}
beforeEach(() => { window.sessionStorage.clear(); applied.mockClear(); paneApplied.mockClear(); });
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });
it('collects every main-screen table, excludes the pane, and preserves hidden entries on both save paths', async () => {
  const store = await mount();
  await act(async () => { await views.select('group'); });
  expect(applied).toHaveBeenCalledWith(grouped); expect(paneApplied).not.toHaveBeenCalled();
  act(() => setValue({})); expect(views.state.modified).toBe(true);
  await act(async () => { await views.saveToSelected(); });
  expect(await store.get('group')).toMatchObject({ view: { tables: { raw: {}, hidden: {} } } });
  expect(views.state.modified).toBe(false);
  await act(async () => { expect(await views.saveAs({ kind: 'menu-view', name: 'Copy' })).toMatchObject({ ok: true, value: { view: { tables: { raw: {}, hidden: {} } } } }); });
});
it('old views leave groups untouched and unmodified; explicit {} clears; remount does not replay', async () => {
  await mount();
  await act(async () => { await views.select('old'); });
  expect(applied).not.toHaveBeenCalled(); expect(views.state.modified).toBe(false);
  await act(async () => { await views.select('clear'); });
  expect(applied).toHaveBeenCalledExactlyOnceWith({});
  act(() => setValue(grouped)); expect(views.state.modified).toBe(true);
  act(() => setMounted(false)); act(() => setMounted(true));
  expect(applied).toHaveBeenCalledOnce(); expect(views.state.modified).toBe(true);
});
it('applies a late table once and retires pending entries on clearSelection', async () => {
  await mount(); act(() => setMounted(false));
  await act(async () => { await views.select('clear'); });
  expect(applied).not.toHaveBeenCalled();
  act(() => setMounted(true)); expect(applied).toHaveBeenCalledOnce();
  act(() => setMounted(false));
  await act(async () => { await views.select('group'); });
  act(() => views.clearSelection()); act(() => setMounted(true));
  expect(applied).toHaveBeenCalledOnce();
});
it('does not apply or compare a mismatched basis', async () => {
  await mount([row('stale', { tables: { raw: { groups: { basis: 'stale', items: [] } } } })]);
  await act(async () => { await views.select('stale'); });
  expect(applied).not.toHaveBeenCalled(); expect(views.state.modified).toBe(false);
});
it.each(['cancel', 'confirm'] as const)('a held navigation writes only on confirm: %s', async decision => {
  await mount([row('move', { page: [['filter', 'x']], tables: { raw: {} } })]);
  act(() => setDirty(true));
  await act(async () => { expect(await views.select('move')).toEqual({ ok: false, reason: 'held' }); });
  expect(applied).not.toHaveBeenCalled();
  act(() => request![decision]());
  if (decision === 'confirm') await waitFor(() => expect(applied).toHaveBeenCalledOnce());
  else expect(applied).not.toHaveBeenCalled();
});
it('a default yielding to an explicit address never writes tables', async () => {
  await mount([row('default', { tables: { raw: {} } })], { 'u1:home': 'default' }, '/?filter=explicit');
  await act(async () => {}); expect(applied).not.toHaveBeenCalled();
});

it.each([false, true])('retries a page-dependent basis after navigation (remount=%s)', async remount => {
  function DestinationTable({ basis }: { basis: string }) {
    const [value, update] = useState<TableViewState>({});
    useSavedViewTableState('raw', { value, basis, apply: next => { applied(next); update(next); } });
    return null;
  }
  function Destination() {
    const host = usePlatform();
    useSavedViewSupport(support); views = useSavedViews();
    const basis = host.page.some(([key, value]) => key === 'filter' && value === 'B') ? 'B' : 'A';
    return <DestinationTable key={remount ? basis : 'stable'} basis={basis} />;
  }
  const next = { groups: { basis: 'B', items: [] } };
  const store = createFakeSavedViewStore([row('move', { page: [['filter', 'B']], tables: { raw: next } })]);
  window.history.replaceState(null, '', '/');
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter()} savedViews={store}><Destination /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('move'); });
  await waitFor(() => expect(applied).toHaveBeenCalledExactlyOnceWith(next));
  expect(views.state.modified).toBe(false);
});

it('captures and restores table column groups when support is declared only in the manifest (even without autoApplyDefault)', async () => {
  const manifestOnly = createRegistry({
    spaces: [testSpace()],
    groups: [{ id: groupId('g'), label: { ko: 'G', en: 'G' }, icon: House, space: spaceId('mars') }],
    menus: [{
      id: 'home', group: groupId('g'), primary: true, path: '/', icon: House,
      label: { ko: 'H', en: 'H' }, description: { ko: '', en: '' },
      permission: 'platform:view', requiresScope: false,
      context: { ...noContext, time: 'apply' }, query: { mode: 'apply' },
      pageType: 'analysis', pageKeys: ['filter'],
      features: { export: false, savedView: true, annotate: false, compare: false, board: true },
      savedViewSupport: support,
    }],
  });
  function ManifestOnlyProbe() {
    const [value, update] = useState(grouped);
    setValue = update;
    views = useSavedViews();
    return <Table value={value} />;
  }
  window.history.replaceState(null, '', '/');
  const store = createFakeSavedViewStore([]);
  render(<I18nProvider><PlatformProvider registry={manifestOnly} adapter={testAdapter()} savedViews={store}><ManifestOnlyProbe /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(views.status).toBe('ready'));
  expect(views.support).toEqual(support);
  let savedId = '';
  await act(async () => {
    const result = await views.saveAs({ kind: 'menu-view', name: 'Manifest only' });
    expect(result).toMatchObject({ ok: true, value: { view: { tables: { raw: grouped } } } });
    if (result.ok) savedId = result.value.view.id;
  });
  act(() => setValue({}));
  expect(views.state.modified).toBe(true);
  await act(async () => { await views.select(savedId); });
  expect(applied).toHaveBeenCalledWith(grouped);
  expect(views.state.modified).toBe(false);
});

describe('a board pane beside a main screen of the same menu and Scope (#4584)', () => {
  const paneKey = (id: string) => `platform:saved-view:pane-selected:${JSON.stringify(['u1', 'home', id])}`;
  const panes = new Map<string, { views: SavedViews; filter: string | null }>();
  const paneTable = vi.fn(); const proposed = vi.fn();
  function PaneBody({ id }: { id: string }) {
    useSavedViewSupport(support);
    panes.set(id, { views: useSavedViews(), filter: usePlatform().pageParam('filter') });
    useSavedViewTableState('raw', { value: {}, basis: '[]', apply: paneTable });
    return null;
  }
  function Pane({ id }: { id: string }) {
    const [screen, setScreen] = useState<PaneScreen>({ menuId: 'home', params: {}, query: '' });
    return <PaneScreenProvider paneId={id} screen={screen} onLeave={() => {}} onChange={(next, how) => { proposed(id, next.query, how); setScreen(next); }}><PaneBody id={id} /></PaneScreenProvider>;
  }
  function Screens() {
    const [value, update] = useState(grouped); setValue = update;
    useSavedViewSupport(support); views = useSavedViews();
    return <><Table value={value} /><Pane id="p1" /><Pane id="p2" /></>;
  }
  const pane = (id: string) => panes.get(id)!;
  async function mountPanes() {
    panes.clear(); paneTable.mockClear(); proposed.mockClear();
    const store = createFakeSavedViewStore([row('move', { page: [['filter', 'x']], tables: { raw: {} } }), row('stay', { tables: { raw: {} } })]);
    render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter()} savedViews={store}><Screens /></PlatformProvider></I18nProvider>);
    await waitFor(() => expect([views, pane('p1').views, pane('p2').views].map(v => v.status)).toEqual(['ready', 'ready', 'ready']));
    return store;
  }

  it.each([
    { view: 'move', filter: 'x', proposals: [['p1', '?v=1&filter=x', 'push']] },
    { view: 'stay', filter: null, proposals: [] },
  ])('a pick ($view) moves and is remembered in that pane alone, and reaches no table', async ({ view, filter, proposals }) => {
    await mountPanes();
    await act(async () => { expect(await pane('p1').views.select(view)).toMatchObject({ ok: true }); });
    expect(proposed.mock.calls).toEqual(proposals);
    expect(pane('p1').filter).toBe(filter);
    expect(pane('p1').views.selected?.view.id).toBe(view);
    expect(pane('p1').views.state.modified).toBe(false);
    expect(window.sessionStorage.getItem(paneKey('p1'))).toBe(view);
    expect(pane('p2').filter).toBeNull();
    expect(pane('p2').views.selected).toBeNull();
    expect(window.sessionStorage.getItem(paneKey('p2'))).toBeNull();
    expect(views.selected).toBeNull();
    expect(window.location.search).toBe('');
    // Tables of board panes take no part in saved views (ADR-0168), and the main screen's table is not the pane's to change.
    expect(paneTable).not.toHaveBeenCalled();
    expect(applied).not.toHaveBeenCalled();
  });

  it('a view saved in a pane carries no table state of the main screen', async () => {
    await mountPanes();
    await act(async () => {
      const saved = await pane('p1').views.saveAs({ kind: 'menu-view', name: 'Pane' });
      expect(saved.ok && saved.value.view.kind === 'menu-view' && saved.value.view.tables).toEqual({});
    });
  });

  it('a pick on the main screen applies its table once and leaves both panes', async () => {
    await mountPanes();
    await act(async () => { await views.select('move'); });
    expect(applied).toHaveBeenCalledExactlyOnceWith({});
    expect(window.location.search).toBe('?v=1&filter=x');
    expect(proposed).not.toHaveBeenCalled();
    for (const id of ['p1', 'p2']) expect(pane(id).views.selected).toBeNull();
  });
});

it('leaves a table that is not ready out of every save: a stored entry stays, a missing one stays missing (#4592)', async () => {
  let setReady!: (ready: boolean) => void;
  function LoadingTable() {
    const [ready, update] = useState(false); setReady = update;
    useSavedViewTableState('loading', { value: {}, basis: '[]', ready, apply: applied });
    return null;
  }
  function Screen() { useSavedViewSupport(support); views = useSavedViews(); return <LoadingTable />; }
  const store = createFakeSavedViewStore([row('group', { tables: { loading: grouped } }), row('old')]);
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter()} savedViews={store}><Screen /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(views.status).toBe('ready'));
  const tablesOf = (id: string) => { const view = store.rows.get(id); return view?.kind === 'menu-view' ? view.tables ?? {} : undefined; };
  await act(async () => { await views.select('old'); });
  await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: true }); });
  expect(tablesOf('old')).toEqual({});
  await act(async () => { await views.select('group'); });
  await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: true }); });
  expect(tablesOf('group')).toEqual({ loading: grouped });
  const start = views.startSave();
  act(() => setReady(true));
  await act(async () => { expect(await start.saveAs({ kind: 'menu-view', name: 'Copy' })).toMatchObject({ ok: true, value: { view: { tables: { loading: grouped } } } }); });
  // Ready now, so what it shows is its value.
  await act(async () => { await views.select('group'); });
  await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: true }); });
  expect(tablesOf('group')).toEqual({ loading: {} });
});

it('stores a loading table the user edited until another menu view opens, whose own entry then stays (#4592)', async () => {
  let setTable!: (table: { value: TableViewState; edit?: object }) => void;
  function EditedTable() {
    const [{ value, edit }, update] = useState<{ value: TableViewState; edit?: object }>({ value: {} }); setTable = update;
    useSavedViewTableState('loading', { value, edit, basis: '[]', ready: false, apply: applied });
    return null;
  }
  function Screen() { useSavedViewSupport(support); views = useSavedViews(); return <EditedTable />; }
  const other: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:b', label: 'B', members: ['b'] }] } };
  const store = createFakeSavedViewStore([row('A', { tables: { loading: grouped } }), row('B', { tables: { loading: grouped } }), testSavedView({ id: 'set', kind: 'condition-set', context: {} })]);
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter()} savedViews={store}><Screen /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(views.status).toBe('ready'));
  const tablesOf = (id: string) => { const view = store.rows.get(id); return view?.kind === 'menu-view' ? view.tables : undefined; };
  const open = async (id: string) => { await act(async () => { expect(await views.select(id)).toMatchObject({ ok: true }); }); };
  const overwrite = async () => { await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: true }); }); };
  await open('A');
  act(() => setTable({ value: other, edit: {} }));
  await overwrite();
  expect(tablesOf('A')).toEqual({ loading: other });
  // A condition set hands the table nothing, so the edit still stands.
  await open('set');
  await act(async () => { expect(await views.saveAs({ kind: 'menu-view', name: 'Copy' })).toMatchObject({ ok: true, value: { view: { tables: { loading: other } } } }); });
  await open('B');
  await overwrite();
  expect(tablesOf('B')).toEqual({ loading: grouped });
  // An edit made after B opened is B's.
  act(() => setTable({ value: {}, edit: {} }));
  await overwrite();
  expect(tablesOf('B')).toEqual({ loading: {} });
});

it('stores the later edit of two loading tables of one key, whichever mounted first (#4592)', async () => {
  const edits: ((label: string) => void)[] = [];
  const labelled = (label: string): TableViewState => ({ groups: { basis: '[]', items: [{ id: 'u:a', label, members: ['a'] }] } });
  function LoadingTable({ index }: { index: number }) {
    const [{ value, edit }, update] = useState<{ value: TableViewState; edit?: object }>({ value: {} });
    edits[index] = label => update({ value: labelled(label), edit: {} });
    useSavedViewTableState('loading', { value, edit, basis: '[]', ready: false, apply: applied });
    return null;
  }
  function Screen() { useSavedViewSupport(support); views = useSavedViews(); return <><LoadingTable index={0} /><LoadingTable index={1} /></>; }
  const store = createFakeSavedViewStore([row('A', { tables: { loading: grouped } })]);
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter()} savedViews={store}><Screen /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('A'); });
  for (const [index, label] of [[1, 'second'], [0, 'first'], [1, 'second again']] as const) {
    act(() => edits[index]!(label));
    await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: true }); });
    expect(store.rows.get('A')).toMatchObject({ tables: { loading: labelled(label) } });
  }
  expect(applied).not.toHaveBeenCalled();
});
