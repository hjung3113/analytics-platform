// @vitest-environment jsdom
// #4493 baseline: what main does today in the Configuration panel workspace. Rows G01, G03, G04 (released one-slot behavior), G07, G11, G12, G13 of W-4493-DESIGN-2 §3.
// G14 (drawer History reopen and body remount identity) is not covered here.
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest';
import { Settings } from 'lucide-react';
import { contextCapabilities, defineEndpoint, groupId, menuPermission, spaceId, type ApiResponse, type GlobalContext } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useMenuQuery, useQueryDraft, type LentPanelProps } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, registerLentPanel, settleQueries, testAdapter, testMenu, testSavedView, testSession, testSpace, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import type { PageFilterField } from '@ap/components';
import { configurationHistoryEndpoint, configurationLendingEndpoint, SAVED_VIEW_SUPPORT, TREE_WINDOW, type ConfigurationLending, type LendingParams, type TreePage, type TreeParams, type TreeRow } from '../../endpoints';
import { manifests } from '../../index';
import Configuration from '../Configuration';
import { OpenHwTimeLink } from '../ConfigurationWorkspace';

const PHOTO_EQUIPMENT = ['PHOTO0103', 'PHOTO0105', 'PHOTO0106', 'PHOTO0107', 'PHOTO0108', 'PHOTO0111', 'PHOTO0114', 'PHOTO0116', 'PHOTO0119', 'PHOTO0120'];
await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());
vi.mock('@ap/components', async original => ({
  ...await original<object>(),
  PageFilterBar: ({ actions }: { fields: readonly PageFilterField[]; actions: ReactNode }) => <div>{actions}</div>,
}));

// cfg-000000 and cfg-000001 link to two different Motions; cfg-000002 links to none.
const linkedMotionForItem = (id: string) => {
  const module = { 'cfg-000000': 'LK1', 'cfg-000001': 'LK2' }[id];
  return module ? { moduleType: 'LK', module, motion: 'Pump' } : null;
};
function windowPage(params: TreeParams, equipment: readonly string[] = PHOTO_EQUIPMENT): TreePage {
  const nodes: TreeRow[] = Array.from({ length: Math.min(TREE_WINDOW, 3 - params.offset) }, (_, local) => {
    const id = `cfg-${String(params.offset + local).padStart(6, '0')}`;
    const item = {
      id, linkedMotion: linkedMotionForItem(id), key: id, module: 'PM1', category: 'Gas', item: 'Pressure',
      filename: 'config.cfg', group: 'PM1 / Gas', coreKnown: true, diff: true, violation: false, missing: false,
      notComparable: false, source: 'synthetic', collectedAt: '2026-11-17T00:00:00Z',
      values: Object.fromEntries(equipment.map(eq => [eq, { value: eq === 'PHOTO0108' ? 125 : 120, state: 'diff' as const }])),
    };
    return { id, item, label: item.item, level: 2, kind: 'leaf', hasChildren: false, expanded: false, differences: 1 };
  });
  return {
    equipment: [...equipment], nodes, offset: params.offset, totalVisible: 3, totalItems: 3,
    expanded: ['fixture-group'], sameColumns: [], firstItem: nodes[0]?.id ?? null,
    counts: { all: 3, review: 3, diff: 3, missing: 0, violation: 0 },
  };
}

const analytics = menuPermission('analytics:view');
const consolePermission = menuPermission('console:access');
const sourceGroup = groupId('hwTime');
const sourceTitle = { ko: 'HW Time', en: 'HW Time' };
const sourceRuns = defineEndpoint<{ equipment: readonly string[] | null; moduleType: unknown; module: unknown; motion: unknown }, string>({
  id: 'hwTime.runs', menuId: 'hw-time', permission: analytics, requiresScope: true,
  paramKeys: { equipment: true, moduleType: true, module: true, motion: true }, kinds: [], mergeTimeDomain: false,
  context: { time: 'apply', selection: 'apply', roomNames: 'apply', line: 'apply', prcGroup: 'apply', condition: 'apply' },
});
const sourcePageKeys = ['moduleType', 'drillModule', 'drillMotion'];
const sourceMenu = testMenu({
  id: 'hw-time', path: '/hw-time', group: sourceGroup, permission: analytics, requiresScope: true,
  context: contextCapabilities(sourceRuns.context), pageKeys: [...sourcePageKeys, 'trendRange'], contextResetKeys: ['trendRange'],
  panels: [{
    id: 'trend', title: sourceTitle, grain: 'dailyStat', endpoints: [sourceRuns], displayInputs: {},
    outputs: [{ key: 'trendRange', action: 'select', selection: { dimension: 'date', shape: 'range' } }],
    queryInputs: { context: ['scopeId', 'time', 'selection', 'roomNames', 'line', 'prcGroup', 'condition'], page: sourcePageKeys.map(key => ({ key, required: true })) },
  }],
});
const assembly = {
  permissions: [analytics], spaces: [testSpace({ homeMenuId: 'configuration' })],
  groups: [
    { id: groupId('configuration'), label: { ko: '설정', en: 'Configuration' }, icon: Settings, space: spaceId('mars') },
    { id: sourceGroup, label: sourceTitle, icon: Settings, space: spaceId('mars') },
  ],
};
const registry = createRegistry({ ...assembly, menus: [...manifests, sourceMenu] });
/** The lending menu exists but the session lacks its extra permission. */
const deniedRegistry = createRegistry({ ...assembly, menus: [...manifests, { ...sourceMenu, additionalPermissions: [consolePermission] }] });
/** No lending menu is registered at all. */
const unregisteredRegistry = createRegistry({
  ...assembly,
  groups: assembly.groups.filter(group => group.id !== sourceGroup),
  menus: [...manifests],
});

