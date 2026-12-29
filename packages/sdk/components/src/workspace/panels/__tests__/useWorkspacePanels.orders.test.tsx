// @vitest-environment jsdom
// Generated orders with real workspace panels kept in live tabs (#4523 part B):
// A's three invariants hold in every order, and a chart the person made stays on screen until they agree to lose it.
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contextCapabilities, defineEndpoint, groupId, menuPermission, NO_FEATURES, spaceId, type MenuViewPanels, type PanelInstance, type TableViewState } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { useHostPlatform, useMainTab, useSavedViewTableState } from '@ap/kernel/host';
import { createFakeSavedViewStore, memoryStorage, testAdapter, testMenu, testSavedView, testSession, testSpace, useLeaveRequest, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import { panelSlots } from '../model';
import { useWorkspacePanels, type WorkspacePanels } from '../useWorkspacePanels';

type Store = ReturnType<typeof createFakeSavedViewStore>;
const RULES = panelSlots({
  source: { panel: 'bars', reserved: 'held-source' },
  keep: { query: 'pinned', depth: 'held' }, pins: 'pins', layoutPerView: true,
  panels: { bars: {}, detail: {} },
});
const permission = menuPermission('analytics:view');
const endpoint = defineEndpoint<Record<string, never>, string>({
  id: 'demo.main', menuId: 'demo', permission, requiresScope: false, paramKeys: {}, kinds: [], mergeTimeDomain: false, context: { time: 'apply' },
});
const pageKeys = ['q', 'step', 'pins'];
const group = groupId('demo');
const registry = createRegistry({
  permissions: [permission], spaces: [testSpace({ homeMenuId: 'demo' })],
  groups: [{ id: group, label: { ko: '데모', en: 'Demo' }, icon: (() => null) as never, space: spaceId('mars') }],
  menus: [testMenu({
    id: 'demo', path: '/demo', group, permission, requiresScope: false, context: contextCapabilities(endpoint.context), query: { mode: 'apply', autoApplyDefault: true },
    features: { ...NO_FEATURES, savedView: true }, pageKeys, repeatedPageKeys: ['pins'], savedViewSupport: { menuId: 'demo', menuSchemaVersion: 1, contextKeys: ['time'], pageKeys },
  }), testMenu({ id: 'other', path: '/other', group, permission, primary: false })],
});
const RANGE = { from: '2026-11-01T00:00:00', to: '2026-11-02T00:00:00' };
const HOME = '/mars/demo?v=1&from=2026-11-01T00%3A00%3A00&to=2026-11-02T00%3A00%3A00&q=1', OTHER = '/mars/other?v=1';
const SAME_DEPTH_OLDER = '/mars/demo?v=1&from=2026-11-01T00%3A00%3A00&to=2026-11-02T00%3A00%3A00&q=older';
const OTHER_DEPTH_OLDER = '/mars/demo?v=1&from=2026-11-01T00%3A00%3A00&to=2026-11-02T00%3A00%3A00&q=1&step=1';
const depthOf = (param: (key: string) => string | null) => (param('step') === '1' ? 1 : 2);
const chart = (id: string, field = 'quantity'): PanelInstance =>
  ({ id, source: { kind: 'chart', config: { version: 1, kind: 'bar', x: { field: 'storeId', type: 'category' }, measures: [{ field }] } }, inputs: [], outputs: [] });
const groups = (label: string): TableViewState => ({ groups: { basis: 'b', items: [{ id: 'u:1', label, members: ['m'] }] } });
const viewOf = (): ReturnType<typeof testSavedView<'menu-view'>> => testSavedView({
  id: 'view', name: 'view', kind: 'menu-view', menuId: 'demo', menuSchemaVersion: 1, context: RANGE, page: [['q', '1']], chartOptions: {}, layout: null,
  panels: { version: 1, instances: [chart('held')] }, tables: { rows: groups('one') },
});

let root: Root;
let views: SavedViews;
let platform: ReturnType<typeof useHostPlatform>;
let tabs: ReturnType<typeof useMainTab>;
let leave: ReturnType<typeof useLeaveRequest>;
let panels: WorkspacePanels<undefined> | null;
let tableKept: TableViewState = {};
let regroup: (value: TableViewState) => void = () => {};

function Panels() {
  const depth = depthOf(platform.pageParam);
  panels = useWorkspacePanels(RULES, { depth, depthOf });
  const [table, setTable] = useState(tableKept);
  const rowsTable = useSavedViewTableState('rows', { personal: table, personalReady: true });
  regroup = value => { if (!rowsTable.edit(value)) { tableKept = value; setTable(value); } };
  return null;
}
function Frame() {
  platform = useHostPlatform();
  views = useSavedViews();
  tabs = useMainTab();
  leave = useLeaveRequest();
  return platform.route?.menu.id === 'demo' ? <Panels key={tabs.screenKey} /> : null;
}

const quiet = () => act(async () => { for (let i = 0; i < 6; i++) await new Promise(done => setImmediate(done)); });
const move = async (go: () => unknown) => { await act(async () => { await go(); }); await quiet(); };

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  root = createRoot(document.createElement('div'));
});
afterEach(() => { act(() => root.unmount()); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

type Part = 'q' | 'p' | 't';
const serializePanels = (value: MenuViewPanels | null | undefined) => JSON.stringify(value?.instances ?? []);
const stored = (store: Store): Record<Part, string> => {
  const row = store.rows.get('view')!;
  if (row.kind !== 'menu-view') throw new Error('no menu view');
  return { q: new URLSearchParams(row.page as [string, string][]).get('q') ?? '', p: serializePanels(row.panels), t: JSON.stringify(row.tables ?? {}) };
};
const shownGraph = () => serializePanels(panels?.graph);
const madeIn = (json: string) => (JSON.parse(json) as PanelInstance[]).filter(({ id }) => id.startsWith('made')).map(({ id }) => id);

const ACTS = {
  shown: ['make', 'editChart', 'edit', 'regroup', 'save', 'saveAs', 'leave'],
  hidden: ['return', 'returnSameDepth', 'returnOtherDepth', 'close', 'reopen'],
  always: ['stored', 'answer', 'theirPanels', 'theirCondition', 'theirGroups'],
} as const;
type Act = (typeof ACTS)[keyof typeof ACTS][number];
const EVERY: readonly Act[] = Object.values(ACTS).flat();

async function play(order: readonly Act[]): Promise<string[]> {
  act(() => root.unmount());
  root = createRoot(document.createElement('div'));
  localStorage.clear();
  sessionStorage.clear();
  const session = testSession(['analytics:view']);
  sessionStorage.setItem(`platform:tab:${session.user.id}`, 'a');
  tableKept = {};
  panels = null;
  const store = createFakeSavedViewStore([viewOf()]);
  const write = store.update.bind(store);
  const saveNew = store.save.bind(store);
  const wrong: string[] = [];

  let theirs = 0, own = 0, known = 0;
  let unseen: { part: Part; value: string }[] = [];
  let cameWith = stored(store).t;
  /** Charts the person made or edited in tab A that they never agreed to lose, keyed by id -> serialized instance. */
  const madeCharts = new Map<string, string>();
  /** Chart IDs certified as saved by a taken answer whose `wrote` was `'these'`, mapped to the serialized instance that was saved. */
  const takenSaved = new Map<string, string>();

  type Wrote = 'these' | 'other' | 'none';
  type Sent = { kind: 'overwrite' | 'saveAs'; stored: boolean; went: boolean; wrote: Wrote; panels: string; record: number; visit: number; sentAddress: string; known: number; accepted: boolean; confirmedVersion: number | null; store: () => Promise<void>; done: () => void };
  const waiting: Sent[] = [];
  let makingConfirmed: number | null = null;
  let makingGraph: string | null = null;
  let record = 0, visit = 0, behind = false, closed = false, hidden = false, count = 0;
  let address = HOME;
  let last = '';
  let handedPanels: string | null = null;
  let takenPanels = true;

  store.save = draft => new Promise(done => {
    const capturedGraph = makingGraph ?? shownGraph();
    const wrote: Wrote = draft.kind === 'menu-view' ? 'these' : 'none';
    let result: Awaited<ReturnType<Store['save']>>;
    const sent: Sent = {
      kind: 'saveAs', stored: false, went: false, wrote, panels: capturedGraph, record, visit, sentAddress: window.location.pathname + window.location.search,
      known, accepted: false, confirmedVersion: null,
      store: async () => { sent.stored = true; result = await saveNew(draft); sent.went = result.ok; },
      done: () => done(result),
    };
    waiting.push(sent);
  });

  store.update = (...args) => new Promise(done => {
    const [, patch] = args;
    const isOverwrite = 'context' in patch;
    if (isOverwrite && waiting.some(w => w.kind === 'overwrite' && w.record === record)) wrong.push('sent two overwrites for one record');
    const capturedGraph = makingGraph ?? shownGraph();
    const wrote: Wrote = !isOverwrite || !('panels' in patch) ? 'none' : 'these';
    let result: Awaited<ReturnType<Store['update']>>;
    const sent: Sent = {
      kind: 'overwrite', stored: false, went: false, wrote, panels: capturedGraph, record, visit, sentAddress: window.location.pathname + window.location.search,
      known, accepted: behind || waiting.some(w => w.kind === 'overwrite' && w.record !== record), confirmedVersion: makingConfirmed,
      store: async () => {
        sent.stored = true;
        const before = stored(store);
        const beforeVersion = store.rows.get('view')!.version;
        result = await write(...args);
        sent.went = result.ok;
        if (!isOverwrite || !result.ok) return;
        const after = stored(store);
        const confirmedExact = sent.confirmedVersion === beforeVersion;
        if (!confirmedExact) {
          for (const { part, value } of unseen) if (before[part] === value && after[part] !== value) wrong.push(`(i) replaced unseen: ${part}`);
          if (madeIn(before.p).some(id => !madeIn(after.p).includes(id))) wrong.push('(iii) dropped an own saved chart');
        }
        unseen = confirmedExact ? [] : unseen.filter(({ part }) => before[part] === after[part]);
        own = theirs;
        if (confirmedExact) known = theirs;
        cameWith = after.t;
      },
      done: () => done(result),
    };
    waiting.push(sent);
  });

  const theirWrite = async (patch: Parameters<Store['update']>[1], part: Part) => {
    const was = stored(store)[part];
    await write('view', patch, { expectedVersion: store.rows.get('view')!.version });
    theirs += 1;
    const value = stored(store)[part];
    if (value !== was) unseen = [...unseen.filter(o => o.part !== part), { part, value }];
  };

  window.history.replaceState(null, '', HOME);
  const adapter = testAdapter({ session: () => session });
  await move(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={store} mainTabs><Frame /></PlatformProvider></I18nProvider>));
  await move(() => { tabs.setSeveral(true); });
  await move(async () => { expect(await views.select('view')).toMatchObject({ ok: true }); });

  const land = async (sent: Sent) => {
    waiting.splice(waiting.indexOf(sent), 1);
    const beforeHolder = views.selected?.view.id ?? null;
    const beforeGraph = hidden ? null : shownGraph();
    const beforeGuard = hidden ? null : views.unsavedPanels;
    await act(async () => { if (!sent.stored) await sent.store(); sent.done(); });
    await quiet();
    if (sent.kind === 'saveAs') {
      // Cancelled Save As (isCurrent: () => false) or moved/hidden Save As changes no holder, graph or guard.
      if (!hidden) {
        if ((views.selected?.view.id ?? null) !== beforeHolder) wrong.push('Save As changed holder unexpectedly');
        if (shownGraph() !== beforeGraph) wrong.push('Save As changed graph unexpectedly');
        if (views.unsavedPanels !== beforeGuard) wrong.push('Save As changed unsavedPanels guard unexpectedly');
      }
      return;
    }
    if (sent.went && sent.wrote === 'these') {
      for (const inst of JSON.parse(sent.panels) as MenuViewPanels['instances']) {
        const serialized = JSON.stringify(inst);
        if (madeCharts.get(inst.id) === serialized) takenSaved.set(inst.id, serialized);
      }
    }
  };

  const checkKeptCharts = () => {
    if (hidden) return;
    const currentInstances = panels?.graph?.instances ?? [];
    if (handedPanels !== null && serializePanels(panels?.graph) === handedPanels) takenPanels = true;
    for (const [id, expected] of madeCharts) {
      const found = currentInstances.find(instance => instance.id === id);
      if (!found) wrong.push(`made chart ${id} disappeared without agreement`);
      else if (JSON.stringify(found) !== expected) wrong.push(`made chart ${id} lost its edited setting`);
      else if (views.unsavedPanels === null && takenSaved.get(id) !== expected) wrong.push(`made chart ${id} marked saved without a matching taken 'these' answer`);
    }
    const serialized = shownGraph();
    unseen = unseen.filter(({ part, value }) => {
      if (part === 'q') return new URLSearchParams(window.location.search).get('q') !== value;
      if (part === 'p') return !takenPanels || serialized !== value;
      return value !== cameWith;
    });
  };

  const acts: Record<Act, () => unknown> = {
    make: async () => {
      const id = `made${count}`;
      const instance = chart(id);
      madeCharts.set(id, JSON.stringify(instance));
      await move(() => { panels!.addChart(instance); });
    },
    editChart: async () => {
      const target = panels?.graph?.instances.find(instance => instance.source.kind === 'chart');
      if (!target) return;
      const updated = chart(target.id, `m${count}`);
      madeCharts.set(target.id, JSON.stringify(updated));
      takenSaved.delete(target.id);
      await move(() => { panels!.edit(updated); });
    },
    edit: () => move(() => { platform.setPage({ q: `e${count}` }); }),
    regroup: () => move(() => { regroup(groups(`g${count}`)); }),
    save: () => {
      const runs = waiting.some(w => w.kind === 'overwrite' && w.record === record);
      const mineKnown = known, mineRecord = record, mineAccepted = behind || waiting.some(w => w.kind === 'overwrite' && w.record !== record);
      makingGraph = shownGraph();
      return move(() => {
        void views.saveToSelected().then(result => {
          last = result.ok ? 'saved' : 'code' in result ? result.code : result.reason;
          if ((last === 'saving') !== runs) wrong.push(`expected saving=${runs}, got ${last}`);
          if (last === 'conflict' && !mineAccepted && theirs === Math.max(mineKnown, own)) wrong.push('(ii) conflicted with oneself');
          if (result.ok && mineRecord === record) behind = waiting.some(w => w.kind === 'overwrite' && w.record !== record);
        });
      }).finally(() => { makingGraph = null; });
    },
    saveAs: () => {
      makingGraph = shownGraph();
      return move(() => {
        void views.saveAs({ name: `copy-${count}`, kind: 'menu-view', isCurrent: () => false });
      }).finally(() => { makingGraph = null; });
    },
    leave: async () => {
      address = window.location.pathname + window.location.search;
      await move(() => { tabs.activate('b', OTHER); });
      if (leave !== null) wrong.push('leaving tab asked about kept charts');
      hidden = true;
    },
    close: async () => {
      if (closed) return;
      await move(() => { tabs.forget('a'); tabs.holdTabs(['b'], ['a']); });
      closed = true;
      record += 1;
      if (waiting.some(w => w.kind === 'overwrite')) behind = true;
    },
    reopen: async () => {
      if (!closed) return;
      visit += 1;
      handedPanels = stored(store).p;
      takenPanels = false;
      await move(() => { tabs.holdTabs(['a', 'b'], []); });
      await move(() => { tabs.activate('a', address); });
      closed = false;
      hidden = false;
    },
    return: async () => {
      if (closed) return;
      visit += 1;
      handedPanels = stored(store).p;
      takenPanels = false;
      await move(() => { tabs.activate('a', address); });
      hidden = false;
    },
    returnSameDepth: async () => {
      if (closed) return;
      const currentDepth = depthOf(k => new URLSearchParams(address.split('?')[1] ?? '').get(k));
      if (currentDepth !== 2) return;
      visit += 1;
      handedPanels = stored(store).p;
      takenPanels = false;
      await move(() => { tabs.activate('a', SAME_DEPTH_OLDER); });
      if (leave !== null) wrong.push('same-depth older entry asked');
      hidden = false;
    },
    returnOtherDepth: async () => {
      if (closed) return;
      const currentDepth = depthOf(k => new URLSearchParams(address.split('?')[1] ?? '').get(k));
      if (currentDepth !== 2) return;
      // Only newly made unpinned charts (`made*`) are dropped by a depth change; `held` is inView and survives (`model.ts:427`).
      const hasUnsavedMade = [...madeCharts.entries()].some(([id, expected]) => id.startsWith('made') && takenSaved.get(id) !== expected);
      await move(() => { tabs.activate('a', OTHER_DEPTH_OLDER); });
      if (leave !== null) {
        // Stay leaves hidden charts intact.
        await move(() => { leave!.cancel(); });
      } else {
        // Only allowed when no unpinned unsaved costly chart would be dropped.
        if (hasUnsavedMade) wrong.push('other-depth older entry did not ask for unpinned unsaved chart');
        visit += 1;
        handedPanels = stored(store).p;
        takenPanels = false;
        hidden = false;
      }
    },
    stored: async () => { const next = waiting.find(w => !w.stored); if (next) await next.store(); },
    answer: () => (waiting.length > 0 ? land(waiting[0]!) : undefined),
    theirPanels: () => theirWrite({ panels: { version: 1, instances: [chart(`col${count}`)] } }, 'p'),
    theirCondition: () => theirWrite({ page: [['q', `c${count}`]] }, 'q'),
    theirGroups: () => theirWrite({ tables: { rows: groups(`c${count}`) } }, 't'),
  };

  for (const next of order) {
    if (hidden ? (ACTS.shown as readonly Act[]).includes(next) : (ACTS.hidden as readonly Act[]).includes(next)) continue;
    count += 1;
    await acts[next]();
    checkKeptCharts();
  }
  if (closed) await acts.reopen();
  else if (hidden) await acts.return();
  checkKeptCharts();
  while (waiting.length > 0) await land(waiting[0]!);
  checkKeptCharts();
  await acts.edit();
  await acts.save();
  while (waiting.length > 0) await land(waiting[0]!);
  if (last === 'conflict') {
    await move(() => { views.refresh(); });
    let over = views.startSave().overwrite();
    if (over.waiting) { over = await over.waiting; await quiet(); }
    const ver = over.loss?.newerCopy?.version;
    if (ver !== undefined) {
      makingConfirmed = ver;
      await move(() => {
        void over.save({ confirmedVersion: ver }).then(result => {
          last = result.ok ? 'saved' : 'code' in result ? result.code : result.reason;
        });
      }).finally(() => { makingConfirmed = null; });
      while (waiting.length > 0) await land(waiting[0]!);
    }
    if ((last as string) !== 'saved') wrong.push(`a conflict was followed by ${last}`);
  }
  return [...new Set(wrong)];
}

function numbers(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state + 0x6D2B79F5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296) * below);
  };
}
function* drawnOrders(seed: number, count: number): Generator<readonly Act[]> {
  const below = numbers(seed);
  for (let i = 0; i < count; i++) yield Array.from({ length: 4 + below(6) }, () => EVERY[below(EVERY.length)]!);
}

