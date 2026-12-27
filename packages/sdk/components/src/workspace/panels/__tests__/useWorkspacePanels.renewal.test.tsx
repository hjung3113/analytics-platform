// @vitest-environment jsdom
// Unsaved panels outliving a renewal of the same person's session (#4746, PR B).
// Covers every row of Design §4 (state table + event table), security/logout boundaries, and §7 random walk oracles (a), (b), (c).
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  contextCapabilities, defineEndpoint, groupId, menuPermission, NO_FEATURES, spaceId,
  type MenuView, type MenuViewPanels, type PanelInstance, type PlatformAdapter, type ScopeCheck, type Session,
} from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useMenuQuery, usePlatform } from '@ap/kernel';
import { buildShareLink, PaneScreenProvider, SavedViewPreview, SideScreenProvider, useMainTabOptional, useScreenSessionGeneration } from '@ap/kernel/host';
import {
  createFakeSavedViewStore, memoryStorage, testAdapter, testMenu, testSavedView, testSession, testSpace,
  useLeaveRequest, useSavedViews, type SavedViews,
} from '@ap/kernel/testing';
import { PlatformPage } from '../../../archetypes/PlatformPage';
import { panelSlots } from '../model';
import type { OpenPanel } from '../projection';
import { useWorkspacePanels, type WorkspacePanels } from '../useWorkspacePanels';

const RULES = panelSlots({
  source: { panel: 'bars', reserved: 'held-source' },
  keep: { query: 'pinned', depth: 'held' },
  pins: 'pins',
  panels: {
    bars: {},
    table: { beside: 'table-held', inputs: { eq: { dimension: 'equipmentId', shape: 'set' } } },
  },
});

const permission = menuPermission('analytics:view');
const otherPermission = menuPermission('other:view');
const endpoint = defineEndpoint<{ equipmentIds: readonly string[] }, string>({
  id: 'demo.main', menuId: 'demo', permission, requiresScope: true, paramKeys: { equipmentIds: true }, kinds: [], mergeTimeDomain: false, context: { time: 'apply' },
});
const query = { context: ['scopeId' as const, 'time' as const], page: [] };
const demoMenu = testMenu({
  id: 'demo', path: '/demo', group: groupId('demo'), permission, requiresScope: true,
  context: contextCapabilities(endpoint.context), query: { mode: 'apply', autoApplyDefault: true },
  features: { ...NO_FEATURES, savedView: true }, pageKeys: ['pins', 'eq'], repeatedPageKeys: ['pins', 'eq'], contextResetKeys: ['eq'],
  savedViewSupport: { menuId: 'demo', menuSchemaVersion: 1, contextKeys: ['time'], pageKeys: ['pins', 'eq'] },
  panels: [
    { id: 'bars', title: { ko: '막대', en: 'Bars' }, grain: 'item', endpoints: [endpoint], displayInputs: {}, queryInputs: query, outputs: [{ key: 'eq', action: 'select', selection: { dimension: 'equipmentId', shape: 'set', label: { ko: '설비', en: 'Equipment' } } }] },
    { id: 'table', title: { ko: '표', en: 'Table' }, grain: 'item', endpoints: [endpoint], displayInputs: {}, queryInputs: { ...query, page: [{ key: 'eq', selection: 'filter' as const }] }, outputs: [] },
  ],
});
const otherMenu = testMenu({ id: 'other', path: '/other', group: groupId('demo'), permission: otherPermission, primary: false });
const registry = createRegistry({
  permissions: [permission, otherPermission], spaces: [testSpace({ homeMenuId: 'demo' })],
  groups: [{ id: groupId('demo'), label: { ko: '데모', en: 'Demo' }, icon: (() => null) as never, space: spaceId('mars') }],
  menus: [demoMenu, otherMenu],
});

const RANGE = { from: '2026-11-01T00:00:00', to: '2026-11-02T00:00:00' } as const;
const BASE = '/mars/demo?v=1&scopeId=MEM&from=2026-11-01T00%3A00%3A00&to=2026-11-02T00%3A00%3A00';
const BASE_FAB = '/mars/demo?v=1&scopeId=FAB&from=2026-11-01T00%3A00%3A00&to=2026-11-02T00%3A00%3A00';

const plain = (id: string, panel = id): PanelInstance => ({ id, source: { kind: 'declared', panel }, inputs: [], outputs: [] });
const madeChart = (id: string, field = 'quantity'): PanelInstance =>
  ({ id, source: { kind: 'chart', config: { version: 1, kind: 'bar', x: { field: 'storeId', type: 'category' }, measures: [{ field }] } }, inputs: [], outputs: [] });
const viewOf = (id: string, graph: MenuViewPanels | null) => testSavedView({
  id, kind: 'menu-view', menuId: 'demo', menuSchemaVersion: 1,
  context: { from: RANGE.from, to: RANGE.to }, page: [], chartOptions: {}, layout: null, panels: graph,
});

const VIEW_V_GRAPH: MenuViewPanels = { version: 1, instances: [madeChart('chart-v'), plain('bars')] };
const VIEW_W_GRAPH: MenuViewPanels = { version: 1, instances: [madeChart('chart-w'), plain('bars')] };

type ResolveAnswer = Readonly<Record<string, 'ok' | 'forbidden' | 'not_found'>> | Error;
type PendingResolve = { readonly gen: number; readonly scopeId: string; readonly ids: readonly string[]; readonly answer: (answer: ResolveAnswer) => Promise<void> };

interface HarnessEnv {
  panels: WorkspacePanels<undefined>;
  sidePanels: WorkspacePanels<undefined> | null;
  panePanels: WorkspacePanels<undefined> | null;
  previewPanels: WorkspacePanels<undefined> | null;
  views: SavedViews;
  platform: ReturnType<typeof usePlatform>;
  tabs: ReturnType<typeof useMainTabOptional>;
  leave: ReturnType<typeof useLeaveRequest>;
  store: ReturnType<typeof createFakeSavedViewStore>;
  asked: PendingResolve[];
  /** Everything any render of the main workspace exposed to readers. */
  observed: string[];
  /** Outgoing data requests issued by rendered panels. */
  dataRequests: string[];
  /** Share links/content produced while the workspace is active. */
  sharePayloads: string[];
  /** What the rendered chart child component received on each render. */
  chartReceived: string[];
  /** Expected versions sent to `store.update` in order. */
  updateVersions: { id: string; expectedVersion: number }[];
  updatePatches: string[];
  /** Monotonic generation counter incremented on every renewal. */
  currentGen: number;
  mountCount: number;
  firstRenderSnapshots: { userId: string; session: string; slots: string[]; heldValues: string[] }[];
  renew: (nextSession?: Session, options?: { mountMain?: boolean }) => Promise<void>;
  swapAdapter: (nextAdapter: PlatformAdapter) => Promise<void>;
  setDepth: (depth: number) => Promise<void>;
  setMountMain: (mounted: boolean) => Promise<void>;
  unmountAll: () => Promise<void>;
  remountAll: (nextSession?: Session, nextStore?: ReturnType<typeof createFakeSavedViewStore>) => Promise<void>;
  holdStore: (method: 'list' | 'update' | 'save') => { release: () => Promise<void>; fail: () => Promise<void>; resolveWith: (value: unknown) => Promise<void> };
  holdScopeCheck: (result?: ScopeCheck) => { release: (next?: ScopeCheck) => Promise<void> };
  setScopeCheckResult: (result: ScopeCheck) => void;
}

let host: HTMLDivElement;
let root: Root;

