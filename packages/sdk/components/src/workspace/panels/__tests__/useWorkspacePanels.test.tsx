// @vitest-environment jsdom
// The hook only: what holds, writes, saves and returns focus around `model.ts`. Which panel opens or closes is `model.test.ts`.
import { act, useEffect } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contextCapabilities, defineEndpoint, groupId, menuPermission, NO_FEATURES, PANEL_INSTANCE_INPUTS_MAX, PANEL_INSTANCES_MAX, spaceId, type AnalysisSelection, type MenuViewPanels, type PanelInstance, type Session } from '@ap/contracts';
import * as kernel from '@ap/kernel';
import { createRegistry, I18nProvider, PlatformProvider, usePlatform, useTabWork, useUnsavedGuard } from '@ap/kernel';
import { useMainTabOptional, useScreenSessionGeneration } from '@ap/kernel/host';
import { createFakeSavedViewStore, memoryStorage, testAdapter, testMenu, testSavedView, testSession, testSpace, useLeaveRequest, useSavedViews, useToastsForTest, type SavedViews } from '@ap/kernel/testing';
import { installResizeObserver } from '../../../dock/__tests__/harness';
import { PanelWorkspace } from '../../PanelWorkspace';
import { panelSlots, type PanelSlotRules } from '../model';
import type { OpenPanel } from '../projection';
import { useWorkspacePanels, type PanelStatus, type WorkspacePanels } from '../useWorkspacePanels';

/** A trend by item, and a lent pair that inherits the item: the shape of Configuration. */
const LINKED = panelSlots({
  source: { role: 'pub', saved: 'always' },
  keep: { query: 'all' }, order: 'declared',
  panels: {
    trend: { address: { item: 'local' } },
    orig: { source: 'src/view', beside: 'copy', inputs: { time: { dimension: 'wall-clock', shape: 'range', none: 'page' } }, address: { item: 'ovr', inherits: 'local', closed: 'off' } },
  },
});
/** Pinned panels over a drill, where a query change drops what is not held or pinned. */
const PINNED = panelSlots({
  source: { panel: 'bars', reserved: 'held-source' },
  keep: { query: 'pinned', depth: 'held' }, pins: 'pins',
  panels: { bars: {}, table: { beside: 'table-held', inputs: { day: { dimension: 'date', shape: 'range' } } } },
});
const RANGE = { shape: 'range', from: '2026-11-01T00:00:00', to: '2026-11-02T00:00:00' } as const;
const DAYS = { shape: 'range', from: '2026-11-01', to: '2026-11-02' } as const;

const permission = menuPermission('analytics:view');
const endpoint = defineEndpoint<Record<string, never>, string>({
  id: 'demo.main', menuId: 'demo', permission, requiresScope: true, paramKeys: {}, kinds: [], mergeTimeDomain: false, context: { time: 'apply' },
});
const pageKeys = ['local', 'ovr', 'pins', 'day'];
const menu = testMenu({
  id: 'demo', path: '/demo', group: groupId('demo'), permission, requiresScope: true,
  context: contextCapabilities(endpoint.context), query: { mode: 'apply', autoApplyDefault: true },
  features: { ...NO_FEATURES, savedView: true }, pageKeys, repeatedPageKeys: ['pins'], contextResetKeys: ['day'],
  savedViewSupport: { menuId: 'demo', menuSchemaVersion: 1, contextKeys: ['time'], pageKeys },
  panels: [{ id: 'pub', title: { ko: '발행', en: 'Publisher' }, grain: 'item', endpoints: [endpoint], displayInputs: {}, outputs: [{ key: 'day', action: 'select', selection: { dimension: 'date', shape: 'range', label: { ko: '날짜', en: 'Date' } } }], queryInputs: { context: ['scopeId', 'time'], page: [] } },
    { id: 'table', title: { ko: '표', en: 'Table' }, grain: 'item', endpoints: [endpoint], queryInputs: { context: ['scopeId', 'time'], page: [] }, displayInputs: { page: [{ key: 'day', selection: 'highlight' }] }, outputs: [] }],
});
const registry = createRegistry({
  permissions: [permission], spaces: [testSpace({ homeMenuId: 'demo' })],
  groups: [{ id: groupId('demo'), label: { ko: '데모', en: 'Demo' }, icon: (() => null) as never, space: spaceId('mars') }],
  menus: [menu, testMenu({ id: 'other', path: '/other', group: groupId('demo'), permission, primary: false })],
});

interface Props { renderWorkspace?: boolean; inspectKept?: (value: unknown) => void; rules?: PanelSlotRules; status?: PanelStatus | (() => PanelStatus); hold?: Record<string, AnalysisSelection | null>; dirty?: boolean; depth?: number; away?: readonly string[]; saveBlocked?: { ko: string; en: string } | undefined; workspace?: boolean; onClosed?: (panel: OpenPanel, cleared: readonly string[]) => void }
let host: HTMLDivElement;
let root: Root;
let panels: WorkspacePanels<PanelStatus>;
let views: SavedViews;
let platform: ReturnType<typeof usePlatform>;
let toasts: ReturnType<typeof useToastsForTest>;
let leave: ReturnType<typeof useLeaveRequest>;
let focusReturn: ReturnType<typeof vi.fn<() => void>>;

function Harness({ rules = LINKED, status = 'ready', hold = { time: RANGE }, dirty = false, depth, away, saveBlocked, onClosed, workspace = true, inspectKept, renderWorkspace }: Props) {
  platform = usePlatform();
  views = useSavedViews();
  leave = useLeaveRequest();
  toasts = useToastsForTest();
  useUnsavedGuard(dirty, { leaves: 'address' });
  panels = useWorkspacePanels(rules, {
    hold, depth, focusReturn, away, saveBlocked, onClosed, titles: { orig: { ko: '원본', en: 'Original' } },
    useFacts: () => {
      const current = typeof status === 'function' ? status() : status;
      return { facts: current, status: { orig: current } };
    },
  });
  // Stands for a mounted `PanelWorkspace`, which takes every request it is given.
  const { reveal } = panels.workspace;
  useEffect(() => { if (workspace && !renderWorkspace) reveal?.onHandled?.(); }, [workspace, renderWorkspace, reveal]);
  if (renderWorkspace) return <PanelWorkspace
    panels={panels.open.filter(panel => panel.slot === 'trend' || panel.slot === 'orig').map(panel => ({
      id: panel.slot, title: { ko: panel.slot, en: panel.slot }, render: () => <span>{panel.slot}</span>,
    }))}
    presets={[{ id: 'default', label: { ko: '기본', en: 'Default' }, layout: { type: 'group', panels: ['trend', 'orig'] } }]}
    initialPreset="default" initialMode="fit" compactBelow={0} label={{ ko: '패널', en: 'Panels' }} persistKey="reveal"
    revealRequest={reveal}
  />;
  return inspectKept ? <KeptWorkProbe inspect={inspectKept} /> : null;
}
function KeptWorkProbe({ inspect }: { inspect: (value: unknown) => void }) {
  const work = useTabWork<unknown>();
  useEffect(() => { inspect(work?.left); }, [inspect, work]);
  return null;
}
let tabs: ReturnType<typeof useMainTabOptional>;
/** Another live tab or renewed session is another screen, as in `RouteOutlet`. */
function Tabbed(props: Props) {
  tabs = useMainTabOptional();
  const sessionGen = useScreenSessionGeneration();
  const menuId = usePlatform().route?.menu.id;
  return menuId === 'other' ? null : <Harness key={`${tabs?.screenKey ?? ''}|${sessionGen}`} {...props} />;
}
const BASE = '/mars/demo?v=1&scopeId=MEM&from=2026-11-01T00%3A00%3A00&to=2026-11-02T00%3A00%3A00';
/** The server renews the session: the same user, at another revision. */
let renew: (next?: Session) => Promise<void>;
let replaceAdapter: () => Promise<void>;
async function mount(query: string, given: Props = {}, savedViews = createFakeSavedViewStore(), mainTabs = false) {
  window.history.replaceState(null, '', BASE + query);
  let session = testSession(['analytics:view']);
  const listeners = new Set<() => void>();
  const createAdapter = () => testAdapter({ session: () => session, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } });
  let adapter = createAdapter();
  renew = next => act(async () => {
    if (next) session = next;
    listeners.forEach(listener => listener());
  });
  let props = given;
  const render = (next: Props = {}) => {
    props = { ...props, ...next };
    return act(async () => root.render(
      <I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={savedViews} mainTabs={mainTabs}><Tabbed {...props} /></PlatformProvider></I18nProvider>,
    ));
  };
  replaceAdapter = () => { adapter = createAdapter(); return render(); };
  await render();
  return render;
}
const slots = () => panels.open.map(({ slot, mode }) => mode === 'hold' ? `${slot}*` : slot);
const param = (key: string) => new URLSearchParams(window.location.search).get(key);
const addHeld = () => panels.workspace.addition!.onAdd({ source: 'src/view', inputs: { time: RANGE }, mode: 'hold' });
const viewOf = (graph: MenuViewPanels | null, over: { id?: string; to?: string; page?: [string, string][] } = {}) => testSavedView({
  id: over.id ?? 'view', kind: 'menu-view', menuId: 'demo', menuSchemaVersion: 1,
  context: { from: RANGE.from, to: over.to ?? RANGE.to }, page: over.page ?? [], chartOptions: {}, layout: null, panels: graph,
});
const plain = (id: string, panel = id): PanelInstance => ({ id, source: { kind: 'declared', panel }, inputs: [], outputs: [] });
const madeChart = (id: string, field = 'quantity'): PanelInstance =>
  ({ id, source: { kind: 'chart', config: { version: 1, kind: 'bar', x: { field: 'storeId', type: 'category' }, measures: [{ field }] } }, inputs: [], outputs: [] });
