import { useContext, useLayoutEffect, useRef, useState, type ContextType } from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId, type MenuViewPanels, type SavedViewEntry, type SavedViewSupport, type TableViewState } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useSavedViewPanels, useSavedViewSupport, useTabWork, type UnsavedPanels } from '../../index';
import { PaneScreenProvider, useHostPlatform, useMainTab, useSavedViews, useSavedViewTableState, useTabKey, type SavedViews } from '../../host';
import { memory } from '../selection-storage';
import { slotScreenKey } from '../table-slots';
import { AppContext } from '../../platform/contexts';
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
/** The same with the period, for the rows about a condition set. */
const TIMED = Object.fromEntries(Object.entries(SUPPORTS).map(([id, support]) => [id, { ...support, contextKeys: ['time'] }])) as typeof SUPPORTS;
let supports = SUPPORTS;
const session = testSession(['platform:view']);
/** Who is signed in, for the row that signs another person in. */
let signedIn = session;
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
/** The person groups the columns of the table on the screen. */
let regroup: (value: TableViewState) => void = () => {};
const tableOpened = vi.fn();

/** A screen that holds its panels itself, as `useWorkspacePanels` does, so they go with it. */
function Page() {
  const [panels, make] = useState<MenuViewPanels | null>(null);
  const [table, setTable] = useState(tableKept);
  const [ready] = useState(() => tableReady);
  useSavedViewPanels({ value: panels, onOpen: outcome => { if (outcome === 'unreadable') return; arrivePanels = () => make(outcome); if (!panelsWait) arrivePanels(); } });
  useSavedViewTableState('rows', { value: table, ready, apply: value => { tableOpened(value); tableKept = value; setTable(value); } });
  shown = { panels, make };
  regroup = value => { tableKept = value; setTable(value); };
  return secondTable ? <SecondTable /> : null;
}
function SecondTable() {
  const [table, setTable] = useState(secondKept);
  useSavedViewTableState('cells', { value: table, ready: true, apply: value => { secondKept = value; setTable(value); } });
  return null;
}
let slotStore: NonNullable<ContextType<typeof AppContext>>['internal']['savedViewSlots'];
function Tabs() { tabs = useMainTab(); slotStore = useContext(AppContext)!.internal.savedViewSlots; return null; }
/** The page can still be on its way while its tab is shown. */
let outlet = true, redraw = () => {};
/** The selector and the support stand above the outlet; a tab or a menu of its own is another screen in it. */
function Frame() {
  platform = useHostPlatform();
  views = useSavedViews();
  const tab = useTabKey();
  const menuId = platform.route!.menu.id;
  useSavedViewSupport(supports[menuId]!);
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
  return render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => signedIn, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } })} registry={registry} savedViews={store} mainTabs={mainTabs}>{mainTabs && <Tabs />}<Frame /></PlatformProvider></I18nProvider>);
}
const view = (menuId: string, id = 'chart', q = '1', menuSchemaVersion = 1, more: { version?: number; panels?: MenuViewPanels } = {}) => testSavedView<'menu-view'>({
  id, name: id, kind: 'menu-view', menuId, menuSchemaVersion, context: {}, page: [['q', q]], chartOptions: {}, layout: null, panels: chart, tables: { rows: GROUPED }, ...more,
});
const TWO = '/mars/other?v=1';
const charts = (...ids: string[]): MenuViewPanels => ({ version: 1, instances: ids.map(id => ({ ...chart.instances[0]!, id })) });
const edit = (q: string) => move(() => { platform.setPage({ q }); });
const save = async () => { let result!: Awaited<ReturnType<SavedViews['saveToSelected']>>; await act(async () => { result = await views.saveToSelected(); }); await quiet(); return result.ok ? 'saved' : result.reason; };
const confirmSave = async () => {
  const over = views.startSave().overwrite();
  const ver = over.loss?.newerCopy?.version;
  let result!: Awaited<ReturnType<SavedViews['saveToSelected']>>;
  await act(async () => { result = await over.save(ver === undefined ? undefined : { confirmedVersion: ver }); });
  await quiet();
  return result.ok ? 'saved' : 'code' in result ? result.code : result.reason;
};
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
  supports = SUPPORTS;
  signedIn = session;
  tableReady = true;
  tableKept = {};
  secondTable = false;
  panelsWait = false;
  secondKept = {};
  outlet = true;
  tableOpened.mockClear();
});
/** The open versions the window keeps for a reload. The storage of a test lists its keys only by their place. */
const keptVersions = () => Array.from({ length: sessionStorage.length }, (_, at) => sessionStorage.key(at)!)
  .filter(key => key.includes('open-version')).map(key => [key, sessionStorage.getItem(key)]);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); memory.clear(); window.history.replaceState(null, '', '/'); });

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
    // Only confirmation for that exact version lets the overwrite go over the newer copy (#4745).
    const over = views.startSave().overwrite();
    expect(over.loss?.newerCopy?.version).toBe(2);
    let confirmed!: Awaited<ReturnType<SavedViews['saveToSelected']>>;
    await act(async () => { confirmed = await over.save({ confirmedVersion: 2 }); });
    expect([confirmed.ok ? 'saved' : confirmed.reason, storedPanels(store)]).toEqual(['saved', 1]);
  });

  describe('only confirmation for that exact version lets an overwrite go over a newer copy (#4745)', () => {
    /** Another window of the person saves over the view. */
    const theirs = (store: ReturnType<typeof createFakeSavedViewStore>, q = '2') => store.update('chart', { page: [['q', q]] }, { expectedVersion: 1 });
    const storedQ = (store: ReturnType<typeof createFakeSavedViewStore>) => { const row = store.rows.get('chart')!; return row.kind === 'menu-view' ? new URLSearchParams(row.page as [string, string][]).get('q') : null; };
    const press = async (start: ReturnType<SavedViews['startSave']>, options?: { confirmedVersion?: number }) => {
      let result!: Awaited<ReturnType<SavedViews['saveToSelected']>>;
      await act(async () => { result = await start.overwrite().save(options); });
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

    it.each(['before', 'after'])('a conflict answered %s its tab was left never raises the version; only confirmation for that version saves', async when => {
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
      // Unconfirmed save still conflicts; confirming version 2 writes over it.
      expect([await save(), storedQ(store)]).toEqual(['conflict', '2']);
      expect([await press(views.startSave(), { confirmedVersion: 2 }), storedQ(store)]).toEqual(['saved', '9']);
    });

    it.each(['still being read', 'not readable'])('after a conflict, overwrite waits while the list is %s and never sends at the refused version', async how => {
      const store = await mount();
      await edit('9');
      const start = views.startSave();
      await theirs(store);
      const { sent } = sentTo(store);
      const read = holdLists(store, how === 'not readable');
      expect(await press(start)).toBe('conflict');
      if (how === 'not readable') await read();
      // Where the read failed, this press reads once more by itself.
      let next!: ReturnType<typeof start.overwrite>;
      act(() => { next = start.overwrite(); });
      expect(next.waiting).not.toBeNull();
      expect(sent).toEqual([1]);
      if (how === 'still being read') await read();
      let ready!: typeof next;
      await act(async () => { ready = await next.waiting!; });
      expect(ready.loss?.newerCopy?.version).toBe(2);
      await act(async () => { expect(await ready.save({ confirmedVersion: 2 })).toMatchObject({ ok: true }); });
      expect(storedQ(store)).toBe('9');
      expect(sent).toEqual([1, 2]);
    });

    it('an overwrite confirmed for version 2 sends nothing once version 3 is known, and one answer is good only once', async () => {
      const store = await mount();
      await edit('9');
      const start = views.startSave();
      const { sent, elsewhere } = sentTo(store);
      await elsewhere('chart', { page: [['q', '2']] }, { expectedVersion: 1 });
      await act(async () => { views.refresh(); });
      await quiet();
      const asked2 = start.overwrite();
      expect(asked2.loss?.newerCopy?.version).toBe(2);
      await elsewhere('chart', { page: [['q', '3']] }, { expectedVersion: 2 });
      await act(async () => { views.refresh(); });
      await quiet();
      // Confirming version 2 sends nothing once version 3 is known.
      await act(async () => { expect(await asked2.save({ confirmedVersion: 2 })).toEqual({ ok: false, reason: 'conflict', code: 'newer-copy' }); });
      expect(sent).toEqual([]);
      expect(storedQ(store)).toBe('3');
      // Asking again for version 3 and confirming writes once; a second call on the same handle sends nothing.
      const asked3 = start.overwrite();
      expect(asked3.loss?.newerCopy?.version).toBe(3);
      await act(async () => { expect(await asked3.save({ confirmedVersion: 3 })).toMatchObject({ ok: true }); });
      await act(async () => { expect(await asked3.save({ confirmedVersion: 3 })).toEqual({ ok: false, reason: 'unavailable' }); });
      expect(storedQ(store)).toBe('9');
      expect(sent).toEqual([3]);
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
      const ready = start.overwrite();
      expect(ready.loss?.newerCopy?.version).toBe(3);
      await act(async () => { expect(await ready.save({ confirmedVersion: 3 })).toMatchObject({ ok: true }); });
      expect(storedPanels(store)).toBe(1);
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
    expect([await confirmSave(), storedPanels(store)]).toEqual(['saved', 2]);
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
    expect([await confirmSave(), storedPanels(store), store.rows.get('chart')]).toEqual(['saved', 2, expect.objectContaining({ page: [['q', '1']] })]);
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

    // What a refused write keeps goes with the document, so it is written again while the tab still shows the view.
    it.each([
      ['every write', 'a renewed session'], ['every write', 'another Scope'], ['only the mark', 'a renewed session'], ['only the mark', 'another Scope'],
    ])('stays with the tab that took it where the storage refused %s and takes it at %s', async (refused, later) => {
      const setItem = sessionStorage.setItem.bind(sessionStorage), refusedKeys = new Set<string>();
      const storage = vi.spyOn(sessionStorage, 'setItem').mockImplementation((key, value) => {
        if (key.startsWith('platform:saved-view:main-selected') && key !== earlier && (refused === 'every write' || key.includes('claimed'))) { refusedKeys.add(key); throw new Error('Storage refused'); }
        setItem(key, value);
      });
      const store = await first(earlier);
      expect(screen()).toEqual(OPEN);
      expect(refusedKeys.size).toBe(refused === 'every write' ? 2 : 1);
      storage.mockRestore();
      if (later === 'a renewed session') await renew();
      else await move(() => { platform.setGlobal({ scopeId: 'MEM2' }); });
      await open('b', at('1'));
      memory.clear();
      await reload(store);
      expect(screen()).toEqual(NONE);
      await show('a', at('1'));
      expect(screen()).toEqual(OPEN);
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
    /** Every write of `method` waits: it is stored, and then answered, only when the test says so. An answer can also be a failure, which writes nothing more. */
    function holdWrites(store: Store, method: 'update' | 'setVisibility' | 'requestOfficial' | 'save' = 'update') {
      const write = store[method].bind(store) as (...args: unknown[]) => Promise<unknown>;
      const waiting: { stored?: Promise<unknown>; store: () => Promise<unknown>; done: (result: unknown) => void; fail: (error: Error) => void }[] = [], sent: unknown[][] = [];
      Object.assign(store, { [method]: (...args: unknown[]) => new Promise((done, fail) => {
        sent.push(args);
        waiting.push({ store: () => write(...args), done, fail });
      }) });
      return {
        /** The versions the overwrites were sent at. */
        sentAt: () => sent.map(args => (args.at(-1) as { expectedVersion: number }).expectedVersion),
        /** The first one, or the one `at` that place, is in the store, and its answer still waits. */
        store: async (at = 0) => { const write = waiting[at]!; write.stored = write.store(); await quiet(); },
        /** Answers it: as the store has it, with `ending`, or with a failure of the transport. */
        land: async (ending?: true | { ok: false; reason: string } | { ok: true; value: unknown }, at = 0) => {
          const first = waiting.splice(at, 1)[0]!;
          await act(async () => {
            if (ending === true) first.fail(new Error('offline'));
            else if (ending) first.done(ending);
            else void (first.stored ?? first.store()).then(first.done);
          });
          await quiet();
        },
        /** Another window of the person saves while the writes of this one wait. */
        theirs: (patch: Parameters<Store['update']>[1]) => write('chart', patch, { expectedVersion: row(store)!.version }),
        free: () => { Object.assign(store, { [method]: write }); },
      };
    }
    const press = () => {
      const told: { result?: string } = {};
      act(() => { void views.saveToSelected().then(result => { told.result = result.ok ? 'saved' : 'code' in result ? result.code : result.reason; }); });
      return told;
    };
    const pressed = async () => { const told = press(); await quiet(); return told; };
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

    it.each([
      ['a new name', 'update', () => views.update('chart', { name: 'renamed' }, { expectedVersion: 1 })],
      ['another visibility', 'setVisibility', () => views.setVisibility('chart', { kind: 'people', userIds: ['colleague'] }, { expectedVersion: 1 })],
      ['a request to make it official', 'requestOfficial', () => views.requestOfficial('chart', { expectedVersion: 1 })],
    ] as const)('%s answered in the shown tab lets the next save through, as on main', async (_name, method, write) => {
      const store = await mount([view(menuId), view(menuId, 'second', '2')]);
      await edit('9');
      const held = holdWrites(store, method);
      let answer!: Promise<unknown>;
      act(() => { answer = write(); });
      await held.land();
      expect(await answer).toMatchObject({ ok: true });
      held.free();
      expect(screen()).toEqual({ ...OPEN, modified: true });
      expect([await save(), storedPanels(store), storedQ(store)]).toEqual(['saved', 1, '9']);
    });

    describe.each([
      ['a new name', {}, (expectedVersion: number) => views.update('chart', { name: 'renamed' }, { expectedVersion })],
      ['another visibility', {}, (expectedVersion: number) => views.setVisibility('chart', { kind: 'people', userIds: ['colleague'] }, { expectedVersion })],
      ['a request to make it official', {}, (expectedVersion: number) => views.requestOfficial('chart', { expectedVersion })],
      ['a withdrawn request', { approval: 'pending' }, (expectedVersion: number) => views.withdraw('chart', { expectedVersion })],
      ['a decision', { approval: 'pending' }, (expectedVersion: number) => views.decide('chart', 'reject', 'no', { expectedVersion })],
      ['a revoked approval', { approval: 'approved', visibility: { kind: 'official' } }, (expectedVersion: number) => views.revoke('chart', { expectedVersion })],
    ] as const)('%s', (_name, more, write) => {
      it('over the conditions a colleague changed and put back does not let the next save go over them unasked (#4828)', async () => {
        const store = await mount([{ ...view(menuId), ...more }]);
        await edit('9');
        // Another person stores other conditions, then the first ones again: the same content, two versions on.
        store.rows.set('chart', { ...row(store)!, version: 3 });
        await act(async () => { views.refresh(); });
        await quiet();
        await act(async () => { expect(await write(3)).toMatchObject({ ok: true, value: { view: { version: 4 } } }); });
        await quiet();
        expect(screen()).toEqual({ ...OPEN, modified: true });
        expect([await save(), storedQ(store)]).toEqual(['conflict', '1']);
        expect([await confirmSave(), storedQ(store)]).toEqual(['saved', '9']);
      });

      it('with nothing stored in between lets the next save through', async () => {
        const store = await mount([{ ...view(menuId), ...more }]);
        await edit('9');
        await act(async () => { expect(await write(1)).toMatchObject({ ok: true, value: { view: { version: 2 } } }); });
        await quiet();
        expect([await save(), storedQ(store)]).toEqual(['saved', '9']);
      });
    });

    describe('two writes of this screen, one over the other, answered in the wrong order (#4828)', () => {
      type Held = ReturnType<typeof holdWrites>;
      const answeredBackwards = async (between: (held: Held) => Promise<unknown>, beforeLast: (held: Held, store: Store) => Promise<unknown> = async () => {}) => {
        const store = await mount([view(menuId), { ...view(menuId, 'second', '2'), version: 2 }]);
        await edit('9');
        const held = holdWrites(store);
        act(() => { void views.update('chart', { myMenu: true }, { expectedVersion: 1 }); });
        await held.store();
        await between(held);
        act(() => { void views.update('chart', { name: 'renamed' }, { expectedVersion: row(store)!.version }); });
        await held.store(1);
        await held.land(undefined, 1);
        await beforeLast(held, store);
        await held.land();
        held.free();
        expect(row(store)).toMatchObject({ name: 'renamed', myMenu: true });
        return store;
      };
      it('let the next save through when nobody stored anything in between', async () => {
        const store = await answeredBackwards(async () => {});
        expect([await save(), storedQ(store)]).toEqual(['saved', '9']);
      });
      // Both go over version 2, as the second write did.
      it.each([
        ['another view is renamed', async (held: Held) => {
          act(() => { void views.update('second', { name: 'other' }, { expectedVersion: 2 }); });
          await held.land(undefined, 1);
        }],
        ['a write that changes nothing is answered', async (held: Held, store: Store) => {
          act(() => { void views.update('chart', {}, { expectedVersion: 2 }); });
          await held.land({ ok: true, value: { view: { ...row(store)!, version: 2 }, canEdit: true } }, 1);
        }],
      ])('let the next save through when %s before the last answer', async (_name, beforeLast) => {
        const store = await answeredBackwards(async () => {}, beforeLast);
        expect([await save(), storedQ(store)]).toEqual(['saved', '9']);
      });
      it('do not when a colleague changed the conditions between them and put them back', async () => {
        const store = await answeredBackwards(async held => { await held.theirs({ page: [['q', '2']] }); await held.theirs({ page: [['q', '1']] }); });
        expect([await save(), storedQ(store)]).toEqual(['conflict', '1']);
      });
    });

    it('a write is judged by the version it was sent at, whatever the caller does with its options afterwards (#4828)', async () => {
      const store = await mount();
      await edit('9');
      store.rows.set('chart', { ...row(store)!, version: 3 });
      const held = holdWrites(store), options = { expectedVersion: 3 };
      act(() => { void views.update('chart', { name: 'renamed' }, options); });
      await held.store();
      options.expectedVersion = 1;
      await held.land();
      held.free();
      expect([await save(), storedQ(store)]).toEqual(['conflict', '1']);
    });

    describe.each(['before', 'after'])('an answer that comes %s the tab does', when => {
      it.each([
        ['a new name', 'update', () => views.update('chart', { name: 'renamed' }, { expectedVersion: 1 })],
        ['another visibility', 'setVisibility', () => views.setVisibility('chart', { kind: 'people', userIds: ['colleague'] }, { expectedVersion: 1 })],
        ['a request to make it official', 'requestOfficial', () => views.requestOfficial('chart', { expectedVersion: 1 })],
      ] as const)('%s after leaving the tab does not raise the record, so the next save conflicts and loses nothing', async (_name, method, write) => {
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
        expect([await save(), storedPanels(store), storedQ(store)]).toEqual(['conflict', 1, '1']);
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

    describe('a press while an overwrite of the view runs', () => {
      const DAY = { from: '2026-11-01T00:00:00', to: '2026-11-02T00:00:00' };
      const KINDS = {
        'a menu view': {
          id: 'chart', change: (n: number) => edit(String(n)), holds: (store: Store) => storedQ(store),
        },
        'a condition set': {
          id: 'set', change: (n: number) => move(() => { platform.setGlobal({ to: `2026-11-0${n}T00:00:00` }); }),
          holds: (store: Store) => { const set = store.rows.get('set')!; return set.kind === 'custom-group' ? null : set.context.to?.slice(9, 10); },
        },
      };
      type Kind = keyof typeof KINDS;
      const BOTH = Object.keys(KINDS) as Kind[];
      async function opened(kind: Kind) {
        supports = TIMED;
        const store = await mount([view(menuId), testSavedView({ id: 'set', name: 'set', kind: 'condition-set', context: DAY })]);
        if (kind === 'a condition set') await pick('set');
        return { store, ...KINDS[kind] };
      }

      it.each(BOTH)('is not sent over %s, and keeps the change on the screen for the next press after the answer', async kind => {
        const { store, id, change, holds } = await opened(kind);
        await change(8);
        const held = holdWrites(store), first = press();
        await change(9);
        const second = press();
        await quiet();
        expect([first.result, second.result, held.sentAt(), views.selected?.view.id, views.state.modified]).toEqual([undefined, 'saving', [1], id, true]);
        await held.land();
        expect([first.result, holds(store), views.state.modified]).toEqual(['saved', '8', true]);
        const third = press();
        await held.land();
        expect([third.result, held.sentAt(), holds(store), views.state.modified]).toEqual(['saved', [1, 2], '9', false]);
      });

      it.each<[string, true | { ok: false; reason: string } | undefined, number]>([
        ['is stored', undefined, 2], ['fails', { ok: false, reason: 'unavailable' }, 1], ['is refused', { ok: false, reason: 'forbidden' }, 1], ['throws', true, 1],
      ])('is free again once the overwrite %s', async (_name, ending, at) => {
        const store = await mount();
        await edit('8');
        const held = holdWrites(store);
        press();
        expect((await pressed()).result).toBe('saving');
        await held.land(ending);
        const next = press();
        await held.land();
        expect([next.result, held.sentAt()]).toEqual(['saved', [1, at]]);
      });

      it('is free again once the overwrite is a conflict', async () => {
        const store = await mount();
        await edit('8');
        await theirs(store);
        const held = holdWrites(store);
        act(() => { void views.startSave().overwrite().save(); });
        expect((await pressed()).result).toBe('saving');
        await held.land();
        const over = views.startSave().overwrite();
        expect(over.loss?.newerCopy?.version).toBe(2);
        act(() => { void over.save({ confirmedVersion: 2 }); });
        expect(held.sentAt()).toEqual([1, 2]);
      });

      it.each<[string, (store: Store) => unknown]>([
        ['a reload', store => reload(store)],
        ['a renewed session', () => renew()],
        ['another Scope', () => move(() => { platform.setGlobal({ scopeId: 'MEM2' }); })],
        ['a new pick', () => pick('chart')],
        ['another person signed in and this one again', async () => { signedIn = { ...session, user: { ...session.user, id: 'u2' } }; await renew(); expect(views.selected).toBeNull(); signedIn = session; await renew(); }],
        ['the tab closed and opened again', async () => { await open('b', at('2')); act(() => { tabs.forget('a'); }); await show('a', at('1')); }],
      ])('is sent after %s, though the overwrite before it is never answered', async (_name, begins) => {
        const store = await mount();
        await move(() => { shown.make(charts('x', 'y')); });
        const held = holdWrites(store);
        press();
        expect((await pressed()).result).toBe('saving');
        await begins(store);
        await edit('9');
        const next = press();
        await held.land(undefined, 1);
        expect([next.result, held.sentAt(), storedQ(store)]).toEqual(['saved', [1, 1], '9']);
      });

      it('is free again once the overwrite was answered while its tab was hidden, and not before', async () => {
        const store = await mount();
        await edit('8');
        const held = holdWrites(store);
        press();
        await open('b', at('2'));
        await show('a', at('8'));
        expect((await pressed()).result).toBe('saving');
        await open('b', at('2'));
        await held.land();
        await show('a', at('8'));
        await edit('9');
        const next = press();
        await held.land();
        expect([next.result, held.sentAt(), storedQ(store)]).toEqual(['saved', [1, 2], '9']);
      });

      it('asks nothing about what it would lose, and is refused also where the overwrite began while the person was asked', async () => {
        const store = await mount([{ ...view(menuId), savedScopeId: 'MEM2', context: { lineNames: ['L1'] } }]), held = holdWrites(store);
        const asked = views.startSave().overwrite();
        expect(asked.loss?.crossScope?.keys).toEqual(['line']);
        press();
        await quiet();
        expect(views.startSave().overwrite().loss).toBeNull();
        await act(async () => { expect(await asked.save()).toMatchObject({ ok: false, reason: 'unavailable', code: 'saving' }); });
        expect(held.sentAt()).toEqual([1]);
      });

      it('stays refused where the overwrite ended between the press and its write, since nothing was asked for the copy it left', async () => {
        const store = await mount(), held = holdWrites(store);
        press();
        const late = views.startSave().overwrite();
        await held.land();
        await act(async () => { expect(await late.save()).toMatchObject({ code: 'saving' }); });
        expect(held.sentAt()).toEqual([1]);
      });

      it('from the same save dialog is saved after the answer, over what the overwrite stored and nothing newer', async () => {
        const store = await mount();
        await edit('8');
        const held = holdWrites(store);
        press();
        await edit('9');
        const dialog = views.startSave();
        const submit = async () => { let result!: Awaited<ReturnType<SavedViews['saveToSelected']>>; await act(async () => { result = await dialog.overwrite().save(); }); return result.ok ? 'saved' : 'code' in result ? result.code : result.reason; };
        expect(await submit()).toBe('saving');
        await held.land();
        await held.theirs({ page: [['q', '7']] });
        held.free();
        expect([await submit(), storedQ(store)]).toEqual(['conflict', '7']);
      });

      it('is not in the way of «save as new»', async () => {
        const store = await mount(), held = holdWrites(store);
        press();
        await act(async () => { expect(await views.saveAs({ name: 'made', kind: 'menu-view' })).toMatchObject({ ok: true }); });
        await quiet();
        expect([held.sentAt(), store.rows.size]).toEqual([[1], 2]);
      });

      it('goes over the first one too when that was answered during a question about the second', async () => {
        const store = await mount();
        await edit('8');
        const held = holdWrites(store), first = press();
        await edit('9');
        const asked = views.startSave();
        await held.land();
        held.free();
        // Under #4745 C1, `asked` was captured at v1 before `first` landed at v2: unconfirmed save refuses, confirmed save writes v3.
        let second!: Awaited<ReturnType<SavedViews['saveToSelected']>>;
        await act(async () => {
          const over = asked.overwrite();
          expect(over.loss?.newerCopy?.version).toBe(2);
          expect(await over.save()).toMatchObject({ ok: false, reason: 'conflict' });
          second = await over.save({ confirmedVersion: 2 });
        });
        expect([first.result, second.ok, row(store)!.version, storedQ(store)]).toEqual(['saved', true, 3, '9']);
      });

      it('is sent while the overwrite of another tab with the same view runs', async () => {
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

    describe('no newer copy is taken while an own overwrite is on its way', () => {
      /** Saved from another Scope with a value of that one: nothing of it is shown here, and nothing here differs from the rest. */
      const ELSEWHERE = { savedScopeId: 'MEM2', context: { lineNames: ['L1'] } };
      const MINE: TableViewState = { groups: { basis: 'b', items: [{ id: 'u:3', label: 'Mine', members: ['m'] }] } };

      it.each([['is answered', true], ['fails', false]])('a press is refused, and the next one is a conflict, where another window saved from another Scope before the first one %s', async (_name, stores) => {
        const store = await mount();
        await edit('8');
        const held = holdWrites(store);
        press();
        if (stores) await held.store();
        const address = window.location.pathname + window.location.search;
        await open('b', at('2'));
        await held.theirs({ ...ELSEWHERE, page: [['q', '8']] });
        await show('a', address);
        expect((await pressed()).result).toBe('saving');
        await held.land(stores ? undefined : true);
        held.free();
        expect([await save(), row(store)!.context]).toEqual(['conflict', ELSEWHERE.context]);
      });

      it.each([
        ['nothing else', () => {}],
        ['a renewed session', () => renew()],
        ['another Scope', () => move(() => { platform.setGlobal({ scopeId: 'MEM2' }); })],
      ].flatMap(([name, change]) => [[name, 'after', change], [name, 'before', change]] as [string, string, () => unknown][]))('column groups that another window puts back stay, with %s %s this tab\'s own are stored and their answer is still awaited', async (_name, when, change) => {
        const store = await mount();
        await move(() => { regroup(MINE); });
        const held = holdWrites(store);
        press();
        await quiet();
        if (when === 'after') await held.store();
        await change();
        if (when === 'before') await held.store();
        const address = window.location.pathname + window.location.search;
        await open('b', at('2'));
        await held.theirs({ tables: { rows: GROUPED } });
        await show('a', address);
        await held.land();
        held.free();
        await edit('9');
        expect([await save(), row(store)!.tables]).toEqual(['conflict', { rows: GROUPED }]);
      });

      it.each([['with the stored panels', true], ['with the panels from before the save', false]])('an own answer after a renewed session does not raise the record begun there (%s on the screen)', async (_name, stored) => {
        const store = await mount();
        act(() => { shown.make(charts('x', 'y')); });
        const held = holdWrites(store);
        press();
        await quiet();
        if (stored) await held.store();
        await renew();
        expect(shown.panels).toEqual(stored ? charts('x', 'y') : chart);
        await held.land();
        held.free();
        await edit('9');
        expect([await save(), storedPanels(store), storedQ(store)]).toEqual(['conflict', 2, '1']);
      });

      it('a save pressed after a renewed session while an earlier overwrite is on its way: only confirmation writes over the newer copy', async () => {
        const store = await mount();
        await edit('8');
        const write = store.update.bind(store), answers: (() => void)[] = [];
        store.update = async (...args) => { const result = await write(...args); await new Promise<void>(done => { answers.push(done); }); return result; };
        press();
        await quiet();
        await renew();
        await write('chart', { page: [['q', '7']] }, { expectedVersion: 2 });
        // The renewed screen already knows v2 from the list: an unconfirmed save sends nothing and conflicts.
        const second = press();
        await quiet();
        expect(answers).toHaveLength(1);
        answers[0]!();
        await quiet();
        store.update = write;
        await act(async () => { views.refresh(); });
        await quiet();
        expect([second.result, await save(), await confirmSave(), storedQ(store)]).toEqual(['conflict', 'conflict', 'saved', '8']);
      });

      it('nor in a tab closed before the answer and opened again', async () => {
        const store = await mount();
        await move(() => { regroup(MINE); });
        const held = holdWrites(store);
        press();
        await open('b', at('2'));
        act(() => { tabs.forget('a'); });
        await show('a', at('1'));
        await held.land();
        await open('b', at('2'));
        await held.theirs({ tables: { rows: GROUPED } });
        held.free();
        await show('a', at('1'));
        await edit('9');
        expect([await save(), row(store)!.tables]).toEqual(['conflict', { rows: GROUPED }]);
      });

      it('and nothing is sent between the return and the page, also where the newer copy has no panels', async () => {
        const store = await mount();
        await open('b', at('2'));
        await theirs(store, { panels: null });
        outlet = false;
        await show('a', at('1'));
        expect([await save(), row(store)!.version]).toEqual(['unavailable', 2]);
      });

      it('nor when the page comes after an answer that failed', async () => {
        const store = await mount();
        await move(() => { regroup(MINE); });
        const held = holdWrites(store);
        press();
        await quiet();
        await held.store();
        await open('b', at('2'));
        await held.theirs({ tables: { rows: GROUPED } });
        outlet = false;
        await show('a', at('1'));
        await held.land(true);
        held.free();
        await move(() => { outlet = true; redraw(); });
        expect([await save(), row(store)!.tables]).toEqual(['conflict', { rows: GROUPED }]);
      });

      it('a list read after a conflict waits instead of sending while the list is read, and never raises the record', async () => {
        const store = await mount();
        await theirs(store, { ...ELSEWHERE });
        let list = () => {};
        store.listHold = new Promise(done => { list = done; });
        expect(await save()).toBe('conflict');
        const held = holdWrites(store);
        const next = views.startSave().overwrite();
        expect(next.waiting).not.toBeNull();
        expect(held.sentAt()).toEqual([]);
        await act(async () => { list(); });
        await quiet();
        const ready = await next.waiting!;
        expect(ready.loss?.newerCopy?.version).toBe(2);
        expect([await save(), held.sentAt(), row(store)!.context]).toEqual(['conflict', [], ELSEWHERE.context]);
      });

      describe('and the wait always ends', () => {
        /** Another window saves the conditions of this tab with other panels, the tab is left and comes back, and the next save goes over that copy. */
        async function takesTheNext(store: Store, q = '8') {
          await theirs(store, { page: [['q', q]], panels: charts('x', 'y') });
          await awayAndBack();
          await edit('9');
          expect([await save(), storedPanels(store), storedQ(store)]).toEqual(['saved', 2, '9']);
        }

        it.each<[string, true | { ok: false; reason: string }]>([
          ['fails', { ok: false, reason: 'unavailable' }], ['is refused', { ok: false, reason: 'forbidden' }], ['is a conflict', { ok: false, reason: 'conflict' }], ['throws', true],
        ])('where the overwrite %s', async (_name, ending) => {
          const store = await mount();
          await edit('8');
          const held = holdWrites(store);
          press();
          await quiet();
          await held.land(ending);
          held.free();
          await takesTheNext(store);
        });

        it.each<[string, () => unknown]>([['its session is renewed', () => renew()], ['its tab is closed', () => { act(() => { tabs.forget('a'); }); }]])('where %s in a hidden tab before it fails', async (_name, change) => {
          const store = await mount();
          await edit('8');
          const held = holdWrites(store);
          press();
          await open('b', at('2'));
          await change();
          await held.land(true);
          held.free();
          await show('a', at('8'));
          await takesTheNext(store);
        });
      });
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
        ['the shown tab', true], ['a hidden tab', true], ['a tab whose panels were left with a table that is not ready', true], ['a host without live tabs', false],
      ])('S1, S2: the view of the same id stays open there in %s, and no answer of the first store reaches it', async (where, mainTabs) => {
        const [first, other] = stores(), to = await mountOn(first, mainTabs), isShown = where === 'the shown tab' || !mainTabs, held = holdWrites(first);
        press();
        await quiet();
        if (!isShown) await open('b', at('3'));
        await to(other);
        if (isShown) expect(shown.panels).toEqual(chart);
        await held.land();
        expect([held.sentAt(), other.calls, storedQ(other)]).toEqual([[1], [], '2']);
        await theirs(other);
        if (where.startsWith('a tab')) tableReady = false;
        if (!isShown) await show('a', at('1'));
        expect(screen()).toEqual({ ...OPEN, modified: true });
        expect([await save(), other.rows.get('chart')!.version, storedQ(other)]).toEqual(['conflict', 2, '2']);
      });

      it.each([['with', true], ['without', false]])('S2: a version the first store reaches by a late answer goes over nothing there, in a host %s live tabs', async (_name, mainTabs) => {
        const first = createFakeSavedViewStore([view(menuId)]), other = createFakeSavedViewStore([view(menuId, 'chart', '2', 1, { version: 2 })]), to = await mountOn(first, mainTabs);
        await edit('9');
        const held = holdWrites(first), late = press();
        await to(other);
        const before = keptVersions();
        expect(before).toHaveLength(mainTabs ? 1 : 0);
        await held.land();
        expect([late.result, first.rows.get('chart')!.version, keptVersions()]).toEqual(['saved', 2, before]);
        expect([await save(), other.rows.get('chart')!.version, storedQ(other)]).toEqual(['conflict', 2, '2']);
      });

      it.each([['with', true], ['without', false]])('S2: a version the first store reached before by a finished save goes over nothing there, in a host %s live tabs', async (_name, mainTabs) => {
        const first = createFakeSavedViewStore([view(menuId)]), other = createFakeSavedViewStore([view(menuId, 'chart', '2', 1, { version: 3 })]), to = await mountOn(first, mainTabs);
        await edit('9');
        expect(await save()).toBe('saved');
        await to(other);
        expect(screen()).toEqual({ ...OPEN, modified: true });
        expect([await save(), other.rows.get('chart')!.version, storedQ(other), first.rows.get('chart')!.version]).toEqual(['conflict', 3, '2', 2]);
      });

      it('S3: has the view without its column groups: a late answer of the first store writes nothing there, and raises nothing after a return', async () => {
        const first = createFakeSavedViewStore([view(menuId)]), other = createFakeSavedViewStore([withTables({})]), to = await mountOn(first), held = holdWrites(first);
        press();
        await to(other);
        await awayAndBack();
        await held.land();
        expect([first.rows.get('chart')!.version, other.calls, row(other)!.tables]).toEqual([2, [], {}]);
        await theirs(other);
        expect([await save(), row(other)!.tables]).toEqual(['conflict', {}]);
      });

      it('the first store taken away and given back while a save is on its way is the same one: the next save goes through', async () => {
        window.history.replaceState(null, '', at('1'));
        const treeOf = (store?: Store) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry} {...(store && { savedViews: store })} mainTabs={false}><Frame /></PlatformProvider></I18nProvider>;
        const store = createFakeSavedViewStore([view(menuId)]), { rerender } = render(treeOf(store));
        await waitFor(() => expect(views.status).toBe('ready'));
        await pick('chart');
        const held = holdWrites(store);
        press();
        await quiet();
        await move(() => { rerender(treeOf()); });
        await held.land();
        held.free();
        await move(() => { rerender(treeOf(store)); });
        await waitFor(() => expect(views.status).toBe('ready'));
        await edit('9');
        expect([held.sentAt(), await save(), storedQ(store)]).toEqual([[1], 'saved', '9']);
        // Without live tabs no version is kept in the window, as before #4523.
        expect(keptVersions()).toEqual([]);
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
      // Only confirmation writes over the newer copy (#4745).
      expect([await confirmSave(), storedQ(store)]).toEqual(['saved', '9']);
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

    describe('two things that could move the record while an overwrite has no answer', () => {
      const MINE: TableViewState = { groups: { basis: 'b', items: [{ id: 'u:3', label: 'Mine', members: ['m'] }] } };
      /** The person gives the view a new name over the copy the list has now. */
      const rename = async (store: Store) => { act(() => { void views.update('chart', { name: 'renamed' }, { expectedVersion: row(store)!.version }); }); await quiet(); };
      const X = chart, Y = charts('x', 'y');

      it('F1: a new name over the old condition a colleague put back, answered before the save and after the tab was left', async () => {
        const store = await mount();
        await edit('8');
        const held = holdWrites(store);
        press();
        await held.store();
        await held.theirs({ page: [['q', '1']] });
        await move(() => { views.refresh(); });
        await rename(store);
        await held.store(1);
        await open('b', at('2'));
        await held.land(undefined, 1);
        await held.land();
        held.free();
        await show('a', at('8'));
        expect([await save(), storedQ(store), row(store)!.name]).toEqual(['conflict', '1', 'renamed']);
      });

      it('F1b: the same new name in the tab that is shown', async () => {
        const store = await mount();
        await edit('8');
        const held = holdWrites(store);
        press();
        await held.store();
        await held.theirs({ page: [['q', '1']] });
        await move(() => { views.refresh(); });
        await rename(store);
        await held.land(undefined, 1);
        await held.land();
        held.free();
        expect([await save(), storedQ(store)]).toEqual(['conflict', '1']);
      });

      it('F2: a board pane whose store is replaced keeps the version it had, and no answer of the first store raises it', async () => {
        const [first, other] = [createFakeSavedViewStore([view(menuId)]), createFakeSavedViewStore([view(menuId, 'chart', '2', 1, { version: 2 })])], adapter = testAdapter({ session: () => session });
        const paneMenu = 'plain', screenOf = { menuId: paneMenu, params: {}, query: '?v=1&q=1' };
        const tree = (store: Store) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={store} mainTabs={false}><PaneScreenProvider paneId="p" screen={screenOf} onChange={() => {}} onLeave={() => {}}><Frame /></PaneScreenProvider></PlatformProvider></I18nProvider>;
        for (const store of [first, other]) store.rows.set('chart', { ...store.rows.get('chart')!, menuId: paneMenu } as never);
        window.history.replaceState(null, '', at('1'));
        const { rerender } = render(tree(first));
        await waitFor(() => expect(views.status).toBe('ready'));
        await pick('chart');
        const held = holdWrites(first);
        press();
        await move(() => { rerender(tree(other)); });
        await held.land();
        expect([views.selected?.view.version, first.rows.get('chart')!.version]).toEqual([2, 2]);
        // The new store reached the same number with another condition, which this pane never showed.
        expect(new URLSearchParams(window.location.search).get('q')).toBe('1');
        expect([await save(), storedQ(other)]).toEqual(['conflict', '2']);
      });

      it('F4b: column groups put back while the store was another one and is this one again', async () => {
        const adapter = testAdapter({ session: () => session }), first = createFakeSavedViewStore([view(menuId)]), other = createFakeSavedViewStore([view(menuId)]);
        const tree = (now: Store) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={now} mainTabs><Tabs /><Frame /></PlatformProvider></I18nProvider>;
        window.history.replaceState(null, '', at('1'));
        const { rerender } = render(tree(first));
        await waitFor(() => expect(views.status).toBe('ready'));
        act(() => { tabs.setSeveral(true); });
        await pick('chart');
        await move(() => { regroup(MINE); });
        const held = holdWrites(first);
        press();
        await held.store();
        for (const store of [other, first]) await move(() => { rerender(tree(store)); });
        await open('b', at('2'));
        await held.theirs({ tables: { rows: GROUPED } });
        await show('a', at('1'));
        await held.land();
        held.free();
        expect([await save(), row(first)!.tables]).toEqual(['conflict', { rows: GROUPED }]);
      });

      it('F5: a condition set of no Scope with a value this menu cannot edit, saved again from another Scope: the next press asks', async () => {
        supports = TIMED;
        const DAY = { from: '2026-11-01T00:00:00', to: '2026-11-02T00:00:00' };
        const store = await mount([view(menuId), testSavedView({ id: 'set', name: 'set', kind: 'condition-set', context: { ...DAY, lineNames: ['L1'] } })]);
        const lines = () => { const set = store.rows.get('set')!; return set.kind === 'custom-group' ? null : set.context.lineNames; };
        await move(() => { platform.setGlobal({ scopeId: 'MEM' }); });
        await pick('set');
        const held = holdWrites(store);
        press();
        await held.store();
        await move(() => { platform.setGlobal({ scopeId: 'MEM2' }); });
        const second = await pressed();
        await held.land();
        expect([second.result, held.sentAt(), lines()]).toEqual(['saving', [1], ['L1']]);
        expect(views.startSave().overwrite().loss?.crossScope?.keys).toEqual(['line']);
      });

      it('F6a: a chart saved over unreadable panels and taken away again before a renewal: the store and the screen agree', async () => {
        const store = await mount();
        store.rows.set('chart', { ...row(store)!, panels: null, panelsUnreadable: true });
        await move(() => { views.refresh(); shown.make(null); });
        await pick('chart');
        await move(() => { shown.make(X); });
        const held = holdWrites(store);
        press();
        await move(() => { shown.make(null); });
        const second = await pressed();
        await held.store();
        await renew();
        await held.land();
        held.free();
        expect([second.result, held.sentAt(), shown.panels]).toEqual(['saving', [1], X]);
        await edit('9');
        expect([await save(), row(store)!.panels, storedQ(store)]).toEqual(['conflict', X, '1']);
      });

      it('F6b: an answer reaches the record of one renewal, not that of the next', async () => {
        const store = await mount(), { list } = store;
        const old = { views: await list({ userId: session.user.id, menuId }), sets: await list({ userId: session.user.id, menuId: null }) };
        await move(() => { shown.make(Y); });
        const held = holdWrites(store);
        press();
        await held.store();
        await renew();
        expect(shown.panels).toEqual(Y);
        await move(() => { shown.make(X); });
        const over = views.startSave().overwrite();
        expect(over.loss?.newerCopy?.version).toBe(2);
        act(() => { void over.save({ confirmedVersion: 2 }); });
        await held.store(1);
        store.list = async ({ menuId: of }) => of === null ? old.sets : old.views;
        await renew();
        expect(shown.panels).toEqual(X);
        await held.land(undefined, 1);
        await held.land();
        held.free();
        store.list = list;
        await edit('9');
        // Under #4745 Rule 1 (C3), the store already observed v2 while the stale list returned v1: direct saveToSelected does not dispatch at v1 and returns list-unread (unavailable).
        expect([await save(), row(store)!.panels, storedQ(store)]).toEqual(['unavailable', X, '1']);
      });

      it('F7: two renewals during one save end in a conflict until confirmed', async () => {
        const store = await mount();
        await edit('8');
        const held = holdWrites(store);
        press();
        await held.store();
        await renew();
        await renew();
        await held.land();
        held.free();
        await edit('9');
        expect([await save(), storedQ(store), views.state.modified]).toEqual(['conflict', '8', true]);
        expect([await confirmSave(), storedQ(store)]).toEqual(['saved', '9']);
      });

      it('F7 of the first review: an own new name answered before the save it followed ends in a conflict until confirmed', async () => {
        const store = await mount();
        await edit('8');
        const held = holdWrites(store);
        press();
        await held.store();
        await rename(store);
        await held.land(undefined, 1);
        await held.land();
        held.free();
        await edit('9');
        expect([await save(), storedQ(store), row(store)!.name, views.state.modified]).toEqual(['conflict', '8', 'renamed', true]);
        expect([await confirmSave(), storedQ(store)]).toEqual(['saved', '9']);
      });

      it.each(['rename only', 'after an own overwrite conflicted while hidden', 'after an own overwrite stored and lost its answer'] as const)('RECHECK2 F1 (%s): a rename answered while the tab is hidden conflicts and keeps the colleague\'s condition and version', async mode => {
        const store = await mount();
        await edit('8');
        const held = holdWrites(store);
        if (mode !== 'rename only') {
          press();
          if (mode === 'after an own overwrite stored and lost its answer') await held.store();
        }
        if (mode !== 'after an own overwrite stored and lost its answer') await held.theirs({ page: [['q', '6']] });
        await held.theirs({ page: [['q', '1']] });
        await move(() => { views.refresh(); });
        await rename(store);
        await open('b', at('2'));
        if (mode === 'after an own overwrite conflicted while hidden') await held.land();
        if (mode === 'after an own overwrite stored and lost its answer') await held.land(true);
        await held.land();
        held.free();
        await show('a', at('8'));
        expect([await save(), storedQ(store), row(store)!.version, row(store)!.name]).toEqual(['conflict', '1', 4, 'renamed']);
      });

      it('RECHECK2 F2: a renewed tab conflicts instead of overwriting saved column groups with another tab\'s table preferences', async () => {
        const OTHER: TableViewState = { groups: { basis: 'b', items: [{ id: 'u:4', label: 'Other', members: ['m'] }] } };
        const store = await mount();
        await move(() => { regroup(MINE); });
        await edit('8');
        const held = holdWrites(store);
        press();
        await held.store();
        await edit('9');
        await open('b', at('2'));
        await move(() => { regroup(OTHER); });
        await renew();
        await show('a', at('9'));
        await held.land();
        held.free();
        expect([await save(), row(store)!.tables, row(store)!.version]).toEqual(['conflict', { rows: MINE }, 2]);
      });

      it.each([
        ['the person\'s own setting in another tab', false, 'saved', { rows: { groups: { basis: 'b', items: [{ id: 'u:4', label: 'Other', members: ['m'] }] } } }, '9'],
        ['a colleague\'s groups in the same order', true, 'conflict', { rows: THEIR_GROUPS }, '8'],
      ] as const)('groups Y saved, X set in another tab, answer after tab return (%s)', async (_name, colleague, result, tables, q) => {
        const OTHER: TableViewState = { groups: { basis: 'b', items: [{ id: 'u:4', label: 'Other', members: ['m'] }] } };
        const store = await mount();
        await move(() => { regroup(MINE); });
        await edit('8');
        const held = holdWrites(store);
        press();
        await held.store();
        if (colleague) await held.theirs({ tables: { rows: THEIR_GROUPS } });
        await edit('9');
        await open('b', at('2'));
        await move(() => { regroup(OTHER); });
        await show('a', at('9'));
        await held.land();
        held.free();
        expect([await save(), row(store)!.tables, storedQ(store)]).toEqual([result, tables, q]);
      });

      it('RECHECK2 F3: a renewed tab whose page applies handed panels later conflicts and keeps both saved charts', async () => {
        const store = await mount();
        await move(() => { shown.make(Y); });
        await edit('8');
        const held = holdWrites(store);
        press();
        await held.store();
        await edit('9');
        await open('b', at('2'));
        await renew();
        panelsWait = true;
        await show('a', at('9'));
        await held.land();
        held.free();
        expect([await save(), storedPanels(store), storedQ(store)]).toEqual(['conflict', 2, '8']);
      });

      it('RECHECK3 1: a late page registration that defers applying handed panels conflicts and keeps the colleague\'s graph', async () => {
        const store = await mount();
        await edit('8');
        await open('b', at('2'));
        await store.update('chart', { page: [['q', '6']], panels: Y }, { expectedVersion: 1 });
        outlet = false;
        await show('a', at('8'));
        await edit('6');
        panelsWait = true;
        outlet = true;
        await move(() => { redraw(); });
        expect([await save(), storedPanels(store), storedQ(store)]).toEqual(['conflict', 2, '6']);
        await move(() => { arrivePanels(); });
        await edit('7');
        expect([await save(), storedPanels(store), storedQ(store)]).toEqual(['saved', 2, '7']);
      });

      it('RECHECK3 2: an own answer does not credit a returning page that defers applying handed panels', async () => {
        const store = await mount();
        await move(() => { shown.make(Y); });
        await edit('8');
        const held = holdWrites(store);
        press();
        await held.store();
        await edit('9');
        await open('b', at('2'));
        panelsWait = true;
        await show('a', at('9'));
        await held.land();
        held.free();
        expect([await save(), storedPanels(store), storedQ(store)]).toEqual(['conflict', 2, '8']);
      });

      it('RECHECK3 3: an explicit pick whose page defers applying handed panels conflicts until the panels are applied', async () => {
        const second = { ...view(menuId), id: 'second', name: 'second', panels: Y };
        const store = await mount([view(menuId), second]);
        panelsWait = true;
        await pick('second');
        expect([await save(), storedPanels(store, 'second')]).toEqual(['conflict', 2]);
        await move(() => { arrivePanels(); });
        expect([await save(), storedPanels(store, 'second')]).toEqual(['saved', 2]);
      });

      it.each(['none', 'renewal', 'scope', 'close-reopen'] as const)('FIX2 1 (%s): own answer does not credit a page that registers its panels late', async between => {
        const store = await mount();
        await move(() => { shown.make(Y); });
        await edit('8');
        const held = holdWrites(store);
        press();
        await held.store();
        await edit('9');
        await open('b', at('2'));
        if (between === 'renewal') await renew();
        if (between === 'scope') await move(() => { platform.setGlobal({ scopeId: 'MEM2' }); });
        if (between === 'close-reopen') act(() => { tabs.forget('a'); });
        outlet = false;
        await show('a', at('9'));
        panelsWait = true;
        outlet = true;
        await move(() => { redraw(); });
        await held.land();
        held.free();
        const beforeCalls = store.calls.length;
        expect([await save(), store.calls.length, storedPanels(store), storedQ(store)]).toEqual(['conflict', beforeCalls, 2, '8']);
        // Pending hand-over asks for the copy it would overwrite; only confirming that version sends it (#4523, #4745).
        const over = views.startSave().overwrite();
        expect(over.loss?.newerCopy?.version).toBe(2);
        expect([await confirmSave(), storedQ(store)]).toEqual(['saved', '9']);
      });

      it.each(['none', 'renewal', 'scope', 'close-reopen'] as const)('FIX2 2 (%s): explicit pick before any panel registration asks while the late page defers onOpen, and saves when no slot is registered', async between => {
        const second = { ...view(menuId), id: 'second', name: 'second', panels: Y };
        const store = createFakeSavedViewStore([view(menuId), second]);
        outlet = false;
        draw(store, at('1'));
        await waitFor(() => expect(views.status).toBe('ready'));
        await quiet();
        await pick('second');
        if (between === 'none') {
          // Without any panel slot registered, panels are not written and saving goes through.
          await edit('8');
          expect([await save(), storedPanels(store, 'second')]).toEqual(['saved', 2]);
          await pick('second');
        }
        if (between === 'renewal') await renew();
        if (between === 'scope') await move(() => { platform.setGlobal({ scopeId: 'MEM2' }); });
        if (between === 'close-reopen') {
          await open('b', at('2'));
          act(() => { tabs.forget('a'); });
          await show('a', at('1'));
        }
        panelsWait = true;
        outlet = true;
        await move(() => { redraw(); });
        const beforeCalls = store.calls.length;
        expect([await save(), store.calls.length, storedPanels(store, 'second')]).toEqual(['conflict', beforeCalls, 2]);
        const over = views.startSave().overwrite();
        expect(over.loss?.newerCopy?.version).toBe(store.rows.get('second')!.version);
        expect([await confirmSave(), storedPanels(store, 'second')]).toEqual(['saved', 0]);
      });

      it('FIX2 3: a returning page with deferred onOpen shares the in-flight overwrite and never sends a second one', async () => {
        const store = await mount();
        await edit('8');
        const held = holdWrites(store);
        press();
        await open('b', at('2'));
        panelsWait = true;
        await show('a', at('8'));
        let secondResult!: Awaited<ReturnType<SavedViews['saveToSelected']>>;
        await act(async () => { secondResult = await views.saveToSelected(); });
        expect([secondResult.ok ? 'saved' : 'code' in secondResult ? secondResult.code : secondResult.reason, held.sentAt().length]).toEqual(['saving', 1]);
        await held.land();
        held.free();
        expect([await save(), storedPanels(store)]).toEqual(['conflict', 1]);
      });

      it('MERGE1 1: a screen that never gives back its panels asks on the first save, stores once confirmed, and asks nothing on the next save', async () => {
        const store = createFakeSavedViewStore([view(menuId)]);
        panelsWait = true;
        draw(store, at('1'));
        await waitFor(() => expect(views.status).toBe('ready'));
        await quiet();
        await pick('chart');
        await edit('8');
        const beforeCalls = store.calls.length;
        expect([await save(), store.calls.length, storedPanels(store), storedQ(store)]).toEqual(['conflict', beforeCalls, 1, '1']);
        const first = views.startSave().overwrite();
        expect(first.loss?.newerCopy).toMatchObject({ version: 1, removedPanels: [chart.instances[0]] });
        // Declining or calling without the version leaves the hand-over pending and sends nothing.
        await act(async () => { expect(await first.save()).toEqual({ ok: false, reason: 'conflict' }); });
        expect(store.calls.length).toBe(beforeCalls);
        await act(async () => { expect(await first.save({ confirmedVersion: 1 })).toMatchObject({ ok: true }); });
        await quiet();
        expect([storedPanels(store), storedQ(store), row(store)!.version]).toEqual([0, '8', 2]);
        await edit('9');
        expect(views.startSave().overwrite().loss).toBeNull();
        expect([await save(), storedQ(store), row(store)!.version]).toEqual(['saved', '9', 3]);
      });

      it('MERGE1 2: another person\'s newer copy and a pending hand-over at once ask one question about the newer copy and send at that version once confirmed', async () => {
        const store = await mount();
        await open('b', at('2'));
        await theirs(store, { page: [['q', '6']], panels: Y });
        panelsWait = true;
        await show('a', at('1'));
        await edit('8');
        const beforeCalls = store.calls.length;
        expect([await save(), store.calls.length, storedPanels(store), storedQ(store)]).toEqual(['conflict', beforeCalls, 2, '6']);
        const over = views.startSave().overwrite();
        expect(over.loss?.newerCopy).toMatchObject({ version: 2, removedPanels: Y.instances });
        await act(async () => { expect(await over.save({ confirmedVersion: 2 })).toMatchObject({ ok: true }); });
        await quiet();
        expect([store.calls.length, storedQ(store), row(store)!.version]).toEqual([beforeCalls + 1, '8', 3]);
        await edit('9');
        expect(views.startSave().overwrite().loss).toBeNull();
        expect([await save(), storedQ(store), row(store)!.version]).toEqual(['saved', '9', 4]);
      });

      it.each(['tab return', 'renewal', 'Scope change', 'same-screen pick'] as const)('MERGE1 3 (%s): when the question is open and the view is handed again, the old confirmation sends nothing', async how => {
        const store = createFakeSavedViewStore([view(menuId)]);
        panelsWait = true;
        draw(store, at('1'));
        await waitFor(() => expect(views.status).toBe('ready'));
        await quiet();
        await pick('chart');
        await edit('8');
        const over = views.startSave().overwrite();
        expect(over.loss?.newerCopy?.version).toBe(1);
        if (how === 'tab return') {
          await open('b', at('2'));
          await show('a', at('8'));
        } else if (how === 'renewal') {
          await renew();
        } else if (how === 'Scope change') {
          await move(() => { platform.setGlobal({ scopeId: 'MEM2' }); });
        } else {
          await pick('chart');
        }
        const beforeCalls = store.calls.length;
        let result!: Awaited<ReturnType<typeof over.save>>;
        await act(async () => { result = await over.save({ confirmedVersion: 1 }); });
        await quiet();
        expect(result.ok).toBe(false);
        if (how === 'same-screen pick') expect(result).toEqual({ ok: false, reason: 'conflict', code: 'newer-copy' });
        else expect(result).toEqual({ ok: false, reason: 'unavailable' });
        expect([store.calls.length, storedQ(store), storedPanels(store)]).toEqual([beforeCalls, '1', 1]);
      });

      it('FIX3 C1: a vacated panel slot still asks for a captured overwrite whose patch writes panels', async () => {
        const store = await mount();
        await move(() => { shown.make(Y); });
        await edit('8');
        const held = holdWrites(store);
        press();
        await held.store();
        await edit('9');
        await open('b', at('2'));
        outlet = false;
        await show('a', at('9'));
        panelsWait = true;
        outlet = true;
        await move(() => { redraw(); });
        await held.land();
        held.free();
        // Start save while the slot is registered (captures panels = null), then unregister slot before evaluating overwrite.
        const started = views.startSave();
        outlet = false;
        await move(() => { redraw(); });
        const over = started.overwrite();
        expect(over.loss?.newerCopy?.version).toBe(2);
        const beforeCalls = store.calls.length;
        let result!: Awaited<ReturnType<typeof over.save>>;
        await act(async () => { result = await over.save(); });
        outlet = true;
        expect([result, store.calls.length, storedPanels(store)]).toEqual([{ ok: false, reason: 'conflict' }, beforeCalls, 2]);
      });

      it('FIX3 C2: a replacement handover voids an earlier consent even after the replacement has already settled, while the same handover settling keeps it valid', async () => {
        const store = createFakeSavedViewStore([view(menuId)]);
        panelsWait = true;
        draw(store, at('1'));
        await waitFor(() => expect(views.status).toBe('ready'));
        await quiet();
        await pick('chart');
        await edit('8');
        const over = views.startSave().overwrite();
        expect(over.loss?.newerCopy?.version).toBe(1);
        // Repick the same view (creates replacement handover H2) AND let H2 settle before answering the original prompt.
        await pick('chart');
        await move(() => { arrivePanels(); });
        const beforeCalls = store.calls.length;
        let result!: Awaited<ReturnType<typeof over.save>>;
        await act(async () => { result = await over.save({ confirmedVersion: 1 }); });
        await quiet();
        expect([result, store.calls.length, storedPanels(store)]).toEqual([{ ok: false, reason: 'conflict', code: 'newer-copy' }, beforeCalls, 1]);

        // Contrast: when the SAME handover H settles before answering, the consent remains valid.
        await move(() => { shown.make(null); });
        panelsWait = true;
        await pick('chart');
        await edit('7');
        const sameOver = views.startSave().overwrite();
        expect(sameOver.loss?.newerCopy?.version).toBe(1);
        await move(() => { arrivePanels(); });
        await act(async () => { result = await sameOver.save({ confirmedVersion: 1 }); });
        await quiet();
        expect([result.ok, storedQ(store)]).toEqual([true, '7']);
      });

      it.each([
        ['saveAs', 'saveAs'],
        ['overwrite', 'saveAs'],
        ['saveAs', 'overwrite'],
      ] as const)('FIX3 B (%s -> %s): Table B save answer ordering across view IDs (hidden, returned, same mount, newer refused, edited after)', async (first, second) => {
        // Dedicated tab-work-backed page so panels keep their `lifetime` across tab switches just like `useWorkspacePanels`.
        type KeptPanels = { value: MenuViewPanels | null; lifetime: object; viewId: string | null; heldBy: string | null; stored: MenuViewPanels | null };
        let keptCtrl!: { edit: (next: MenuViewPanels | null) => void; state: () => KeptPanels };
        function KeptPage() {
          const work = useTabWork<KeptPanels>();
          const [st, setSt] = useState<KeptPanels>(() => work?.left ?? { value: null, lifetime: {}, viewId: null, heldBy: null, stored: null });
          const stRef = useRef(st);
          const unsaved: UnsavedPanels | null = st.value !== null && JSON.stringify(st.value) !== JSON.stringify(st.stored) ? 'costly' : null;
          const keep = (next: KeptPanels) => {
            stRef.current = next;
            const u = next.value !== null && JSON.stringify(next.value) !== JSON.stringify(next.stored);
            work?.keep(next, u);
          };
          useLayoutEffect(() => { keep(st); });
          keptCtrl = {
            edit: next => { const u = { ...stRef.current, value: next }; setSt(u); keep(u); },
            state: () => stRef.current,
          };
          useSavedViewPanels({
            value: st.value,
            lifetime: st.lifetime,
            unsaved,
            staysInTab: true,
            awaitsView: () => {
              const cur = stRef.current;
              const u = cur.value !== null && JSON.stringify(cur.value) !== JSON.stringify(cur.stored);
              return work?.left !== undefined && (u || (cur.viewId !== null && cur.heldBy !== null && cur.viewId !== cur.heldBy));
            },
            current: () => ({ viewId: stRef.current.viewId, heldBy: stRef.current.heldBy, unsaved: stRef.current.value !== null && JSON.stringify(stRef.current.value) !== JSON.stringify(stRef.current.stored) ? 'costly' : null }),
            onOpen: (outcome, viewId) => {
              if (outcome === 'unreadable') return;
              const next: KeptPanels = { value: outcome, lifetime: {}, viewId: viewId ?? null, heldBy: viewId ?? null, stored: outcome };
              setSt(next); keep(next);
            },
            onViewIdChange: (viewId, stored) => {
              const cur = stRef.current;
              const next: KeptPanels = stored === undefined
                ? { ...cur, viewId }
                : { ...cur, viewId, heldBy: viewId ?? cur.heldBy, stored };
              setSt(next); keep(next);
            },
          });
          return null;
        }
        function KeptFrame() {
          platform = useHostPlatform();
          views = useSavedViews();
          const tab = useTabKey();
          const m = platform.route!.menu.id;
          useSavedViewSupport(supports[m]!);
          return <KeptPage key={JSON.stringify([tab, m])} />;
        }
        const runScenario = async (
          pair: readonly ['saveAs' | 'overwrite', 'saveAs' | 'overwrite'],
          order: 'newer-first' | 'older-first' | 'newer-refused',
          where: 'both-hidden' | 'newer-hidden-older-returned' | 'newer-shown-older-hidden' | 'same-mount',
          editAfter = false,
        ) => {
          cleanup();
          const store = createFakeSavedViewStore([view(menuId)]);
          window.history.replaceState(null, '', at('1'));
          render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => signedIn })} registry={registry} savedViews={store} mainTabs><Tabs /><KeptFrame /></PlatformProvider></I18nProvider>);
          await waitFor(() => expect(views.status).toBe('ready'));
          await quiet();
          await pick('chart');
          const pending: { run: () => Promise<unknown>; fail: () => void }[] = [];
          const origSave = store.save.bind(store);
          const origUpdate = store.update.bind(store);
          vi.spyOn(store, 'save').mockImplementation(draft => new Promise(resolve => {
            pending.push({ run: async () => resolve(await origSave(draft)), fail: () => resolve({ ok: false, reason: 'unavailable' }) });
          }));
          vi.spyOn(store, 'update').mockImplementation((id, patch, opts) => new Promise(resolve => {
            pending.push({ run: async () => resolve(await origUpdate(id, patch, opts)), fail: () => resolve({ ok: false, reason: 'unavailable' }) });
          }));
          const one = charts('chart-1');
          const two = charts('chart-1', 'chart-2');
          const three = charts('chart-1', 'chart-2', 'chart-3');
          const four = charts('chart-1', 'chart-2', 'chart-3', 'chart-4');
          const send = (kind: 'saveAs' | 'overwrite', name: string) => {
            let p!: Promise<unknown>;
            act(() => { p = kind === 'saveAs' ? views.saveAs({ name, kind: 'menu-view' }) : views.saveToSelected(); });
            return p;
          };
          // Send #1 with `two`
          await move(() => { keptCtrl.edit(two); });
          const p1 = send(pair[0], 'copy-1');
          // For overwrite/overwrite, #1 must not block #2? Actually overwrite/overwrite is serialized per record (`saving`), so only send #2 overwrite if #1 is saveAs.
          await move(() => { keptCtrl.edit(three); });
          const p2 = send(pair[1], 'copy-2');
          if (editAfter) await move(() => { keptCtrl.edit(four); });

          if (where === 'both-hidden' || where === 'newer-hidden-older-returned') await open('b', at('2'));
          const deliver = async (idx: number, fail = false) => {
            await act(async () => { if (fail) pending[idx]!.fail(); else await pending[idx]!.run(); });
            await quiet();
          };
          // Under Plan A, Save As reaches panels only when shown, same mount, unmoved and not cancelled.
          // #1 is always moved (because #2 bumped intent). #2 reaches panels if overwrite, or if saveAs while shown on same mount.
          const secondReaches = order !== 'newer-refused' && (
            pair[1] === 'overwrite'
            || where === 'same-mount'
            || (where === 'newer-shown-older-hidden' && order === 'newer-first')
          );
          const firstReaches = pair[0] === 'overwrite';

          if (order === 'newer-first') {
            await deliver(1);
            await act(async () => { await p2; });
            if (where === 'newer-hidden-older-returned') await show('a', at('1'));
            if (where === 'newer-shown-older-hidden') await open('b', at('2'));
            await deliver(0);
            await act(async () => { await p1; });
            if (where === 'both-hidden' || where === 'newer-shown-older-hidden') await show('a', at('1'));
            if (secondReaches) {
              expect(views.unsavedPanels).toBe(editAfter ? 'costly' : null);
              expect(keptCtrl.state().stored).toEqual(three);
            } else if (firstReaches) {
              // #2 Save As reached nothing, so it did not block #1 overwrite!
              expect(keptCtrl.state().stored).toEqual(two);
              expect(views.unsavedPanels).toBe('costly');
            } else {
              expect(keptCtrl.state().stored).toEqual(one);
              expect(views.unsavedPanels).toBe('costly');
            }
          } else if (order === 'older-first') {
            await deliver(0);
            await act(async () => { await p1; });
            if (where === 'newer-hidden-older-returned') await show('a', at('1'));
            if (where === 'newer-shown-older-hidden') await open('b', at('2'));
            await deliver(1);
            await act(async () => { await p2; });
            if (where === 'both-hidden' || where === 'newer-shown-older-hidden') await show('a', at('1'));
            if (secondReaches) {
              expect(views.unsavedPanels).toBe(editAfter ? 'costly' : null);
              expect(keptCtrl.state().stored).toEqual(three);
            } else if (firstReaches) {
              expect(keptCtrl.state().stored).toEqual(two);
              expect(views.unsavedPanels).toBe('costly');
            } else {
              expect(keptCtrl.state().stored).toEqual(one);
              expect(views.unsavedPanels).toBe('costly');
            }
          } else {
            // Newer refused: older (#1) applies only if it is an overwrite (saveAs #1 was moved by #2).
            await deliver(1, true);
            await act(async () => { await p2; });
            if (where === 'newer-hidden-older-returned') await show('a', at('1'));
            if (where === 'newer-shown-older-hidden') await open('b', at('2'));
            await deliver(0);
            await act(async () => { await p1; });
            if (where === 'both-hidden' || where === 'newer-shown-older-hidden') await show('a', at('1'));
            expect(keptCtrl.state().stored).toEqual(firstReaches ? two : one);
            expect(views.unsavedPanels).toBe('costly');
          }
          // Selection never moves when Save As arrives while hidden or after a tab return.
          if ((where === 'both-hidden' || where === 'newer-hidden-older-returned') && pair[1] === 'saveAs') expect(views.selected?.view.id).toBe('chart');
        };

        const pair = [first, second] as const;
        for (const order of ['newer-first', 'older-first', 'newer-refused'] as const) {
          for (const where of ['both-hidden', 'newer-hidden-older-returned', 'newer-shown-older-hidden', 'same-mount'] as const) {
            await runScenario(pair, order, where, false);
          }
        }
        // Panels edited after the later save stay unsaved.
        await runScenario(pair, 'newer-first', 'both-hidden', true);
        await runScenario(pair, 'newer-first', 'newer-hidden-older-returned', true);
      });

      describe('IMPL4 red tests (#4523)', () => {
        it('T2 (H1): shown condition-set overwrite leaves unsavedPanels costly even when the next list read fails', async () => {
          supports = TIMED;
          const cond = testSavedView({ id: 'cond', name: 'cond', kind: 'condition-set', context: {} });
          const store = createFakeSavedViewStore([view(menuId), cond]);
          const lifetime = {};
          let heldBy: string | null = null;
          let stored: MenuViewPanels | null = null;
          function Rated() {
            const [val, setVal] = useState<MenuViewPanels | null>(charts('c1'));
            const unsaved: UnsavedPanels | null = val !== null && JSON.stringify(val) !== JSON.stringify(stored) ? 'costly' : null;
            useSavedViewPanels({
              value: val,
              lifetime,
              unsaved,
              current: () => ({ viewId: heldBy, heldBy, unsaved }),
              onOpen: (outcome, id) => { if (outcome !== 'unreadable') { setVal(outcome); heldBy = id ?? null; stored = outcome; } },
              onViewIdChange: (id, s) => { if (s !== undefined) { heldBy = id ?? heldBy; stored = s; } },
            });
            return null;
          }
          function RatedFrame() {
            platform = useHostPlatform();
            views = useSavedViews();
            const tab = useTabKey();
            const m = platform.route!.menu.id;
            useSavedViewSupport(supports[m]!);
            return <Rated key={JSON.stringify([tab, m])} />;
          }
          window.history.replaceState(null, '', at('1'));
          render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => signedIn })} registry={registry} savedViews={store} mainTabs><Tabs /><RatedFrame /></PlatformProvider></I18nProvider>);
          await waitFor(() => expect(views.status).toBe('ready'));
          await quiet();
          await pick('cond');
          expect(views.unsavedPanels).toBe('costly');
          const release = holdUpdate(store);
          let saving!: Promise<unknown>;
          act(() => { saving = views.saveToSelected(); });
          // Make the next list read fail
          store.list = async () => { throw new Error('down'); };
          await release();
          await act(async () => { await saving; });
          expect(views.unsavedPanels).toBe('costly');
          await quiet();
          expect(views.unsavedPanels).toBe('costly');
        });

        it('T3 (Finding 2): declined Save As (isCurrent false) does not block an earlier overwrite from binding', async () => {
          const store = createFakeSavedViewStore([view(menuId)]);
          let val: MenuViewPanels | null = null;
          let setVal!: (next: MenuViewPanels | null) => void;
          let heldBy: string | null = null;
          let stored: MenuViewPanels | null = null;
          const lifetime = {};
          function Host() {
            const [v, sv] = useState<MenuViewPanels | null>(null);
            val = v; setVal = sv;
            useSavedViewPanels({
              value: v,
              lifetime,
              current: () => ({ viewId: heldBy, heldBy, unsaved: null }),
              onOpen: (o, id) => { if (o !== 'unreadable') { sv(o); heldBy = id ?? null; stored = o; } },
              onViewIdChange: (id, s) => { if (s !== undefined) { heldBy = id ?? heldBy; stored = s; } },
            });
            return null;
          }
          function HostFrame() {
            platform = useHostPlatform();
            views = useSavedViews();
            const tab = useTabKey();
            const m = platform.route!.menu.id;
            useSavedViewSupport(supports[m]!);
            return <Host key={JSON.stringify([tab, m])} />;
          }
          window.history.replaceState(null, '', at('1'));
          render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => signedIn })} registry={registry} savedViews={store} mainTabs><Tabs /><HostFrame /></PlatformProvider></I18nProvider>);
          await waitFor(() => expect(views.status).toBe('ready'));
          await quiet();
          await pick('chart');
          const two = charts('c1', 'c2');
          const three = charts('c1', 'c2', 'c3');
          await move(() => { setVal(two); });
          const releaseOver = holdUpdate(store);
          let pOver!: Promise<unknown>;
          act(() => { pOver = views.saveToSelected(); });
          await move(() => { setVal(three); });
          await act(async () => { expect(await views.saveAs({ name: 'declined', kind: 'menu-view', isCurrent: () => false })).toMatchObject({ ok: true }); });
          await quiet();
          await releaseOver();
          await act(async () => { expect(await pOver).toMatchObject({ ok: true }); });
          expect(val).toEqual(three);
          expect(stored).toEqual(two);
          expect(heldBy).toBe('chart');
        });

        it.each(['conflict', 'failure', 'throw', 'closed-and-back', 'declined-callback'] as const)('T4 (Finding 2): earlier overwrite binds after later save (%s)', async mode => {
          const store = createFakeSavedViewStore([view(menuId)]);
          type S = { value: MenuViewPanels | null; lifetime: object; viewId: string | null; heldBy: string | null; stored: MenuViewPanels | null };
          let ctrl!: { edit: (v: MenuViewPanels | null) => void; state: () => S };
          let declineNext = false;
          function Host() {
            const work = useTabWork<S>();
            const [st, setSt] = useState<S>(() => work?.left ?? { value: null, lifetime: {}, viewId: null, heldBy: null, stored: null });
            const ref = useRef(st);
            const keep = (next: S) => { ref.current = next; work?.keep(next, next.value !== null && JSON.stringify(next.value) !== JSON.stringify(next.stored)); };
            useLayoutEffect(() => { keep(st); });
            ctrl = { edit: v => { const n = { ...ref.current, value: v }; setSt(n); keep(n); }, state: () => ref.current };
            useSavedViewPanels({
              value: st.value,
              lifetime: st.lifetime,
              staysInTab: true,
              awaitsView: () => work?.left !== undefined,
              current: () => ({ viewId: ref.current.viewId, heldBy: ref.current.heldBy, unsaved: ref.current.value !== null && JSON.stringify(ref.current.value) !== JSON.stringify(ref.current.stored) ? 'costly' : null }),
              onOpen: (o, id) => { if (o !== 'unreadable') { const n: S = { value: o, lifetime: {}, viewId: id ?? null, heldBy: id ?? null, stored: o }; setSt(n); keep(n); } },
              onViewIdChange: (id, s) => {
                if (declineNext) { declineNext = false; return false; }
                const c = ref.current;
                const n: S = s === undefined ? { ...c, viewId: id } : { ...c, viewId: id, heldBy: id ?? c.heldBy, stored: s };
                setSt(n); keep(n);
              },
            });
            return null;
          }
          function HostFrame() {
            platform = useHostPlatform();
            views = useSavedViews();
            const tab = useTabKey();
            const m = platform.route!.menu.id;
            useSavedViewSupport(supports[m]!);
            return <Host key={JSON.stringify([tab, m])} />;
          }
          window.history.replaceState(null, '', at('1'));
          render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => signedIn })} registry={registry} savedViews={store} mainTabs><Tabs /><HostFrame /></PlatformProvider></I18nProvider>);
          await waitFor(() => expect(views.status).toBe('ready'));
          await quiet();
          await pick('chart');
          const two = charts('c1', 'c2');
          const three = charts('c1', 'c2', 'c3');
          await move(() => { ctrl.edit(two); });
          const releaseOver = holdUpdate(store);
          let pOver!: Promise<unknown>;
          act(() => { pOver = views.saveToSelected(); });
          await move(() => { ctrl.edit(three); });
          if (mode === 'conflict') {
            vi.spyOn(store, 'save').mockResolvedValueOnce({ ok: false, reason: 'conflict' });
            await act(async () => { await views.saveAs({ name: 'x', kind: 'menu-view' }); });
          } else if (mode === 'failure') {
            vi.spyOn(store, 'save').mockResolvedValueOnce({ ok: false, reason: 'unavailable' });
            await act(async () => { await views.saveAs({ name: 'x', kind: 'menu-view' }); });
          } else if (mode === 'throw') {
            vi.spyOn(store, 'save').mockRejectedValueOnce(new Error('boom'));
            await act(async () => { await views.saveAs({ name: 'x', kind: 'menu-view' }); });
          } else if (mode === 'declined-callback') {
            // Later Save As lands while shown and the host's onViewIdChange returns false -> takenSeq is not advanced
            const origSave = store.save.bind(store);
            let releaseSave = () => {};
            const waits = new Promise<void>(done => { releaseSave = done; });
            store.save = async draft => { await waits; store.save = origSave; return origSave(draft); };
            let pSave!: Promise<unknown>;
            act(() => { pSave = views.saveAs({ name: 'declined-cb', kind: 'menu-view' }); });
            declineNext = true;
            await act(async () => { releaseSave(); await pSave; });
            await quiet();
          } else {
            // closed-and-back: Save As with isCurrent false while tab is closed, then reopen tab, then overwrite lands
            await open('b', at('2'));
            await move(() => { tabs.holdTabs(['b'], ['a']); });
            await move(() => { tabs.holdTabs(['a', 'b'], []); });
            await show('a', at('1'));
            await act(async () => { await views.saveAs({ name: 'declined', kind: 'menu-view', isCurrent: () => false }); });
          }
          await releaseOver();
          await act(async () => { await pOver; });
          expect(ctrl.state().stored).toEqual(two);
          expect(ctrl.state().heldBy).toBe('chart');
        });

        it('T7 (Finding 4): consent is voided when first handover settles, repick creates H2 and H2 settles before confirm', async () => {
          const store = createFakeSavedViewStore([view(menuId)]);
          panelsWait = true;
          draw(store, at('1'));
          await waitFor(() => expect(views.status).toBe('ready'));
          await quiet();
          await pick('chart');
          await edit('8');
          const over = views.startSave().overwrite();
          expect(over.loss?.newerCopy?.version).toBe(1);
          // First handover settles
          await move(() => { arrivePanels(); });
          // Repick creates replacement handover H2, and H2 settles too
          panelsWait = true;
          await pick('chart');
          await move(() => { arrivePanels(); });
          const beforeCalls = store.calls.length;
          let result!: Awaited<ReturnType<typeof over.save>>;
          await act(async () => { result = await over.save({ confirmedVersion: 1 }); });
          await quiet();
          expect([result, store.calls.length, storedPanels(store)]).toEqual([{ ok: false, reason: 'conflict', code: 'newer-copy' }, beforeCalls, 1]);
        });

        it('T8 (Finding 4): consent for a newer copy (v2) is voided when repicking v2 settles before confirm', async () => {
          const store = await mount();
          await move(() => { shown.make(charts('c1', 'c2')); });
          // Another writer stores v2 with 3 charts
          await store.update('chart', { panels: charts('a', 'b', 'c') }, { expectedVersion: 1 });
          await move(() => { views.refresh(); });
          const over = views.startSave().overwrite();
          expect(over.loss?.newerCopy?.version).toBe(2);
          // Repick v2 and let its handover settle
          await pick('chart');
          const beforeCalls = store.calls.length;
          let result!: Awaited<ReturnType<typeof over.save>>;
          await act(async () => { result = await over.save({ confirmedVersion: 2 }); });
          await quiet();
          expect([result, store.calls.length, storedPanels(store)]).toEqual([{ ok: false, reason: 'conflict', code: 'newer-copy' }, beforeCalls, 3]);
        });

        it('T10 (H3): startSave during a pending handover still asks if the handover settles before overwrite()', async () => {
          const store = createFakeSavedViewStore([view(menuId)]);
          panelsWait = true;
          draw(store, at('1'));
          await waitFor(() => expect(views.status).toBe('ready'));
          await quiet();
          await pick('chart');
          // startSave() reads empty panels while handover is pending
          const started = views.startSave();
          // Handover settles before overwrite() is evaluated
          await move(() => { arrivePanels(); });
          const over = started.overwrite();
          expect(over.loss?.newerCopy?.version).toBe(1);
          const beforeCalls = store.calls.length;
          let result!: Awaited<ReturnType<typeof over.save>>;
          await act(async () => { result = await over.save(); });
          expect([result, store.calls.length, storedPanels(store)]).toEqual([{ ok: false, reason: 'conflict' }, beforeCalls, 1]);
        });

        it('T15 (Q6): custom host whose current() omits viewId receives nothing on late Save As while hidden and one clean call on late overwrite', async () => {
          const store = createFakeSavedViewStore([view(menuId)]);
          const calls: { viewId: string | null; stored: unknown; created: unknown }[] = [];
          const lifetime = {};
          let heldBy: string | null = null;
          function CustomHost() {
            const work = useTabWork<number>();
            const [val, setVal] = useState<MenuViewPanels | null>(null);
            useLayoutEffect(() => { work?.keep(1, true); });
            useSavedViewPanels({
              value: val,
              lifetime,
              staysInTab: true,
              current: () => ({ heldBy, unsaved: 'costly' }), // omits viewId!
              onOpen: (o, id) => { if (o !== 'unreadable') { setVal(o); heldBy = id ?? null; } },
              onViewIdChange: (viewId, stored, created) => {
                calls.push({ viewId, stored, created });
                if (stored !== undefined) heldBy = viewId ?? heldBy;
              },
            });
            return null;
          }
          function CustomFrame() {
            platform = useHostPlatform();
            views = useSavedViews();
            const tab = useTabKey();
            const m = platform.route!.menu.id;
            useSavedViewSupport(supports[m]!);
            return <CustomHost key={JSON.stringify([tab, m])} />;
          }
          window.history.replaceState(null, '', at('1'));
          render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => signedIn })} registry={registry} savedViews={store} mainTabs><Tabs /><CustomFrame /></PlatformProvider></I18nProvider>);
          await waitFor(() => expect(views.status).toBe('ready'));
          await quiet();
          await pick('chart');
          calls.length = 0;
          const origSave = store.save.bind(store);
          let releaseSave = () => {};
          const waits = new Promise<void>(done => { releaseSave = done; });
          store.save = async draft => { await waits; return origSave(draft); };
          let p!: Promise<unknown>;
          act(() => { p = views.saveAs({ name: 'late-copy', kind: 'menu-view' }); });
          await open('b', at('2'));
          await act(async () => { releaseSave(); await p; });
          await quiet();
          // Plan A: late Save As while hidden changes nothing on panels.
          expect(calls).toEqual([]);
          // Now return and verify a late overwrite while hidden notifies the host in ONE call with 'chart' (never a spurious null).
          await show('a', at('1'));
          const origUpdate = store.update.bind(store);
          let releaseUpdate = () => {};
          const updateWaits = new Promise<void>(done => { releaseUpdate = done; });
          store.update = async (...args) => { await updateWaits; return origUpdate(...args); };
          let po!: Promise<unknown>;
          act(() => { po = views.saveToSelected(); });
          await open('b', at('2'));
          await act(async () => { releaseUpdate(); await po; });
          await quiet();
          expect(calls).toHaveLength(1);
          expect(calls[0]).toMatchObject({ viewId: 'chart', created: false });
        });

        it('T16 (Table B): overwrite/overwrite on two records, closed tab, and answer-wrote-none', async () => {
          type KeptPanels = { value: MenuViewPanels | null; lifetime: object; viewId: string | null; heldBy: string | null; stored: MenuViewPanels | null };
          let keptCtrl!: { edit: (next: MenuViewPanels | null) => void; state: () => KeptPanels };
          function KeptPage() {
            const work = useTabWork<KeptPanels>();
            const [st, setSt] = useState<KeptPanels>(() => work?.left ?? { value: null, lifetime: {}, viewId: null, heldBy: null, stored: null });
            const stRef = useRef(st);
            const unsaved: UnsavedPanels | null = st.value !== null && JSON.stringify(st.value) !== JSON.stringify(st.stored) ? 'costly' : null;
            const keep = (next: KeptPanels) => {
              stRef.current = next;
              work?.keep(next, next.value !== null && JSON.stringify(next.value) !== JSON.stringify(next.stored));
            };
            useLayoutEffect(() => { keep(st); });
            keptCtrl = {
              edit: next => { const u = { ...stRef.current, value: next }; setSt(u); keep(u); },
              state: () => stRef.current,
            };
            useSavedViewPanels({
              value: st.value,
              lifetime: st.lifetime,
              unsaved,
              staysInTab: true,
              awaitsView: () => work?.left !== undefined && (unsaved !== null || (stRef.current.viewId !== null && stRef.current.heldBy !== null && stRef.current.viewId !== stRef.current.heldBy)),
              current: () => ({ viewId: stRef.current.viewId, heldBy: stRef.current.heldBy, unsaved: stRef.current.value !== null && JSON.stringify(stRef.current.value) !== JSON.stringify(stRef.current.stored) ? 'costly' : null }),
              onOpen: (outcome, viewId) => {
                if (outcome === 'unreadable') return;
                const next: KeptPanels = { value: outcome, lifetime: {}, viewId: viewId ?? null, heldBy: viewId ?? null, stored: outcome };
                setSt(next); keep(next);
              },
              onViewIdChange: (viewId, stored) => {
                const cur = stRef.current;
                const next: KeptPanels = stored === undefined
                  ? { ...cur, viewId }
                  : { ...cur, viewId, heldBy: viewId ?? cur.heldBy, stored };
                setSt(next); keep(next);
              },
            });
            return null;
          }
          function KeptFrame() {
            platform = useHostPlatform();
            views = useSavedViews();
            const tab = useTabKey();
            const m = platform.route!.menu.id;
            useSavedViewSupport(supports[m]!);
            return <KeptPage key={JSON.stringify([tab, m])} />;
          }
          // 1) Overwrite/overwrite on two records (close tab while #1 is in flight -> reopen -> #2 on new record, then #2 answers before #1)
          const store = createFakeSavedViewStore([view(menuId)]);
          window.history.replaceState(null, '', at('1'));
          render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => signedIn })} registry={registry} savedViews={store} mainTabs><Tabs /><KeptFrame /></PlatformProvider></I18nProvider>);
          await waitFor(() => expect(views.status).toBe('ready'));
          await quiet();
          await pick('chart');
          const pending: { run: () => Promise<unknown> }[] = [];
          const origUpdate = store.update.bind(store);
          vi.spyOn(store, 'update').mockImplementation((id, patch, opts) => new Promise(resolve => {
            pending.push({ run: async () => resolve(await origUpdate(id, patch, opts)) });
          }));
          const two = charts('c1', 'c2');
          const three = charts('c1', 'c2', 'c3');
          await move(() => { keptCtrl.edit(two); });
          let p1!: Promise<unknown>;
          act(() => { p1 = views.saveToSelected(); });
          // Close tab a while overwrite #1 is running, then reopen tab a -> starts a new record for 'chart' with the same kept lifetime
          await open('b', at('2'));
          await move(() => { tabs.forget('a'); tabs.holdTabs(['b'], ['a']); });
          await move(() => { tabs.holdTabs(['a', 'b'], []); });
          await show('a', at('1'));
          await move(() => { keptCtrl.edit(three); });
          let p2!: Promise<unknown>;
          act(() => { p2 = views.saveToSelected(); });
          // Close tab a again so both answers arrive while closed
          await open('b', at('2'));
          await move(() => { tabs.holdTabs(['b'], ['a']); });
          await act(async () => { await pending[1]!.run(); await p2; });
          await act(async () => { await pending[0]!.run(); await p1; });
          await quiet();
          await move(() => { tabs.holdTabs(['a', 'b'], []); });
          await show('a', at('1'));
          expect(views.selected?.view.id).toBe('chart');
          expect(keptCtrl.state().heldBy).toBe('chart');
          expect(keptCtrl.state().stored).toEqual(three);
          expect(views.unsavedPanels).toBeNull();

          // 2) Answer wrote none (condition-set overwrite while hidden): selected ID, holder, and stored graph stay unchanged
          cleanup();
          supports = TIMED;
          const cond = testSavedView({ id: 'cond', name: 'cond', kind: 'condition-set', context: {} });
          const storeNone = createFakeSavedViewStore([view(menuId), cond]);
          window.history.replaceState(null, '', at('1'));
          render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => signedIn })} registry={registry} savedViews={storeNone} mainTabs><Tabs /><KeptFrame /></PlatformProvider></I18nProvider>);
          await waitFor(() => expect(views.status).toBe('ready'));
          await quiet();
          await pick('chart');
          await pick('cond');
          await move(() => { keptCtrl.edit(two); });
          const releaseCond = holdUpdate(storeNone);
          let pCond!: Promise<unknown>;
          act(() => { pCond = views.saveToSelected(); });
          await open('b', at('2'));
          await releaseCond();
          await act(async () => { await pCond; });
          await show('a', at('1'));
          expect(views.selected?.view.id).toBe('cond');
          expect(keptCtrl.state().heldBy).toBe('chart');
          expect(keptCtrl.state().stored).toEqual(chart);
          expect(views.unsavedPanels).toBe('costly');
        });
      });
    });
  });
});