async function setup(options: {
  initialViews?: ReturnType<typeof viewOf>[];
  mainTabs?: boolean;
  autoResolve?: ResolveAnswer | null;
  depth?: number;
  withSide?: boolean;
  withPane?: boolean;
  withPreview?: boolean;
  withScopeGate?: boolean;
  initialUrl?: string;
} = {}): Promise<HarnessEnv> {
  const {
    initialViews = [viewOf('v', VIEW_V_GRAPH), viewOf('w', VIEW_W_GRAPH)],
    mainTabs = true,
    autoResolve = { 'EQ-1': 'ok', 'EQ-2': 'ok' },
    withSide = false,
    withPane = false,
    withPreview = false,
    withScopeGate = false,
    initialUrl = BASE,
  } = options;
  window.history.replaceState(null, '', initialUrl);
  let currentSession: Session = testSession(['analytics:view', 'other:view'], { user: { id: 'u1', name: 'User One' } });
  let depth = options.depth ?? 2;
  let mountMain = true;
  let store = createFakeSavedViewStore(initialViews);
  const updateVersions: { id: string; expectedVersion: number }[] = [];
  const updatePatches: string[] = [];
  const wrapUpdate = (s: ReturnType<typeof createFakeSavedViewStore>) => {
    const baseUpdate = s.update.bind(s);
    s.update = async (id, patch, opts) => {
      updateVersions.push({ id, expectedVersion: opts.expectedVersion });
      updatePatches.push(JSON.stringify(patch));
      return baseUpdate(id, patch, opts);
    };
  };
  wrapUpdate(store);
  const listeners = new Set<() => void>();
  const asked: PendingResolve[] = [];
  const observed: string[] = [];
  const dataRequests: string[] = [];
  const sharePayloads: string[] = [];
  const chartReceived: string[] = [];
  const firstRenderSnapshots: HarnessEnv['firstRenderSnapshots'] = [];
  let scopeResult: ScopeCheck = { status: 'valid', grantedRooms: ['R1'] };
  let scopeGate: { promise: Promise<ScopeCheck>; resolve: (v: ScopeCheck) => void } | null = null;
  let currentGen = 0;

  const makeAdapter = (getSession: () => Session): PlatformAdapter => testAdapter({
    session: getSession,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    validateScope: async () => scopeGate ? scopeGate.promise : scopeResult,
    menuQuery: async request => {
      dataRequests.push(JSON.stringify(request));
      return { outcome: 'empty', data: null, assessments: [], trust: null, correlationId: 'test-chart' };
    },
    resolveSelection: ({ scopeId, ids }) => {
      const gen = currentGen;
      if (autoResolve !== null) {
        if (autoResolve instanceof Error) return Promise.reject(autoResolve);
        return Promise.resolve({
          items: ids.map(id => autoResolve[id] === 'ok'
            ? { id, status: 'ok' as const, summary: { equipmentId: id, room: 'R1', axes: {} } }
            : { id, status: autoResolve[id] === 'forbidden' ? 'forbidden' as const : 'not_found' as const }),
        });
      }
      return new Promise((resolve, reject) => {
        asked.push({
          gen, scopeId, ids,
          answer: answer => act(async () => {
            if (answer instanceof Error) reject(answer);
            else resolve({
              items: ids.map(id => answer[id] === 'ok'
                ? { id, status: 'ok' as const, summary: { equipmentId: id, room: 'R1', axes: {} } }
                : { id, status: answer[id] === 'forbidden' ? 'forbidden' as const : 'not_found' as const }),
            });
          }),
        });
      });
    },
  });

  let adapter = makeAdapter(() => currentSession);

  const env: HarnessEnv = {
    panels: null as never,
    sidePanels: null,
    panePanels: null,
    previewPanels: null,
    views: null as never,
    platform: null as never,
    tabs: null,
    leave: null,
    store,
    asked,
    observed,
    dataRequests,
    sharePayloads,
    chartReceived,
    updateVersions,
    updatePatches,
    currentGen: 0,
    mountCount: 0,
    firstRenderSnapshots,
    renew: async () => {},
    swapAdapter: async () => {},
    setDepth: async () => {},
    setMountMain: async () => {},
    unmountAll: async () => {},
    remountAll: async () => {},
    holdStore: () => ({ release: async () => {}, fail: async () => {}, resolveWith: async () => {} }),
    holdScopeCheck: () => ({ release: async () => {} }),
    setScopeCheckResult: next => { scopeResult = next; },
  };

  function RenderedChart({ panel }: { panel: OpenPanel }) {
    const heldEq = panel.instance.inputs.flatMap(i => i.mode === 'hold' && i.value.shape === 'set' ? i.value.values : []);
    chartReceived.push(JSON.stringify({ slot: panel.slot, problem: panel.problem, heldEq, instance: panel.instance }));
    useMenuQuery(endpoint, { equipmentIds: heldEq }, { enabled: heldEq.length > 0 });
    return <span data-slot={panel.slot}>{`${panel.slot}:${panel.problem ?? 'ok'}:${heldEq.join('|')}`}</span>;
  }

  function MainScreen({ depth: currentDepth }: { depth: number }) {
    const plat = usePlatform();
    const sv = useSavedViews();
    const ws = useWorkspacePanels(RULES, { depth: currentDepth });
    const sessionGen = useScreenSessionGeneration();
    env.platform = plat;
    env.views = sv;
    env.panels = ws;
    const heldValues = ws.open.flatMap(p => p.instance.inputs.flatMap(i => i.mode === 'hold' && i.value.shape === 'set' ? i.value.values : []));
    const share = plat.route ? buildShareLink({ kind: 'conditions', route: plat.route, global: plat.global, page: plat.page, absoluteUrl: href => href }) : null;
    if (share) sharePayloads.push(JSON.stringify(share));
    const snap = JSON.stringify([ws.open, ws.graph, ws.selection, ws.settings('table'), sv.saveBlocked, plat.url, plat.page, plat.global]);
    observed.push(snap);
    if (firstRenderSnapshots.at(-1)?.session !== sessionGen) {
      firstRenderSnapshots.push({ userId: plat.session.user.id, session: sessionGen, slots: ws.open.map(p => p.slot), heldValues });
      env.mountCount += 1;
    }
    return (
      <div data-testid="main">
        {ws.open.map(p => <RenderedChart key={p.slot} panel={p} />)}
      </div>
    );
  }

  function SideScreen({ depth: currentDepth }: { depth: number }) {
    const ws = useWorkspacePanels(RULES, { depth: currentDepth });
    env.sidePanels = ws;
    return <div data-testid="side">{ws.open.map(p => p.slot).join(',')}</div>;
  }

  function PaneScreen({ depth: currentDepth }: { depth: number }) {
    const ws = useWorkspacePanels(RULES, { depth: currentDepth });
    env.panePanels = ws;
    return <div data-testid="pane">{ws.open.map(p => p.slot).join(',')}</div>;
  }

  function PreviewScreen({ depth: currentDepth }: { depth: number }) {
    const ws = useWorkspacePanels(RULES, { depth: currentDepth });
    env.previewPanels = ws;
    return <div data-testid="preview">{ws.open.map(p => p.slot).join(',')}</div>;
  }

  const previewView = viewOf('pv', VIEW_V_GRAPH) as MenuView;

  function Shell({ depth: currentDepth }: { depth: number }) {
    const plat = usePlatform();
    const tabs = useMainTabOptional();
    const sessionGen = useScreenSessionGeneration();
    env.platform = plat;
    env.tabs = tabs;
    env.leave = useLeaveRequest();
    const permitted = plat.route?.menu.id === 'demo' && plat.can(permission);
    const screenKey = `${tabs?.screenKey ?? ''}|${sessionGen}`;
    const mainBody = mountMain && permitted
      ? (withScopeGate
        ? <PlatformPage key={screenKey}><MainScreen depth={currentDepth} /></PlatformPage>
        : <MainScreen key={screenKey} depth={currentDepth} />)
      : null;
    return (
      <>
        {mainBody}
        {withSide && tabs ? (
          <SideScreenProvider onLeave={() => {}}>
            <SideScreen key={`side|${screenKey}`} depth={currentDepth} />
          </SideScreenProvider>
        ) : null}
        {withPane ? (
          <PaneScreenProvider paneId="board-pane-1" screen={{ menuId: 'demo', params: {}, query: '?v=1&scopeId=MEM&from=2026-11-01T00%3A00%3A00&to=2026-11-02T00%3A00%3A00' }} onChange={() => {}} onLeave={() => {}}>
            <PaneScreen key={`pane|${sessionGen}`} depth={currentDepth} />
          </PaneScreenProvider>
        ) : null}
        {/* Open a fresh preview after each renewal, as after the shell closes the old copy. */}
        {withPreview ? (
          <SavedViewPreview key={sessionGen} view={previewView} href={BASE}>
            <PreviewScreen depth={currentDepth} />
          </SavedViewPreview>
        ) : null}
      </>
    );
  }

  const draw = () => act(async () => {
    root.render(
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry} savedViews={store} mainTabs={mainTabs}>
          <Shell depth={depth} />
        </PlatformProvider>
      </I18nProvider>,
    );
  });

  env.renew = async (nextSession, renewOptions) => {
    currentGen += 1;
    env.currentGen = currentGen;
    if (nextSession) currentSession = nextSession;
    if (renewOptions?.mountMain !== undefined) mountMain = renewOptions.mountMain;
    await act(async () => { listeners.forEach(listener => listener()); });
  };
  env.swapAdapter = async nextAdapter => {
    currentGen += 1;
    env.currentGen = currentGen;
    adapter = nextAdapter;
    await draw();
  };
  env.setDepth = async nextDepth => {
    depth = nextDepth;
    await draw();
  };
  env.setMountMain = async mounted => {
    mountMain = mounted;
    await draw();
  };
  env.unmountAll = async () => {
    await act(async () => { root.render(null); });
  };
  env.remountAll = async (nextSession, nextStore) => {
    currentGen += 1;
    env.currentGen = currentGen;
    if (nextSession) currentSession = nextSession;
    if (nextStore) { store = nextStore; wrapUpdate(store); env.store = nextStore; }
    adapter = makeAdapter(() => currentSession);
    await draw();
  };
  env.holdStore = method => {
    const original = store[method].bind(store) as (...args: unknown[]) => Promise<unknown>;
    let done = () => {};
    let shouldFail = false;
    let override: { has: boolean; value: unknown } = { has: false, value: undefined };
    const wait = new Promise<void>(resolve => { done = resolve; });
    Object.assign(store, {
      [method]: async (...args: unknown[]) => {
        if (method === 'list') {
          const result = await original(...args);
          await wait;
          if (shouldFail) throw new Error('network failed');
          if (override.has) return override.value;
          return result;
        }
        await wait;
        if (shouldFail) throw new Error('network failed');
        if (override.has) return override.value;
        return original(...args);
      },
    });
    const finish = (fail: boolean, value?: { has: boolean; value: unknown }) => act(async () => {
      shouldFail = fail;
      if (value) override = value;
      Object.assign(store, { [method]: original });
      done();
    });
    return {
      release: () => finish(false),
      fail: () => finish(true),
      resolveWith: (value: unknown) => finish(false, { has: true, value }),
    };
  };
  env.holdScopeCheck = () => {
    let resolve!: (v: ScopeCheck) => void;
    const promise = new Promise<ScopeCheck>(r => { resolve = r; });
    scopeGate = { promise, resolve };
    return {
      release: (next = scopeResult) => act(async () => {
        const current = scopeGate;
        scopeGate = null;
        current?.resolve(next);
      }),
    };
  };

  if (mainTabs) window.sessionStorage.setItem('platform:tab:u1', 'a');
  await draw();
  await vi.waitFor(() => expect(env.platform.scope.status).toBe('valid'));
  return env;
}