const open = (id: string) => act(async () => { expect(await views.select(id)).toMatchObject({ ok: true }); });
/** The scope whose layout waits for the new view. No workspace is mounted here, so the hook captured the stored one. */
function handedFrom() {
  const captured = panels.workspace.handover?.captured;
  return captured && 'from' in captured ? captured.from : undefined;
}
async function savedPanels() {
  let graph: MenuViewPanels | null | undefined;
  await act(async () => {
    const saved = await views.saveAs({ name: 'now', kind: 'menu-view' });
    expect(saved).toMatchObject({ ok: true });
    if (saved.ok && saved.value.view.kind === 'menu-view') graph = saved.value.view.panels;
  });
  return graph;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('localStorage', memoryStorage());
  focusReturn = vi.fn<() => void>();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('address writes', () => {
  it('pushes an opened item and replaces a followed selection; the same item again writes nothing', async () => {
    await mount('');
    const push = vi.spyOn(window.history, 'pushState'), replace = vi.spyOn(window.history, 'replaceState');
    await act(async () => panels.openItem('trend', 'a'));
    expect(slots()).toEqual(['trend', 'orig']);
    expect(push).toHaveBeenCalledTimes(1);
    replace.mockClear();
    await act(async () => panels.pick('orig', 'b', true));
    expect([param('local'), param('ovr')]).toEqual(['a', 'b']);
    expect(push).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledTimes(1);
    await act(async () => panels.pick('orig', 'b', true));
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it('does not write for the same item under a query written another way', async () => {
    await mount('&local=%61');
    const push = vi.spyOn(window.history, 'pushState');
    const before = panels.workspace.reveal?.seq ?? 0;
    await act(async () => panels.openItem('trend', 'a'));
    expect(push).not.toHaveBeenCalled();
    expect(panels.workspace.reveal!.seq).toBeGreaterThan(before);
  });

  it('a refused write changes nothing: the panel, its place and focus stay until the leave is confirmed', async () => {
    await mount('&local=a', { dirty: true });
    const purge = vi.fn((done: () => void) => done());
    await act(async () => panels.close('orig', purge));
    expect(leave).not.toBeNull();
    await act(async () => leave!.cancel());
    expect(slots()).toEqual(['trend', 'orig']);
    expect(param('ovr')).toBeNull();
    expect(purge).not.toHaveBeenCalled();
    expect(focusReturn).not.toHaveBeenCalled();

    await act(async () => panels.close('orig', purge));
    expect(purge).not.toHaveBeenCalled();
    await act(async () => leave!.confirm());
    expect(purge).toHaveBeenCalledTimes(1);
    expect(slots()).toEqual(['trend']);
    expect(param('ovr')).toBe('off');
    expect(focusReturn).toHaveBeenCalledTimes(1);
  });

  it('an open waits for the write too', async () => {
    await mount('&local=a', { dirty: true });
    await act(async () => panels.openItem('trend', 'b'));
    expect(panels.item('trend')).toBe('a');
    const { seq } = panels.workspace.reveal ?? { seq: 0 };
    await act(async () => leave!.confirm());
    expect(panels.item('trend')).toBe('b');
    expect(panels.workspace.reveal!.seq).toBeGreaterThan(seq);
  });

  it('a close with nothing to write runs at once, through the purge', async () => {
    await mount('&local=a', { dirty: true });
    await act(async () => { addHeld(); });
    const purge = vi.fn((done: () => void) => done());
    act(() => panels.close('copy', purge));
    expect(leave).toBeNull();
    expect(purge).toHaveBeenCalledTimes(1);
    expect(slots()).toEqual(['trend', 'orig']);
  });

  it.each<[string, () => Promise<void>]>([
    ['another panel was added', () => act(async () => { addHeld(); })],
    ['another panel was added and closed again', async () => {
      await act(async () => { addHeld(); });
      await act(async () => panels.close('copy'));
    }],
    ['the Scope changed there and back', async () => {
      await act(async () => platform.setGlobal({ scopeId: 'MEM2' }));
      await act(async () => platform.setGlobal({ scopeId: 'MEM' }));
    }],
  ])('ignores the late answer of a write asked for before %s', async (_, between) => {
    await mount('&local=a', { dirty: true });
    const purge = vi.fn();
    await act(async () => panels.close('orig', purge));
    const late = leave!;
    await between();
    await act(async () => late.confirm());
    expect(purge).not.toHaveBeenCalled();
    expect(param('ovr')).toBeNull();
    expect(slots()).toContain('orig');
  });

  it('a hold and the confirmation of an earlier close in one turn: only the hold happens', async () => {
    await mount('&local=a', { dirty: true });
    const purge = vi.fn((done: () => void) => done());
    await act(async () => panels.close('orig', purge));
    const late = leave!;
    await act(async () => { addHeld(); late.confirm(); });
    expect(purge).not.toHaveBeenCalled();
    expect(param('ovr')).toBeNull();
    expect(slots()).toEqual(['trend', 'orig', 'copy*']);
  });

  it('ignores a late answer when the gesture would now write something else', async () => {
    const render = await mount('&local=a', { dirty: true, status: 'pending' });
    await act(async () => panels.close('trend'));
    // The linked trend can draw now, so closing the trend must also keep its item.
    await render({ status: 'ready' });
    await act(async () => leave!.confirm());
    expect(param('local')).toBe('a');
    expect(slots()).toEqual(['trend', 'orig']);
  });
});

describe('callbacks kept from an earlier render', () => {
  it('takes only the first of two gestures from one render, but every selection', async () => {
    await mount('&local=a');
    const { close, pick } = panels;
    await act(async () => { addHeld(); close('orig'); });
    expect(slots()).toEqual(['trend', 'orig', 'copy*']);
    await act(async () => close('orig'));
    expect(slots()).toEqual(['trend', 'orig', 'copy*']);
    await act(async () => pick('orig', 'stale', true));
    expect(param('ovr')).toBeNull();
    const now = panels.pick;
    await act(async () => { now('orig', 'b', true); now('orig', 'c', true); });
    expect(param('ovr')).toBe('c');
  });

  it('does nothing after the address moved, even when it came back', async () => {
    await mount('&local=a');
    const { pick } = panels;
    await act(async () => platform.setPage({ ovr: 'b' }));
    await act(async () => platform.setPage({ ovr: null }));
    await act(async () => pick('orig', 'stale', true));
    expect(param('ovr')).toBeNull();
  });

  it('does not add once the panel cannot draw, after another owner, or after unmount', async () => {
    const render = await mount('&local=a');
    const kept = panels.workspace.addition!;
    const add = () => kept.onAdd({ source: 'src/view', inputs: { time: RANGE }, mode: 'hold' });
    await render({ status: 'pending' });
    expect(panels.workspace.addition).toBeUndefined();
    await act(async () => { expect(add()).toBeUndefined(); });
    await render({ status: 'ready' });
    await act(async () => platform.setGlobal({ scopeId: 'MEM2' }));
    await act(async () => { expect(add()).toBeUndefined(); });
    expect(slots()).toEqual(['trend', 'orig']);
    const { pick } = panels;
    act(() => root.render(null));
    act(() => pick('orig', 'gone', true));
    expect(param('ovr')).toBeNull();
  });
});

describe('focus', () => {
  it('returns once the panel is gone, and a selection that focus makes is not followed', async () => {
    await mount('&local=a');
    await act(async () => { addHeld(); });
    focusReturn.mockImplementation(() => {
      expect(slots()).toEqual(['trend', 'copy*']);
      panels.pick('orig', 'focused', true);
    });
    await act(async () => panels.close('orig'));
    expect(focusReturn).toHaveBeenCalledTimes(1);
    expect(param('ovr')).toBeNull();
    await act(async () => panels.pick('orig', 'b', true));
    expect(param('ovr')).toBe('b');
  });

  it('stays with the workspace when the second panel of a pair closes', async () => {
    await mount('&local=a');
    await act(async () => { addHeld(); });
    await act(async () => panels.close('copy'));
    expect(focusReturn).not.toHaveBeenCalled();
  });
});

describe('owner', () => {
  /** The store does the write at once; its answer waits. */
  function lateAnswer(store: ReturnType<typeof createFakeSavedViewStore>, method: 'save' | 'update' | 'list') {
    const original = store[method].bind(store) as (...args: unknown[]) => Promise<unknown>;
    let answer = () => {};
    const waits = new Promise<void>(done => { answer = done; });
    Object.assign(store, { [method]: async (...args: unknown[]) => { const result = await original(...args); await waits; return result; } });
    return () => act(async () => { Object.assign(store, { [method]: original }); answer(); });
  }
  const overwrite = async () => { let result!: Awaited<ReturnType<SavedViews['saveToSelected']>>; await act(async () => { result = await views.saveToSelected(); }); return result.ok ? 'saved' : result.reason; };
  const storedIds = (store: ReturnType<typeof createFakeSavedViewStore>, id = 'view') => { const row = store.rows.get(id); return row?.kind === 'menu-view' ? row.panels?.instances.map(instance => instance.id) ?? [] : null; };
  const CHARTS: MenuViewPanels = { version: 1, instances: [madeChart('chart-1'), plain('bars')] };

  it('a renewed session opens the stored panels of the view again, without what was made since, and a save after it keeps them (#4733)', async () => {
    const store = createFakeSavedViewStore([viewOf(CHARTS)]);
    await mount('', { rules: PINNED, depth: 2 }, store);
    await open('view');
    act(() => { panels.addChart(madeChart('chart-2'), { pin: true }); });
    const { revision } = platform;
    await renew();
    expect([platform.revision > revision, slots(), views.unsavedPanels]).toEqual([true, ['saved-instance-chart-1', 'bars'], null]);
    expect([await overwrite(), storedIds(store)]).toEqual(['saved', ['chart-1', 'bars']]);
  });

  // Read before the answer: a record begun while a save ran knows only its version (#4523), so the next save is refused, and one over the newer copy needs the person's yes (#4745).
  it.each([['before', true, 'saved'], ['after', false, 'conflict']])('a view saved with a new chart whose answer comes after a renewal, %s the views are read again: a step and the next save keep the chart (#4733)', async (_name, listLast, next) => {
    const store = createFakeSavedViewStore([viewOf(null)]);
    const render = await mount('', { rules: PINNED, depth: 2 }, store);
    await open('view');
    act(() => { panels.addChart(madeChart('chart-1')); });
    const answer = lateAnswer(store, 'update');
    await act(async () => { void views.saveToSelected(); });
    expect(storedIds(store)).toEqual(['chart-1']);
    const list = listLast ? lateAnswer(store, 'list') : async () => {};
    await renew();
    await answer();
    await list();
    await render({ depth: 3 });
    expect([slots(), await overwrite(), storedIds(store)]).toEqual([['saved-instance-chart-1'], next, ['chart-1']]);
    if (next === 'conflict') {
      expect([await overwrite(), store.rows.get('view')?.version]).toEqual(['conflict', 2]);
      const over = views.startSave().overwrite();
      expect(over.loss?.newerCopy).toMatchObject({ version: 2, changedPanels: [], removedPanels: [] });
      await act(async () => { expect(await over.save({ confirmedVersion: 2 })).toMatchObject({ ok: true }); });
    } else expect(await overwrite()).toBe('saved');
    expect([store.rows.get('view')?.version, storedIds(store)]).toEqual([listLast ? 4 : 3, ['chart-1']]);
  });

  it('a new view whose answer comes after a renewal keeps its chart, and the view that is open keeps its own (#4733)', async () => {
    const store = createFakeSavedViewStore([viewOf(CHARTS)]);
    const render = await mount('', { rules: PINNED, depth: 2 }, store);
    await open('view');
    act(() => { panels.addChart(madeChart('chart-2')); });
    const answer = lateAnswer(store, 'save');
    await act(async () => { void views.saveAs({ name: 'new', kind: 'menu-view' }); });
    const made = [...store.rows.keys()].find(id => id !== 'view')!;
    await renew();
    await answer();
    await render({ depth: 3 });
    expect([views.selected?.view.id, slots(), await overwrite()]).toEqual(['view', ['saved-instance-chart-1'], 'saved']);
    expect([storedIds(store), storedIds(store, made)]).toEqual([['chart-1'], ['chart-1', 'bars', 'chart-2']]);
  });

  it('a value held before a renewal is neither shown nor stored after it, when its read is refused then (#4733)', async () => {
    const store = createFakeSavedViewStore([viewOf(CHARTS)]);
    const render = await mount('', { rules: PINNED, depth: 2, hold: { day: DAYS } }, store);
    await open('view');
    await act(async () => { panels.add('table', { day: DAYS }); });
    expect(JSON.stringify([panels.open, panels.graph])).toContain(DAYS.to);
    await render({ status: 'denied', hold: { day: null } });
    const list = lateAnswer(store, 'list');
    await renew();
    expect(JSON.stringify([panels.open, panels.graph])).not.toContain(DAYS.to);
    await list();
    expect(JSON.stringify([panels.open, panels.graph])).not.toContain(DAYS.to);
    expect([await overwrite(), storedIds(store)]).toEqual(['saved', ['chart-1', 'bars']]);
    expect(JSON.stringify(store.rows.get('view'))).not.toContain(`"value"`);
  });

  it('until the view is read again after a renewal, and when that fails, nothing is saved over it (#4733)', async () => {
    const store = createFakeSavedViewStore([viewOf(CHARTS)]);
    await mount('', { rules: PINNED, depth: 2 }, store);
    await open('view');
    const list = lateAnswer(store, 'list');
    await renew();
    expect([await overwrite(), storedIds(store)]).toEqual(['unavailable', ['chart-1', 'bars']]);
    await list();
    expect([slots(), await overwrite()]).toEqual([['saved-instance-chart-1', 'bars'], 'saved']);
    const read = store.list.bind(store);
    store.list = () => Promise.reject(new Error('offline'));
    await renew();
    expect([views.status, await overwrite(), storedIds(store)]).toEqual(['unavailable', 'unavailable', ['chart-1', 'bars']]);
    store.list = read;
    await renew();
    expect([slots(), await overwrite(), storedIds(store)]).toEqual([['saved-instance-chart-1', 'bars'], 'saved', ['chart-1', 'bars']]);
  });

  describe('panels made after a renewal, before the views are read again (#4733)', () => {
    const REFUSED = { ok: false, reason: 'unavailable', code: 'not-reopened' };
    const save = async () => { let result: unknown; await act(async () => { result = await views.saveToSelected(); }); return result; };
    const make = (id: string) => act(async () => { panels.addChart(madeChart(id), { pin: true }); });
    /** Opens the view, renews the session and leaves the list unanswered. */
    async function renewed(store: ReturnType<typeof createFakeSavedViewStore>, given: Props = {}) {
      const render = await mount('', { rules: PINNED, depth: 2, ...given }, store);
      await open('view');
      const list = lateAnswer(store, 'list');
      await renew();
      expect(slots()).toEqual([]);
      return { render, list };
    }

    it.each([
      ['a chart', () => { panels.addChart(madeChart('own'), { pin: true }); }, ['saved-instance-own']],
      ['a panel of the list', () => { panels.add('table'); }, ['table']],
    ])('%s stays, the view is not written, and opening it again brings its panels and the save back', async (_name, edit, own) => {
      const store = createFakeSavedViewStore([viewOf(CHARTS)]);
      const { list } = await renewed(store);
      await act(async () => edit());
      expect(await save()).toEqual(REFUSED);
      await list();
      expect([views.status, slots(), views.selected?.view.id, views.unsavedPanels !== null]).toEqual(['ready', own, 'view', true]);
      expect([await save(), storedIds(store)]).toEqual([REFUSED, ['chart-1', 'bars']]);
      await open('view');
      expect([slots(), await overwrite(), storedIds(store)]).toEqual([['saved-instance-chart-1', 'bars'], 'saved', ['chart-1', 'bars']]);
    });

    it('stay when the first read fails and a later one answers', async () => {
      const store = createFakeSavedViewStore([viewOf(CHARTS)]);
      await mount('', { rules: PINNED, depth: 2 }, store);
      await open('view');
      const read = store.list.bind(store);
      store.list = () => Promise.reject(new Error('offline'));
      await renew();
      await make('own');
      store.list = read;
      await act(async () => views.refresh());
      expect([views.status, slots(), await save()]).toEqual(['ready', ['saved-instance-own'], REFUSED]);
    });

    it('once kept, closing them opens nothing by itself; another renewal does', async () => {
      const store = createFakeSavedViewStore([viewOf(CHARTS)]);
      const { list } = await renewed(store);
      await make('own');
      await list();
      await act(async () => panels.close('saved-instance-own'));
      await act(async () => views.refresh());
      expect([slots(), await save()]).toEqual([[], REFUSED]);
      await renew();
      expect([slots(), await overwrite()]).toEqual([['saved-instance-chart-1', 'bars'], 'saved']);
    });

    it('stay when the view is picked again or saved as a new one before the read, and can be saved', async () => {
      const store = createFakeSavedViewStore([viewOf(CHARTS)]);
      const { list } = await renewed(store);
      await open('view');
      await make('own');
      await list();
      expect([slots(), await overwrite(), storedIds(store)]).toEqual([['saved-instance-chart-1', 'bars', 'saved-instance-own'], 'saved', ['chart-1', 'bars', 'own']]);

      const again = lateAnswer(store, 'list');
      await renew();
      await make('first');
      await act(async () => { expect(await views.saveAs({ name: 'new', kind: 'menu-view' })).toMatchObject({ ok: true }); });
      const { id } = views.selected!.view;
      await make('second');
      await again();
      expect([views.selected?.view.id, slots()]).toEqual([id, ['saved-instance-first', 'saved-instance-second']]);
      expect([await overwrite(), storedIds(store, id), storedIds(store)]).toEqual(['saved', ['first', 'second'], ['chart-1', 'bars', 'own']]);
    });

    it.each(['before', 'after'])('go with the Scope they were made in, and the view opens in one chosen %s the read', async when => {
      const store = createFakeSavedViewStore([viewOf({ version: 1, instances: [plain('bars')] })]);
      const { list } = await renewed(store);
      await make('own');
      if (when === 'after') await list();
      await act(async () => platform.setGlobal({ scopeId: 'MEM2' }));
      if (when === 'before') await list();
      expect([slots(), await overwrite(), storedIds(store)]).toEqual([['bars'], 'saved', ['bars']]);
    });

    it.each([[true, ['saved-instance-own'], REFUSED], [false, ['saved-instance-chart-1', 'bars'], { ok: true }]])('decide also for a view that is of this menu version only later (made: %s)', async (made, shown, saved) => {
      const store = createFakeSavedViewStore([viewOf(CHARTS)]);
      await mount('', { rules: PINNED, depth: 2 }, store);
      await open('view');
      const row = store.rows.get('view')!;
      store.rows.set('view', { ...row, menuSchemaVersion: 2 } as typeof row);
      await renew();
      expect(slots()).toEqual([]);
      if (made) await make('own');
      store.rows.set('view', row);
      await act(async () => views.refresh());
      expect([slots(), await save()]).toMatchObject([shown, saved]);
    });

    it('do not keep a condition set from being saved over', async () => {
      const store = createFakeSavedViewStore([testSavedView({ id: 'view', kind: 'condition-set', context: { from: RANGE.from, to: RANGE.to } })]);
      const { list } = await renewed(store);
      await make('own');
      await list();
      expect([slots(), await overwrite()]).toEqual([['saved-instance-own'], 'saved']);
    });
  });

  it.each([[false, []], [true, ['saved-instance-chart-1']]])('deleting the view that holds a chart leaves the user\'s own pin (%s) to decide what a step closes (#4733)', async (pin, left) => {
    const store = createFakeSavedViewStore();
    const render = await mount('', { rules: PINNED, depth: 2 }, store);
    act(() => { panels.addChart(madeChart('chart-1'), { pin }); });
    await savedPanels();
    await render({ depth: 3 });
    expect(slots()).toEqual(['saved-instance-chart-1']);
    const { id, version } = views.selected!.view;
    await act(async () => { expect(await views.remove(id, { expectedVersion: version })).toMatchObject({ ok: true }); });
    expect([slots(), views.unsavedPanels]).toEqual([['saved-instance-chart-1'], 'costly']);
    await render({ depth: 2 });
    expect(slots()).toEqual(left);
  });

  it('a chart that takes the id of one closed while the view was being saved is not the one the view holds (#4733)', async () => {
    const store = createFakeSavedViewStore([viewOf(null)]);
    const render = await mount('', { rules: PINNED, depth: 2 }, store);
    await open('view');
    act(() => { panels.addChart(madeChart('chart-1')); });
    act(() => { panels.addChart(madeChart('chart-2')); });
    const answer = lateAnswer(store, 'update');
    await act(async () => { void views.saveToSelected(); });
    await act(async () => panels.close('saved-instance-chart-1'));
    act(() => { panels.addChart(madeChart('chart-1', 'other')); });
    act(() => { panels.edit(madeChart('chart-2', 'edited')); });
    await answer();
    expect([storedIds(store), views.unsavedPanels]).toEqual([['chart-1', 'chart-2'], 'costly']);
    await render({ depth: 3 });
    expect(slots()).toEqual(['saved-instance-chart-2']);
  });

  it.each([['another Scope', ['MEM2']], ['another Scope and back', ['MEM2', 'MEM']]])('a save over the open view after %s keeps its panels (#4733)', async (_name, scopes) => {
    const store = createFakeSavedViewStore([viewOf({ version: 1, instances: [plain('bars')] })]);
    await mount('', { rules: PINNED }, store);
    await open('view');
    for (const scopeId of scopes) await act(async () => platform.setGlobal({ scopeId }));
    await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: true }); });
    expect([slots(), store.rows.get('view')]).toMatchObject([['bars'], { panels: { instances: [{ id: 'bars' }] } }]);
  });

  it('starts from the address again for another Scope', async () => {
    await mount('&local=a');
    await act(async () => { addHeld(); });
    await act(async () => panels.close('orig'));
    expect(slots()).toEqual(['trend', 'copy*']);
    await act(async () => platform.setGlobal({ scopeId: 'MEM2' }));
    expect(slots()).toEqual(['trend', 'orig']);
    expect(await savedPanels()).toBeNull();
  });
});

