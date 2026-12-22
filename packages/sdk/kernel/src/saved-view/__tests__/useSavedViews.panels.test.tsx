import { useContext, useLayoutEffect, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { followHeldSets, groupId, spaceId, type MenuView, type MenuViewPanels, type Result, type SavedViewEntry, type SavedViewSupport } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useSavedViewOpened, useSavedViewPanels, useSavedViewSupport } from '../../index';
import { PaneScreenProvider, useHostPlatform, useSavedViews, type SavedViews } from '../../host';
import { createFakeSavedViewStore, noContext, testAdapter, testSavedView, testSpace } from '../../testing';
import { AppContext, LentPanelPlatformContext } from '../../platform/contexts';

const support: SavedViewSupport = { menuId: 'home', menuSchemaVersion: 1, contextKeys: [], pageKeys: [] };
const makeRegistry = (autoApplyDefault: boolean) => createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('g'), label: { ko: 'G', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', group: groupId('g'), primary: true, path: '/', icon: House,
    label: { ko: 'H', en: 'H' }, description: { ko: '', en: '' }, permission: 'platform:view',
    requiresScope: false, context: { ...noContext, time: 'apply' }, savedViews: 'screen',
    query: { mode: 'apply', ...(autoApplyDefault ? { autoApplyDefault } : {}) }, pageType: 'analysis', pageKeys: [],
    features: { export: false, savedView: true, annotate: false, compare: false, board: false },
  }],
});
const registry = makeRegistry(false);
const panels: MenuViewPanels = {
  version: 1,
  instances: [
    { id: 'trend', source: { kind: 'declared', panel: 'trend' }, inputs: [], outputs: [{ key: 'room', dimension: 'room', shape: 'set' }] },
    { id: 'distribution', source: { kind: 'declared', panel: 'distribution' }, inputs: [{ key: 'room', from: 'trend.room', mode: 'follow' }], outputs: [] },
  ],
};
const row = (over: Partial<MenuView> = {}) => testSavedView({
  id: 'saved', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1,
  context: {}, page: [], chartOptions: {}, layout: null, panels, ...over,
});
let views: SavedViews;
let setPanels: (value: MenuViewPanels | null) => void;
let setMounted: (value: boolean) => void;
const opened = vi.fn();

function PanelSlot() {
  const [value, update] = useState<MenuViewPanels | null>(null);
  setPanels = update;
  useSavedViewPanels({
    value,
    onOpen: outcome => {
      opened(outcome);
      if (outcome !== 'unreadable') update(outcome);
    },
  });
  return null;
}

async function mount({ saved = row(), registrations = 1, store = createFakeSavedViewStore([saved]), declared = support, menus = registry, children }: {
  saved?: ReturnType<typeof row>;
  registrations?: number;
  store?: ReturnType<typeof createFakeSavedViewStore>;
  declared?: SavedViewSupport;
  menus?: typeof registry;
  children?: ReactNode;
} = {}) {
  function Probe() {
    const [mounted, show] = useState(true);
    setMounted = show;
    useSavedViewSupport(declared);
    views = useSavedViews();
    return <>{mounted && Array.from({ length: registrations }, (_, index) => <PanelSlot key={index} />)}</>;
  }
  render(<I18nProvider><PlatformProvider registry={menus} adapter={testAdapter()} savedViews={store}><Probe />{children}</PlatformProvider></I18nProvider>);
  await waitFor(() => expect(views.status).toBe('ready'));
  return store;
}

beforeEach(() => { window.sessionStorage.clear(); opened.mockClear(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); window.history.replaceState(null, '', '/'); });

const mappingReason = { ko: '패널 연결을 확인하세요.', en: 'Check the panel mapping.' };

