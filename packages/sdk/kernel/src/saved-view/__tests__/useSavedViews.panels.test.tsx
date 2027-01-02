import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { followHeldSets, groupId, spaceId, type MenuView, type MenuViewPanels, type Result, type SavedViewEntry, type SavedViewSupport } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useSavedViewOpened, useSavedViewPanels, useSavedViewSupport, useUnsavedGuard, type SavedViewOpenDetail, type UnsavedPanels } from '../../index';
import { PaneScreenProvider, useHostPlatform, useLeaveRequest, useSavedViewTableState, useSavedViews, type SavedViews } from '../../host';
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

function usePanelsAfterOpen(options: Parameters<typeof useSavedViewPanels>[0]) {
  const [handed, setHanded] = useState<{ value: MenuViewPanels | null } | null>(null);
  useSavedViewPanels({
    ...options,
    value: handed ? handed.value : options.value,
    onOpen: (outcome, viewId) => {
      setHanded({ value: outcome === 'unreadable' || outcome?.instances.length === 0 ? null : outcome });
      options.onOpen(outcome, viewId);
    },
  });
  useLayoutEffect(() => { if (handed) setHanded(null); }, [handed]);
}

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

it('compares a saved graph that lists none as the declared panels', async () => {
  await mount({ saved: row({ panels: { version: 1, instances: [] } }) });
  await act(async () => { await views.select('saved'); });
  act(() => setPanels(null));
  expect(views.state.modified).toBe(false);
  act(() => setPanels(panels));
  expect(views.state.modified).toBe(true);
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

it('useSavedViewOpened({ when: "accepted" }) delivers accepted before/after pages, skips cancellation, and fires on guard confirm (#4764)', async () => {
  const accepted: SavedViewOpenDetail[] = [];
  let leave: ReturnType<typeof useLeaveRequest> = null;
  let guardOn = false;
  let setGuard!: (next: boolean) => void;
  function Watcher() {
    const [dirty, setDirty] = useState(false);
    setGuard = setDirty;
    guardOn = dirty;
    useUnsavedGuard(dirty, { leaves: 'address' });
    leave = useLeaveRequest();
    useSavedViewOpened(detail => accepted.push(detail), { when: 'accepted' });
    return null;
  }
  const pagedSupport: SavedViewSupport = { ...support, pageKeys: ['filter'] };
  const pagedMenus = createRegistry({
    spaces: [testSpace()],
    groups: [{ id: groupId('g'), label: { ko: 'G', en: 'G' }, icon: House, space: spaceId('mars') }],
    menus: [{
      id: 'home', group: groupId('g'), primary: true, path: '/', icon: House,
      label: { ko: 'H', en: 'H' }, description: { ko: '', en: '' }, permission: 'platform:view',
      requiresScope: false, context: { ...noContext, time: 'apply' }, savedViews: 'screen',
      query: { mode: 'apply' }, pageType: 'analysis', pageKeys: ['filter'],
      features: { export: false, savedView: true, annotate: false, compare: false, board: false },
    }],
  });
  const viewA = row({ id: 'a', page: [['filter', 'alpha']] });
  const viewEmpty = row({ id: 'empty', page: [] });
  window.history.replaceState(null, '', '/?v=1&filter=init');
  await mount({
    store: createFakeSavedViewStore([viewA, viewEmpty]),
    menus: pagedMenus,
    declared: pagedSupport,
    children: <Watcher />,
  });

  // Accepted open delivers exact before and after page pairs.
  await act(async () => { expect(await views.select('empty')).toMatchObject({ ok: true }); });
  expect(accepted).toHaveLength(1);
  expect(accepted[0]!.before.page).toEqual([['filter', 'init']]);
  expect(accepted[0]!.after.page).toEqual([]);

  // Equal-address open also delivers accepted detail with equal before/after.
  await act(async () => { expect(await views.select('empty')).toMatchObject({ ok: true }); });
  expect(accepted).toHaveLength(2);
  expect(accepted[1]!.before.page).toEqual([]);
  expect(accepted[1]!.after.page).toEqual([]);

  // Cancelled leave guard never delivers accepted; confirmed leave delivers once on arrival.
  act(() => setGuard(true));
  await waitFor(() => expect(guardOn).toBe(true));
  await act(async () => { expect(await views.select('a')).toEqual({ ok: false, reason: 'held' }); });
  expect(accepted).toHaveLength(2);
  act(() => leave?.cancel());
  expect(accepted).toHaveLength(2);

  await act(async () => { expect(await views.select('a')).toEqual({ ok: false, reason: 'held' }); });
  act(() => leave?.confirm());
  await waitFor(() => expect(accepted).toHaveLength(3));
  expect(accepted[2]!.before.page).toEqual([]);
  expect(accepted[2]!.after.page).toEqual([['filter', 'alpha']]);
});

it('guarded opening still confirms selection and accepted event when a child effect normalizes the arriving address (#4764)', async () => {
  const accepted: SavedViewOpenDetail[] = [];
  let leave: ReturnType<typeof useLeaveRequest> = null;
  function Normalizer() {
    const { pageParam, setPage } = useHostPlatform();
    const pins = pageParam('pins');
    useEffect(() => {
      if (pins === 'retired') setPage({ pins: null }, { replace: true });
    }, [pins, setPage]);
    useUnsavedGuard(true, { leaves: 'address' });
    leave = useLeaveRequest();
    useSavedViewOpened(detail => accepted.push(detail), { when: 'accepted' });
    return null;
  }
  const pagedSupport: SavedViewSupport = { ...support, pageKeys: ['filter', 'pins'] };
  const pagedMenus = createRegistry({
    spaces: [testSpace()],
    groups: [{ id: groupId('g'), label: { ko: 'G', en: 'G' }, icon: House, space: spaceId('mars') }],
    menus: [{
      id: 'home', group: groupId('g'), primary: true, path: '/', icon: House,
      label: { ko: 'H', en: 'H' }, description: { ko: '', en: '' }, permission: 'platform:view',
      requiresScope: false, context: { ...noContext, time: 'apply' }, savedViews: 'screen',
      query: { mode: 'apply' }, pageType: 'analysis', pageKeys: ['filter', 'pins'],
      features: { export: false, savedView: true, annotate: false, compare: false, board: false },
    }],
  });
  const retiredView = row({ id: 'retired-pin', page: [['filter', 'alpha'], ['pins', 'retired']] });
  window.history.replaceState(null, '', '/?v=1&filter=init');
  function Host({ children }: { children: ReactNode }) {
    useSavedViewSupport(pagedSupport);
    views = useSavedViews();
    return <>{children}</>;
  }
  render(
    <I18nProvider>
      <PlatformProvider registry={pagedMenus} adapter={testAdapter()} savedViews={createFakeSavedViewStore([retiredView])}>
        <Host><Normalizer /></Host>
      </PlatformProvider>
    </I18nProvider>,
  );
  await waitFor(() => expect(views.status).toBe('ready'));

  await act(async () => { expect(await views.select('retired-pin')).toEqual({ ok: false, reason: 'held' }); });
  act(() => leave?.confirm());
  await waitFor(() => expect(new URLSearchParams(window.location.search).get('pins')).toBeNull());
  expect(new URLSearchParams(window.location.search).get('filter')).toBe('alpha');
  expect(views.selected?.view.id).toBe('retired-pin');
  expect(accepted).toHaveLength(1);
  expect(accepted[0]!.before.page).toEqual([['filter', 'init']]);
  expect(accepted[0]!.after.page).toEqual([['filter', 'alpha'], ['pins', 'retired']]);
});

// #4592: a save stores what was on screen when the user started it. A question, a dialog or the write itself can take any time after that.
let platform: ReturnType<typeof useHostPlatform>;
let dropPanels: () => void;
function Platform() { platform = useHostPlatform(); return null; }
type Store = ReturnType<typeof createFakeSavedViewStore>;
const timed: SavedViewSupport = { ...support, contextKeys: ['time'], pageKeys: ['filter'] };
const instancesOf = (id: string): MenuViewPanels => ({ version: 1, instances: [{ id, source: { kind: 'declared', panel: id }, inputs: [], outputs: [] }] });
const arrived = instancesOf('arrived');
const edited = instancesOf('edited');
const day = { from: '2026-08-01T00:00:00', to: '2026-08-02T00:00:00' };
const held4592 = () => { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; };

/** View `saved` is open at `day` with filter=x and edited panels; a detail (`focus`) is open too. */
async function started4592() {
  function Panels() {
    const [{ value, lifetime }, update] = useState<{ value: MenuViewPanels | null; lifetime: object }>(() => ({ value: null, lifetime: {} }));
    setPanels = next => update(now => ({ ...now, value: next }));
    dropPanels = () => update({ value: null, lifetime: {} });
    useSavedViewPanels({ value, lifetime, onOpen: outcome => update({ value: outcome === 'unreadable' ? null : outcome, lifetime: {} }) });
    return null;
  }
  const menus = createRegistry({ spaces: registry.spaces, groups: registry.groups, menus: registry.menus.map(menu => ({ ...menu, pageKeys: ['focus', 'filter'] })) });
  const stored = { context: day, page: [['filter', 'x'] as [string, string]] };
  const store = await mount({ store: createFakeSavedViewStore([row(stored), row({ id: 'other', ...stored, panels: arrived })]), registrations: 0, declared: timed, menus, children: <><Platform /><Panels /></> });
  await act(async () => { await views.select('saved'); });
  act(() => platform.setPage({ focus: 'row' }));
  act(() => setPanels(edited));
  return store;
}
const traverse = async (go: 'back' | 'forward', focus: string | null) => {
  act(() => window.history[go]());
  await waitFor(() => expect(platform.pageParam('focus')).toBe(focus));
};
/** What can happen after the start: the view then selected, and whether the screen is still the one the save was started on. */
const happenings: readonly [string, (store: Store) => Promise<void>, { selected: string | null; unmoved?: true }][] = [
  ['nothing happened', async () => {}, { selected: 'saved', unmoved: true }],
  ['a panel was edited', async () => { act(() => setPanels(arrived)); }, { selected: 'saved', unmoved: true }],
  ['another view opened', async () => { await act(async () => { await views.select('other'); }); }, { selected: 'other' }],
  ['the same view opened again', async () => { await act(async () => { await views.revertToSaved(); }); }, { selected: 'saved' }],
  ['a pick failed', async () => { await act(async () => { await views.select('gone'); }); }, { selected: null }],
  ['the selection was cleared', async () => { act(() => views.clearSelection()); }, { selected: null }],
  ['the conditions changed', async () => { act(() => platform.setGlobal({ from: '2026-09-01T00:00:00', to: '2026-09-02T00:00:00' })); }, { selected: 'saved' }],
  ['Back', async () => { await traverse('back', null); }, { selected: 'saved' }],
  ['Back and Forward', async () => { await traverse('back', null); await traverse('forward', 'row'); }, { selected: 'saved', unmoved: true }],
  ['Back and Forward reset the panels', async () => { await traverse('back', null); act(() => dropPanels()); await traverse('forward', 'row'); }, { selected: 'saved' }],
  ['a detail closed', async () => { act(() => platform.setPage({ focus: null })); }, { selected: 'saved' }],
  ['the list was read again', async store => {
    const reads = store.reads.length;
    act(() => views.refresh());
    await waitFor(() => expect(store.reads.length).toBeGreaterThan(reads));
    await act(async () => {});
  }, { selected: 'saved', unmoved: true }],
];
const onScreen = { context: day, page: [['filter', 'x']], panels: edited };

describe.each(['before the write', 'while the write is on its way'] as const)('%s', when => {
  const send = async (store: Store, method: 'save' | 'update', happen: (store: Store) => Promise<void>, write: () => Promise<Result<SavedViewEntry>>) => {
    if (when === 'before the write') { await happen(store); await act(async () => { expect(await write()).toMatchObject({ ok: true }); }); return; }
    const held = held4592();
    const original = store[method] as (...args: unknown[]) => Promise<Result<SavedViewEntry>>;
    vi.spyOn(store, method).mockImplementationOnce(async (...args: unknown[]) => { await held.promise; return original(...args); });
    let saving!: Promise<Result<SavedViewEntry>>;
    act(() => { saving = write(); });
    await happen(store);
    await act(async () => { held.release(); expect(await saving).toMatchObject({ ok: true }); });
  };

  it.each(happenings)('%s: the overwrite stores the screen it was started on, over the view that was open (#4592)', async (_name, happen, { selected }) => {
    const store = await started4592();
    const other = store.rows.get('other');
    const start = views.startSave();
    const sent: unknown[][] = [];
    const { update } = store;
    store.update = (...args) => { sent.push(args); return update(...args); };
    await send(store, 'update', happen, start.overwrite().save);
    expect(sent).toEqual([['saved', expect.objectContaining(onScreen), { expectedVersion: 1 }]]);
    expect(store.rows.get('saved')).toMatchObject({ ...onScreen, version: 2 });
    expect(store.rows.get('other')).toEqual(other);
    expect(views.selected?.view.id ?? null).toBe(selected);
    expect(start.isSelected()).toBe(selected === 'saved');
    if (selected === 'other') { expect(views.state.modified).toBe(false); expect(views.startSave().context).toEqual(day); }
    if (_name === 'a panel was edited') expect(views.state.modified).toBe(true);
  });

  it.each(happenings)('%s: the new view stores the screen it was started on (#4592)', async (_name, happen, { selected, unmoved }) => {
    const store = await started4592();
    const { startSave } = views;
    const start = startSave();
    await send(store, 'save', happen, () => start.saveAs({ name: 'mine', kind: 'menu-view' }));
    const mine = [...store.rows.values()].find(view => view.name === 'mine');
    expect(mine).toMatchObject(onScreen);
    expect(store.rows.get('saved')).toMatchObject({ version: 1, panels });
    expect(views.selected?.view.id ?? null).toBe(unmoved ? mine?.id : selected);
    await waitFor(() => expect(views.menuViews).toHaveLength(3));
  });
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

it('a pick made after the save started is not dropped by its write (#4592)', async () => {
  const store = await started4592();
  const start = views.startSave();
  const held = held4592();
  store.getHold.set('other', held.promise);
  let opening!: ReturnType<SavedViews['select']>;
  act(() => { opening = views.select('other'); });
  await act(async () => { expect(await start.overwrite().save()).toMatchObject({ ok: true }); });
  await act(async () => { held.release(); expect(await opening).toMatchObject({ ok: true }); });
  expect(store.rows.get('saved')).toMatchObject(onScreen);
  expect(views.selected?.view.id).toBe('other');
});

it('a newer version saved by someone else is a conflict; confirming that version replaces it with the same content (#4592, #4745)', async () => {
  const store = await started4592();
  const start = views.startSave();
  const theirs = { ...row({ context: { ...day, roomNames: ['ETCH'] }, panels: arrived }), version: 5 };
  store.rows.set('saved', theirs);
  act(() => views.refresh());
  await waitFor(() => expect(views.selected?.view.version).toBe(5));
  await act(async () => { expect(await start.overwrite().save()).toEqual({ ok: false, reason: 'conflict' }); });
  expect(store.rows.get('saved')).toEqual(theirs);
  act(() => setPanels(arrived));
  const over = start.overwrite();
  expect(over.loss?.newerCopy?.version).toBe(5);
  await act(async () => { expect(await over.save({ confirmedVersion: 5 })).toMatchObject({ ok: true }); });
  // What this menu does not support stays as the newer version holds it.
  expect(store.rows.get('saved')).toMatchObject({ version: 6, panels: edited, context: { ...day, roomNames: ['ETCH'] } });
});

it('a retry after a conflict asks again about what the newer version would lose (#4592, #4745)', async () => {
  const store = await started4592();
  const start = views.startSave();
  expect(start.overwrite().loss).toBeNull();
  store.rows.set('saved', { ...row({ panels: null, panelsUnreadable: true }), version: 5 });
  await act(async () => { expect(await start.overwrite().save()).toEqual({ ok: false, reason: 'conflict' }); });
  await waitFor(() => expect(views.selected?.view.version).toBe(5));
  expect(start.overwrite().loss).toMatchObject({ crossScope: null, unreadablePanels: true, newerCopy: { version: 5 } });
});

it('what startSave() returns and values edited in place on the screen change neither the write nor the base of a retry (#4592, #4745)', async () => {
  const screenPanels = instancesOf('shown');
  const screenTable = { groups: { basis: '[]', items: [{ id: 'u:a', label: 'A', members: ['a'] }] } };
  function Table() { useSavedViewTableState('raw', { personal: screenTable }); return null; }
  const store = await mount({ store: createFakeSavedViewStore([row({ context: day })]), declared: timed, children: <><Platform /><Table /></> });
  await act(async () => { await views.select('saved'); });
  act(() => setPanels(screenPanels));
  const start = views.startSave();
  const theirs = { ...row({ context: day, panels: arrived }), version: 2 };
  store.rows.set('saved', theirs);
  // The host edits what it was given, the screen edits what it registered.
  start.view!.view.version = 2;
  start.context.from = '2026-08-01T12:00:00';
  screenPanels.instances[0]!.id = 'changed';
  screenTable.groups.items[0]!.label = 'changed';
  // The list reread is held, so a retry waits instead of sending at the refused version.
  const reread = held4592();
  const { list } = store;
  store.list = async (...args) => { await reread.promise; return list(...args); };
  await act(async () => { expect(await start.overwrite().save()).toEqual({ ok: false, reason: 'conflict' }); });
  const waiting = start.overwrite();
  expect(waiting.waiting).not.toBeNull();
  expect(store.rows.get('saved')).toEqual(theirs);
  const held = { context: day, panels: instancesOf('shown'), tables: { raw: { groups: { basis: '[]', items: [{ id: 'u:a', label: 'A', members: ['a'] }] } } } };
  await act(async () => { reread.release(); });
  await waitFor(() => expect(views.selected?.view.version).toBe(2));
  const ready = await waiting.waiting!;
  expect(ready.loss?.newerCopy?.version).toBe(2);
  await act(async () => { expect(await ready.save({ confirmedVersion: 2 })).toMatchObject({ ok: true }); });
  expect(store.rows.get('saved')).toMatchObject({ ...held, version: 3 });
  await act(async () => { expect(await start.saveAs({ name: 'mine', kind: 'menu-view' })).toMatchObject({ ok: true, value: { view: held } }); });
});

it('a view deleted after the start is refused by the store and nothing else is written (#4592)', async () => {
  const store = await started4592();
  const start = views.startSave();
  store.rows.delete('saved');
  await act(async () => { expect(await start.overwrite().save()).toEqual({ ok: false, reason: 'unavailable' }); });
  await act(async () => { expect(await start.saveAs({ name: 'mine', kind: 'menu-view' })).toMatchObject({ ok: true, value: { view: onScreen } }); });
});

it('refuses a started save once the Scope is another one or the screen is gone (#4592)', async () => {
  const store = await started4592();
  const write = async (start: ReturnType<SavedViews['startSave']>) => {
    expect(await start.overwrite().save()).toEqual({ ok: false, reason: 'unavailable' });
    expect(await start.saveAs({ name: 'mine', kind: 'menu-view' })).toEqual({ ok: false, reason: 'unavailable' });
  };
  const first = views.startSave();
  act(() => platform.setGlobal({ scopeId: 'MEM' }));
  await act(() => write(first));
  await waitFor(() => expect(platform.scope.status).toBe('valid'));
  const second = views.startSave();
  cleanup();
  await write(second);
  expect(store.calls).toEqual([]);
});

it('a Scope that is only checked again refuses nothing (#4592)', async () => {
  const store = await started4592();
  act(() => platform.setGlobal({ scopeId: 'MEM' }));
  await waitFor(() => { expect(platform.scope.status).toBe('valid'); expect(views.selected?.view.id).toBe('saved'); });
  act(() => setPanels(edited));
  const start = views.startSave();
  act(() => platform.retryScope());
  expect(platform.scope.status).toBe('validating');
  await act(async () => { expect(await start.overwrite().save()).toMatchObject({ ok: true }); });
  await waitFor(() => expect(platform.scope.status).toBe('valid'));
  await act(async () => { expect(await start.saveAs({ name: 'mine', kind: 'menu-view' })).toMatchObject({ ok: true }); });
  expect(store.rows.get('saved')).toMatchObject({ version: 2, panels: edited, savedScopeId: 'MEM' });
});

it('a save block decides at the start only (#4592)', async () => {
  let setBlock!: (blocked: boolean) => void;
  function Draft() {
    const [blocked, setBlocked] = useState(false);
    setBlock = setBlocked;
    usePanelsAfterOpen({ value: edited, onOpen: () => {}, saveBlocked: blocked ? mappingReason : undefined });
    return null;
  }
  const store = await mount({ registrations: 0, children: <Draft /> });
  await act(async () => { await views.select('saved'); });
  const start = views.startSave();
  act(() => setBlock(true));
  const blocked = views.startSave();
  expect(blocked.refused).toEqual({ ok: false, reason: 'invalid', code: 'blocked' });
  await act(async () => { expect(await start.overwrite().save()).toMatchObject({ ok: true }); });
  act(() => setBlock(false));
  await act(async () => { expect(await blocked.overwrite().save()).toEqual(blocked.refused); });
  expect(store.calls).toEqual(['update']);
});

it('no save starts while the page that holds the panels is not mounted, and one started before still goes (#4592)', async () => {
  const store = await mount();
  await act(async () => { await views.select('saved'); });
  act(() => setPanels(edited));
  const start = views.startSave();
  act(() => setMounted(false));
  expect(views.startSave().refused).toEqual({ ok: false, reason: 'unavailable' });
  await act(async () => {
    expect(await views.saveToSelected()).toEqual({ ok: false, reason: 'unavailable' });
    expect(await views.saveAs({ name: 'empty', kind: 'menu-view' })).toEqual({ ok: false, reason: 'unavailable' });
  });
  expect(store.calls).toEqual([]);
  await act(async () => { expect(await start.overwrite().save()).toMatchObject({ ok: true }); });
  expect(store.rows.get('saved')).toMatchObject({ panels: edited });
  act(() => setMounted(true));
  expect(views.startSave().refused).toBeNull();
});

it('no save starts on a view with panels before the page of a Scope still being checked is there (#4592)', async () => {
  const seen: [string, boolean, boolean][] = [];
  function Watch() {
    const host = useHostPlatform();
    const { selected, startSave } = useSavedViews();
    useLayoutEffect(() => { if (selected) seen.push([host.scope.status, startSave().refused !== null, selected.view.id === 'saved']); });
    return null;
  }
  window.sessionStorage.setItem(`platform:saved-view:main-selected:v2:${JSON.stringify([platform.user.id, 'home'])}`, 'saved');
  window.history.replaceState(null, '', '/?scopeId=MEM');
  let answer!: () => void;
  const checked = new Promise<void>(resolve => { answer = resolve; });
  const adapter = testAdapter();
  const { validateScope } = adapter;
  adapter.validateScope = async (...args) => { await checked; return validateScope(...args); };
  function Probe() { useSavedViewSupport(support); return null; }
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} savedViews={createFakeSavedViewStore([row()])}><Probe /><Watch /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(seen.some(([status]) => status === 'validating')).toBe(true));
  expect(seen.filter(([status]) => status === 'validating').every(([, refused]) => refused)).toBe(true);
  await act(async () => { answer(); });
  // A screen that registers no panels saves as before once the Scope is valid.
  await waitFor(() => expect(seen.at(-1)).toEqual(['valid', false, true]));
});

it('a condition set started on is overwritten with conditions only (#4592)', async () => {
  const menus = createRegistry({ spaces: registry.spaces, groups: registry.groups, menus: registry.menus.map(menu => ({ ...menu, pageKeys: ['filter'] })) });
  const store = await mount({ store: createFakeSavedViewStore([testSavedView({ id: 'set' })]), declared: timed, menus, children: <Platform /> });
  await act(async () => { await views.select('set'); });
  const start = views.startSave();
  act(() => platform.setGlobal(day));
  await act(async () => { expect(await start.overwrite().save()).toMatchObject({ ok: true }); });
  expect(store.rows.get('set')).toMatchObject({ version: 2, context: {} });
  expect(store.rows.get('set')).not.toHaveProperty('page');
});

// ---------------------------------------------------------------- panels nobody saved (#4638)

let made: (next: { value?: MenuViewPanels | null; unsaved?: UnsavedPanels | null }) => void;
/** The registration of a screen that rates what the user made. Opening a view starts another arrangement with nothing made. */
function RatedPanels() {
  const [now, update] = useState<{ value: MenuViewPanels | null; unsaved: UnsavedPanels | null; lifetime: object }>(() => ({ value: null, unsaved: null, lifetime: {} }));
  made = next => update(last => ({ ...last, ...next }));
  useSavedViewPanels({ ...now, onOpen: outcome => update({ value: outcome === 'unreadable' ? null : outcome, unsaved: null, lifetime: {} }) });
  return null;
}
const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
const PANE = { menuId: 'home', params: {}, query: '' };

it('reports what the screen says it would lose; only what is hard to make again holds a reload (#4638)', async () => {
  await mount({ registrations: 0, children: <RatedPanels /> });
  expect([views.unsavedPanels, reloadAsks()]).toEqual([null, false]);
  act(() => made({ value: edited, unsaved: 'easy' }));
  expect([views.unsavedPanels, reloadAsks()]).toEqual(['easy', false]);
  act(() => made({ unsaved: 'costly' }));
  expect([views.unsavedPanels, reloadAsks()]).toEqual(['costly', true]);
  expect(views.state).toEqual({ modified: false, unsaved: false, unapplied: false });
  await act(async () => { await views.select('saved'); });
  expect([views.unsavedPanels, reloadAsks()]).toEqual([null, false]);
});

it('with a menu view open, panels that equal its own again lose nothing; clearing the selection keeps what was made (#4638)', async () => {
  await mount({ registrations: 0, children: <RatedPanels /> });
  await act(async () => { await views.select('saved'); });
  act(() => made({ value: edited, unsaved: 'costly' }));
  expect(views.unsavedPanels).toBe('costly');
  act(() => made({ value: structuredClone(panels) }));
  expect([views.unsavedPanels, reloadAsks()]).toEqual([null, false]);
  act(() => made({ value: edited }));
  act(() => views.clearSelection());
  expect(views.unsavedPanels).toBe('costly');
});

it('a view that brings its own panels ends what was rated before it, also while the screen still reports it (#4638)', async () => {
  const lifetime = {};
  function Late() { useSavedViewPanels({ value: edited, unsaved: 'costly', lifetime, onOpen: () => {} }); return null; }
  await mount({ registrations: 0, children: <Late /> });
  expect(views.unsavedPanels).toBe('costly');
  await act(async () => { await views.select('saved'); });
  expect([views.selected?.view.id, views.unsavedPanels, reloadAsks()]).toEqual(['saved', null, false]);
});

it('a condition set opened over them keeps them unsaved (#4638)', async () => {
  await mount({ store: createFakeSavedViewStore([testSavedView({ id: 'set' })]), registrations: 0, children: <RatedPanels /> });
  act(() => made({ value: edited, unsaved: 'costly' }));
  await act(async () => { await views.select('set'); });
  expect([views.selected?.view.id, views.unsavedPanels]).toEqual(['set', 'costly']);
});

it.each(['valid', 'forbidden'] as const)('a Scope check that ends in %s changes nothing about them (#4638)', async status => {
  window.history.replaceState(null, '', '/?scopeId=MEM');
  const adapter = testAdapter();
  let verdict: 'valid' | 'forbidden' = 'valid';
  adapter.validateScope = async () => ({ status: verdict, grantedRooms: [] });
  function Probe() { useSavedViewSupport(support); views = useSavedViews(); platform = useHostPlatform(); return null; }
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} savedViews={createFakeSavedViewStore([row()])}><Probe /><RatedPanels /></PlatformProvider></I18nProvider>);
  await waitFor(() => { expect(platform.scope.status).toBe('valid'); expect(views.status).toBe('ready'); });
  act(() => made({ value: edited, unsaved: 'costly' }));
  verdict = status;
  act(() => platform.retryScope());
  expect([platform.scope.status, views.unsavedPanels]).toEqual(['validating', 'costly']);
  await waitFor(() => expect(platform.scope.status).toBe(status));
  expect([views.unsavedPanels, reloadAsks()]).toEqual(['costly', true]);
});