const slotsOf = (env: HarnessEnv) => env.panels.open.map(p => p.slot);
const openView = async (env: HarnessEnv, id: string) => {
  await act(async () => { expect(await env.views.select(id)).toMatchObject({ ok: true }); });
};
const storedIds = (env: HarnessEnv, id = 'v') => {
  const row = env.store.rows.get(id);
  return row?.kind === 'menu-view' ? row.panels?.instances.map(i => i.id) ?? [] : null;
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => { root.unmount(); });
  host.remove();
  vi.unstubAllGlobals();
});

describe('§4 state table: a renewal', () => {
  it('rows 1 & 2: untouched V -> pending shows declared + not-reopened + reopening block; ready opens V stored panels + both saves allowed', async () => {
    const env = await setup();
    await openView(env, 'v');
    expect(slotsOf(env)).toEqual(['saved-instance-chart-v', 'bars']);

    const list = env.holdStore('list');
    await env.renew();
    // Row 1: untouched V, list pending -> declared ones, not-reopened, save-as-new blocked ("reopening").
    expect(slotsOf(env)).toEqual([]);
    expect(env.views.startSave().overwrite().refused).toMatchObject({ ok: false, code: 'not-reopened' });
    expect(env.views.saveBlocked.length).toBeGreaterThan(0);

    // Row 2: list ready -> V's stored panels, both saves allowed.
    await list.release();
    expect(slotsOf(env)).toEqual(['saved-instance-chart-v', 'bars']);
    expect(env.views.startSave().overwrite().refused).toBeNull();
    expect(env.views.saveBlocked).toEqual([]);
  });

  it('row 3: Mine (costly & easy), held by V + list pending / failed -> Mine stays, Save over V is not-reopened, Save as new is allowed', async () => {
    const env = await setup();
    await openView(env, 'v');
    act(() => { env.panels.addChart(madeChart('chart-mine')); });
    expect(slotsOf(env)).toEqual(['saved-instance-chart-v', 'bars', 'saved-instance-chart-mine']);

    const list = env.holdStore('list');
    await env.renew();
    // List pending: Mine stays!
    expect(slotsOf(env)).toEqual(['saved-instance-chart-v', 'bars', 'saved-instance-chart-mine']);
    expect(env.views.startSave().overwrite().refused).toMatchObject({ ok: false, code: 'not-reopened' });
    expect(env.views.saveBlocked).toEqual([]);
    await act(async () => {
      const saved = await env.views.saveAs({ name: 'copy-pending', kind: 'menu-view' });
      expect(saved).toMatchObject({ ok: true });
    });

    // Also when list fails: Mine stays, Save over V is not-reopened, Save as new is allowed.
    await openView(env, 'v');
    act(() => { env.panels.add('table'); }); // easy unsaved panel
    expect(slotsOf(env)).toEqual(['saved-instance-chart-v', 'bars', 'table']);
    const failList = env.holdStore('list');
    await env.renew();
    await failList.fail();
    expect(slotsOf(env)).toEqual(['saved-instance-chart-v', 'bars', 'table']);
    expect(env.views.startSave().overwrite().refused).toMatchObject({ ok: false, code: 'not-reopened' });
    expect(env.views.saveBlocked).toEqual([]);
  });

  it('row 4: Mine, held by V + list ready (V as before) -> Mine stays, Save over V allowed (as after a tab return), Save as new allowed', async () => {
    const env = await setup();
    await openView(env, 'v');
    act(() => { env.panels.addChart(madeChart('chart-mine')); });

    await env.renew();
    expect(slotsOf(env)).toEqual(['saved-instance-chart-v', 'bars', 'saved-instance-chart-mine']);
    const over = env.views.startSave().overwrite();
    expect([over.refused, over.loss]).toEqual([null, null]);
    await act(async () => { expect(await over.save()).toMatchObject({ ok: true }); });
    expect(storedIds(env, 'v')).toEqual(['chart-v', 'bars', 'chart-mine']);
  });

  it('row 5: Mine, held by V + list ready (V changed elsewhere) -> Mine stays, Save over V gives existing conflict answer, Save as new allowed', async () => {
    const env = await setup();
    await openView(env, 'v');
    act(() => { env.panels.addChart(madeChart('chart-mine')); });
    // Another window updates V to v2.
    await env.store.update('v', { panels: { version: 1, instances: [madeChart('chart-v'), madeChart('chart-other'), plain('bars')] } }, { expectedVersion: 1 });

    await env.renew();
    expect(slotsOf(env)).toEqual(['saved-instance-chart-v', 'bars', 'saved-instance-chart-mine']);
    const over = env.views.startSave().overwrite();
    expect(over.refused).toBeNull();
    expect(over.loss?.newerCopy).toMatchObject({ changed: true, version: 2 });
    await act(async () => { expect(await over.save()).toMatchObject({ ok: false, reason: 'conflict' }); });
    expect(env.views.saveBlocked).toEqual([]);
  });

  it('row 6: Mine, held by V + list ready (V gone or no longer readable) -> Mine stays in no view, nothing selected, Save as new allowed', async () => {
    const env = await setup();
    await openView(env, 'v');
    act(() => { env.panels.addChart(madeChart('chart-mine')); });
    env.store.rows.delete('v');

    await env.renew();
    expect(slotsOf(env)).toEqual(['saved-instance-chart-v', 'bars', 'saved-instance-chart-mine']);
    expect(env.views.selected).toBeNull();
    expect(env.views.unsavedPanels).toBe('costly');
    expect(env.views.saveBlocked).toEqual([]);
    await act(async () => {
      expect(await env.views.saveAs({ name: 'rescued', kind: 'menu-view' })).toMatchObject({ ok: true });
    });
  });

  it('row 6 (denied view): view no longer readable after renewal -> Mine stays in no view, nothing selected, Save as new allowed', async () => {
    const env = await setup();
    await openView(env, 'v');
    act(() => { env.panels.addChart(madeChart('chart-mine')); });
    const origList = env.store.list.bind(env.store);
    env.store.list = async req => (await origList(req)).map(item => (!item.denied && item.view.id === 'v' ? { id: 'v', denied: true, reason: 'permission' } : item));

    await env.renew();
    expect(slotsOf(env)).toEqual(['saved-instance-chart-v', 'bars', 'saved-instance-chart-mine']);
    expect(env.views.selected).toBeNull();
    expect(env.views.unsavedPanels).toBe('costly');
    expect(env.views.saveBlocked).toEqual([]);
    await act(async () => {
      expect(await env.views.saveAs({ name: 'rescued-denied', kind: 'menu-view' })).toMatchObject({ ok: true });
    });
  });

  it('row 6: an overwrite already sent for a now-denied view cannot reopen it when the answer arrives', async () => {
    const env = await setup({ initialViews: [viewOf('v', null)] });
    await openView(env, 'v');
    act(() => { env.panels.addChart(madeChart('chart-denied')); });
    const update = env.holdStore('update');
    let savePromise!: Promise<unknown>;
    await act(async () => { savePromise = env.views.saveToSelected(); });
    env.store.list = async () => [{ id: 'v', denied: true, reason: 'permission' }];

    await env.renew();
    expect(env.views.selected).toBeNull();
    expect(slotsOf(env)).toEqual(['saved-instance-chart-denied']);
    await update.release();
    expect(await savePromise).toMatchObject({ ok: true });
    expect(env.views.selected).toBeNull();
    expect(env.views.unsavedPanels).toBe('costly');
    expect(slotsOf(env)).toEqual(['saved-instance-chart-denied']);
  });

  it.each(['another person', 'another adapter'])('row 6 (hidden tab whose view this window deleted): warning and panels survive renewal, then %s clears them', async boundary => {
    const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    const env = await setup();
    await openView(env, 'v');
    expect(slotsOf(env)).toEqual(['saved-instance-chart-v', 'bars']);
    expect(env.views.unsavedPanels).toBeNull();

    // Hide tab A by switching to tab B (same demo menu in tab B so it can delete V).
    act(() => { env.tabs?.setSeveral(true); });
    await act(async () => { env.tabs?.open('b', BASE); });
    await vi.waitFor(() => expect(env.views.status).toBe('ready'));
    expect(reloadAsks()).toBe(false);

    // Delete V from tab B -> hidden tab A lost its holder, so leave warning turns on.
    await act(async () => { expect(await env.views.remove('v')).toMatchObject({ ok: true }); });
    expect(reloadAsks()).toBe(true);

    // Renew the same person's session -> leave warning MUST stay!
    await env.renew();
    expect(reloadAsks()).toBe(true);

    // Return to tab A (even while list is pending) -> tab A MUST still show V's panels as Mine!
    const list = env.holdStore('list');
    await act(async () => { env.tabs?.activate('a', BASE); });
    expect(slotsOf(env)).toEqual(['saved-instance-chart-v', 'bars']);
    await list.release();
    expect(slotsOf(env)).toEqual(['saved-instance-chart-v', 'bars']);
    expect(env.views.selected).toBeNull();
    expect(env.views.unsavedPanels).toBe('costly');

    // Untouched view W (still exists) in a hidden tab -> renewal drops kept work so returning opens from stored view.
    await openView(env, 'w');
    await act(async () => { env.tabs?.activate('b', BASE); });
    await env.renew();
    expect(reloadAsks()).toBe(false);
    const listW = env.holdStore('list');
    await act(async () => { env.tabs?.activate('a', BASE); });
    expect(slotsOf(env)).toEqual([]);
    await listW.release();
    expect(slotsOf(env)).toEqual(['saved-instance-chart-w', 'bars']);

    // An owner change clears the hidden work whose holder was deleted.
    await act(async () => { env.tabs?.activate('b', BASE); });
    await act(async () => { expect(await env.views.remove('w')).toMatchObject({ ok: true }); });
    expect(reloadAsks()).toBe(true);
    const next = testSession([permission, otherPermission], { user: { id: boundary === 'another person' ? 'u2' : 'u1' } });
    if (boundary === 'another person') await env.renew(next);
    else await env.swapAdapter(testAdapter({ session: () => next }));
    expect(reloadAsks()).toBe(false);
    await act(async () => { env.tabs?.activate('a', BASE); });
    expect(slotsOf(env)).toEqual([]);
  });

  it('row 7: Mine, no view + any list -> Mine stays, no overwrite, Save as new allowed', async () => {
    const env = await setup();
    act(() => { env.panels.addChart(madeChart('chart-free')); });
    expect(env.views.selected).toBeNull();

    const list = env.holdStore('list');
    await env.renew();
    expect(slotsOf(env)).toEqual(['saved-instance-chart-free']);
    expect(env.views.selected).toBeNull();
    expect(env.views.saveBlocked).toEqual([]);
    await list.release();
    expect(slotsOf(env)).toEqual(['saved-instance-chart-free']);
  });

  it('row 8: Mine, held by W, V selected + list ready -> Mine stays, Save over V asks naming panels that would go, Save as new allowed', async () => {
    const env = await setup();
    await openView(env, 'w');
    act(() => { env.panels.addChart(madeChart('chart-mine')); });
    // Open W, edit it, leave to tab b, change stored selection of tab a to V, then renew and return to tab a.
    act(() => { env.tabs?.setSeveral(true); });
    await act(async () => { env.tabs?.open('b', '/mars/other'); });
    window.sessionStorage.setItem(`platform:saved-view:main-selected:v2:${JSON.stringify(['u1', 'demo', 'a'])}`, 'v');
    await env.renew();
    await act(async () => { env.tabs?.activate('a', BASE); });
    await vi.waitFor(() => expect(env.views.status).toBe('ready'));

    expect(slotsOf(env)).toEqual(['saved-instance-chart-w', 'bars', 'saved-instance-chart-mine']);
    expect(env.views.selected?.view.id).toBe('v');
    const over = env.views.startSave().overwrite();
    expect(over.refused).toBeNull();
    expect(over.loss?.newerCopy?.removedPanels.map(p => p.id)).toContain('chart-v');
    expect(env.views.saveBlocked).toEqual([]);
  });

  it('row 9: Mine with a hold -> at first render after renewal nothing unconfirmed is drawn, requested, saved or shared', async () => {
    const env = await setup({ autoResolve: null });
    await act(async () => { env.panels.add('table', { eq: { shape: 'set', values: ['EQ-1'] } }); });
    await vi.waitFor(() => expect(env.asked.length).toBeGreaterThan(0));
    await env.asked.at(-1)!.answer({ 'EQ-1': 'ok' });
    expect(env.panels.open.find(p => p.slot === 'table')?.problem).toBeNull();
    await vi.waitFor(() => expect(env.dataRequests.join('')).toContain('EQ-1'));

    env.observed.length = 0;
    env.dataRequests.length = 0;
    env.chartReceived.length = 0;
    env.sharePayloads.length = 0;
    await env.renew();
    expect(env.observed.join('')).not.toContain('EQ-1');
    expect(env.dataRequests).toEqual([]);
    expect(env.chartReceived.join('')).not.toContain('EQ-1');
    expect(env.sharePayloads.join('')).not.toContain('EQ-1');
    expect(env.panels.open.find(p => p.slot === 'table')?.problem).toBe('checking');
    expect(env.views.saveBlocked.length).toBeGreaterThan(0);

    // Refused -> still withheld and blocked.
    await env.asked.at(-1)!.answer({ 'EQ-1': 'forbidden' });
    expect(env.observed.join('')).not.toContain('EQ-1');
    expect(env.panels.open.find(p => p.slot === 'table')?.problem).toBe('unconfirmed');
    expect(env.views.saveBlocked.length).toBeGreaterThan(0);

    // Confirmed on a later renewal -> restored cleanly!
    await env.renew();
    await env.asked.at(-1)!.answer({ 'EQ-1': 'ok' });
    expect(env.panels.open.find(p => p.slot === 'table')?.problem).toBeNull();
    expect(env.views.saveBlocked).toEqual([]);
  });
});

