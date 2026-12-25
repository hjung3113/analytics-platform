import { useState } from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId, type MenuViewPanels, type SavedViewEntry, type SavedViewSupport, type TableViewState } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useSavedViewPanels, useSavedViewSupport } from '../../index';
import { useHostPlatform, useMainTab, useSavedViews, useSavedViewTableState, useTabKey, type SavedViews } from '../../host';
import { createFakeSavedViewStore, memoryStorage, noContext, testAdapter, testSavedView, testSession, testSpace } from '../../testing';

// Two live tabs of one menu (ADR-0190): each has its own open view (#4725).
const menu = (id: string, autoApplyDefault: boolean) => ({
  id, path: `/mars/${id}`, pageKeys: ['q'], group: groupId('g'), label: { ko: id, en: id }, description: { ko: '', en: '' }, icon: House,
  permission: 'platform:view' as const, requiresScope: false, context: { ...noContext, time: 'apply' as const }, savedViews: 'screen' as const,
  query: { mode: 'apply' as const, ...(autoApplyDefault && { autoApplyDefault }) }, pageType: 'analysis' as const,
  features: { export: false, savedView: true, annotate: false, compare: false, board: true },
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'plain' })],
  groups: [{ id: groupId('g'), label: { ko: 'G', en: 'G' }, icon: House, space: spaceId('mars') }],
  // The two ways a menu enters its default view: the selector's, and the screen's own.
  menus: [{ ...menu('plain', false), primary: true }, menu('entry', true), menu('other', false)],
});
const SUPPORTS = Object.fromEntries(['plain', 'entry', 'other'].map((menuId): [string, SavedViewSupport] => [menuId, { menuId, menuSchemaVersion: 1, contextKeys: [], pageKeys: ['q'] }]));
const session = testSession(['platform:view']);
const GROUPED: TableViewState = { groups: { basis: 'b', items: [{ id: 'u:1', label: 'One', members: ['m'] }] } };
const chart: MenuViewPanels = { version: 1, instances: [{ id: 'chart-1', source: { kind: 'declared', panel: 'trend' }, inputs: [], outputs: [] }] };

let views: SavedViews;
const listeners = new Set<() => void>();
/** The server renews the session: the same user, at another revision. */
const renew = () => move(() => { listeners.forEach(listener => listener()); });
let tabs: ReturnType<typeof useMainTab>;
let platform: ReturnType<typeof useHostPlatform>;
let shown: { panels: MenuViewPanels | null; make: (panels: MenuViewPanels | null) => void };
/** The person's own table settings outlive the screen, as the preferences do. */
let tableKept: TableViewState = {};
let tableReady = true;
/** A second table of the same screen, which only some rows have. */
let secondTable = false;
/** Holds the panels a view hands out until the test lets them reach the screen. */
let panelsWait = false, arrivePanels = () => {};
let secondKept: TableViewState = {};
const tableOpened = vi.fn();

/** A screen that holds its panels itself, as `useWorkspacePanels` does, so they go with it. */
function Page() {
  const [panels, make] = useState<MenuViewPanels | null>(null);
  const [table, setTable] = useState(tableKept);
  const [ready] = useState(() => tableReady);
  useSavedViewPanels({ value: panels, onOpen: outcome => { if (outcome === 'unreadable') return; arrivePanels = () => make(outcome); if (!panelsWait) arrivePanels(); } });
  useSavedViewTableState('rows', { value: table, ready, apply: value => { tableOpened(value); tableKept = value; setTable(value); } });
  shown = { panels, make };
  return secondTable ? <SecondTable /> : null;
}
function SecondTable() {
  const [table, setTable] = useState(secondKept);
  useSavedViewTableState('cells', { value: table, ready: true, apply: value => { secondKept = value; setTable(value); } });
  return null;
}
function Tabs() { tabs = useMainTab(); return null; }
/** The page can still be on its way while its tab is shown. */
let outlet = true, redraw = () => {};
/** The selector and the support stand above the outlet; a tab or a menu of its own is another screen in it. */
function Frame() {
  platform = useHostPlatform();
  views = useSavedViews();
  const tab = useTabKey();
  const menuId = platform.route!.menu.id;
  useSavedViewSupport(SUPPORTS[menuId]!);
  const [, again] = useState(0);
  redraw = () => again(n => n + 1);
  return outlet ? <Page key={JSON.stringify([tab, menuId])} /> : null;
}

const quiet = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise(done => setTimeout(done, 0)); });
const move = async (go: () => void) => { act(go); await quiet(); };
const open = (tab: string, address: string) => move(() => { tabs.open(tab, address); });
const show = (tab: string, address: string) => move(() => { tabs.activate(tab, address); });
const pick = async (id: string) => { await act(async () => { expect(await views.select(id)).toMatchObject({ ok: true }); }); await quiet(); };
/** What the person sees: the view named as open, its panels, and whether they are told apart. */
const screen = () => ({ view: views.selected?.view.id ?? null, panels: shown.panels?.instances.length ?? 0, modified: views.state.modified });
const OPEN = { view: 'chart', panels: 1, modified: false }, NONE = { view: null, panels: 0, modified: false }, NONE_OF_VIEW = { ...OPEN, panels: 0 };
const storedPanels = (store: ReturnType<typeof createFakeSavedViewStore>, id = 'chart') => { const view = store.rows.get(id)!; return view.kind === 'menu-view' ? view.panels?.instances.length ?? 0 : null; };