function SourceTrend({ inputs, actions }: LentPanelProps) {
  const query = useMenuQuery(sourceRuns, {
    equipment: inputs.context.selection, moduleType: inputs.page.moduleType, module: inputs.page.drillModule, motion: inputs.page.drillMotion,
  });
  return <>{actions}<output data-test-source-result>{query.response?.data}</output></>;
}
function ViewsProbe() { views = useSavedViews(); return null; }
function DraftProbe() { draft = useQueryDraft(); return null; }
let views: SavedViews;
let draft: ReturnType<typeof useQueryDraft>;

const ok = <T,>(data: T): ApiResponse<T> => ({
  outcome: 'ok', data,
  assessments: [{ kind: 'collection', state: 'unknown', reason: 'source_unavailable' }, { kind: 'coverage', state: 'unknown', reason: 'source_unavailable' }],
  trust: null, correlationId: 'configuration-baseline-test',
});
type Request = { endpoint: string; params: unknown; context?: Partial<GlobalContext> };
type Respond = (request: Request, signal?: AbortSignal) => Promise<ApiResponse<unknown> | undefined> | ApiResponse<unknown> | undefined;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom has no geometry: every observed element reports 1200 × 700 so the Stack rows can be measured.
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) { this.callback([{ target, contentRect: { width: 1200, height: 700, top: 0, left: 0, right: 1200, bottom: 700, x: 0, y: 0 } } as ResizeObserverEntry], null as unknown as ResizeObserver); }
    disconnect() {}
    unobserve() {}
  });
  vi.stubGlobal('localStorage', memoryStorage());
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const BASE_URL = '/mars/configuration?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00&status=all';
/** Both units named in the Context so lending has a population, one selected Configuration item. */
const LINKED_URL = `${BASE_URL}&trendItem=cfg-000000`;
async function mountPage(url: string, { respond, registry: withRegistry = registry, savedViews = createFakeSavedViewStore(), probes = true, session = testSession(['analytics:view']), waitForMatrix = true }: {
  respond?: Respond; registry?: typeof registry; savedViews?: ReturnType<typeof createFakeSavedViewStore>; probes?: boolean; session?: ReturnType<typeof testSession>; waitForMatrix?: boolean;
} = {}) {
  registerLentPanel('hw-time/trend', SourceTrend);
  window.history.replaceState(null, '', url);
  const menuQuery = vi.fn(async (request: Request, signal?: AbortSignal): Promise<ApiResponse<unknown>> => {
    const custom = await respond?.(request, signal);
    if (custom !== undefined) return custom as ApiResponse<unknown>;
    if (request.endpoint === configurationLendingEndpoint.id) return ok<ConfigurationLending>({ linkedMotion: linkedMotionForItem((request.params as LendingParams).itemId) });
    if (request.endpoint === sourceRuns.id) return { ...ok(`${(request.params as { module: string }).module} motion`), assessments: [] };
    if (request.endpoint === configurationHistoryEndpoint.id) return { ...ok(null), outcome: 'empty' as const };
    return ok(windowPage(request.params as TreeParams));
  });
  const adapter = testAdapter({ session: () => session, menuQuery });
  await act(async () => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={withRegistry} savedViews={savedViews}>
    <Configuration />{probes && <><ViewsProbe /><DraftProbe /></>}
  </PlatformProvider></I18nProvider>));
  await settleQueries();
  if (waitForMatrix) await vi.waitFor(() => expect(host.querySelector('[data-matrix-viewport]'), host.textContent ?? '').not.toBeNull());
  return menuQuery;
}