describe('§4 event table: saves & renewals', () => {
  it('event 1: overwrite sent before, answer after renewal (shown) -> taken by same lifetime; next overwrite sends version 2 with no conflict question', async () => {
    const env = await setup({ initialViews: [viewOf('v', null)] });
    await openView(env, 'v');
    act(() => { env.panels.addChart(madeChart('chart-1')); });

    const update = env.holdStore('update');
    let savePromise!: Promise<unknown>;
    await act(async () => { savePromise = env.views.saveToSelected(); });
    // Add chart-2 after the save started (not sent in the overwrite).
    act(() => { env.panels.addChart(madeChart('chart-2')); });

    const list = env.holdStore('list');
    await env.renew();
    await update.release();
    await act(async () => { await savePromise; });
    await list.release();

    // Step change (depth 2 -> 3) drops chart-2 (unsaved), while chart-1 stays because the late overwrite bound it to V!
    await env.setDepth(3);
    expect(slotsOf(env)).toEqual(['saved-instance-chart-1']);
    expect(env.views.unsavedPanels).toBeNull();

    expect(storedIds(env, 'v')).toEqual(['chart-1']);

    // Next overwrite sends version 2 without a conflict question.
    act(() => { env.panels.addChart(madeChart('chart-next')); });
    env.updateVersions.length = 0;
    const over = env.views.startSave().overwrite();
    expect([over.refused, over.loss]).toEqual([null, null]);
    await act(async () => { expect(await over.save()).toMatchObject({ ok: true }); });
    expect(env.updateVersions).toEqual([{ id: 'v', expectedVersion: 2 }]);
    expect(storedIds(env, 'v')).toEqual(['chart-1', 'chart-next']);
  });

  it('event 1b (real tab transition): renewal while hidden, return, then overwrite answer -> next overwrite sends version 2 with no conflict question', async () => {
    const env = await setup({ initialViews: [viewOf('v', null)] });
    await openView(env, 'v');
    act(() => { env.panels.addChart(madeChart('chart-1')); });

    const update = env.holdStore('update');
    let savePromise!: Promise<unknown>;
    await act(async () => { savePromise = env.views.saveToSelected(); });

    // Real tab transition: hide tab A -> renew while hidden -> return to tab A -> answer arrives while shown.
    act(() => { env.tabs?.setSeveral(true); });
    await act(async () => { env.tabs?.open('b', '/mars/other'); });
    expect(env.tabs?.tab).toBe('b');
    await env.renew();
    await act(async () => { env.tabs?.activate('a', BASE); });
    expect(env.tabs?.tab).toBe('a');
    await vi.waitFor(() => expect(env.views.status).toBe('ready'));
    await update.release();
    await act(async () => { await savePromise; });

    expect(slotsOf(env)).toEqual(['saved-instance-chart-1']);
    expect(env.views.unsavedPanels).toBeNull();
    act(() => { env.panels.addChart(madeChart('chart-next')); });
    env.updateVersions.length = 0;
    const over = env.views.startSave().overwrite();
    expect([over.refused, over.loss]).toEqual([null, null]);
    await act(async () => { expect(await over.save()).toMatchObject({ ok: true }); });
    expect(env.updateVersions).toEqual([{ id: 'v', expectedVersion: 2 }]);
    expect(storedIds(env, 'v')).toEqual(['chart-1', 'chart-next']);
  });

  it('event 1c (real tab transition): renewal while shown, hide, then overwrite answer while hidden -> next overwrite sends version 2 with no conflict question', async () => {
    const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    const env = await setup({ initialViews: [viewOf('v', null)] });
    await openView(env, 'v');
    act(() => { env.panels.addChart(madeChart('chart-1')); });

    const update = env.holdStore('update');
    let savePromise!: Promise<unknown>;
    await act(async () => { savePromise = env.views.saveToSelected(); });

    // Real tab transition: renew while shown -> hide tab A -> answer arrives while hidden -> return to tab A.
    await env.renew();
    act(() => { env.tabs?.setSeveral(true); });
    await act(async () => { env.tabs?.open('b', '/mars/other'); });
    expect(env.tabs?.tab).toBe('b');
    expect(reloadAsks()).toBe(true);
    await update.release();
    await act(async () => { await savePromise; });
    expect(reloadAsks()).toBe(false);

    await act(async () => { env.tabs?.activate('a', BASE); });
    expect(env.tabs?.tab).toBe('a');
    await vi.waitFor(() => expect(env.views.status).toBe('ready'));
    expect(slotsOf(env)).toEqual(['saved-instance-chart-1']);
    expect(env.views.unsavedPanels).toBeNull();
    act(() => { env.panels.addChart(madeChart('chart-next')); });
    env.updateVersions.length = 0;
    const over = env.views.startSave().overwrite();
    expect([over.refused, over.loss]).toEqual([null, null]);
    await act(async () => { expect(await over.save()).toMatchObject({ ok: true }); });
    expect(env.updateVersions).toEqual([{ id: 'v', expectedVersion: 2 }]);
    expect(storedIds(env, 'v')).toEqual(['chart-1', 'chart-next']);
  });

  it('event 2: overwrite sent before, answer between the two mounts -> kept work takes it, new mount reads the result', async () => {
    const env = await setup({ initialViews: [viewOf('v', null)] });
    await openView(env, 'v');
    act(() => { env.panels.addChart(madeChart('chart-1')); });

    const update = env.holdStore('update');
    let savePromise!: Promise<unknown>;
    await act(async () => { savePromise = env.views.saveToSelected(); });
    act(() => { env.panels.addChart(madeChart('chart-2')); });

    // Unmount main in the same renewal commit (gap between old mount unmount and new mount mount), with list held.
    const list = env.holdStore('list');
    await env.renew(undefined, { mountMain: false });
    await update.release();
    await act(async () => { await savePromise; });

    // Now new mount draws (list still held!) and reads the result directly from kept work!
    await env.setMountMain(true);
    await env.setDepth(3);
    expect(slotsOf(env)).toEqual(['saved-instance-chart-1']);
    expect(env.views.unsavedPanels).toBeNull();
    await list.release();
  });

  it.each(['list-before-write', 'list-after-write'] as const)('event 3 (%s): list read before the write does not put old panels back, and next overwrite sends version 2 with no conflict question', async order => {
    const env = await setup({ initialViews: [viewOf('v', null)] });
    await openView(env, 'v');
    act(() => { env.panels.addChart(madeChart('chart-1')); });

    // Snapshot a stale v1 list response (before the write).
    const staleList = await env.store.list({ userId: 'u1', menuId: 'demo' });
    const update = env.holdStore('update');
    let savePromise!: Promise<unknown>;
    await act(async () => { savePromise = env.views.saveToSelected(); });

    // Hold the renewal's list read so it returns the stale v1 list in the chosen order!
    const origList = env.store.list.bind(env.store);
    let releaseStaleList!: () => void;
    let firstList = true;
    env.store.list = async req => {
      if (firstList && req.menuId === 'demo') {
        firstList = false;
        await new Promise<void>(r => { releaseStaleList = r; });
        return staleList;
      }
      return origList(req);
    };

    await env.renew();
    if (order === 'list-before-write') {
      await act(async () => { releaseStaleList(); });
      expect(slotsOf(env)).toEqual(['saved-instance-chart-1']);
      env.store.list = origList;
      await update.release();
      await act(async () => { await savePromise; });
    } else {
      await update.release();
      await act(async () => { await savePromise; });
      env.store.list = origList;
      await act(async () => { releaseStaleList(); });
    }

    await env.setDepth(3);
    expect(slotsOf(env)).toEqual(['saved-instance-chart-1']);
    expect(env.views.unsavedPanels).toBeNull();

    // Next overwrite sends version 2 with NO conflict question.
    act(() => { env.panels.addChart(madeChart('chart-next')); });
    env.updateVersions.length = 0;
    const over = env.views.startSave().overwrite();
    expect([over.refused, over.loss]).toEqual([null, null]);
    await act(async () => { expect(await over.save()).toMatchObject({ ok: true }); });
    expect(env.updateVersions).toEqual([{ id: 'v', expectedVersion: 2 }]);
    expect(storedIds(env, 'v')).toEqual(['chart-1', 'chart-next']);
  });

  it('event 4: «save as new» sent before, answer after renewal -> view exists and is listed, panels stay Mine', async () => {
    const env = await setup({ initialViews: [viewOf('v', VIEW_V_GRAPH)] });
    await openView(env, 'v');
    act(() => { env.panels.addChart(madeChart('chart-mine')); });

    const save = env.holdStore('save');
    let savePromise!: Promise<unknown>;
    await act(async () => { savePromise = env.views.saveAs({ name: 'new-before-renewal', kind: 'menu-view' }); });

    await env.renew();
    await save.release();
    await act(async () => { await savePromise; });
    await vi.waitFor(() => expect(env.views.menuViews.some(item => !item.denied && item.view.name === 'new-before-renewal')).toBe(true));
    expect(env.views.selected?.view.id).toBe('v');
    expect(slotsOf(env)).toEqual(['saved-instance-chart-v', 'bars', 'saved-instance-chart-mine']);
    expect(env.views.unsavedPanels).toBe('costly');
  });

  it.each(['network-error', 'domain-refusal', 'conflict'] as const)('event 5 (%s): save failed or refused after renewal -> nothing changes, Mine stays', async mode => {
    const env = await setup({ initialViews: [viewOf('v', VIEW_V_GRAPH)] });
    await openView(env, 'v');
    act(() => { env.panels.addChart(madeChart('chart-mine')); });

    const update = env.holdStore('update');
    let savePromise!: Promise<unknown>;
    await act(async () => { savePromise = env.views.saveToSelected(); });

    await env.renew();
    if (mode === 'network-error') await update.fail();
    else if (mode === 'domain-refusal') await update.resolveWith({ ok: false, reason: 'forbidden' });
    else await update.resolveWith({ ok: false, reason: 'conflict', currentVersion: 2 });
    const result = await act(async () => savePromise);
    expect(result).toMatchObject({ ok: false });

    expect(slotsOf(env)).toEqual(['saved-instance-chart-v', 'bars', 'saved-instance-chart-mine']);
    expect(env.views.unsavedPanels).toBe('costly');
    expect(storedIds(env, 'v')).toEqual(['chart-v', 'bars']);
  });

  it('event 6: another renewal before list was read -> Mine stays, judged anew for newest arrival', async () => {
    const env = await setup();
    await openView(env, 'v');
    act(() => { env.panels.addChart(madeChart('chart-mine')); });

    const list1 = env.holdStore('list');
    await env.renew();
    await env.renew();
    await list1.release();

    expect(slotsOf(env)).toEqual(['saved-instance-chart-v', 'bars', 'saved-instance-chart-mine']);
    expect(env.views.startSave().overwrite().refused).toBeNull();
  });

  it('event 7: renewal with briefly unreadable Scope -> same Scope keeps Mine & checking holds; another Scope ends it', async () => {
    const env = await setup({ autoResolve: null });
    await act(async () => { env.panels.add('table', { eq: { shape: 'set', values: ['EQ-1'] } }); });
    await vi.waitFor(() => expect(env.asked.length).toBeGreaterThan(0));
    await env.asked.at(-1)!.answer({ 'EQ-1': 'ok' });

    const scopeGate = env.holdScopeCheck();
    await env.renew();
    // Same Scope in address, still validating: Mine stays, hold is checking.
    expect(slotsOf(env)).toEqual(['table']);
    expect(env.panels.open.find(p => p.slot === 'table')?.problem).toBe('checking');
    await scopeGate.release({ status: 'valid', grantedRooms: ['R1'] });
    await env.asked.at(-1)!.answer({ 'EQ-1': 'ok' });
    expect(env.panels.open.find(p => p.slot === 'table')?.problem).toBeNull();

    // Another Scope arrives -> ends as a Scope change does today.
    await act(async () => { env.platform.navigate(BASE_FAB); });
    expect(slotsOf(env)).toEqual([]);
  });

  it('event 7: a pending overwrite in an earlier Scope does not continue the new Scope’s arrangement', async () => {
    const env = await setup({ initialViews: [viewOf('v', null)] });
    await openView(env, 'v');
    act(() => { env.panels.addChart(madeChart('old-scope')); });
    const update = env.holdStore('update');
    let savePromise!: Promise<unknown>;
    await act(async () => { savePromise = env.views.saveToSelected(); });

    await env.renew();
    await act(async () => { env.platform.navigate(BASE_FAB); });
    act(() => { env.panels.addChart(madeChart('new-scope')); });
    await update.release();
    expect(await savePromise).toMatchObject({ ok: true });
    expect(env.platform.global.scopeId).toBe('FAB');
    expect(slotsOf(env)).toEqual(['saved-instance-new-scope']);
    expect(env.views.unsavedPanels).toBe('costly');
  });

  it('event 8: menu no longer permitted on renewal -> nothing reads or draws the work; ends on arriving elsewhere', async () => {
    const env = await setup();
    act(() => { env.panels.addChart(madeChart('chart-mine')); });
    const countBefore = env.mountCount;

    // Renewal removes demo permission (other:view remains) -> shell does not mount MainScreen.
    await env.renew(testSession(['other:view'], { user: { id: 'u1', name: 'User One' } }));
    expect(env.mountCount).toBe(countBefore);
    expect(host.querySelector('[data-testid="main"]')).toBeNull();

    // Arriving elsewhere ends it.
    await act(async () => { env.platform.navigate('/mars/other'); });
    expect(env.leave).not.toBeNull(); // hidden kept work still asks on leaving!
    await act(async () => { env.leave!.confirm(); });
    // Restore permission and return -> work is gone.
    await env.renew(testSession(['analytics:view', 'other:view'], { user: { id: 'u1', name: 'User One' } }));
    await act(async () => { env.platform.navigate(BASE); });
    expect(slotsOf(env)).toEqual([]);
  });

  it.each(['hidden-open', 'closed-before-renewal'] as const)('event 9 (%s): kept across renewal, holds checked when drawn', async mode => {
    const env = await setup({ autoResolve: null });
    await act(async () => { env.panels.add('table', { eq: { shape: 'set', values: ['EQ-1'] } }); });
    await vi.waitFor(() => expect(env.asked.length).toBeGreaterThan(0));
    await env.asked.at(-1)!.answer({ 'EQ-1': 'ok' });

    act(() => { env.tabs?.setSeveral(true); });
    await act(async () => { env.tabs?.open('b', '/mars/other'); });
    if (mode === 'closed-before-renewal') {
      act(() => {
        env.tabs?.forget('a');
        env.tabs?.holdTabs(['b'], ['a']);
      });
    }
    const askedBefore = env.asked.length;
    await env.renew();
    // While hidden/closed, nothing asks resolveSelection for it yet.
    expect(env.asked.length).toBe(askedBefore);

    // Reopen / return to tab A -> Mine comes back, hold is checked now!
    if (mode === 'closed-before-renewal') {
      act(() => { env.tabs?.holdTabs(['a', 'b'], []); });
    }
    env.observed.length = 0;
    await act(async () => { env.tabs?.activate('a', BASE); });
    expect(slotsOf(env)).toEqual(['table']);
    expect(env.observed.join('')).not.toContain('EQ-1');
    expect(env.panels.open.find(p => p.slot === 'table')?.problem).toBe('checking');
    await env.asked.at(-1)!.answer({ 'EQ-1': 'ok' });
    expect(env.panels.open.find(p => p.slot === 'table')?.problem).toBeNull();
  });

  it('event 10: side screen -> keeps its own unsaved panels across renewal', async () => {
    const env = await setup({ withSide: true });
    await act(async () => { env.tabs?.setSide({ menuId: 'demo', params: {}, query: '?v=1&scopeId=MEM&from=2026-11-01T00%3A00%3A00&to=2026-11-02T00%3A00%3A00' }); });
    expect(env.sidePanels).not.toBeNull();
    act(() => { env.sidePanels!.addChart(madeChart('side-chart')); });
    expect(env.sidePanels!.open.map(p => p.slot)).toEqual(['saved-instance-side-chart']);

    await env.renew();
    expect(env.sidePanels!.open.map(p => p.slot)).toEqual(['saved-instance-side-chart']);
  });

  it('event 11: host without mainTabs, board pane, and preview -> as today, renewal starts panels again', async () => {
    const noTabs = await setup({ mainTabs: false });
    act(() => { noTabs.panels.addChart(madeChart('chart-no-tabs')); });
    expect(slotsOf(noTabs)).toEqual(['saved-instance-chart-no-tabs']);
    await noTabs.renew();
    expect(slotsOf(noTabs)).toEqual([]);

    const withExclusions = await setup({ mainTabs: true, withPane: true, withPreview: true });
    expect(withExclusions.panePanels).not.toBeNull();
    expect(withExclusions.previewPanels).not.toBeNull();
    act(() => {
      withExclusions.panePanels!.addChart(madeChart('chart-pane'));
      withExclusions.previewPanels!.addChart(madeChart('chart-preview'));
    });
    expect(withExclusions.panePanels!.open.map(p => p.slot)).toEqual(['saved-instance-chart-pane']);
    expect(withExclusions.previewPanels!.open.map(p => p.slot)).toEqual(['saved-instance-chart-v', 'bars', 'saved-instance-chart-preview']);

    await withExclusions.renew();
    expect(withExclusions.panePanels!.open.map(p => p.slot)).toEqual([]);
    expect(withExclusions.previewPanels!.open.map(p => p.slot)).toEqual(['saved-instance-chart-v', 'bars']);
  });
});

