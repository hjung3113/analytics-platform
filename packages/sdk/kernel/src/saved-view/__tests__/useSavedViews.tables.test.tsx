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
let views: SavedViews; let setPersonal: (value: TableViewState) => void; let editTable: (value: TableViewState) => void;
let shownValue: TableViewState = {}; let paneShown: TableViewState = {};
let setMounted: (on: boolean) => void; let setDirty: (on: boolean) => void; let request: LeaveRequest | null;
function Table({ personal }: { personal: TableViewState }) {
  const state = useSavedViewTableState('raw', { personal, basis: '[]' });
  shownValue = state.shown;
  editTable = value => { if (!state.edit(value)) setPersonal(value); };
  return null;
}
function PaneTable() {
  const state = useSavedViewTableState('raw', { personal: { groups: { basis: 'pane', items: [] } } });
  paneShown = state.shown;
  return null;
}
function Probe() {
  const [personal, update] = useState(grouped); setPersonal = update;
  const [mounted, mount] = useState(true); setMounted = mount;
  const [dirty, updateDirty] = useState(false); setDirty = updateDirty; useUnsavedGuard(dirty, { leaves: 'address' });
  useSavedViewSupport(support); views = useSavedViews(); request = useLeaveRequest();
  return <>{mounted && <Table personal={personal} />}<PaneScreenProvider paneId="board.1" screen={{ menuId: 'home', params: {}, query: '' }} onChange={() => {}} onLeave={() => {}}><PaneTable /></PaneScreenProvider></>;
}
async function mount(rows = [row('old'), row('clear', { tables: { raw: {} } }), row('group', { tables: { raw: grouped, hidden: {} } })], defaults?: Record<string, string>, url = '/') {
  window.history.replaceState(null, '', url);
  const store = createFakeSavedViewStore(rows, defaults);
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter()} savedViews={store}><Probe /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(views.status).toBe('ready'));
  return store;
}
beforeEach(() => { window.sessionStorage.clear(); shownValue = {}; paneShown = {}; });
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });
it('collects every main-screen table, excludes the pane, and preserves hidden entries on both save paths', async () => {
  const store = await mount();
  await act(async () => { await views.select('group'); });
  expect(shownValue).toEqual(grouped); expect(paneShown).toEqual({ groups: { basis: 'pane', items: [] } });
  act(() => editTable({})); expect(views.state.modified).toBe(true);
  await act(async () => { await views.saveToSelected(); });
  expect(await store.get('group')).toMatchObject({ view: { tables: { raw: {}, hidden: {} } } });
  expect(views.state.modified).toBe(false);
  await act(async () => { expect(await views.saveAs({ kind: 'menu-view', name: 'Copy' })).toMatchObject({ ok: true, value: { view: { tables: { raw: {}, hidden: {} } } } }); });
});
it('old views leave groups untouched and unmodified; explicit {} clears; remount preserves edits', async () => {
  await mount();
  await act(async () => { await views.select('old'); });
  expect(shownValue).toEqual(grouped); expect(views.state.modified).toBe(false);
  await act(async () => { await views.select('clear'); });
  expect(shownValue).toEqual({});
  act(() => editTable(grouped)); expect(views.state.modified).toBe(true);
  act(() => setMounted(false)); act(() => setMounted(true));
  expect(shownValue).toEqual(grouped); expect(views.state.modified).toBe(true);
});
it('derives groups for a late table and returns to personal on clearSelection', async () => {
  await mount(); act(() => setMounted(false));
  await act(async () => { await views.select('clear'); });
  act(() => setMounted(true)); expect(shownValue).toEqual({});
  act(() => setMounted(false));
  await act(async () => { await views.select('group'); });
  act(() => views.clearSelection()); act(() => setMounted(true));
  expect(shownValue).toEqual(grouped);
});
it('does not apply or compare a mismatched basis', async () => {
  await mount([row('stale', { tables: { raw: { groups: { basis: 'stale', items: [] } } } })]);
  await act(async () => { await views.select('stale'); });
  expect(shownValue).toEqual(grouped); expect(views.state.modified).toBe(false);
});
it.each(['cancel', 'confirm'] as const)('a held navigation opens only on confirm: %s', async decision => {
  await mount([row('move', { page: [['filter', 'x']], tables: { raw: {} } })]);
  act(() => setDirty(true));
  await act(async () => { expect(await views.select('move')).toEqual({ ok: false, reason: 'held' }); });
  expect(shownValue).toEqual(grouped);
  act(() => request![decision]());
  if (decision === 'confirm') await waitFor(() => expect(shownValue).toEqual({}));
  else expect(shownValue).toEqual(grouped);
});
it('a default yielding to an explicit address never opens tables', async () => {
  await mount([row('default', { tables: { raw: {} } })], { 'u1:home': 'default' }, '/?filter=explicit');
  await act(async () => {}); expect(shownValue).toEqual(grouped);
});

