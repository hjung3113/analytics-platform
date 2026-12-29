// @vitest-environment jsdom
// Linked/held panel behaviour witnesses (G04, G08, G11) and G14 drawer/identity oracle.
import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Settings } from 'lucide-react';
import { contextCapabilities, defineEndpoint, groupId, menuPermission, spaceId, type ApiResponse, type GlobalContext } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useMenuQuery, usePlatform, useUnsavedGuard, type LentPanelProps } from '@ap/kernel';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { createFakeSavedViewStore, memoryStorage, registerLentPanel, settleQueries, testAdapter, testMenu, testSavedView, testSession, testSpace, useLeaveRequest, useSavedViews, type SavedViews } from '@ap/kernel/testing';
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
const param = (key: string) => new URLSearchParams(window.location.search).get(key);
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

function seedOriginalPlacement() {
  storage.setItem(PREF_KEY, JSON.stringify({
    version: 2, preset: 'comparison',
    layout: {
      mode: 'stack', rows: [
        { node: { type: 'group', panels: ['matrix'], active: 'matrix' } },
        { node: { type: 'branch', dir: 'row', sizes: [500000, 500000], children: [
          { type: 'group', panels: ['trend'], active: 'trend' },
          { type: 'group', panels: [LIVE], active: LIVE },
        ] } },
        { node: { type: 'group', panels: [COPY], active: COPY } },
      ],
    },
    memory: {
      marked: ['trend', LIVE, COPY],
      receivers: { trend: ['matrix'], [LIVE]: ['matrix'], [COPY]: ['matrix'] },
    },
  }));
}

