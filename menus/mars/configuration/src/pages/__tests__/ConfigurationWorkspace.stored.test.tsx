// @vitest-environment jsdom
// What Configuration stores, against bytes the release before #4493 wrote: the placement of its panels and the graph in a saved view.
import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Settings } from 'lucide-react';
import { contextCapabilities, defineEndpoint, groupId, menuPermission, spaceId, type ApiResponse, type GlobalContext } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useMenuQuery, usePlatform, useUnsavedGuard, type LentPanelProps } from '@ap/kernel';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { createFakeSavedViewStore, memoryStorage, registerLentPanel, settleQueries, testAdapter, testMenu, testSavedView, testSession, testViewCapabilities, testSpace, useLeaveRequest, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import type { PageFilterField } from '@ap/components';
import { configurationHistoryEndpoint, configurationLendingEndpoint, type ConfigurationLending, type LendingParams, type TreePage, type TreeParams, type TreeRow } from '../../endpoints';
import { manifests } from '../../index';
import Configuration from '../Configuration';

const PHOTO_EQUIPMENT = ['PHOTO0103', 'PHOTO0105', 'PHOTO0106', 'PHOTO0107', 'PHOTO0108', 'PHOTO0111', 'PHOTO0114', 'PHOTO0116', 'PHOTO0119', 'PHOTO0120'];
await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());
vi.mock('@ap/components', async original => ({
  ...await original<object>(),
  PageFilterBar: ({ actions }: { fields: readonly PageFilterField[]; actions: ReactNode }) => <div>{actions}</div>,
}));

const linkedMotionForItem = (id: string) => {
  const module = { 'cfg-000000': 'LK1', 'cfg-000001': 'LK2' }[id];
  return module ? { moduleType: 'LK', module, motion: 'Pump' } : null;
};

function windowPage(params: TreeParams, equipment: readonly string[] = PHOTO_EQUIPMENT): TreePage {
  const nodes: TreeRow[] = Array.from({ length: Math.min(200, 3 - params.offset) }, (_, local) => {
    const id = `cfg-${String(params.offset + local).padStart(6, '0')}`;
    const item = {
      id, linkedMotion: linkedMotionForItem(id), key: id, module: 'PM1', category: 'Gas', item: `Item ${id}`,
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
const registry = createRegistry({
  permissions: [analytics], spaces: [testSpace({ homeMenuId: 'configuration' })],
  groups: [
    { id: groupId('configuration'), label: { ko: '설정', en: 'Configuration' }, icon: Settings, space: spaceId('mars') },
    { id: sourceGroup, label: sourceTitle, icon: Settings, space: spaceId('mars') },
  ],
  menus: [...manifests, sourceMenu],
});

function SourceTrend({ inputs, actions }: LentPanelProps) {
  const query = useMenuQuery(sourceRuns, {
    equipment: inputs.context.selection, moduleType: inputs.page.moduleType, module: inputs.page.drillModule, motion: inputs.page.drillMotion,
  });
  return <>{actions}<output data-test-source-result>{query.response?.data}</output></>;
}

let views: SavedViews;
let leaveRequest: ReturnType<typeof useLeaveRequest> = null;
let setDirty: (dirty: boolean) => void = () => {};
let platformApi: ReturnType<typeof usePlatform>;
function Probes() {
  views = useSavedViews();
  platformApi = usePlatform();
  leaveRequest = useLeaveRequest();
  const [dirty, update] = useState(false);
  setDirty = update;
  useUnsavedGuard(dirty, { leaves: 'address' });
  return null;
}
function SlotHost() {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} data-test-slot />;
}

const ok = <T,>(data: T): ApiResponse<T> => ({
  outcome: 'ok', data,
  assessments: [{ kind: 'collection', state: 'unknown', reason: 'source_unavailable' }, { kind: 'coverage', state: 'unknown', reason: 'source_unavailable' }],
  trust: null, correlationId: 'configuration-linked-test',
});

type Request = { endpoint: string; params: unknown; context?: Partial<GlobalContext> };
type Respond = (request: Request) => Promise<ApiResponse<unknown> | undefined> | ApiResponse<unknown> | undefined;

let host: HTMLDivElement;
let root: Root;
let storage: ReturnType<typeof memoryStorage>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) { this.callback([{ target, contentRect: { width: 1200, height: 700, top: 0, left: 0, right: 1200, bottom: 700, x: 0, y: 0 } } as ResizeObserverEntry], null as unknown as ResizeObserver); }
    disconnect() {}
    unobserve() {}
  });
  storage = memoryStorage();
  vi.stubGlobal('localStorage', storage);
  leaveRequest = null;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const BASE_URL = '/mars/configuration?v=1&scopeId=MEM&from=2026-11-16T00%3A00%3A00&to=2026-11-18T00%3A00%3A00&roomNames=PHOTO&status=all';