it.each([false, true])('derives a page-dependent basis after navigation (remount=%s)', async remount => {
  let destShown: TableViewState = {};
  function DestinationTable({ basis }: { basis: string }) {
    destShown = useSavedViewTableState('raw', { personal: {}, basis }).shown;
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
  await waitFor(() => expect(destShown).toEqual(next));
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
    const [personal, update] = useState(grouped);
    setPersonal = update;
    views = useSavedViews();
    return <Table personal={personal} />;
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
  act(() => editTable({}));
  expect(views.state.modified).toBe(true);
  await act(async () => { await views.select(savedId); });
  expect(shownValue).toEqual(grouped);
  expect(views.state.modified).toBe(false);
});

describe('a board pane beside a main screen of the same menu and Scope (#4584)', () => {
  const paneKey = (id: string) => `platform:saved-view:pane-selected:${JSON.stringify(['u1', 'home', id])}`;
  const panes = new Map<string, { views: SavedViews; filter: string | null }>();
  const proposed = vi.fn();
  const paneShownById = new Map<string, TableViewState>();
  function PaneBody({ id }: { id: string }) {
    useSavedViewSupport(support);
    panes.set(id, { views: useSavedViews(), filter: usePlatform().pageParam('filter') });
    paneShownById.set(id, useSavedViewTableState('raw', { personal: {}, basis: '[]' }).shown);
    return null;
  }
  function Pane({ id }: { id: string }) {
    const [screen, setScreen] = useState<PaneScreen>({ menuId: 'home', params: {}, query: '' });
    return <PaneScreenProvider paneId={id} screen={screen} onLeave={() => {}} onChange={(next, how) => { proposed(id, next.query, how); setScreen(next); }}><PaneBody id={id} /></PaneScreenProvider>;
  }
  function Screens() {
    const [personal, update] = useState(grouped); setPersonal = update;
    useSavedViewSupport(support); views = useSavedViews();
    return <><Table personal={personal} /><Pane id="p1" /><Pane id="p2" /></>;
  }
  const pane = (id: string) => panes.get(id)!;
  async function mountPanes() {
    panes.clear(); paneShownById.clear(); proposed.mockClear();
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
    expect(paneShownById.get('p1')).toEqual({});
    expect(shownValue).toEqual(grouped);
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
    expect(shownValue).toEqual({});
    expect(window.location.search).toBe('?v=1&filter=x');
    expect(proposed).not.toHaveBeenCalled();
    for (const id of ['p1', 'p2']) expect(pane(id).views.selected).toBeNull();
  });
});

it('leaves a table that is not ready out of every save: a stored entry stays, a missing one stays missing (#4592)', async () => {
  let setReady!: (ready: boolean) => void;
  function LoadingTable() {
    const [ready, update] = useState(false); setReady = update;
    useSavedViewTableState('loading', { personal: {}, basis: '[]', personalReady: ready });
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
  // Ready now; the open view's source still holds `grouped`.
  await act(async () => { await views.select('group'); });
  await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: true }); });
  expect(tablesOf('group')).toEqual({ loading: grouped });
});

