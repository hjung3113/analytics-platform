import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { useLayoutEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { buildQuery, emptyGlobal, groupId, spaceId, type MenuViewPanels, type SavedViewSupport } from '@ap/contracts';
import { useHostPlatform, useLeaveRequest, useMyMenus, useSavedViews } from '../../host';
import { createRegistry, I18nProvider, PlatformProvider, useUnsavedGuard } from '../../index';
import { createFakeSavedViewStore, noContext, testAdapter, testSavedView, testSession, testSpace, ToastProbe, useTestSavedViewTableSlots } from '../../testing';
import { readHistoryIdx } from '../../platform/navigationGuard';
import { useMainScreenPanelSlots, useSavedViewPanels } from '../useSavedViewPanels';
import type { ViewSlots } from '../table-slots';

const key = 'platform:saved-view:main-selected:v2:["u1","home"]';
const period = { from: '2026-09-01T00:00:00', to: '2026-09-02T00:00:00' };
const label = { ko: '조회', en: 'Query' };
const support: SavedViewSupport = { menuId: 'home', menuSchemaVersion: 1, contextKeys: ['time'], pageKeys: ['level', 'filter'] };
const menu = {
  group: groupId('overview'), label, description: label, icon: House, permission: 'platform:view' as const,
  requiresScope: false, context: { ...noContext, time: 'apply' as const }, pageType: 'analysis' as const,
  features: { export: false, savedView: true, annotate: false, compare: false, board: false },
};
const heldPanels: MenuViewPanels = { version: 1, instances: [
  { id: 'source', source: { kind: 'declared', panel: 'source' }, inputs: [], outputs: [{ key: 'room', dimension: 'room', shape: 'set' }] },
  { id: 'target', source: { kind: 'declared', panel: 'target' }, outputs: [], inputs: [{ key: 'room', from: 'source.room', mode: 'hold', value: { shape: 'set', values: ['R1'] } }] },
] };
const row = (id: string) => testSavedView({
  id, kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, context: period,
  page: [['filter', id]], savedScopeId: 'MEM', panels: heldPanels,
});

function observeSlots(slot: ViewSlots, record: (method: string, id: string | null) => void) {
  const restore = slot.restore.bind({ ...slot });
  const select = slot.select.bind(slot);
  const apply = slot.apply.bind(slot);
  const spies = [
    vi.spyOn(slot, 'restore').mockImplementation((id, values) => { record('restore', id); restore(id, values); }),
    vi.spyOn(slot, 'select').mockImplementation(id => { record('select', id); select(id); }),
    vi.spyOn(slot, 'apply').mockImplementation((id, values) => { record('apply', id); apply(id, values); }),
  ];
  return () => spies.forEach(spy => spy.mockRestore());
}

function setup({ legacy = false, sidebar = false, bare = false, defaultId, discardSynchronously = false, extraViews = [] }: {
  legacy?: boolean; sidebar?: boolean; bare?: boolean; defaultId?: string; discardSynchronously?: boolean; extraViews?: ReturnType<typeof testSavedView>[];
} = {}) {
  const registry = createRegistry({
    spaces: [testSpace()],
    groups: [{ id: groupId('overview'), space: spaceId('mars'), label, icon: House }],
    menus: [
      { ...menu, id: 'home', path: '/', primary: true, savedViewSupport: support, pageKeys: support.pageKeys, contextResetKeys: ['level'],
        drill: { levels: [{ key: 'level', label }] }, query: { mode: 'apply', autoApplyDefault: !legacy } },
      { ...menu, id: 'plain', path: '/plain', pageKeys: [], features: { ...menu.features, savedView: false } },
    ],
  });
  let href = '/' + buildQuery({ ...emptyGlobal, ...period, scopeId: 'MEM' }, [['filter', 'a']]);
  if (sidebar) href = '/plain';
  else if (bare) href = '/';
  const start = registry.canonicalHref(href);
  window.history.replaceState(null, '', start);
  const store = createFakeSavedViewStore([row('a'), row('b'), ...extraViews], defaultId ? { 'u1:home': defaultId } : {});
  const session = testSession(['platform:view']);
  const listeners = new Set<() => void>();
  const adapter = testAdapter({ session: () => session, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } });
  const writes: string[] = [];
  const replace = window.history.replaceState.bind(window.history);
  const push = window.history.pushState.bind(window.history);
  vi.spyOn(window.history, 'replaceState').mockImplementation((state, unused, url) => {
    const numbering = String(url) === window.location.pathname + window.location.search
      && readHistoryIdx(window.history.state) === null && readHistoryIdx(state) === 0;
    if (!numbering) writes.push('replace');
    replace(state, unused, url);
  });
  vi.spyOn(window.history, 'pushState').mockImplementation((state, unused, url) => { writes.push('push'); push(state, unused, url); });
  const writesToStorage = vi.spyOn(Storage.prototype, 'setItem');
  const calls: [string, string | null, string, string | null][] = [];
  const panelOpens = vi.fn();
  let host!: ReturnType<typeof useHostPlatform>;
  let views!: ReturnType<typeof useSavedViews>;
  let leave!: ReturnType<typeof useLeaveRequest>;
  let dirty!: (value: boolean) => void;
  let setWork!: (value: MenuViewPanels | null) => void;
  let open!: ReturnType<typeof useMyMenus>['open'];
  function Probe() {
    const [on, setOn] = useState(false);
    dirty = setOn;
    useUnsavedGuard(on, {
      leaves: 'address',
      onDiscard: discardSynchronously ? () => flushSync(() => setOn(false)) : undefined,
    });
    host = useHostPlatform();
    views = useSavedViews();
    leave = useLeaveRequest();
    open = useMyMenus().open;
    // Panels the person made here, as a screen registers them that leaves `awaitsView` out.
    const [work, keepWork] = useState<{ value: MenuViewPanels; lifetime: object } | null>(null);
    setWork = value => keepWork(value && { value, lifetime: {} });
    useSavedViewPanels({ value: null, ...(work && { ...work, unsaved: 'easy' as const }), onOpen: panelOpens });
    const scope = host.global.scopeId;
    const table = useTestSavedViewTableSlots('home', scope);
    const panels = useMainScreenPanelSlots(host);
    useLayoutEffect(() => table && observeSlots(table, (method, id) => calls.push(['table', scope, method, id])), [scope, table]);
    useLayoutEffect(() => panels && observeSlots(panels, (method, id) => calls.push(['panel', scope, method, id])), [scope, panels]);
    return null;
  }
  return {
    store, calls, writes, panelOpens, registry, adapter, Probe,
    mount: () => render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} savedViews={store}><Probe /><ToastProbe /></PlatformProvider></I18nProvider>),
    get host() { return host; }, get views() { return views; }, get leave() { return leave; },
    dirty: () => act(() => dirty(true)),
    work: (value: MenuViewPanels | null) => act(() => setWork(value)),
    open: (id = 'b', address = '/?scopeId=MEM') => act(() => open?.('home', id, address)),
    notify: () => act(() => listeners.forEach(listener => listener())),
    pick: (id: string) => act(async () => { await views.select(id); }),
    /** Settled inside `act`: the list answer, the judgement in the effect after it and the render that shows it are all in (#4750). */
    ready: async () => { await act(async () => {}); expect(views.status).toBe('ready'); },
    traverse: (direction: 'back' | 'forward') => act(async () => {
      const arrived = new Promise(resolve => { window.addEventListener('popstate', resolve, { once: true }); });
      window.history[direction]();
      await arrived;
    }),
    selection: (id: string | null) => expect(views.selected?.view.id ?? null).toBe(id),
    quiet: ({ clearCount = 0, addressWrites = [] }: { clearCount?: number; addressWrites?: string[] } = {}) => {
      expect(writesToStorage.mock.calls.filter(([name, value]) => name === key && value === '')).toHaveLength(clearCount);
      expect(writes).toEqual(addressWrites);
      expect(screen.getByRole('list', { name: 'toasts' }).children).toHaveLength(0);
    },
  };
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); window.sessionStorage.clear(); });