describe('the workspace props', () => {
  it('offers the titled panel and returns the slot an add opened', async () => {
    await mount('&local=a');
    const { addition } = panels.workspace;
    expect(addition!.items).toEqual([{ id: 'orig', title: { ko: '원본', en: 'Original' }, again: 'hold', slots: ['orig', 'copy'] }]);
    expect(addition!.toolbarDraft!(addition!.items[0]!)).toEqual({ source: 'src/view', inputs: { time: RANGE } });
    await act(async () => { expect(addHeld()).toBe('copy'); });
    await act(async () => panels.close('orig'));
    expect(panels.workspace.addition!.items[0]!.again).toBe('follow');
    await act(async () => { expect(panels.workspace.addition!.onAdd({ source: 'src/view', inputs: { time: RANGE } })).toBe('orig'); });
    expect(slots()).toEqual(['trend', 'orig', 'copy*']);
  });

  it('offers nothing when there is nothing to hold', async () => {
    await mount('&local=a', { hold: { time: null } });
    expect(panels.workspace.addition).toBeUndefined();
  });

  it('keeps one reveal request across renders, and brings a linked panel forward only once it can draw', async () => {
    const render = await mount('', { status: 'pending' });
    await act(async () => panels.openItem('trend', 'a'));
    const first = panels.workspace.reveal;
    expect(first).toMatchObject({ panelId: 'trend', restoreHidden: true });
    await render();
    expect(panels.workspace.reveal).toBe(first);
    await render({ status: 'ready' });
    expect(panels.workspace.reveal).toMatchObject({ panelId: 'orig', seq: first!.seq + 1 });
    await render({ status: 'pending' });
    expect(panels.workspace.reveal).toMatchObject({ panelId: 'orig', seq: first!.seq + 1 });
  });

  it('an item confirmed after its linked panel was ready and then denied does not bring that panel forward when it is ready again', async () => {
    const render = await mount('&local=a', { status: 'pending', dirty: true });
    const before = panels.workspace.reveal;
    await act(async () => panels.openItem('trend', 'b'));
    await render({ status: 'ready' });
    expect(panels.workspace.reveal).toBe(before);
    await render({ status: 'denied' });
    await act(async () => leave!.confirm());
    expect(panels.item('trend')).toBe('b');
    const shown = panels.workspace.reveal;
    expect(shown).toMatchObject({ panelId: 'trend' });
    await render({ status: 'ready' });
    expect(panels.workspace.reveal).toBe(shown);
  });

  it('offers a request until a workspace takes it, the last one too, and the second of a pair waits for that', async () => {
    const render = await mount('', { rules: PINNED, hold: { day: DAYS } });
    const reveal = () => { const { panelId, seq, onHandled } = panels.workspace.reveal!; return { panelId, seq, waiting: onHandled !== undefined }; };
    await act(async () => { panels.add('table'); });
    await render({ workspace: false });
    await act(async () => { panels.add('table', { day: DAYS }); });
    const { seq } = reveal();
    expect(reveal()).toEqual({ panelId: 'saved-instance-table-held', seq, waiting: true });
    await render({ workspace: true });
    expect(reveal()).toEqual({ panelId: 'table', seq: seq + 1, waiting: false });
    await render({ workspace: false });
    expect(reveal()).toEqual({ panelId: 'table', seq: seq + 1, waiting: false });
  });

  it('brings both panels of a new pair forward, one after the other', async () => {
    await mount('', { rules: PINNED, hold: { day: DAYS } });
    await act(async () => panels.add('table'));
    const seq = panels.workspace.reveal!.seq;
    await act(async () => { panels.add('table', { day: DAYS }); });
    expect(slots()).toEqual(['table', 'saved-instance-table-held*']);
    // Two requests: the new panel, then the one it was added beside.
    expect(panels.workspace.reveal).toMatchObject({ panelId: 'table', seq: seq + 2 });
  });
});