const slot = (id: string) => host.querySelector<HTMLElement>(`[data-dock-panel="${id}"]`);
const LIVE = 'hw-time-trend';
const COPY = 'hw-time-trend-comparison';
const cellOf = (id: string) => host.querySelector<HTMLElement>(`[data-matrix-row="${id}"] [data-matrix-column="PHOTO0108"]`)!;
const buttons = () => Array.from(host.querySelectorAll<HTMLButtonElement>('button'));
const workspaceButton = (label: string) => buttons().find(button => (button.getAttribute('aria-label') ?? button.textContent) === label);
async function clickButton(label: string) {
  const button = workspaceButton(label);
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
}
const param = (key: string) => new URLSearchParams(window.location.search).get(key);
const sourceResults = () => [...host.querySelectorAll('[data-test-source-result]')].map(node => node.textContent).sort();
const sourceRequests = (requests: { mock: { calls: unknown[][] } }) => requests.mock.calls.map(([request]) => request as Request).filter(request => request.endpoint === sourceRuns.id);
async function activate(id: string) {
  await act(async () => { cellOf(id).focus(); cellOf(id).dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
}
async function select(id: string) {
  await act(async () => { cellOf(id).focus(); cellOf(id).click(); });
}
async function addHeldTrend() {
  const add = buttons().find(node => node.textContent === '새 패널');
  expect(add).toBeDefined();
  await act(async () => add!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  await act(async () => document.querySelector<HTMLElement>('[role="menuitem"][aria-label="HW Time · 붙잡기"]')!.click());
  await vi.waitFor(() => expect(slot(COPY)).not.toBeNull());
}
const groupStyle = (id: string) => slot(id)?.closest('.dv-groupview')?.getAttribute('style') ?? '';
const groupTop = (id: string) => /--dock-group-top: ([^;]+)/.exec(groupStyle(id))?.[1];
const groupHeight = (id: string) => /--dock-group-height: ([^;]+)/.exec(groupStyle(id))?.[1];
const panelIds = () => [...host.querySelectorAll<HTMLElement>('[data-dock-panel]')].map(node => node.getAttribute('data-dock-panel'));
async function openPanelMenu(id: string) {
  const trigger = await vi.waitFor(() => {
    const found = host.querySelector<HTMLElement>(`[data-dock-group-actions][data-dock-active="${id}"] [data-dock-group-menu]`);
    expect(found).not.toBeNull();
    return found!;
  });
  await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull());
}
const menuItems = () => [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')].map(node => node.textContent ?? '');
async function pickMenuItem(text: string) {
  const item = await vi.waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')].find(node => node.textContent === text);
    expect(found, text).toBeDefined();
    return found!;
  });
  await act(async () => item.click());
}

describe('G01 Configuration workspace constraints', () => {
  it('G01 the matrix is primary in Stack mode; the Configuration trend and the linked HW Time trend share one lower row that fills the rest', async () => {
    await mountPage(LINKED_URL);
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());
    const workspace = host.querySelector('[data-panel-workspace]')!;
    expect(workspace.getAttribute('data-workspace-mode')).toBe('stack');
    expect(workspace.hasAttribute('data-workspace-compact')).toBe(false);
    expect([...host.querySelectorAll('[role="radiogroup"]')].map(node => node.getAttribute('aria-label'))).not.toContain('높이 방식');
    expect([...host.querySelectorAll('[data-workspace-primary]')].map(node => node.getAttribute('data-dock-panel'))).toEqual(['matrix']);
    expect(panelIds()).toEqual(['matrix', 'trend', LIVE]);
    const rowOf = (id: string) => slot(id)!.closest('.dv-groupview')!.parentElement;
    expect(rowOf('trend')).toBe(rowOf(LIVE));
    expect(rowOf('trend')).not.toBe(rowOf('matrix'));
    // Two panels in one Stack row have no single preferred height: the row fills what is left. A lone held copy takes 420 + its 40 px tab strip.
    expect(groupHeight('trend')).toBe('100%');
    expect(groupHeight(LIVE)).toBe('100%');
    expect(host.querySelectorAll('[role="tab"]').length).toBe(3);
  });

  it('G01 the height-mode menu offers both Fit and Stack even with compactBelow set to 0', async () => {
    await mountPage(LINKED_URL);
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());
    const modeMenu = workspaceButton('높이 방식')!;
    expect(modeMenu).toBeDefined();
    await act(async () => { modeMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull());
    expect([...document.querySelectorAll('[role="menu"] [role^="menuitem"]')].map(node => `${node.textContent}:${node.getAttribute('aria-checked')}`)).toEqual(['화면 맞춤:false', '아래로 쌓기:true']);
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  });

  it('G01 a held copy gets its own 460 px row below the two trends; the original slot alone still takes the lower row', async () => {
    await mountPage(LINKED_URL);
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());
    await addHeldTrend();
    expect(panelIds()).toEqual(['matrix', 'trend', LIVE, COPY]);
    expect(slot(COPY)!.closest('.dv-groupview')!.parentElement).not.toBe(slot(LIVE)!.closest('.dv-groupview')!.parentElement);
    expect(groupHeight(COPY)).toBe('460px');
    expect([...host.querySelectorAll('[data-workspace-primary]')].map(node => node.getAttribute('data-dock-panel'))).toEqual(['matrix']);
    await clickButton('추세 닫기');
    expect(panelIds()).toEqual(['matrix', LIVE, COPY]);
    expect(groupTop(LIVE)).not.toBe(groupTop(COPY));
  });
});