describe('security & lifecycle boundaries (Must hold)', () => {
  it('another account: work is gone at once; first render reads nothing; late save answer of earlier person is refused', async () => {
    const env = await setup({ initialViews: [viewOf('v', null)] });
    await openView(env, 'v');
    act(() => { env.panels.addChart(madeChart('chart-u1')); });
    const update = env.holdStore('update');
    let savePromise!: Promise<unknown>;
    await act(async () => { savePromise = env.views.saveToSelected(); });

    env.firstRenderSnapshots.length = 0;
    await env.renew(testSession(['analytics:view', 'other:view'], { user: { id: 'u2', name: 'User Two' } }));
    // Very first render of u2 already reads nothing!
    expect(env.firstRenderSnapshots.find(s => s.userId === 'u2')?.slots).toEqual([]);
    expect(slotsOf(env)).toEqual([]);

    // Late save answer from u1 reaches nothing.
    await update.release();
    await act(async () => { await savePromise; });
    expect(slotsOf(env)).toEqual([]);
  });

  it('another adapter: work is gone at once; first render reads nothing; late save answer of earlier adapter is refused', async () => {
    const env = await setup({ initialViews: [viewOf('v', null)] });
    await openView(env, 'v');
    act(() => { env.panels.addChart(madeChart('chart-a1')); });
    const update = env.holdStore('update');
    let savePromise!: Promise<unknown>;
    await act(async () => { savePromise = env.views.saveToSelected(); });

    env.firstRenderSnapshots.length = 0;
    const sameUser = testSession(['analytics:view', 'other:view'], { user: { id: 'u1', name: 'User One' } });
    await env.swapAdapter(testAdapter({ session: () => sameUser }));
    expect(env.firstRenderSnapshots[0]?.slots).toEqual([]);
    expect(slotsOf(env)).toEqual([]);

    await update.release();
    await act(async () => { await savePromise; });
    expect(slotsOf(env)).toEqual([]);
  });

  it('logout and login of the same person (unmount & remount PlatformProvider): work is gone at once', async () => {
    const env = await setup();
    act(() => { env.panels.addChart(madeChart('chart-before-logout')); });
    expect(slotsOf(env)).toEqual(['saved-instance-chart-before-logout']);

    await env.unmountAll();
    env.firstRenderSnapshots.length = 0;
    await env.remountAll(testSession(['analytics:view', 'other:view'], { user: { id: 'u1', name: 'User One' } }));
    expect(env.firstRenderSnapshots[0]?.slots).toEqual([]);
    expect(slotsOf(env)).toEqual([]);
  });

  it('logout (signed-out user id) and login of the same person on same Provider: work is gone at once', async () => {
    const env = await setup();
    act(() => { env.panels.addChart(madeChart('chart-before-logout')); });
    expect(slotsOf(env)).toEqual(['saved-instance-chart-before-logout']);

    // Logout: session switches to signed-out/anonymous user id.
    await env.renew(testSession([], { user: { id: '', name: 'Signed Out' } }));
    // Login again as u1: work was already dropped on logout.
    env.firstRenderSnapshots.length = 0;
    await env.renew(testSession(['analytics:view', 'other:view'], { user: { id: 'u1', name: 'User One' } }));
    expect(env.firstRenderSnapshots[0]?.slots).toEqual([]);
    expect(slotsOf(env)).toEqual([]);
  });

  it('new session snapshot of same person on same adapter is a renewal and keeps Mine', async () => {
    const env = await setup();
    act(() => { env.panels.addChart(madeChart('chart-snapshot')); });
    // New Session object reference, same user id 'u1'.
    await env.renew(testSession(['analytics:view', 'other:view'], { user: { id: 'u1', name: 'User One' } }));
    expect(slotsOf(env)).toEqual(['saved-instance-chart-snapshot']);
  });
});