it('refuses both saves while a panel reports a reason, then saves when it clears', async () => {
  let setBlock!: (blocked: boolean) => void;
  function Draft() {
    const [blocked, setBlocked] = useState(false);
    setBlock = setBlocked;
    useSavedViewPanels({ value: panels, onOpen: () => {}, saveBlocked: blocked ? mappingReason : undefined });
    return null;
  }
  const store = await mount({ registrations: 0, children: <Draft /> });
  await act(async () => { await views.select('saved'); });
  const { saveAs, saveToSelected } = views;
  act(() => setBlock(true));
  expect(views.saveBlocked).toEqual([mappingReason]);
  const input = { name: 'copy', kind: 'menu-view' } as const;
  await act(async () => {
    const created: Result<SavedViewEntry> = await saveAs(input);
    const updated: Result<SavedViewEntry> = await saveToSelected();
    expect(created).toEqual({ ok: false, reason: 'invalid', code: 'blocked' });
    expect(updated).toEqual({ ok: false, reason: 'invalid', code: 'blocked' });
  });
  expect(store.calls).toEqual([]);
  act(() => setBlock(false));
  expect(views.saveBlocked).toEqual([]);
  await act(async () => {
    expect(await views.saveToSelected()).toMatchObject({ ok: true });
    expect(await views.saveAs(input)).toMatchObject({ ok: true });
  });
  expect(store.calls).toEqual(['update', 'save']);
});

it('reports invalid input before unavailability for an unblocked stale save', async () => {
  const store = await mount();
  const { saveAs } = views;
  cleanup();
  expect(await saveAs({ name: '', kind: 'menu-view' })).toMatchObject({ ok: false, reason: 'invalid' });
  expect(await saveAs({ name: 'copy', kind: 'menu-view' })).toEqual({ ok: false, reason: 'unavailable' });
  expect(store.calls).toEqual([]);
});

it.each([mappingReason, { ko: mappingReason.ko, en: mappingReason.ko }])('collects distinct reasons across slot kinds (%j)', async panelReason => {
  const other = 'Check the table configuration.';
  function Drafts() {
    const registry = useContext(AppContext)?.internal.savedViewSlots;
    useSavedViewPanels({ value: panels, onOpen: () => {}, saveBlocked: panelReason });
    useLayoutEffect(() => {
      const slots = registry?.screen(JSON.stringify(['home', null]));
      const duplicate = panelReason === mappingReason ? { ...mappingReason } : panelReason.ko;
      const release = slots?.register('tables', 'first', { value: null, apply: () => {}, blocked: duplicate });
      const releaseOther = slots?.register('tables', 'second', { value: null, apply: () => {}, blocked: other });
      return () => { release?.(); releaseOther?.(); };
    }, [registry]);
    return null;
  }
  await mount({ registrations: 0, children: <Drafts /> });
  expect(views.saveBlocked).toHaveLength(2);
  expect(views.saveBlocked).toEqual([panelReason, other]);
});

it('captures registered panels when saving a new menu view', async () => {
  await mount();
  act(() => setPanels(panels));
  await act(async () => {
    expect(await views.saveAs({ name: 'copy', kind: 'menu-view' })).toMatchObject({ ok: true, value: { view: { panels } } });
  });
});

it.each([panels, null])('captures registered panels when overwriting a menu view (%j)', async next => {
  const store = await mount({ saved: row({ panels: next === null ? panels : null }) });
  await act(async () => { await views.select('saved'); });
  act(() => setPanels(next));
  await act(async () => { await views.saveToSelected(); });
  expect(await store.get('saved')).toMatchObject({ view: { panels: next } });
});

it.each([panels, null])('delivers the opened menu view panels to its screen (%j)', async savedPanels => {
  await mount({ saved: row({ panels: savedPanels }) });
  act(() => setMounted(false));
  await act(async () => { await views.select('saved'); });
  expect(opened).not.toHaveBeenCalled();
  act(() => setMounted(true));
  expect(opened).toHaveBeenCalledExactlyOnceWith(savedPanels);
});

it('restores the selected view panels after a reload and overwrite keeps them', async () => {
  const store = await mount();
  await act(async () => { await views.select('saved'); });
  cleanup();
  opened.mockClear();
  await mount({ store });
  await waitFor(() => expect(views.selected?.view.id).toBe('saved'));
  expect(opened).toHaveBeenCalledExactlyOnceWith(panels);
  expect(views.state.modified).toBe(false);
  await act(async () => { await views.saveToSelected(); });
  expect(await store.get('saved')).toMatchObject({ view: { panels } });
});

it('does not restore panels of a kept selection the menu schema no longer opens', async () => {
  const store = await mount();
  await act(async () => { await views.select('saved'); });
  cleanup();
  opened.mockClear();
  await mount({ store, declared: { ...support, menuSchemaVersion: 2 } });
  await act(async () => {});
  expect(opened).not.toHaveBeenCalled();
});