describe('G03 Configuration lending gate', () => {
  it('G03 a denied lending menu shows the reason in the Configuration trend and sends no mapping or source read', async () => {
    const requests = await mountPage(LINKED_URL, { registry: deniedRegistry });
    await vi.waitFor(() => expect(host.querySelector('[data-configuration-bottom] [role="status"]')?.textContent).toContain('HW Time 패널을 볼 권한이 없습니다.'));
    expect(slot(LIVE)).toBeNull();
    expect(slot('trend')).not.toBeNull();
    // The mapping read is the Configuration menu's own endpoint and still goes out; the denied HW Time source is never read.
    expect(requests.mock.calls.map(([request]) => (request as Request).endpoint)).toEqual(expect.arrayContaining(['configuration.tree', 'configuration.lending']));
    expect(requests.mock.calls.map(([request]) => (request as Request).endpoint)).not.toContain(sourceRuns.id);
  });

  it('G03 a late mapping for an earlier item never shows its Motion or issues its source read: the linked slot follows the latest selection', async () => {
    const completions = new Map<string, () => void>();
    const requests = await mountPage(LINKED_URL, { respond: async request => {
      if (request.endpoint === configurationLendingEndpoint.id) {
        const { itemId } = request.params as LendingParams;
        return new Promise(resolve => { completions.set(itemId, () => resolve(ok({ linkedMotion: linkedMotionForItem(itemId) }))); });
      }
    } });
    await vi.waitFor(() => expect(completions.has('cfg-000000')).toBe(true));
    await select('cfg-000001');
    expect(param('hwTrendItem')).toBe('cfg-000001');
    await vi.waitFor(() => expect(completions.has('cfg-000001')).toBe(true));
    await act(async () => { completions.get('cfg-000001')!(); });
    await settleQueries();
    await vi.waitFor(() => expect(sourceResults()).toEqual(['LK2 motion']));
    await act(async () => { completions.get('cfg-000000')!(); });
    await settleQueries();
    expect(sourceResults()).toEqual(['LK2 motion']);
    expect(slot(LIVE)?.textContent).not.toContain('LK1');
    expect(sourceRequests(requests).map(request => (request.params as { module: string }).module)).toEqual(['LK2']);
  });

  it('G03 an unregistered lending menu or non-ok target state sends no mapping or source read', async () => {
    const unregisteredRequests = await mountPage(LINKED_URL, { registry: unregisteredRegistry });
    expect(slot(LIVE)).toBeNull();
    expect(unregisteredRequests.mock.calls.map(([request]) => (request as Request).endpoint)).not.toContain(configurationLendingEndpoint.id);
    expect(sourceRequests(unregisteredRequests)).toHaveLength(0);

    act(() => root.unmount());
    root = createRoot(host);
    const blockedRequests = await mountPage(LINKED_URL, {
      waitForMatrix: false,
      respond: async request => {
        if (request.endpoint === 'configuration.tree') {
          return { outcome: 'too_large', data: null, assessments: [], trust: null, correlationId: 'too-large', message: 'fixed_equipment_limit: 22/20' };
        }
      },
    });
    await vi.waitFor(() => expect(slot(LIVE)?.textContent).toContain('최대 20대'));
    expect(blockedRequests.mock.calls.map(([request]) => (request as Request).endpoint)).not.toContain(configurationLendingEndpoint.id);
    expect(sourceRequests(blockedRequests)).toHaveLength(0);
  });

  it('G03 a forbidden or failed mapping read shows the reason and sends no source read', async () => {
    const forbiddenRequests = await mountPage(LINKED_URL, {
      respond: async request => {
        if (request.endpoint === configurationLendingEndpoint.id) {
          return { outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'forbidden' };
        }
      },
    });
    await vi.waitFor(() => expect(host.querySelector('[data-configuration-bottom] [role="status"]')?.textContent).toBeTruthy());
    expect(slot(LIVE)).toBeNull();
    expect(sourceRequests(forbiddenRequests)).toHaveLength(0);
  });
});