const LINKED_URL = `${BASE_URL}&trendItem=cfg-000000`;
const PREF_KEY = 'platform:workspace:preference:v2:["u1","configuration","configuration-analysis"]';
const LIVE = 'hw-time-trend';
const COPY = 'hw-time-trend-comparison';

async function mountPage(url: string, { respond, savedViews = createFakeSavedViewStore() }: {
  respond?: Respond;
  savedViews?: ReturnType<typeof createFakeSavedViewStore>;
} = {}) {
  registerLentPanel('hw-time/trend', SourceTrend);
  window.history.replaceState(null, '', url);
  const menuQuery = vi.fn(async (request: Request): Promise<ApiResponse<unknown>> => {
    const custom = await respond?.(request);
    if (custom !== undefined) return custom;
    if (request.endpoint === configurationLendingEndpoint.id) return ok<ConfigurationLending>({ linkedMotion: linkedMotionForItem((request.params as LendingParams).itemId) });
    if (request.endpoint === sourceRuns.id) return { ...ok(`${(request.params as { module: string }).module} motion`), assessments: [] };
    if (request.endpoint === configurationHistoryEndpoint.id) return { ...ok(null), outcome: 'empty' as const };
    if (request.endpoint === 'configuration.detail') {
      const { focus } = request.params as { focus?: string };
      return ok(windowPage({ ...(request.params as TreeParams), offset: Number(focus!.slice(4)) }).nodes[0]!.item);
    }
    return ok(windowPage(request.params as TreeParams));
  });
  const session = testSession(['analytics:view']);
  const adapter = testAdapter({ session: () => session, menuQuery });
  await act(async () => root.render(
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry} savedViews={savedViews}>
        <DetailPanelSlotProvider>
          <Configuration />
          <SlotHost />
          <Probes />
        </DetailPanelSlotProvider>
      </PlatformProvider>
    </I18nProvider>,
  ));
  await settleQueries();
  await vi.waitFor(() => expect(host.querySelector('[data-matrix-viewport]'), host.textContent ?? '').not.toBeNull());
  return menuQuery;
}

const slot = (id: string) => host.querySelector<HTMLElement>(`[data-dock-panel="${id}"]`);
const cellOf = (id: string) => host.querySelector<HTMLElement>(`[data-matrix-row="${id}"] [data-matrix-column="PHOTO0108"]`)!;
const buttons = () => Array.from(host.querySelectorAll<HTMLButtonElement>('button'));
const workspaceButton = (label: string) => buttons().find(button => (button.getAttribute('aria-label') ?? button.textContent) === label);
async function activate(id: string) {
  await act(async () => { cellOf(id).focus(); cellOf(id).dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
}
async function addHeldTrend() {
  const add = buttons().find(node => node.textContent === '새 패널');
  expect(add).toBeDefined();
  await act(async () => add!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  await act(async () => document.querySelector<HTMLElement>('[role="menuitem"][aria-label="HW Time · 선택 유지"]')!.click());
  await vi.waitFor(() => expect(slot(COPY)).not.toBeNull());
}
async function openPanelMenu(id: string) {
  const trigger = await vi.waitFor(() => {
    const found = host.querySelector<HTMLElement>(`[data-dock-group-actions][data-dock-active="${id}"] [data-dock-group-menu]`);
    expect(found).not.toBeNull();
    return found!;
  });
  await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull());
}
async function pickMenuItem(text: string) {
  const item = await vi.waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')].find(node => node.textContent === text);
    expect(found, text).toBeDefined();
    return found!;
  });
  await act(async () => item.click());
}