it('delivers a reloaded personal default view once while its default lookup is still pending', async () => {
  const menus = makeRegistry(true);
  const store = createFakeSavedViewStore([row()], { 'u1:home': 'saved' });
  await mount({ store, menus });
  await waitFor(() => expect(opened).toHaveBeenCalledOnce());
  cleanup();
  opened.mockClear();
  let release!: () => void;
  store.getHold.set('saved', new Promise<void>(resolve => { release = resolve; }));
  await mount({ store, menus });
  await act(async () => { release(); await Promise.resolve(); });
  await waitFor(() => expect(views.selected?.view.id).toBe('saved'));
  await act(async () => {});
  expect(opened).toHaveBeenCalledExactlyOnceWith(panels);
});

it('reports unreadable panels and keeps the current panels available to save', async () => {
  await mount({ saved: row({ panels: null, panelsUnreadable: true }) });
  act(() => setPanels(panels));
  await act(async () => { await views.select('saved'); });
  expect(opened).toHaveBeenCalledExactlyOnceWith('unreadable');
  expect(views.state.modified).toBe(true);
  await act(async () => {
    expect(await views.saveAs({ name: 'copy', kind: 'menu-view' })).toMatchObject({ ok: true, value: { view: { panels } } });
  });
});

const unreadable = (over: Partial<MenuView> = {}) => row({ panels: null, panelsUnreadable: true, ...over });

it('leaves unreadable panels out of an overwrite when the screen panels did not change', async () => {
  const store = await mount({ saved: unreadable() });
  const update = vi.spyOn(store, 'update');
  await act(async () => { await views.select('saved'); });
  expect(views.state.modified).toBe(false);
  expect(views.replacesUnreadablePanels()).toBe(false);
  await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: true }); });
  expect(update.mock.calls[0]?.[1]).toHaveProperty('context');
  expect(update.mock.calls[0]?.[1]).not.toHaveProperty('panels');
  expect(views.selected?.view).toMatchObject({ panelsUnreadable: true });
  expect(views.state.modified).toBe(false);
});

it('reports that changed panels replace unreadable ones until the replacement is stored', async () => {
  const store = await mount({ saved: unreadable() });
  await act(async () => { await views.select('saved'); });
  act(() => setPanels(panels));
  expect(views.state.modified).toBe(true);
  expect(views.replacesUnreadablePanels()).toBe(true);
  await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: true }); });
  expect(await store.get('saved')).toMatchObject({ view: { panels } });
  expect(views.selected?.view).not.toHaveProperty('panelsUnreadable');
  expect(views.replacesUnreadablePanels()).toBe(false);
  expect(views.state.modified).toBe(false);
});

it.each(['conflict', 'forbidden', 'network'] as const)('still reports the replacement after a save that failed (%s)', async failure => {
  const store = await mount({ saved: unreadable() });
  await act(async () => { await views.select('saved'); });
  act(() => setPanels(panels));
  const update = vi.spyOn(store, 'update');
  if (failure === 'network') update.mockRejectedValueOnce(new Error('offline'));
  else update.mockResolvedValueOnce({ ok: false, reason: failure });
  await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: false }); });
  await waitFor(() => expect(views.status).toBe('ready'));
  expect(views.selected?.view).toMatchObject({ id: 'saved', panelsUnreadable: true });
  expect(views.replacesUnreadablePanels()).toBe(true);
});

it('writes the panels of a readable view selected after an unreadable one', async () => {
  const store = await mount({ store: createFakeSavedViewStore([unreadable(), row({ id: 'other' })]) });
  const update = vi.spyOn(store, 'update');
  await act(async () => { await views.select('saved'); });
  await act(async () => { await views.select('other'); });
  act(() => setPanels(null));
  expect(views.state.modified).toBe(true);
  expect(views.replacesUnreadablePanels()).toBe(false);
  await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: true }); });
  expect(update.mock.calls[0]).toMatchObject(['other', { panels: null }, {}]);
});

it('marks a differing registered value modified and clears the flag on a structural match', async () => {
  await mount();
  await act(async () => { await views.select('saved'); });
  expect(views.state.modified).toBe(false);
  act(() => setPanels(null));
  expect(views.state.modified).toBe(true);
  act(() => setPanels(structuredClone(panels)));
  expect(views.state.modified).toBe(false);
});