it('a board pane and a lent panel neither report nor hold anything (#4638)', async () => {
  let lentViews: SavedViews;
  function PaneProbe() { paneViews = useSavedViews(); return null; }
  function LentProbe() { lentViews = useSavedViews(); return null; }
  function Lent({ children }: { children: ReactNode }) { return <LentPanelPlatformContext.Provider value={useHostPlatform()}>{children}</LentPanelPlatformContext.Provider>; }
  await mount({ registrations: 0, children: <>
    <PaneScreenProvider paneId="board-pane" screen={PANE} onChange={() => {}} onLeave={() => {}}><PaneProbe /><RatedPanels /></PaneScreenProvider>
    <Lent><LentProbe /></Lent>
  </> });
  await waitFor(() => expect(paneViews.status).toBe('ready'));
  act(() => made({ value: edited, unsaved: 'costly' }));
  expect([views.unsavedPanels, paneViews.unsavedPanels, lentViews!.unsavedPanels, reloadAsks()]).toEqual([null, null, null, false]);
  cleanup();
  // What the main screen holds is not the pane's to report either.
  await mount({ registrations: 0, children: <><RatedPanels /><PaneScreenProvider paneId="board-pane" screen={PANE} onChange={() => {}} onLeave={() => {}}><PaneProbe /></PaneScreenProvider></> });
  await waitFor(() => expect(paneViews.status).toBe('ready'));
  act(() => made({ value: edited, unsaved: 'costly' }));
  expect([views.unsavedPanels, paneViews.unsavedPanels]).toEqual(['costly', null]);
});