describe('G04 Configuration reopen and reveal', () => {
  it('G04 (released one-slot baseline) reopening the same item restores the linked slot while the local trend stays hidden; a passive selection never reopens them', async () => {
    await mountPage(LINKED_URL);
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());
    await openPanelMenu(LIVE);
    expect(menuItems()).toContain('숨기기');
    await pickMenuItem('숨기기');
    await vi.waitFor(() => expect(slot(LIVE)).toBeNull());
    await openPanelMenu('trend');
    await pickMenuItem('숨기기');
    await vi.waitFor(() => expect(slot('trend')).toBeNull());
    expect(panelIds()).toEqual(['matrix']);
    // A passive selection of the same item is not a reopen.
    await select('cfg-000000');
    expect(slot('trend')).toBeNull();
    expect(slot(LIVE)).toBeNull();
    await activate('cfg-000000');
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());
    // Same-item reopen on main restores the linked slot only: its reveal replaces the local one (design G04 names both).
    expect(panelIds()).toEqual(['matrix', LIVE]);
    // Opening another item is a new target and brings the Configuration trend back with it.
    await activate('cfg-000001');
    await vi.waitFor(() => expect(slot('trend')).not.toBeNull());
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());
    expect(panelIds()).toEqual(['matrix', 'trend', LIVE]);
    expect(param('trendItem')).toBe('cfg-000001');
  });

  it('G04 a delayed mapping after passive selection of another item never consumes a stale reveal for the earlier item', async () => {
    const completions = new Map<string, () => void>();
    await mountPage(LINKED_URL, {
      respond: async request => {
        if (request.endpoint === configurationLendingEndpoint.id) {
          const { itemId } = request.params as LendingParams;
          return new Promise(resolve => { completions.set(itemId, () => resolve(ok({ linkedMotion: linkedMotionForItem(itemId) }))); });
        }
      },
    });
    await vi.waitFor(() => expect(completions.has('cfg-000000')).toBe(true));
    await act(async () => { completions.get('cfg-000000')!(); });
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());
    await openPanelMenu(LIVE);
    await pickMenuItem('숨기기');
    await vi.waitFor(() => expect(slot(LIVE)).toBeNull());
    completions.clear();
    // Hide local trend too, then explicitly reopen a fresh item (cfg-000001) while mapping is delayed;
    // a passive selection of cfg-000002 follows to off and resolving the delayed mapping never shows LK2.
    await openPanelMenu('trend');
    await pickMenuItem('숨기기');
    await vi.waitFor(() => expect(slot('trend')).toBeNull());
    await activate('cfg-000001');
    await vi.waitFor(() => expect(completions.has('cfg-000001')).toBe(true));
    await select('cfg-000002');
    expect(param('hwTrendItem')).toBe('off');
    await act(async () => { completions.get('cfg-000001')!(); });
    await settleQueries();
    expect(host.textContent).not.toContain('LK2 motion');
    expect(slot(LIVE)).toBeNull();
  });
});

describe('G07 Configuration follow-selection truth table', () => {
  it('G07 passive selection replaces the linked target, writes off for an unbound item, ignores the same item and neither slot writes when nothing is open', async () => {
    const requests = await mountPage(LINKED_URL);
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());
    const replace = vi.spyOn(window.history, 'replaceState');
    try {
      // Same-item selection writes nothing.
      const beforeSame = replace.mock.calls.length;
      await select('cfg-000000');
      expect(replace.mock.calls.length).toBe(beforeSame);
      await select('cfg-000001');
      expect(param('hwTrendItem')).toBe('cfg-000001');
      await vi.waitFor(() => expect(sourceResults()).toEqual(['LK2 motion']));
      expect(replace.mock.calls.at(-1)?.[2]).toContain('hwTrendItem=cfg-000001');
      await select('cfg-000002');
      expect(param('hwTrendItem')).toBe('off');
      await vi.waitFor(() => expect(slot(LIVE)).toBeNull());
      expect(slot('trend')).not.toBeNull();
      // With the linked slot off no slot follows: a later passive selection, even of a linked item, writes nothing.
      const writes = replace.mock.calls.length;
      const pushes = history.length;
      await select('cfg-000000');
      await select('cfg-000002');
      expect(replace.mock.calls.length).toBe(writes);
      expect(history.length).toBe(pushes);
      expect(param('hwTrendItem')).toBe('off');
      expect(param('trendItem')).toBe('cfg-000000');
      expect(slot(LIVE)).toBeNull();
      expect(sourceRequests(requests).map(request => (request.params as { module: string }).module)).toEqual(['LK1', 'LK2']);
      // Push an explicit history entry with cfg-000001 before navigating back from off so this test never depends on prior tests' history.
      await act(async () => {
        const prev = new URL(window.location.href);
        prev.searchParams.set('hwTrendItem', 'cfg-000001');
        window.history.pushState(null, '', prev);
        const cur = new URL(window.location.href);
        cur.searchParams.set('hwTrendItem', 'off');
        window.history.pushState(null, '', cur);
      });
      await act(async () => { history.back(); });
      await vi.waitFor(() => expect(param('hwTrendItem')).toBe('cfg-000001'));
      await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());
    } finally { replace.mockRestore(); }
  });

  it('G07 with no slot open a passive selection writes nothing and asks no mapping', async () => {
    const requests = await mountPage(BASE_URL);
    await select('cfg-000000');
    expect(param('hwTrendItem')).toBeNull();
    expect(param('trendItem')).toBeNull();
    expect(slot(LIVE)).toBeNull();
    expect(slot('trend')).toBeNull();
    expect(requests.mock.calls.some(([request]) => (request as Request).endpoint === configurationLendingEndpoint.id)).toBe(false);
  });

  it('G07 unregistered lending menu ignores passive selection; comparison-only open writes off for unlinked items and keeps comparison', async () => {
    await mountPage(LINKED_URL, { registry: unregisteredRegistry });
    const replace = vi.spyOn(window.history, 'replaceState');
    const before = replace.mock.calls.length;
    await select('cfg-000001');
    expect(replace.mock.calls.length).toBe(before);
    expect(param('hwTrendItem')).toBeNull();
    replace.mockRestore();

    act(() => root.unmount());
    root = createRoot(host);
    await mountPage(LINKED_URL);
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());
    await addHeldTrend();
    await clickButton('HW Time 추세 닫기');
    await vi.waitFor(() => expect(slot(LIVE)).toBeNull());
    await select('cfg-000002');
    expect(param('hwTrendItem')).toBe('off');
    expect(slot(COPY)).not.toBeNull();
  });
});