it('stores a loading table the user edited until another menu view opens, whose own entry then stays (#4592)', async () => {
  let editLoading!: (value: TableViewState) => void;
  function EditedTable() {
    const [{ value, edit }, update] = useState<{ value: TableViewState; edit?: object }>({ value: {} });
    const state = useSavedViewTableState('loading', { personal: value, personalEdit: edit, basis: '[]', personalReady: false });
    editLoading = next => { if (!state.edit(next)) update({ value: next, edit: {} }); };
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
  act(() => editLoading(other));
  await overwrite();
  expect(tablesOf('A')).toEqual({ loading: other });
  // A condition set returns to P; editing in P writes personal state, then opening B shows B's groups.
  await open('set');
  act(() => editLoading(other));
  await act(async () => { expect(await views.saveAs({ kind: 'menu-view', name: 'Copy' })).toMatchObject({ ok: true, value: { view: { tables: { loading: other } } } }); });
  await open('B');
  await overwrite();
  expect(tablesOf('B')).toEqual({ loading: grouped });
  // An edit made after B opened is B's.
  act(() => editLoading({}));
  await overwrite();
  expect(tablesOf('B')).toEqual({ loading: {} });
});

it('stores the later edit of two loading tables of one key, whichever mounted first (#4592)', async () => {
  const edits: ((label: string) => void)[] = [];
  const labelled = (label: string): TableViewState => ({ groups: { basis: '[]', items: [{ id: 'u:a', label, members: ['a'] }] } });
  function LoadingTable({ index }: { index: number }) {
    const [{ value, edit }, update] = useState<{ value: TableViewState; edit?: object }>({ value: {} });
    const state = useSavedViewTableState('loading', { personal: value, personalEdit: edit, basis: '[]', personalReady: false });
    edits[index] = label => { if (!state.edit(labelled(label))) update({ value: labelled(label), edit: {} }); };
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
});

it('O1: a held pick overtaken by another address leaves the old opening and its groups untouched', async () => {
  const otherGroups: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:b', label: 'Other', members: ['b'] }] } };
  await mount([
    row('first', { tables: { raw: grouped } }),
    row('second', { page: [['filter', 'x']], tables: { raw: otherGroups } }),
  ]);
  act(() => setPersonal({}));
  await act(async () => { await views.select('first'); });
  expect(shownValue).toEqual(grouped);
  act(() => setDirty(true));
  await act(async () => { expect(await views.select('second')).toEqual({ ok: false, reason: 'held' }); });
  expect(shownValue).toEqual(grouped);
  // Confirm releases the guard (running `write`), then another address overtakes before `second` is observed.
  act(() => {
    request!.confirm();
    window.history.replaceState(null, '', '/');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await waitFor(() => expect(window.location.search).toBe(''));
  expect(shownValue).toEqual(grouped);
  expect(views.selected?.view.id).toBe('first');
});

it('O5: another table key unmounted during an overwrite over a newer copy shows the newer copy when mounted later', async () => {
  const t1v1: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:1', label: 'T1-V1', members: ['a'] }] } };
  const t1edit: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:1', label: 'T1-Edit', members: ['a'] }] } };
  const t2v1: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:2', label: 'T2-V1', members: ['b'] }] } };
  const t2v2: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:2', label: 'T2-V2', members: ['b'] }] } };
  let showT2!: (on: boolean) => void;
  let t2Shown: TableViewState = {};
  function SecondTable() {
    t2Shown = useSavedViewTableState('second', { personal: {}, basis: '[]' }).shown;
    return null;
  }
  function TwoTableProbe() {
    const [personal, update] = useState(grouped); setPersonal = update;
    const [t2On, setT2On] = useState(false); showT2 = setT2On;
    useSavedViewSupport(support); views = useSavedViews();
    return <><Table personal={personal} />{t2On && <SecondTable />}</>;
  }
  const store = createFakeSavedViewStore([row('v', { tables: { raw: t1v1, second: t2v1 } })]);
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter()} savedViews={store}><TwoTableProbe /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('v'); });
  // Colleague saves v2 with updated `second` while `second` is unmounted here.
  store.rows.set('v', { ...row('v', { tables: { raw: t1v1, second: t2v2 } }), version: 2 });
  act(() => editTable(t1edit));
  act(() => views.refresh());
  await waitFor(() => expect(views.selected?.view.version).toBe(2));
  const over = views.startSave().overwrite();
  expect(over.loss?.newerCopy?.version).toBe(2);
  await act(async () => { expect(await over.save({ confirmedVersion: 2 })).toMatchObject({ ok: true }); });
  // Mounting `second` now derives `t2v2` from the updated opening source.
  act(() => showT2(true));
  expect(t2Shown).toEqual(t2v2);
});

it('O5: an edit made while an overwrite runs stays visible and stays modified after the answer', async () => {
  const g1: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:1', label: 'G1', members: ['a'] }] } };
  const g2: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:2', label: 'G2', members: ['a'] }] } };
  const store = await mount([row('v', { tables: { raw: grouped } })]);
  await act(async () => { await views.select('v'); });
  act(() => editTable(g1));
  let release!: () => void;
  const origUpdate = store.update.bind(store);
  store.update = async (...args) => {
    await new Promise<void>(resolve => { release = resolve; });
    return origUpdate(...args);
  };
  let saving!: Promise<unknown>;
  act(() => { saving = views.saveToSelected(); });
  await waitFor(() => expect(release).toBeDefined());
  // Edit to G2 while overwrite of G1 is in flight.
  act(() => editTable(g2));
  expect(shownValue).toEqual(g2);
  await act(async () => { release(); await saving; });
  expect(shownValue).toEqual(g2);
  expect(views.state.modified).toBe(true);
});

it('O7: replay of save as new with a newer copy takes the returned view tables as source', async () => {
  const returnedGroups: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:r', label: 'Returned', members: ['a'] }] } };
  const store = await mount([]);
  const origSave = store.save.bind(store);
  let calls = 0;
  store.save = async (draft, opts) => {
    calls += 1;
    if (calls === 1) return { ok: false, reason: 'unavailable' };
    const created = await origSave(draft, opts);
    if (!created.ok || created.value.view.kind !== 'menu-view') return created;
    const newer = { ...created.value.view, version: 2, tables: { raw: returnedGroups } };
    store.rows.set(newer.id, newer);
    return { ok: true, value: { ...created.value, view: newer } };
  };
  const start = views.startSave();
  await act(async () => { expect(await start.saveAs({ kind: 'menu-view', name: 'New' })).toMatchObject({ ok: false, code: 'save-unknown' }); });
  await act(async () => { expect(await start.saveAs({ kind: 'menu-view', name: 'New' })).toMatchObject({ ok: true }); });
  expect(shownValue).toEqual(returnedGroups);
  expect(views.state.modified).toBe(false);
});

it('O2: a reload at the kept address shows the groups of the newly read copy', async () => {
  const store = await mount([row('v', { page: [['filter', 'a']], tables: { raw: grouped } })]);
  await act(async () => { await views.select('v'); });
  expect(shownValue).toEqual(grouped);
  cleanup();
  // Reload at the kept address while the stored copy's tables updated on the server; matching selection keeps ID.
  window.history.replaceState(null, '', '/?v=1&filter=a');
  store.rows.set('v', { ...row('v', { page: [['filter', 'a']], tables: { raw: { groups: { basis: '[]', items: [{ id: 'u:n', label: 'Reloaded', members: ['a'] }] } } } }), version: 2 });
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter()} savedViews={store}><Probe /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(views.status).toBe('ready'));
  await waitFor(() => expect(shownValue).toEqual({ groups: { basis: '[]', items: [{ id: 'u:n', label: 'Reloaded', members: ['a'] }] } }));
});