// ---- written by the release before #4493

const MATRIX_TIME = '{"id":"matrix","source":{"kind":"declared","panel":"matrix"},"inputs":[],"outputs":[{"key":"time","dimension":"wall-clock","shape":"range"}]}';
const MATRIX_BARE = '{"id":"matrix","source":{"kind":"declared","panel":"matrix"},"inputs":[],"outputs":[]}';
const FOLLOWING = (id: string) => `{"id":"${id}","source":{"kind":"declared","panel":"hw-time/trend"},"inputs":[],"outputs":[]}`;
const HELD_COPY = '{"id":"hw-time-trend-comparison","source":{"kind":"declared","panel":"hw-time/trend"},"inputs":[{"key":"time","from":"matrix.time","mode":"hold","value":{"shape":"range","from":"2026-11-16T00:00:00","to":"2026-11-18T00:00:00"}}],"outputs":[]}';
const graph = (...instances: string[]) => `{"version":1,"instances":[${instances.join(',')}]}`;
const HELD_BESIDE = graph(MATRIX_TIME, FOLLOWING(LIVE), HELD_COPY);

/** The copy moved beside the matrix, then the linked trend closed and opened again. `seen` is the order the panels first opened in. */
const storedLayout = (...seen: string[]) => '{"version":2,"preset":"comparison","layout":{"mode":"stack","rows":[{"node":{"type":"group","panels":["matrix","hw-time-trend-comparison"],"active":"matrix"},"px":360},{"node":{"type":"branch","dir":"row","sizes":[500000,500000],"children":[{"type":"group","panels":["trend"],"active":"trend"},{"type":"group","panels":["hw-time-trend"],"active":"hw-time-trend"}]},"px":460}]},'
  + `"preferredSeen":{${seen.map(id => `"${id}":420`).join(',')}},"memory":{"marked":["hw-time-trend-comparison"],"receivers":{"hw-time-trend-comparison":["matrix"]}}}`;
const GROUPS = [['Configuration', 'HW Time 비교'], ['설정값 추세'], ['HW Time']];
const ORDERS = [
  { order: 'the Configuration trend first', url: LINKED_URL, stored: storedLayout('trend', LIVE, COPY) },
  // The linked trend opens in a row that fills the area and has no height yet, so its preference is recorded with that of the second panel.
  { order: 'the linked trend first', url: `${BASE_URL}&hwTrendItem=cfg-000000`, stored: storedLayout(LIVE, 'trend', COPY), written: storedLayout('trend', LIVE, COPY) },
];

const groups = () => [...host.querySelectorAll('[role="tablist"]')].map(list => [...list.querySelectorAll('[role="tab"]')].map(tab => tab.textContent));
async function storedNow() {
  await act(async () => { window.dispatchEvent(new Event('pagehide')); });
  return storage.getItem(PREF_KEY);
}
const viewWith = (panels: string, page: [string, string][]) => testSavedView({
  id: 'written-before', kind: 'menu-view', menuId: 'configuration', menuSchemaVersion: manifests[0].savedViewSupport!.menuSchemaVersion,
  context: { from: '2026-11-16T00:00:00', to: '2026-11-18T00:00:00', roomNames: ['PHOTO'] }, page: [['status', 'all'], ...page],
  chartOptions: {}, layout: null, panels: JSON.parse(panels),
});
async function openView(panels: string, page: [string, string][] = [['trendItem', 'cfg-000000']]) {
  const view = viewWith(panels, page);
  await mountPage(BASE_URL, { savedViews: createFakeSavedViewStore([view]) });
  await act(async () => { expect(await views.select(view.id)).toMatchObject({ ok: true }); });
  await settleQueries();
}