describe('G11 Configuration saved graph shapes', () => {
  async function savedGraph() {
    let graph: unknown;
    await act(async () => {
      const saved = await views.saveAs({ name: 'Baseline shape', kind: 'menu-view' });
      expect(saved).toMatchObject({ ok: true });
      if (saved.ok && saved.value.view.kind === 'menu-view') graph = saved.value.view.panels;
    });
    return graph;
  }
  it('G11 the page-derived pair is omitted; the copy alone, the original alone and a graph-opened matrix alone each save their exact v1 graph', async () => {
    const matrixOnlyGraph = { version: 1 as const, instances: [
      { id: 'matrix', source: { kind: 'declared' as const, panel: 'matrix' }, inputs: [], outputs: [] },
    ] };
    const originalOnlyGraph = { version: 1 as const, instances: [
      { id: 'matrix', source: { kind: 'declared' as const, panel: 'matrix' }, inputs: [], outputs: [] },
      { id: LIVE, source: { kind: 'declared' as const, panel: 'hw-time/trend' }, inputs: [], outputs: [] },
    ] };
    const matrixOnly = testSavedView({
      id: 'matrix-only', kind: 'menu-view', menuId: 'configuration', menuSchemaVersion: SAVED_VIEW_SUPPORT.menuSchemaVersion,
      context: { from: '2026-11-16T00:00:00', to: '2026-11-18T00:00:00', selection: ['PHOTO0103', 'PHOTO0108'] }, page: [['trendItem', 'cfg-000000']],
      chartOptions: {}, layout: null, panels: matrixOnlyGraph,
    });
    const originalOnly = testSavedView({
      id: 'original-only', kind: 'menu-view', menuId: 'configuration', menuSchemaVersion: SAVED_VIEW_SUPPORT.menuSchemaVersion,
      context: { from: '2026-11-16T00:00:00', to: '2026-11-18T00:00:00', selection: ['PHOTO0103', 'PHOTO0108'] }, page: [['trendItem', 'cfg-000000']],
      chartOptions: {}, layout: null, panels: originalOnlyGraph,
    });
    assert(matrixOnly.kind === 'menu-view');
    await mountPage(LINKED_URL, { savedViews: createFakeSavedViewStore([matrixOnly, originalOnly]) });
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());
    // Nothing is opened off the page keys, so the saved view carries no graph (null in MenuView).
    expect(await savedGraph()).toBeNull();
    await addHeldTrend();
    await clickButton('HW Time 추세 닫기');
    await vi.waitFor(() => expect(slot(LIVE)).toBeNull());
    // The held copy is graph state the page keys cannot express: matrix (with time output) and copy (with exact held period).
    expect(await savedGraph()).toEqual({
      version: 1,
      instances: [
        { id: 'matrix', source: { kind: 'declared', panel: 'matrix' }, inputs: [], outputs: [
          { key: 'time', dimension: 'wall-clock', shape: 'range' },
        ] },
        { id: COPY, source: { kind: 'declared', panel: 'hw-time/trend' }, inputs: [
          { key: 'time', mode: 'hold', from: 'matrix.time', value: { shape: 'range', from: '2026-11-16T00:00:00', to: '2026-11-18T00:00:00' } },
        ], outputs: [] },
      ],
    });
    await act(async () => { expect(await views.select(matrixOnly.id)).toMatchObject({ ok: true }); });
    await settleQueries();
    await vi.waitFor(() => expect(slot(COPY)).toBeNull());
    expect(slot(LIVE)).toBeNull();
    expect(await savedGraph()).toEqual(matrixOnlyGraph);
    // An original reopened from the page keys is page-derived again: the graph is left out.
    await clickButton('추세 닫기');
    await activate('cfg-000001');
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());
    expect(await savedGraph()).toBeNull();
    // Closing that original beside no copy keeps the page-derived state; with a copy it is the matrix alone.
    await addHeldTrend();
    await clickButton('HW Time 추세 닫기');
    await vi.waitFor(() => expect(slot(LIVE)).toBeNull());
    await clickButton('HW Time 비교 닫기');
    expect(await savedGraph()).toBeNull();
    // A graph that owns the original slot keeps it off the page keys: matrix and original alone.
    await act(async () => { expect(await views.select(originalOnly.id)).toMatchObject({ ok: true }); });
    await settleQueries();
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());
    expect(slot(COPY)).toBeNull();
    expect(await savedGraph()).toEqual(originalOnlyGraph);
    // Switching a held copy to Follow saves matrix and copy with empty inputs.
    await addHeldTrend();
    await clickButton('따라가기로 바꾸기');
    await clickButton('HW Time 추세 닫기');
    await vi.waitFor(() => expect(slot(LIVE)).toBeNull());
    expect(await savedGraph()).toEqual({
      version: 1,
      instances: [
        { id: 'matrix', source: { kind: 'declared', panel: 'matrix' }, inputs: [], outputs: [] },
        { id: COPY, source: { kind: 'declared', panel: 'hw-time/trend' }, inputs: [], outputs: [] },
      ],
    });
  });

  it('G11 a new owner (another Scope or user) resets the slot state: an original closed beside a copy comes back from the page keys', async () => {
    await mountPage(LINKED_URL);
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());
    await addHeldTrend();
    await clickButton('HW Time 추세 닫기');
    await vi.waitFor(() => expect(slot(LIVE)).toBeNull());
    expect(slot(COPY)).not.toBeNull();
    expect(param('hwTrendItem')).toBe('cfg-000000');
    await act(async () => {
      const url = new URL(window.location.href);
      url.searchParams.set('scopeId', 'MEM2');
      window.history.pushState(null, '', url);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await settleQueries();
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());
    expect(param('hwTrendItem')).toBe('cfg-000000');

    // Switching user identity also resets the closed original back to page-derived state.
    await addHeldTrend();
    await clickButton('HW Time 추세 닫기');
    await vi.waitFor(() => expect(slot(LIVE)).toBeNull());
    const otherUser = { ...testSession(['analytics:view']), user: { ...testSession(['analytics:view']).user, id: 'other-user' } };
    const adapter = testAdapter({
      session: () => otherUser,
      menuQuery: async request => {
        if (request.endpoint === configurationLendingEndpoint.id) return ok<ConfigurationLending>({ linkedMotion: linkedMotionForItem((request.params as LendingParams).itemId) });
        if (request.endpoint === sourceRuns.id) return { ...ok(`${(request.params as { module: string }).module} motion`), assessments: [] };
        if (request.endpoint === configurationHistoryEndpoint.id) return { ...ok(null), outcome: 'empty' as const };
        return ok(windowPage(request.params as TreeParams));
      },
    });
    await act(async () => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={createFakeSavedViewStore()}>
      <Configuration /><ViewsProbe /><DraftProbe />
    </PlatformProvider></I18nProvider>));
    await settleQueries();
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());
    expect(slot(COPY)).toBeNull();
  });
});