describe('what a tab leaves in the window once it cannot be opened again (#4523)', () => {
  const at = (q: string) => `/mars/plain?v=1&q=${q}`;
  const OWN = 'platform:saved-view:main-selected:v2:', VERSION = 'platform:saved-view:open-version:v1:';
  const keyOf = (tab: string, userId: string = session.user.id) => `${OWN}${JSON.stringify([userId, 'plain', tab])}`;
  const kept = (tab: string) => [keyOf(tab), `${VERSION}${keyOf(tab)}`].map(key => sessionStorage.getItem(key) ?? memory.get(key) ?? null);
  const hold = (open: string[], closed: string[] = []) => move(() => { tabs.holdTabs(open, closed); });
  async function mount() {
    draw(createFakeSavedViewStore([view('plain'), view('plain', 'second', '2')]), at('1'));
    await waitFor(() => expect(views.status).toBe('ready'));
    act(() => { tabs.setSeveral(true); });
    await pick('chart');
    await open('b', at('2'));
    await pick('second');
  }

  it('stays while the tab is open or can be opened again, and goes after that', async () => {
    await mount();
    await hold(['a', 'b']);
    expect([kept('a'), kept('b')]).toEqual([['chart', '1:chart'], ['second', '1:second']]);
    await hold(['b'], ['a']);
    expect(kept('a')).toEqual(['chart', '1:chart']);
    await hold(['b']);
    expect([kept('a'), kept('b')]).toEqual([[null, null], ['second', '1:second']]);
  });

  it('goes from what this runtime keeps where the storage refuses', async () => {
    await mount();
    await hold(['a', 'b']);
    sessionStorage.removeItem(keyOf('a'));
    memory.set(keyOf('a'), 'chart');
    vi.spyOn(sessionStorage, 'removeItem').mockImplementation(() => { throw new Error('refused'); });
    await hold(['b']);
    expect(memory.has(keyOf('a'))).toBe(false);
  });

  it('keeps the shown tab, which the list can name a step later', async () => {
    await mount();
    await hold(['a', 'b']);
    await hold(['a']);
    expect(kept('b')).toEqual(['second', '1:second']);
  });

  it('leaves what is not of a tab this list had: another deployment, another person, a version before live tabs, a pane', async () => {
    await mount();
    await hold(['a', 'b']);
    const others = [keyOf('elsewhere'), `${VERSION}${keyOf('elsewhere')}`, keyOf('a', 'someone-else'), `${OWN}${JSON.stringify([session.user.id, 'plain'])}`, `${OWN}not json`, `platform:saved-view:pane-selected:${JSON.stringify([session.user.id, 'plain', 'a'])}`];
    for (const key of others) sessionStorage.setItem(key, 'x');
    await hold(['b']);
    expect(others.map(key => sessionStorage.getItem(key))).toEqual(others.map(() => 'x'));
    expect(kept('a')).toEqual([null, null]);
  });

  it('goes with the next change of the list when a late answer wrote it again', async () => {
    await mount();
    await hold(['a', 'b']);
    await hold(['b']);
    sessionStorage.setItem(`${VERSION}${keyOf('a')}`, '2:chart');
    await hold(['b', 'c']);
    expect(kept('a')).toEqual([null, null]);
  });

  it('takes the slots of its tables and panels with it, and those of a tab that can be opened again stay', async () => {
    await mount();
    await open('c', at('1'));
    await hold(['a', 'b', 'c']);
    // The tab the document opened on has an empty key.
    const slots = () => ['', 'b'].map(tab => slotStore.screen(slotScreenKey('plain', null, tab)));
    const [first, second] = slots();
    await hold(['b', 'c'], ['a']);
    expect(slots()[0]).toBe(first);
    await hold(['c'], ['a']);
    expect(slots()[0]).toBe(first);
    expect(slots()[1]).not.toBe(second);
  });
});