it('keeps the existing draft and overwrite payload with no panels registration', async () => {
  const store = await mount({ registrations: 0 });
  const update = vi.spyOn(store, 'update');
  await act(async () => { await views.select('saved'); });
  await act(async () => {
    expect(await views.saveToSelected()).toMatchObject({ ok: true });
    expect(await views.saveAs({ name: 'copy', kind: 'menu-view' })).toMatchObject({ ok: true, value: { view: { panels: null } } });
    expect(await views.saveAs({ name: 'explicit', kind: 'menu-view', panels })).toMatchObject({ ok: true, value: { view: { panels } } });
  });
  expect(update.mock.calls[0]?.[1]).not.toHaveProperty('panels');
});

it('warns about a second registration without blocking the screen', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  await mount({ registrations: 2 });
  expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('panels'));
});

let paneViews: SavedViews;

async function mountPane(store = createFakeSavedViewStore([row()])) {
  function PaneProbe() {
    paneViews = useSavedViews();
    return null;
  }
  await mount({
    store,
    children: <PaneScreenProvider paneId="board-pane" screen={{ menuId: 'home', params: {}, query: '' }} onChange={() => {}} onLeave={() => {}}>
      <PaneProbe />
    </PaneScreenProvider>,
  });
  await waitFor(() => expect(paneViews.status).toBe('ready'));
  return store;
}

it('does not open a board pane selection into the main screen panels', async () => {
  await mountPane();
  await act(async () => {
    expect(await paneViews.select('saved')).toMatchObject({ ok: true });
  });
  expect(opened).not.toHaveBeenCalled();
});

it.each([
  { name: 'no pane panels', input: undefined },
  { name: 'explicit pane panels', input: { ...panels, instances: panels.instances.slice(0, 1) } },
])('saves a new board pane view with $name independently of the main screen', async ({ input }) => {
  await mountPane();
  act(() => setPanels(panels));
  await act(async () => {
    expect(await paneViews.saveAs({ name: 'pane copy', kind: 'menu-view', panels: input }))
      .toMatchObject({ ok: true, value: { view: { panels: input ?? null } } });
  });
});

it('omits the main screen panels when overwriting a view from a board pane', async () => {
  const store = await mountPane();
  const update = vi.spyOn(store, 'update');
  await act(async () => { await paneViews.select('saved'); });
  act(() => setPanels(null));
  await act(async () => {
    expect(await paneViews.saveToSelected()).toMatchObject({ ok: true });
  });
  expect(update.mock.calls[0]?.[1]).not.toHaveProperty('panels');
  expect(await store.get('saved')).toMatchObject({ view: { panels } });
});

it('ignores main screen panel edits in the board pane modified flag', async () => {
  await mountPane();
  await act(async () => { await paneViews.select('saved'); });
  act(() => setPanels(panels));
  expect(paneViews.state.modified).toBe(false);
  act(() => setPanels(null));
  expect(paneViews.state.modified).toBe(false);
});

it('preserves a pending main screen panel restore when the board pane opens a view', async () => {
  await mountPane(createFakeSavedViewStore([row(), row({ id: 'pane-saved', panels: null })]));
  act(() => setMounted(false));
  await act(async () => { await views.select('saved'); });
  await act(async () => {
    expect(await paneViews.select('pane-saved')).toMatchObject({ ok: true });
  });
  act(() => setMounted(true));
  expect(opened).toHaveBeenCalledExactlyOnceWith(panels);
});

it('restores the main screen selection and panels after a pane picks a view at the same address', async () => {
  const panePanels: MenuViewPanels = { ...panels, instances: panels.instances.slice(0, 1) };
  const store = await mountPane(createFakeSavedViewStore([row(), row({ id: 'pane-saved', panels: panePanels })]));
  await act(async () => {
    expect(await views.select('saved')).toMatchObject({ ok: true });
    expect(await paneViews.select('pane-saved')).toMatchObject({ ok: true });
  });

  cleanup();
  opened.mockClear();
  await mount({ store });

  expect(opened).toHaveBeenCalledExactlyOnceWith(panels);
  expect(views.selected?.view.id).toBe('saved');
});

it('keeps the main screen selection on re-entry after a pane clears its selection', async () => {
  const store = await mountPane(createFakeSavedViewStore([row(), row({ id: 'pane-saved', panels: null })]));
  await act(async () => {
    expect(await views.select('saved')).toMatchObject({ ok: true });
    expect(await paneViews.select('pane-saved')).toMatchObject({ ok: true });
  });
  act(() => paneViews.clearSelection());
  expect(paneViews.selected).toBeNull();

  cleanup();
  await mount({ store });

  expect(views.selected?.view.id).toBe('saved');
});