describe('G12 Configuration affordances', () => {
  it('G12 the recipe command is offered for the matrix and the Configuration trend only, never for the two HW Time slots, and flips back and forth', async () => {
    await mountPage(LINKED_URL);
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());
    await addHeldTrend();
    for (const [id, offered] of [['matrix', true], ['trend', true], [LIVE, false], [COPY, false]] as const) {
      await openPanelMenu(id);
      const items = menuItems();
      expect(items.some(text => text.includes('이 패널 만든 방법')), id).toBe(offered);
      if (offered) {
        await pickMenuItem(items.find(text => text.includes('이 패널 만든 방법'))!);
        await vi.waitFor(() => expect(slot(id)?.querySelector('section[aria-label="이 패널 만든 방법"]')).not.toBeNull());
        const back = [...slot(id)!.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('앞면으로'));
        expect(back, id).toBeDefined();
        await act(async () => back!.click());
        await vi.waitFor(() => expect(slot(id)?.querySelector('section[aria-label="이 패널 만든 방법"]')).toBeNull());
      } else {
        await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
        await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
      }
    }
  });

  it('G12 the destination is a real link when permitted, a disabled button with a reason when refused, and nothing when the lending menu is not registered', async () => {
    await mountPage(LINKED_URL);
    await vi.waitFor(() => expect(slot(LIVE)?.querySelector('a')).not.toBeNull());
    const link = slot(LIVE)!.querySelector<HTMLAnchorElement>('a')!;
    expect(link.textContent).toBe('HW Time에서 열기');
    expect(new URL(link.href).pathname).toBe('/mars/hw-time');
    await act(async () => root.render(<I18nProvider><OpenHwTimeLink link={{ kind: 'link', href: '/mars/hw-time', allowed: false, droppedPageKeys: [] }} /></I18nProvider>));
    const disabled = host.querySelector<HTMLButtonElement>('button')!;
    expect(disabled.disabled).toBe(true);
    expect(disabled.getAttribute('aria-description')).toBe('HW Time 메뉴를 열 권한이 없습니다.');
    await act(async () => root.render(<I18nProvider><OpenHwTimeLink link={{ kind: 'none', href: null, allowed: false, droppedPageKeys: [] }} /></I18nProvider>));
    expect(host.children).toHaveLength(0);
  });
});