it('O2: re-entry with changed conditions still opens the accepted ready row tables', async () => {
  const reloaded: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:n', label: 'Reloaded', members: ['a'] }] } };
  const store = createFakeSavedViewStore([row('v', { page: [['filter', 'a']], tables: { raw: grouped } })]);
  window.history.replaceState(null, '', '/?v=1&filter=a');
  const listeners = new Set<() => void>();
  let currentSession = testAdapter().session();
  const adapter = testAdapter({
    session: () => currentSession,
    subscribe: l => { listeners.add(l); return () => { listeners.delete(l); }; },
  });
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} savedViews={store}><Probe /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(views.status).toBe('ready'));
  await act(async () => { await views.select('v'); });
  expect(shownValue).toEqual(grouped);
  // Server row's conditions really change (filter=a -> filter=b) alongside its tables.
  store.rows.set('v', { ...row('v', { page: [['filter', 'b']], tables: { raw: reloaded } }), version: 2 });
  await act(async () => {
    currentSession = { ...currentSession };
    listeners.forEach(l => l());
  });
  await waitFor(() => expect(views.status).toBe('ready'));
  await waitFor(() => expect(shownValue).toEqual(reloaded));
  expect(views.selected?.view).toMatchObject({ kind: 'menu-view', page: [['filter', 'b']] });
  expect(views.state.modified).toBe(true);
});