it('restores the same pane selection on remount after the main screen picks another view', async () => {
  const store = await mountPane(createFakeSavedViewStore([row(), row({ id: 'pane-saved', panels: null })]));
  await act(async () => {
    expect(await paneViews.select('pane-saved')).toMatchObject({ ok: true });
    expect(await views.select('saved')).toMatchObject({ ok: true });
  });

  cleanup();
  await mountPane(store);

  expect(paneViews.selected?.view.id).toBe('pane-saved');
});

it('keeps lent saved views disabled and preserves the main screen panel restore when they unmount', async () => {
  let hideLent!: () => void;
  function LentProbe() {
    const lentViews = useSavedViews();
    return <span>{lentViews.status}</span>;
  }
  function LentControl() {
    const host = useHostPlatform();
    const [mounted, show] = useState(true);
    hideLent = () => show(false);
    return mounted && <LentPanelPlatformContext.Provider value={host}><LentProbe /></LentPanelPlatformContext.Provider>;
  }
  await mount({ children: <LentControl /> });
  expect(screen.getByText('disabled')).toBeTruthy();
  act(() => setMounted(false));
  await act(async () => { await views.select('saved'); });
  act(() => hideLent());
  act(() => setMounted(true));
  expect(opened).toHaveBeenCalledExactlyOnceWith(panels);
});

// #2862 (owner 2026-11-25): in another Scope a held set does not apply and follows instead; a held absolute range stays.
const held: MenuViewPanels = {
  version: 1,
  instances: [
    { id: 'trend', source: { kind: 'declared', panel: 'trend' }, inputs: [], outputs: [{ key: 'room', dimension: 'room', shape: 'set' }, { key: 'span', dimension: 'time', shape: 'range' }] },
    { id: 'distribution', source: { kind: 'declared', panel: 'distribution' }, inputs: [
      { key: 'room', from: 'trend.room', mode: 'hold', use: 'highlight', value: { shape: 'set', values: ['R1'] } },
      { key: 'span', from: 'trend.span', mode: 'hold', value: { shape: 'range', from: '2026-09-01T00:00:00', to: '2026-09-02T00:00:00' } },
    ], outputs: [] },
  ],
};
const followed: MenuViewPanels = { ...held, instances: [held.instances[0]!, { ...held.instances[1]!, inputs: [{ key: 'room', from: 'trend.room', mode: 'follow', use: 'highlight' }, held.instances[1]!.inputs[1]!] }] };

it('opens held sets of a view saved in another Scope as following, and lists them with the Site-bound keys (#2862)', async () => {
  await mount({ saved: row({ panels: held, savedScopeId: 'OTHER' }) });
  let excluded: readonly string[] | undefined;
  await act(async () => { const outcome = await views.select('saved'); excluded = outcome.ok ? outcome.excludedByScope : undefined; });
  expect(opened).toHaveBeenCalledExactlyOnceWith(followed);
  expect(excluded).toEqual(['room']);
  expect(views.scopeExcluded).toEqual({ savedScopeId: 'OTHER', keys: ['room'], panelKeys: ['room'] });
  expect(views.crossScopeSave?.keys).toEqual(['room']);
  // What the screen opened is the saved view as it applies here: not modified.
  expect(views.state.modified).toBe(false);
});

it('keeps held sets of a view saved in the current Scope (#2862)', async () => {
  await mount({ saved: row({ panels: held }) });
  await act(async () => { await views.select('saved'); });
  expect(opened).toHaveBeenCalledExactlyOnceWith(held);
  expect(views.scopeExcluded).toBeNull();
  expect(views.state.modified).toBe(false);
});

it('followHeldSets returns panels with no held set unchanged (#2862)', () => {
  expect(followHeldSets(panels)).toEqual({ panels, keys: [] });
  expect(followHeldSets(panels).panels).toBe(panels);
  expect(followHeldSets(held)).toEqual({ panels: followed, keys: ['room'] });
});