it.each([
  ['same Scope and drill path', 'same', 'a'],
  ['other Scope', 'scope', null],
  ['different non-drill values', 'filter', null],
] as const)('judges accepted Back and Forward across %s', async (_label, path, expected) => {
  const test = setup();
  test.mount();
  await test.ready();
  await test.pick('a');
  act(() => test.host.setPage({ level: 'parent' }));
  expect(test.views.state.modified).toBe(true);
  if (path === 'scope') {
    act(() => test.host.setGlobal({ scopeId: 'FDRY' }));
    await test.ready();
  } else act(() => test.host.setPage({ level: 'child', ...(path === 'filter' ? { filter: 'other' } : {}) }));
  test.calls.length = 0;
  test.writes.length = 0;
  await test.traverse('back');
  expect(test.host.pageParam('level')).toBe('parent');
  await test.ready();
  test.selection(path === 'scope' ? null : 'a');
  await test.traverse('forward');
  if (path === 'scope') expect(test.host.global.scopeId).toBe('FDRY');
  else expect(test.host.pageParam('level')).toBe('child');
  await test.ready();
  test.selection(expected);
  expect(test.calls.filter(([, , method]) => method === 'restore')).toEqual([]);
  test.quiet({ clearCount: Number(expected === null) });
});

it.each([
  ['match', 'a'], ['mismatch', null],
] as const)('keeps the %s traversal judgment when the unavailable list becomes ready', async (outcome, expected) => {
  const test = setup();
  const list = vi.spyOn(test.store, 'list').mockRejectedValue(new Error('Unavailable'));
  test.mount();
  await waitFor(() => expect(test.views.status).toBe('unavailable'));
  await test.pick('a');
  act(() => test.host.setPage({ level: 'parent', ...(outcome === 'mismatch' ? { filter: 'other' } : {}) }));
  test.writes.length = 0;
  await test.traverse('back');
  expect(test.host.pageParam('level')).toBeNull();
  test.selection('a');
  await test.traverse('forward');
  expect(test.host.pageParam('level')).toBe('parent');
  test.selection(expected);
  list.mockRestore();
  act(() => test.views.refresh());
  await test.ready();
  test.selection(expected);
  test.quiet({ clearCount: Number(expected === null) });
});