describe('Configuration stored layout', () => {
  it.each(ORDERS)('writes the record of the previous release: $order', async ({ url, stored, written = stored }) => {
    await mountPage(url);
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());
    await activate('cfg-000000');
    await vi.waitFor(() => expect(slot('trend')).not.toBeNull());
    await addHeldTrend();
    await openPanelMenu(COPY);
    await pickMenuItem('Configuration 묶음으로 옮기기');
    await act(async () => workspaceButton('HW Time 추세 닫기')!.click());
    await vi.waitFor(() => expect(slot(LIVE)).toBeNull());
    await activate('cfg-000001');
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());
    expect(groups()).toEqual(GROUPS);
    expect(await storedNow()).toBe(written);
  });

  it.each(ORDERS)('opens those bytes in the same groups and leaves them as they are: $order', async ({ stored }) => {
    storage.setItem(PREF_KEY, stored);
    await openView(HELD_BESIDE);
    await vi.waitFor(() => expect(slot(COPY)).not.toBeNull());
    await vi.waitFor(() => expect(groups()).toEqual(GROUPS));
    expect(await storedNow()).toBe(stored);
  });
});

async function saveAgain() {
  let stored: unknown;
  await act(async () => {
    const saved = await views.saveAs({ name: 'again', kind: 'menu-view' });
    expect(saved).toMatchObject({ ok: true });
    if (saved.ok && saved.value.view.kind === 'menu-view') stored = saved.value.view.panels;
  });
  return stored;
}