it('followHeldSets keeps a held set\'s receiving mode and leaves an omitted one omitted (#2762)', () => {
  const inputs = (panels: MenuViewPanels) => followHeldSets(panels).panels.instances[1]!.inputs[0]!;
  expect(inputs(held)).toEqual({ key: 'room', from: 'trend.room', mode: 'follow', use: 'highlight' });
  const { use: _use, ...omitted } = held.instances[1]!.inputs[0]!;
  const withoutUse: MenuViewPanels = { ...held, instances: [held.instances[0]!, { ...held.instances[1]!, inputs: [omitted, held.instances[1]!.inputs[1]!] }] };
  const converted = inputs(withoutUse);
  expect(converted).toEqual({ key: 'room', from: 'trend.room', mode: 'follow' });
  expect('use' in converted).toBe(false);
});

it('useSavedViewOpened only hears the user open a view, the open one included, and leaves the stored panels to their owner (#4493)', async () => {
  const heard = vi.fn();
  function Watcher() { useSavedViewOpened(heard); return null; }
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const store = await mount({ registrations: 0, children: <Watcher /> });
  expect(heard).not.toHaveBeenCalled();
  await act(async () => { await views.select('saved'); });
  await act(async () => { await views.select('saved'); });
  expect(heard).toHaveBeenCalledTimes(2);
  expect(views.state.modified).toBe(false);
  const update = vi.spyOn(store, 'update');
  await act(async () => { await views.saveToSelected(); });
  expect(update.mock.calls[0]![1]).not.toHaveProperty('panels');
  expect(heard).toHaveBeenCalledTimes(2);
  expect(warn).not.toHaveBeenCalled();
});

it('a default applied on entry is not an Open for a watcher (#4493)', async () => {
  const heard = vi.fn();
  function Watcher() { useSavedViewOpened(heard); return null; }
  await mount({ store: createFakeSavedViewStore([row()], { 'u1:home': 'saved' }), menus: makeRegistry(true), children: <Watcher /> });
  await waitFor(() => expect(opened).toHaveBeenCalledWith(panels));
  expect(heard).not.toHaveBeenCalled();
});

it('each screen hears only its own picks, and a lent panel hears none (#4493)', async () => {
  const heard = { main: vi.fn(), left: vi.fn(), right: vi.fn(), lent: vi.fn() };
  const picks: Record<string, SavedViews> = {};
  function Watcher({ at }: { at: keyof typeof heard }) {
    useSavedViewOpened(heard[at]);
    picks[at] = useSavedViews();
    return null;
  }
  function Lent() { return <LentPanelPlatformContext.Provider value={useHostPlatform()}><Watcher at="lent" /></LentPanelPlatformContext.Provider>; }
  const pane = (at: 'left' | 'right') => <PaneScreenProvider paneId={at} screen={{ menuId: 'home', params: {}, query: '' }} onChange={() => {}} onLeave={() => {}}><Watcher at={at} /></PaneScreenProvider>;
  await mount({ children: <><Watcher at="main" /><Lent />{pane('left')}{pane('right')}</> });
  await waitFor(() => expect([picks.left!.status, picks.right!.status]).toEqual(['ready', 'ready']));
  const calls = () => Object.values(heard).map(({ mock }) => mock.calls.length);
  await act(async () => { await picks.left!.select('saved'); });
  await act(async () => { await picks.left!.select('saved'); });
  expect(calls()).toEqual([0, 2, 0, 0]);
  await act(async () => { await views.select('saved'); });
  expect(calls()).toEqual([1, 2, 0, 0]);
});

it('a listener that an earlier one removes during the delivery is not called (#4493)', async () => {
  const removed = vi.fn();
  function Second() { useSavedViewOpened(removed); return null; }
  function First() {
    const [kept, keep] = useState(true);
    return <><Remover onOpened={() => flushSync(() => keep(false))} />{kept && <Second />}</>;
  }
  function Remover({ onOpened }: { onOpened: () => void }) { useSavedViewOpened(onOpened); return null; }
  await mount({ children: <First /> });
  await act(async () => { expect(await views.select('saved')).toMatchObject({ ok: true }); });
  expect(removed).not.toHaveBeenCalled();
});

it('a listener that an earlier one adds during the delivery waits for the next pick (#4493)', async () => {
  const added = vi.fn();
  function Second() { useSavedViewOpened(added); return null; }
  function First() {
    const [shown, show] = useState(false);
    useSavedViewOpened(() => flushSync(() => show(true)));
    return shown && <Second />;
  }
  await mount({ children: <First /> });
  await act(async () => { expect(await views.select('saved')).toMatchObject({ ok: true }); });
  expect(added).not.toHaveBeenCalled();
  await act(async () => { expect(await views.select('saved')).toMatchObject({ ok: true }); });
  expect(added).toHaveBeenCalledTimes(1);
});

