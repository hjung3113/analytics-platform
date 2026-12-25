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
let tabs: ReturnType<typeof useMainTab>;
let platform: ReturnType<typeof useHostPlatform>;
let shown: { panels: MenuViewPanels | null; make: (panels: MenuViewPanels | null) => void };
/** The person's own table settings outlive the screen, as the preferences do. */
let tableKept: TableViewState = {};
let tableReady = true;
const tableOpened = vi.fn();

/** A screen that holds its panels itself, as `useWorkspacePanels` does, so they go with it. */
function Page() {
  const [panels, make] = useState<MenuViewPanels | null>(null);
  const [table, setTable] = useState(tableKept);
  const [ready] = useState(() => tableReady);
  useSavedViewPanels({ value: panels, onOpen: outcome => { if (outcome !== 'unreadable') make(outcome); } });
  useSavedViewTableState('rows', { value: table, ready, apply: value => { tableOpened(value); tableKept = value; setTable(value); } });
  shown = { panels, make };
  return null;
}
/** The selector and the support stand above the outlet; a tab or a menu of its own is another screen in it. */
function Frame() {
  tabs = useMainTab();
  platform = useHostPlatform();
  views = useSavedViews();
  const tab = useTabKey();
  const menuId = platform.route!.menu.id;
  useSavedViewSupport(SUPPORTS[menuId]!);
  return <Page key={JSON.stringify([tab, menuId])} />;
}

const quiet = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise(done => setTimeout(done, 0)); });
const move = async (go: () => void) => { act(go); await quiet(); };
const open = (tab: string, address: string) => move(() => { tabs.open(tab, address); });
const show = (tab: string, address: string) => move(() => { tabs.activate(tab, address); });
const pick = async (id: string) => { await act(async () => { expect(await views.select(id)).toMatchObject({ ok: true }); }); await quiet(); };
/** What the person sees: the view named as open, its panels, and whether they are told apart. */
const screen = () => ({ view: views.selected?.view.id ?? null, panels: shown.panels?.instances.length ?? 0, modified: views.state.modified });
const OPEN = { view: 'chart', panels: 1, modified: false }, NONE = { view: null, panels: 0, modified: false };
const storedPanels = (store: ReturnType<typeof createFakeSavedViewStore>, id = 'chart') => { const view = store.rows.get(id)!; return view.kind === 'menu-view' ? view.panels?.instances.length ?? 0 : null; };

function draw(store: ReturnType<typeof createFakeSavedViewStore>, address?: string) {
  if (address) window.history.replaceState(null, '', address);
  return render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} savedViews={store} mainTabs><Frame /></PlatformProvider></I18nProvider>);
}
const view = (menuId: string, id = 'chart', q = '1') => testSavedView<'menu-view'>({
  id, name: id, kind: 'menu-view', menuId, menuSchemaVersion: 1, context: {}, page: [['q', q]], chartOptions: {}, layout: null, panels: chart, tables: { rows: GROUPED },
});
const TWO = '/mars/other?v=1';

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  sessionStorage.setItem(`platform:tab:${session.user.id}`, 'a');
  tableReady = true;
  tableKept = {};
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
    cleanup();
    draw(store);
    await waitFor(() => expect(views.status).toBe('ready'));
    await quiet();
    expect(screen()).toEqual(NONE);
    await show('a', at('1'));
    expect(screen()).toEqual(OPEN);
    cleanup();
    draw(store);
    await waitFor(() => expect(views.status).toBe('ready'));
    await quiet();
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
});

it('the first tab still reads the selection an earlier version kept, and a second tab does not', async () => {
  tableKept = GROUPED;
  sessionStorage.setItem('platform:saved-view:main-selected:v2:["u1","plain"]', 'chart');
  expect(session.user.id).toBe('u1');
  const store = createFakeSavedViewStore([view('plain')]);
  draw(store, '/mars/plain?v=1&q=1');
  await waitFor(() => expect(views.status).toBe('ready'));
  await quiet();
  expect(screen()).toEqual(OPEN);
  await open('b', '/mars/plain?v=1&q=1');
  expect(screen()).toEqual(NONE);
  await show('a', '/mars/plain?v=1&q=1');
  expect(screen()).toEqual(OPEN);
});