describe('Configuration saved graphs', () => {
  it.each([
    { shape: 'a held copy beside the linked trend', panels: HELD_BESIDE, slots: [LIVE, COPY] },
    { shape: 'a held copy alone', panels: graph(MATRIX_TIME, HELD_COPY), page: [['trendItem', 'cfg-000000'], ['hwTrendItem', 'cfg-000000']] as [string, string][], slots: [COPY] },
    { shape: 'two following trends', panels: graph(MATRIX_BARE, FOLLOWING(LIVE), FOLLOWING(COPY)), slots: [LIVE, COPY] },
    { shape: 'a following copy alone', panels: graph(MATRIX_BARE, FOLLOWING(COPY)), page: [['trendItem', 'cfg-000000'], ['hwTrendItem', 'cfg-000000']] as [string, string][], slots: [COPY] },
  ])('opens and saves unchanged: $shape', async ({ panels, page, slots }) => {
    await openView(panels, page);
    await vi.waitFor(() => expect([LIVE, COPY].filter(id => slot(id) !== null)).toEqual(slots));
    await act(async () => {
      const saved = await views.saveAs({ name: 'again', kind: 'menu-view' });
      expect(saved).toMatchObject({ ok: true });
      if (saved.ok && saved.value.view.kind === 'menu-view') expect(JSON.stringify(saved.value.view.panels)).toBe(panels);
    });
  });

  const CHART = '{"id":"made-chart","source":{"kind":"chart","config":{"version":1,"kind":"bar","x":{"field":"equipment","type":"category"},"measures":[{"field":"value"}]}},"inputs":[],"outputs":[]}';
  it.each([
    { shape: 'a made chart', stored: CHART, id: 'saved-instance-made-chart', name: 'made-chart' },
    { shape: 'a panel this menu does not have', stored: '{"id":"later","source":{"kind":"declared","panel":"later/panel"},"inputs":[],"outputs":[]}', id: 'saved-instance-later', name: 'later/panel' },
    { shape: 'a trend with an input it cannot read', stored: '{"id":"trend","source":{"kind":"declared","panel":"trend"},"inputs":[{"key":"time","from":"matrix.time","mode":"follow"}],"outputs":[]}', id: 'trend', name: 'trend', matrix: MATRIX_TIME },
  ])('shows the reason in place of $shape, saves it back unchanged and can delete it', async ({ stored, id, name, matrix = MATRIX_BARE }) => {
    const panels = graph(matrix, FOLLOWING(LIVE), stored);
    await openView(panels);
    await vi.waitFor(() => expect(slot(LIVE)?.textContent).toContain('LK1 motion'));
    await vi.waitFor(() => expect(slot(id)?.textContent).toContain(`이 저장된 패널을 열 수 없습니다: ${name}`));
    expect(slot(id)!.textContent).not.toContain('LK1 motion');
    expect(slot(id)!.textContent).not.toContain('따라가기로 바꾸기');
    expect(JSON.stringify(await saveAgain())).toBe(panels);
    await openPanelMenu(id);
    await pickMenuItem('삭제');
    await vi.waitFor(() => expect(slot(id)?.textContent ?? '').not.toContain('열 수 없습니다'));
    expect(JSON.stringify(await saveAgain()) ?? '').not.toContain(name === 'trend' ? '"id":"trend"' : name);
  });

  const FOLLOWS = (id: string, from: string) => `{"id":"${id}","source":{"kind":"declared","panel":"hw-time/trend"},"inputs":[{"key":"time","from":"${from}.time","mode":"follow"}],"outputs":[]}`;
  it('an unreadable linked trend shows its reason without an item, saves back unchanged and can be deleted', async () => {
    const panels = graph(MATRIX_TIME, FOLLOWS(LIVE, 'matrix'));
    await openView(panels, []);
    await vi.waitFor(() => expect(slot(LIVE)?.textContent).toContain('유지하던 기간을 열 수 없습니다.'));
    expect(JSON.stringify(await saveAgain())).toBe(panels);
    await openPanelMenu(LIVE);
    await pickMenuItem('삭제');
    await vi.waitFor(() => expect(slot(LIVE)).toBeNull());
    expect(JSON.stringify(await saveAgain()) ?? '').not.toContain(LIVE);
  });

  it('an unreadable comparison keeps its reason and what it stores when the trend it names closes', async () => {
    const original = FOLLOWING(LIVE).replace('"outputs":[]', '"outputs":[{"key":"time","dimension":"wall-clock","shape":"range"}]');
    const panels = graph(MATRIX_BARE, original, FOLLOWS(COPY, LIVE));
    await openView(panels);
    await vi.waitFor(() => expect(slot(LIVE)?.textContent).toContain('LK1 motion'));
    await vi.waitFor(() => expect(slot(COPY)?.textContent).toContain('유지하던 기간을 열 수 없습니다.'));
    expect(JSON.stringify(await saveAgain())).toBe(panels);
    await act(async () => workspaceButton('HW Time 추세 닫기')!.click());
    await vi.waitFor(() => expect(slot(LIVE)).toBeNull());
    await vi.waitFor(() => expect(slot(COPY)?.textContent).toContain('유지하던 기간을 열 수 없습니다.'));
    expect(slot(COPY)?.textContent).not.toContain('LK1 motion');
    expect(JSON.stringify(await saveAgain())).toBe(graph(MATRIX_TIME, FOLLOWS(COPY, 'matrix')));
    await openPanelMenu(COPY);
    await pickMenuItem('삭제');
    await vi.waitFor(() => expect(slot(COPY)).toBeNull());
    expect(JSON.stringify(await saveAgain()) ?? '').not.toContain(COPY);
  });

  it('an unreadable comparison keeps its reason and its close, and does not offer to follow', async () => {
    const copy = '{"id":"hw-time-trend-comparison","source":{"kind":"declared","panel":"wrong-source"},"inputs":[],"outputs":[]}';
    await openView(graph(MATRIX_BARE, FOLLOWING(LIVE), copy));
    await vi.waitFor(() => expect(slot(COPY)?.textContent).toContain('유지하던 기간을 열 수 없습니다.'));
    expect(workspaceButton('따라가기로 바꾸기')).toBeUndefined();
    await act(async () => workspaceButton('HW Time 비교 닫기')!.click());
    await vi.waitFor(() => expect(slot(COPY)).toBeNull());
  });
});