it.each(['pick', 'clear'] as const)('unbinds an unresolved Back comparison on user %s', async action => {
  const test = setup();
  window.sessionStorage.setItem(key, 'a');
  test.mount();
  await test.ready();
  const list = vi.spyOn(test.store, 'list').mockRejectedValue(new Error('Unavailable'));
  act(() => test.views.refresh());
  await waitFor(() => expect(test.views.status).toBe('unavailable'));
  act(() => test.host.setPage({ level: 'parent' }));
  await test.traverse('back');
  expect(test.host.pageParam('level')).toBeNull();
  if (action === 'pick') await test.pick('a');
  else act(() => test.views.clearSelection());
  act(() => test.host.setPage({ filter: 'edited' }, { replace: true }));
  test.writes.length = 0;
  list.mockRestore();
  act(() => test.views.refresh());
  await test.ready();
  test.selection(action === 'pick' ? 'a' : null);
  test.quiet({ clearCount: Number(action === 'clear') });
});

it('projects a selected view’s panels once when the new Scope list becomes ready', async () => {
  const test = setup();
  test.mount();
  await test.ready();
  await test.pick('a');
  test.calls.length = 0;
  test.writes.length = 0;
  test.panelOpens.mockClear();
  act(() => test.host.setGlobal({ scopeId: 'FDRY' }));
  await test.ready();
  test.selection('a');
  expect(test.calls.filter(([, , method]) => method === 'restore')).toEqual([
    ['table', 'FDRY', 'restore', 'a'], ['panel', 'FDRY', 'restore', 'a'],
  ]);
  expect(test.panelOpens.mock.calls).toEqual([[{
    ...heldPanels, instances: [heldPanels.instances[0], {
      ...heldPanels.instances[1], inputs: [{ key: 'room', from: 'source.room', mode: 'follow' }],
    }],
  }, 'a']]);
  test.quiet({ addressWrites: ['push'] });
});