describe('saved views', () => {
  const held: MenuViewPanels = { version: 1, instances: [
    { ...plain('pub'), outputs: [{ key: 'time', dimension: 'wall-clock', shape: 'range' }] },
    { ...plain('copy', 'src/view'), inputs: [{ key: 'time', mode: 'hold', from: 'pub.time', value: RANGE }] },
  ] };

  const UNREADABLE = '저장된 패널 구성을 읽을 수 없어 기본 패널로 열었습니다.';
  const brokenView = () => ({ ...viewOf(null, { id: 'broken', page: [['local', 'a']] }), panelsUnreadable: true }) as ReturnType<typeof viewOf>;

  it('opens a graph and saves it back; an unreadable one opens the address panels and says so', async () => {
    const store = createFakeSavedViewStore([viewOf(held, { page: [['local', 'a']] }), brokenView()]);
    await mount('', {}, store);
    await open('view');
    expect(slots()).toEqual(['trend', 'copy*']);
    expect(await savedPanels()).toEqual(held);
    await open('broken');
    expect(slots()).toEqual(['trend', 'orig']);
    expect(panels.notice?.ko).toBe(UNREADABLE);
  });

  it.each(['saveBlocked', 'blockSave'] as const)('a refused edit given as `%s` counts where the address alone opened the panels, with and without a view, until it is gone (#4638)', async way => {
    const render = await mount('', {}, createFakeSavedViewStore([viewOf(null, { page: [['local', 'a']] })]));
    expect(panels.graph).toBeNull();
    const block = (reason?: { ko: string; en: string }) => way === 'saveBlocked' ? render({ saveBlocked: reason }) : act(async () => panels.blockSave(reason));
    await block({ ko: '고르세요', en: 'Choose' });
    expect(views.unsavedPanels).toBe('costly');
    await open('view');
    await block();
    expect([panels.graph, views.unsavedPanels, views.state.modified]).toEqual([null, null, false]);
    await block({ ko: '고르세요', en: 'Choose' });
    expect([views.unsavedPanels, views.state.modified, views.saveBlocked.length]).toEqual(['costly', true, 1]);
    await block();
    expect([views.unsavedPanels, views.state.modified]).toEqual([null, false]);
  });

  it('the menu\'s refused edit and the drawer\'s are one: the menu\'s reason shows first, and the work counts until both are gone (#4638)', async () => {
    const own = { ko: '메뉴', en: 'Menu' }, draft = { ko: '서랍', en: 'Drawer' };
    const render = await mount('', { saveBlocked: own });
    await act(async () => panels.blockSave(draft));
    expect([views.saveBlocked, views.unsavedPanels]).toEqual([[own], 'costly']);
    await render({ saveBlocked: undefined });
    expect([views.saveBlocked, views.unsavedPanels]).toEqual([[draft], 'costly']);
    await act(async () => panels.blockSave(undefined));
    expect([views.saveBlocked, views.unsavedPanels]).toEqual([[], null]);
  });

  it('a held copy is unsaved until the view is saved over, saved as another or opened again (#4638)', async () => {
    await mount('', {}, createFakeSavedViewStore([viewOf(null, { page: [['local', 'a']] })]));
    await open('view');
    const hold = () => act(async () => { addHeld(); });
    await hold();
    expect(views.unsavedPanels).toBe('easy');
    await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: true }); });
    expect(views.unsavedPanels).toBeNull();
    // The save keeps the view's id, so nothing but the mark tells the panel is stored once the selection goes.
    await act(async () => views.clearSelection());
    expect([slots(), views.unsavedPanels]).toEqual([['trend', 'orig', 'copy*'], null]);
  });

  it('a connection chosen as the panel already declares it is no change; another one is, until it is back (#4638)', async () => {
    const follow = (use?: 'filter' | 'highlight'): PanelInstance => ({ ...plain('table'), inputs: [{ key: 'day', from: 'held-source.day', mode: 'follow', ...(use && { use }) }] });
    const source: PanelInstance = { ...plain('held-source', 'bars'), outputs: [{ key: 'day', dimension: 'date', shape: 'range' }] };
    await mount('', { rules: PINNED, hold: { day: DAYS } }, createFakeSavedViewStore([viewOf({ version: 1, instances: [follow(), source] })]));
    await open('view');
    const choose = async (use: 'filter' | 'highlight') => { await act(async () => { panels.edit(follow(use), { connections: true }); }); return views.unsavedPanels; };
    expect([await choose('filter'), await choose('highlight')]).toEqual(['costly', null]);
  });

  it('keeps the unreadable notice through an edit and a refused save, until the replacement is saved', async () => {
    const store = createFakeSavedViewStore([brokenView()]);
    await mount('', {}, store);
    await open('broken');
    await act(async () => { addHeld(); });
    expect(panels.notice?.ko).toBe(UNREADABLE);
    vi.spyOn(store, 'update').mockResolvedValueOnce({ ok: false, reason: 'unavailable' });
    await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: false }); });
    expect(panels.notice?.ko).toBe(UNREADABLE);
    await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: true }); });
    expect(panels.notice).toBeNull();
    expect(slots()).toEqual(['trend', 'orig', 'copy*']);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['another view', () => open('view')],
    ['a new view saved from it', () => savedPanels()],
  ])('ends the unreadable notice of changed panels with %s', async (_, leaveView) => {
    await mount('', {}, createFakeSavedViewStore([brokenView(), viewOf(held, { page: [['local', 'a']] })]));
    await open('broken');
    await act(async () => { addHeld(); });
    await leaveView();
    expect(panels.notice).toBeNull();
  });

  it('says it again after a Scope change: the same view stays selected and its panels are still unread', async () => {
    await mount('', {}, createFakeSavedViewStore([brokenView()]));
    await open('broken');
    await act(async () => platform.setGlobal({ scopeId: 'MEM2' }));
    expect(platform.global.scopeId).toBe('MEM2');
    expect(views.selected?.view.id).toBe('broken');
    expect(panels.notice?.ko).toBe(UNREADABLE);
  });

  it('an Open with no graph and the same address ends the wait of an earlier save: that save does not take the selection', async () => {
    const store = createFakeSavedViewStore([viewOf(null, { page: [['local', 'a']] })]);
    await mount('&local=a', {}, store);
    const save = store.save.bind(store);
    let answer!: () => void;
    vi.spyOn(store, 'save').mockImplementationOnce(async draft => {
      const result = await save(draft);
      await new Promise<void>(resolve => { answer = resolve; });
      return result;
    });
    let pending!: Promise<unknown>;
    await act(async () => { pending = views.saveAs({ name: 'Before the Open', kind: 'menu-view' }); });
    const address = window.location.href;
    await open('view');
    expect(window.location.href).toBe(address);
    await act(async () => { answer(); expect(await pending).toMatchObject({ ok: true }); });
    expect(views.selected?.view.id).toBe('view');
  });

  it('an edit while a save is in flight keeps the save: the view is bound', async () => {
    const store = createFakeSavedViewStore();
    await mount('&local=a', {}, store);
    const save = store.save.bind(store);
    let answer!: () => void;
    vi.spyOn(store, 'save').mockImplementationOnce(async draft => {
      const result = await save(draft);
      await new Promise<void>(resolve => { answer = resolve; });
      return result;
    });
    let pending!: Promise<unknown>;
    await act(async () => { pending = views.saveAs({ name: 'In flight', kind: 'menu-view' }); });
    await act(async () => { addHeld(); });
    await act(async () => { answer(); await pending; });
    expect(views.selected?.view.name).toBe('In flight');
    expect(slots()).toEqual(['trend', 'orig', 'copy*']);
  });

  it('an Open that brings other conditions is not a query change; the next change of conditions is', async () => {
    const graph: MenuViewPanels = { version: 1, instances: [plain('bars'), plain('table')] };
    await mount('', { rules: PINNED }, createFakeSavedViewStore([viewOf(graph, { to: '2026-11-05T00:00:00' })]));
    // The panels are on screen before their address is, as when the router renders the move later.
    const push = window.history.pushState.bind(window.history);
    const between: string[][] = [];
    vi.spyOn(window.history, 'pushState').mockImplementation((...move) => {
      flushSync(() => {});
      between.push(slots());
      push(...move);
    });
    await open('view');
    expect(between).toEqual([['bars', 'table']]);
    expect(param('to')).toBe('2026-11-05T00:00:00');
    expect(panels.open.map(({ panel }) => panel)).toContain('bars');
    await act(async () => platform.setGlobal({ to: '2026-11-06T00:00:00' }));
    expect(slots()).toEqual([]);
  });

  it('an Open with the same conditions leaves the next change of conditions to count as one', async () => {
    const graph: MenuViewPanels = { version: 1, instances: [plain('bars'), plain('table')] };
    await mount('', { rules: PINNED }, createFakeSavedViewStore([viewOf(graph)]));
    await open('view');
    expect(panels.open.map(({ panel }) => panel)).toContain('bars');
    await act(async () => platform.setGlobal({ to: '2026-11-06T00:00:00' }));
    expect(slots()).toEqual([]);
  });

  it('blocks saving with the limit reason while an address panel takes the graph over the limit, and closes nothing for it', async () => {
    const graph: MenuViewPanels = { version: 1, instances: Array.from({ length: PANEL_INSTANCES_MAX - 3 }, (_, index) => plain(`other-${index}`)) };
    await mount('', { rules: PINNED, hold: { day: DAYS } }, createFakeSavedViewStore([viewOf(graph)]));
    await open('view');
    await act(async () => panels.add('table'));
    await act(async () => panels.add('table', { day: DAYS }));
    const full = panels.open.length;
    expect(views.saveBlocked).toEqual([]);
    const { unsavedPanels } = views;
    // The table follows the bars now that they are open, so a save has to list them too.
    await act(async () => platform.setPage({ pins: ['bars'] }));
    // The limit blocks the save, but nobody made anything: it is no refused edit (#4638).
    expect([unsavedPanels, views.unsavedPanels]).toEqual(['easy', 'easy']);
    expect(panels.open).toHaveLength(full + 1);
    expect(views.saveBlocked).toEqual([{ ko: '저장 한도 24개. 패널 ⋯에서 삭제하세요.', en: 'Limit: 24 saved panels. Choose Delete from a panel’s ⋯ menu.' }]);
    await act(async () => { expect(await views.saveAs({ name: 'over', kind: 'menu-view' })).toMatchObject({ ok: false, code: 'blocked' }); });
    await act(async () => platform.setPage({ pins: null }));
    expect(views.saveBlocked).toEqual([]);
  });

  it('says why a gesture over the limit did nothing', async () => {
    const graph: MenuViewPanels = { version: 1, instances: Array.from({ length: PANEL_INSTANCES_MAX }, (_, index) => plain(`other-${index}`)) };
    await mount('', { rules: PINNED }, createFakeSavedViewStore([viewOf(graph)]));
    await open('view');
    await act(async () => panels.add('bars'));
    expect(panels.open).toHaveLength(PANEL_INSTANCES_MAX);
    expect(toasts.map(({ text }) => text)).toEqual(['저장 한도 24개. 패널 ⋯에서 삭제하세요.']);
  });

  it('says why an edit past the input limit did nothing', async () => {
    const stored: PanelInstance = plain('table');
    await mount('', { rules: PINNED }, createFakeSavedViewStore([viewOf({ version: 1, instances: [stored] })]));
    await open('view');
    const inputs = Array.from({ length: PANEL_INSTANCE_INPUTS_MAX + 1 }, (_, index) => ({ key: `k${index}`, mode: 'hold' as const, from: 'held-source.day', value: DAYS }));
    await act(async () => panels.edit({ ...stored, inputs }, { connections: true }));
    expect(panels.open[0]!.instance.inputs).toEqual([]);
    expect(toasts.map(({ text }) => text)).toEqual(['패널 입력은 최대 16개까지 저장할 수 있습니다.']);
  });
});