it('a selection restored on re-entry is not an Open (#4493)', async () => {
  const store = await mount();
  await act(async () => { await views.select('saved'); });
  cleanup();
  opened.mockClear();
  const heard = vi.fn();
  function Watcher() { useSavedViewOpened(heard); return null; }
  await mount({ store, children: <Watcher /> });
  await waitFor(() => expect(opened).toHaveBeenCalledWith(panels));
  expect(heard).not.toHaveBeenCalled();
});

// #4592: a question or any other wait can sit between the press and the write; the write must still be about what is open then.
let platform: ReturnType<typeof useHostPlatform>;
function Platform() { platform = useHostPlatform(); return null; }
type Store = ReturnType<typeof createFakeSavedViewStore>;
const timed: SavedViewSupport = { ...support, contextKeys: ['time'] };
const arrived: MenuViewPanels = { version: 1, instances: [{ id: 'arrived', source: { kind: 'declared', panel: 'arrived' }, inputs: [], outputs: [] }] };

it.each([
  ['another view opened', async () => { expect(await views.select('other')).toMatchObject({ ok: true }); }, 'other'],
  ['the same view opened again', async () => { expect(await views.revertToSaved()).toMatchObject({ ok: true }); }, 'saved'],
  ['another view failed to open', async () => { expect(await views.select('gone')).toMatchObject({ ok: false }); }, undefined],
  ['the selection was cleared', async () => { views.clearSelection(); }, undefined],
  ['Back or a link changed the applied conditions', async () => { platform.setGlobal({ from: '2026-09-01T00:00:00', to: '2026-09-02T00:00:00' }); }, 'saved'],
] as const)('writes nothing over the selected view when %s after the save was asked for (#4592)', async (_name, change, selected) => {
  const store = await mount({ store: createFakeSavedViewStore([row(), row({ id: 'other', panels: arrived })]), declared: timed, children: <Platform /> });
  await act(async () => { await views.select('saved'); });
  act(() => setPanels(null));
  const { saveToSelected } = views;
  await act(change);
  expect(views.selected?.view.id).toBe(selected);
  await act(async () => { expect(await saveToSelected()).toEqual({ ok: false, reason: 'unavailable' }); });
  expect(store.calls).toEqual([]);
  expect(await store.get('saved')).toMatchObject({ view: { version: 1, panels } });
});

it('stores a save asked while another view is still opening, and that opening is dropped (#4592)', async () => {
  const store = await mount({ store: createFakeSavedViewStore([row(), row({ id: 'other', panels: arrived })]) });
  await act(async () => { await views.select('saved'); });
  let release!: () => void;
  store.getHold.set('other', new Promise<void>(resolve => { release = resolve; }));
  let opening!: ReturnType<SavedViews['select']>;
  act(() => { opening = views.select('other'); });
  act(() => setPanels(null));
  await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: true }); });
  await act(async () => { release(); expect(await opening).toEqual({ ok: false, reason: 'cancelled' }); });
  expect(store.rows.get('saved')).toMatchObject({ version: 2, panels: null });
  expect(store.rows.get('other')).toMatchObject({ version: 1, panels: arrived });
  expect(views.selected?.view.id).toBe('saved');
});

it('stores a save on its way when a panel changes meanwhile, and shows the later change as modified (#4592)', async () => {
  const store = await mount();
  await act(async () => { await views.select('saved'); });
  act(() => setPanels(null));
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const { update } = store;
  vi.spyOn(store, 'update').mockImplementationOnce(async (...args) => { await held; return update(...args); });
  let saving!: ReturnType<SavedViews['saveToSelected']>;
  act(() => { saving = views.saveToSelected(); });
  act(() => setPanels(arrived));
  await act(async () => { release(); expect(await saving).toMatchObject({ ok: true }); });
  expect(store.rows.get('saved')).toMatchObject({ version: 2, panels: null });
  expect(views.selected?.view.id).toBe('saved');
  expect(views.state.modified).toBe(true);
});