it('hands sidebar arrival to its pick without clearing or restoring the previous id', async () => {
  const test = setup({ sidebar: true, defaultId: 'a' });
  window.sessionStorage.setItem(key, 'a');
  let release!: () => void;
  test.store.getHold.set('b', new Promise(resolve => { release = resolve; }));
  test.mount();
  test.open();
  await test.ready();
  expect(test.calls.filter(([, , , id]) => id !== null)).toEqual([]);
  await act(async () => release());
  await waitFor(() => test.selection('b'));
  expect(test.calls.filter(([, , , id]) => id !== null)).toEqual([
    ['table', 'MEM', 'apply', 'b'], ['panel', 'MEM', 'apply', 'b'],
    ['table', 'MEM', 'select', 'b'], ['panel', 'MEM', 'select', 'b'],
  ]);
  test.quiet({ addressWrites: ['push', 'replace', 'replace', 'push'] });
});

it.each(['confirm', 'cancel'] as const)('delivers a held selection only if the guard answer is %s and the address arrives', async answer => {
  const test = setup();
  test.mount();
  await test.ready();
  await test.pick('a');
  test.dirty();
  test.calls.length = 0;
  test.writes.length = 0;
  await test.pick('b');
  test.selection('a');
  expect(test.calls).toEqual([]);
  test.quiet();
  expect(test.leave).not.toBeNull();
  act(() => test.leave?.[answer]());
  await waitFor(() => test.selection(answer === 'confirm' ? 'b' : 'a'));
  expect(test.calls).toEqual(answer === 'confirm' ? [
    ['table', 'MEM', 'apply', 'b'], ['panel', 'MEM', 'apply', 'b'],
    ['table', 'MEM', 'select', 'b'], ['panel', 'MEM', 'select', 'b'],
  ] : []);
  test.quiet({ addressWrites: answer === 'confirm' ? ['push'] : [] });
});

it('no save starts between a confirmed pick and its address; one waiting on the leave question starts (#4592)', async () => {
  const test = setup();
  test.mount();
  await test.ready();
  await test.pick('a');
  test.dirty();
  await test.pick('b');
  expect(test.views.startSave()).toMatchObject({ refused: null, view: { view: { id: 'a' } } });
  let during: ReturnType<typeof test.views.startSave>['refused'] | undefined;
  test.panelOpens.mockImplementationOnce(() => { during = test.views.startSave().refused; });
  act(() => test.leave?.confirm());
  await waitFor(() => test.selection('b'));
  expect(during).toEqual({ ok: false, reason: 'unavailable' });
  expect(test.views.startSave().refused).toBeNull();
});

it('a changed session refuses a started save (#4592)', async () => {
  const test = setup();
  test.mount();
  await test.ready();
  await test.pick('a');
  const start = test.views.startSave();
  test.notify();
  await test.ready();
  await act(async () => {
    expect(await start.overwrite().save()).toEqual({ ok: false, reason: 'unavailable' });
    expect(await start.saveAs({ name: 'mine', kind: 'menu-view' })).toEqual({ ok: false, reason: 'unavailable' });
  });
  expect(test.store.calls).toEqual([]);
});