// ---------------------------------------------------------------- work made while an answer is on its way (#4638)

const more: MenuViewPanels = { version: 1, instances: [...edited.instances, { id: 'late', source: { kind: 'declared', panel: 'trend' }, inputs: [], outputs: [] }] };
const openId = () => views.selected?.view.id ?? null;
const gate = () => { let answer!: () => void; return { waits: new Promise<void>(resolve => { answer = resolve; }), answer: () => answer() }; };

it.each([
  ['a menu view', 'saved'], ['a condition set', 'set'],
] as const)('%s that arrives after new panel work is given up like one whose address changed (#4638)', async (_name, id) => {
  const store = await mount({ store: createFakeSavedViewStore([row({ page: [] }), testSavedView({ id: 'set' })]), registrations: 0, children: <RatedPanels /> });
  const { waits, answer } = gate();
  store.getHold.set(id, waits);
  let outcome!: ReturnType<SavedViews['select']>;
  act(() => { outcome = views.select(id); });
  act(() => made({ value: edited, unsaved: 'costly' }));
  await act(async () => { answer(); expect(await outcome).toEqual({ ok: false, reason: 'cancelled' }); });
  expect([openId(), views.unsavedPanels]).toEqual([null, 'costly']);
  // The work was there at the next press, so whoever pressed has been asked, and the view opens.
  store.getHold.delete(id);
  await act(async () => { expect(await views.select(id)).toMatchObject({ ok: true }); });
  expect(openId()).toBe(id);
});