function draw(store: ReturnType<typeof createFakeSavedViewStore>, address?: string, mainTabs = true) {
  if (address) window.history.replaceState(null, '', address);
  return render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } })} registry={registry} savedViews={store} mainTabs={mainTabs}>{mainTabs && <Tabs />}<Frame /></PlatformProvider></I18nProvider>);
}
const view = (menuId: string, id = 'chart', q = '1', menuSchemaVersion = 1, more: { version?: number; panels?: MenuViewPanels } = {}) => testSavedView<'menu-view'>({
  id, name: id, kind: 'menu-view', menuId, menuSchemaVersion, context: {}, page: [['q', q]], chartOptions: {}, layout: null, panels: chart, tables: { rows: GROUPED }, ...more,
});
const TWO = '/mars/other?v=1';
const charts = (...ids: string[]): MenuViewPanels => ({ version: 1, instances: ids.map(id => ({ ...chart.instances[0]!, id })) });
const edit = (q: string) => move(() => { platform.setPage({ q }); });
const save = async () => { let result!: Awaited<ReturnType<SavedViews['saveToSelected']>>; await act(async () => { result = await views.saveToSelected(); }); await quiet(); return result.ok ? 'saved' : result.reason; };
const reload = async (store: ReturnType<typeof createFakeSavedViewStore>, address?: string) => { cleanup(); draw(store, address); await waitFor(() => expect(views.status).toBe('ready')); await quiet(); };
/** Holds the next write until the answer is given: it lands only then. */
function holdUpdate(store: ReturnType<typeof createFakeSavedViewStore>) {
  const { update } = store;
  let release = () => {};
  store.update = (...args) => new Promise(done => { release = () => { store.update = update; void update.apply(store, args).then(done); }; });
  return async () => { await act(async () => { release(); }); await quiet(); };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  sessionStorage.setItem(`platform:tab:${session.user.id}`, 'a');
  tableReady = true;
  tableKept = {};
  secondTable = false;
  panelsWait = false;
  secondKept = {};
  outlet = true;
  tableOpened.mockClear();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe.each(['plain', 'entry'])('two tabs of the menu «%s»', menuId => {
  const at = (q: string) => `/mars/${menuId}?v=1&q=${q}`;
  async function mount(rows = [view(menuId)]) {
    const store = createFakeSavedViewStore(rows);
    draw(store, at('1'));
    await waitFor(() => expect(views.status).toBe('ready'));
    act(() => { tabs.setSeveral(true); });
    await pick('chart');
    expect(screen()).toEqual(OPEN);
    return store;
  }

  it.each([['the same address, as a duplicated tab', '1'], ['another address, as «새 탭으로 열기»', '2']])('a second tab at %s has no view open and cannot save over it', async (_name, q) => {
    const store = await mount();
    await open('b', at(q));
    expect(screen()).toEqual(NONE);
    await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: false }); });
    expect([storedPanels(store), store.calls]).toEqual([1, []]);
  });

  it('coming back to the first tab opens its view with its panels, and a save there keeps them', async () => {
    const store = await mount();
    await open('b', at('2'));
    await show('a', at('1'));
    expect(screen()).toEqual(OPEN);
    await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: true }); });
    expect(storedPanels(store)).toBe(1);
  });

  it('Back and Forward between two tabs give each its own view', async () => {
    await mount([view(menuId), view(menuId, 'second', '2')]);
    await open('b', at('2'));
    await pick('second');
    const second = { ...OPEN, view: 'second' };
    expect(screen()).toEqual(second);
    await move(() => { window.history.back(); });
    expect(screen()).toEqual(OPEN);
    await move(() => { window.history.forward(); });
    expect(screen()).toEqual(second);
    // To clear it here says nothing about the other tab.
    act(() => { views.clearSelection(); });
    await show('a', at('1'));
    expect(screen()).toEqual(OPEN);
    await show('b', at('2'));
    expect(views.selected).toBeNull();
  });

  it('a reload keeps the view of each tab', async () => {
    const store = await mount();
    await open('b', at('1'));
    expect(screen()).toEqual(NONE);
    await reload(store);
    expect(screen()).toEqual(NONE);
    await show('a', at('1'));
    expect(screen()).toEqual(OPEN);
    await reload(store);
    expect(screen()).toEqual(OPEN);
    await show('b', at('1'));
    expect(screen()).toEqual(NONE);
  });

  it('a closed tab that is opened again has its view', async () => {
    await mount();
    await open('b', at('2'));
    act(() => { tabs.forget('a'); });
    await show('a', at('1'));
    expect(screen()).toEqual(OPEN);
  });

  it('a save, a new view and a pick that answer after the tab changed leave the new tab alone', async () => {
    const store = await mount([view(menuId), view(menuId, 'late')]);
    let answer = () => {};
    const held = <T extends object>(run: () => Promise<T>) => new Promise<T>(done => { answer = () => { void run().then(done); }; });
    const { save, update, get } = store;
    const pending: Record<string, () => Promise<unknown>> = {
      update: () => views.saveToSelected(), save: () => views.saveAs({ name: 'made', kind: 'menu-view' }), get: () => views.select('late'),
    };
    store.update = (...args) => held(() => update.apply(store, args));
    store.save = (...args) => held(() => save.apply(store, args));
    for (const [name, start] of Object.entries(pending)) {
      if (name === 'get') store.get = id => held(async () => (await get.call(store, id)) as SavedViewEntry);
      let done!: Promise<unknown>;
      act(() => { done = start(); });
      await quiet();
      await open(`to-${name}`, at('1'));
      await act(async () => { answer(); await done; });
      await quiet();
      expect([name, screen()]).toEqual([name, NONE]);
      store.get = get;
      await show('a', at('1'));
      expect([name, screen()]).toEqual([name, OPEN]);
    }
    expect([...store.rows.keys()].map(id => storedPanels(store, id))).toEqual([1, 1, 1]);
  });

  it('a save that lands late never lets another tab with the same view save its older charts over it', async () => {
    const store = await mount();
    await open('b', at('1'));
    await pick('chart');
    await show('a', at('1'));
    act(() => { shown.make(charts('chart-1', 'chart-2')); });
    const land = holdUpdate(store);
    act(() => { void views.saveToSelected(); });
    await show('b', at('1'));
    expect(screen()).toEqual(OPEN);
    await land();
    expect([storedPanels(store), screen()]).toEqual([2, { ...OPEN, modified: true }]);
    act(() => { shown.make(charts('chart-3')); });
    expect([await save(), storedPanels(store)]).toEqual(['conflict', 2]);
    await show('a', at('1'));
    expect(screen()).toEqual({ ...OPEN, panels: 2 });
  });

  it('a save that lands after its tab was left and shown again does not belong to the charts opened since', async () => {
    const store = await mount();
    act(() => { shown.make(charts('chart-1', 'chart-2')); });
    const land = holdUpdate(store);
    act(() => { void views.saveToSelected(); });
    await open('b', at('2'));
    await show('a', at('1'));
    await land();
    expect(screen()).toEqual({ ...OPEN, modified: true });
    expect([await save(), storedPanels(store)]).toEqual(['conflict', 2]);
    // The person was told, so the next press goes over what was read since (§21.2).
    expect([await save(), storedPanels(store)]).toEqual(['saved', 1]);
  });

  describe('a conflict lets only the tab that was told of it save over the newer copy, and only once it was read again', () => {
    /** Another window of the person saves over the view. */
    const theirs = (store: ReturnType<typeof createFakeSavedViewStore>, q = '2') => store.update('chart', { page: [['q', q]] }, { expectedVersion: 1 });
    const storedQ = (store: ReturnType<typeof createFakeSavedViewStore>) => { const row = store.rows.get('chart')!; return row.kind === 'menu-view' ? new URLSearchParams(row.page as [string, string][]).get('q') : null; };
    const press = async (start: ReturnType<SavedViews['startSave']>, ...args: Parameters<ReturnType<ReturnType<SavedViews['startSave']>['overwrite']>['save']>) => {
      let result!: Awaited<ReturnType<SavedViews['saveToSelected']>>;
      await act(async () => { result = await start.overwrite().save(...args); });
      return result.ok ? 'saved' : 'code' in result ? result.code : result.reason;
    };
    /** The version each overwrite of this window is sent at. `elsewhere` writes as another window, which is not counted. */
    function sentTo(store: ReturnType<typeof createFakeSavedViewStore>) {
      const elsewhere = store.update.bind(store);
      const sent: number[] = [];
      store.update = (...args) => { sent.push(args[2].expectedVersion); return elsewhere(...args); };
      return { sent, elsewhere };
    }
    /** Holds every list read until it is let go. */
    function holdLists(store: ReturnType<typeof createFakeSavedViewStore>, fails = false) {
      const { list } = store;
      let release = () => {};
      const gate = new Promise<void>(done => { release = done; });
      store.list = async (...args) => { await gate; if (fails) throw new Error('offline'); return list.apply(store, args); };
      return async () => { store.list = list; await act(async () => { release(); }); await quiet(); };
    }

    it.each(['before', 'after'])('a conflict answered %s its tab was left says nothing for its next save', async when => {
      const store = await mount();
      await edit('9');
      await theirs(store);
      const land = holdUpdate(store), read = holdLists(store);
      act(() => { void views.saveToSelected(); });
      if (when === 'before') await land();
      await open('b', at('1'));
      expect(screen()).toEqual(NONE);
      if (when === 'after') await land();
      await read();
      await show('a', at('9'));
      expect(screen()).toEqual({ ...OPEN, modified: true });
      expect([await save(), storedQ(store)]).toEqual(['conflict', '2']);
      expect([await save(), storedQ(store)]).toEqual(['saved', '9']);
    });

    it('a conflict the person never saw says nothing for the next save', async () => {
      const store = await mount();
      await edit('9');
      const start = views.startSave();
      await theirs(store);
      expect(await press(start, { isCurrent: () => false })).toBe('conflict');
      await quiet();
      expect([await save(), storedQ(store)]).toEqual(['conflict', '2']);
      expect([await save(), storedQ(store)]).toEqual(['saved', '9']);
    });

    it.each(['still being read', 'not readable'])('a newer copy the list already shows is not saved over while it is %s after the conflict', async how => {
      const store = await mount();
      await edit('9');
      const start = views.startSave();
      await theirs(store);
      await act(async () => { views.refresh(); });
      await quiet();
      expect(views.selected?.view.version).toBe(2);
      const read = holdLists(store, how === 'not readable');
      expect(await press(start)).toBe('conflict');
      if (how === 'not readable') await read();
      expect([await press(start), storedQ(store)]).toEqual(['conflict', '2']);
      if (how === 'still being read') await read(); else { await act(async () => { views.refresh(); }); await quiet(); }
      expect([await press(start), storedQ(store)]).toEqual(['saved', '9']);
    });

    it('an overwrite asked about before the newer copy was read is refused, and the next one of the same save goes over that copy', async () => {
      const store = await mount();
      await edit('9');
      const start = views.startSave();
      await theirs(store);
      const { sent } = sentTo(store);
      const read = holdLists(store);
      expect(await press(start)).toBe('conflict');
      const asked = start.overwrite();
      await read();
      await act(async () => { expect(await asked.save()).toEqual({ ok: false, reason: 'conflict' }); });
      await quiet();
      expect(storedQ(store)).toBe('2');
      expect([await press(start), storedQ(store)]).toEqual(['saved', '9']);
      expect(sent).toEqual([1, 1, 2]);
    });

    it('a conflict told for one save says nothing for another one that was started before the newer copy was read', async () => {
      const store = await mount();
      await edit('9');
      const other = views.startSave();
      await theirs(store);
      const { sent } = sentTo(store);
      expect(await save()).toBe('conflict');
      expect([await press(other), storedQ(store)]).toEqual(['conflict', '2']);
      await quiet();
      expect([await press(other), storedQ(store)]).toEqual(['saved', '9']);
      expect(sent).toEqual([1, 1, 2]);
    });

    it('a conflict that answers after the newer copy was read says nothing for a version saved after that', async () => {
      const store = await mount();
      await edit('9');
      await theirs(store);
      const { sent, elsewhere } = sentTo(store);
      const read = holdLists(store);
      expect(await save()).toBe('conflict');
      const land = holdUpdate(store);
      act(() => { void views.saveToSelected(); });
      await read();
      await land();
      await act(async () => { await elsewhere('chart', { page: [['q', '3']] }, { expectedVersion: 2 }); views.refresh(); });
      await quiet();
      expect([await save(), storedQ(store)]).toEqual(['conflict', '3']);
      expect([await save(), storedQ(store)]).toEqual(['saved', '9']);
      expect(sent).toEqual([1, 1, 2, 3]);
    });

    it('a copy of another menu version is not saved over, by the dialog or the menu, until it is one of this menu again', async () => {
      const store = await mount();
      const start = views.startSave();
      store.rows.set('chart', view(menuId, 'chart', '1', 2, { version: 2, panels: charts('x', 'y') }));
      expect(await press(start)).toBe('conflict');
      await quiet();
      expect([await press(start), await press(views.startSave()), storedPanels(store)]).toEqual(['stale-schema', 'stale-schema', 2]);
      await act(async () => { expect(await views.startSave().saveAs({ name: 'mine', kind: 'menu-view', isCurrent: () => false })).toMatchObject({ ok: true }); });
      await quiet();
      await act(async () => { expect(await views.update('chart', { menuSchemaVersion: 1 }, { expectedVersion: 2 })).toMatchObject({ ok: true }); });
      await quiet();
      expect([await press(start), storedPanels(store)]).toEqual(['saved', 1]);
    });
  });

  it('a list read that brings a newer version does not give it to the open charts, and a name of its own does', async () => {
    const store = await mount();
    await act(async () => { expect(await views.update('chart', { name: 'renamed' }, { expectedVersion: 1 })).toMatchObject({ ok: true }); });
    await quiet();
    act(() => { shown.make(charts('chart-1', 'chart-2')); });
    expect([await save(), storedPanels(store)]).toEqual(['saved', 2]);
    // Another window of the person saves.
    await store.update('chart', { panels: charts('x', 'y', 'z') }, { expectedVersion: 3 });
    await act(async () => { views.refresh(); });
    await quiet();
    await act(async () => { expect(await views.update('chart', { name: 'again' }, { expectedVersion: 4 })).toMatchObject({ ok: true }); });
    await quiet();
    expect(views.selected?.view).toMatchObject({ name: 'again', version: 5 });
    expect([await save(), storedPanels(store)]).toEqual(['conflict', 3]);
  });

  it.each([['tabs', true], ['no tabs', false]])('a renewed session hands the panels of the open view out again, in an app with %s; a newer copy of another window is still a conflict for conditions changed before (#4733)', async (_name, mainTabs) => {
    const store = createFakeSavedViewStore([view(menuId)]);
    draw(store, at('1'), mainTabs);
    await waitFor(() => expect(views.status).toBe('ready'));
    await pick('chart');
    act(() => { shown.make(null); });
    await renew();
    expect(screen()).toEqual(OPEN);
    expect([await save(), storedPanels(store)]).toEqual(['saved', 1]);
    await edit('9');
    await store.update('chart', { panels: charts('x', 'y') }, { expectedVersion: 2 });
    await renew();
    expect(screen()).toEqual({ ...OPEN, panels: 2, modified: true });
    expect([await save(), storedPanels(store)]).toEqual(['conflict', 2]);
    expect([await save(), storedPanels(store)]).toEqual(['saved', 2]);
  });

  it('a view that is of another menu version when the session is renewed is not written, since the screen has none of its panels (#4733)', async () => {
    const store = await mount();
    store.rows.set('chart', view(menuId, 'chart', '1', 2, { version: 2 }));
    await renew();
    await act(async () => { expect(await views.saveToSelected()).toEqual({ ok: false, reason: 'unavailable', code: 'stale-schema' }); });
    expect([storedPanels(store), store.calls]).toEqual([1, []]);
    expect(views.awaitsReopening()).toBe(false);
  });

  it('a condition set is saved over after the session was renewed (#4733)', async () => {
    const store = createFakeSavedViewStore([testSavedView({ id: 'set', kind: 'condition-set', context: {} })]);
    draw(store, at('1'));
    await waitFor(() => expect(views.status).toBe('ready'));
    await pick('set');
    await renew();
    expect(views.selected?.view.id).toBe('set');
    expect(await save()).toBe('saved');
  });

  it.each(['its own', 'an earlier version\'s'])('a view of another menu version that comes back by %s selection is never saved over', async from => {
    tableKept = GROUPED;
    sessionStorage.setItem(`platform:saved-view:main-selected:v2:${JSON.stringify(['u1', menuId, ...(from === 'its own' ? ['a'] : [])])}`, 'chart');
    const store = createFakeSavedViewStore([view(menuId, 'chart', '1', 2)]);
    await reload(store, at('1'));
    expect(screen()).toEqual(NONE_OF_VIEW);
    await edit('9');
    expect([await save(), storedPanels(store), store.calls]).toEqual(['unavailable', 1, []]);
    await open('b', at('1'));
    await reload(store);
    expect(screen()).toEqual(NONE);
    await show('a', at('9'));
    expect([await save(), storedPanels(store), store.calls]).toEqual(['unavailable', 1, []]);
  });

  it('a view that a newer menu version updates opens with its charts, and only then can be saved', async () => {
    tableKept = GROUPED;
    sessionStorage.setItem(`platform:saved-view:main-selected:v2:${JSON.stringify(['u1', menuId, 'a'])}`, 'chart');
    const store = createFakeSavedViewStore([view(menuId, 'chart', '1', 2)]);
    await reload(store, at('1'));
    await act(async () => { expect(await views.update('chart', { menuSchemaVersion: 1 }, { expectedVersion: 1 })).toMatchObject({ ok: true }); });
    await quiet();
    expect(screen()).toEqual(OPEN);
    act(() => { shown.make(charts('chart-1', 'chart-2')); });
    expect([await save(), storedPanels(store)]).toEqual(['saved', 2]);
  });

  it.each(['its card', 'an undone close', 'its card after a reload'])('a changed view is there again when its tab comes back by %s', async way => {
    const store = await mount();
    await edit('9');
    expect(screen()).toEqual({ ...OPEN, modified: true });
    await open('b', at('2'));
    if (way === 'an undone close') act(() => { tabs.forget('a'); });
    if (way === 'its card after a reload') await reload(store);
    await show('a', at('9'));
    expect(screen()).toEqual({ ...OPEN, modified: true });
    expect([await save(), storedPanels(store), store.rows.get('chart')]).toEqual(['saved', 1, expect.objectContaining({ page: [['q', '9']] })]);
  });

  it.each(['its card', 'its card after a reload'])('a tab brought back by %s never saves its older conditions over what another tab saved since', async way => {
    const store = await mount();
    await open('b', at('1'));
    await pick('chart');
    await edit('2');
    act(() => { shown.make(charts('chart-1', 'chart-2')); });
    expect(await save()).toBe('saved');
    if (way === 'its card after a reload') await reload(store);
    await show('a', at('1'));
    expect(screen()).toEqual({ ...OPEN, panels: 2, modified: true });
    // A name given here is no reason to forget what the conditions are from.
    await act(async () => { expect(await views.update('chart', { name: 'renamed' }, { expectedVersion: 2 })).toMatchObject({ ok: true }); });
    await quiet();
    expect([await save(), storedPanels(store), store.rows.get('chart')]).toEqual(['conflict', 2, expect.objectContaining({ page: [['q', '2']] })]);
    expect([await save(), storedPanels(store), store.rows.get('chart')]).toEqual(['saved', 2, expect.objectContaining({ page: [['q', '1']] })]);
  });

  it('a tab that left while its save was under way comes back to what it saved, and saves on', async () => {
    const store = await mount([view(menuId), view(menuId, 'second', '2')]);
    await edit('9');
    const land = holdUpdate(store);
    act(() => { void views.saveToSelected(); });
    await edit('8');
    await open('b', at('2'));
    await pick('second');
    await land();
    await show('a', at('8'));
    expect(screen()).toEqual({ ...OPEN, modified: true });
    expect([await save(), storedPanels(store), store.rows.get('chart')]).toEqual(['saved', 1, expect.objectContaining({ page: [['q', '8']] })]);
  });

  it('a changed view stays when the person goes on before the list of views is read', async () => {
    const store = await mount();
    await edit('9');
    await open('b', at('2'));
    let answer = () => {};
    store.listHold = new Promise(done => { answer = done; });
    await show('a', at('9'));
    await edit('8');
    await act(async () => { answer(); });
    await quiet();
    expect(screen()).toEqual({ ...OPEN, modified: true });
  });

  it.each(['a reload', 'Back', 'an address of the person\'s own'])('after %s a changed view still gives way to the address', async way => {
    const store = await mount();
    await edit('9');
    if (way === 'a reload') await reload(store);
    else {
      await open('b', at('2'));
      if (way === 'Back') await move(() => { window.history.back(); });
      else { await show('a', TWO); await move(() => { platform.navigate(at('9')); }); }
    }
    expect(screen()).toEqual(NONE);
  });

  it.each(['its card', 'Back'])('a default view that answers after its tab was left by %s leaves the shown tab as it is', async way => {
    const store = await mount([view(menuId), view(menuId, 'late', '3')]);
    store.defaults.set(`u1:${menuId}`, 'late');
    let answer = () => {};
    store.getHold.set('late', new Promise(done => { answer = done; }));
    await open('b', `/mars/${menuId}`);
    expect(store.reads).toContain('get');
    if (way === 'Back') await move(() => { window.history.back(); });
    else await show('a', at('1'));
    await edit('9');
    await act(async () => { answer(); });
    await quiet();
    expect(screen()).toEqual({ ...OPEN, modified: true });
    // Its own tab still opens the default, from a screen of another menu.
    await open('c', TWO);
    await show('b', `/mars/${menuId}`);
    expect(screen()).toEqual({ ...OPEN, view: 'late' });
  });

  describe('a selection kept by a version before live tabs', () => {
    const earlier = `platform:saved-view:main-selected:v2:${JSON.stringify(['u1', menuId])}`;
    const oldest = `platform:saved-view:selected:u1:${menuId}`;
    async function first(key: string, q = '1') {
      tableKept = GROUPED;
      sessionStorage.setItem(key, 'chart');
      const store = createFakeSavedViewStore([view(menuId)]);
      await reload(store, at(q));
      return store;
    }

    it.each([earlier, oldest])('is taken once, by the first tab that opens it (%s)', async key => {
      const store = await first(key);
      expect(screen()).toEqual(OPEN);
      await open('b', at('1'));
      expect(screen()).toEqual(NONE);
      await reload(store);
      expect(screen()).toEqual(NONE);
      await show('a', at('1'));
      expect(screen()).toEqual(OPEN);
      expect([await save(), storedPanels(store), sessionStorage.getItem(key)]).toEqual(['saved', 1, 'chart']);
    });

    it.each(['the address refused it', 'the person cleared it', 'the person chose another view'])('is not offered to a later document once %s', async how => {
      const store = await first(earlier, how === 'the address refused it' ? '2' : '1');
      if (how === 'the person cleared it') act(() => { views.clearSelection(); });
      if (how === 'the person chose another view') { store.rows.set('second', view(menuId, 'second')); await pick('second'); }
      await open('b', at('1'));
      await reload(store);
      expect(screen()).toEqual(NONE);
      expect(sessionStorage.getItem(earlier)).toBe('chart');
    });
  });

  it('table values that still wait in one tab never reach the table of a new one', async () => {
    tableReady = false;
    await mount();
    expect(tableOpened).not.toHaveBeenCalled();
    tableReady = true;
    await open('b', at('1'));
    expect(tableOpened).not.toHaveBeenCalled();
  });

  it('a tab that shows another menu in between keeps the view too', async () => {
    await mount();
    await open('b', TWO);
    await show('c', at('1'));
    expect(screen()).toEqual(NONE);
    await show('a', at('1'));
    expect(screen()).toEqual(OPEN);
  });

  describe('what an overwrite goes over (#4523)', () => {
    type Store = ReturnType<typeof createFakeSavedViewStore>;
    const row = (store: Store) => { const stored = store.rows.get('chart')!; return stored.kind === 'menu-view' ? stored : null; };
    const storedQ = (store: Store) => new URLSearchParams(row(store)!.page as [string, string][]).get('q');
    /** Another window of the person saves over the view. */
    const theirs = (store: Store, patch: Parameters<Store['update']>[1] = { page: [['q', '2']] }) => store.update('chart', patch, { expectedVersion: row(store)!.version });
    /** Every write of `method` waits for its own answer, which can also be a failure that writes nothing. */
    function holdWrites(store: Store, method: 'update' | 'setVisibility' | 'requestOfficial' | 'save' = 'update') {
      const write = store[method].bind(store) as (...args: unknown[]) => Promise<unknown>;
      const waiting: ((fails?: boolean) => void)[] = [], sent: unknown[][] = [];
      Object.assign(store, { [method]: (...args: unknown[]) => new Promise((done, fail) => {
        sent.push(args);
        waiting.push(fails => { if (fails) fail(new Error('offline')); else void write(...args).then(done); });
      }) });
      return {
        /** The versions the overwrites were sent at. */
        sentAt: () => sent.map(args => (args.at(-1) as { expectedVersion: number }).expectedVersion),
        land: async (fails?: boolean) => { await act(async () => { waiting.shift()!(fails); }); await quiet(); },
        free: () => { Object.assign(store, { [method]: write }); },
      };
    }
    const press = () => {
      const told: { result?: string } = {};
      act(() => { void views.saveToSelected().then(result => { told.result = result.ok ? 'saved' : result.reason; }); });
      return told;
    };
    const THEIR_GROUPS: TableViewState = { groups: { basis: 'b', items: [{ id: 'u:2', label: 'Theirs', members: ['n'] }] } };

    it.each([
      ['a renewed session', () => renew()],
      ['another Scope, where the view stays open', () => move(() => { platform.setGlobal({ scopeId: 'MEM2' }); })],
    ])('conditions changed before %s are still from the version they were made over', async (_name, change) => {
      const store = await mount();
      await edit('9');
      await theirs(store);
      await change();
      expect(screen()).toEqual({ ...OPEN, modified: true });
      expect([await save(), storedQ(store)]).toEqual(['conflict', '2']);
    });

    it.each([['mounted', true], ['not ready when the list answers', false]])('column groups another window saved are not lost when the tab comes back with a table that is %s', async (_name, ready) => {
      const store = await mount();
      await open('b', at('2'));
      await theirs(store, { tables: { rows: THEIR_GROUPS } });
      tableReady = ready;
      await show('a', at('1'));
      await edit('9');
      expect([await save(), row(store)!.tables]).toEqual(['conflict', { rows: THEIR_GROUPS }]);
    });

    it('panels another window saved open with the tab when its tables are the same, and a save there goes over them', async () => {
      const store = await mount();
      await open('b', at('2'));
      await theirs(store, { panels: charts('x', 'y') });
      await show('a', at('1'));
      expect(screen()).toEqual({ ...OPEN, panels: 2 });
      await edit('9');
      expect([await save(), storedPanels(store), storedQ(store)]).toEqual(['saved', 2, '9']);
    });

    describe.each(['before', 'after'])('an answer that comes %s the tab does', when => {
      it.each([
        ['a new name', 'update', () => views.update('chart', { name: 'renamed' }, { expectedVersion: 1 })],
        ['another visibility', 'setVisibility', () => views.setVisibility('chart', { kind: 'people', userIds: ['colleague'] }, { expectedVersion: 1 })],
        ['a request to make it official', 'requestOfficial', () => views.requestOfficial('chart', { expectedVersion: 1 })],
      ] as const)('%s of a changed view is this tab\'s own, so its next save goes through', async (_name, method, write) => {
        const store = await mount([view(menuId), view(menuId, 'second', '2')]);
        await edit('9');
        const held = holdWrites(store, method);
        let answer!: Promise<unknown>;
        act(() => { answer = write(); });
        await open('b', at('2'));
        if (when === 'after') await show('a', at('9'));
        await held.land();
        expect(await answer).toMatchObject({ ok: true });
        held.free();
        if (when === 'before') await show('a', at('9'));
        expect(screen()).toEqual({ ...OPEN, modified: true });
        expect([await save(), storedPanels(store), storedQ(store)]).toEqual(['saved', 1, '9']);
      });

      it('a new name that comes back with what another window saved is no reason to go over it', async () => {
        const store = await mount();
        await edit('9');
        await theirs(store);
        const held = holdWrites(store);
        act(() => { void views.update('chart', { name: 'renamed' }, { expectedVersion: 2 }); });
        await open('b', at('2'));
        if (when === 'after') await show('a', at('9'));
        await held.land();
        held.free();
        if (when === 'before') await show('a', at('9'));
        expect([row(store)!.name, await save(), storedQ(store)]).toEqual(['renamed', 'conflict', '2']);
      });
    });

    describe('a second save pressed while the first is on its way', () => {
      async function twice(before: (store: Store) => unknown = () => {}) {
        const store = await mount();
        await before(store);
        await edit('8');
        const held = holdWrites(store);
        const first = press();
        await edit('9');
        const second = press();
        await quiet();
        return { store, held, first, second };
      }

      it('goes over the first one, and the store holds the second', async () => {
        const { store, held, first, second } = await twice();
        expect(held.sentAt()).toEqual([1]);
        await held.land();
        await held.land();
        expect([first.result, second.result, held.sentAt(), storedQ(store)]).toEqual(['saved', 'saved', [1, 2], '9']);
        expect(screen()).toEqual(OPEN);
      });

      it('is not sent when the first is refused for a newer copy', async () => {
        const { store, held, first, second } = await twice(theirs);
        await held.land();
        expect([first.result, second.result, held.sentAt(), storedQ(store)]).toEqual(['conflict', 'conflict', [1], '2']);
      });

      it('goes over the copy that was open when the first fails for another reason', async () => {
        const { store, held, first, second } = await twice();
        await held.land(true);
        await held.land();
        expect([first.result, second.result, held.sentAt(), storedQ(store)]).toEqual(['unavailable', 'saved', [1, 1], '9']);
      });

      it('is not sent once the session is another one', async () => {
        const { store, held, second } = await twice();
        await renew();
        await held.land();
        expect([second.result, held.sentAt(), storedQ(store)]).toEqual(['unavailable', [1], '8']);
      });

      it('is not sent once the store is another one', async () => {
        const [store, other] = [createFakeSavedViewStore([view(menuId)]), createFakeSavedViewStore([view(menuId)])];
        const adapter = testAdapter({ session: () => session });
        const tree = (now: Store) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={now} mainTabs><Tabs /><Frame /></PlatformProvider></I18nProvider>;
        window.history.replaceState(null, '', at('1'));
        const { rerender } = render(tree(store));
        await waitFor(() => expect(views.status).toBe('ready'));
        await pick('chart');
        const held = holdWrites(store), first = press(), second = press();
        await quiet();
        await move(() => { rerender(tree(other)); });
        await held.land();
        expect([first.result, second.result, held.sentAt(), store.rows.get('chart')!.version, other.rows.get('chart')!.version]).toEqual(['saved', 'unavailable', [1], 2, 1]);
      });

      it('goes over the first one too when that was answered during a question about the second', async () => {
        const store = await mount();
        await edit('8');
        const held = holdWrites(store), first = press();
        await edit('9');
        const asked = views.startSave();
        await held.land();
        held.free();
        let second!: Awaited<ReturnType<SavedViews['saveToSelected']>>;
        await act(async () => { second = await asked.overwrite().save(); });
        expect([first.result, second.ok, row(store)!.version, storedQ(store)]).toEqual(['saved', true, 3, '9']);
      });

      it('is sent after its tab was left', async () => {
        const { store, held, second } = await twice();
        await open('b', at('2'));
        await held.land();
        await held.land();
        expect([second.result, held.sentAt(), storedQ(store)]).toEqual(['saved', [1, 2], '9']);
        held.free();
        await show('a', at('9'));
        expect([screen(), await save()]).toEqual([OPEN, 'saved']);
      });

      it('does not wait for the save of another tab with the same view', async () => {
        const store = await mount();
        await open('b', at('1'));
        await pick('chart');
        const held = holdWrites(store);
        const second = press();
        await show('a', at('1'));
        const first = press();
        await quiet();
        expect(held.sentAt()).toEqual([1, 1]);
        await held.land();
        await held.land();
        expect([second.result, first.result]).toEqual(['saved', 'conflict']);
      });
    });

    it('a save that lands after its session was renewed in a hidden tab raises the version the tab comes back to', async () => {
      const store = await mount();
      await edit('8');
      const held = holdWrites(store);
      press();
      await edit('9');
      await open('b', at('2'));
      await renew();
      await held.land();
      held.free();
      await show('a', at('9'));
      expect(row(store)!.version).toBe(2);
      expect([await save(), storedQ(store)]).toEqual(['saved', '9']);
    });

    it.each([
      ['a renewed session', () => renew()],
      ['another Scope, where the view stays open', () => move(() => { platform.setGlobal({ scopeId: 'MEM2' }); })],
    ])('column groups another window saved before %s are still not on the screen when the tab was left and shown again after it', async (_name, change) => {
      const store = await mount();
      await theirs(store, { tables: { rows: THEIR_GROUPS } });
      await change();
      expect(views.selected?.view.version).toBe(2);
      const address = window.location.pathname + window.location.search;
      await open('b', at('2'));
      await show('a', address);
      expect([await save(), row(store)!.tables]).toEqual(['conflict', { rows: THEIR_GROUPS }]);
    });

    /** The person leaves the tab for another one and comes back at the address it had. */
    const awayAndBack = async () => {
      const address = window.location.pathname + window.location.search;
      await open('b', at('2'));
      await show('a', address);
    };
    const withTables = (tables: Record<string, TableViewState>) => ({ ...view(menuId), tables });

    it.each<[string, Record<string, TableViewState>, Record<string, TableViewState>, boolean]>([
      ['T3: another window took the column groups away', { rows: GROUPED }, {}, false],
      ['T4: another window took the groups of one of two tables away', { rows: GROUPED, cells: GROUPED }, { rows: GROUPED }, true],
      ['T5: another window added groups to a table on the screen', {}, { rows: THEIR_GROUPS }, false],
      ['T5: another window added groups to a table that is not mounted', { rows: GROUPED }, { rows: GROUPED, cells: THEIR_GROUPS }, false],
    ])('%s; after a renewal and a return the overwrite is a conflict', async (_name, before, after, second) => {
      secondTable = second;
      const store = await mount([withTables(before)]);
      await theirs(store, { tables: after });
      await renew();
      expect(views.selected?.view.version).toBe(2);
      await awayAndBack();
      expect([await save(), row(store)!.tables, row(store)!.version]).toEqual(['conflict', after, 2]);
    });

    it('T7: the copy goes on through each record that ends, however often the session is renewed and the tab is left', async () => {
      const store = await mount();
      await theirs(store, { tables: { rows: THEIR_GROUPS } });
      for (let i = 0; i < 2; i++) { await renew(); await awayAndBack(); }
      expect([await save(), row(store)!.tables]).toEqual(['conflict', { rows: THEIR_GROUPS }]);
    });

    it('T8: after a reload only the version is known, so what another window saved since is a conflict', async () => {
      const store = await mount();
      await theirs(store, { tables: { rows: THEIR_GROUPS } });
      await reload(store);
      expect([await save(), row(store)!.tables]).toEqual(['conflict', { rows: THEIR_GROUPS }]);
    });

    it('T9: until the page has taken the panels of the newer copy nothing is saved over it, and then the overwrite goes over it', async () => {
      const store = await mount();
      await theirs(store, { panels: charts('x', 'y') });
      outlet = false;
      await awayAndBack();
      expect(views.selected?.view.version).toBe(2);
      expect([await save(), storedPanels(store)]).toEqual(['unavailable', 2]);
      await move(() => { outlet = true; redraw(); });
      expect([await save(), storedPanels(store)]).toEqual(['saved', 2]);
    });

    it('T9: a condition changed before is still from the old copy once those panels arrived', async () => {
      const store = await mount();
      await edit('9');
      await theirs(store, { panels: charts('x', 'y') });
      panelsWait = true;
      await awayAndBack();
      await move(() => { arrivePanels(); });
      expect(screen()).toEqual({ ...OPEN, panels: 2, modified: true });
      expect([await save(), storedPanels(store), storedQ(store)]).toEqual(['conflict', 2, '1']);
    });

    describe('another store takes the place of the first', () => {
      const adapter = testAdapter({ session: () => session });
      /** `selector`: a host can draw it only for the menu that is shown. */
      const tree = (store: Store, selector = true, mainTabs = true) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={store} mainTabs={mainTabs}>{mainTabs && <Tabs />}{selector && <Frame />}</PlatformProvider></I18nProvider>;
      async function mountOn(store: Store, mainTabs = true) {
        window.history.replaceState(null, '', at('1'));
        const { rerender } = render(tree(store, true, mainTabs));
        await waitFor(() => expect(views.status).toBe('ready'));
        if (mainTabs) act(() => { tabs.setSeveral(true); });
        await pick('chart');
        return (next: Store, selector = true) => move(() => { rerender(tree(next, selector, mainTabs)); });
      }
      const stores = (q = '2') => [createFakeSavedViewStore([view(menuId)]), createFakeSavedViewStore([view(menuId, 'chart', q)])] as const;

      it.each([
        ['while the selector is gone', false, false],
        ['while the selector is gone, and the first came back', false, true],
        ['and the first came back', true, true],
      ])('a waiting overwrite is not sent, %s', async (_name, selector, returns) => {
        const [first, other] = stores(), to = await mountOn(first), held = holdWrites(first);
        press();
        const second = press();
        await quiet();
        if (!selector) await to(first, false);
        await to(other, selector);
        if (returns) await to(first, selector);
        await held.land();
        expect([second.result, held.sentAt(), first.rows.get('chart')!.version, other.rows.get('chart')!.version]).toEqual(['unavailable', [1], 2, 1]);
      });

      const NOTHING = { view: null, modified: false };

      it.each([
        ['the shown tab', true], ['a hidden tab', true], ['a tab whose panels were left with a table that is not ready', true], ['a host without live tabs', false],
      ])('S1, S2: nothing is open there in %s, though it has a view of the same id and version', async (where, mainTabs) => {
        const [first, other] = stores(), to = await mountOn(first, mainTabs), isShown = where === 'the shown tab' || !mainTabs;
        if (!isShown) await open('b', at('3'));
        await to(other);
        if (where.startsWith('a tab')) tableReady = false;
        if (!isShown) await show('a', at('1'));
        else expect([shown.panels, views.unsavedPanels]).toEqual([chart, null]);
        expect(screen()).toMatchObject(NOTHING);
        expect([await save(), other.rows.get('chart')!.version, storedQ(other), first.calls]).toEqual(['unavailable', 1, '2', []]);
      });

      it.each([['with', true], ['without', false]])('S2: a version the first store had reached goes over nothing there, in a host %s live tabs', async (_name, mainTabs) => {
        const first = createFakeSavedViewStore([view(menuId)]), other = createFakeSavedViewStore([view(menuId, 'chart', '2', 1, { version: 2 })]), to = await mountOn(first, mainTabs);
        await edit('9');
        expect(await save()).toBe('saved');
        await to(other);
        expect(screen()).toMatchObject(NOTHING);
        expect([await save(), other.rows.get('chart')!.version, storedQ(other)]).toEqual(['unavailable', 2, '2']);
      });

      it('S3: has the view without its column groups: nothing of the first store is written there', async () => {
        const first = createFakeSavedViewStore([view(menuId)]), other = createFakeSavedViewStore([withTables({})]), to = await mountOn(first);
        expect(await save()).toBe('saved');
        await to(other);
        await awayAndBack();
        expect(screen()).toMatchObject(NOTHING);
        expect([await save(), row(other)!.tables]).toEqual(['unavailable', {}]);
      });

      it('a view opened there is the other store\'s own, also after a return', async () => {
        const [first, other] = stores(), to = await mountOn(first);
        await to(other);
        await pick('chart');
        await awayAndBack();
        await edit('9');
        expect([screen(), await save(), storedQ(other), storedQ(first)]).toEqual([{ ...OPEN, modified: true }, 'saved', '9', '1']);
      });

      it('S4: the first store a host gives late replaces none, so nothing starts over', async () => {
        window.history.replaceState(null, '', at('1'));
        const treeOf = (store?: Store) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry} {...(store && { savedViews: store })} mainTabs><Tabs /><Frame /></PlatformProvider></I18nProvider>;
        const { rerender } = render(treeOf());
        await quiet();
        const { isCurrentGeneration } = platform, store = createFakeSavedViewStore([view(menuId)]);
        act(() => { shown.make(charts('mine')); });
        await move(() => { rerender(treeOf(store)); });
        await waitFor(() => expect(views.status).toBe('ready'));
        expect([isCurrentGeneration(), shown.panels]).toEqual([true, charts('mine')]);
        await act(async () => { expect(await views.saveAs({ name: 'made', kind: 'menu-view' })).toMatchObject({ ok: true }); });
        expect([...store.rows.keys()].map(id => storedPanels(store, id))).toEqual([1, 1]);
      });

      it('an answer of the first one moves nothing in the record begun since', async () => {
        const [first, other] = stores('1'), to = await mountOn(first), held = holdWrites(first);
        press();
        await to(other);
        await pick('chart');
        await theirs(other);
        await held.land();
        await edit('9');
        expect([await save(), storedQ(other), other.rows.get('chart')!.version]).toEqual(['conflict', '2', 2]);
      });
    });

    /** The tab is hidden, another window saves its changed condition with another chart, and the tab is back while its page is still on its way. */
    async function pageOnItsWay(store: Store) {
      await edit('2');
      await open('b', at('3'));
      await theirs(store, { page: [['q', '2']], panels: charts('theirs') });
      outlet = false;
      await show('a', at('2'));
    }

    it.each(['before the page is there', 'in the very step that brings the page'])('T10: a condition changed %s is not the newer copy\'s, so the overwrite is a conflict and theirs stays', async when => {
      const store = await mount();
      await pageOnItsWay(store);
      if (when === 'before the page is there') await edit('1');
      await move(() => { if (when !== 'before the page is there') platform.setPage({ q: '1' }); outlet = true; redraw(); });
      expect(shown.panels).toEqual(charts('theirs'));
      expect([await save(), storedQ(store)]).toEqual(['conflict', '2']);
    });

    it('T10: with the newer copy whole on the screen once the page is there, the overwrite goes over it', async () => {
      const store = await mount();
      await pageOnItsWay(store);
      await move(() => { outlet = true; redraw(); });
      await edit('9');
      expect([await save(), storedQ(store), storedPanels(store)]).toEqual(['saved', '9', 1]);
    });

    describe('a tab closed while its save is on its way', () => {
      async function closed(before: (store: Store) => unknown = () => {}) {
        const store = await mount();
        await edit('8');
        await before(store);
        const held = holdWrites(store);
        press();
        await open('b', at('2'));
        act(() => { tabs.forget('a'); });
        return { store, held };
      }

      it('and opened again after the answer goes over its own save', async () => {
        const { store, held } = await closed();
        await held.land();
        held.free();
        await show('a', at('8'));
        await edit('9');
        expect([await save(), storedQ(store)]).toEqual(['saved', '9']);
      });

      it('and opened again before the answer may conflict, and what is stored stays', async () => {
        const { store, held } = await closed();
        await show('a', at('8'));
        await held.land();
        held.free();
        await edit('9');
        expect([await save(), storedQ(store)]).toEqual(['conflict', '8']);
      });

      it('and opened again before the answer: the version kept for the record begun there is not raised, also after a reload', async () => {
        const { store, held } = await closed();
        await show('a', at('8'));
        await held.land();
        held.free();
        await reload(store, at('8'));
        await edit('9');
        expect([await save(), storedQ(store)]).toEqual(['conflict', '8']);
      });

      it('and another view opened there before the answer: that one keeps its version', async () => {
        const { store, held } = await closed(({ rows }) => { rows.set('second', view(menuId, 'second', '5')); });
        await show('a', at('8'));
        await pick('second');
        await held.land();
        held.free();
        await reload(store, at('5'));
        await edit('6');
        expect([await save(), store.rows.get('second')!.version]).toEqual(['saved', 2]);
      });

      it('with a conflict somebody else caused raises nothing', async () => {
        const { store, held } = await closed(store => theirs(store));
        await held.land();
        held.free();
        await show('a', at('8'));
        expect([await save(), storedQ(store)]).toEqual(['conflict', '2']);
      });

      it('sends the overwrite that waits, and the tab opened again after both goes over the last', async () => {
        const store = await mount();
        await edit('8');
        const held = holdWrites(store);
        press();
        await edit('9');
        press();
        await open('b', at('2'));
        act(() => { tabs.forget('a'); });
        await held.land();
        await held.land();
        held.free();
        await show('a', at('9'));
        await edit('10');
        expect([held.sentAt(), await save(), storedQ(store)]).toEqual([[1, 2], 'saved', '10']);
      });
    });

    it('a closed tab keeps no copy: opened again, a newer one is not taken though the screen then looks like it', async () => {
      const store = await mount();
      await open('b', at('2'));
      act(() => { tabs.forget('a'); });
      await theirs(store, { panels: charts('theirs') });
      await show('a', at('1'));
      expect(shown.panels).toEqual(charts('theirs'));
      await edit('9');
      expect([await save(), storedQ(store)]).toEqual(['conflict', '1']);
    });

    it('a Scope change while a save is on its way: the next overwrite may conflict, and loses nothing', async () => {
      const store = await mount();
      await edit('8');
      const held = holdWrites(store);
      press();
      await move(() => { platform.setGlobal({ scopeId: 'MEM2' }); });
      await held.land();
      held.free();
      await edit('9');
      expect([await save(), storedQ(store)]).toEqual(['conflict', '8']);
      // The person was told, so the next press goes over what was read since (§21.2).
      expect([await save(), storedQ(store)]).toEqual(['saved', '9']);
    });

    it.each(['here', 'in a tab left and shown again'])('a «save as new» that lands late %s never moves the version of the view that is open', async where => {
      const store = await mount();
      const held = holdWrites(store, 'save');
      act(() => { void views.saveAs({ name: 'made', kind: 'menu-view' }); });
      await edit('9');
      await theirs(store);
      if (where !== 'here') { await open('b', at('2')); await show('a', at('9')); }
      await held.land();
      expect(store.rows.size).toBe(2);
      expect([await save(), storedQ(store)]).toEqual(['conflict', '2']);
    });
  });
});