describe('kept charts in generated orders (#4523 part B)', () => {
  it.each([101, 202])('keeps made charts and satisfies A\'s three invariants in 60 drawn orders (seed %d)', { timeout: 180_000 }, async seed => {
    const failed: string[] = [];
    for (const order of drawnOrders(seed, 60)) {
      const wrong = await play(order);
      if (wrong.length > 0) failed.push(`${order.join(', ')}: ${wrong.join('; ')}`);
    }
    expect(failed.join('\n')).toBe('');
  });

  it('real history Back over another tab asks on other-depth entry and honors Stay vs Discard', async () => {
    act(() => root.unmount());
    root = createRoot(document.createElement('div'));
    localStorage.clear();
    sessionStorage.clear();
    const session = testSession(['analytics:view']);
    sessionStorage.setItem(`platform:tab:${session.user.id}`, 'a');
    const store = createFakeSavedViewStore([viewOf()]);
    window.history.replaceState(null, '', OTHER_DEPTH_OLDER);
    const adapter = testAdapter({ session: () => session });
    await move(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={store} mainTabs><Frame /></PlatformProvider></I18nProvider>));
    await move(() => { tabs.setSeveral(true); });
    const traverse = (go: () => void, pops = 1) => act(async () => {
      let left = pops;
      await new Promise<void>(resolve => {
        const onPop = () => { if (--left === 0) { window.removeEventListener('popstate', onPop); resolve(); } };
        window.addEventListener('popstate', onPop);
        go();
      });
      await new Promise(done => setTimeout(done, 0));
    });
    // Push depth-2 entry on tab a, make a chart, then push tab b
    await move(() => { platform.navigate(HOME); });
    await move(() => { panels!.addChart(chart('made-hist')); });
    await move(() => { tabs.activate('b', OTHER); });
    expect(tabs.tab).toBe('b');
    // Real browser Back two steps to OTHER_DEPTH_OLDER (depth 1) -> asks (1 pop + 1 compensation pop)
    await traverse(() => window.history.go(-2), 2);
    expect(leave).not.toBeNull();
    // Stay keeps tab b active and keeps the chart on tab a
    await move(() => { leave!.cancel(); });
    expect(tabs.tab).toBe('b');
    // Second Back and Discard lands on OTHER_DEPTH_OLDER with the unpinned chart dropped
    await traverse(() => window.history.go(-2), 2);
    expect(leave).not.toBeNull();
    await traverse(() => { leave!.confirm(); }, 1);
    await quiet();
    expect(tabs.tab).toBe('a');
    expect(new URLSearchParams(window.location.search).get('step')).toBe('1');
    expect(panels!.open.map(p => p.instance.id)).toEqual([]);
  });
});