describe('live tabs (#4523)', () => {
  beforeEach(() => {
    vi.stubGlobal('sessionStorage', memoryStorage());
    sessionStorage.setItem(`platform:tab:${testSession(['analytics:view']).user.id}`, 'a');
  });
  const graphOf = (...instances: PanelInstance[]): MenuViewPanels => ({ version: 1, instances });
  const held: PanelInstance = { ...plain('copy', 'src/view'), inputs: [{ key: 'time', mode: 'hold', from: 'pub.time', value: RANGE }] };
  const publisher: PanelInstance = { ...plain('pub'), outputs: [{ key: 'time', dimension: 'wall-clock', shape: 'range' }] };
  let render: Awaited<ReturnType<typeof mount>>;
  async function opened(given: Props = {}, stored: MenuViewPanels | null = null) {
    const store = createFakeSavedViewStore([viewOf(stored, { page: [['local', 'a']] })]);
    render = await mount('', given, store, true);
    await open('view');
    return store;
  }
  /** Shows another tab and comes back. Meanwhile the view may be saved from elsewhere. */
  async function leaveAndReturn(meanwhile: () => unknown = () => {}, to = '/mars/other') {
    const from = window.location.pathname + window.location.search;
    await act(async () => { tabs!.activate('b', to, []); });
    expect([leave, tabs!.tab]).toEqual([null, 'b']);
    await meanwhile();
    await act(async () => { tabs!.activate('a', from, []); });
    await act(async () => { await new Promise(done => setTimeout(done, 0)); });
  }
  const savedElsewhere = (store: ReturnType<typeof createFakeSavedViewStore>, panels: MenuViewPanels) => () => {
    const row = store.rows.get('view')!;
    store.rows.set('view', { ...row, version: row.version + 1, panels } as typeof row);
  };

  it.each(['tab return', 'renewal'] as const)('keeps a pending reveal by panel key without the result row on %s', async event => {
    const row = 'synthetic-result-row-701';
    const inspectKept = vi.fn<(value: unknown) => void>();
    const render = await mount('', { status: 'pending', inspectKept }, createFakeSavedViewStore(), true);
    await act(async () => { panels.addChart(madeChart('mine')); });
    await act(async () => { panels.openItem('trend', row); });
    expect(panels.item('trend')).toBe(row);
    expect(panels.item('orig')).toBe(row);
    expect(panels.workspace.reveal).toMatchObject({ panelId: 'trend' });

    if (event === 'tab return') await leaveAndReturn();
    else await renew();

    const kept = inspectKept.mock.lastCall?.[0];
    expect(kept).toMatchObject({ entries: expect.arrayContaining([expect.objectContaining({ instance: expect.objectContaining({ id: 'mine' }) })]) });
    expect.soft(JSON.stringify(kept)).not.toContain(row);
    expect.soft(kept).not.toHaveProperty('reveal');
    expect.soft(panels.workspace.reveal).toBeNull();
    expect(panels.item('trend')).toBe(row);
    await render({ status: 'ready' });
    expect.soft(panels.workspace.reveal).toMatchObject({ panelId: 'orig' });

    await act(async () => { platform.setPage({ local: 'synthetic-result-row-702' }); });
    expect(panels.item('trend')).toBe('synthetic-result-row-702');
    expect(panels.workspace.reveal).toMatchObject({ panelId: 'trend' });
  });

  it.each(['tab return', 'renewal'] as const)('takes an immediately ready wait exactly once and leaves its spent reveal behind on %s', async event => {
    const render = await mount('', { status: 'pending' }, createFakeSavedViewStore(), true);
    await act(async () => { panels.addChart(madeChart('mine')); });
    await act(async () => { panels.openItem('trend', 'synthetic-result-row-701'); });
    const from = window.location.pathname + window.location.search;
    await act(async () => { tabs!.activate('b', '/mars/other', []); });
    await render({ status: 'ready', workspace: false });
    await act(async () => { tabs!.activate('a', from, []); });
    expect(panels.workspace.reveal).toMatchObject({ panelId: 'orig', restoreHidden: true, onHandled: expect.any(Function) });
    await render({ workspace: true });
    expect(panels.workspace.reveal?.onHandled).toBeUndefined();

    if (event === 'tab return') await leaveAndReturn();
    else await renew();
    expect(panels.workspace.reveal).toBeNull();
  });

  it('reveals a pending panel ready on the first render of the renewed screen', async () => {
    let status: PanelStatus = 'pending';
    const render = await mount('', { status: () => status, workspace: false }, createFakeSavedViewStore(), true);
    await act(async () => { panels.addChart(madeChart('mine')); });
    await act(async () => { panels.openItem('trend', 'synthetic-result-row-701'); });
    expect(panels.workspace.reveal).toMatchObject({ panelId: 'trend' });

    const tab = tabs!.tab;
    status = 'ready';
    await renew();
    expect(tabs!.tab).toBe(tab);
    expect(panels.workspace.reveal).toMatchObject({ panelId: 'orig', restoreHidden: true, onHandled: expect.any(Function) });
    await render({ workspace: true });
    expect(panels.workspace.reveal?.onHandled).toBeUndefined();
    await renew();
    expect(panels.workspace.reveal).toBeNull();
  });

  it.each(['tab return', 'renewal'] as const)('row 51: the rendered workspace leaves focus and scroll alone after a spent reveal on %s', async event => {
    const observer = installResizeObserver();
    observer.resize(1200, 600);
    const outside = document.createElement('button');
    document.body.append(outside);
    const tab = () => host.querySelector<HTMLElement>('[data-tab-panel-id="orig"]');
    const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    try {
      const render = await mount('', { status: 'pending', renderWorkspace: true }, createFakeSavedViewStore(), true);
      await act(async () => { panels.addChart(madeChart('mine')); });
      await act(async () => { panels.openItem('trend', 'synthetic-result-row-701'); });
      await render({ status: 'ready' });
      await vi.waitFor(() => expect(tab()?.getAttribute('aria-selected')).toBe('true'));
      expect(panels.workspace.reveal?.onHandled).toBeUndefined();

      outside.focus();
      scroll.mockClear();
      if (event === 'tab return') await leaveAndReturn();
      else await renew();
      await vi.waitFor(() => expect(tab()).not.toBeNull());
      expect(panels.workspace.reveal).toBeNull();
      expect(document.activeElement).toBe(outside);
      expect(scroll).not.toHaveBeenCalled();
    } finally {
      observer.restore();
      outside.remove();
    }
  });

  it.each(['person', 'adapter', 'logout'] as const)('keeps only the tab address and equipment in each value, and retires it on %s', async boundary => {
    const group = 'synthetic-group-701';
    const chart = 'synthetic-memory-chart-701';
    const writeStorage = vi.spyOn(Storage.prototype, 'setItem');
    const row = 'synthetic-result-row-701';
    type ResumeValue = { settled: { query: string }; awaits?: string[] };
    const inspect = vi.fn<(value: unknown, facts: kernel.WorkFacts | undefined) => void>();
    const original = kernel.useTabWork;
    vi.spyOn(kernel, 'useTabWork').mockImplementation(<T,>() => {
      const work = original<T>();
      if (!work) return work;
      return {
        ...work,
        keep(...args: Parameters<typeof work.keep>) {
          inspect(args[0], args[3]);
          return work.keep(...args);
        },
      };
    });
    const scan = vi.fn<(value: unknown) => void>();
    const store = createFakeSavedViewStore([viewOf(graphOf(madeChart('mine')), { page: [] })]);
    const saved = structuredClone([...store.rows.values()]);
    await mount('', { status: 'pending', inspectKept: scan }, store, true);
    await open('view');
    await act(async () => { platform.setGlobal({ condition: { customGroup: [group] } }); });
    await act(async () => { panels.addChart(madeChart(chart)); });
    await act(async () => { panels.openItem('trend', row); });
    const [value, facts] = inspect.mock.lastCall! as [ResumeValue, kernel.WorkFacts<ResumeValue>];
    expect(JSON.parse(value.settled.query)).toMatchObject({ condition: { customGroup: [group] } });
    expect(facts.alone?.value.settled.query).toEqual(value.settled.query);
    for (const kept of [value, facts.alone?.value]) {
      expect(kept).toMatchObject({ awaits: ['orig'] });
      expect(JSON.stringify(kept)).toContain(chart);
      expect(JSON.stringify(kept)).not.toContain(row);
      expect(kept).not.toHaveProperty('reveal');
    }
    const from = window.location.pathname + window.location.search;
    await act(async () => { tabs!.activate('b', '/mars/other', []); });
    if (boundary === 'adapter') await replaceAdapter();
    else await renew(testSession(['analytics:view'], { user: { id: boundary === 'logout' ? '' : 'u2' } }));
    if (boundary === 'logout') await renew(testSession(['analytics:view']));
    await act(async () => { tabs!.activate('a', from, []); });
    expect(scan.mock.lastCall).toEqual([undefined]);
    expect(writeStorage.mock.calls.every(([, value]) => !value.includes(chart))).toBe(true);
    expect([...store.rows.values()]).toEqual(saved);
  });

  it.each(['/mars/other', BASE])('panels the person changed come back from a tab at %s, not covered by their view, and a save takes them in', async to => {
    await opened();
    await act(async () => { addHeld(); });
    const { graph } = panels;
    await leaveAndReturn(undefined, to);
    expect([slots(), panels.graph, views.selected?.view.id, views.unsavedPanels]).toEqual([['trend', 'orig', 'copy*'], graph, 'view', 'easy']);
    await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: true }); });
    expect([slots(), views.unsavedPanels]).toEqual([['trend', 'orig', 'copy*'], null]);
  });

  it('panels that came back are from the version the tab had: what was saved elsewhere meanwhile is a conflict first', async () => {
    const store = await opened();
    await act(async () => { addHeld(); });
    const { graph } = panels, theirs = graphOf(plain('table'));
    await leaveAndReturn(savedElsewhere(store, theirs));
    expect([slots(), panels.graph, views.selected?.view.id]).toEqual([['trend', 'orig', 'copy*'], graph, 'view']);
    await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: false, reason: 'conflict' }); });
    expect(store.rows.get('view')).toMatchObject({ panels: theirs });
    const over = views.startSave().overwrite();
    expect(over.loss?.newerCopy?.version).toBe(2);
    await act(async () => { expect(await over.save({ confirmedVersion: 2 })).toMatchObject({ ok: true }); });
    expect(store.rows.get('view')).toMatchObject({ panels: graph });
  });

  it('panels the view holds by now open from it: nothing is unsaved, and a step keeps the chart as one of the view (#4733)', async () => {
    const store = await opened({ rules: PINNED, depth: 2 });
    await act(async () => { panels.addChart(madeChart('chart')); });
    const made = slots();
    await leaveAndReturn(savedElsewhere(store, panels.graph!));
    expect([slots(), views.unsavedPanels, views.state.modified]).toEqual([made, null, false]);
    await render({ depth: 3 });
    expect(slots()).toContain('saved-instance-chart');
  });

  it('panels nobody changed open from their view as it is now', async () => {
    const store = await opened();
    await leaveAndReturn(savedElsewhere(store, graphOf(publisher, held)));
    expect([slots(), views.selected?.view.id, views.state.modified]).toEqual([['trend', 'copy*'], 'view', false]);
  });

  it('a view picked after the return replaces them', async () => {
    await opened();
    await act(async () => { addHeld(); });
    await leaveAndReturn();
    await open('view');
    expect([slots(), views.unsavedPanels]).toEqual([['trend', 'orig'], null]);
  });

  /** The update is written at once; its answer waits. */
  function heldUpdate(store: ReturnType<typeof createFakeSavedViewStore>) {
    const update = store.update.bind(store);
    let answer = () => {};
    const waits = new Promise<void>(done => { answer = done; });
    store.update = async (...args) => { const result = await update(...args); await waits; return result; };
    return () => act(async () => { store.update = update; answer(); await new Promise(done => setTimeout(done, 0)); });
  }
  const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  const CHARTS = graphOf(madeChart('one'), madeChart('two'));
  const ONE = 'saved-instance-one', TWO = 'saved-instance-two', ADDED = 'saved-instance-chart';

  it.each<[string, MenuViewPanels, string[], string[]]>([
    ['one of two charts', CHARTS, [ONE], [TWO]],
    ['the last chart', graphOf(madeChart('one')), [ONE], []],
  ])('%s closed stays closed when the tab is shown again, as a change of the open view', async (_name, stored, closed, left) => {
    await opened({ rules: PINNED }, stored);
    for (const slot of closed) await act(async () => { panels.close(slot); });
    await leaveAndReturn();
    expect([slots(), views.selected?.view.id, views.state.modified, views.unsavedPanels]).toEqual([left, 'view', true, 'easy']);
  });

  it('a save that lands while its tab is hidden holds the panels it took: a reload does not ask, and the next one goes over it', async () => {
    const store = await opened({ rules: PINNED }, CHARTS);
    await act(async () => { panels.addChart(madeChart('chart')); });
    const answer = heldUpdate(store);
    let saving!: Promise<unknown>;
    await act(async () => { saving = views.saveToSelected(); });
    await leaveAndReturn(async () => {
      expect(reloadAsks()).toBe(true);
      await answer();
      expect(await saving).toMatchObject({ ok: true });
      expect(reloadAsks()).toBe(false);
    });
    expect([slots(), views.selected?.view.id, views.state.modified, views.unsavedPanels]).toEqual([[ONE, TWO, ADDED], 'view', false, null]);
    await act(async () => { panels.close(ONE); });
    await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: true }); });
  });

  it('an edit made after the save took the panels still asks once the save lands in the hidden tab', async () => {
    const store = await opened({ rules: PINNED }, CHARTS);
    await act(async () => { panels.addChart(madeChart('chart')); });
    const answer = heldUpdate(store);
    await act(async () => { void views.saveToSelected(); });
    await act(async () => { panels.addChart(madeChart('later')); });
    await leaveAndReturn(async () => { await answer(); expect(reloadAsks()).toBe(true); });
    expect([slots(), views.unsavedPanels]).toEqual([[ONE, TWO, ADDED, 'saved-instance-later'], 'costly']);
    await act(async () => { panels.close('saved-instance-later'); });
    expect(views.unsavedPanels).toBe(null);
  });

  it('one chart closed and another edited: both come back, and a view saved elsewhere meanwhile is a conflict first', async () => {
    const store = await opened({ rules: PINNED }, CHARTS);
    await act(async () => { panels.close(ONE); });
    await act(async () => { panels.edit(madeChart('two', 'amount')); });
    const { graph } = panels;
    await leaveAndReturn(savedElsewhere(store, graphOf(madeChart('one'))));
    expect([slots(), panels.graph, views.unsavedPanels]).toEqual([[TWO], graph, 'costly']);
    await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: false, reason: 'conflict' }); });
  });

  it('a panel only a drill closed is no change: the tab opens the view as it is now', async () => {
    const store = await opened({ rules: PINNED, depth: 2 }, graphOf(plain('table'), madeChart('one')));
    await render({ depth: 3 });
    expect([slots(), views.unsavedPanels]).toEqual([[ONE], null]);
    await leaveAndReturn(savedElsewhere(store, CHARTS));
    expect([slots(), views.unsavedPanels]).toEqual([[ONE, TWO], null]);
  });

  /** A save of the two charts of the view and one more, answered when `answer` is called. */
  async function saving(kind: 'overwrite' | 'new', reply?: 'conflict' | 'failed') {
    const store = await opened({ rules: PINNED }, CHARTS);
    await act(async () => { panels.addChart(madeChart('chart')); });
    if (reply === 'conflict') savedElsewhere(store, CHARTS)();
    if (reply === 'failed') store.update = () => Promise.reject(new Error('offline'));
    const save = store.save.bind(store);
    let go = () => {};
    const waits = new Promise<void>(done => { go = done; });
    store.save = async draft => { const result = await save(draft); await waits; return result; };
    const updated = heldUpdate(store);
    await act(async () => { void (kind === 'new' ? views.saveAs({ name: 'new', kind: 'menu-view' }) : views.saveToSelected()); });
    return { store, answer: async () => { go(); await updated(); } };
  }

  it.each<[string, 'overwrite' | 'new', { reply?: 'conflict' | 'failed'; after?: () => void }, asks: boolean, slots: string[], unsaved: string | null]>([
    ['an overwrite, then the added chart closed', 'overwrite', { after: () => panels.close(ADDED) }, false, [ONE, TWO], 'easy'],
    ['an overwrite, then a chart edited', 'overwrite', { after: () => panels.edit(madeChart('two', 'amount')) }, true, [ONE, TWO, ADDED], 'costly'],
    ['an overwrite that fails', 'overwrite', { reply: 'failed' }, true, [ONE, TWO, ADDED], 'costly'],
    ['an overwrite that conflicts', 'overwrite', { reply: 'conflict' }, true, [ONE, TWO, ADDED], 'costly'],
    ['a new view, with another one selected: it reaches no panels', 'new', {}, true, [ONE, TWO, ADDED], 'costly'],
    ['a new view, then another chart', 'new', { after: () => panels.addChart(madeChart('later')) }, true, [ONE, TWO, ADDED, 'saved-instance-later'], 'costly'],
  ])('answered in a hidden tab: %s', async (_name, kind, { reply, after }, asks, left, unsaved) => {
    const { answer } = await saving(kind, reply);
    if (after) await act(async () => { after(); });
    await leaveAndReturn(async () => { await answer(); expect(reloadAsks()).toBe(asks); });
    expect([slots(), views.selected?.view.id, views.unsavedPanels]).toEqual([left, 'view', unsaved]);
  });

  it('a new view saved with none selected does not reach the panels of the hidden tab', async () => {
    const store = createFakeSavedViewStore([]);
    await mount('', { rules: PINNED }, store, true);
    await act(async () => { panels.addChart(madeChart('chart')); });
    const save = store.save.bind(store);
    let go = () => {};
    const waits = new Promise<void>(done => { go = done; });
    store.save = async draft => { const result = await save(draft); await waits; return result; };
    await act(async () => { void views.saveAs({ name: 'new', kind: 'menu-view' }); });
    await leaveAndReturn(async () => {
      expect(reloadAsks()).toBe(true);
      await act(async () => { go(); await new Promise(done => setTimeout(done, 0)); });
      expect(reloadAsks()).toBe(true);
    });
    expect([slots(), views.unsavedPanels]).toEqual([[ADDED], 'costly']);
  });

  it('a save answered after its hidden tab was closed counts when the tab is opened again', async () => {
    const { answer } = await saving('overwrite');
    await leaveAndReturn(async () => {
      await act(async () => { tabs!.holdTabs(['b'], ['a']); });
      await answer();
      await act(async () => { tabs!.holdTabs(['a', 'b'], []); });
      expect(reloadAsks()).toBe(false);
    });
    expect([slots(), views.selected?.view.id, views.unsavedPanels]).toEqual([[ONE, TWO, ADDED], 'view', null]);
  });

  it('a save answered after its tab is shown again holds the panels, and the next one goes over it', async () => {
    const store = await opened({ rules: PINNED }, CHARTS);
    await act(async () => { panels.addChart(madeChart('chart')); });
    // Written only after the return, so the view the tab reads again is still the older one.
    const update = store.update.bind(store);
    let go = () => {};
    const waits = new Promise<void>(done => { go = done; });
    store.update = async (...args) => { await waits; return update(...args); };
    await act(async () => { void views.saveToSelected(); });
    await leaveAndReturn();
    expect(views.unsavedPanels).toBe('costly');
    await act(async () => { go(); await new Promise(done => setTimeout(done, 0)); });
    expect([slots(), views.selected?.view.id, views.state.modified, views.unsavedPanels]).toEqual([[ONE, TWO, ADDED], 'view', false, null]);
    await act(async () => { panels.close(ONE); });
    await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: true }); });
  });

  it('a save-as answered after the session was renewed keeps the unsaved panels as Mine (#4746)', async () => {
    const { answer } = await saving('new');
    await leaveAndReturn(async () => { await renew(); await answer(); expect(reloadAsks()).toBe(true); });
    expect([slots(), views.unsavedPanels]).toEqual([[ONE, TWO, ADDED], 'costly']);
  });

  /** The write itself waits, so a view opened again meanwhile is still the older version. */
  function heldWrite(store: ReturnType<typeof createFakeSavedViewStore>) {
    const update = store.update.bind(store);
    let go = () => {};
    const waits = new Promise<void>(done => { go = done; });
    store.update = async (...args) => { await waits; return update(...args); };
    return () => act(async () => { store.update = update; go(); await new Promise(done => setTimeout(done, 0)); });
  }
  const otherScope = async () => { await act(async () => { platform.setGlobal({ scopeId: 'MEM2' }); }); await open('view'); };
  const later = () => act(async () => { panels.addChart(madeChart('later')); });
  const idsOf = (store: ReturnType<typeof createFakeSavedViewStore>) => {
    const view = store.rows.get('view')!;
    return view.kind === 'menu-view' ? view.panels?.instances.map(({ id }) => id) : undefined;
  };

  // The view is open again from the version before the write, so nothing here holds what the write stored.
  it.each<[string, (answer: () => Promise<void>) => Promise<void>]>([
    ['a Scope change', async answer => { await otherScope(); await answer(); await later(); }],
    ['a Scope change, answered while the tab was hidden', async answer => { await otherScope(); await later(); await leaveAndReturn(answer); }],
    ['the same view opened again', async answer => { await open('view'); await answer(); await later(); }],
    ['the same view opened again, answered while the tab was hidden', async answer => { await open('view'); await later(); await leaveAndReturn(answer); }],
  ])('an overwrite answered after %s ended its work moves no version: the next one conflicts', async (_name, end) => {
    const store = await opened({ rules: PINNED }, CHARTS);
    await act(async () => { panels.addChart(madeChart('chart')); });
    const answer = heldWrite(store);
    await act(async () => { void views.saveToSelected(); });
    await end(answer);
    expect([slots(), views.selected?.view.id]).toEqual([[ONE, TWO, 'saved-instance-later'], 'view']);
    await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: false, reason: 'conflict' }); });
    expect(idsOf(store)).toEqual(['one', 'two', 'chart']);
  });

  it('a save answered after its tab was shown and hidden again holds the panels, and the next one goes over it', async () => {
    const store = await opened({ rules: PINNED }, CHARTS);
    await act(async () => { panels.addChart(madeChart('chart')); });
    const answer = heldWrite(store);
    await act(async () => { void views.saveToSelected(); });
    await leaveAndReturn();
    await leaveAndReturn(async () => { await answer(); expect(reloadAsks()).toBe(false); });
    expect([slots(), views.selected?.view.id, views.unsavedPanels]).toEqual([[ONE, TWO, ADDED], 'view', null]);
    await act(async () => { panels.close(ONE); });
    await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: true }); });
  });

  it('two panels closed and added again in their order are no change: the tab opens the view as it is now', async () => {
    const follows: PanelInstance = { ...plain('table'), inputs: [{ key: 'day', mode: 'follow', from: 'held-source.day' }] };
    const store = await opened({ rules: PINNED }, graphOf(plain('bars'), follows));
    for (const slot of ['bars', 'table']) await act(async () => { panels.close(slot); });
    for (const panel of ['bars', 'table']) await act(async () => { panels.add(panel); });
    expect([slots(), views.unsavedPanels]).toEqual([['bars', 'table'], null]);
    await leaveAndReturn(savedElsewhere(store, CHARTS));
    expect([slots(), views.unsavedPanels, views.state.modified]).toEqual([[ONE, TWO], null, false]);
  });

  it('a renewed session keeps what a tab kept: its unsaved panels stay (#4746)', async () => {
    await opened();
    await act(async () => { panels.addChart(madeChart('chart')); });
    await leaveAndReturn(renew);
    expect([slots(), views.unsavedPanels]).toEqual([['trend', 'orig', 'saved-instance-chart'], 'costly']);
  });

  it('a refused edit is lost with the screen, so its tab asks', async () => {
    await mount('', { saveBlocked: { ko: '고르세요', en: 'Choose' } }, undefined, true);
    await act(async () => { tabs!.activate('b', '/mars/other', []); });
    expect([leave !== null, window.location.pathname]).toEqual([true, '/mars/demo']);
  });
});