const ITEM = 'cfg-000000';
type PageKeys = [string, string][];

/** What «새 패널» offers; it is not drawn when there is nothing to offer. */
async function offered() {
  const add = buttons().find(node => node.textContent === '새 패널');
  if (!add) return [];
  await act(async () => add.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  return [...document.querySelectorAll('[role="menuitem"]')].map(node => node.getAttribute('aria-label') ?? node.textContent);
}

describe('Configuration «새 패널»', () => {
  const HOLD = ['HW Time · 선택 유지'];
  it.each([
    { state: 'no stored graph', panels: 'null', slots: [LIVE], offers: HOLD },
    { state: 'the linked trend', panels: graph(MATRIX_BARE, FOLLOWING(LIVE)), slots: [LIVE], offers: HOLD },
    { state: 'a held comparison alone', panels: graph(MATRIX_TIME, HELD_COPY), slots: [COPY], offers: [] },
    { state: 'the linked trend and a held comparison', panels: HELD_BESIDE, slots: [LIVE, COPY], offers: [] },
    { state: 'the linked trend and a following comparison', panels: graph(MATRIX_BARE, FOLLOWING(LIVE), FOLLOWING(COPY)), slots: [LIVE, COPY], offers: HOLD },
    { state: 'a following comparison alone', panels: graph(MATRIX_BARE, FOLLOWING(COPY)), slots: [COPY], offers: [] },
    { state: 'the linked trend beside an unreadable graph', panels: null, slots: [LIVE, COPY], offers: [] },
  ])('offers $offers for $state', async ({ panels, slots, offers }) => {
    const view = { ...viewWith(panels ?? 'null', [['trendItem', ITEM]]), ...(panels === null && { panelsUnreadable: true as const }) };
    const savedViews = createFakeSavedViewStore([view]);
    if (panels === null) vi.spyOn(savedViews, 'get').mockResolvedValue({ view, capabilities: testViewCapabilities });
    await mountPage(BASE_URL, { savedViews });
    await act(async () => { expect(await views.select(view.id)).toMatchObject({ ok: true }); });
    await settleQueries();
    await vi.waitFor(() => expect([LIVE, COPY].filter(id => slot(id) !== null)).toEqual(slots));
    await vi.waitFor(() => expect(slot(slots[0]!)!.textContent).toContain('LK1 motion'));
    expect(await offered()).toEqual(offers);
  });

  const FOLLOW = 'HW Time';
  const HELD_TREND = HELD_COPY.replace(COPY, LIVE);
  it.each([
    { state: 'the linked trend', panels: graph(MATRIX_BARE, FOLLOWING(LIVE)), slots: [LIVE], offers: [FOLLOW, ...HOLD] },
    { state: 'the linked trend and a following comparison', panels: graph(MATRIX_BARE, FOLLOWING(LIVE), FOLLOWING(COPY)), slots: [LIVE, COPY], offers: [FOLLOW, ...HOLD] },
    { state: 'the linked trend and a held comparison', panels: HELD_BESIDE, slots: [LIVE, COPY], offers: [] },
    { state: 'a held comparison alone', panels: graph(MATRIX_TIME, HELD_COPY), slots: [COPY], offers: [] },
    { state: 'a held linked trend', panels: graph(MATRIX_TIME, HELD_TREND), slots: [LIVE], offers: [] },
  ])('offers $offers while $state is hidden, and Follow brings the trend back as it was', async ({ panels, slots, offers }) => {
    await openView(panels);
    const drawn = () => [LIVE, COPY].filter(id => slot(id) !== null);
    await vi.waitFor(() => expect(drawn()).toEqual(slots));
    for (const id of slots) {
      await openPanelMenu(id);
      await pickMenuItem('숨기기');
      await vi.waitFor(() => expect(slot(id)).toBeNull());
      await settleQueries();
    }
    const before = views.state.modified;
    expect(await offered()).toEqual(offers);
    if (!offers.length) return;
    await pickMenuItem(document.querySelector<HTMLElement>(`[role="menuitem"][aria-label="${FOLLOW}"]`)!.textContent!);
    await vi.waitFor(() => expect(slot(LIVE)?.textContent).toContain('LK1 motion'));
    expect(drawn()).toEqual([LIVE]);
    expect(views.state.modified).toBe(before);
    const saved = await act(() => views.saveAs({ name: 'after', kind: 'menu-view' }));
    expect(saved).toMatchObject({ ok: true, value: { view: { panels: JSON.parse(panels) } } });
  });
});

describe('Configuration default linked trend', () => {
  const PAGES: { address: string; page: PageKeys; slots: string[] }[] = [
    { address: 'an item', page: [['trendItem', ITEM]], slots: ['trend', LIVE] },
    { address: 'an item of its own', page: [['hwTrendItem', ITEM]], slots: [LIVE] },
    { address: 'an item and `off`', page: [['trendItem', ITEM], ['hwTrendItem', 'off']], slots: ['trend'] },
    { address: 'no item', page: [], slots: [] },
  ];
  // The release before #4493 stored the graph; this one stores none for the same screen.
  const FORMS: { form: string; panels: string | undefined }[] = [
    { form: 'names the graph', panels: graph(MATRIX_BARE, FOLLOWING(LIVE)) },
    { form: 'has `panels: null`', panels: 'null' },
    { form: 'has no `panels`', panels: undefined },
  ];
  it.each(PAGES.flatMap(page => FORMS.map(form => ({ ...page, ...form }))))('a view with $address that $form opens $slots and is not modified', async ({ page, panels, slots }) => {
    const view = viewWith(panels ?? 'null', page);
    if (panels === undefined) Reflect.deleteProperty(view, 'panels');
    await mountPage(BASE_URL, { savedViews: createFakeSavedViewStore([view]) });
    await act(async () => { expect(await views.select(view.id)).toMatchObject({ ok: true }); });
    await settleQueries();
    await vi.waitFor(() => expect([...host.querySelectorAll('[data-dock-panel]')].map(node => node.getAttribute('data-dock-panel')).sort()).toEqual(['matrix', ...slots].sort()));
    if (slots.includes(LIVE)) await vi.waitFor(() => expect(slot(LIVE)!.textContent).toContain('LK1 motion'));
    expect(views.state.modified).toBe(false);
  });
});

describe('Configuration selection with no item in the address', () => {
  const select = (id: string) => act(async () => cellOf(id).focus());
  const linkedItem = () => new URLSearchParams(window.location.search).get('hwTrendItem');

  it('a selected linked item brings up the saved trend', async () => {
    await openView(graph(MATRIX_BARE, FOLLOWING(LIVE)), []);
    expect(slot(LIVE)).toBeNull();
    await select(ITEM);
    await vi.waitFor(() => expect(slot(LIVE)?.textContent).toContain('LK1 motion'));
    expect(linkedItem()).toBe(ITEM);
  });

  it('a selected linked item is the one an unreadable comparison follows', async () => {
    const view = { ...viewWith('null', []), panelsUnreadable: true as const };
    const savedViews = createFakeSavedViewStore([view]);
    vi.spyOn(savedViews, 'get').mockResolvedValue({ view, capabilities: testViewCapabilities });
    await mountPage(BASE_URL, { savedViews });
    await act(async () => { expect(await views.select(view.id)).toMatchObject({ ok: true }); });
    await vi.waitFor(() => expect(slot(COPY)?.textContent).toContain('유지하던 기간을 열 수 없습니다.'));
    await select(ITEM);
    await settleQueries();
    expect(linkedItem()).toBe(ITEM);
    await act(async () => workspaceButton('따라가기로 바꾸기')!.click());
    await vi.waitFor(() => expect(slot(COPY)?.textContent).toContain('LK1 motion'));
  });
});