describe('G13 Configuration slot states', () => {
  it('G13 a too-large population keeps the original slot closeable with its reason while the held copy keeps the same reason without spinning', async () => {
    // Held-slot Retry click behavior is covered by Configuration.lifecycle.test.tsx:2238.
    let block = false;
    const oneUnitPage = { equipment: ['PHOTO0103'], nodes: [], offset: 0, totalVisible: 0, totalItems: 0, expanded: ['collapsed'], sameColumns: [], firstItem: null, counts: { all: 0, review: 0, diff: 0, missing: 0, violation: 0 } };
    const tooLarge: ApiResponse<unknown> = { outcome: 'too_large', data: null, assessments: [], trust: null, correlationId: 'too-large', message: 'fixed_equipment_limit: 22/20' };
    await mountPage(LINKED_URL, { respond: async request => {
      if (request.endpoint === 'configuration.tree') return block ? tooLarge : ok(windowPage(request.params as TreeParams));
      if (request.endpoint === 'configuration.pivot' && block) return ok(oneUnitPage);
    } });
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());
    await addHeldTrend();
    await vi.waitFor(() => expect(sourceResults()).toEqual([expect.stringContaining('LK1 motion'), expect.stringContaining('LK1 motion')]));
    block = true;
    await act(async () => { draft.setDraftGlobal({ selection: null, roomNames: ['PHOTO', 'ETCH'] }); });
    await act(async () => { draft.apply(); });
    await settleQueries();
    await vi.waitFor(() => {
      expect(slot(LIVE)?.textContent).toContain('최대 20대');
      expect(slot(COPY)?.textContent).toContain('최대 20대');
    });
    expect(host.querySelectorAll('[aria-busy="true"]')).toHaveLength(0);
    const close = workspaceButton('HW Time 추세 닫기')!;
    expect(close.disabled).toBe(false);
    expect(slot(COPY)?.querySelector('[data-outcome-retry]')).toBeNull();
    await clickButton('HW Time 추세 닫기');
    await vi.waitFor(() => expect(slot(LIVE)).toBeNull());
    expect(slot(COPY)).not.toBeNull();
  });

  it('G13 pending and refused target states omit the original slot; unreadable held copy shows reason and makes no source read', async () => {
    const badCopy = testSavedView({
      id: 'bad-copy', kind: 'menu-view', menuId: 'configuration', menuSchemaVersion: SAVED_VIEW_SUPPORT.menuSchemaVersion,
      context: { from: '2026-11-16T00:00:00', to: '2026-11-18T00:00:00', selection: ['PHOTO0103', 'PHOTO0108'] }, page: [['trendItem', 'cfg-000000']],
      chartOptions: {}, layout: null, panels: { version: 1, instances: [
        { id: 'matrix', source: { kind: 'declared', panel: 'matrix' }, inputs: [], outputs: [] },
        { id: COPY, source: { kind: 'declared', panel: 'wrong-source' }, inputs: [], outputs: [] },
      ] },
    });
    const requests = await mountPage(LINKED_URL, { savedViews: createFakeSavedViewStore([badCopy]) });
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());
    // Capture source-read count before opening badCopy so any read issued during Open is caught.
    const callsBefore = sourceRequests(requests).length;
    await act(async () => { expect(await views.select(badCopy.id)).toMatchObject({ ok: true }); });
    await settleQueries();
    await vi.waitFor(() => expect(slot(COPY)).not.toBeNull());
    expect(slot(COPY)?.textContent).toContain('붙잡은 기간을 열 수 없습니다.');
    // badCopy omits the original slot from its saved graph, so selecting it closes LIVE.
    expect(slot(LIVE)).toBeNull();
    expect(sourceRequests(requests).length).toBe(callsBefore);

    act(() => root.unmount());
    root = createRoot(host);
    let resolveTree: (() => void) | undefined;
    await mountPage(LINKED_URL, {
      respond: async request => {
        if (request.endpoint === 'configuration.tree' && resolveTree === undefined) {
          return ok(windowPage(request.params as TreeParams));
        }
        if (request.endpoint === 'configuration.tree') {
          return new Promise(resolve => { resolveTree = () => resolve(ok(windowPage(request.params as TreeParams))); });
        }
      },
    });
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());
    resolveTree = () => {};
    await act(async () => { draft.setDraftGlobal({ selection: null, roomNames: ['PHOTO', 'ETCH'] }); });
    await act(async () => { draft.apply(); });
    await vi.waitFor(() => expect(slot(LIVE)).toBeNull());
  });
});