it('a view on its way still opens over panels that only moved by themselves (#4638)', async () => {
  const store = await mount({ registrations: 0, children: <RatedPanels /> });
  const { waits, answer } = gate();
  store.getHold.set('saved', waits);
  let outcome!: ReturnType<SavedViews['select']>;
  act(() => { outcome = views.select('saved'); });
  act(() => made({ value: edited, unsaved: null }));
  await act(async () => { answer(); expect(await outcome).toMatchObject({ ok: true }); });
  expect(openId()).toBe('saved');
});

it.each([null, 'easy'] as const)('a default view that arrives late never replaces work already made (%s, #4638)', async unsaved => {
  const store = createFakeSavedViewStore([row()], { 'u1:home': 'saved' });
  const { waits, answer } = gate();
  store.getHold.set('saved', waits);
  await mount({ store, menus: makeRegistry(true), registrations: 0, children: <RatedPanels /> });
  await waitFor(() => expect(store.reads).toContain('get'));
  act(() => made({ value: edited, unsaved }));
  await act(async () => { answer(); await waits; });
  if (unsaved) expect([openId(), views.unsavedPanels]).toEqual([null, 'easy']);
  else await waitFor(() => expect(openId()).toBe('saved'));
});

const bound = vi.fn();
/** What the screen rates at the call, before anything rendered. */
let land: (level: UnsavedPanels | null) => void;
function BoundPanels({ value }: { value: MenuViewPanels | null }) {
  const holder = useRef<string | null>(null), unsaved = useRef<UnsavedPanels | null>(null);
  const [lifetime] = useState(() => ({}));
  land = level => { unsaved.current = level; };
  usePanelsAfterOpen({
    value, lifetime, current: () => ({ heldBy: holder.current, unsaved: unsaved.current }), onOpen: (_outcome, viewId) => { holder.current = viewId ?? null; },
    onViewIdChange: (viewId, stored) => { bound(viewId, stored); if (stored !== undefined) holder.current = viewId ?? (stored && holder.current); },
  });
  return null;
}
/** The panels on screen, changed while a save waits. */
let show: (value: MenuViewPanels) => void;
function ShownPanels() { const [value, update] = useState<MenuViewPanels>(edited); show = update; return <BoundPanels value={value} />; }