it('C2: a late overwrite v2 answer after explicit revert to v3 leaves the newer opening on v3 and keeps edits on it', async () => {
  const g1: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:1', label: 'G1', members: ['a'] }] } };
  const g2: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:2', label: 'G2', members: ['a'] }] } };
  const g3: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:3', label: 'G3', members: ['a'] }] } };
  const store = await mount([row('v', { tables: { raw: g1 } })]);
  await act(async () => { await views.select('v'); });
  expect(shownValue).toEqual(g1);
  act(() => editTable(g2));

  // Delay the successful v2 overwrite response after the store commits it.
  let releaseV2!: () => void;
  const origUpdate = store.update.bind(store);
  store.update = async (id, patch, opts) => {
    const res = await origUpdate(id, patch, opts);
    await new Promise<void>(resolve => { releaseV2 = resolve; });
    return res;
  };
  let saving!: Promise<unknown>;
  act(() => { saving = views.saveToSelected(); });
  await waitFor(() => expect(releaseV2).toBeDefined());

  // Another window saves v3 with g3; user explicitly reverts to v3 while v2 response is still held.
  store.rows.set('v', { ...row('v', { tables: { raw: g3 } }), version: 3 });
  await act(async () => { expect(await views.revertToSaved()).toMatchObject({ ok: true }); });
  expect(shownValue).toEqual(g3);
  expect(views.state.modified).toBe(false);

  // User makes an edit equal to g2 on the new v3 opening; releasing the late v2 answer must not touch v3 or clear the edit.
  act(() => editTable(g2));
  expect(views.state.modified).toBe(true);
  await act(async () => { releaseV2(); await saving; });
  expect(shownValue).toEqual(g2);
  expect(views.state.modified).toBe(true);
  // Resetting edit or checking against source: revert shows g3, and source of the replacement opening stayed g3.
  act(() => editTable(g3));
  expect(views.state.modified).toBe(false);
});