describe('a menu that lays its own panels out', () => {
  const VIEWS = panelSlots({ ...PINNED.declaration, layoutPerView: true, toleratedPins: ['later'] });
  const CLEARING = panelSlots({ ...LINKED.declaration, panels: { ...LINKED.declaration.panels, trend: { address: { item: 'local' }, clears: ['pins'] } } });

  it('`scope` is the Scope and view pair stored layouts are kept under, byte for byte', async () => {
    await mount('', { rules: VIEWS }, createFakeSavedViewStore([viewOf({ version: 1, instances: [plain('bars')] })]));
    expect(panels.workspace.scope).toBe('["MEM",null]');
    await open('view');
    expect(panels.workspace.scope).toBe('["MEM","view"]');
    await act(async () => platform.setGlobal({ to: '2026-11-06T00:00:00' }));
    expect(panels.workspace.scope).toBe('["MEM",null]');
    expect([slots(), panels.workspace.removed]).toEqual([[], null]);
  });

  it('only a new save hands a layout over, and it is the one of the scope before it (#4680)', async () => {
    const scoped = () => [panels.workspace.scope, handedFrom()];
    await mount('', { rules: VIEWS }, createFakeSavedViewStore([viewOf(null)]));
    await open('view');
    expect(scoped()).toEqual(['["MEM","view"]', undefined]);
    await act(async () => { expect(await views.saveToSelected()).toMatchObject({ ok: true }); });
    expect(scoped()).toEqual(['["MEM","view"]', undefined]);
    await savedPanels();
    const made = JSON.stringify(['MEM', views.selected!.view.id]);
    expect(scoped()).toEqual([made, '["MEM","view"]']);
    await open('view');
    expect(scoped()).toEqual(['["MEM","view"]', undefined]);
    await act(async () => views.clearSelection());
    expect(scoped()).toEqual(['["MEM",null]', undefined]);
    await savedPanels();
    expect(handedFrom()).toBe('["MEM",null]');
    const { captured, onTaken } = panels.workspace.handover!;
    await act(async () => onTaken(captured!));
    expect(handedFrom()).toBeUndefined();
    const source = panels.workspace.scope;
    await savedPanels();
    expect(handedFrom()).toBe(source);
    await act(async () => platform.setGlobal({ scopeId: 'MEM2' }));
    expect(handedFrom()).toBeUndefined();
  });

  it.each<[string, () => Promise<unknown>, string]>([
    ['another view opens', () => open('view'), '["MEM","view"]'],
    ['the Scope changes', () => act(async () => platform.setGlobal({ scopeId: 'MEM2' })), '["MEM2",null]'],
  ])('a save that lands after %s hands nothing over (#4680)', async (_name, move, scope) => {
    const store = createFakeSavedViewStore([viewOf(null)]);
    await mount('', { rules: VIEWS }, store);
    let answer!: () => void;
    store.saveHold = new Promise<void>(resolve => { answer = resolve; });
    let pending!: Promise<unknown>;
    await act(async () => { pending = views.saveAs({ name: 'late', kind: 'menu-view' }); });
    await move();
    await act(async () => { answer(); await pending; });
    expect([panels.workspace.scope, handedFrom()]).toEqual([scope, undefined]);
  });

  it('declares no scope or away slots for a menu that asks for neither', async () => {
    await mount('', { rules: PINNED });
    expect(Object.keys(panels.workspace)).toEqual(['reveal', 'removed', 'addition']);
  });

  it('`onClosed` runs once, only after the write is accepted, and never for a drill', async () => {
    const onClosed = vi.fn<NonNullable<Props['onClosed']>>();
    const render = await mount('&local=a&pins=x', { rules: CLEARING, dirty: true, onClosed });
    await act(async () => panels.close('trend'));
    await act(async () => leave!.cancel());
    expect(onClosed).not.toHaveBeenCalled();
    await act(async () => panels.close('trend'));
    expect(onClosed).not.toHaveBeenCalled();
    await act(async () => leave!.confirm());
    expect(onClosed.mock.calls.map(([panel, cleared]) => [panel.slot, cleared])).toEqual([['trend', ['pins']]]);
    await render({ rules: PINNED, dirty: false, depth: 2 });
    await act(async () => { panels.add('table'); });
    await render({ depth: 3 });
    expect(slots()).toEqual([]);
    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  it('takes a pin that opens nothing out of the address in one replace, and leaves a tolerated one', async () => {
    const view = viewOf({ version: 1, instances: [plain('gone')] }, { page: [['pins', 'gone'], ['pins', 'later'], ['pins', 'bars']] });
    await mount('', { rules: VIEWS }, createFakeSavedViewStore([view]));
    const setPage = vi.spyOn(window.history, 'replaceState');
    await open('view');
    expect(new URLSearchParams(window.location.search).getAll('pins')).toEqual(['later', 'bars']);
    expect(setPage.mock.calls.filter(([, , url]) => String(url).includes('pins=later') && !String(url).includes('pins=gone'))).toHaveLength(1);
    expect(panels.missingPins).toEqual([]);
  });

  it('`show` waits for a pair coming forward', async () => {
    await mount('', { rules: PINNED, hold: { day: DAYS } });
    await act(async () => { panels.add('table'); });
    const order: (string | undefined)[] = [];
    const { add, show } = panels;
    await act(async () => {
      flushSync(() => { add('table', { day: DAYS }); show('tree'); });
      order.push(panels.workspace.reveal?.panelId);
    });
    expect(panels.workspace.reveal?.panelId).toBe('tree');
    expect(order).not.toEqual(['tree']);
  });

  it('answers what a hold or an edit would do, and which slot an add opened, without doing it', async () => {
    await mount('', { rules: PINNED, hold: { day: DAYS }, away: ['bars'] });
    let slot: string | undefined;
    await act(async () => { slot = panels.add('table'); });
    expect(slot).toBe('table');
    expect(panels.refused.hold('table', { day: DAYS })).toBeNull();
    expect(panels.refused.hold('bars', { day: DAYS })).toBe('unknown');
    const inputs = Array.from({ length: PANEL_INSTANCE_INPUTS_MAX + 1 }, (_, index) => ({ key: `k${index}`, mode: 'hold' as const, from: 'held-source.day', value: DAYS }));
    expect(panels.refused.edit({ ...plain('table'), inputs }, { connections: true })).toBe('inputs');
    expect([slots(), toasts, panels.workspace.away]).toEqual([['table'], [], []]);
    await act(async () => platform.setPage({ pins: ['bars'] }));
    expect([slots(), panels.workspace.away]).toEqual([['table'], ['bars']]);
    await act(async () => platform.setPage({ pins: ['table'] }));
    await act(async () => panels.retain('table'));
    expect(panels.graph?.instances.map(({ id }) => id)).toContain('table');
  });
});