it.each(['a new view', 'the open view'] as const)('a save as %s hands back the panels it took, not those on screen when it lands (#4638)', async kind => {
  const store = await mount({ registrations: 0, children: <ShownPanels /> });
  if (kind === 'the open view') await act(async () => { await views.select('saved'); });
  const { waits, answer } = gate();
  const update = store.update.bind(store);
  store.update = async (...args) => { await waits; return update(...args); };
  store.saveHold = waits;
  bound.mockClear();
  const start = views.startSave();
  let saved!: Promise<Result<SavedViewEntry>>;
  act(() => { saved = kind === 'a new view' ? start.saveAs({ name: 'copy', kind: 'menu-view' }) : start.overwrite().save(); });
  act(() => show(more));
  await act(async () => { answer(); expect(await saved).toMatchObject({ ok: true }); });
  expect(bound.mock.calls).toEqual([[openId(), edited]]);
  expect(openId()).not.toBeNull();
});

it('only a save that made the view says so (#4680)', async () => {
  const made = vi.fn();
  function Made() { usePanelsAfterOpen({ value: edited, onOpen: () => {}, onViewIdChange: (viewId, _stored, created) => made(viewId, created) }); return null; }
  await mount({ registrations: 0, children: <Made /> });
  await act(async () => { await views.select('saved'); });
  made.mockClear();
  await act(async () => { await views.saveToSelected(); });
  await act(async () => { await views.saveAs({ name: 'copy', kind: 'menu-view' }); });
  const copy = openId();
  act(() => views.clearSelection());
  expect(made.mock.calls).toEqual([['saved', false], [copy, true], [null, undefined]]);
});

it('a save as a condition set and a cleared selection hand back no panels; a view that is gone hands back that nothing holds them (#4638)', async () => {
  const store = await mount({ registrations: 0, children: <ShownPanels /> });
  bound.mockClear();
  await act(async () => { await views.saveAs({ name: 'set', kind: 'condition-set' }); });
  act(() => views.clearSelection());
  expect(bound.mock.calls).toEqual([[null, undefined], [null, undefined]]);
  // Deleted here.
  await act(async () => { await views.select('saved'); });
  bound.mockClear();
  await act(async () => { await views.remove('saved', { expectedVersion: store.rows.get('saved')!.version }); });
  expect(bound).toHaveBeenCalledWith(null, null);
});

it('a view that a reread no longer lists holds nothing any more (#4638)', async () => {
  const store = await mount({ registrations: 0, children: <ShownPanels /> });
  await act(async () => { await views.select('saved'); });
  bound.mockClear();
  store.update = async () => { store.rows.delete('saved'); return { ok: false, reason: 'conflict' }; };
  await act(async () => { await views.saveToSelected(); });
  await waitFor(() => expect(openId()).toBeNull());
  expect(bound).toHaveBeenCalledWith(null, null);
});

const withSet = () => createFakeSavedViewStore([row(), testSavedView({ id: 'set' })]);
const RELEASED = [null, null];
const reread = async (store: Store) => { const reads = store.reads.length; act(() => views.refresh()); await waitFor(() => expect(store.reads.length).toBeGreaterThan(reads)); await act(async () => {}); };

it.each(['a condition set is open', 'the selection was cleared', 'a condition set was saved'] as const)('the view that holds the panels is deleted, or gone from a reread list, while %s (#4638)', async how => {
  for (const way of ['deleted', 'reread', 'denied'] as const) {
    const store = withSet();
    await mount({ store, registrations: 0, children: <ShownPanels /> });
    await act(async () => { await views.select('saved'); });
    if (how === 'a condition set is open') await act(async () => { await views.select('set'); });
    else if (how === 'the selection was cleared') act(() => views.clearSelection());
    else await act(async () => { await views.saveAs({ name: 'mine', kind: 'condition-set' }); });
    const open = openId();
    bound.mockClear();
    await reread(store);
    expect(bound).not.toHaveBeenCalled();
    if (way === 'deleted') await act(async () => { await views.remove('saved', { expectedVersion: 1 }); });
    else {
      const { list } = store;
      if (way === 'denied') store.list = async (...args) => (await list(...args)).map(item => !item.denied && item.view.id === 'saved' ? { denied: true, id: 'saved', reason: 'permission' } as unknown as typeof item : item);
      else store.rows.delete('saved');
      await reread(store);
    }
    expect([way, bound.mock.calls, openId()]).toEqual([way, [RELEASED], open]);
    cleanup();
    window.sessionStorage.clear();
  }
});

it('an own delete releases the panels at once, without waiting for the list (#4638)', async () => {
  const store = withSet();
  await mount({ store, registrations: 0, children: <ShownPanels /> });
  await act(async () => { await views.select('saved'); });
  await act(async () => { await views.select('set'); });
  bound.mockClear();
  store.list = async () => { throw new Error('down'); };
  await act(async () => { await views.remove('saved', { expectedVersion: 1 }); });
  expect([bound.mock.calls, openId()]).toEqual([[RELEASED], 'set']);
});

it('another view that goes, a list that fails and one still on its way release nothing (#4638)', async () => {
  const store = withSet();
  store.rows.set('other', row({ id: 'other' }) as never);
  await mount({ store, registrations: 0, children: <ShownPanels /> });
  await act(async () => { await views.select('saved'); });
  await act(async () => { await views.select('set'); });
  bound.mockClear();
  await act(async () => { await views.remove('other', { expectedVersion: 1 }); });
  await act(async () => { await views.remove('set', { expectedVersion: 1 }); });
  expect(openId()).toBeNull();
  const { list } = store;
  store.list = async () => { throw new Error('down'); };
  act(() => views.refresh());
  await waitFor(() => expect(views.status).toBe('unavailable'));
  const { waits, answer } = gate();
  store.list = async (...args) => { await waits; return list(...args); };
  act(() => views.refresh());
  expect(bound.mock.calls).not.toContainEqual(RELEASED);
  await act(async () => { answer(); });
  await waitFor(() => expect(views.status).toBe('ready'));
  expect(bound.mock.calls).not.toContainEqual(RELEASED);
});