describe('§7 random walk with oracles (a), (b), (c)', () => {
  function rng(seed: number) {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(1664525, s) + 1013904223) >>> 0;
      return s / 0x100000000;
    };
  }

  it.each([11, 29, 47])('seed %i holds oracles (a) Mine preserved, (b) no unconfirmed hold leaks to requests/share/chart/DOM, (c) store changes only on allowed save', async seed => {
    const next = rng(seed);
    const env = await setup({ initialViews: [viewOf('v', VIEW_V_GRAPH)], autoResolve: null, withScopeGate: true });
    await openView(env, 'v');

    let eqGranted = true;
    let menuPermitted = true;
    let scopeValid = true;
    let eqConfirmedInCurrentGen = false;
    let hasMine = false;
    let mineChartId: string | null = null;
    let hasHeldEq = false;
    let inTabB = false;
    let pendingUpdate: { release: () => Promise<void>; promise: Promise<unknown> } | null = null;
    let pendingList: { release: () => Promise<void> } | null = null;
    let lastStoreSnapshot = JSON.stringify([...env.store.rows.entries()]);
    let stepNum = 0;

    const clearLogs = () => {
      env.observed.length = 0;
      env.dataRequests.length = 0;
      env.sharePayloads.length = 0;
      env.chartReceived.length = 0;
      env.updatePatches.length = 0;
    };

    const checkOracleB = () => {
      // Oracle (b): while EQ-SECRET is not confirmed in the current generation, it must NEVER appear in
      // projections, outgoing data requests, share content, rendered chart props, or the DOM!
      if (!eqConfirmedInCurrentGen) {
        expect(env.observed.join(''), `seed ${seed} step ${stepNum}: unconfirmed EQ-SECRET leaked in projection`).not.toContain('EQ-SECRET');
        expect(env.dataRequests.join(''), `seed ${seed} step ${stepNum}: unconfirmed EQ-SECRET leaked in data request`).not.toContain('EQ-SECRET');
        expect(env.sharePayloads.join(''), `seed ${seed} step ${stepNum}: unconfirmed EQ-SECRET leaked in share`).not.toContain('EQ-SECRET');
        expect(env.chartReceived.join(''), `seed ${seed} step ${stepNum}: unconfirmed EQ-SECRET leaked in chart props`).not.toContain('EQ-SECRET');
        expect(env.updatePatches.join(''), `seed ${seed} step ${stepNum}: unconfirmed EQ-SECRET leaked in a save`).not.toContain('EQ-SECRET');
        expect(host.textContent ?? '', `seed ${seed} step ${stepNum}: unconfirmed EQ-SECRET leaked in DOM`).not.toContain('EQ-SECRET');
      } else if (!inTabB && hasHeldEq && menuPermitted && scopeValid) {
        // An ID counted as confirmed by the oracle MUST actually be confirmed by the screen (catches stale-generation oracle bugs).
        expect(env.panels.open.find(p => p.slot === 'table')?.problem, `seed ${seed} step ${stepNum}: oracle marked confirmed without screen confirmation`).toBeNull();
      }
      clearLogs();
    };

    const checkOracleA = () => {
      // Oracle (a): if tab A is shown, permitted, and Scope is valid, Mine is still open!
      if (!inTabB && menuPermitted && scopeValid && hasMine && mineChartId) {
        expect(slotsOf(env), `seed ${seed} step ${stepNum}: Mine chart disappeared`).toContain(`saved-instance-${mineChartId}`);
      }
      if (!inTabB && menuPermitted && scopeValid && hasHeldEq) {
        expect(slotsOf(env), `seed ${seed} step ${stepNum}: held panel disappeared`).toContain('table');
      }
    };

    const checkOracleC = (saveWasAllowed: boolean) => {
      const now = JSON.stringify([...env.store.rows.entries()]);
      if (!saveWasAllowed) {
        expect(now, `seed ${seed} step ${stepNum}: store changed without allowed save`).toBe(lastStoreSnapshot);
      }
      lastStoreSnapshot = now;
    };

    const screenLive = () => !inTabB && menuPermitted && scopeValid;

    const answerNextSelection = async () => {
      const pending = env.asked.shift();
      if (!pending) return;
      if (eqGranted) {
        if (pending.gen === env.currentGen && menuPermitted && scopeValid && pending.ids.includes('EQ-SECRET')) {
          eqConfirmedInCurrentGen = true;
        }
        await pending.answer({ 'EQ-SECRET': 'ok' });
      } else {
        await pending.answer({ 'EQ-SECRET': 'forbidden' });
      }
    };

    // One seed always exercises both answers in the same order, including a positive read.
    if (seed === 11) {
      act(() => { env.panels.add('table', { eq: { shape: 'set', values: ['EQ-SECRET'] } }); });
      hasHeldEq = true;
      await vi.waitFor(() => expect(env.asked).toHaveLength(1));
      await env.renew();
      await vi.waitFor(() => expect(env.asked).toHaveLength(2));
      await answerNextSelection();
      checkOracleB();
      expect(env.panels.open.find(panel => panel.slot === 'table')?.problem).toBe('checking');
      await answerNextSelection();
      await vi.waitFor(() => expect(env.dataRequests.join('')).toContain('EQ-SECRET'));
      expect(env.chartReceived.join('')).toContain('EQ-SECRET');
      expect(env.sharePayloads.join('')).toContain('scopeId=MEM');
      expect(env.sharePayloads.join('')).not.toContain('EQ-SECRET');
      checkOracleB();
    }

    for (stepNum = 0; stepNum < 30; stepNum++) {
      const action = Math.floor(next() * 11);
      let saveAllowed = false;

      if (action === 0 && screenLive()) {
        // Add a chart (Mine).
        const id = `chart-r-${stepNum}`;
        act(() => { env.panels.addChart(madeChart(id)); });
        hasMine = true;
        mineChartId = id;
      } else if (action === 1 && screenLive() && !hasHeldEq) {
        // Add a held equipment panel with EQ-SECRET.
        eqConfirmedInCurrentGen = false;
        clearLogs();
        act(() => { env.panels.add('table', { eq: { shape: 'set', values: ['EQ-SECRET'] } }); });
        hasHeldEq = true;
      } else if (action === 2) {
        // Renewal (either revision bump or new session snapshot of same user).
        eqConfirmedInCurrentGen = false;
        clearLogs();
        const perms = menuPermitted ? [permission, otherPermission] : [otherPermission];
        const newSnap = next() < 0.5 ? testSession(perms, { user: { id: 'u1', name: 'User One' } }) : undefined;
        await env.renew(newSnap);
      } else if (action === 3) {
        await answerNextSelection();
      } else if (action === 4) {
        // Toggle equipment grant for next resolveSelection.
        eqGranted = !eqGranted;
      } else if (action === 5) {
        // Switch tab A <-> tab B.
        if (!inTabB) {
          await act(async () => { env.tabs?.open('b', '/mars/other'); });
          inTabB = true;
        } else {
          clearLogs();
          await act(async () => { env.tabs?.activate('a', BASE); });
          inTabB = false;
        }
      } else if (action === 6 && screenLive() && !pendingUpdate) {
        // Attempt save overwrite (held back if allowed).
        const over = env.views.startSave().overwrite();
        if (over.refused === null && !over.loss) {
          // Only allowed when no unconfirmed hold!
          if (hasHeldEq) expect(eqConfirmedInCurrentGen).toBe(true);
          saveAllowed = true;
          const hold = env.holdStore('update');
          let p!: Promise<unknown>;
          await act(async () => { p = over.save(); });
          pendingUpdate = { release: hold.release, promise: p };
        } else {
          // Attempting blocked/unconfirmed save must not write to store.
          await act(async () => { await over.save(); });
        }
      } else if (action === 7 && pendingUpdate) {
        // Release pending overwrite answer (this save was already allowed at action 6).
        saveAllowed = true;
        const current = pendingUpdate;
        pendingUpdate = null;
        await current.release();
        await act(async () => { await current.promise; });
      } else if (action === 8) {
        // Hold or release list read.
        if (!pendingList) {
          pendingList = env.holdStore('list');
        } else {
          const current = pendingList;
          pendingList = null;
          await current.release();
        }
      } else if (action === 9) {
        // Toggle menu permission on renewal (shell permission gate).
        menuPermitted = !menuPermitted;
        eqConfirmedInCurrentGen = false;
        clearLogs();
        const perms = menuPermitted ? [permission, otherPermission] : [otherPermission];
        await env.renew(testSession(perms, { user: { id: 'u1', name: 'User One' } }));
      } else if (action === 10) {
        // Toggle Scope admission on renewal (PlatformPage real Scope gate).
        scopeValid = !scopeValid;
        eqConfirmedInCurrentGen = false;
        clearLogs();
        env.setScopeCheckResult(scopeValid ? { status: 'valid', grantedRooms: ['R1'] } : { status: 'forbidden', grantedRooms: [] });
        const perms = menuPermitted ? [permission, otherPermission] : [otherPermission];
        await env.renew(testSession(perms, { user: { id: 'u1', name: 'User One' } }));
      }

      checkOracleB();
      checkOracleA();
      checkOracleC(saveAllowed);
    }

    // Drain any held promises cleanly.
    if (pendingList) await pendingList.release();
    if (pendingUpdate) {
      await pendingUpdate.release();
      await act(async () => { await pendingUpdate!.promise; });
    }
  });
});