describe('O8: failed, conflicting, unknown or cancelled saves leave the opening and edit unchanged', () => {
  const edited: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:e', label: 'Edited', members: ['a'] }] } };

  it('overwrite failed keeps opening, edit and modified state', async () => {
    const store = await mount([row('v', { tables: { raw: grouped } })]);
    await act(async () => { await views.select('v'); });
    act(() => editTable(edited));
    store.update = async () => ({ ok: false, reason: 'unavailable' });
    await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: false, reason: 'unavailable' }); });
    expect(shownValue).toEqual(edited);
    expect(views.state.modified).toBe(true);
  });

  it('overwrite in conflict keeps opening, edit and modified state', async () => {
    const store = await mount([row('v', { tables: { raw: grouped } })]);
    await act(async () => { await views.select('v'); });
    act(() => editTable(edited));
    store.rows.set('v', { ...row('v', { tables: { raw: grouped } }), version: 2 });
    await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: false, reason: 'conflict' }); });
    expect(shownValue).toEqual(edited);
    expect(views.state.modified).toBe(true);
  });

  it('save as new with unknown answer (before retry) keeps opening, edit and modified state', async () => {
    const store = await mount([row('v', { tables: { raw: grouped } })]);
    await act(async () => { await views.select('v'); });
    act(() => editTable(edited));
    store.save = async () => ({ ok: false, reason: 'unavailable' });
    const start = views.startSave();
    await act(async () => { expect(await start.saveAs({ kind: 'menu-view', name: 'New' })).toMatchObject({ ok: false, code: 'save-unknown' }); });
    expect(shownValue).toEqual(edited);
    expect(views.state.modified).toBe(true);
  });

  it('overwrite saved without a confirmed version is refused with conflict and keeps opening, edit and modified state', async () => {
    const store = await mount([row('v', { tables: { raw: grouped } })]);
    await act(async () => { await views.select('v'); });
    act(() => editTable(edited));
    store.rows.set('v', { ...row('v', { tables: { raw: {} } }), version: 2 });
    act(() => { views.refresh(); });
    await waitFor(() => expect(views.selected?.view.version).toBe(2));
    const over = views.startSave().overwrite();
    expect(over.loss?.newerCopy?.version).toBe(2);
    // User cancels at the question (does not confirm).
    await act(async () => { expect(await over.save()).toMatchObject({ ok: false, reason: 'conflict' }); });
    expect(shownValue).toEqual(edited);
    expect(views.state.modified).toBe(true);
  });
});

it('save as new from P takes over no unmounted entries of a selected stale-schema row that was never opened', async () => {
  const stale = testSavedView({
    id: 'stale-schema', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 99,
    context: {}, page: [], chartOptions: {}, layout: null, panels: null,
    tables: { hidden: { groups: { basis: 'old', items: [{ id: 'u:h', label: 'Hidden', members: ['h'] }] } } },
  });
  window.sessionStorage.setItem(`platform:saved-view:main-selected:v2:${JSON.stringify(['u1', 'home'])}`, 'stale-schema');
  await mount([stale]);
  expect(views.selected?.view.id).toBe('stale-schema');
  await act(async () => {
    const res = await views.saveAs({ kind: 'menu-view', name: 'FromP' });
    expect(res).toMatchObject({ ok: true, value: { view: { tables: { raw: grouped } } } });
    if (res.ok && res.value.view.kind === 'menu-view') {
      expect(res.value.view.tables).not.toHaveProperty('hidden');
    }
  });
});

it('seed effect detaches old-view seed from later personal preference changes', async () => {
  const personalA: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:a', label: 'PersonalA', members: ['a'] }] } };
  const personalB: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:b', label: 'PersonalB', members: ['b'] }] } };
  await mount([row('old')]);
  act(() => setPersonal(personalA));
  await act(async () => { await views.select('old'); });
  expect(shownValue).toEqual(personalA);
  // Changing personal preferences afterwards does not change the seeded opening.
  act(() => setPersonal(personalB));
  expect(shownValue).toEqual(personalA);
});

it('watchPanels cancels an in-flight pick when the user edits column groups of the current opening', async () => {
  const gEdit: TableViewState = { groups: { basis: '[]', items: [{ id: 'u:e', label: 'Edited', members: ['a'] }] } };
  const store = await mount([row('a', { tables: { raw: grouped } }), row('b', { tables: { raw: {} } })]);
  await act(async () => { await views.select('a'); });
  let releaseGet!: () => void;
  const origGet = store.get.bind(store);
  store.get = async id => {
    if (id === 'b') await new Promise<void>(resolve => { releaseGet = resolve; });
    return origGet(id);
  };
  let picking!: Promise<unknown>;
  act(() => { picking = views.select('b'); });
  await waitFor(() => expect(releaseGet).toBeDefined());
  act(() => editTable(gEdit));
  await act(async () => { releaseGet(); expect(await picking).toEqual({ ok: false, reason: 'cancelled' }); });
  expect(views.selected?.view.id).toBe('a');
  expect(shownValue).toEqual(gEdit);
});