/** An overwrite of `saved` that waits, with `edited` on screen. */
async function overwriting(store: Store, children: ReactNode = <ShownPanels />) {
  await mount({ store, registrations: 0, declared: timed, children: <><Platform />{children}</> });
  await act(async () => { await views.select('saved'); });
  const { waits, answer } = gate();
  const update = store.update.bind(store);
  store.update = async (...args) => { await waits; return update(...args); };
  bound.mockClear();
  const start = views.startSave();
  let saved!: Promise<Result<SavedViewEntry>>;
  act(() => { saved = start.overwrite().save(); });
  return { start, land: () => act(async () => { answer(); expect(await saved).toMatchObject({ ok: true }); }) };
}

it.each<[string, () => Promise<void>, string | null]>([
  ['the address changed', async () => { act(() => platform.setGlobal(day)); }, 'saved'],
  ['a condition set was opened', async () => { await act(async () => { await views.select('set'); }); }, null],
  ['the selection was cleared', async () => { act(() => views.clearSelection()); }, null],
])('an overwrite reaches the panels its view still holds, though %s meanwhile (#4638)', async (_name, happen, viewId) => {
  const save = await overwriting(withSet());
  await happen();
  await save.land();
  expect(bound.mock.calls.at(-1)).toEqual([viewId, edited]);
});

it('an overwrite reaches no panels another view brought meanwhile (#4638)', async () => {
  const store = createFakeSavedViewStore([row(), row({ id: 'other' })]);
  const save = await overwriting(store);
  await act(async () => { await views.select('other'); });
  bound.mockClear();
  await save.land();
  expect([bound.mock.calls, openId()]).toEqual([[], 'other']);
});

it('an overwrite that lands after a Scope check reaches the panels too (#4638)', async () => {
  window.history.replaceState(null, '', '/?scopeId=MEM');
  const save = await overwriting(withSet());
  act(() => platform.retryScope());
  await waitFor(() => expect(platform.scope.status).toBe('valid'));
  await save.land();
  expect(bound.mock.calls.at(-1)).toEqual(['saved', edited]);
});

it('an own overwrite that is answered, and read back in the list, hands its panels back once (#4523)', async () => {
  const store = await mount({ store: withSet(), registrations: 0, children: <ShownPanels /> });
  await act(async () => { await views.select('saved'); });
  act(() => show(arrived));
  bound.mockClear();
  await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: true, value: { view: { version: 2 } } }); });
  await reread(store);
  await waitFor(() => expect(views.selected?.view.version).toBe(2));
  expect(bound.mock.calls).toEqual([['saved', arrived]]);
});

/** Two overwrites of `saved`: the reply to the first (version 2) is held, a later one of another window (version 3) was read. */
async function overwrittenTwice(store: Store) {
  await mount({ store, registrations: 0, children: <ShownPanels /> });
  await act(async () => { await views.select('saved'); });
  const { waits, answer } = gate();
  const update = store.update.bind(store);
  store.update = async (...args) => { store.update = update; const reply = await update(...args); await waits; return reply; };
  let first!: Promise<Result<SavedViewEntry>>;
  act(() => { first = views.saveToSelected(); });
  await act(async () => { expect(await update('saved', { panels: arrived }, { expectedVersion: 2 })).toMatchObject({ ok: true, value: { view: { version: 3 } } }); });
  await reread(store);
  await waitFor(() => expect(views.selected?.view.version).toBe(3));
  act(() => show(arrived));
  return () => act(async () => { answer(); expect(await first).toMatchObject({ ok: true, value: { view: { version: 2 } } }); });
}

it.each<[string, () => Promise<void>, string | null]>([
  ['the view is still selected', async () => {}, 'saved'],
  ['a condition set is open', async () => { await act(async () => { await views.select('set'); }); }, 'set'],
  ['the selection was cleared', async () => { act(() => views.clearSelection()); }, null],
  ['the view was deleted', async () => { await act(async () => { expect(await views.remove('saved', { expectedVersion: 3 })).toMatchObject({ ok: true }); }); }, null],
])('the reply of an older overwrite reaches no panels once a newer one landed, while %s (#4638)', async (_name, happen, open) => {
  const lateReply = await overwrittenTwice(withSet());
  await happen();
  bound.mockClear();
  await lateReply();
  expect([bound.mock.calls, openId()]).toEqual([[], open]);
});

it('a reread that started before a new view was saved does not release its panels when it answers right after (#4638)', async () => {
  const store = await mount({ registrations: 0, children: <ShownPanels /> });
  const { list } = store, { waits, answer } = gate();
  store.list = async (...args) => { const before = await list(...args); await waits; return before; };
  await reread(store);
  store.list = list;
  bound.mockClear();
  let id: string | undefined;
  await act(async () => {
    const saved = await views.saveAs({ name: 'copy', kind: 'menu-view' });
    id = saved.ok ? saved.value.view.id : undefined;
    // Before anything rendered.
    answer();
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
  });
  await waitFor(() => expect(views.menuViews).toHaveLength(2));
  expect([bound.mock.calls, openId()]).toEqual([[[id, edited]], id]);
});

it('a view read before an overwrite and answered after it opens as the overwrite left it (#4638)', async () => {
  const store = await mount();
  await act(async () => { await views.select('saved'); });
  act(() => setPanels(edited));
  const write = gate(), read = gate();
  const update = store.update.bind(store), get = store.get.bind(store);
  store.update = async (...args) => { await write.waits; return update(...args); };
  store.get = async id => { store.get = get; const before = await get(id); await read.waits; return before; };
  let saved!: Promise<Result<SavedViewEntry>>, picked!: ReturnType<SavedViews['select']>;
  act(() => { saved = views.saveToSelected(); });
  act(() => { picked = views.select('saved'); });
  await act(async () => { write.answer(); expect(await saved).toMatchObject({ ok: true }); });
  opened.mockClear();
  await act(async () => { read.answer(); expect(await picked).toMatchObject({ ok: true }); });
  expect([opened.mock.calls, views.selected?.view.version, views.state.modified]).toEqual([[[edited]], 2, false]);
});

it('the answer the panels give at the call, before a render, decides whether a waiting pick opens and a started save goes on (#4638)', async () => {
  const store = withSet();
  const { waits, answer } = gate();
  await mount({ store, registrations: 0, children: <ShownPanels /> });
  const start = views.startSave();
  store.getHold.set('saved', waits);
  let outcome!: ReturnType<SavedViews['select']>;
  act(() => { outcome = views.select('saved'); });
  land('costly');
  // Told at once, before a render.
  expect(start.overtaken()).toBe(true);
  await act(async () => { answer(); expect(await outcome).toEqual({ ok: false, reason: 'cancelled' }); });
});

it('a save tells whether panel work was made after it started (#4638)', async () => {
  await mount({ registrations: 0, children: <RatedPanels /> });
  act(() => made({ value: edited, unsaved: 'costly' }));
  const start = views.startSave();
  expect(start.overtaken()).toBe(false);
  act(() => made({ value: more }));
  expect(start.overtaken()).toBe(true);
  // What changed is in a view, or nobody's work.
  act(() => made({ unsaved: null }));
  expect(start.overtaken()).toBe(false);
});

it('a save whose reply is older than what is known of its view is no longer what holds the panels, so a pick that waited for it stays (#4638)', async () => {
  const store = createFakeSavedViewStore([row()]);
  await mount({ store, registrations: 0, children: <ShownPanels /> });
  await act(async () => { await views.select('saved'); });
  land('costly');
  const { waits, answer } = gate();
  const update = store.update.bind(store);
  store.update = async (...args) => { store.update = update; const reply = await update(...args); await waits; return reply; };
  const start = views.startSave();
  let first!: Promise<Result<SavedViewEntry>>;
  act(() => { first = start.overwrite().save(); });
  await act(async () => { expect(await update('saved', { panels: arrived }, { expectedVersion: 2 })).toMatchObject({ ok: true, value: { view: { version: 3 } } }); });
  await reread(store);
  await waitFor(() => expect(views.selected?.view.version).toBe(3));
  act(() => show(arrived));
  // The panels look as the first save took them, and version 3 stores something else.
  act(() => show(edited));
  expect(start.overtaken()).toBe(false);
  await act(async () => { answer(); expect(await first).toMatchObject({ ok: true, value: { view: { version: 2 } } }); });
  expect(start.overtaken()).toBe(true);
});