it.each(['owner', 'legacy'] as const)('replays a held %s selection after onDiscard commits synchronously', async policy => {
  const test = setup({ legacy: policy === 'legacy', discardSynchronously: true });
  const addressFilter = () => new URLSearchParams(window.location.search).get('filter');
  test.mount();
  await test.ready();
  await test.pick('a');
  test.dirty();
  test.calls.length = 0;
  test.writes.length = 0;

  await test.pick('b');
  expect(test.leave).not.toBeNull();
  expect(addressFilter()).toBe('a');
  test.selection('a');
  expect(window.sessionStorage.getItem(key)).toBe('a');
  expect(test.calls).toEqual([]);
  test.quiet();

  act(() => test.leave?.confirm());

  expect(test.leave).toBeNull();
  expect(addressFilter()).toBe('b');
  test.selection('b');
  expect(window.sessionStorage.getItem(key)).toBe('b');
  expect(test.calls).toEqual([
    ['table', 'MEM', 'apply', 'b'], ['panel', 'MEM', 'apply', 'b'],
    ['table', 'MEM', 'select', 'b'], ['panel', 'MEM', 'select', 'b'],
  ]);
  test.quiet({ addressWrites: ['push'] });
});

it('waits without a deadline and retries a legacy default overtaken by a permission notification', async () => {
  const test = setup({ legacy: true, bare: true, defaultId: 'a' });
  vi.useFakeTimers();
  const get = vi.spyOn(test.store, 'get');
  let release!: () => void;
  test.store.getHold.set('a', new Promise(resolve => { release = resolve; }));
  test.mount();
  await act(async () => {});
  expect(get).toHaveBeenCalledTimes(1);
  test.writes.length = 0;
  await act(async () => vi.advanceTimersByTimeAsync(4000));
  test.selection(null);
  test.quiet();
  test.notify();
  await act(async () => {});
  test.store.getHold.delete('a');
  await act(async () => release());
  expect(get).toHaveBeenCalledTimes(2);
  test.selection('a');
  expect(test.calls.filter(([, , method]) => method === 'restore')).toEqual([
    ['table', null, 'restore', 'a'], ['panel', null, 'restore', 'a'],
  ]);
  test.quiet({ addressWrites: ['replace'] });
});

it('a store change with the same arrival does not hand the view over again (#4868)', async () => {
  const test = setup();
  const secondStore = createFakeSavedViewStore([row('a'), row('b')]);
  let swapStore!: (next: typeof test.store) => void;
  function Wrapper() {
    const [currentStore, setCurrentStore] = useState(test.store);
    swapStore = setCurrentStore;
    return <I18nProvider><PlatformProvider registry={test.registry} adapter={test.adapter} savedViews={currentStore}><test.Probe /><ToastProbe /></PlatformProvider></I18nProvider>;
  }
  render(<Wrapper />);
  await test.ready();
  await test.pick('a');
  test.panelOpens.mockClear();
  test.calls.length = 0;

  act(() => swapStore(secondStore));
  await test.ready();

  test.selection('a');
  expect(test.panelOpens).not.toHaveBeenCalled();
  expect(test.calls.filter(([, , method]) => method === 'restore')).toEqual([]);
});

it('a condition set keeps its running overwrite across a Scope change (#4868)', async () => {
  const cs = testSavedView({ id: 'cs', kind: 'condition-set', context: period, savedScopeId: 'MEM' });
  const test = setup({ extraViews: [cs] });
  test.mount();
  await test.ready();
  await test.pick('cs');

  const origUpdate = test.store.update.bind(test.store);
  let releaseUpdate!: () => void;
  const updateGate = new Promise<void>(resolve => { releaseUpdate = resolve; });
  test.store.update = async (...args) => { await updateGate; return origUpdate(...args); };

  const inFlight = test.views.saveToSelected();
  act(() => test.host.setGlobal({ scopeId: 'FDRY' }));
  await test.ready();
  // Still running across the Scope change, so a second overwrite is refused as saving, not not-reopened.
  await act(async () => {
    expect(await test.views.saveToSelected()).toMatchObject({ ok: false, reason: 'unavailable', code: 'saving' });
  });

  releaseUpdate();
  const firstResult = await act(async () => inFlight);
  expect(firstResult).toMatchObject({ ok: true, value: { view: { id: 'cs', version: 2 } } });
  await test.ready();
  test.store.update = origUpdate;
  await act(async () => {
    expect(await test.views.saveToSelected()).toMatchObject({ ok: true, value: { view: { id: 'cs', version: 3 } } });
  });
});