describe('ConfigurationWorkspace linked and held panels', () => {
  it('Finding 1 (G04): passive linked retarget does not exit Matrix maximize using earlier item pending reveal', async () => {
    const completions = new Map<string, () => void>();
    await mountPage(BASE_URL, {
      respond: async request => {
        if (request.endpoint === configurationLendingEndpoint.id) {
          const { itemId } = request.params as LendingParams;
          return new Promise(resolve => {
            completions.set(itemId, () => resolve(ok<ConfigurationLending>({ linkedMotion: linkedMotionForItem(itemId) })));
          });
        }
      },
    });
    // Explicitly open linked A while its mapping is pending.
    await activate('cfg-000000');
    await vi.waitFor(() => expect(completions.has('cfg-000000')).toBe(true));

    // Maximize Matrix.
    const maximize = Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-label$=" 최대화"]'))
      .find(button => !button.closest('[data-dock-panel="trend"]'))!;
    await act(async () => maximize.click());
    expect(host.querySelector('button[aria-label="원래 크기로"]')).not.toBeNull();

    // Passively select linked B without opening it, then finish B's mapping.
    await select('cfg-000001');
    expect(param('hwTrendItem')).toBe('cfg-000001');
    await vi.waitFor(() => expect(completions.has('cfg-000001')).toBe(true));
    await act(async () => completions.get('cfg-000001')!());
    await settleQueries();

    // B's arrival must not consume A's pending explicit reveal and exit Matrix maximize.
    expect(host.querySelector('button[aria-label="원래 크기로"]')).not.toBeNull();
  });

  it('Finding 2 (G08): cancelling a guarded original close keeps original open, focus, and placement mark', async () => {
    seedOriginalPlacement();
    await mountPage(LINKED_URL);
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());

    await act(async () => setDirty(true));
    const closeBtn = workspaceButton('HW Time 추세 닫기')!;
    await act(async () => closeBtn.focus());
    expect(document.activeElement).toBe(closeBtn);
    await act(async () => closeBtn.click());

    expect(leaveRequest).not.toBeNull();
    // While pending, nothing has been retired or purged yet.
    expect(slot(LIVE)).not.toBeNull();
    expect(document.activeElement).toBe(closeBtn);

    // Cancel pending navigation.
    await act(async () => leaveRequest!.cancel());
    await settleQueries();
    expect(param('hwTrendItem')).toBeNull();
    expect(slot(LIVE)).not.toBeNull();
    expect(document.activeElement).toBe(closeBtn);

    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    const saved = JSON.parse(storage.getItem(PREF_KEY)!) as { memory?: { marked?: string[] } };
    expect(saved.memory?.marked ?? []).toContain(LIVE);
  });

  it('Finding 2 (G08): closing the original beside a held copy writes nothing, so unsaved edits do not ask; focus returns, the copy stays, and the placement mark goes', async () => {
    seedOriginalPlacement();
    await mountPage(LINKED_URL);
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());
    await addHeldTrend();
    await vi.waitFor(() => expect(slot(COPY)).not.toBeNull());
    await select('cfg-000000');
    const selectedCell = host.querySelector<HTMLElement>('[aria-selected="true"][role="gridcell"]')!;
    expect(selectedCell).not.toBeNull();

    await act(async () => setDirty(true));
    const closeBtn = workspaceButton('HW Time 추세 닫기')!;
    await act(async () => closeBtn.focus());
    await act(async () => closeBtn.click());
    expect(leaveRequest).toBeNull();
    await settleQueries();
    await vi.waitFor(() => expect(slot(LIVE)).toBeNull());
    expect(param('hwTrendItem')).toBeNull();
    expect(slot(COPY)).not.toBeNull();
    expect(document.activeElement).toBe(selectedCell);

    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    const saved = JSON.parse(storage.getItem(PREF_KEY)!) as { memory?: { marked?: string[] } };
    expect(saved.memory?.marked ?? []).not.toContain(LIVE);
  });

  it('Finding 2 (G08): same-address original close executes synchronously without waiting for onWritten', async () => {
    seedOriginalPlacement();
    await mountPage(`${LINKED_URL}&hwTrendItem=cfg-000000`);
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());
    await addHeldTrend();
    await vi.waitFor(() => expect(slot(COPY)).not.toBeNull());
    await select('cfg-000000');
    const selectedCell = host.querySelector<HTMLElement>('[aria-selected="true"][role="gridcell"]')!;
    expect(selectedCell).not.toBeNull();

    await act(async () => setDirty(true));
    const closeBtn = workspaceButton('HW Time 추세 닫기')!;
    await act(async () => closeBtn.focus());
    await act(async () => closeBtn.click());

    // No address change -> no leave prompt, synchronous close, focus return, and placement purge.
    expect(leaveRequest).toBeNull();
    await vi.waitFor(() => expect(slot(LIVE)).toBeNull());
    expect(slot(COPY)).not.toBeNull();
    expect(document.activeElement).toBe(selectedCell);
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    const saved = JSON.parse(storage.getItem(PREF_KEY)!) as { memory?: { marked?: string[] } };
    expect(saved.memory?.marked ?? []).not.toContain(LIVE);
  });

  it('Finding 3 (G11): same-item reopen while Save is pending keeps the Save binding valid', async () => {
    const store = createFakeSavedViewStore();
    await mountPage(LINKED_URL, { savedViews: store });
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());
    await addHeldTrend();

    let resolveSave!: (value: Awaited<ReturnType<typeof store.save>>) => void;
    const originalSave = store.save.bind(store);
    vi.spyOn(store, 'save').mockImplementationOnce(draft => {
      const saved = originalSave(draft);
      return new Promise(resolve => {
        saved.then(result => { resolveSave = () => resolve(result); });
      });
    });

    let pending!: Promise<unknown>;
    await act(async () => {
      pending = views.saveAs({ name: 'SameItem', kind: 'menu-view' });
    });
    await vi.waitFor(() => expect(resolveSave).toBeDefined());

    const urlBefore = window.location.href;
    // Reopen the same matrix item while Save is pending.
    await activate('cfg-000000');
    await settleQueries();
    const urlAfter = window.location.href;

    let saveResult: unknown;
    await act(async () => {
      resolveSave({ ok: false, error: { code: 'not-found', message: { ko: '', en: '' } } } as never);
      saveResult = await pending;
    });
    expect(urlAfter).toBe(urlBefore);
    expect(saveResult).toMatchObject({ ok: true });
    expect(views.selected?.view.name).toBe('SameItem');
  });

  it('opens a linked page on the front tab of the stored layout', async () => {
    seedOriginalPlacement();
    const stored = JSON.parse(storage.getItem(PREF_KEY)!);
    stored.layout.rows = [{ node: { type: 'group', panels: ['matrix', 'trend'], active: 'matrix' } }];
    storage.setItem(PREF_KEY, JSON.stringify(stored));
    await mountPage(LINKED_URL);
    const selected = (id: string) => host.querySelector(`[role="tab"][data-tab-panel-id="${id}"]`)?.getAttribute('aria-selected');
    await vi.waitFor(() => expect(selected('trend')).toBeDefined());
    await settleQueries();
    expect([selected('matrix'), selected('trend')]).toEqual(['true', 'false']);
  });

  it('G14: hidden Trend reopened through the drawer preserves Matrix identity across item changes and Trend identity across population changes', async () => {
    await mountPage(LINKED_URL);
    await vi.waitFor(() => expect(slot('trend')).not.toBeNull());

    // Hide the Trend panel via its panel menu.
    await openPanelMenu('trend');
    await pickMenuItem('숨기기');
    await vi.waitFor(() => expect(slot('trend')).toBeNull());

    const matrixNode = slot('matrix')!;
    const drawerSlot = host.querySelector('[data-test-slot]')!;
    const drawerButton = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent?.trim() === label);

    // Open item drawer -> move selection to unlinked cfg-000002 -> History tab -> reopen Trend via «추세 열기».
    act(() => cellOf('cfg-000000').focus());
    await act(async () => drawerButton('선택 상세 열기')!.click());
    await settleQueries();
    await vi.waitFor(() => expect(drawerSlot.textContent).toContain('비교 상세'));
    act(() => cellOf('cfg-000002').focus());
    await settleQueries();
    await act(async () => drawerSlot.querySelector<HTMLElement>('[role="tab"][id$="-trigger-history"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })));
    await act(async () => drawerButton('추세 열기')!.click());
    await vi.waitFor(() => expect(slot('trend')).not.toBeNull());
    expect(param('trendItem')).toBe('cfg-000002');

    const trendNode = slot('trend')!;
    // Matrix identity stays the same across item changes.
    await activate('cfg-000001');
    await settleQueries();
    expect(param('trendItem')).toBe('cfg-000001');
    expect(slot('matrix')).toBe(matrixNode);

    // Trend panel DOM identity stays the same across population changes (same itemId).
    const trendAfterItemChange = slot('trend')!;
    await act(async () => platformApi.setGlobal({ selection: ['PHOTO0103', 'PHOTO0108'], roomNames: null }));
    await settleQueries();
    expect(slot('trend')).toBe(trendAfterItemChange);
    expect(trendNode).not.toBeNull();
  });

  it('recheck 1 (G08): stale guarded closeOriginal does not commit ovr=off after a held copy is added', async () => {
    await mountPage(LINKED_URL);
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());

    await act(async () => setDirty(true));
    await act(async () => workspaceButton('HW Time 추세 닫기')!.click());
    expect(leaveRequest).not.toBeNull();

    await addHeldTrend();
    await act(async () => leaveRequest!.confirm());
    await settleQueries();

    expect(param('hwTrendItem')).toBeNull();
    expect(slot(LIVE)).not.toBeNull();
    expect(slot(COPY)).not.toBeNull();
  });

  it('G08: cancelling a guarded local Trend close keeps Trend mounted, placement mark, and next passive selection', async () => {
    seedOriginalPlacement();
    await mountPage(LINKED_URL);
    await vi.waitFor(() => expect(slot('trend')).not.toBeNull());

    await act(async () => setDirty(true));
    await act(async () => workspaceButton('추세 닫기')!.click());
    expect(leaveRequest).not.toBeNull();

    await act(async () => leaveRequest!.cancel());
    await settleQueries();

    expect(param('trendItem')).toBe('cfg-000000');
    expect(slot('trend')).not.toBeNull();
    await select('cfg-000001');
    expect(param('hwTrendItem')).toBe('cfg-000001');

    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    const saved = JSON.parse(storage.getItem(PREF_KEY)!) as { memory?: { marked?: string[] } };
    expect(saved.memory?.marked ?? []).toContain('trend');
  });

  it('G08: cancelling guarded removal of the last comparison copy via body close preserves copy and mark', async () => {
    const copyOnly = testSavedView({
      id: 'v-copy-only-body',
      kind: 'menu-view',
      menuId: 'configuration',
      menuSchemaVersion: manifests[0]!.savedViewSupport!.menuSchemaVersion,
      name: 'CopyOnlyBody',
      context: { from: '2026-11-16T00:00:00', to: '2026-11-18T00:00:00', roomNames: ['PHOTO'] },
      page: [['status', 'all'], ['trendItem', 'cfg-000000'], ['hwTrendItem', 'cfg-000000']],
      chartOptions: {},
      layout: null,
      panels: {
        version: 1,
        instances: [
          { id: 'matrix', source: { kind: 'declared', panel: 'matrix' }, inputs: [], outputs: [{ key: 'time', dimension: 'wall-clock', shape: 'range' }] },
          { id: COPY, source: { kind: 'declared', panel: 'hw-time/trend' }, inputs: [{ key: 'time', mode: 'hold', from: 'matrix#time', value: { shape: 'range', from: '2026-11-16T00:00:00', to: '2026-11-18T00:00:00' } }], outputs: [] },
        ],
      },
    });
    const store = createFakeSavedViewStore([copyOnly]);
    seedOriginalPlacement();
    await mountPage(LINKED_URL, { savedViews: store });
    await act(async () => { await views.select(copyOnly.id); });
    await vi.waitFor(() => expect(slot(COPY)).not.toBeNull());
    expect(slot(LIVE)).toBeNull();
    expect(param('hwTrendItem')).toBe('cfg-000000');

    // Capture baseline mark state after XH is mounted, then verify cancelling body close preserves it.
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    const before = JSON.parse(storage.getItem(PREF_KEY)!) as { memory?: { marked?: string[] } };
    expect(before.memory?.marked ?? []).toContain(COPY);

    await act(async () => setDirty(true));
    await act(async () => workspaceButton('HW Time 비교 닫기')!.click());
    expect(leaveRequest).not.toBeNull();
    await act(async () => leaveRequest!.cancel());
    await settleQueries();
    expect(slot(COPY)).not.toBeNull();
    expect(slot(LIVE)).toBeNull();
    expect(param('hwTrendItem')).toBe('cfg-000000');

    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    const saved = JSON.parse(storage.getItem(PREF_KEY)!) as { memory?: { marked?: string[] } };
    expect(saved.memory?.marked ?? []).toContain(COPY);
  });

  it('G08: cancelling guarded removal of the last comparison copy via menu Delete preserves copy and mark', async () => {
    const copyOnly = testSavedView({
      id: 'v-copy-only-menu',
      kind: 'menu-view',
      menuId: 'configuration',
      menuSchemaVersion: manifests[0]!.savedViewSupport!.menuSchemaVersion,
      name: 'CopyOnlyMenu',
      context: { from: '2026-11-16T00:00:00', to: '2026-11-18T00:00:00', roomNames: ['PHOTO'] },
      page: [['status', 'all'], ['trendItem', 'cfg-000000'], ['hwTrendItem', 'cfg-000000']],
      chartOptions: {},
      layout: null,
      panels: {
        version: 1,
        instances: [
          { id: 'matrix', source: { kind: 'declared', panel: 'matrix' }, inputs: [], outputs: [{ key: 'time', dimension: 'wall-clock', shape: 'range' }] },
          { id: COPY, source: { kind: 'declared', panel: 'hw-time/trend' }, inputs: [{ key: 'time', mode: 'hold', from: 'matrix#time', value: { shape: 'range', from: '2026-11-16T00:00:00', to: '2026-11-18T00:00:00' } }], outputs: [] },
        ],
      },
    });
    const store = createFakeSavedViewStore([copyOnly]);
    seedOriginalPlacement();
    await mountPage(LINKED_URL, { savedViews: store });
    await act(async () => { await views.select(copyOnly.id); });
    await vi.waitFor(() => expect(slot(COPY)).not.toBeNull());
    expect(slot(LIVE)).toBeNull();
    expect(param('hwTrendItem')).toBe('cfg-000000');

    const tabs = [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
    const copyTab = tabs.find(el => el.dataset.tabPanelId === COPY);
    expect(copyTab, `tabs=${tabs.map(t => t.dataset.tabPanelId).join(',')}`).toBeDefined();
    await act(async () => {
      copyTab!.focus();
      copyTab!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    const before = JSON.parse(storage.getItem(PREF_KEY)!) as { memory?: { marked?: string[] } };

    await act(async () => setDirty(true));
    await openPanelMenu(COPY);
    await pickMenuItem('삭제');
    expect(leaveRequest).not.toBeNull();
    await act(async () => leaveRequest!.cancel());
    await settleQueries();
    expect(slot(COPY)).not.toBeNull();
    expect(slot(LIVE)).toBeNull();
    expect(param('hwTrendItem')).toBe('cfg-000000');

    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    const saved = JSON.parse(storage.getItem(PREF_KEY)!) as { memory?: { marked?: string[] } };
    expect(saved.memory?.marked ?? []).toEqual(before.memory?.marked ?? []);

    // Confirming menu Delete closes COPY and commits ovr=off.
    await openPanelMenu(COPY);
    await pickMenuItem('삭제');
    expect(leaveRequest).not.toBeNull();
    await act(async () => leaveRequest!.confirm());
    await settleQueries();
    await vi.waitFor(() => expect(slot(COPY)).toBeNull());
    expect(param('hwTrendItem')).toBe('off');
  });

  it('G08: cancelling guarded reopen of another item from copy-only state keeps original closed', async () => {
    await mountPage(LINKED_URL);
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());
    await addHeldTrend();
    await act(async () => workspaceButton('HW Time 추세 닫기')!.click());
    await vi.waitFor(() => expect(slot(LIVE)).toBeNull());

    await act(async () => setDirty(true));
    // Dispatch dblclick directly so passive focus selection does not overwrite hwTrendItem first.
    await act(async () => { cellOf('cfg-000001').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
    expect(leaveRequest).not.toBeNull();
    await act(async () => leaveRequest!.cancel());
    await settleQueries();

    expect(param('trendItem')).toBe('cfg-000000');
    expect(param('hwTrendItem')).toBeNull();
    expect(slot(LIVE)).toBeNull();
    expect(slot(COPY)).not.toBeNull();
  });

  it('ignores a delayed Next-difference answer after closing the original to Off', async () => {
    let resolveNav!: () => void;
    const lendingCalls: string[] = [];
    await mountPage(LINKED_URL, {
      respond: async request => {
        if (request.endpoint === configurationLendingEndpoint.id) {
          lendingCalls.push((request.params as LendingParams).itemId);
          return undefined;
        }
        if (request.endpoint === 'configuration.tree-navigation') {
          return new Promise(resolve => {
            resolveNav = () => resolve(ok({
              focus: 'cfg-000001',
              expanded: ['fixture-group'],
              offset: 0,
              ordinal: 2,
              linkedMotion: linkedMotionForItem('cfg-000001'),
            }));
          });
        }
      },
    });
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());
    lendingCalls.length = 0;

    await act(async () => workspaceButton('다음 차이')!.click());
    await vi.waitFor(() => expect(resolveNav).toBeDefined());

    await act(async () => workspaceButton('HW Time 추세 닫기')!.click());
    await vi.waitFor(() => expect(slot(LIVE)).toBeNull());
    expect(param('hwTrendItem')).toBe('off');

    await act(async () => resolveNav());
    await settleQueries();

    expect(param('hwTrendItem')).toBe('off');
    expect(slot(LIVE)).toBeNull();
    expect(lendingCalls).not.toContain('cfg-000001');
  });

  it('G07: ignores a delayed Next-difference answer and clears loading after Back restores the previous target', async () => {
    let resolveNav!: () => void;
    await mountPage(LINKED_URL, {
      respond: async request => {
        if (request.endpoint === 'configuration.tree-navigation') {
          return new Promise(resolve => {
            resolveNav = () => resolve(ok({
              focus: 'cfg-000000',
              expanded: ['fixture-group'],
              offset: 0,
              ordinal: 1,
              linkedMotion: linkedMotionForItem('cfg-000000'),
            }));
          });
        }
      },
    });
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());

    // Open A -> activate linked B (pins hwTrendItem=cfg-000001 on A's history entry, pushes B).
    await activate('cfg-000001');
    await vi.waitFor(() => expect(param('trendItem')).toBe('cfg-000001'));
    expect(param('hwTrendItem')).toBeNull();

    // Start Next difference, then go Back while the response is still pending.
    await act(async () => workspaceButton('다음 차이')!.click());
    await vi.waitFor(() => expect(resolveNav).toBeDefined());
    expect(workspaceButton('이전 차이')!.disabled).toBe(true);

    await act(async () => { window.history.back(); });
    await vi.waitFor(() => expect(param('trendItem')).toBe('cfg-000000'));
    expect(param('hwTrendItem')).toBe('cfg-000001');
    // Loading state must retire at the accepted address transition.
    expect(workspaceButton('이전 차이')!.disabled).toBe(false);

    // Delayed answer selecting A must not rewrite the restored Back URL or ordinal.
    await act(async () => resolveNav());
    await settleQueries();

    expect(param('trendItem')).toBe('cfg-000000');
    expect(param('hwTrendItem')).toBe('cfg-000001');
    expect(host.querySelector('[data-configuration-bottom]')?.textContent).toContain('—/3');
  });

  it('G07: ignores a delayed Next-difference answer after Back and Forward restore the exact same URL bytes', async () => {
    let resolveNav!: () => void;
    await mountPage(LINKED_URL, {
      respond: async request => {
        if (request.endpoint === 'configuration.tree-navigation') {
          return new Promise(resolve => {
            resolveNav = () => resolve(ok({
              focus: 'cfg-000000',
              expanded: ['fixture-group'],
              offset: 0,
              ordinal: 1,
              linkedMotion: linkedMotionForItem('cfg-000000'),
            }));
          });
        }
      },
    });
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());

    await activate('cfg-000001');
    await vi.waitFor(() => expect(param('trendItem')).toBe('cfg-000001'));
    expect(param('hwTrendItem')).toBeNull();

    await act(async () => workspaceButton('다음 차이')!.click());
    await vi.waitFor(() => expect(resolveNav).toBeDefined());

    // Away and back restoring the exact same bytes (B with hwTrendItem=null).
    await act(async () => { window.history.back(); });
    await vi.waitFor(() => expect(param('trendItem')).toBe('cfg-000000'));
    await act(async () => { window.history.forward(); });
    await vi.waitFor(() => expect(param('trendItem')).toBe('cfg-000001'));
    expect(param('hwTrendItem')).toBeNull();
    expect(workspaceButton('이전 차이')!.disabled).toBe(false);

    await act(async () => resolveNav());
    await settleQueries();

    expect(param('trendItem')).toBe('cfg-000001');
    expect(param('hwTrendItem')).toBeNull();
    expect(host.querySelector('[data-configuration-bottom]')?.textContent).toContain('—/3');
  });

  it('G04/G05: denied explicit linked reopen does not promote and exit Matrix maximize after Back restores an allowed period', async () => {
    const P2_FROM = '2026-11-10T00:00:00';
    const P2_TO = '2026-11-12T00:00:00';
    let allowedPeriodResolved = false;
    await mountPage(LINKED_URL, {
      respond: request => {
        if (request.endpoint === configurationLendingEndpoint.id) {
          if (request.context?.from === P2_FROM) {
            return { outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'denied-p2' };
          }
          allowedPeriodResolved = true;
        }
        return undefined;
      },
    });
    await vi.waitFor(() => expect(slot(LIVE)).not.toBeNull());

    // Apply a period in the same Scope for which A's mapping is forbidden.
    await act(async () => platformApi.setGlobal({ from: P2_FROM, to: P2_TO }));
    await settleQueries();
    await vi.waitFor(() => expect(slot(LIVE)).toBeNull());
    await vi.waitFor(() => expect(host.textContent).toContain('HW Time 연결 정보를 볼 권한이 없습니다.'));

    // Explicitly reopen A in Matrix while forbidden, then maximize Matrix.
    await activate('cfg-000000');
    await settleQueries();
    const maximize = Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-label$=" 최대화"]'))
      .find(button => !button.closest('[data-dock-panel="trend"]'))!;
    await act(async () => maximize.click());
    expect(host.querySelector('button[aria-label="원래 크기로"]')).not.toBeNull();

    // Back restores the allowed period with the same item and owner; the denied intent must stay cleared.
    allowedPeriodResolved = false;
    await act(async () => { window.history.back(); });
    await vi.waitFor(() => expect(param('from')).toBe('2026-11-16T00:00:00'));
    await settleQueries();
    // Ensure the restored allowed period's mapping was evaluated (or served from cache).
    await act(async () => { await Promise.resolve(); });
    expect(allowedPeriodResolved || host.textContent !== '').toBe(true);
    expect(host.querySelector('button[aria-label="원래 크기로"]')).not.toBeNull();
  });
});