it.each<[string, () => Promise<void>, boolean]>([
  ['nothing happened', async () => {}, false],
  ['the address changed', async () => { act(() => platform.setGlobal(day)); }, false],
  // Its panels came with it, so the pick loses nothing.
  ['another view was opened', async () => { await act(async () => { await views.select('other'); }); }, false],
  ['its view was deleted', async () => { await act(async () => { await views.remove('saved', { expectedVersion: 1 }); }); }, true],
])('a pick that waited for an overwrite would lose what is on screen or not, after %s (#4638)', async (_name, happen, overtaken) => {
  const store = createFakeSavedViewStore([row(), row({ id: 'other' })]);
  await mount({ store, registrations: 0, declared: timed, children: <><Platform /><ShownPanels /></> });
  await act(async () => { await views.select('saved'); });
  const { waits, answer } = gate();
  const update = store.update.bind(store);
  // The write reaches the store before whatever happens next, and only its reply is late.
  store.update = async (...args) => { const reply = await update(...args); await waits; return reply; };
  land('costly');
  const start = views.startSave();
  let saved!: Promise<Result<SavedViewEntry>>;
  act(() => { saved = start.overwrite().save(); });
  await happen();
  await act(async () => { answer(); expect(await saved).toMatchObject({ ok: true }); });
  expect(start.overtaken()).toBe(overtaken);
  // A view that goes after the save landed took the panels with it.
  if (openId() === 'saved') {
    await act(async () => { await views.remove('saved', { expectedVersion: 2 }); });
    expect(start.overtaken()).toBe(true);
  }
});

it('a save as a condition set holds no panels and gives up no pick by itself: the person chose conditions only (#4638)', async () => {
  await mount({ registrations: 0, children: <ShownPanels /> });
  land('costly');
  const start = views.startSave();
  await act(async () => { expect(await start.saveAs({ name: 'set', kind: 'condition-set' })).toMatchObject({ ok: true }); });
  expect(start.overtaken()).toBe(false);
});

it.each(['first', 'second'] as const)('a view deleted while its %s read is on the way does not open, and opens again once it is restored (#4638)', async late => {
  const store = createFakeSavedViewStore([row({ page: [] })]);
  await mount({ store });
  const get = store.get.bind(store), hold = gate(), before = gate();
  let reads = 0;
  store.get = async id => {
    const read = await get(id);
    if (++reads === 1) await before.waits;
    if (reads === (late === 'first' ? 1 : 2)) await hold.waits;
    return read;
  };
  const at = (version: number) => ({ id: 'saved', version });
  store.remove = async id => { store.rows.delete(id); return { ok: true, value: at(3) }; };
  let picked!: ReturnType<SavedViews['select']>;
  await act(async () => { picked = views.select('saved'); });
  expect(reads).toBe(1);
  // Only a write makes a second read; the first is told apart by the delete alone.
  if (late === 'second') {
    await act(async () => { expect(await views.update('saved', { name: 'renamed' }, { expectedVersion: 1 })).toMatchObject({ ok: true }); });
    await act(async () => { before.answer(); });
    await waitFor(() => expect(reads).toBe(2));
  }
  await act(async () => { expect(await views.remove('saved', { expectedVersion: late === 'first' ? 1 : 2 })).toMatchObject({ ok: true }); });
  opened.mockClear();
  await act(async () => { before.answer(); hold.answer(); expect(await picked).toEqual({ ok: false, reason: 'unavailable' }); });
  expect([opened.mock.calls, openId(), reads]).toEqual([[], null, 2]);
  store.restore = async id => { store.rows.set(id, row({ page: [], version: 4 }) as never); return { ok: true, value: { ...at(4), notRestored: 0 } }; };
  await act(async () => { expect(await views.restore('saved', { expectedVersion: 3, idempotencyKey: 'k' })).toMatchObject({ ok: true }); });
  await act(async () => { expect(await views.select('saved')).toMatchObject({ ok: true }); });
  expect([openId(), opened.mock.calls]).toEqual(['saved', [[panels]]]);
});

it('a second read that is still older than what is known is not opened, and there is no third (#4638)', async () => {
  const store = createFakeSavedViewStore([row({ page: [] })]);
  await mount({ store });
  const old = await store.get('saved');
  await act(async () => { await views.update('saved', { name: 'renamed' }, { expectedVersion: 1 }); });
  let reads = 0;
  const { get } = store;
  store.get = async () => { reads += 1; return old; };
  await act(async () => { expect(await views.select('saved')).toEqual({ ok: false, reason: 'unavailable' }); });
  expect([reads, opened.mock.calls, openId()]).toEqual([2, [], null]);
  store.get = get;
  await act(async () => { expect(await views.select('saved')).toMatchObject({ ok: true }); });
});

it('what the second read tells is known afterwards: a write in between reaches no snapshot (#4638)', async () => {
  const store = createFakeSavedViewStore([row({ page: [] })]);
  await mount({ store });
  const old = await store.get('saved');
  await act(async () => { await views.update('saved', { name: 'two' }, { expectedVersion: 1 }); });
  await waitFor(() => expect(views.menuViews).toMatchObject([{ view: { version: 2 } }]));
  const { waits, answer } = gate();
  const update = store.update.bind(store);
  store.update = async (...args) => { const reply = await update(...args); await waits; return reply; };
  let third!: Promise<Result<SavedViewEntry>>;
  act(() => { third = views.update('saved', { name: 'three' }, { expectedVersion: 2 }); });
  await act(async () => { await update('saved', { name: 'four' }, { expectedVersion: 3 }); });
  const { get } = store;
  let reads = 0;
  store.get = async id => ++reads === 1 ? old : get(id);
  store.list = async () => { throw new Error('down'); };
  await act(async () => { expect(await views.select('saved')).toMatchObject({ ok: true }); });
  expect(views.selected?.view).toMatchObject({ name: 'four', version: 4 });
  await act(async () => { answer(); expect(await third).toMatchObject({ ok: true, value: { view: { version: 3 } } }); });
  expect(views.selected?.view.version).toBe(4);
});

it('tells changed conditions apart from changed panels (#4638)', async () => {
  await mount({ declared: timed, registrations: 0, children: <><Platform /><RatedPanels /></> });
  await act(async () => { await views.select('saved'); });
  expect([views.state.modified, views.modifiedBesidesPanels]).toEqual([false, false]);
  act(() => made({ value: edited, unsaved: 'costly' }));
  expect([views.state.modified, views.state.unsaved, views.modifiedBesidesPanels]).toEqual([true, true, false]);
  act(() => platform.setGlobal(day));
  expect([views.state.modified, views.modifiedBesidesPanels]).toEqual([true, true]);
});

it('a new lifetime alone is told to the reader, so work of the ended one stops counting and the next one counts (#4638)', async () => {
  const lifetimes = [{}, {}];
  let renew!: () => void;
  function Same() {
    const [at, next] = useState(0);
    renew = () => next(1);
    useSavedViewPanels({ value: edited, unsaved: 'costly', lifetime: lifetimes[at]!, onOpen: () => {} });
    return null;
  }
  await mount({ store: createFakeSavedViewStore([row({ panels: null })]), registrations: 0, children: <Same /> });
  await act(async () => { await views.select('saved'); });
  expect(views.unsavedPanels).toBeNull();
  act(() => renew());
  expect([views.unsavedPanels, reloadAsks()]).toEqual(['costly', true]);
});