it('sidebar arrival: refuses a null-panel new view while the picked view is still being read (#4868)', async () => {
  const test = setup({ sidebar: true });
  window.sessionStorage.setItem(key, 'a');
  let release!: () => void;
  test.store.getHold.set('b', new Promise(resolve => { release = resolve; }));
  const saveSpy = vi.spyOn(test.store, 'save');
  test.mount();
  test.open();
  await test.ready();

  test.selection('a');
  await act(async () => {
    expect(await test.views.saveAs({ name: 'NullDuringPick', kind: 'menu-view' })).toMatchObject({ ok: false, reason: 'invalid', code: 'blocked' });
  });
  expect(saveSpy).not.toHaveBeenCalled();

  await act(async () => release());
  await waitFor(() => test.selection('b'));
});

it('sidebar arrival: a superseded pick hands the still-selected view X over (#4868)', async () => {
  const test = setup({ sidebar: true });
  window.sessionStorage.setItem(key, 'a');
  let release!: () => void;
  test.store.getHold.set('b', new Promise(resolve => { release = resolve; }));
  test.mount();
  test.open();
  await test.ready();
  test.dirty();
  test.panelOpens.mockClear();

  await act(async () => release());
  await waitFor(() => expect(test.leave).not.toBeNull());
  act(() => test.leave?.cancel());
  await waitFor(() => expect(test.panelOpens).toHaveBeenCalledWith(heldPanels, 'a'));
  test.selection('a');
});

it('sidebar arrival: panels made while the pick was read stay when it is given up, and the view behind them is not handed over (#4868)', async () => {
  const test = setup({ sidebar: true });
  window.sessionStorage.setItem(key, 'a');
  let release!: () => void;
  test.store.getHold.set('b', new Promise(resolve => { release = resolve; }));
  test.mount();
  test.open();
  await test.ready();
  test.work(heldPanels);

  await act(async () => release());
  await test.ready();
  test.selection('a');
  expect(test.panelOpens).not.toHaveBeenCalled();

  // Emptied by the person afterwards: nothing is on its way any more, so nothing blocks.
  test.work(null);
  expect(test.views.readSaveBlocks()).toEqual([]);
});

it('sidebar arrival: the late answer of an earlier pick does not start the wait of a later one again (#4868)', async () => {
  const test = setup({ sidebar: true, extraViews: [row('c')] });
  window.sessionStorage.setItem(key, 'a');
  const release: Record<string, () => void> = {};
  for (const id of ['b', 'c']) test.store.getHold.set(id, new Promise(resolve => { release[id] = resolve; }));
  test.mount();
  test.open('b');
  await test.ready();
  await test.traverse('back');
  const list = test.store.list.bind(test.store);
  const read = new Promise<void>(resolve => { release['list'] = resolve; });
  test.store.list = async query => { await read; return list(query); };
  // At the address of the view that is still selected, so the list hands that one over.
  test.open('c', '/' + buildQuery({ ...emptyGlobal, ...period, scopeId: 'MEM' }, [['filter', 'a']]));
  await act(async () => {});
  test.work(heldPanels);
  await act(async () => release['c']!());
  test.work(null);
  await act(async () => release['b']!());
  await act(async () => release['list']!());
  await test.ready();
  test.selection('a');
  expect(test.views.readSaveBlocks()).toEqual([]);
  expect(test.panelOpens).toHaveBeenCalledWith(heldPanels, 'a');
});