// The same rule for a new view, except that a selection which was only cleared leaves the user's screen as it was.
it.each([
  ['another view opened', async () => { expect(await views.select('other')).toMatchObject({ ok: true }); }, false],
  ['the same view opened again', async () => { expect(await views.revertToSaved()).toMatchObject({ ok: true }); }, false],
  ['Back or a link changed the applied conditions', async () => { platform.setGlobal({ from: '2026-09-01T00:00:00', to: '2026-09-02T00:00:00' }); }, false],
  ['another view failed to open', async () => { expect(await views.select('gone')).toMatchObject({ ok: false }); }, true],
  ['the selection was cleared', async () => { views.clearSelection(); }, true],
] as const)('a new view asked for before %s is stored only if the screen is still that one (#4592)', async (_name, change, stored) => {
  const store = await mount({ store: createFakeSavedViewStore([row(), row({ id: 'other', panels: arrived })]), declared: timed, children: <Platform /> });
  await act(async () => { await views.select('saved'); });
  act(() => setPanels(null));
  const { saveAs } = views;
  await act(change);
  await act(async () => {
    expect(await saveAs({ name: 'mine', kind: 'menu-view' })).toMatchObject(stored ? { ok: true, value: { view: { panels: null } } } : { ok: false, reason: 'unavailable' });
  });
  expect(store.calls).toEqual(stored ? ['save'] : []);
});

it.each([
  ['the list was read again at a newer version', async (store: Store) => { store.rows.set('saved', { ...row(), version: 7 }); views.refresh(); }, 7],
  ['the view was marked for My Menus', async () => { expect(await views.update('saved', { myMenu: true }, { expectedVersion: 1 })).toMatchObject({ ok: true }); }, 2],
  ['an earlier save finished', async () => { expect(await views.saveToSelected()).toMatchObject({ ok: true }); }, 2],
  ['a key no view stores left the address', async () => { platform.setPage({ focus: null }); }, 1],
] as const)('a kept save still goes through after %s (#4592)', async (_name, change, version) => {
  const menus = createRegistry({ spaces: registry.spaces, groups: registry.groups, menus: registry.menus.map(menu => ({ ...menu, pageKeys: ['focus'] })) });
  const store = await mount({ declared: timed, menus, children: <Platform /> });
  await act(async () => { await views.select('saved'); });
  act(() => platform.setPage({ focus: 'row' }));
  act(() => setPanels(null));
  const { saveToSelected, saveAs } = views;
  await act(() => change(store));
  await waitFor(() => expect(views.selected?.view.version).toBe(version));
  const update = vi.spyOn(store, 'update');
  await act(async () => { expect(await saveToSelected()).toMatchObject({ ok: true }); });
  expect(update).toHaveBeenCalledExactlyOnceWith('saved', expect.objectContaining({ panels: null }), { expectedVersion: version });
  await act(async () => { expect(await saveAs({ name: 'mine', kind: 'menu-view' })).toMatchObject({ ok: true }); });
});

it('a kept save refused for its version goes at the current one on the next try (#4592)', async () => {
  const store = await mount();
  await act(async () => { await views.select('saved'); });
  act(() => setPanels(null));
  const { saveToSelected } = views;
  store.rows.set('saved', { ...row(), version: 5 });
  await act(async () => { expect(await saveToSelected()).toEqual({ ok: false, reason: 'conflict' }); });
  await waitFor(() => expect(views.selected?.view.version).toBe(5));
  await act(async () => { expect(await saveToSelected()).toMatchObject({ ok: true }); });
  expect(store.rows.get('saved')).toMatchObject({ version: 6, panels: null });
});

it('a save over a condition set ignores a page key the set does not store, a new menu view does not (#4592)', async () => {
  const menus = createRegistry({ spaces: registry.spaces, groups: registry.groups, menus: registry.menus.map(menu => ({ ...menu, pageKeys: ['filter'] })) });
  const store = await mount({ store: createFakeSavedViewStore([testSavedView({ id: 'set' })]), declared: { ...timed, pageKeys: ['filter'] }, menus, children: <Platform /> });
  await act(async () => { await views.select('set'); });
  const { saveToSelected, saveAs } = views;
  act(() => platform.setPage({ filter: 'x' }));
  await act(async () => {
    expect(await saveAs({ name: 'mine', kind: 'menu-view' })).toEqual({ ok: false, reason: 'unavailable' });
    expect(await saveToSelected()).toMatchObject({ ok: true });
  });
  expect(store.calls).toEqual(['update']);
});