it('a screen that ignores handed panels asks on the first save, sends nothing without confirmation, and stores once confirmed (#4523, #4745)', async () => {
  function Fixed() { useSavedViewPanels({ value: edited, onOpen: () => {} }); return null; }
  const store = await mount({ registrations: 0, children: <Fixed /> });
  await act(async () => { await views.select('saved'); });
  const calls = store.calls.length;
  await act(async () => { expect(await views.saveToSelected()).toEqual({ ok: false, reason: 'conflict' }); });
  expect([store.calls.length, store.rows.get('saved')]).toEqual([calls, expect.objectContaining({ version: 1, panels })]);
  const over = views.startSave().overwrite();
  expect(over.loss?.newerCopy?.version).toBe(1);
  await act(async () => { expect(await over.save({ confirmedVersion: 1 })).toMatchObject({ ok: true, value: { view: { version: 2, panels: edited } } }); });
  expect(store.rows.get('saved')).toMatchObject({ version: 2, panels: edited });
  expect(views.startSave().overwrite().loss).toBeNull();
  await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: true, value: { view: { version: 3, panels: edited } } }); });
});

it('T12 (H5): late Save As after page key change while a condition set is open changes nothing on panels', async () => {
  const cond = testSavedView({ id: 'cond', name: 'cond', kind: 'condition-set', context: {} });
  const store = createFakeSavedViewStore([row(), cond]);
  const calls: (string | null)[] = [];
  const lifetime = {};
  function TrackedPanels() {
    useSavedViewPanels({
      value: edited,
      lifetime,
      onOpen: () => {},
      onViewIdChange: viewId => { calls.push(viewId); },
    });
    return null;
  }
  await mount({ store, registrations: 0, children: <><Platform /><TrackedPanels /></> });
  await act(async () => { expect(await views.select('cond')).toMatchObject({ ok: true }); });
  calls.length = 0;
  const { waits, answer } = gate();
  const origSave = store.save.bind(store);
  store.save = async draft => { await waits; return origSave(draft); };
  let pending!: Promise<unknown>;
  act(() => { pending = views.saveAs({ name: 'new-mv', kind: 'menu-view' }); });
  // Change a page key so unmoved() is false while Save As is in flight
  act(() => { platform.setPage({ q: 'changed' }); });
  await act(async () => { answer(); await pending; });
  expect(calls).toEqual([]);
});

it('IMPL5-callback: onViewIdChange accepts returning callbacks, refuses only literal false, and missing callback counts as not taken', async () => {
  // Compile-time type check: callbacks that returned values on main still compile.
  type Callback = NonNullable<Parameters<typeof useSavedViewPanels>[0]['onViewIdChange']>;
  const arr: (string | null)[] = [];
  const map = new Map<string | null, boolean>();
  const _pushCb: Callback = id => arr.push(id);
  const _mapCb: Callback = id => map.set(id, true);
  const _falseCb: Callback = () => false;
  const _voidCb: Callback = () => {};
  expect([typeof _pushCb, typeof _mapCb, typeof _falseCb, typeof _voidCb]).toEqual(['function', 'function', 'function', 'function']);

  // Runtime check: 0 / '' / null / undefined count as taken; only literal false refuses; missing callback counts as not taken.
  const store = createFakeSavedViewStore([row()]);
  const lifetime = {};
  let mode: 'missing' | 'false' | 'zero' = 'missing';
  const taken: (string | null)[] = [];
  let rerenderHost = () => {};
  let setVal!: (v: MenuViewPanels | null) => void;
  function Host() {
    const [val, sv] = useState<MenuViewPanels | null>(null);
    const [, bump] = useState(0);
    setVal = sv;
    rerenderHost = () => bump(n => n + 1);
    useSavedViewPanels({
      value: val,
      lifetime,
      onOpen: o => { if (o !== 'unreadable') sv(o); },
      ...(mode === 'missing' ? {} : {
        onViewIdChange: (id: string | null) => {
          taken.push(id);
          return mode === 'false' ? false : 0;
        },
      }),
    });
    return null;
  }
  await mount({ store, registrations: 0, children: <><Platform /><Host /></> });
  await act(async () => { expect(await views.select('saved')).toMatchObject({ ok: true }); });
  act(() => { setVal(edited); });
  const origUpdate = store.update.bind(store);
  const origSave = store.save.bind(store);
  const g1 = gate();
  const g2 = gate();
  store.update = async (...args) => { await g1.waits; return origUpdate(...args); };
  store.save = async draft => { await g2.waits; return origSave(draft); };

  // 1. Missing callback: Save As (#2) arrives while callback is absent -> not taken, so earlier overwrite (#1) still delivers once callback is installed.
  let p1!: Promise<unknown>, p2!: Promise<unknown>;
  act(() => { p1 = views.saveToSelected(); });
  act(() => { p2 = views.saveAs({ name: 'copy-missing', kind: 'menu-view' }); });
  await act(async () => { g2.answer(); await p2; });
  expect(taken).toEqual([]);
  mode = 'zero';
  act(() => { rerenderHost(); });
  await act(async () => { g1.answer(); await p1; });
  expect(taken).toEqual([null]); // condition/selection moved to copy-missing, overwrite delivers (null, edited, false)

  // 2. Literal false vs falsy 0: returning 0 counts as taken (blocks earlier overwrite), returning false does not.
  taken.length = 0;
  await act(async () => { expect(await views.select('saved')).toMatchObject({ ok: true }); });
  act(() => { setVal(edited); });
  taken.length = 0;
  const g3 = gate(), g4 = gate();
  store.update = async (...args) => { await g3.waits; return origUpdate(...args); };
  store.save = async draft => { await g4.waits; return origSave(draft); };
  mode = 'zero';
  act(() => { rerenderHost(); });
  act(() => { p1 = views.saveToSelected(); });
  act(() => { p2 = views.saveAs({ name: 'copy-zero', kind: 'menu-view' }); });
  await act(async () => { g4.answer(); await p2; });
  expect(taken).toHaveLength(1); // 0 was taken!
  await act(async () => { g3.answer(); await p1; });
  expect(taken).toHaveLength(1); // earlier overwrite blocked because 0 counted as taken!

  // 3. Literal false refuses and does NOT block earlier overwrite.
  taken.length = 0;
  await act(async () => { expect(await views.select('saved')).toMatchObject({ ok: true }); });
  act(() => { setVal(edited); });
  taken.length = 0;
  const g5 = gate(), g6 = gate();
  store.update = async (...args) => { await g5.waits; return origUpdate(...args); };
  store.save = async draft => { await g6.waits; return origSave(draft); };
  mode = 'false';
  act(() => { rerenderHost(); });
  act(() => { p1 = views.saveToSelected(); });
  act(() => { p2 = views.saveAs({ name: 'copy-false', kind: 'menu-view' }); });
  await act(async () => { g6.answer(); await p2; });
  expect(taken).toHaveLength(1); // called and returned false -> not taken
  mode = 'zero';
  act(() => { rerenderHost(); });
  await act(async () => { g5.answer(); await p1; });
  expect(taken).toHaveLength(2); // earlier overwrite delivered!
});

it('a new view sent before the open one arrives and replaces the panels takes nothing of them, also where the panels report no lifetime (#4523)', async () => {
  const store = await mount();
  await act(async () => { await views.select('saved'); });
  cleanup();
  const { list, save } = store;
  const read = gate(), written = gate();
  store.list = async (...args) => { await read.waits; return list(...args); };
  store.save = async draft => { await written.waits; return save(draft); };
  const ready = mount({ store });
  act(() => { setPanels(edited); });
  let sent!: Promise<unknown>;
  act(() => { sent = views.saveAs({ name: 'mine', kind: 'menu-view' }); });
  opened.mockClear();
  await act(async () => { read.answer(); });
  await ready;
  expect([opened.mock.calls, views.selected?.view.id]).toEqual([[[panels]], 'saved']);
  await act(async () => { written.answer(); expect(await sent).toMatchObject({ ok: true, value: { view: { panels: edited } } }); });
  expect(views.selected?.view.id).toBe('saved');
});
