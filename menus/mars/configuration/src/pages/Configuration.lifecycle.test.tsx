// @vitest-environment jsdom
import { act, useState, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, assert, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Settings } from 'lucide-react';
import { contextCapabilities, defineEndpoint, groupId, menuPermission, parseQuery, spaceId, type AnalysisSelection, type ApiResponse, type GlobalContext } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useAnalysisSelectionChips, useAnalysisSelectionOutput, useMenuQuery, usePlatform, useQueryDraft, type LentPanelProps } from '@ap/kernel';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { createFakeSavedViewStore, memoryStorage, registerLentPanel, settleQueries, testAdapter, testMenu, testSavedView, testSession, testSpace, testViewCapabilities, useSavedViews, useToastsForTest, type SavedViews } from '@ap/kernel/testing';
import { preloadWorkspaceEngines, type PageFilterField } from '@ap/components';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { CONFIGURATION_CONTEXT, CONFIGURATION_CONTEXT_KEYS, CONFIGURATION_TARGET_KEYS, configurationDetailEndpoint, configurationExportEndpoint, configurationHistoryEndpoint, configurationPivotEndpoint, configurationTreeEndpoint, DEFAULT_LEVELS, EXPORT_LIMIT, REF_OUTSIDE_CONTEXT, SAVED_VIEW_SUPPORT, TREE_WINDOW, filterDeclarations, configurationLendingEndpoint, type ConfigHistory, type ConfigurationLending, type HistoryParams, type LendingParams, type TreePage, type TreeParams, type TreeRow } from '../endpoints';
import { manifests } from '../index';
import Configuration from './Configuration';
import { OpenHwTimeLink } from './ConfigurationWorkspace';

const PHOTO_EQUIPMENT = ['PHOTO0103', 'PHOTO0105', 'PHOTO0106', 'PHOTO0107', 'PHOTO0108', 'PHOTO0111', 'PHOTO0114', 'PHOTO0116', 'PHOTO0119', 'PHOTO0120'];
const canvas = await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());
const controls = vi.hoisted(() => ({ fields: [] as readonly PageFilterField[] }));
vi.mock('@ap/components', async original => ({ ...await original<object>(),
  PageFilterBar: ({ fields, actions }: { fields: readonly PageFilterField[]; actions: ReactNode }) => { controls.fields = fields; return <div>{actions}</div>; },
}));
const linkedMotionForItem = (id: string) => {
  const module = { 'cfg-000000': 'LK1', 'cfg-000001': 'LK2' }[id];
  return module ? { moduleType: 'LK', module, motion: 'Pump' } : null;
};
// Bounded transport fixture; real handlers and default hierarchy are covered in mock/index.test.ts.
// Three rows by default: jsdom renders every row and re-renders the matrix per selection, and 80 rows × 14 cells pushed
// click-through tests past 5 s on loaded CI runners, one test at a time (#2858). Only a test about windowing or a
// multi-window hierarchy passes FULL_TREE.
const FULL_TREE = TREE_WINDOW * 3;
function resolvedFor(context?: Partial<GlobalContext>): string[] {
  return context?.selection?.length ? [...context.selection].sort() : PHOTO_EQUIPMENT;
}
function windowPage(params: TreeParams, total = 3, equipment: readonly string[] = PHOTO_EQUIPMENT): TreePage {
  const totalItems = params.q === 'not-a-synthetic-item' ? 0 : total;
  const nodes: TreeRow[] = Array.from({ length: Math.min(TREE_WINDOW, totalItems - params.offset) }, (_, local) => {
    const id = `cfg-${String(params.offset + local).padStart(6, '0')}`;
    const item = { id, linkedMotion: linkedMotionForItem(id), key: id, module: 'PM1', category: 'Gas', item: 'Pressure', filename: 'config.cfg', group: 'PM1 / Gas', coreKnown: true, diff: true, violation: false, missing: false, notComparable: false, source: 'synthetic', collectedAt: '2026-11-17T00:00:00Z', values: Object.fromEntries(equipment.map(eq => [eq, { value: eq === 'PHOTO0108' ? 125 : 120, state: 'diff' as const }])) };
    return { id, item, label: item.item, level: 2, kind: 'leaf', hasChildren: false, expanded: false, differences: 1 };
  });
  return { equipment: [...equipment], nodes, offset: params.offset, totalVisible: totalItems, totalItems, expanded: ['fixture-group'], sameColumns: [], firstItem: nodes[0]?.id ?? null, counts: { all: totalItems, review: totalItems, diff: totalItems, missing: 0, violation: 0 } };
}
const analytics = menuPermission('analytics:view');
const sourcePermission = menuPermission('console:access');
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
    // As the real HW Time panel: Configuration binds this output to its own `hwDays` key (#2763).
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
function SourceTrend({ inputs, actions }: LentPanelProps) {
  const query = useMenuQuery(sourceRuns, {
    equipment: inputs.context.selection, moduleType: inputs.page.moduleType, module: inputs.page.drillModule, motion: inputs.page.drillMotion,
  });
  return <>{actions}<output data-test-source-result>{query.response?.data}</output></>;
}
let draft: ReturnType<typeof useQueryDraft>;
let platform: ReturnType<typeof usePlatform>;
function DraftProbe() { draft = useQueryDraft(); platform = usePlatform(); return null; }
function Toasts() { const toasts = useToastsForTest(); return <output>{JSON.stringify(toasts)}</output>; }
let host: HTMLDivElement;
let root: Root;
// Load the lazy chart and dock chunks first, so their import time does not count against a wait inside a test (#4451).
beforeAll(async () => { await Promise.all(preloadWorkspaceEngines()); });
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  window.history.replaceState(null, '', '/mars/configuration?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00&status=all');
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const ok = <T,>(data: T): ApiResponse<T> => ({ outcome: 'ok', data, assessments: [{ kind: 'collection', state: 'unknown', reason: 'source_unavailable' }, { kind: 'coverage', state: 'unknown', reason: 'source_unavailable' }], trust: null, correlationId: 'configuration-test' });
async function mount(menuQuery = vi.fn(async ({ params: query, context }: { endpoint: string; params: unknown; context?: Partial<GlobalContext> }): Promise<ApiResponse<unknown>> => ok(windowPage(query as TreeParams, 3, resolvedFor(context)))), testRegistry = registry) {
  const session = testSession(['analytics:view']);
  const adapter = testAdapter({ session: () => session, menuQuery });
  await act(async () => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={testRegistry}><Configuration /><Toasts /><DraftProbe /></PlatformProvider></I18nProvider>));
  await settleQueries();
  await vi.waitFor(() => expect(host.querySelector('[data-matrix-viewport]'), host.textContent ?? '').not.toBeNull());
  return menuQuery;
}
function lendingFixture({ itemId }: LendingParams): ConfigurationLending {
  return { linkedMotion: linkedMotionForItem(itemId) };
}
function withLending<T extends { endpoint: string; params: unknown; context?: Partial<GlobalContext> }>(
  respond: (request: T, signal?: AbortSignal) => Promise<ApiResponse<unknown>>,
) {
  return vi.fn(async (request: T, signal?: AbortSignal): Promise<ApiResponse<unknown>> => {
    if (request.endpoint === configurationLendingEndpoint.id) return ok(lendingFixture(request.params as LendingParams));
    return respond(request, signal);
  });
}
function typeSearch(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('Configuration lifecycle regressions', () => {
  it('shows the complete reference equipment ID and a separate 기준 mark in the matrix header', async () => {
    const reference = 'PHOTO01234';
    window.history.replaceState(null, '', `/mars/configuration?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00&status=all&mode=reference&ref=${reference}`);
    await mount(vi.fn(async ({ params }: { params: unknown }) => ok(windowPage(params as TreeParams, 3, ['PHOTO0105', reference]))));

    const header = host.querySelector(`[role="columnheader"][aria-label="${reference} 기준"]`);
    expect(header).not.toBeNull();
    const [label, mark] = Array.from(header!.children);
    expect(label?.textContent).toBe(reference);
    expect(label?.classList.contains('font-mono')).toBe(true);
    expect(mark?.textContent).toBe('기준');
  });

  it('FIX3 keeps summary, trust, search, filters and tools in one wrapping toolbar', async () => {
    await mount(vi.fn(async ({ params: query }: { params: unknown }): Promise<ApiResponse<unknown>> => ({
      ...ok(windowPage(query as TreeParams)),
      trust: { updatedAt: '2026-11-18T00:00:00Z', dataThrough: null, coverage: null, provisional: true, source: 'synthetic' },
    })));
    const toolbar = host.querySelector<HTMLElement>('[data-configuration-toolbar]');
    expect(toolbar).not.toBeNull();
    expect(toolbar!.classList.contains('flex-wrap')).toBe(true);
    const summary = host.querySelector('[data-configuration-summary]')!;
    const search = host.querySelector('input[type="search"]')!;
    expect(summary.closest('[data-configuration-toolbar]')).toBe(toolbar);
    expect(search.closest('[data-configuration-toolbar]')).toBe(toolbar);
    expect(toolbar!.textContent).toContain('잠정');
    for (const label of ['필터 추가', '같은 값 묶기', '차이 없는 설비 숨기기', '단계 순서', '열 선택', '내보내기']) {
      const button = [...host.querySelectorAll('button')].find(node => node.getAttribute('aria-label') === label || node.textContent?.trim() === label);
      expect(button, label).toBeDefined();
      expect(button!.closest('[data-configuration-toolbar]'), label).toBe(toolbar);
    }
    expect(host.querySelector('[role="group"][aria-label="강조"]')).toBeNull();
  });
  it('FIX3 offers every declared filter field from the toolbar 필터 추가', async () => {
    await mount();
    const add = [...host.querySelectorAll('button')].find(node => node.getAttribute('aria-label') === '필터 추가' || node.textContent?.trim() === '필터 추가')!;
    await act(async () => { add.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })); add.click(); });
    const picks = [...document.querySelectorAll('[data-filter-pick]')].map(node => node.getAttribute('data-filter-pick'));
    expect(picks.sort()).toEqual(filterDeclarations(PHOTO_EQUIPMENT).map(field => field.id).sort());
  });
  it.each(['열 선택', '고급 조건'])('UX-2 names the %s popover for screen readers', async label => {
    await mount();
    const trigger = [...host.querySelectorAll('button')].find(node => node.getAttribute('aria-label') === label || node.textContent?.trim() === label)!;
    expect(trigger).toBeDefined();
    await act(async () => { trigger.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })); trigger.click(); });
    expect(document.querySelector(`[role="dialog"][aria-label="${label}"]`)).not.toBeNull();
  });
  it('FIX3 clears matrix emphasis, selection and grouping on search without replacing the toolbar', async () => {
    const requests = await mount();
    const toolbar = host.querySelector('[data-configuration-toolbar]');
    const input = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    act(() => host.querySelector<HTMLElement>('[data-matrix-row="cfg-000000"] [data-matrix-column="PHOTO0108"]')!.focus());
    act(() => [...host.querySelectorAll('button')].find(button => button.textContent === '같은 값 강조')!.click());
    expect(host.querySelector('[role="group"][aria-label="강조"]')).not.toBeNull();
    act(() => [...host.querySelectorAll('button')].find(button => button.textContent === '같은 값 묶기')!.click());
    act(() => input.focus());
    act(() => typeSearch(input, 'Pressure'));
    await settleQueries();
    expect(host.querySelector('[data-configuration-toolbar]')).toBe(toolbar);
    expect(document.activeElement).toBe(input);
    expect(host.querySelector('[role="group"][aria-label="강조"]')).toBeNull();
    expect([...host.querySelectorAll('button')].find(button => button.textContent === '같은 값 묶기')!.getAttribute('aria-pressed')).toBe('false');
    expect(host.querySelector('[data-matrix-column][aria-selected="true"]')).toBeNull();
    expect(requests.mock.calls.at(-1)?.[0].params).toMatchObject({ q: 'Pressure', offset: 0, expanded: [] });
  });
  it('K1 registers the real Apply manifest with HW Time Context keys and no menu-owned equipment picker', async () => {
    expect(manifests[0].context).toEqual(contextCapabilities(CONFIGURATION_CONTEXT));
    expect(manifests[0].query).toMatchObject({ mode: 'apply', required: { anyContext: CONFIGURATION_TARGET_KEYS } });
    expect(configurationTreeEndpoint.context).toEqual(CONFIGURATION_CONTEXT);
    expect(SAVED_VIEW_SUPPORT.contextKeys).toEqual([...CONFIGURATION_CONTEXT_KEYS]);
    expect(SAVED_VIEW_SUPPORT.menuSchemaVersion).toBe(2);
    const requests = await mount();
    expect(requests).toHaveBeenCalled();
    expect(host.textContent).not.toContain('아직 조회하지 않았습니다');
    expect([...host.querySelectorAll('button')].filter(button => button.textContent === '비교 실행')).toHaveLength(0);
    expect(controls.fields.map(field => field.key)).toEqual(['mode', 'asOf']);
    expect(() => createRegistry({ ...assembly, menus: [...manifests, sourceMenu] })).not.toThrow();
  });
  it('stays idle when only Scope is provided and no target Context key is set', async () => {
    window.history.replaceState(null, '', '/mars/configuration?v=1&scopeId=MEM');
    const menuQuery = vi.fn(async ({ params: query }: { endpoint: string; params: unknown }) => ok(windowPage(query as TreeParams)));
    const session = testSession(['analytics:view']);
    const adapter = testAdapter({ session: () => session, menuQuery });
    await act(async () => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Configuration /><DraftProbe /></PlatformProvider></I18nProvider>));
    await settleQueries();
    expect(host.textContent).toContain('아직 조회하지 않았습니다');
    expect(menuQuery).not.toHaveBeenCalled();
  });
  it('C4 keeps target selection edits in the kernel draft and commits them only on Apply', async () => {
    const requests = await mount();
    act(() => draft.setDraftGlobal({ selection: ['PHOTO0103', 'PHOTO0108'] }));
    expect(new URLSearchParams(window.location.search).getAll('selectedEquipmentIds')).toEqual([]);
    expect(requests.mock.calls.at(-1)?.[0].context?.selection).toBeNull();
    act(() => draft.apply());
    await settleQueries();
    expect(new URLSearchParams(window.location.search).getAll('selectedEquipmentIds')).toEqual(['PHOTO0103', 'PHOTO0108']);
    expect(requests.mock.calls.at(-1)?.[0].context?.selection).toEqual(['PHOTO0103', 'PHOTO0108']);
  });
  it('C3 keeps the search input and focus during multi-character queries, including empty results', async () => {
    window.history.replaceState(null, '', '/mars/configuration?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00&status=all');
    await mount();
    const input = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    act(() => input.focus());
    for (const value of ['P', 'Pr', 'Pressure', 'not-a-synthetic-item']) {
      act(() => typeSearch(input, value));
      await settleQueries();
      expect(host.querySelector('input[type="search"]')).toBe(input);
      expect(document.activeElement).toBe(input);
      expect(input.value).toBe(value);
    }
  });
  it('C1 retains the real matrix, focus and matching columns across a delayed window beyond 80 rows', async () => {
    window.history.replaceState(null, '', '/mars/configuration?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00&status=all&levels=module,category');
    let complete: ((value: ApiResponse<unknown>) => void) | undefined;
    let pending: TreeParams | undefined;
    const requests = vi.fn(async ({ params: query }: { endpoint: string; params: unknown }): Promise<ApiResponse<unknown>> => {
      const next = query as TreeParams;
      if (next.offset > 0) { pending = next; return new Promise(resolve => { complete = resolve; }); }
      return ok(windowPage(next, FULL_TREE));
    });
    await mount(requests);
    const viewport = host.querySelector<HTMLElement>('[data-matrix-viewport]')!;
    const cell = host.querySelector<HTMLElement>('[data-matrix-row="cfg-000000"] [data-matrix-column="PHOTO0108"]')!;
    act(() => cell.focus());
    act(() => [...host.querySelectorAll('button')].find(button => button.textContent === '같은 값 강조')!.click());
    act(() => [...host.querySelectorAll('button')].find(button => button.textContent === '이 설비만 보기')!.click());
    const headers = () => [...viewport.querySelectorAll('[role="columnheader"]')].map(node => node.textContent);
    const before = headers();
    expect(before).toContain('PHOTO0108'); expect(before).not.toContain('PHOTO0103');
    act(() => cell.focus());
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 32 * 100 });
    act(() => cell.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true })));
    await settleQueries();
    expect(pending!.offset).toBeGreaterThanOrEqual(TREE_WINDOW);
    expect(host.querySelector('[data-matrix-viewport]')).toBe(viewport);
    expect(document.activeElement).toBe(cell);
    expect(viewport.getAttribute('aria-busy')).toBe('true');
    expect(headers()).toEqual(before);
    const data: TreePage = windowPage(pending!, FULL_TREE);
    await act(async () => complete!(ok(data)));
    await settleQueries();
    expect(host.querySelector('[data-matrix-viewport]')).toBe(viewport);
    expect(viewport.getAttribute('aria-busy')).toBe('false');
    expect(viewport.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.getAttribute('data-matrix-column')).toBe('PHOTO0108');
    expect(headers()).toEqual(before);
  });
  it.each(['export', 'row'] as const)('C5 blocks stale %s actions until the requested search arrives', async action => {
    let complete: ((value: ApiResponse<unknown>) => void) | undefined;
    const requests = await mount(vi.fn(async ({ endpoint, params: query }: { endpoint: string; params: unknown }): Promise<ApiResponse<unknown>> => {
      const params = query as TreeParams;
      if (endpoint === configurationTreeEndpoint.id && params.q) return new Promise(resolve => { complete = resolve; });
      if (endpoint === configurationDetailEndpoint.id) return { ...ok(null), outcome: 'error', message: 'Item is outside the filtered result' };
      return ok(windowPage(params));
    }));
    const input = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    const exportButton = host.querySelector<HTMLButtonElement>('button[aria-label="내보내기"]')!;
    expect(exportButton.disabled).toBe(false);
    act(() => typeSearch(input, 'Pressure'));
    await settleQueries();
    expect(complete).toBeDefined();
    expect(host.querySelector('[data-matrix-viewport]')?.getAttribute('aria-busy')).toBe('true');
    if (action === 'export') {
      expect(exportButton.disabled).toBe(true);
    } else {
      const cell = host.querySelector<HTMLElement>('[data-matrix-row="cfg-000000"] [data-matrix-column="PHOTO0108"]')!;
      act(() => { cell.focus(); cell.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
      await settleQueries();
      expect(requests.mock.calls.map(([request]) => request.endpoint)).not.toContain(configurationDetailEndpoint.id);
      expect(new URLSearchParams(window.location.search).has('trendItem')).toBe(false);
      expect(host.querySelector('[data-matrix-column][aria-selected="true"]')).toBeNull();
    }
    const params = requests.mock.calls.find(([request]) => (request.params as TreeParams).q === 'Pressure')![0].params as TreeParams;
    await act(async () => complete!(ok(windowPage(params))));
    await settleQueries();
    expect(exportButton.disabled).toBe(false);
  });
  it('C5 cancels an in-flight export and ignores its late refusal on a new search', async () => {
    let complete: ((value: ApiResponse<unknown>) => void) | undefined;
    let exportSignal: AbortSignal | undefined;
    await mount(vi.fn(async ({ endpoint, params: query }: { endpoint: string; params: unknown }, signal?: AbortSignal): Promise<ApiResponse<unknown>> => {
      if (endpoint !== configurationExportEndpoint.id) return ok(windowPage(query as TreeParams));
      exportSignal = signal;
      return new Promise(resolve => { complete = resolve; });
    }));
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="내보내기"]')!.click());
    await settleQueries();
    expect(complete).toBeDefined();
    expect(exportSignal?.aborted).toBe(false);
    act(() => typeSearch(host.querySelector<HTMLInputElement>('input[type="search"]')!, 'Pressure'));
    await settleQueries();
    await act(async () => complete!({ outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'stale-export', message: 'Previous search refused' }));
    await settleQueries();
    expect(host.textContent).not.toContain('내보내기를 완료하지 못했습니다');
    expect(host.querySelector('output')?.textContent).not.toContain('stale-export');
    expect(exportSignal?.aborted).toBe(true);
  });
  it.each(['error', 'forbidden'] as const)('C2 retains SDK refusal guidance for %s export envelopes', async outcome => {
    window.history.replaceState(null, '', '/mars/configuration?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00&status=all');
    const reason = `Export exceeds ${EXPORT_LIMIT} rows`;
    await mount(vi.fn(async ({ endpoint: id, params: query }: { endpoint: string; params: unknown }): Promise<ApiResponse<unknown>> => id.endsWith('export')
      ? { outcome, data: null, assessments: [], trust: null, correlationId: 'cap-reason', message: reason }
      : ok(windowPage(query as TreeParams))));
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="내보내기"]')!.click());
    await settleQueries();
    if (outcome === 'error') {
      expect(host.querySelector('output')!.textContent).toContain(reason);
      expect(host.querySelector('output')!.textContent).toContain('cap-reason');
    } else {
      // The SDK intentionally redacts forbidden server details, retaining its permission guidance.
      expect(host.querySelector('output')!.textContent).toContain('접근 권한');
    }
    expect(host.textContent).toContain('10,000');
    expect(host.textContent).toContain('조건');
  });
  it('K3 pads the emphasis bar to the same inset as the summary', async () => {
    window.history.replaceState(null, '', '/mars/configuration?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00&status=all');
    await mount();
    act(() => host.querySelector<HTMLElement>('[data-matrix-row="cfg-000000"] [data-matrix-column="PHOTO0108"]')!.focus());
    act(() => [...host.querySelectorAll('button')].find(button => button.textContent === '같은 값 강조')!.click());
    const bar = host.querySelector('[role="group"][aria-label="강조"]')!;
    expect(bar.parentElement!.classList.contains('px-2')).toBe(true);
    const summary = host.querySelector('[data-configuration-summary]')!;
    expect(summary.classList.contains('px-2')).toBe(false);
    expect(summary.closest('[data-configuration-toolbar]')!.classList.contains('px-2')).toBe(true);
  });
  const LEGACY = 'equipment=EQ01,EQ02';
  const LEGACY_NOTE = '옛 설비 선택은 옮길 수 없어 뺐습니다. 조회 조건에서 비교 대상을 고르세요';
  const BASE = '/mars/configuration?v=1&scopeId=MEM';
  const PERIOD_QUERY = '&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00&status=all';
  const hasResetButton = () => [...host.querySelectorAll('button')].some(button => button.textContent?.includes('초기화'));
  it('replaces away legacy equipment on mount, runs the query with remaining conditions, and keeps a dismissible note (#3485)', async () => {
    window.history.replaceState(null, '', `${BASE}&roomNames=PHOTO${PERIOD_QUERY}&mode=all&${LEGACY}`);
    const historyBefore = window.history.length;
    const requests = await mount();
    const params = new URLSearchParams(window.location.search);
    expect(params.has('equipment')).toBe(false);
    expect(window.history.length).toBe(historyBefore);
    expect(params.get('roomNames')).toBe('PHOTO');
    expect(params.get('from')).toBe('2026-11-16T00:00:00');
    expect(params.get('to')).toBe('2026-11-18T00:00:00');
    expect(params.get('status')).toBe('all');
    expect(params.get('mode')).toBe('all');
    expect(requests).toHaveBeenCalled();
    const treeCall = requests.mock.calls.find(([request]) => request.endpoint === configurationTreeEndpoint.id)?.[0];
    expect(treeCall?.params).toMatchObject({ mode: 'all', status: 'all' });
    expect(treeCall?.context).toMatchObject({ roomNames: ['PHOTO'], from: '2026-11-16T00:00:00', to: '2026-11-18T00:00:00' });
    expect(requests.mock.calls.flatMap(([request]) => Object.keys(request.params ?? {}))).not.toContain('equipment');
    expect(host.textContent!.split(LEGACY_NOTE).length - 1).toBe(1);
    expect(host.querySelector('[role="status"]')?.textContent).toContain(LEGACY_NOTE);
    expect(host.textContent).not.toContain('필터 값이 올바르지 않습니다');
    expect(hasResetButton()).toBe(false);
    const dismiss = host.querySelector<HTMLButtonElement>('[role="status"] button');
    expect(dismiss).not.toBeNull();
    act(() => dismiss!.click());
    expect(host.textContent).not.toContain(LEGACY_NOTE);
  });
  it('keeps the legacy equipment note through panel changes and clears it when applied conditions change (#3485)', async () => {
    window.history.replaceState(null, '', `${BASE}&roomNames=PHOTO${PERIOD_QUERY}&${LEGACY}`);
    await mount();
    expect(host.textContent).toContain(LEGACY_NOTE);
    await act(async () => platform.setPage({ trendItem: 'cfg-000000' }));
    expect(host.textContent).toContain(LEGACY_NOTE);
    await act(async () => platform.setPage({ status: 'diff' }));
    await settleQueries();
    expect(host.textContent).not.toContain(LEGACY_NOTE);
    await act(async () => platform.setPage({ status: 'all' }));
    await settleQueries();
    expect(host.textContent).not.toContain(LEGACY_NOTE);
  });
  it('preserves an in-set ref when quietly removing legacy equipment (#3485)', async () => {
    window.history.replaceState(null, '', `${BASE}&roomNames=PHOTO${PERIOD_QUERY}&mode=reference&ref=PHOTO0105&${LEGACY}`);
    const historyBefore = window.history.length;
    const requests = await mount();
    const params = new URLSearchParams(window.location.search);
    expect(params.has('equipment')).toBe(false);
    expect(window.history.length).toBe(historyBefore);
    expect(params.get('mode')).toBe('reference');
    expect(params.get('ref')).toBe('PHOTO0105');
    expect(params.get('roomNames')).toBe('PHOTO');
    expect(params.get('from')).toBe('2026-11-16T00:00:00');
    expect(params.get('to')).toBe('2026-11-18T00:00:00');
    const treeCall = requests.mock.calls.find(([request]) => request.endpoint === configurationTreeEndpoint.id)?.[0];
    expect(treeCall?.params).toMatchObject({ mode: 'reference', ref: 'PHOTO0105', status: 'all' });
    expect(host.textContent!.split(LEGACY_NOTE).length - 1).toBe(1);
    expect(host.textContent).not.toContain('필터 값이 올바르지 않습니다');
    expect(hasResetButton()).toBe(false);
    const headers = [...host.querySelectorAll('[role="columnheader"]')].map(node => node.textContent);
    expect(headers[2]).toContain('PHOTO0105');
    expect(headers[2]).toContain('기준');
  });
  it('removes legacy equipment via replace while an out-of-set ref keeps its normal invalid-key recovery (#3485)', async () => {
    window.history.replaceState(null, '', `${BASE}&roomNames=PHOTO${PERIOD_QUERY}&${LEGACY}&mode=reference&ref=EQ03`);
    const historyBefore = window.history.length;
    const menuQuery = vi.fn(async ({ params: query, context }: { endpoint: string; params: unknown; context?: Partial<GlobalContext> }): Promise<ApiResponse<unknown>> => {
      const p = query as TreeParams;
      const units = resolvedFor(context);
      if (p.ref !== undefined && !units.includes(p.ref)) {
        return { outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'bad-ref', message: REF_OUTSIDE_CONTEXT };
      }
      return ok(windowPage(p, 3, units));
    });
    const session = testSession(['analytics:view']);
    const adapter = testAdapter({ session: () => session, menuQuery });
    await act(async () => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Configuration /><DraftProbe /></PlatformProvider></I18nProvider>));
    await settleQueries();
    await vi.waitFor(() => expect(host.textContent).toContain('EQ03'));
    const params = new URLSearchParams(window.location.search);
    expect(params.has('equipment')).toBe(false);
    expect(window.history.length).toBe(historyBefore);
    expect(params.get('ref')).toBe('EQ03');
    expect(params.get('mode')).toBe('reference');
    expect(params.get('roomNames')).toBe('PHOTO');
    expect(host.querySelector('[data-matrix-viewport]')).toBeNull();
    expect(host.textContent).toContain('필터 값이 올바르지 않습니다');
    expect(host.textContent).not.toContain('옛 설비 선택은 복원할 수 없습니다');
    expect(host.textContent!.split(LEGACY_NOTE).length - 1).toBe(1);
    const recover = [...host.querySelectorAll('button')].find(button => button.textContent?.includes('되돌리기') || button.textContent?.includes('초기화'))!;
    expect(recover).toBeDefined();
    await act(async () => recover.click());
    await settleQueries();
    await vi.waitFor(() => expect(host.querySelector('[data-matrix-viewport]')).not.toBeNull());
    expect(new URLSearchParams(window.location.search).has('ref')).toBe(false);
    expect(new URLSearchParams(window.location.search).has('equipment')).toBe(false);
    expect(host.textContent).not.toContain(LEGACY_NOTE);
    expect(menuQuery.mock.calls.flatMap(([request]) => Object.keys(request.params ?? {}))).not.toContain('equipment');
    expect(menuQuery.mock.calls.at(-1)?.[0].params).not.toHaveProperty('eq');
    const headers = [...host.querySelectorAll('[role="columnheader"]')].map(node => node.textContent);
    expect(headers[2]).toContain('PHOTO0103');
    expect(headers[2]).toContain('기준');
  });
  it('removes legacy equipment via replace with no target and shows the normal target prompt with the note (#3485)', async () => {
    window.history.replaceState(null, '', `${BASE}${PERIOD_QUERY}&${LEGACY}`);
    const historyBefore = window.history.length;
    const requests = await mountAnswering(vi.fn(async ({ params: query, context }: { endpoint: string; params: unknown; context?: Partial<GlobalContext> }) => ok(windowPage(query as TreeParams, 3, resolvedFor(context)))));
    await vi.waitFor(() => expect(host.textContent).toContain('아직 조회하지 않았습니다'));
    const params = new URLSearchParams(window.location.search);
    expect(params.has('equipment')).toBe(false);
    expect(window.history.length).toBe(historyBefore);
    expect(params.get('from')).toBe('2026-11-16T00:00:00');
    expect(params.get('to')).toBe('2026-11-18T00:00:00');
    expect(params.get('status')).toBe('all');
    expect(requests).not.toHaveBeenCalled();
    expect(host.textContent).toContain('조회할 설비나 그룹을 선택하세요');
    expect(host.textContent!.split(LEGACY_NOTE).length - 1).toBe(1);
    expect(host.textContent).not.toContain('필터 값이 올바르지 않습니다');
    expect(hasResetButton()).toBe(false);
  });
  it('keeps the legacy note outside the query-bar editor region on a no-target old link, retains it after the first target apply, and clears it on dismissal or later changes (#3485)', async () => {
    const mountNoTarget = async () => {
      window.history.replaceState(null, '', `${BASE}${PERIOD_QUERY}&${LEGACY}`);
      const menuQuery = vi.fn(async ({ params: query, context }: { endpoint: string; params: unknown; context?: Partial<GlobalContext> }) => ok(windowPage(query as TreeParams, 3, resolvedFor(context))));
      const session = testSession(['analytics:view']);
      const adapter = testAdapter({ session: () => session, menuQuery });
      await act(async () => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} slots={{ contextBar: <section data-query-bar /> }}><Configuration /><DraftProbe /></PlatformProvider></I18nProvider>));
      await settleQueries();
      return menuQuery;
    };
    await mountNoTarget();
    const queryBar = host.querySelector('[data-query-bar]')!;
    const pageContent = host.querySelector('[data-platform-page-content]')!;
    const notice = [...host.querySelectorAll('[role="status"]')].find(node => node.textContent?.includes(LEGACY_NOTE));
    expect(notice).toBeDefined();
    expect(pageContent.contains(notice!)).toBe(false);
    expect(notice!.compareDocumentPosition(queryBar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    act(() => draft.setDraftGlobal({ roomNames: ['PHOTO'] }));
    await act(async () => draft.apply());
    await settleQueries();
    await vi.waitFor(() => expect(host.querySelector('[data-matrix-viewport]')).not.toBeNull());
    expect(host.textContent).toContain(LEGACY_NOTE);
    const dismiss = host.querySelector<HTMLButtonElement>('button[aria-label="안내 닫기"]');
    expect(dismiss).not.toBeNull();
    act(() => dismiss!.click());
    expect(host.textContent).not.toContain(LEGACY_NOTE);

    act(() => root.unmount());
    root = createRoot(host);
    await mountNoTarget();
    act(() => draft.setDraftGlobal({ roomNames: ['PHOTO'] }));
    await act(async () => draft.apply());
    await settleQueries();
    await vi.waitFor(() => expect(host.querySelector('[data-matrix-viewport]')).not.toBeNull());
    expect(host.textContent).toContain(LEGACY_NOTE);
    await act(async () => platform.setPage({ status: 'diff' }));
    await settleQueries();
    expect(host.textContent).not.toContain(LEGACY_NOTE);
  });
  const ONE_UNIT_PAGE = { equipment: ['PHOTO0103'], nodes: [], offset: 0, totalVisible: 0, totalItems: 0, expanded: ['collapsed'], sameColumns: [], firstItem: null, counts: { all: 0, review: 0, diff: 0, violation: 0, missing: 0 } };
  const TOO_LARGE = { outcome: 'too_large' as const, data: null, assessments: [], trust: null, correlationId: 'too-large', message: 'fixed_equipment_limit: 22/20' };
  const buttonNamed = (label: string) => [...host.querySelectorAll('button')].find(node => node.textContent?.trim() === label);
  /** Mounts with every endpoint answering through `answer`; nothing waits for the matrix. Returns the request spy. */
  async function mountAnswering(answer: (request: { endpoint: string; params: unknown; context?: Partial<GlobalContext> }) => Promise<ApiResponse<unknown>>) {
    const menuQuery = vi.fn(answer);
    const session = testSession(['analytics:view']);
    const adapter = testAdapter({ session: () => session, menuQuery });
    await act(async () => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Configuration /></PlatformProvider></I18nProvider>));
    await settleQueries();
    return menuQuery;
  }
  it.each(['', '&axis=equipment'])('shows fewer than two units as a precondition on the %s axis: no comparison counts, no zero-result wording', async axis => {
    window.history.replaceState(null, '', `${BASE}&selectedEquipmentIds=PHOTO0103${PERIOD_QUERY}${axis}`);
    const requests = vi.fn(async (_request: { endpoint: string }) => ({ ...ok(ONE_UNIT_PAGE), outcome: 'empty' as const }));
    const session = testSession(['analytics:view']);
    const adapter = testAdapter({ session: () => session, menuQuery: requests });
    await act(async () => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Configuration /></PlatformProvider></I18nProvider>));
    await settleQueries();
    await vi.waitFor(() => expect(host.textContent).toContain('설비를 2대 이상 선택하세요'));
    expect(host.textContent!.split('설비를 2대 이상 선택하세요').length - 1).toBe(1);
    expect(host.textContent).not.toContain('확인 필요 0');
    expect(host.textContent).not.toContain('결과가 0건');
    expect(host.querySelector('[data-matrix-viewport]')).toBeNull();
    expect(buttonNamed('조건 열기')).toBeDefined();
    expect(requests.mock.calls.map(([request]) => request.endpoint)).toEqual(axis ? [configurationTreeEndpoint.id, configurationPivotEndpoint.id] : [configurationTreeEndpoint.id]);
  });
  it('names the limit of an over-20 refusal and keeps the way back to the conditions', async () => {
    window.history.replaceState(null, '', `${BASE}&roomNames=PHOTO&roomNames=ETCH${PERIOD_QUERY}`);
    await mountAnswering(async () => TOO_LARGE);
    await vi.waitFor(() => expect(host.textContent).toContain('조회 범위가 너무 큽니다'));
    expect(host.textContent).toContain('최대 20대');
    expect(host.textContent).toContain('22대');
    expect(host.textContent!.split('조회 범위가 너무 큽니다').length - 1).toBe(1);
  });
  it('keeps a real zero-result search distinguishable from the precondition', async () => {
    window.history.replaceState(null, '', `${BASE}&selectedEquipmentIds=PHOTO0103&selectedEquipmentIds=PHOTO0105${PERIOD_QUERY}&q=not-a-synthetic-item`);
    const requests = vi.fn(async () => ({ ...ok({ ...ONE_UNIT_PAGE, equipment: ['PHOTO0103', 'PHOTO0105'] }), outcome: 'empty' as const }));
    const session = testSession(['analytics:view']);
    const adapter = testAdapter({ session: () => session, menuQuery: requests });
    await act(async () => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Configuration /></PlatformProvider></I18nProvider>));
    await vi.waitFor(() => expect(host.textContent).toContain('조건에 맞는 결과가 없습니다'));
    expect(host.textContent).not.toContain('설비를 2대 이상 선택하세요');
  });
  it.each([
    { name: 'fewer than two units', answer: async () => ({ ...ok(ONE_UNIT_PAGE), outcome: 'empty' as const }), shown: '설비를 2대 이상 선택하세요' },
    { name: 'over twenty units', answer: async () => TOO_LARGE, shown: '최대 20대' },
  ])('runs no lent trend, comparison or history query outside the population gate ($name) and shows the same state in each panel', async ({ answer, shown }) => {
    window.history.replaceState(null, '', `${BASE}&selectedEquipmentIds=PHOTO0103${PERIOD_QUERY}&trendItem=cfg-000000&hwTrendItem=cfg-000000`);
    const requests = await mountAnswering(answer);
    await vi.waitFor(() => expect(host.querySelector('[data-configuration-trend]')?.textContent).toContain(shown));
    expect(host.querySelector('[data-configuration-lent-hwtime]')?.textContent).toContain(shown);
    expect(host.querySelectorAll('[aria-busy="true"]')).toHaveLength(0);
    expect(requests.mock.calls.map(([request]) => request.endpoint)).toEqual([configurationTreeEndpoint.id]);
  });
  it.each([
    { name: 'search query', extra: '&q=Pressure' },
    { name: 'value filter', extra: '&filter=value.PHOTO0103.number%3Agt%3A0' },
  ] as const)('treats explicit empty selection with a $name as the fewer-than-two precondition with no lending and no busy history (#3485)', async ({ extra }) => {
    registerLentPanel('hw-time/trend', SourceTrend);
    window.history.replaceState(null, '', `${BASE}&equipmentSelection=none${PERIOD_QUERY}${extra}&trendItem=cfg-000000&hwTrendItem=cfg-000000`);
    const requests = await mountAnswering(async ({ endpoint }) => {
      if (endpoint === configurationLendingEndpoint.id) return ok(lendingFixture({ itemId: 'cfg-000000' }));
      // Shared mock server explicit-empty shortcut (06 §19): payload-free empty reply.
      return { ...ok(null), outcome: 'empty' as const };
    });
    await vi.waitFor(() => expect(host.querySelector('[data-configuration-trend]')?.textContent).toContain('설비를 2대 이상 선택하세요'));
    expect(host.textContent).not.toContain('조건에 맞는 결과가 없습니다');
    expect(host.querySelector('[data-configuration-lent-hwtime]')?.textContent).toContain('설비를 2대 이상 선택하세요');
    expect(host.querySelectorAll('[aria-busy="true"]')).toHaveLength(0);
    expect(requests.mock.calls.filter(([req]) => req.endpoint === configurationLendingEndpoint.id)).toHaveLength(0);
    expect(requests.mock.calls.filter(([req]) => req.endpoint === configurationHistoryEndpoint.id)).toHaveLength(0);
    expect(requests.mock.calls.filter(([req]) => req.endpoint === sourceRuns.id)).toHaveLength(0);
  });
  it('renders equipment IDs that spell the structural column names beside the structural columns', async () => {
    const units = ['identity', 'status', 'PHOTO0103'];
    window.history.replaceState(null, '', `${BASE}&selectedEquipmentIds=identity&selectedEquipmentIds=status&selectedEquipmentIds=PHOTO0103${PERIOD_QUERY}`);
    await mount(vi.fn(async ({ params: query }: { endpoint: string; params: unknown }) => ok(windowPage(query as TreeParams, 3, units))));
    const headers = [...host.querySelectorAll('[role="columnheader"]')].map(node => node.textContent);
    expect(headers.slice(2)).toEqual(['identity', 'status', 'PHOTO0103']);
    expect(headers[0]).toContain('Module / Category / Item / Filename');
    const statusCell = host.querySelector<HTMLElement>('[data-matrix-row="cfg-000000"] [data-matrix-column="status"]')!;
    expect(statusCell.textContent).toBe('120');
    await act(async () => statusCell.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await settleQueries();
    expect(statusCell.getAttribute('aria-selected')).toBe('true');
    expect(host.querySelector('[data-matrix-row="cfg-000000"] [data-matrix-column=":status"]')?.textContent).toContain('차이');
  });
});

function SlotHost() { const slot = useDetailPanelSlotHost(); return <aside ref={slot.ref} data-test-slot />; }
describe('Configuration item drawer follows the selection (#2525)', () => {
  const group = { id: 'group:PM1', label: 'PM1', level: 0, kind: 'group', hasChildren: true, expanded: true, differences: 3 } as unknown as TreeRow;
  const named = (row: TreeRow): TreeRow => ({ ...row, item: { ...row.item!, item: `Item ${row.id}` } });
  async function mountDrawer() {
    const menuQuery = vi.fn(async ({ endpoint, params: query }: { endpoint: string; params: unknown }): Promise<ApiResponse<unknown>> => {
      const { focus } = query as { focus?: string };
      if (endpoint === 'configuration.detail') return focus === 'cfg-000001' ? new Promise(() => {}) : ok(named(windowPage({ ...(query as TreeParams), offset: Number(focus!.slice(4)) }, FULL_TREE).nodes[0]!).item);
      const page = windowPage(query as TreeParams, FULL_TREE);
      return ok({ ...page, nodes: [group, ...page.nodes.map(named)] });
    });
    const session = testSession(['analytics:view']);
    const adapter = testAdapter({ session: () => session, menuQuery });
    await act(async () => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><DetailPanelSlotProvider><Configuration /><SlotHost /></DetailPanelSlotProvider></PlatformProvider></I18nProvider>));
    await settleQueries();
    await vi.waitFor(() => expect(host.querySelector('[data-matrix-row="cfg-000001"]'), host.textContent ?? '').not.toBeNull());
  }
  const cell = (row: string, column: string) => host.querySelector<HTMLElement>(`[data-matrix-row="${row}"] [data-matrix-column="${column}"]`)!;
  const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent?.trim() === label);
  const slot = () => host.querySelector('[data-test-slot]')!;
  async function openDrawer() {
    act(() => cell('cfg-000000', 'PHOTO0103').focus());
    await act(async () => button('선택 상세 열기')!.click());
    await settleQueries();
    await vi.waitFor(() => expect(slot().textContent).toContain('비교 상세'));
  }
  it('moves the drawer header and «이력» to another selected item while its detail loads, showing real IDs in distribution and chips', async () => {
    await mountDrawer();
    await openDrawer();
    expect(slot().querySelector('h2')?.textContent).toBe('Item cfg-000000');
    expect(slot().textContent).toContain('PHOTO0108 125');
    expect(slot().textContent).toContain('선택 설비 (PHOTO0103)');
    expect(slot().textContent).not.toMatch(/EQ\d\d/);
    await act(async () => slot().querySelector<HTMLElement>('[role="tab"][id$="-trigger-distribution"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })));
    await vi.waitFor(() => expect(slot().textContent).toContain('PHOTO0103'));
    act(() => cell('cfg-000001', 'PHOTO0103').focus());
    await settleQueries();
    // Its detail is still loading: the header already names the selected item, not the row the drawer opened on.
    expect(slot().querySelector('h2')?.textContent).toBe('Item cfg-000001');
    await act(async () => slot().querySelector<HTMLElement>('[role="tab"][id$="-trigger-history"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })));
    await act(async () => button('추세 열기')!.click());
    expect(new URLSearchParams(window.location.search).get('trendItem')).toBe('cfg-000001');
  });
  it('closes the drawer when a group row is selected, so «이력» never opens a group', async () => {
    await mountDrawer();
    await openDrawer();
    act(() => cell('group:PM1', ':identity').focus());
    await settleQueries();
    expect(slot().textContent).not.toContain('비교 상세');
    expect(button('추세 열기')).toBeUndefined();
    expect(new URLSearchParams(window.location.search).get('trendItem')).toBeNull();
  });
});

describe('Configuration trend workspace', () => {
  beforeEach(() => {
    const context = {
      setTransform: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn(), strokeRect: vi.fn(), fillText: vi.fn(),
      beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(), save: vi.fn(), restore: vi.fn(),
      rect: vi.fn(), clip: vi.fn(), setLineDash: vi.fn(), measureText: vi.fn(() => ({ width: 40 })),
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D);
  });
  afterEach(() => vi.restoreAllMocks());
  const trend = () => host.querySelector('[data-configuration-trend]');
  const currentTrend = () => new URLSearchParams(window.location.search).get('trendItem');
  const leaf = () => host.querySelector<HTMLElement>('[data-matrix-row="cfg-000000"] [data-matrix-column=":identity"]')!;
  function mountTrend() {
    return mount(vi.fn(async ({ endpoint, params: query, context }: { endpoint: string; params: unknown; context?: Partial<GlobalContext> }) => {
      if (endpoint !== 'configuration.history') return ok(windowPage(query as TreeParams, 3, resolvedFor(context)));
      const { itemId, equipment } = query as { itemId: string; equipment: string[] };
      const string = itemId === 'cfg-000001';
      return ok({ item: string ? 'Valve Mode' : 'Pressure', valueType: string ? 'string' : 'number', series: equipment.map(eq => ({
        equipment: eq, points: [{ at: '2026-11-16T00:00:00Z', value: string ? 'AUTO' : 120 }],
      })) });
    }));
  }
  it.each(['dblclick', 'Enter'])('opens the numeric panel below the matrix with %s and closes it', async gesture => {
    await mountTrend();
    await act(async () => {
      leaf().focus();
      if (gesture === 'Enter') leaf().dispatchEvent(new KeyboardEvent('keydown', { key: gesture, bubbles: true }));
      else leaf().dispatchEvent(new MouseEvent(gesture, { bubbles: true }));
    });
    await settleQueries();
    await vi.waitFor(() => expect(trend()?.textContent).toContain('Pressure'));
    expect(leaf().compareDocumentPosition(trend()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(currentTrend()).toBe('cfg-000000');
    await vi.waitFor(() => expect(trend()?.querySelector('[data-configuration-numeric] [role="img"]')).toBeTruthy());
    expect(trend()?.textContent).toContain(`나머지 ${PHOTO_EQUIPMENT.length}대 · 동일`);
    await act(async () => trend()?.querySelector<HTMLButtonElement>('[aria-label="추세 닫기"]')!.click());
    expect(trend()).toBeNull();
    expect(currentTrend()).toBeNull();
    expect(leaf()).not.toBeNull();
  });
  it('restores a string trend from a saved-view page key and reads all applied equipment', async () => {
    const url = new URL(window.location.href);
    url.searchParams.delete('roomNames');
    url.searchParams.append('selectedEquipmentIds', 'PHOTO0103');
    url.searchParams.append('selectedEquipmentIds', 'PHOTO0108');
    url.searchParams.set('trendItem', 'cfg-000001');
    url.searchParams.set('hideSameCols', '1');
    window.history.replaceState(null, '', url);
    const calls = await mountTrend();
    await vi.waitFor(() => expect(trend()?.querySelector('[data-lane-scroll]')).toBeTruthy());
    expect(trend()?.textContent).toContain('AUTO');
    // #2792: the table's state cells carry the value through `formatState`, not the bare lane rank.
    act(() => trend()!.querySelector<HTMLButtonElement>('button[aria-label="표로 보기"]')!.click());
    expect([...trend()!.querySelectorAll('tbody tr')].map(row => row.querySelectorAll('td')[3]?.textContent)).toContain('AUTO');
    expect(SAVED_VIEW_SUPPORT.pageKeys).toContain('trendItem');
    expect(calls).toHaveBeenCalledWith(expect.objectContaining({
      endpoint: 'configuration.history', params: { itemId: 'cfg-000001', equipment: ['PHOTO0103', 'PHOTO0108'] },
      context: expect.objectContaining({ from: '2026-11-16T00:00:00', to: '2026-11-18T00:00:00', selection: ['PHOTO0103', 'PHOTO0108'] }),
    }), expect.anything());
  });

  it('clears the chart on equipment Apply and ignores a late history reply', async () => {
    window.history.replaceState(null, '', '/mars/configuration?v=1&scopeId=MEM&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00&status=all&trendItem=cfg-000000&selectedEquipmentIds=PHOTO0103&selectedEquipmentIds=PHOTO0105');
    const reply = (item: string, equipment: string[]): ApiResponse<ConfigHistory> => ok({
      item, valueType: 'string', series: equipment.map(eq => ({
        equipment: eq, points: [{ at: '2026-11-16T00:00:00Z', value: item }],
      })),
    });
    let finishEarlier!: (response: ApiResponse<ConfigHistory>) => void;
    let finishCurrent!: (response: ApiResponse<ConfigHistory>) => void;
    const requests = await mount(vi.fn(async ({ endpoint, params: query, context }: { endpoint: string; params: unknown; context?: Partial<GlobalContext> }) => {
      if (endpoint !== 'configuration.history') return ok(windowPage(query as TreeParams, 3, resolvedFor(context)));
      const { equipment } = query as HistoryParams;
      if (equipment.includes('PHOTO0111')) return new Promise<ApiResponse<ConfigHistory>>(resolve => { finishCurrent = resolve; });
      if (equipment.includes('PHOTO0108')) return new Promise<ApiResponse<ConfigHistory>>(resolve => { finishEarlier = resolve; });
      return reply('Original', equipment);
    }));
    await vi.waitFor(() => expect(trend()?.querySelector('[data-lane-scroll]')).toBeTruthy());
    expect(trend()?.querySelector('h2')?.textContent).toBe('Original');
    const historyRequested = (equipment: string[]) => expect(requests).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: 'configuration.history', params: { itemId: 'cfg-000000', equipment } }), expect.anything(),
    );
    const applyEquipment = (equipment: string[]) => {
      act(() => draft.setDraftGlobal({ selection: equipment }));
      act(() => draft.apply());
    };
    applyEquipment(['PHOTO0103', 'PHOTO0108']);
    expect(trend()?.querySelector('[data-lane-scroll]')).toBeNull();
    await vi.waitFor(() => historyRequested(['PHOTO0103', 'PHOTO0108']));
    applyEquipment(['PHOTO0103', 'PHOTO0111']);
    await vi.waitFor(() => historyRequested(['PHOTO0103', 'PHOTO0111']));
    expect(trend()?.querySelector('[data-lane-scroll]')).toBeNull();
    await act(async () => finishCurrent(reply('Applied', ['PHOTO0103', 'PHOTO0111'])));
    await vi.waitFor(() => expect(trend()?.querySelector('[data-lane-scroll]')).toBeTruthy());
    await act(async () => finishEarlier(reply('Late', ['PHOTO0103', 'PHOTO0108'])));
    await settleQueries();
    expect(trend()?.querySelector('[data-lane-scroll]')).toBeTruthy();
    expect(trend()?.querySelector('h2')?.textContent).toBe('Applied');
    expect(trend()?.textContent).not.toContain('Late');
  });
});

describe('Configuration equipment axis', () => {
  let restoreGeometry: () => void;
  beforeEach(() => { restoreGeometry = stubCompactTableGeometry(); });
  afterEach(() => { restoreGeometry(); });
  const switchAxis = async (label: string) => {
    await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === label)!.click());
    await settleQueries();
  };
  const button = (label: string) => [...host.querySelectorAll('button')].find(node => node.textContent?.trim() === label || node.getAttribute('aria-label') === label);
  const swapped = () => host.querySelector('[role="grid"][aria-label="Configuration"]');
  const axisStatus = () => [...host.querySelectorAll('[role="status"]')].find(node => node.textContent?.includes('설비 기준'));
  const requestParams = (requests: ReturnType<typeof vi.fn>) => requests.mock.calls.filter(([input]) => input.endpoint === 'configuration.pivot').at(-1)?.[0].params;
  const pivot = (params: TreeParams, count = 2, equipment: readonly string[] = PHOTO_EQUIPMENT) => {
    const items = windowPage({ ...params, offset: 0 }, 3, equipment).nodes.slice(0, count).map(node => node.item!);
    const columns = items.map(({ values: _values, ...metadata }, index) => {
      const item = index === 0 ? 'Pressure' : 'Vacuum';
      return { ...metadata, item, key: `PM1 / Gas / ${item} / ${metadata.filename}` };
    });
    const rows = equipment.map(id => ({ id, values: Object.fromEntries(items.map(item => [item.id, item.values[id]])) }));
    return { over: false, count, equipment: [...equipment], columns, rows };
  };

  it('preserves applied Context when toggling the axis and applying a reference comparison (#3485)', async () => {
    const units = ['PHOTO0103', 'PHOTO0105'];
    const url = new URL(window.location.href);
    url.searchParams.append('lineNames', 'L2');
    units.forEach(id => url.searchParams.append('selectedEquipmentIds', id));
    url.searchParams.set('ppid', 'PPID-KEEP');
    url.searchParams.append('recipeIds', 'RCP-01');
    window.history.replaceState(null, '', url);
    await mount(vi.fn(async ({ endpoint, params, context }: { endpoint: string; params: unknown; context?: Partial<GlobalContext> }) => {
      const selected = resolvedFor(context);
      return ok(endpoint === 'configuration.pivot' ? pivot(params as TreeParams, 2, selected) : windowPage(params as TreeParams, 3, selected));
    }));
    const before = platform.global;
    expect(before).toMatchObject({ lineNames: ['L2'], selection: units, ppid: 'PPID-KEEP', recipeIds: ['RCP-01'] });
    const expectContext = () => {
      expect(platform.global).toEqual(before);
      expect(parseQuery(window.location.search).global).toEqual(before);
    };
    const choose = (key: 'mode' | 'ref', value: string) => {
      const field = controls.fields.find(control => control.key === key);
      assert(field?.kind === 'custom', `Missing ${key} control`);
      const select = field.content as ReactElement<{ onValueChange: (next: string) => void }>;
      act(() => select.props.onValueChange(value));
      expect(draft.draft.global).toEqual(before);
      expectContext();
    };

    choose('mode', 'reference');
    const pendingUnits = ['PHOTO0105', 'PHOTO0107'];
    act(() => draft.setDraftGlobal({ selection: pendingUnits }));
    await switchAxis('설비 기준');
    expect(platform.pageParam('axis')).toBe('equipment');
    expect(draft.draft.page).toContainEqual(['mode', 'reference']);
    expect(draft.draft.global).toEqual({ ...before, selection: pendingUnits });
    expectContext();
    act(() => draft.setDraftGlobal({ selection: units }));
    choose('ref', units[1]);
    await act(async () => draft.apply());
    expect(platform.pageParam('mode')).toBe('reference');
    expect(platform.pageParam('ref')).toBe(units[1]);
    expectContext();

    await switchAxis('항목 기준');
    expect(platform.pageParam('axis')).toBeNull();
    expectContext();
    act(() => button('차이 없는 설비 숨기기')!.click());
    expect(platform.pageParam('hideSameCols')).toBe('1');
    expectContext();
    act(() => typeSearch(host.querySelector<HTMLInputElement>('input[type="search"]')!, 'Pressure'));
    expect(platform.pageParam('q')).toBe('Pressure');
    expectContext();
    await settleQueries();
  });

  it('preserves the query draft and uses the applied equipment and filters on axis switch and Back', async () => {
    const requests = await mount(vi.fn(async ({ endpoint, params: query, context }: { endpoint: string; params: unknown; context?: Partial<GlobalContext> }) => {
      const params = query as TreeParams;
      const units = resolvedFor(context);
      return ok(endpoint === 'configuration.pivot' ? pivot(params, 2, units) : windowPage(params, 3, units));
    }));
    await act(async () => draft.setDraftGlobal({ selection: ['PHOTO0105', 'PHOTO0108'] }));
    await switchAxis('설비 기준');
    expect(draft.draft.global.selection).toEqual(['PHOTO0105', 'PHOTO0108']);
    expect(draft.dirty).toContain('selection');
    expect(requests.mock.calls.filter(([input]) => input.endpoint === 'configuration.pivot').at(-1)?.[0].context?.selection).toBeNull();
    expect(new URLSearchParams(window.location.search).get('axis')).toBe('equipment');
    await act(async () => window.history.back());
    await vi.waitFor(() => expect(new URLSearchParams(window.location.search).get('axis')).toBeNull());
    expect(host.querySelector('[data-matrix-viewport]')).not.toBeNull();
    expect(draft.draft.global.selection).toEqual(['PHOTO0105', 'PHOTO0108']);
  });

  it('restores a shared axis and filter, and announces the refused item count and axis', async () => {
    const requests = await mount(vi.fn(async ({ endpoint, params: query }) => {
      const params = query as TreeParams;
      return ok(endpoint === 'configuration.pivot' ? { over: true, count: 201 } : windowPage(params));
    }));
    await act(async () => {
      const url = new URL(window.location.href);
      url.searchParams.set('axis', 'equipment');
      url.searchParams.append('filter', 'module:equals:PM1');
      window.history.pushState(null, '', url);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await settleQueries();
    await vi.waitFor(() => expect(axisStatus()?.textContent).toBe('설비 기준'));
    expect([...host.querySelectorAll('[role="status"]')].some(node => node.textContent?.includes('항목 201개 · 최대 200개'))).toBe(true);
    expect(requestParams(requests)?.filters).toEqual([{ id: 'module', op: 'equals', value: 'PM1' }]);
    expect(swapped()).toBeNull();
  });

  it('rejects an unknown axis and leaves its URL intact for recovery', async () => {
    await mount();
    await act(async () => {
      window.history.pushState(null, '', window.location.href + '&axis=bogus');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(host.textContent).toContain('보기 축');
    expect(host.querySelector('[data-matrix-viewport]')).toBeNull();
    expect(new URLSearchParams(window.location.search).get('axis')).toBe('bogus');
  });

  it.each(['loading', 'error', 'empty'] as const)('shows the %s state for the pivot while retaining the toolbar', async state => {
    await mount(vi.fn(async ({ endpoint, params: query }) => {
      if (endpoint !== 'configuration.pivot') return ok(windowPage(query as TreeParams));
      if (state === 'loading') return new Promise(() => {});
      const result = state === 'empty' ? { over: false, count: 0, equipment: PHOTO_EQUIPMENT, rows: [], columns: [] } : null;
      return { ...ok(result), outcome: state };
    }));
    await switchAxis('설비 기준');
    const text = { loading: '불러오는 중', error: '데이터를 불러오지 못했습니다', empty: '조건에 맞는 결과가 없습니다' };
    await vi.waitFor(() => expect(host.textContent).toContain(text[state]));
    expect(button('단계 순서')).toBeDefined();
    expect(swapped()).toBeNull();
  });

  it('labels the last item cell in full and keeps hidden item-axis settings out of the pivot', async () => {
    const requests = await mount(vi.fn(async ({ endpoint, params: query }) => {
      const params = query as TreeParams;
      return ok(endpoint === 'configuration.pivot' ? pivot(params) : { ...windowPage(params), sameColumns: ['PHOTO0105'] });
    }));
    await act(async () => button('차이 없는 설비 숨기기')!.click());
    await act(async () => button('열 선택')!.click());
    const hidden = [...document.querySelectorAll('label')].find(label => label.textContent === 'PHOTO0108')?.querySelector('button');
    await act(async () => hidden!.click());
    await act(async () => hidden!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await act(async () => button('같은 값 묶기')!.click());
    await switchAxis('설비 기준');
    await vi.waitFor(() => expect(swapped()?.querySelector('[aria-label="PHOTO0103 · PM1 › Gas · Vacuum (config.cfg) · 120 · 일치"]')).toBeTruthy());
    const last = swapped()?.querySelector('[data-row-id="PHOTO0103"]')?.lastElementChild;
    expect(last?.getAttribute('aria-label')).toBe('PHOTO0103 · PM1 › Gas · Vacuum (config.cfg) · 120 · 일치');
    expect(last?.hasAttribute('title')).toBe(false);
    expect(swapped()?.querySelector('[data-row-id="PHOTO0105"]')).not.toBeNull();
    expect(swapped()?.querySelector('[data-row-id="PHOTO0108"]')).not.toBeNull();
    expect(requestParams(requests)).toEqual({
      mode: 'all', asOf: 'latest', status: 'all', q: '', coreOnly: false, levels: DEFAULT_LEVELS, filters: [],
    });
    for (const label of ['같은 값 묶기', '차이 없는 설비 숨기기', '열 선택', '내보내기']) expect(button(label)).toBeUndefined();
    await act(async () => typeSearch(host.querySelector<HTMLInputElement>('input[type="search"]')!, 'Pressure'));
    await settleQueries();
    expect(requestParams(requests)).toMatchObject({ q: 'Pressure' });
    await switchAxis('항목 기준');
    expect(button('같은 값 묶기')?.getAttribute('aria-pressed')).toBe('true');
    expect(button('차이 없는 설비 숨기기')?.getAttribute('aria-pressed')).toBe('true');
    await act(async () => button('같은 값 묶기')!.click());
    expect(host.querySelector('[data-matrix-column="PHOTO0105"]')).toBeNull();
    expect(host.querySelector('[data-matrix-column="PHOTO0108"]')).toBeNull();
  });

  it('keeps same-named categories under distinct module paths in the equipment headers', async () => {
    await mount(vi.fn(async ({ endpoint, params: query }) => {
      const params = query as TreeParams;
      if (endpoint !== 'configuration.pivot') return ok(windowPage(params));
      const result = pivot(params);
      const last = result.columns[1];
      return ok({ ...result, columns: [result.columns[0], { ...last, module: 'PM2', key: last.key.replace('PM1', 'PM2') }] });
    }));
    await switchAxis('설비 기준');
    await vi.waitFor(() => expect(swapped()).not.toBeNull());
    const headers = [...swapped()!.querySelectorAll('[role="columnheader"][aria-colspan]')];
    const categories = headers.filter(header => header.textContent === 'Gas');
    expect(categories).toHaveLength(2);
    expect(categories.map(header => header.getAttribute('data-column'))).toEqual(['group:["PM1","Gas"]', 'group:["PM2","Gas"]']);
  });

  it('opens detail and trend for the same item and equipment in both axes, clearing selection on switch', async () => {
    const menuQuery = vi.fn(async ({ endpoint, params: query }: { endpoint: string; params: unknown }): Promise<ApiResponse<unknown>> => {
      const params = query as TreeParams;
      if (endpoint === 'configuration.pivot') return ok(pivot(params));
      if (endpoint === 'configuration.detail') return ok(windowPage(params).nodes[0]?.item);
      if (endpoint === 'configuration.history') return { ...ok(null), outcome: 'empty' };
      return ok(windowPage(params));
    });
    const session = testSession(['analytics:view']);
    const adapter = testAdapter({ session: () => session, menuQuery });
    await act(async () => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><DetailPanelSlotProvider><Configuration /><SlotHost /></DetailPanelSlotProvider></PlatformProvider></I18nProvider>));
    await settleQueries();

    async function checkDrawerAndTrend(cell: HTMLElement, gesture: 'dblclick' | 'Enter') {
      await act(async () => { cell.focus(); cell.click(); });
      await act(async () => button('선택 상세 열기')!.click());
      await settleQueries();
      const slot = host.querySelector('[data-test-slot]')!;
      await vi.waitFor(() => expect(slot.textContent).toContain('선택 설비 (PHOTO0108)'));
      expect(slot.querySelector('h2')?.textContent).toBe('Pressure');
      expect(menuQuery).toHaveBeenLastCalledWith(expect.objectContaining({
        endpoint: 'configuration.detail', params: expect.objectContaining({ focus: 'cfg-000000' }),
      }), expect.anything());
      const close = slot.querySelector<HTMLButtonElement>('[aria-label="상세 닫기"]')!;
      await act(async () => close.click());
      await act(async () => cell.dispatchEvent(gesture === 'Enter' ? new KeyboardEvent('keydown', { key: gesture, bubbles: true }) : new MouseEvent(gesture, { bubbles: true })));
      await settleQueries();
      await vi.waitFor(() => expect(host.querySelector('[data-configuration-trend]')).not.toBeNull());
      const lastTrendCall = menuQuery.mock.calls.filter(([request]) => request.endpoint !== configurationLendingEndpoint.id).at(-1);
      expect(lastTrendCall).toEqual([expect.objectContaining({
        endpoint: 'configuration.history', params: { itemId: 'cfg-000000', equipment: PHOTO_EQUIPMENT },
      }), expect.anything()]);
      await act(async () => button('추세 닫기')!.click());
    }

    await vi.waitFor(() => expect(host.querySelector('[data-matrix-row="cfg-000000"] [data-matrix-column="PHOTO0108"]')).not.toBeNull());
    await checkDrawerAndTrend(host.querySelector('[data-matrix-row="cfg-000000"] [data-matrix-column="PHOTO0108"]')!, 'dblclick');
    await switchAxis('설비 기준');
    await vi.waitFor(() => expect(button('선택 상세 열기')?.disabled).toBe(true));
    await checkDrawerAndTrend(swapped()!.querySelector('[data-row-id="PHOTO0108"] [data-table-focus-column]')!, 'Enter');
    await switchAxis('항목 기준');
    expect(button('선택 상세 열기')?.disabled).toBe(true);
  });

  it('queries the same linked motion from the item and equipment axes', async () => {
    registerLentPanel('hw-time/trend', SourceTrend);
    const requests = await mount(withLending(async ({ endpoint, params: query }) => {
      const params = query as TreeParams;
      if (endpoint === sourceRuns.id) return { ...ok('linked motion'), assessments: [] };
      if (endpoint === 'configuration.pivot') return ok(pivot(params));
      if (endpoint === 'configuration.history') return { ...ok(null), outcome: 'empty' as const };
      return ok(windowPage(params));
    }));
    const itemCell = host.querySelector<HTMLElement>('[data-matrix-row="cfg-000000"] [data-matrix-column="PHOTO0108"]')!;
    await act(async () => { itemCell.focus(); itemCell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
    await vi.waitFor(() => expect(host.querySelector('[data-test-source-result]')?.textContent).toBe('linked motion'));
    const previous = requests.mock.calls.find(([request]) => request.endpoint === sourceRuns.id)![0];
    await act(async () => button('HW Time 추세 닫기')!.click());
    await switchAxis('설비 기준');
    await vi.waitFor(() => expect(swapped()).not.toBeNull());
    const equipmentCell = swapped()!.querySelector<HTMLElement>('[data-row-id="PHOTO0108"] [data-table-focus-column]')!;
    await act(async () => { equipmentCell.focus(); equipmentCell.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    await vi.waitFor(() => expect(host.querySelector('[data-test-source-result]')?.textContent).toBe('linked motion'));
    expect(requests.mock.calls.filter(([request]) => request.endpoint === sourceRuns.id).map(([request]) => request)).toEqual([previous, previous]);
    await act(async () => button('HW Time 추세 닫기')!.click());
    expect(document.activeElement).toBe(equipmentCell);
  });
});

it('binds a selected Configuration item to its Context equipment and opens both trends from the shared URL', async () => {
  registerLentPanel('hw-time/trend', SourceTrend);
  window.history.replaceState(null, '', '/mars/configuration?v=1&scopeId=MEM&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00&status=all&selectedEquipmentIds=PHOTO0103&selectedEquipmentIds=PHOTO0108&trendItem=cfg-000000');
  const endpointRequests = await mount(withLending(async ({ endpoint, params, context }) => {
    if (endpoint === 'configuration.tree') return ok(windowPage(params as TreeParams, 3, resolvedFor(context)));
    if (endpoint === 'configuration.history') return { ...ok(null), outcome: 'empty' as const };
    return ok(null);
  }));
  await vi.waitFor(() => expect(host.querySelector('[data-configuration-lent-hwtime]')).not.toBeNull());
  expect(host.querySelector('[data-configuration-trend]')).not.toBeNull();
  expect(endpointRequests).toHaveBeenCalledWith(expect.objectContaining({
    endpoint: 'hwTime.runs', params: {
      equipment: ['PHOTO0103', 'PHOTO0108'], moduleType: 'LK', module: 'LK1', motion: 'Pump',
    },
  }), expect.any(AbortSignal));
  const href = host.querySelector<HTMLAnchorElement>('[data-configuration-lent-hwtime] a')!.href;
  const destination = new URL(href);
  expect(destination.pathname).toBe('/mars/hw-time');
  expect(destination.searchParams.getAll('selectedEquipmentIds')).toEqual(['PHOTO0103', 'PHOTO0108']);
  expect(destination.searchParams.get('from')).toBe('2026-11-16T00:00:00');
  expect(destination.searchParams.get('to')).toBe('2026-11-18T00:00:00');
  expect(destination.searchParams.get('drillModule')).toBe('LK1');
  expect(destination.searchParams.get('drillMotion')).toBe('Pump');
});

it('keeps two borrowed HW Time periods, saves and restores the hold, and lets the copy follow again', async () => {
  registerLentPanel('hw-time/trend', SourceTrend);
  const savedViews = createFakeSavedViewStore();
  let views!: SavedViews;
  function ViewsProbe() { views = useSavedViews(); return null; }
  const original = { from: '2026-11-16T00:00:00', to: '2026-11-18T00:00:00' };
  const later = { from: '2026-11-19T00:00:00', to: '2026-11-21T00:00:00' };
  const url = new URL(window.location.href);
  url.searchParams.delete('roomNames');
  url.searchParams.set('trendItem', 'cfg-000000');
  url.searchParams.append('selectedEquipmentIds', 'PHOTO0103');
  url.searchParams.append('selectedEquipmentIds', 'PHOTO0108');
  window.history.replaceState(null, '', url);
  const session = testSession(['analytics:view']);
  const menuQuery = withLending(async ({ endpoint, params, context }) => {
    if (endpoint === 'configuration.tree') return ok(windowPage(params as TreeParams, 3, resolvedFor(context)));
    if (endpoint === sourceRuns.id) return { ...ok(context?.from), assessments: [] };
    return { ...ok(null), outcome: 'empty' as const };
  });
  const adapter = testAdapter({ session: () => session, menuQuery });
  await act(async () => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={savedViews}>
    <Configuration /><ViewsProbe />
  </PlatformProvider></I18nProvider>));

  const periods = () => [...host.querySelectorAll('[data-test-source-result]')].map(node => node.textContent).sort();
  const followAgain = () => [...host.querySelectorAll('button')].find(node => node.textContent === '따라가기로 바꾸기');
  await settleQueries();
  await vi.waitFor(() => expect(periods()).toEqual([original.from]));
  const before = window.location.href;
  const add = [...host.querySelectorAll('button')].find(node => node.textContent === '새 패널');
  expect(add).toBeDefined();
  await act(async () => add!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  const hold = await vi.waitFor(() => {
    const item = document.querySelector<HTMLElement>('[role="menuitem"][aria-label="HW Time · 선택 유지"]');
    expect(item).not.toBeNull();
    return item!;
  });
  await act(async () => hold.click());
  await settleQueries();
  await vi.waitFor(() => expect(periods()).toEqual([original.from, original.from]));
  expect(window.location.href).toBe(before);
  expect(host.textContent).toContain('선택 유지 중');

  await act(async () => {
    url.searchParams.set('from', later.from);
    url.searchParams.set('to', later.to);
    window.history.pushState(null, '', url);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await settleQueries();
  await vi.waitFor(() => expect(periods()).toEqual([original.from, later.from]));
  expect(window.location.search).not.toContain('2026-11-16');
  let viewId = '';
  await act(async () => {
    const saved = await views.saveAs({ name: 'Before and after 2997', kind: 'menu-view' });
    expect(saved).toMatchObject({ ok: true, value: { view: { panels: { version: 1 } } } });
    if (saved.ok && saved.value.view.kind === 'menu-view') {
      const instances = saved.value.view.panels?.instances;
      const slot = (id: string) => instances?.find(instance => instance.id === id);
      expect(slot('hw-time-trend')).toMatchObject({ source: { kind: 'declared', panel: 'hw-time/trend' }, inputs: [], outputs: [] });
      expect(slot('hw-time-trend-comparison')).toMatchObject({
        source: { kind: 'declared', panel: 'hw-time/trend' }, outputs: [],
        inputs: [{ key: 'time', from: 'matrix.time', mode: 'hold', value: { shape: 'range', ...original } }],
      });
      expect(slot('matrix')?.outputs).toEqual([{ key: 'time', dimension: 'wall-clock', shape: 'range' }]);
      viewId = saved.value.view.id;
    }
  });

  await act(async () => followAgain()!.click());
  await settleQueries();
  await vi.waitFor(() => expect(periods()).toEqual([later.from, later.from]));
  expect(followAgain()).toBeUndefined();
  expect(window.location.search).not.toContain('2026-11-16');

  await act(async () => { expect(await views.select(viewId)).toMatchObject({ ok: true }); });
  await settleQueries();
  await vi.waitFor(() => expect(periods()).toEqual([original.from, later.from]));
  expect(followAgain()).toBeDefined();

  await clickWorkspaceButton('HW Time 추세 닫기');
  await clickWorkspaceButton('HW Time 비교 닫기');
  expect(periods()).toEqual([]);
  menuQuery.mockClear();
  await act(async () => { expect(await views.revertToSaved()).toMatchObject({ ok: true }); });
  await vi.waitFor(() => {
    expect(hwTimeSlot('hw-time-trend')?.querySelector('[data-test-source-result]')?.textContent).toBe(later.from);
    expect(hwTimeSlot('hw-time-trend-comparison')?.querySelector('[data-test-source-result]')?.textContent).toBe(original.from);
  });
  for (const period of [later, original]) {
    expect(menuQuery).toHaveBeenCalledWith(expect.objectContaining({
      endpoint: sourceRuns.id, params: expect.objectContaining({ module: 'LK1', motion: 'Pump' }), context: expect.objectContaining(period),
    }), expect.any(AbortSignal));
  }
});

const heldPeriod = { from: '2026-11-16T00:00:00', to: '2026-11-18T00:00:00' };
const livePeriod = { from: '2026-11-19T00:00:00', to: '2026-11-21T00:00:00' };
const liveSlot = 'hw-time-trend';
const copySlot = 'hw-time-trend-comparison';
const hwTimeSlot = (id: string) => host.querySelector<HTMLElement>(`[data-dock-panel="${id}"]`);
const workspaceButton = (label: string, root: ParentNode = host) =>
  Array.from(root.querySelectorAll('button')).find(button => (button.getAttribute('aria-label') ?? button.textContent) === label);
async function clickWorkspaceButton(label: string, root?: ParentNode) {
  const button = workspaceButton(label, root);
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
}
async function addHeldTrend() {
  const add = workspaceButton('새 패널');
  expect(add).toBeDefined();
  await act(async () => add!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  await act(async () => document.querySelector<HTMLElement>('[role="menuitem"][aria-label="HW Time · 선택 유지"]')!.click());
}
async function moveToLivePeriod() {
  await act(async () => {
    const url = new URL(window.location.href);
    for (const [key, value] of Object.entries(livePeriod)) url.searchParams.set(key, value);
    window.history.pushState(null, '', url);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
}
async function selectLinkedItem(id: string) {
  const cell = await vi.waitFor(() => {
    const target = host.querySelector<HTMLElement>(`[data-matrix-row="${id}"] [data-matrix-column="PHOTO0108"]`);
    expect(target).not.toBeNull();
    return target!;
  });
  await act(async () => { cell.focus(); cell.click(); });
}
async function mountHwTimeComparison({ source = SourceTrend, savedViews = createFakeSavedViewStore(), includeHistory, respondToTrend, children }: {
  source?: typeof SourceTrend; savedViews?: ReturnType<typeof createFakeSavedViewStore>;
  includeHistory?: boolean; respondToTrend?: (period: { from: string; to: string }) => Promise<void>; children?: ReactNode;
} = {}) {
  registerLentPanel('hw-time/trend', source);
  const url = new URL(window.location.href);
  url.searchParams.delete('roomNames');
  url.searchParams.set('trendItem', 'cfg-000000');
  url.searchParams.append('selectedEquipmentIds', 'PHOTO0103');
  url.searchParams.append('selectedEquipmentIds', 'PHOTO0108');
  window.history.replaceState(null, '', url);
  const session = testSession(['analytics:view']);
  const menuQuery = withLending(async ({ endpoint, params, context }) => {
    if (endpoint === 'configuration.tree') return ok(windowPage(params as TreeParams, 3, resolvedFor(context)));
    const period = { from: context!.from!, to: context!.to! };
    if (endpoint === sourceRuns.id) {
      await respondToTrend?.(period);
      return { ...ok(JSON.stringify({ ...period, module: (params as { module: string }).module, motion: (params as { motion: string }).motion })), assessments: [] };
    }
    if (endpoint === 'configuration.history' && includeHistory) {
      const { equipment } = params as HistoryParams;
      return ok({ item: 'Pressure', valueType: 'number', series: equipment.map(eq => ({
        equipment: eq, points: [
          { at: `${period.from}Z`, value: 120 },
          { at: `${period.from.slice(0, 10)}T01:00:00Z`, value: 125 },
        ],
      })) });
    }
    return { ...ok(null), outcome: 'empty' as const };
  });
  let views!: SavedViews;
  function ViewsProbe() { views = useSavedViews(); return null; }
  const adapter = testAdapter({ session: () => session, menuQuery });
  await act(async () => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={savedViews}>
    <Configuration /><ViewsProbe />{children}
  </PlatformProvider></I18nProvider>));
  await vi.waitFor(() => expectSlotRequest(liveSlot, heldPeriod));
  return { menuQuery, views: () => views };
}
function expectSlotRequest(slot: string, period: { from: string; to: string }, module = 'LK1') {
  expect(hwTimeSlot(slot)?.querySelector('[data-test-source-result]')?.textContent).toBe(JSON.stringify({ ...period, module, motion: 'Pump' }));
}

it.each(['with the Configuration trend open', 'after closing the Configuration trend'])('keeps the comparison on the linked motion when closing the original %s', async entry => {
  const { views } = await mountHwTimeComparison();
  await addHeldTrend();
  await moveToLivePeriod();
  await selectLinkedItem('cfg-000001');
  await vi.waitFor(() => {
    expectSlotRequest(liveSlot, livePeriod, 'LK2');
    expectSlotRequest(copySlot, heldPeriod, 'LK2');
  });
  if (entry === 'after closing the Configuration trend') await clickWorkspaceButton('추세 닫기');
  await clickWorkspaceButton('HW Time 추세 닫기');
  await vi.waitFor(() => {
    expect(hwTimeSlot(liveSlot)).toBeNull();
    expectSlotRequest(copySlot, heldPeriod, 'LK2');
  });
  expect(new URLSearchParams(window.location.search).get('hwTrendItem')).toBe('cfg-000001');
  await selectLinkedItem('cfg-000002');
  await vi.waitFor(() => expect(hwTimeSlot(copySlot)?.textContent).toContain('HW Time과 연결된 항목을 선택하세요.'));
  await selectLinkedItem('cfg-000000');
  await vi.waitFor(() => expectSlotRequest(copySlot, heldPeriod));
  expect(hwTimeSlot(liveSlot)).toBeNull();
  let viewId = '';
  await act(async () => {
    const saved = await views().saveAs({ name: 'Comparison only', kind: 'menu-view' });
    expect(saved).toMatchObject({ ok: true, value: { view: { panels: { version: 1 } } } });
    if (saved.ok && saved.value.view.kind === 'menu-view') {
      expect(saved.value.view.panels?.instances.map(instance => instance.id)).toEqual(['matrix', copySlot]);
      viewId = saved.value.view.id;
    }
  });
  await clickWorkspaceButton('HW Time 비교 닫기');
  expect(hwTimeSlot(copySlot)).toBeNull();
  await act(async () => { expect(await views().select(viewId)).toMatchObject({ ok: true }); });
  await vi.waitFor(() => expectSlotRequest(copySlot, heldPeriod));
  expect(hwTimeSlot(liveSlot)).toBeNull();
});

it('opens a saved view without a graph using its original HW Time page keys', async () => {
  const legacy = testSavedView({
    id: 'legacy-hw-time', kind: 'menu-view', menuId: 'configuration', menuSchemaVersion: SAVED_VIEW_SUPPORT.menuSchemaVersion,
    context: { ...livePeriod, selection: ['PHOTO0103', 'PHOTO0108'] }, page: [['trendItem', 'cfg-000000'], ['hwTrendItem', 'cfg-000001']],
    chartOptions: {}, layout: null, panels: null,
  });
  const { views } = await mountHwTimeComparison({ savedViews: createFakeSavedViewStore([legacy]) });
  await addHeldTrend();
  await clickWorkspaceButton('HW Time 추세 닫기');
  expect(hwTimeSlot(liveSlot)).toBeNull();
  await act(async () => { expect(await views().select(legacy.id)).toMatchObject({ ok: true }); });
  await vi.waitFor(() => expectSlotRequest(liveSlot, livePeriod, 'LK2'));
  expect(hwTimeSlot(copySlot)).toBeNull();
  await act(async () => {
    expect(await views().saveToSelected()).toMatchObject({ ok: true, value: { view: { panels: null } } });
  });
});

it('keeps the comparison target when closing the original returns focus to another matrix item', async () => {
  await mountHwTimeComparison();
  await addHeldTrend();
  await selectLinkedItem('cfg-000000');
  await act(async () => {
    const url = new URL(window.location.href);
    url.searchParams.set('hwTrendItem', 'cfg-000001');
    window.history.pushState(null, '', url);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await vi.waitFor(() => expectSlotRequest(copySlot, heldPeriod, 'LK2'));
  const previousSelection = host.querySelector('[aria-selected="true"][role="gridcell"]');
  expect(previousSelection?.closest('[data-matrix-row]')?.getAttribute('data-matrix-row')).toBe('cfg-000000');
  await act(async () => workspaceButton('HW Time 추세 닫기')!.focus());
  await clickWorkspaceButton('HW Time 추세 닫기');
  expect(document.activeElement).toBe(previousSelection);
  expect(new URLSearchParams(window.location.search).get('hwTrendItem')).toBe('cfg-000001');
  expectSlotRequest(copySlot, heldPeriod, 'LK2');
});

it('clears kept dock places when closing trend, HW Time trend, and comparison from their bodies (#3466)', async () => {
  const key = 'platform:workspace:preference:v2:["u1","configuration","configuration-analysis"]';
  const storage = memoryStorage();
  vi.stubGlobal('localStorage', storage);
  storage.setItem(key, JSON.stringify({
    version: 2, preset: 'comparison',
    layout: { mode: 'stack', rows: [
      { node: { type: 'group', panels: ['matrix'], active: 'matrix' } },
      { node: { type: 'branch', dir: 'row', sizes: [500000, 500000], children: [
        { type: 'group', panels: ['trend'], active: 'trend' },
        { type: 'group', panels: ['hw-time-trend'], active: 'hw-time-trend' },
      ] } },
      { node: { type: 'group', panels: ['hw-time-trend-comparison'], active: 'hw-time-trend-comparison' } },
    ] },
    memory: {
      marked: ['trend', 'hw-time-trend', 'hw-time-trend-comparison'],
      receivers: { trend: ['matrix'], 'hw-time-trend': ['matrix'], 'hw-time-trend-comparison': ['matrix'] },
    },
  }));
  await mountHwTimeComparison();
  await addHeldTrend();
  await clickWorkspaceButton('추세 닫기');
  await clickWorkspaceButton('HW Time 추세 닫기');
  await clickWorkspaceButton('HW Time 비교 닫기');
  await act(async () => { window.dispatchEvent(new Event('pagehide')); });
  const saved = JSON.parse(storage.getItem(key)!) as { memory?: { marked?: string[]; receivers?: Record<string, string[]>; departures?: { panelId: string }[] } };
  for (const id of ['trend', 'hw-time-trend', 'hw-time-trend-comparison']) {
    expect(saved.memory?.marked ?? []).not.toContain(id);
    expect(saved.memory?.receivers?.[id]).toBeUndefined();
    expect((saved.memory?.departures ?? []).some(record => record.panelId === id)).toBe(false);
  }
});

it('blocks an unreadable comparison query and reopens both slots after following again and saving', async () => {
  const broken = testSavedView({
    id: 'missing-output', kind: 'menu-view', menuId: 'configuration', menuSchemaVersion: SAVED_VIEW_SUPPORT.menuSchemaVersion,
    context: { ...livePeriod, selection: ['PHOTO0103', 'PHOTO0108'] }, page: [['trendItem', 'cfg-000000']], chartOptions: {}, layout: null,
    panels: null,
  });
  assert(broken.kind === 'menu-view');
  const savedViews = createFakeSavedViewStore([broken]);
  // The server adds this flag when reading an invalid graph and drops it once the graph is replaced.
  vi.spyOn(savedViews, 'get').mockResolvedValueOnce({ view: { ...broken, panelsUnreadable: true }, capabilities: testViewCapabilities });
  const { views, menuQuery } = await mountHwTimeComparison({ savedViews });
  const trendRequests = () => menuQuery.mock.calls.filter(([request]) => request.endpoint === sourceRuns.id);
  menuQuery.mockClear();
  await act(async () => { expect(await views().select(broken.id)).toMatchObject({ ok: true }); });
  await vi.waitFor(() => {
    expectSlotRequest(liveSlot, livePeriod);
    expect(hwTimeSlot(copySlot)?.textContent).toContain('유지하던 기간을 열 수 없습니다.');
  });
  expect(trendRequests()).toHaveLength(1);
  await clickWorkspaceButton('따라가기로 바꾸기');
  await vi.waitFor(() => expectSlotRequest(copySlot, livePeriod));
  expectSlotRequest(liveSlot, livePeriod);
  expect(trendRequests()).toHaveLength(2);
  await act(async () => {
    const saved = await views().saveToSelected();
    expect(saved).toMatchObject({ ok: true, value: { view: { id: broken.id, panels: { version: 1 } } } });
    if (saved.ok && saved.value.view.kind === 'menu-view') {
      expect(saved.value.view.panels?.instances.map(instance => instance.id)).toEqual(['matrix', liveSlot, copySlot]);
    }
  });

  await clickWorkspaceButton('HW Time 추세 닫기');
  await clickWorkspaceButton('HW Time 비교 닫기');
  expect(hwTimeSlot(liveSlot)).toBeNull();
  expect(hwTimeSlot(copySlot)).toBeNull();
  menuQuery.mockClear();
  await act(async () => { expect(await views().select(broken.id)).toMatchObject({ ok: true }); });
  await vi.waitFor(() => {
    expectSlotRequest(liveSlot, livePeriod);
    expectSlotRequest(copySlot, livePeriod);
  });
  expect(trendRequests()).toHaveLength(2);
});

it('keeps the original date pick and Configuration highlight when the held comparison responds and closes', async () => {
  const selectionFor = (from: string): AnalysisSelection => ({ shape: 'range', from: from.slice(0, 10), to: from.slice(0, 10) });
  function SourceWithDays({ inputs, outputs, actions }: LentPanelProps) {
    const query = useMenuQuery(sourceRuns, {
      equipment: inputs.context.selection, moduleType: inputs.page.moduleType, module: inputs.page.drillModule, motion: inputs.page.drillMotion,
    });
    const day = inputs.context.from?.slice(0, 10);
    const bound = outputs?.includes('trendRange');
    const { selection, select } = useAnalysisSelectionOutput('trend', 'trendRange', {
      available: query.response?.data && day && bound ? { from: day, to: day } : undefined,
    });
    const [local, setLocal] = useState<AnalysisSelection | null>(null);
    return <>{actions}<output data-test-source-result>{query.response?.data}</output>
      <button onClick={() => {
        const range = selectionFor(inputs.context.from!);
        if (bound) select(range);
        else setLocal(range);
      }}>Pick test day</button>
      <output data-test-picked-day>{JSON.stringify(selection ?? local)}</output>
    </>;
  }
  function Chips() {
    const { chips } = useAnalysisSelectionChips();
    return <output data-test-selection-chips>{JSON.stringify(chips)}</output>;
  }
  let finishHeld!: () => void;
  const heldResponse = new Promise<void>(resolve => { finishHeld = resolve; });
  let deferHeld = false;
  const optionStart = canvas.options.length;
  await mountHwTimeComparison({ source: SourceWithDays, includeHistory: true,
    respondToTrend: ({ from }) => deferHeld && from === heldPeriod.from ? heldResponse : Promise.resolve(), children: <Chips /> });
  deferHeld = true;
  await addHeldTrend();
  await moveToLivePeriod();
  await vi.waitFor(() => expectSlotRequest(liveSlot, livePeriod));
  await clickWorkspaceButton('Pick test day', hwTimeSlot(liveSlot)!);
  const expectLivePick = () => {
    expect(hwTimeSlot(liveSlot)?.querySelector('[data-test-picked-day]')?.textContent).toBe(JSON.stringify(selectionFor(livePeriod.from)));
    expect(JSON.parse(host.querySelector('[data-test-selection-chips]')!.textContent!)).toEqual([
      expect.objectContaining({ key: 'hwDays', selection: selectionFor(livePeriod.from), available: true }),
    ]);
    const options = canvas.options.slice(optionStart) as { series?: { id: string; data: unknown }[] }[];
    const latestSeries = options.filter(option => option.series?.some(series => series.id === 'PHOTO0103')).at(-1)?.series;
    expect(latestSeries?.find(series => series.id === '__line-highlight-PHOTO0103')?.data).toEqual([[Date.parse('2026-11-19T01:00:00Z'), 125]]);
  };
  await vi.waitFor(expectLivePick);
  expect(hwTimeSlot(copySlot)?.querySelector('[data-test-source-result]')?.textContent).toBe('');
  await act(async () => finishHeld());
  await vi.waitFor(() => expectSlotRequest(copySlot, heldPeriod));
  expectLivePick();
  await clickWorkspaceButton('Pick test day', hwTimeSlot(copySlot)!);
  expect(hwTimeSlot(copySlot)?.querySelector('[data-test-picked-day]')?.textContent).toBe(JSON.stringify(selectionFor(heldPeriod.from)));
  expectLivePick();
  await clickWorkspaceButton('HW Time 비교 닫기');
  expect(hwTimeSlot(copySlot)).toBeNull();
  expectLivePick();
});

it.each([
  { name: 'linked Motion', linkedMotion: { moduleType: 'LK', module: 'LK2', motion: 'Pump' } },
  { name: 'no linked Motion', linkedMotion: null },
])('uses the Configuration response to decide lending when $name', async ({ linkedMotion }) => {
  registerLentPanel('hw-time/trend', SourceTrend);
  const url = new URL(window.location.href);
  url.searchParams.delete('roomNames');
  url.searchParams.set('trendItem', 'cfg-000000');
  url.searchParams.append('selectedEquipmentIds', 'PHOTO0103');
  url.searchParams.append('selectedEquipmentIds', 'PHOTO0108');
  window.history.replaceState(null, '', url);
  const requests = await mount(vi.fn(async ({ endpoint, params, context }: { endpoint: string; params: unknown; context?: Partial<GlobalContext> }) => {
    if (endpoint === 'configuration.tree') return ok(windowPage(params as TreeParams, 3, resolvedFor(context)));
    if (endpoint === configurationLendingEndpoint.id) return ok({ linkedMotion });
    if (endpoint === sourceRuns.id) return { ...ok('linked motion'), assessments: [] };
    return { ...ok(null), outcome: 'empty' as const };
  }));
  await settleQueries();
  expect(host.querySelector('[data-configuration-trend]')).not.toBeNull();
  if (linkedMotion) {
    await vi.waitFor(() => expect(host.querySelector('[data-test-source-result]')?.textContent).toBe('linked motion'));
    const calls = requests.mock.calls.filter(([request]) => request.endpoint === sourceRuns.id);
    expect(calls.map(([request]) => request.params)).toEqual([{
      equipment: ['PHOTO0103', 'PHOTO0108'], moduleType: 'LK', module: 'LK2', motion: 'Pump',
    }]);
    return;
  }
  const reason = host.querySelector('[data-configuration-bottom] [role="status"]');
  expect(reason).toBeNull();
  expect(host.querySelector('[data-configuration-lent-hwtime]')).toBeNull();
  expect(requests.mock.calls.some(([request]) => request.endpoint === sourceRuns.id)).toBe(false);
});

it('keeps the settings trend and shows a reason without querying a separately denied HW Time source', async () => {
  registerLentPanel('hw-time/trend', SourceTrend);
  const denied = createRegistry({ ...assembly, menus: [...manifests, { ...sourceMenu, additionalPermissions: [sourcePermission] }] });
  const requests = await mount(withLending(async ({ endpoint, params }) =>
    endpoint === 'configuration.tree' ? ok(windowPage(params as TreeParams)) : { ...ok(null), outcome: 'empty' as const }), denied);
  const cell = host.querySelector<HTMLElement>('[data-matrix-row="cfg-000000"] [data-matrix-column="PHOTO0108"]')!;
  await act(async () => { cell.focus(); cell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
  await vi.waitFor(() => expect(host.querySelector('[data-configuration-trend]')).not.toBeNull());
  // The reason names the lending menu and its declared panel title (Kernel), not a Configuration string.
  await vi.waitFor(() => expect(host.textContent).toContain(`${sourceMenu.label.ko}의 ${sourceTitle.ko} 패널을 볼 권한이 없습니다.`));
  expect(host.querySelector('[data-configuration-lent-hwtime]')).toBeNull();
  expect(requests.mock.calls.some(([request]) => request.endpoint === 'hwTime.runs')).toBe(false);
});

it.each(['no matrix selection', 'a different matrix selection'])('returns focus after closing the restored HW Time trend with %s', async selection => {
  registerLentPanel('hw-time/trend', SourceTrend);
  const load = withLending(async ({ endpoint, params }) =>
    endpoint === 'configuration.tree' ? ok(windowPage(params as TreeParams)) : { ...ok(null), outcome: 'empty' as const });
  const url = new URL(window.location.href);
  url.searchParams.set('trendItem', 'cfg-000000');
  url.searchParams.set('hwTrendItem', 'cfg-000000');
  const withSelection = selection === 'a different matrix selection';
  if (!withSelection) window.history.replaceState(null, '', url);
  const requests = await mount(load);
  let target = host.querySelector<HTMLElement>('[data-platform-page-content]');
  if (withSelection) {
    target = host.querySelector<HTMLElement>('[data-matrix-row="cfg-000001"] [data-matrix-column="PHOTO0108"]');
    await act(async () => target!.focus());
    expect(target?.getAttribute('aria-selected')).toBe('true');
    await act(async () => {
      window.history.pushState(null, '', url);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
  } else {
    expect(host.querySelector('[role="gridcell"][aria-selected="true"]')).toBeNull();
  }
  const close = await vi.waitFor(() => {
    const button = host.querySelector<HTMLButtonElement>('button[aria-label="HW Time 추세 닫기"]');
    expect(button).not.toBeNull();
    return button!;
  });
  const sourceQueryCount = requests.mock.calls.filter(([request]) => request.endpoint === sourceRuns.id).length;
  await act(async () => { close!.focus(); close!.click(); });
  expect(new URLSearchParams(window.location.search).get('hwTrendItem')).toBe('off');
  expect(host.querySelector('[data-configuration-lent-hwtime]')).toBeNull();
  expect(host.querySelector('[data-configuration-trend]')).not.toBeNull();
  expect(document.activeElement).toBe(target);
  expect(requests.mock.calls.filter(([request]) => request.endpoint === sourceRuns.id)).toHaveLength(sourceQueryCount);
});

it('renders a disabled destination with a reason when registered and hides an unregistered destination', async () => {
  await act(async () => root.render(<I18nProvider><OpenHwTimeLink link={{
    kind: 'link', href: '/mars/hw-time', allowed: false, droppedPageKeys: [],
  }} /></I18nProvider>));
  const disabled = host.querySelector<HTMLButtonElement>('button')!;
  expect(disabled.disabled).toBe(true);
  expect(disabled.getAttribute('aria-description')).toBeTruthy();
  expect(host.querySelector('a')).toBeNull();
  await act(async () => root.render(<I18nProvider><OpenHwTimeLink link={{
    kind: 'none', href: null, allowed: false, droppedPageKeys: [],
  }} /></I18nProvider>));
  expect(host.children).toHaveLength(0);
});

it('follows a second linked item and ignores the late HW Time result after selecting an unbound item', async () => {
  registerLentPanel('hw-time/trend', SourceTrend);
  let complete: ((response: ApiResponse<unknown>) => void) | undefined;
  let sourceSignal: AbortSignal | undefined;
  const requests = await mount(withLending(async ({ endpoint, params }, signal?: AbortSignal) => {
    if (endpoint === 'configuration.tree') return ok(windowPage(params as TreeParams));
    if (endpoint !== sourceRuns.id) return { ...ok(null), outcome: 'empty' as const };
    if ((params as { module: string }).module === 'LK1') {
      sourceSignal = signal;
      return new Promise<ApiResponse<unknown>>(resolve => { complete = resolve; });
    }
    return { ...ok('second motion'), assessments: [] };
  }));
  const cell = (item: string) => host.querySelector<HTMLElement>(`[data-matrix-row="${item}"] [data-matrix-column="PHOTO0108"]`)!;
  const first = cell('cfg-000000');
  await act(async () => { first.focus(); first.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
  await vi.waitFor(() => expect(complete).toBeDefined());
  await settleQueries();
  const second = cell('cfg-000001');
  await act(async () => { second.focus(); second.click(); });
  await vi.waitFor(() => expect(host.querySelector('[data-test-source-result]')?.textContent).toBe('second motion'));
  expect(second.getAttribute('aria-selected'), window.location.search).toBe('true');
  expect(new URLSearchParams(window.location.search).get('hwTrendItem'), window.location.search).toBe('cfg-000001');
  expect(requests).toHaveBeenCalledWith(expect.objectContaining({ endpoint: sourceRuns.id, params: expect.objectContaining({ module: 'LK2' }) }), expect.any(AbortSignal));
  const unbound = cell('cfg-000002');
  await act(async () => { unbound.focus(); unbound.click(); });
  await vi.waitFor(() => expect(host.querySelector('[data-configuration-lent-hwtime]')).toBeNull());
  await act(async () => complete!({ ...ok('late first motion'), assessments: [] }));
  expect(sourceSignal?.aborted).toBe(true);
  expect(host.querySelector('[data-configuration-lent-hwtime]')).toBeNull();
  expect(host.querySelector('[data-configuration-trend]')).not.toBeNull();
  await act(async () => { first.focus(); first.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
  const close = await vi.waitFor(() => {
    const button = host.querySelector<HTMLButtonElement>('button[aria-label="HW Time 추세 닫기"]');
    expect(button).not.toBeNull();
    return button!;
  });
  await act(async () => { close.focus(); close.click(); });
  expect(document.activeElement).toBe(first);
  expect(host.querySelector('[data-configuration-lent-hwtime]')).toBeNull();
});

it('follows the latest selection while a previous lending mapping is still loading', async () => {
  registerLentPanel('hw-time/trend', SourceTrend);
  const url = new URL(window.location.href);
  url.searchParams.delete('roomNames');
  url.searchParams.set('trendItem', 'cfg-000000');
  url.searchParams.append('selectedEquipmentIds', 'PHOTO0103');
  url.searchParams.append('selectedEquipmentIds', 'PHOTO0108');
  window.history.replaceState(null, '', url);
  let complete: (() => void) | undefined;
  const requests = await mount(vi.fn(async ({ endpoint, params, context }: { endpoint: string; params: unknown; context?: Partial<GlobalContext> }) => {
    if (endpoint === 'configuration.tree') return ok(windowPage(params as TreeParams, 3, resolvedFor(context)));
    if (endpoint === configurationLendingEndpoint.id) {
      const data = lendingFixture(params as LendingParams);
      if ((params as LendingParams).itemId === 'cfg-000001') {
        return new Promise<ApiResponse<unknown>>(resolve => { complete = () => resolve(ok(data)); });
      }
      return ok(data);
    }
    if (endpoint === sourceRuns.id) return { ...ok('linked motion'), assessments: [] };
    return { ...ok(null), outcome: 'empty' as const };
  }));
  await vi.waitFor(() => expect(host.querySelector('[data-test-source-result]')?.textContent).toBe('linked motion'));
  const select = (itemId: string) => {
    const cell = host.querySelector<HTMLElement>(`[data-matrix-row="${itemId}"] [data-matrix-column="PHOTO0108"]`)!;
    return act(async () => { cell.focus(); cell.click(); });
  };
  await select('cfg-000001');
  await vi.waitFor(() => expect(complete).toBeDefined());
  expect(host.querySelector('[data-configuration-lent-hwtime]')).toBeNull();
  await select('cfg-000002');
  await act(async () => complete!());
  await settleQueries();
  expect(new URLSearchParams(window.location.search).get('hwTrendItem')).toBe('off');
  expect(host.querySelector('[data-configuration-lent-hwtime]')).toBeNull();
  expect(requests.mock.calls.filter(([request]) => request.endpoint === sourceRuns.id)).toHaveLength(1);
});

it('shows the linked HW Time trend over a maximized matrix when its mapping arrives later (#2734)', async () => {
  registerLentPanel('hw-time/trend', SourceTrend);
  const url = new URL(window.location.href);
  url.searchParams.delete('roomNames');
  url.searchParams.append('selectedEquipmentIds', 'PHOTO0103');
  url.searchParams.append('selectedEquipmentIds', 'PHOTO0108');
  window.history.replaceState(null, '', url);
  let complete: (() => void) | undefined;
  await mount(vi.fn(async ({ endpoint, params, context }: { endpoint: string; params: unknown; context?: Partial<GlobalContext> }): Promise<ApiResponse<unknown>> => {
    if (endpoint === 'configuration.tree') return ok(windowPage(params as TreeParams, 3, resolvedFor(context)));
    if (endpoint === configurationLendingEndpoint.id) {
      const request = params as LendingParams;
      return new Promise(resolve => { complete = () => resolve(ok(lendingFixture(request))); });
    }
    if (endpoint === sourceRuns.id) return { ...ok('linked motion'), assessments: [] };
    return { ...ok(null), outcome: 'empty' };
  }));
  const cell = host.querySelector<HTMLElement>('[data-matrix-row="cfg-000000"] [data-matrix-column="PHOTO0108"]')!;
  await act(async () => { cell.focus(); cell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
  await vi.waitFor(() => expect(complete).toBeDefined());
  const maximize = Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-label$=" 최대화"]'))
    .find(button => !button.closest('[data-dock-panel="trend"]'))!;
  await act(async () => maximize.click());
  expect(host.querySelector('button[aria-label="원래 크기로"]')).not.toBeNull();
  await act(async () => complete!());
  await settleQueries();
  await vi.waitFor(() => expect(host.querySelector('[data-dock-panel="hw-time-trend"]')?.getAttribute('data-dock-visible')).toBe('true'));
  expect(host.querySelector('button[aria-label="원래 크기로"]')).toBeNull();
});

it.each(['explicit activation', 'restored URL'])('C2 follows successive selections before the first mapping completes from %s', async entry => {
  registerLentPanel('hw-time/trend', SourceTrend);
  const url = new URL(window.location.href);
  url.searchParams.delete('roomNames');
  url.searchParams.append('selectedEquipmentIds', 'PHOTO0103');
  url.searchParams.append('selectedEquipmentIds', 'PHOTO0108');
  if (entry === 'restored URL') url.searchParams.set('trendItem', 'cfg-000000');
  window.history.replaceState(null, '', url);
  const completions = new Map<string, () => void>();
  const requests = await mount(vi.fn(async ({ endpoint, params, context }: { endpoint: string; params: unknown; context?: Partial<GlobalContext> }): Promise<ApiResponse<unknown>> => {
    if (endpoint === 'configuration.tree') return ok(windowPage(params as TreeParams, 3, resolvedFor(context)));
    if (endpoint === configurationLendingEndpoint.id) {
      const request = params as LendingParams;
      return new Promise(resolve => { completions.set(request.itemId, () => resolve(ok(lendingFixture(request)))); });
    }
    if (endpoint === sourceRuns.id) return { ...ok('linked motion'), assessments: [] };
    return { ...ok(null), outcome: 'empty' };
  }));
  const cell = (itemId: string) => host.querySelector<HTMLElement>(`[data-matrix-row="${itemId}"] [data-matrix-column="PHOTO0108"]`)!;
  if (entry === 'explicit activation') {
    const first = cell('cfg-000000');
    await act(async () => { first.focus(); first.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
  }
  await vi.waitFor(() => expect(completions.has('cfg-000000')).toBe(true));
  const second = cell('cfg-000001');
  await act(async () => { second.focus(); second.click(); });
  expect(new URLSearchParams(window.location.search).get('hwTrendItem')).toBe('cfg-000001');
  await vi.waitFor(() => expect(completions.has('cfg-000001')).toBe(true));
  const unbound = cell('cfg-000002');
  await act(async () => { unbound.focus(); unbound.click(); });
  await act(async () => { completions.get('cfg-000001')!(); completions.get('cfg-000000')!(); });
  await settleQueries();
  expect(new URLSearchParams(window.location.search).get('hwTrendItem')).toBe('off');
  expect(host.querySelector('[data-configuration-lent-hwtime]')).toBeNull();
  expect(host.querySelector('[data-configuration-trend]')).not.toBeNull();
  expect(requests.mock.calls.filter(([request]) => request.endpoint === sourceRuns.id)).toHaveLength(0);
});

it.each([
  { name: 'timeout', outcome: 'timeout', sourceDenied: false, reason: 'HW Time 연결 정보를 불러오지 못했습니다.' },
  { name: 'mapping forbidden', outcome: 'forbidden', sourceDenied: false, reason: 'HW Time 연결 정보를 볼 권한이 없습니다.' },
  { name: 'source permission denial before timeout', outcome: 'timeout', sourceDenied: true, reason: `${sourceMenu.label.ko}의 ${sourceTitle.ko} 패널을 볼 권한이 없습니다.` },
] as const)('C3 shows the lending reason for $name', async ({ outcome, sourceDenied, reason }) => {
  registerLentPanel('hw-time/trend', SourceTrend);
  const testRegistry = sourceDenied
    ? createRegistry({ ...assembly, menus: [...manifests, { ...sourceMenu, additionalPermissions: [sourcePermission] }] })
    : registry;
  const url = new URL(window.location.href);
  url.searchParams.set('trendItem', 'cfg-000000');
  window.history.replaceState(null, '', url);
  const requests = await mount(vi.fn(async ({ endpoint, params }: { endpoint: string; params: unknown }): Promise<ApiResponse<unknown>> => {
    if (endpoint === 'configuration.tree') return ok(windowPage(params as TreeParams));
    return { ...ok(null), outcome: endpoint === configurationLendingEndpoint.id ? outcome : 'empty' };
  }), testRegistry);
  await settleQueries();
  expect(host.querySelector('[data-configuration-bottom] [role="status"]')?.textContent).toBe(reason);
  expect(host.querySelector('[data-configuration-trend]')).not.toBeNull();
  expect(host.querySelector('[data-configuration-lent-hwtime]')).toBeNull();
  expect(requests.mock.calls.filter(([request]) => request.endpoint === sourceRuns.id)).toHaveLength(0);
});

it.each<{ slotMode: 'held' | 'following'; populationName: string; nextGlobal: Partial<GlobalContext>; outcome: 'empty' | 'too_large'; shown: string }>([
  { slotMode: 'held', populationName: '1 unit', nextGlobal: { selection: ['PHOTO0103'], roomNames: null }, outcome: 'empty', shown: '설비를 2대 이상 선택하세요' },
  { slotMode: 'held', populationName: '22 units', nextGlobal: { selection: null, roomNames: ['PHOTO', 'ETCH'] }, outcome: 'too_large', shown: '최대 20대' },
  { slotMode: 'following', populationName: '1 unit', nextGlobal: { selection: ['PHOTO0103'], roomNames: null }, outcome: 'empty', shown: '설비를 2대 이상 선택하세요' },
  { slotMode: 'following', populationName: '22 units', nextGlobal: { selection: null, roomNames: ['PHOTO', 'ETCH'] }, outcome: 'too_large', shown: '최대 20대' },
])('shows the population state without loading or lending in the $slotMode HW Time slot for $populationName (#3485)', async ({ slotMode, nextGlobal, outcome, shown }) => {
  registerLentPanel('hw-time/trend', SourceTrend);
  let blockMode: 'ok' | 'empty' | 'too_large' = 'ok';
  const oneUnitPage = { equipment: ['PHOTO0103'], nodes: [], offset: 0, totalVisible: 0, totalItems: 0, expanded: ['collapsed'], sameColumns: [], firstItem: null, counts: { all: 0, review: 0, diff: 0, violation: 0, missing: 0 } };
  const tooLarge = { outcome: 'too_large' as const, data: null, assessments: [], trust: null, correlationId: 'too-large', message: 'fixed_equipment_limit: 22/20' };
  const url = new URL(window.location.href);
  url.searchParams.delete('roomNames');
  url.searchParams.set('trendItem', 'cfg-000000');
  url.searchParams.append('selectedEquipmentIds', 'PHOTO0103');
  url.searchParams.append('selectedEquipmentIds', 'PHOTO0108');
  window.history.replaceState(null, '', url);
  const session = testSession(['analytics:view']);
  const menuQuery = withLending(async ({ endpoint, params, context }) => {
    if (endpoint === configurationTreeEndpoint.id) {
      if (blockMode === 'empty') return { ...ok(oneUnitPage), outcome: 'empty' as const };
      if (blockMode === 'too_large') return tooLarge;
      return ok(windowPage(params as TreeParams, 3, resolvedFor(context)));
    }
    if (endpoint === sourceRuns.id) {
      const period = { from: context!.from!, to: context!.to! };
      const { module, motion } = params as { module: string; motion: string };
      return { ...ok(JSON.stringify({ ...period, module, motion })), assessments: [] };
    }
    return { ...ok(null), outcome: 'empty' as const };
  });
  const adapter = testAdapter({ session: () => session, menuQuery });
  await act(async () => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Configuration /><DraftProbe /></PlatformProvider></I18nProvider>));
  await vi.waitFor(() => expectSlotRequest(liveSlot, heldPeriod));
  await addHeldTrend();
  await vi.waitFor(() => expectSlotRequest(copySlot, heldPeriod));
  if (slotMode === 'following') {
    await clickWorkspaceButton('따라가기로 바꾸기');
    expect(workspaceButton('따라가기로 바꾸기')).toBeUndefined();
  }
  menuQuery.mockClear();
  blockMode = outcome;
  act(() => draft.setDraftGlobal(nextGlobal));
  await act(async () => draft.apply());
  await settleQueries();
  await vi.waitFor(() => expect(hwTimeSlot(liveSlot)?.textContent).toContain(shown));
  await vi.waitFor(() => expect(hwTimeSlot(copySlot)?.textContent).toContain(shown));
  expect(hwTimeSlot(copySlot)?.querySelectorAll('[aria-busy="true"]')).toHaveLength(0);
  expect(host.querySelectorAll('[aria-busy="true"]')).toHaveLength(0);
  expect(menuQuery.mock.calls.filter(([req]) => req.endpoint === configurationLendingEndpoint.id)).toHaveLength(0);
  expect(menuQuery.mock.calls.filter(([req]) => req.endpoint === sourceRuns.id)).toHaveLength(0);
});

function stubCanvasContext() {
  const context = {
    setTransform: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn(), strokeRect: vi.fn(), fillText: vi.fn(),
    beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(), save: vi.fn(), restore: vi.fn(),
    rect: vi.fn(), clip: vi.fn(), setLineDash: vi.fn(), measureText: vi.fn(() => ({ width: 40 })),
  };
  const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D);
  return () => spy.mockRestore();
}

it('keeps both trends mounted without refetching lending or history on delayed search, value filter and status changes (#3485)', async () => {
  const restoreCanvas = stubCanvasContext();
  try {
    registerLentPanel('hw-time/trend', SourceTrend);
    const url = new URL(window.location.href);
    url.searchParams.delete('roomNames');
    url.searchParams.set('trendItem', 'cfg-000000');
    url.searchParams.append('selectedEquipmentIds', 'PHOTO0103');
    url.searchParams.append('selectedEquipmentIds', 'PHOTO0108');
    window.history.replaceState(null, '', url);
    let delayTree = false;
    let finishTree: (() => void) | null = null;
    const menuQuery = withLending(async ({ endpoint, params, context }) => {
      if (endpoint === configurationTreeEndpoint.id) {
        const page = ok(windowPage(params as TreeParams, 3, resolvedFor(context)));
        if (delayTree) return new Promise<ApiResponse<unknown>>(resolve => { finishTree = () => resolve(page); });
        return page;
      }
      if (endpoint === sourceRuns.id) return { ...ok('linked motion'), assessments: [] };
      if (endpoint === configurationHistoryEndpoint.id) {
        const { equipment } = params as HistoryParams;
        return ok({ item: 'Pressure', valueType: 'string', series: equipment.map(eq => ({
          equipment: eq, points: [{ at: '2026-11-16T00:00:00Z', value: 'AUTO' }],
        })) });
      }
      return { ...ok(null), outcome: 'empty' as const };
    });
    await mount(menuQuery);
    await vi.waitFor(() => expect(host.querySelector('[data-configuration-lent-hwtime] [data-test-source-result]')?.textContent).toBe('linked motion'));
    await vi.waitFor(() => expect(host.querySelector('[data-configuration-trend] [data-lane-scroll]')).not.toBeNull());
    const count = (endpoint: string) => menuQuery.mock.calls.filter(([req]) => req.endpoint === endpoint).length;
    const initialLending = count(configurationLendingEndpoint.id);
    const initialHistory = count(configurationHistoryEndpoint.id);
    const initialRuns = count(sourceRuns.id);
    const lentPanelNode = host.querySelector('[data-configuration-lent-hwtime]')!;
    const assertTrendsStable = () => {
      expect(host.querySelector('[data-configuration-lent-hwtime]')).toBe(lentPanelNode);
      expect(host.querySelector('[data-configuration-lent-hwtime] [data-test-source-result]')?.textContent).toBe('linked motion');
      expect(host.querySelector('[data-configuration-trend] [data-lane-scroll]')).not.toBeNull();
      expect(host.querySelector('[data-configuration-trend]')?.querySelectorAll('[aria-busy="true"]')).toHaveLength(0);
      expect(count(configurationLendingEndpoint.id)).toBe(initialLending);
      expect(count(configurationHistoryEndpoint.id)).toBe(initialHistory);
      expect(count(sourceRuns.id)).toBe(initialRuns);
    };

    delayTree = true;
    finishTree = null;
    const search = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    act(() => typeSearch(search, 'Pressure'));
    await vi.waitFor(() => expect(finishTree).not.toBeNull());
    assertTrendsStable();
    await act(async () => finishTree!());
    await settleQueries();
    assertTrendsStable();

    finishTree = null;
    await act(async () => platform.setPage({ filter: ['value.PHOTO0103.number:gt:0'] }));
    await vi.waitFor(() => expect(finishTree).not.toBeNull());
    assertTrendsStable();
    await act(async () => finishTree!());
    await settleQueries();
    assertTrendsStable();

    finishTree = null;
    await act(async () => platform.setPage({ status: 'diff' }));
    await vi.waitFor(() => expect(finishTree).not.toBeNull());
    assertTrendsStable();
    await act(async () => finishTree!());
    await settleQueries();
    assertTrendsStable();
  } finally {
    restoreCanvas();
  }
});

it('renders history on the equipment axis when configuration.tree errors but configuration.pivot answers with two units (#3485)', async () => {
  const units = ['PHOTO0103', 'PHOTO0105'];
  window.history.replaceState(null, '', '/mars/configuration?v=1&scopeId=MEM&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00&status=all&axis=equipment&trendItem=cfg-000000&selectedEquipmentIds=PHOTO0103&selectedEquipmentIds=PHOTO0105');
  const restoreGeometry = stubCompactTableGeometry();
  const restoreCanvas = stubCanvasContext();
  try {
    const session = testSession(['analytics:view']);
    const menuQuery = vi.fn(async ({ endpoint, params }: { endpoint: string; params: unknown }): Promise<ApiResponse<unknown>> => {
      if (endpoint === configurationTreeEndpoint.id) return { ...ok(null), outcome: 'error', message: 'tree unavailable' };
      if (endpoint === configurationPivotEndpoint.id) {
        const items = windowPage({ ...(params as TreeParams), expanded: [], offset: 0, limit: TREE_WINDOW }, 2, units).nodes.map(node => node.item!);
        return ok({
          over: false, count: items.length, equipment: units,
          columns: items.map(({ values: _values, ...column }, index) => ({ ...column, item: index === 0 ? 'Pressure' : 'Vacuum', key: `PM1 / Gas / ${index === 0 ? 'Pressure' : 'Vacuum'} / ${column.filename}` })),
          rows: units.map(id => ({ id, values: Object.fromEntries(items.map(item => [item.id, item.values[id]])) })),
        });
      }
      if (endpoint === configurationHistoryEndpoint.id) {
        const { equipment } = params as HistoryParams;
        return ok({ item: 'Pressure', valueType: 'string', series: equipment.map(eq => ({
          equipment: eq, points: [{ at: '2026-11-16T00:00:00Z', value: 'AUTO' }],
        })) });
      }
      return { ...ok(null), outcome: 'empty' };
    });
    const adapter = testAdapter({ session: () => session, menuQuery });
    await act(async () => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Configuration /></PlatformProvider></I18nProvider>));
    await settleQueries();
    await vi.waitFor(() => expect(host.querySelector('[data-configuration-trend] [data-lane-scroll]')).not.toBeNull());
    expect(host.querySelector('[data-configuration-trend]')?.textContent).toContain('Pressure');
    expect(host.querySelector('[data-configuration-trend]')?.querySelectorAll('[aria-busy="true"]')).toHaveLength(0);
    expect(menuQuery).toHaveBeenCalledWith(expect.objectContaining({
      endpoint: configurationHistoryEndpoint.id,
      params: { itemId: 'cfg-000000', equipment: units },
    }), expect.anything());
  } finally {
    restoreCanvas();
    restoreGeometry();
  }
});

it.each(['forbidden', 'error'] as const)('clears history and lent HW Time slots without requesting old IDs when a search answers %s (#3485)', async outcome => {
  const restoreCanvas = stubCanvasContext();
  try {
    registerLentPanel('hw-time/trend', SourceTrend);
    const units = ['PHOTO0103', 'PHOTO0105'];
    let treeOutcome: 'ok' | 'forbidden' | 'error' = 'ok';
    window.history.replaceState(null, '', '/mars/configuration?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00&status=all&trendItem=cfg-000000');
    const menuQuery = withLending(async ({ endpoint, params }) => {
      if (endpoint === configurationTreeEndpoint.id) {
        if (treeOutcome !== 'ok') return { ...ok(null), outcome: treeOutcome, message: `matrix ${treeOutcome}` };
        return ok(windowPage(params as TreeParams, 3, units));
      }
      if (endpoint === sourceRuns.id) return { ...ok('linked motion'), assessments: [] };
      if (endpoint === configurationHistoryEndpoint.id) {
        const { equipment } = params as HistoryParams;
        return ok({ item: 'Pressure', valueType: 'string', series: equipment.map(eq => ({
          equipment: eq, points: [{ at: '2026-11-16T00:00:00Z', value: 'AUTO' }],
        })) });
      }
      return { ...ok(null), outcome: 'empty' as const };
    });
    await mount(menuQuery);
    await vi.waitFor(() => expect(host.querySelector('[data-configuration-lent-hwtime] [data-test-source-result]')?.textContent).toBe('linked motion'));
    await vi.waitFor(() => expect(host.querySelector('[data-configuration-trend] [data-lane-scroll]')).not.toBeNull());
    await addHeldTrend();
    await vi.waitFor(() => expect(hwTimeSlot(copySlot)?.querySelector('[data-test-source-result]')?.textContent).toBe('linked motion'));

    menuQuery.mockClear();
    treeOutcome = outcome;
    const search = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    act(() => typeSearch(search, 'Pressure'));
    await settleQueries();

    await vi.waitFor(() => expect(host.querySelector('[data-configuration-trend] [data-lane-scroll]')).toBeNull());
    expect(host.querySelector('[data-configuration-lent-hwtime]')).toBeNull();
    expect(host.querySelectorAll('[data-test-source-result]')).toHaveLength(0);
    expect(host.querySelectorAll('[aria-busy="true"]')).toHaveLength(0);
    expect(menuQuery.mock.calls.filter(([req]) => req.endpoint === configurationHistoryEndpoint.id)).toHaveLength(0);
    expect(menuQuery.mock.calls.filter(([req]) => req.endpoint === configurationLendingEndpoint.id)).toHaveLength(0);
    expect(menuQuery.mock.calls.filter(([req]) => req.endpoint === sourceRuns.id)).toHaveLength(0);
  } finally {
    restoreCanvas();
  }
});

it('re-identifies history and lent HW Time slots when a matrix answer for the same Context returns a different equipment set (#3485)', async () => {
  const restoreCanvas = stubCanvasContext();
  try {
    registerLentPanel('hw-time/trend', SourceTrend);
    let roomUnits = ['PHOTO0103', 'PHOTO0105'];
    window.history.replaceState(null, '', '/mars/configuration?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00&status=all&trendItem=cfg-000000');
    const menuQuery = withLending(async ({ endpoint, params }) => {
      if (endpoint === configurationTreeEndpoint.id) return ok(windowPage(params as TreeParams, 3, roomUnits));
      if (endpoint === sourceRuns.id) return { ...ok(roomUnits.join(',')), assessments: [] };
      if (endpoint === configurationHistoryEndpoint.id) {
        const { equipment } = params as HistoryParams;
        return ok({ item: 'Pressure', valueType: 'string', series: equipment.map(eq => ({
          equipment: eq, points: [{ at: '2026-11-16T00:00:00Z', value: 'AUTO' }],
        })) });
      }
      return { ...ok(null), outcome: 'empty' as const };
    });
    await mount(menuQuery);
    await vi.waitFor(() => expect(host.querySelector('[data-configuration-lent-hwtime] [data-test-source-result]')?.textContent).toBe('PHOTO0103,PHOTO0105'));
    await vi.waitFor(() => expect(host.querySelector('[data-configuration-trend] [data-lane-scroll]')).not.toBeNull());
    await addHeldTrend();
    await vi.waitFor(() => expect(hwTimeSlot(copySlot)?.querySelector('[data-test-source-result]')?.textContent).toBe('PHOTO0103,PHOTO0105'));

    menuQuery.mockClear();
    roomUnits = ['PHOTO0106', 'PHOTO0107'];
    const search = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    act(() => typeSearch(search, 'Pressure'));
    await settleQueries();

    await vi.waitFor(() => expect(host.querySelector('[data-configuration-lent-hwtime] [data-test-source-result]')?.textContent).toBe('PHOTO0106,PHOTO0107'));
    await vi.waitFor(() => expect(hwTimeSlot(copySlot)?.querySelector('[data-test-source-result]')?.textContent).toBe('PHOTO0106,PHOTO0107'));
    const results = [...host.querySelectorAll('[data-test-source-result]')].map(node => node.textContent);
    expect(results).toEqual(['PHOTO0106,PHOTO0107', 'PHOTO0106,PHOTO0107']);
    expect(host.querySelector('[data-configuration-trend] [data-lane-scroll]')).not.toBeNull();
    expect(host.querySelectorAll('[aria-busy="true"]')).toHaveLength(0);
    expect(menuQuery).toHaveBeenCalledWith(expect.objectContaining({
      endpoint: configurationHistoryEndpoint.id,
      params: { itemId: 'cfg-000000', equipment: ['PHOTO0106', 'PHOTO0107'] },
    }), expect.anything());
    expect(menuQuery.mock.calls.filter(([req]) => req.endpoint === configurationLendingEndpoint.id).length).toBeGreaterThanOrEqual(1);
    expect(menuQuery.mock.calls.filter(([req]) => req.endpoint === sourceRuns.id).length).toBeGreaterThanOrEqual(2);
  } finally {
    restoreCanvas();
  }
});

it('does not restore an older confirmed population or send old history IDs after a Scope round trip with a new validation ID (#3485)', async () => {
  const restoreCanvas = stubCanvasContext();
  try {
    const urlFor = (scopeId: string) => `/mars/configuration?v=1&scopeId=${scopeId}&roomNames=PHOTO&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00&status=all&trendItem=cfg-000000`;
    window.history.replaceState(null, '', urlFor('MEM'));
    let grantedRooms = ['PHOTO'];
    let currentUnits = ['PHOTO0103', 'PHOTO0105'];
    let delayTree = false;
    let finishTree: (() => void) | null = null;
    const validateScope = vi.fn(async (scopeId: string) => ({
      status: 'valid' as const,
      grantedRooms: scopeId === 'MEM' ? [...grantedRooms] : ['ETCH'],
    }));
    const menuQuery = withLending(async ({ endpoint, params }) => {
      if (endpoint === configurationTreeEndpoint.id) {
        const page = ok(windowPage(params as TreeParams, 3, currentUnits));
        if (delayTree) return new Promise<ApiResponse<unknown>>(resolve => { finishTree = () => resolve(page); });
        return page;
      }
      if (endpoint === configurationHistoryEndpoint.id) {
        const { equipment } = params as HistoryParams;
        return ok({ item: 'Pressure', valueType: 'string', series: equipment.map(eq => ({
          equipment: eq, points: [{ at: '2026-11-16T00:00:00Z', value: 'AUTO' }],
        })) });
      }
      return { ...ok(null), outcome: 'empty' as const };
    });
    const session = testSession(['analytics:view']);
    const adapter = testAdapter({ session: () => session, validateScope, menuQuery });
    await act(async () => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Configuration /><DraftProbe /></PlatformProvider></I18nProvider>));
    await settleQueries();
    await vi.waitFor(() => expect(host.querySelector('[data-configuration-trend] [data-lane-scroll]')).not.toBeNull());
    expect(menuQuery).toHaveBeenCalledWith(expect.objectContaining({
      endpoint: configurationHistoryEndpoint.id,
      params: { itemId: 'cfg-000000', equipment: ['PHOTO0103', 'PHOTO0105'] },
    }), expect.anything());

    menuQuery.mockClear();
    delayTree = true;
    finishTree = null;
    await act(async () => { platform.navigate(urlFor('FND')); });
    await vi.waitFor(() => expect(validateScope).toHaveBeenCalledWith('FND', expect.anything()));
    await vi.waitFor(() => expect(finishTree).not.toBeNull());

    // Return to Scope A with a new validation ID and different room grants while its matrix answer is delayed.
    grantedRooms = ['ETCH'];
    currentUnits = ['PHOTO0106', 'PHOTO0107'];
    finishTree = null;
    await act(async () => { platform.navigate(urlFor('MEM')); });
    await vi.waitFor(() => expect(validateScope.mock.calls.filter(([id]) => id === 'MEM')).toHaveLength(2));
    await vi.waitFor(() => expect(finishTree).not.toBeNull());
    await settleQueries();

    expect(menuQuery.mock.calls.filter(([req]) => req.endpoint === configurationHistoryEndpoint.id)).toHaveLength(0);
    expect(host.querySelector('[data-configuration-trend] [data-lane-scroll]')).toBeNull();

    await act(async () => finishTree!());
    await settleQueries();
    await vi.waitFor(() => expect(host.querySelector('[data-configuration-trend] [data-lane-scroll]')).not.toBeNull());
    expect(menuQuery.mock.calls.filter(([req]) => req.endpoint === configurationHistoryEndpoint.id).map(([req]) => req.params)).toEqual([
      { itemId: 'cfg-000000', equipment: ['PHOTO0106', 'PHOTO0107'] },
    ]);
  } finally {
    restoreCanvas();
  }
});

describe('Configuration target state rewrite', () => {
  let restoreCanvas: () => void;
  beforeEach(() => { restoreCanvas = stubCanvasContext(); });
  afterEach(() => restoreCanvas());

  const itemId = 'cfg-000000';
  const treeUnits = ['PHOTO0108', 'PHOTO0103'];
  const pivotUnits = ['PHOTO0107', 'PHOTO0106'];
  const timeout: ApiResponse<null> = { ...ok(null), outcome: 'timeout', recovery: { retryable: true } };
  type Request = { endpoint: string; params: unknown; context?: Partial<GlobalContext> };

  function openTrend(equipmentAxis = false) {
    const url = new URL(window.location.href);
    url.searchParams.set('trendItem', itemId);
    url.searchParams.set('mode', 'reference');
    if (equipmentAxis) url.searchParams.set('axis', 'equipment');
    window.history.replaceState(null, '', url);
  }

  function history(params: unknown, context?: Partial<GlobalContext>) {
    return ok({ item: 'Pressure', valueType: 'string', series: (params as HistoryParams).equipment.map(equipment => ({
      equipment, points: [{ at: `${context?.from ?? heldPeriod.from}Z`, value: 'AUTO' }],
    })) });
  }

  function pivot(params: unknown, equipment: string[]) {
    const items = windowPage({ ...(params as TreeParams), offset: 0 }, 1, equipment).nodes.map(node => node.item!);
    return ok({
      over: false, count: items.length, equipment,
      columns: items.map(({ values: _values, ...column }) => ({ ...column, key: `${column.key} / ${column.filename}` })),
      rows: equipment.map(id => ({ id, values: Object.fromEntries(items.map(item => [item.id, item.values[id]])) })),
    });
  }

  function delayedAnswer() {
    let resolve!: (answer: ApiResponse<unknown>) => void;
    const promise = new Promise<ApiResponse<unknown>>(finish => { resolve = finish; });
    return { promise, resolve };
  }

  async function render(menuQuery: (request: Request, signal?: AbortSignal) => Promise<ApiResponse<unknown>>) {
    const session = testSession(['analytics:view']);
    const adapter = testAdapter({ session: () => session, menuQuery });
    await act(async () => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      <Configuration /><DraftProbe />
    </PlatformProvider></I18nProvider>));
    await settleQueries();
  }

  const trendPanel = () => host.querySelector<HTMLElement>('[data-configuration-trend]');
  const awaitHistory = () => vi.waitFor(() => expect(trendPanel()?.querySelector('[data-lane-scroll]')).toBeTruthy());
  const sourceResult = (slot: string) => hwTimeSlot(slot)?.querySelector('[data-test-source-result]')?.textContent;
  const providedSource = () => ({ ...ok('linked motion'), assessments: [] });

  async function searchFor(value: string) {
    const input = await vi.waitFor(() => {
      const found = host.querySelector<HTMLInputElement>('input[type="search"]');
      expect(found).toBeTruthy();
      return found!;
    });
    await act(async () => typeSearch(input, value));
  }

  it('P1 masks old targets during the first commit for a new Context', async () => {
    openTrend();
    registerLentPanel('hw-time/trend', SourceTrend);
    const otherPeriodTree = delayedAnswer();
    const returnedTree = delayedAnswer();
    const menuQuery = vi.fn(async ({ endpoint, params, context }: Request) => {
      if (endpoint === configurationTreeEndpoint.id) {
        const treeParams = params as TreeParams;
        if (context?.from === livePeriod.from) return otherPeriodTree.promise;
        return treeParams.q ? returnedTree.promise : ok(windowPage(treeParams, 3, treeUnits));
      }
      if (endpoint === configurationHistoryEndpoint.id) return history(params, context);
      if (endpoint === configurationLendingEndpoint.id) return ok(lendingFixture(params as LendingParams));
      return providedSource();
    });
    await render(menuQuery);
    await awaitHistory();
    await vi.waitFor(() => expect(sourceResult(liveSlot)).toBe('linked motion'));
    menuQuery.mockClear();

    await moveToLivePeriod();
    await vi.waitFor(() => expect(menuQuery).toHaveBeenCalledWith(expect.objectContaining({
      endpoint: configurationTreeEndpoint.id, context: expect.objectContaining({ from: livePeriod.from }),
    }), expect.anything()));
    await settleQueries();
    expect(menuQuery.mock.calls.map(([request]) => request.endpoint)).toEqual([configurationTreeEndpoint.id]);
    expect(trendPanel()?.querySelector('[aria-busy="true"]')).toBeTruthy();
    expect(hwTimeSlot(liveSlot)).toBeNull();
    // Return before the intermediate tree answers. A changed search gives the returned matrix a fresh read.
    menuQuery.mockClear();
    const url = new URL(window.location.href);
    for (const [key, value] of Object.entries(heldPeriod)) url.searchParams.set(key, value);
    url.searchParams.set('q', 'new search');
    await act(async () => platform.navigate(url.pathname + url.search));
    await vi.waitFor(() => expect(menuQuery).toHaveBeenCalledWith(expect.objectContaining({
      endpoint: configurationTreeEndpoint.id, params: expect.objectContaining({ q: 'new search' }),
    }), expect.anything()));
    await settleQueries();
    expect(menuQuery.mock.calls.map(([request]) => request.endpoint)).toEqual([configurationTreeEndpoint.id]);
    expect(trendPanel()?.querySelector('[aria-busy="true"]')).toBeTruthy();
    expect(hwTimeSlot(liveSlot)).toBeNull();

    await act(async () => returnedTree.resolve(ok(windowPage({ offset: 0 } as TreeParams, 3, pivotUnits))));
    await awaitHistory();
    expect(menuQuery.mock.calls.filter(([request]) => request.endpoint === configurationHistoryEndpoint.id).map(([request]) => request.params))
      .toEqual([{ itemId, equipment: pivotUnits }]);
  });

  it('P2 shows the pivot item limit and renders deep-linked history from the tree', async () => {
    openTrend(true);
    const tree = delayedAnswer();
    let refused = false;
    const menuQuery = vi.fn(async ({ endpoint, params }: Request) => {
      if (endpoint === configurationTreeEndpoint.id) return refused ? timeout : tree.promise;
      if (endpoint === configurationPivotEndpoint.id) return ok({ over: true, count: 201 });
      return endpoint === configurationHistoryEndpoint.id ? history(params) : ok(null);
    });
    await render(menuQuery);
    await vi.waitFor(() => expect(host.textContent).toContain('항목 201개 · 최대 200개'));
    expect(menuQuery.mock.calls.filter(([request]) => request.endpoint === configurationHistoryEndpoint.id)).toHaveLength(0);
    expect(trendPanel()?.querySelector('[aria-busy="true"]')).toBeTruthy();

    await act(async () => tree.resolve(ok(windowPage({ offset: 0 } as TreeParams, 3, treeUnits))));
    await awaitHistory();
    expect(host.textContent).toContain('항목 201개 · 최대 200개');
    expect(trendPanel()?.textContent).toContain(`${treeUnits[0]} 기준`);
    expect(menuQuery.mock.calls.filter(([request]) => request.endpoint === configurationHistoryEndpoint.id).map(([request]) => request.params))
      .toEqual([{ itemId, equipment: treeUnits }]);

    refused = true;
    await searchFor('tree unavailable');
    await vi.waitFor(() => expect(trendPanel()?.querySelector('[data-outcome-retry]')).toBeTruthy());
    expect(trendPanel()?.querySelector('[data-lane-scroll]')).toBeNull();
    expect(host.textContent).toContain('항목 201개 · 최대 200개');
  });

  it('P3 discards cached lending on a unit-set change and reads the mapping once', async () => {
    openTrend(true);
    registerLentPanel('hw-time/trend', SourceTrend);
    const newMapping = delayedAnswer();
    let equipment = treeUnits;
    const menuQuery = vi.fn(async ({ endpoint, params }: Request) => {
      if (endpoint === configurationTreeEndpoint.id) return ok(windowPage(params as TreeParams, 3, treeUnits));
      if (endpoint === configurationPivotEndpoint.id) return pivot(params, equipment);
      if (endpoint === configurationHistoryEndpoint.id) return history(params);
      if (endpoint === configurationLendingEndpoint.id) {
        return equipment === treeUnits ? ok(lendingFixture(params as LendingParams)) : newMapping.promise;
      }
      return { ...ok((params as { module: string }).module), assessments: [] };
    });
    await render(menuQuery);
    await vi.waitFor(() => expect(sourceResult(liveSlot)).toBe('LK1'));
    await addHeldTrend();
    await vi.waitFor(() => expect(sourceResult(copySlot)).toBe('LK1'));
    menuQuery.mockClear();

    equipment = pivotUnits;
    await searchFor('new population');
    const count = (id: string) => menuQuery.mock.calls.filter(([request]) => request.endpoint === id).length;
    await vi.waitFor(() => expect(count(configurationPivotEndpoint.id)).toBe(1));
    await settleQueries();
    expect(sourceResult(liveSlot)).toBeUndefined();
    expect(sourceResult(copySlot)).toBeUndefined();
    expect(count(configurationLendingEndpoint.id)).toBe(1);
    expect(count(sourceRuns.id)).toBe(0);

    await act(async () => newMapping.resolve(ok(lendingFixture({ itemId: 'cfg-000001' }))));
    await vi.waitFor(() => expect(sourceResult(liveSlot)).toBe('LK2'));
    await vi.waitFor(() => expect(sourceResult(copySlot)).toBe('LK2'));
    expect(count(configurationLendingEndpoint.id)).toBe(1);
    expect(count(sourceRuns.id)).toBe(2);
  });

  it('R4.1 settles a malformed pivot and timed-out tree without an update loop', async () => {
    openTrend(true);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const menuQuery = vi.fn(async ({ endpoint }: Request) =>
      endpoint === configurationTreeEndpoint.id ? timeout : ok({ over: false, count: 1 }));
    try {
      await render(menuQuery);
      await vi.waitFor(() => expect(menuQuery.mock.calls.map(([request]) => request.endpoint).sort())
        .toEqual([configurationPivotEndpoint.id, configurationTreeEndpoint.id].sort()));
      await vi.waitFor(() => expect(trendPanel()?.querySelector('[aria-busy="true"]')).toBeNull());
      const calls = menuQuery.mock.calls.length;
      await settleQueries();
      expect(host.querySelector('input[type="search"]')).not.toBeNull();
      expect(menuQuery.mock.calls).toHaveLength(calls);
      expect(error).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });

  it('R4.2 uses the two pivot units for history, lending and matrix filters when the tree has one', async () => {
    openTrend(true);
    registerLentPanel('hw-time/trend', SourceTrend);
    const menuQuery = vi.fn(async ({ endpoint, params }: Request) => {
      if (endpoint === configurationTreeEndpoint.id) return ok(windowPage(params as TreeParams, 3, treeUnits.slice(0, 1)));
      if (endpoint === configurationPivotEndpoint.id) return pivot(params, pivotUnits);
      if (endpoint === configurationHistoryEndpoint.id) return history(params);
      if (endpoint === configurationLendingEndpoint.id) return ok(lendingFixture(params as LendingParams));
      return providedSource();
    });
    await render(menuQuery);
    await awaitHistory();
    await vi.waitFor(() => expect(sourceResult(liveSlot)).toBe('linked motion'));
    expect(menuQuery.mock.calls.filter(([request]) => request.endpoint === configurationHistoryEndpoint.id).map(([request]) => request.params))
      .toEqual([{ itemId, equipment: pivotUnits }]);
    expect(menuQuery.mock.calls.filter(([request]) => request.endpoint === configurationLendingEndpoint.id)).toHaveLength(1);
    expect(trendPanel()?.textContent).toContain(`${pivotUnits[0]} 기준`);

    const add = workspaceButton('필터 추가')!;
    await act(async () => { add.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })); add.click(); });
    const fields = [...document.querySelectorAll('[data-filter-pick]')].map(node => node.getAttribute('data-filter-pick'));
    expect(fields.sort()).toEqual(filterDeclarations(pivotUnits).map(field => field.id).sort());
  });

  it.each([{ axis: 'item', slot: 'history' }, { axis: 'equipment', slot: 'held' }])(
    'R4.3 retries the $axis matrix exactly once from the $slot refusal',
    async ({ axis, slot }) => {
      openTrend(axis === 'equipment');
      registerLentPanel('hw-time/trend', SourceTrend);
      const matrixEndpoint = axis === 'equipment' ? configurationPivotEndpoint.id : configurationTreeEndpoint.id;
      let refused = false;
      const menuQuery = vi.fn(async ({ endpoint, params }: Request) => {
        if (endpoint === matrixEndpoint && refused) return timeout;
        if (endpoint === configurationTreeEndpoint.id) return ok(windowPage(params as TreeParams, 3, treeUnits));
        if (endpoint === configurationPivotEndpoint.id) return pivot(params, treeUnits);
        if (endpoint === configurationHistoryEndpoint.id) return history(params);
        if (endpoint === configurationLendingEndpoint.id) return ok(lendingFixture(params as LendingParams));
        return providedSource();
      });
      await render(menuQuery);
      await awaitHistory();
      if (slot === 'held') {
        await vi.waitFor(() => expect(sourceResult(liveSlot)).toBe('linked motion'));
        await addHeldTrend();
        await vi.waitFor(() => expect(sourceResult(copySlot)).toBe('linked motion'));
      }

      refused = true;
      await act(async () => platform.setPage({ status: 'diff' }));
      const retry = await vi.waitFor(() => {
        const button = (slot === 'held' ? hwTimeSlot(copySlot) : trendPanel())?.querySelector<HTMLButtonElement>('[data-outcome-retry]');
        expect(button).toBeTruthy();
        return button!;
      });
      refused = false;
      menuQuery.mockClear();
      await act(async () => retry.click());
      await vi.waitFor(() => expect(menuQuery.mock.calls.filter(([request]) => request.endpoint === matrixEndpoint)).toHaveLength(1));
      await awaitHistory();
      if (slot === 'held') await vi.waitFor(() => expect(sourceResult(copySlot)).toBe('linked motion'));
      expect(menuQuery.mock.calls.filter(([request]) => request.endpoint === matrixEndpoint)).toHaveLength(1);
      const other = axis === 'equipment' ? configurationTreeEndpoint.id : configurationPivotEndpoint.id;
      expect(menuQuery.mock.calls.filter(([request]) => request.endpoint === other)).toHaveLength(0);
    },
  );

  it.each(['too_large', 'timeout'] as const)(
    'RWFIX1 keeps SDK recovery actions on %s refusals with maxHours',
    async outcome => {
      openTrend();
      const menuQuery = vi.fn(async ({ endpoint }: Request): Promise<ApiResponse<unknown>> =>
        endpoint === configurationTreeEndpoint.id ? { ...ok(null), outcome, recovery: { maxHours: 12 } } : ok(null));
      await render(menuQuery);
      await vi.waitFor(() => {
        const matrix = host.querySelector<HTMLElement>('[data-dock-panel="matrix"]');
        expect(matrix?.textContent).toContain('기간 12시간으로 줄이기');
        expect(trendPanel()?.textContent).toContain('기간 12시간으로 줄이기');
      });
    },
  );

  it('RWFIX2 clears history and HW Time on equipment axis when tree returns forbidden while pivot is held then succeeds', async () => {
    openTrend(true);
    registerLentPanel('hw-time/trend', SourceTrend);
    const heldPivot = delayedAnswer();
    const menuQuery = vi.fn(async ({ endpoint, params, context }: Request): Promise<ApiResponse<unknown>> => {
      if (endpoint === configurationTreeEndpoint.id) {
        const treeParams = params as TreeParams;
        return treeParams.q === 'access denied' ? { ...ok(null), outcome: 'forbidden' } : ok(windowPage(treeParams, 3, treeUnits));
      }
      if (endpoint === configurationPivotEndpoint.id) {
        return (params as TreeParams).q === 'access denied' ? heldPivot.promise : pivot(params, treeUnits);
      }
      if (endpoint === configurationHistoryEndpoint.id) return history(params, context);
      if (endpoint === configurationLendingEndpoint.id) return ok(lendingFixture(params as LendingParams));
      return providedSource();
    });
    await render(menuQuery);
    await awaitHistory();
    await vi.waitFor(() => expect(sourceResult(liveSlot)).toBe('linked motion'));
    menuQuery.mockClear();

    await searchFor('access denied');
    await vi.waitFor(() => expect(trendPanel()?.textContent).toContain('이 Scope에 접근 권한이 없습니다'));
    expect(trendPanel()?.querySelector('[data-lane-scroll]')).toBeNull();
    expect(hwTimeSlot(liveSlot)).toBeNull();
    expect(menuQuery.mock.calls.filter(([request]) =>
      request.endpoint === configurationHistoryEndpoint.id
      || request.endpoint === configurationLendingEndpoint.id
      || request.endpoint === sourceRuns.id,
    )).toHaveLength(0);

    await act(async () => heldPivot.resolve(pivot({ offset: 0, q: 'access denied' }, treeUnits)));
    await settleQueries();
    expect(trendPanel()?.textContent).toContain('이 Scope에 접근 권한이 없습니다');
    expect(trendPanel()?.querySelector('[data-lane-scroll]')).toBeNull();
    expect(hwTimeSlot(liveSlot)).toBeNull();
    expect(menuQuery.mock.calls.filter(([request]) =>
      request.endpoint === configurationHistoryEndpoint.id
      || request.endpoint === configurationLendingEndpoint.id
      || request.endpoint === sourceRuns.id,
    )).toHaveLength(0);
  });

  it('RWFIX3 shows a refusal view without throwing when pivot returns empty with non-array equipment', async () => {
    openTrend(true);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const menuQuery = vi.fn(async ({ endpoint, params }: Request): Promise<ApiResponse<unknown>> => {
      if (endpoint === configurationTreeEndpoint.id) return ok(windowPage(params as TreeParams, 3, treeUnits));
      if (endpoint === configurationPivotEndpoint.id) return { ...ok({ equipment: null }), outcome: 'empty' };
      return ok(null);
    });
    try {
      await render(menuQuery);
      await vi.waitFor(() => {
        const matrix = host.querySelector<HTMLElement>('[data-dock-panel="matrix"]');
        expect(matrix?.textContent).toContain('데이터를 불러오지 못했습니다');
        expect(trendPanel()?.textContent).toContain('데이터를 불러오지 못했습니다');
      });
      expect(host.querySelector('input[type="search"]')).not.toBeNull();
      expect(trendPanel()?.querySelector('[data-lane-scroll]')).toBeNull();
      expect(error).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });

  it('RWFIX4 retries the fallback tree once and skips the over-limit pivot on history Retry', async () => {
    openTrend(true);
    let treeRefused = true;
    const menuQuery = vi.fn(async ({ endpoint, params }: Request): Promise<ApiResponse<unknown>> => {
      if (endpoint === configurationPivotEndpoint.id) return ok({ over: true, count: 201 });
      if (endpoint === configurationTreeEndpoint.id) return treeRefused ? timeout : ok(windowPage(params as TreeParams, 3, treeUnits));
      if (endpoint === configurationHistoryEndpoint.id) return history(params);
      return ok(null);
    });
    await render(menuQuery);
    const retry = await vi.waitFor(() => {
      const button = trendPanel()?.querySelector<HTMLButtonElement>('[data-outcome-retry]');
      expect(button).toBeTruthy();
      return button!;
    });

    treeRefused = false;
    menuQuery.mockClear();
    await act(async () => retry.click());
    await awaitHistory();
    expect(menuQuery.mock.calls.filter(([request]) => request.endpoint === configurationTreeEndpoint.id)).toHaveLength(1);
    expect(menuQuery.mock.calls.filter(([request]) => request.endpoint === configurationPivotEndpoint.id)).toHaveLength(0);
  });

  it('RWFIX2-1 recovers history when switching from equipment axis with denied pivot to item axis', async () => {
    openTrend(true);
    const menuQuery = vi.fn(async ({ endpoint, params, context }: Request): Promise<ApiResponse<unknown>> => {
      if (endpoint === configurationTreeEndpoint.id) return ok(windowPage(params as TreeParams, 3, treeUnits));
      if (endpoint === configurationPivotEndpoint.id) return { ...ok(null), outcome: 'forbidden' };
      if (endpoint === configurationHistoryEndpoint.id) return history(params, context);
      return ok(null);
    });
    await render(menuQuery);
    await vi.waitFor(() => expect(trendPanel()?.textContent).toContain('이 Scope에 접근 권한이 없습니다'));
    expect(trendPanel()?.querySelector('[data-lane-scroll]')).toBeNull();
    menuQuery.mockClear();

    await act(async () => platform.setPage({ axis: null }));
    await awaitHistory();
    expect(menuQuery.mock.calls.filter(([request]) => request.endpoint === configurationPivotEndpoint.id)).toHaveLength(0);
    expect(menuQuery.mock.calls.filter(([request]) => request.endpoint === configurationHistoryEndpoint.id).map(([request]) => request.params))
      .toEqual([{ itemId, equipment: treeUnits }]);
  });

  it('RWFIX2-2 keeps history blocked (fail closed) on item-to-equipment switch while enabled tree holds forbidden, then recovers with pivot units once tree access returns', async () => {
    openTrend(false);
    let treeDenied = true;
    const menuQuery = vi.fn(async ({ endpoint, params, context }: Request): Promise<ApiResponse<unknown>> => {
      if (endpoint === configurationTreeEndpoint.id) {
        return treeDenied ? { ...ok(null), outcome: 'forbidden' } : ok(windowPage(params as TreeParams, 3, treeUnits));
      }
      if (endpoint === configurationPivotEndpoint.id) return pivot(params, pivotUnits);
      if (endpoint === configurationHistoryEndpoint.id) return history(params, context);
      return ok(null);
    });
    await render(menuQuery);
    await vi.waitFor(() => expect(trendPanel()?.textContent).toContain('이 Scope에 접근 권한이 없습니다'));
    expect(trendPanel()?.querySelector('[data-lane-scroll]')).toBeNull();

    menuQuery.mockClear();
    await act(async () => platform.setPage({ axis: 'equipment' }));
    await vi.waitFor(() => expect(menuQuery.mock.calls.filter(([request]) => request.endpoint === configurationPivotEndpoint.id)).toHaveLength(1));
    await settleQueries();
    // Lead decision B: tree is still enabled on equipment axis and currently holds forbidden, so history stays blocked.
    // The SDK outcome view offers no Retry for forbidden (components.md §19: Retry only for retryable: true),
    // so the page re-asks the tree through a page-key change; state.source stays 'tree' (target-state.test.ts).
    expect(trendPanel()?.textContent).toContain('이 Scope에 접근 권한이 없습니다');
    expect(trendPanel()?.querySelector('[data-lane-scroll]')).toBeNull();
    expect(trendPanel()?.querySelector('[data-outcome-retry]')).toBeNull();
    expect(menuQuery.mock.calls.filter(([request]) => request.endpoint === configurationHistoryEndpoint.id)).toHaveLength(0);

    treeDenied = false;
    menuQuery.mockClear();
    await act(async () => platform.setPage({ status: 'diff' }));
    await awaitHistory();
    expect(menuQuery.mock.calls.filter(([request]) => request.endpoint === configurationTreeEndpoint.id)).toHaveLength(1);
    expect(menuQuery.mock.calls.filter(([request]) => request.endpoint === configurationHistoryEndpoint.id).map(([request]) => request.params))
      .toEqual([{ itemId, equipment: pivotUnits }]);
  });

  it('RWFIX2-3 clears history and HW Time on equipment axis when pivot exceeds item limit and fallback tree returns forbidden', async () => {
    openTrend(true);
    registerLentPanel('hw-time/trend', SourceTrend);
    const menuQuery = vi.fn(async ({ endpoint, params, context }: Request): Promise<ApiResponse<unknown>> => {
      if (endpoint === configurationTreeEndpoint.id) {
        const treeParams = params as TreeParams;
        return treeParams.q === 'fallback denied' ? { ...ok(null), outcome: 'forbidden' } : ok(windowPage(treeParams, 3, treeUnits));
      }
      if (endpoint === configurationPivotEndpoint.id) {
        return (params as TreeParams).q === 'fallback denied' ? ok({ over: true, count: 201 }) : pivot(params, treeUnits);
      }
      if (endpoint === configurationHistoryEndpoint.id) return history(params, context);
      if (endpoint === configurationLendingEndpoint.id) return ok(lendingFixture(params as LendingParams));
      return providedSource();
    });
    await render(menuQuery);
    await awaitHistory();
    await vi.waitFor(() => expect(sourceResult(liveSlot)).toBe('linked motion'));
    menuQuery.mockClear();

    await searchFor('fallback denied');
    await vi.waitFor(() => expect(trendPanel()?.textContent).toContain('이 Scope에 접근 권한이 없습니다'));
    expect(trendPanel()?.querySelector('[data-lane-scroll]')).toBeNull();
    expect(hwTimeSlot(liveSlot)).toBeNull();
    expect(menuQuery.mock.calls.filter(([request]) =>
      request.endpoint === configurationHistoryEndpoint.id
      || request.endpoint === configurationLendingEndpoint.id
      || request.endpoint === sourceRuns.id,
    )).toHaveLength(0);
  });

  it('RWFIX2-4 updates history recovery action when an equal refusal gains newly verified evidence', async () => {
    openTrend(false);
    let factsAvailable = false;
    const listEquipmentFacts = vi.fn(async () => {
      if (!factsAvailable) throw new Error('facts unavailable');
      return {
        version: 'facts:1',
        items: treeUnits.map(equipmentId => ({ equipmentId, room: 'PHOTO', axes: {} })),
      };
    });
    const menuQuery = vi.fn(async ({ endpoint }: Request): Promise<ApiResponse<unknown>> => {
      if (endpoint === configurationTreeEndpoint.id) {
        return {
          outcome: 'timeout',
          data: null,
          trust: null,
          assessments: [],
          correlationId: 'same-refusal-id',
          message: 'Read timed out',
          recovery: { affectedEquipmentIds: ['PHOTO0108'], authorizedEquipmentIds: ['PHOTO0103', 'PHOTO0108'] },
        };
      }
      return ok(null);
    });
    const session = testSession(['analytics:view']);
    const adapter = testAdapter({
      session: () => session,
      validateScope: async () => ({ status: 'valid', grantedRooms: ['PHOTO'] }),
      menuQuery,
      listEquipmentFacts,
    });
    await act(async () => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      <Configuration /><DraftProbe />
    </PlatformProvider></I18nProvider>));
    await settleQueries();

    await vi.waitFor(() => expect(trendPanel()?.textContent).toContain('시간이 초과'));
    expect(host.querySelector<HTMLElement>('[data-dock-panel="matrix"]')?.textContent).not.toContain('이 1대 빼고 다시 조회');
    expect(trendPanel()?.textContent).not.toContain('이 1대 빼고 다시 조회');

    factsAvailable = true;
    await searchFor('verify-evidence');
    await vi.waitFor(() => {
      expect(host.querySelector<HTMLElement>('[data-dock-panel="matrix"]')?.textContent).toContain('이 1대 빼고 다시 조회');
      expect(trendPanel()?.textContent).toContain('이 1대 빼고 다시 조회');
    });
  });

  it('RWFIX2-5 keeps Retry targeting the displayed pivot timeout while fallback tree is still pending', async () => {
    openTrend(true);
    const heldTree = delayedAnswer();
    let pivotCalls = 0;
    const menuQuery = vi.fn(async ({ endpoint }: Request): Promise<ApiResponse<unknown>> => {
      if (endpoint === configurationTreeEndpoint.id) return heldTree.promise;
      if (endpoint === configurationPivotEndpoint.id) {
        pivotCalls += 1;
        return pivotCalls === 1 ? timeout : ok({ over: true, count: 201 });
      }
      return ok(null);
    });
    await render(menuQuery);
    const retry = await vi.waitFor(() => {
      const button = trendPanel()?.querySelector<HTMLButtonElement>('[data-outcome-retry]');
      expect(button).toBeTruthy();
      return button!;
    });

    menuQuery.mockClear();
    await act(async () => retry.click());
    await vi.waitFor(() => expect(menuQuery.mock.calls.filter(([request]) => request.endpoint === configurationPivotEndpoint.id)).toHaveLength(1));
    await settleQueries();
    // Pivot returned over: true while tree is still pending; history still shows the pivot timeout and Retry.
    const secondRetry = trendPanel()?.querySelector<HTMLButtonElement>('[data-outcome-retry]');
    expect(secondRetry).toBeTruthy();

    menuQuery.mockClear();
    await act(async () => secondRetry!.click());
    await vi.waitFor(() => expect(menuQuery.mock.calls.filter(([request]) => request.endpoint === configurationPivotEndpoint.id)).toHaveLength(1));
    expect(menuQuery.mock.calls.filter(([request]) => request.endpoint === configurationTreeEndpoint.id)).toHaveLength(0);
  });

  it('RWFIX2-6 retries the refused tree (state.source) rather than the active equipment axis when pivot is held after item-to-equipment switch', async () => {
    openTrend(false);
    let treeRefused = true;
    const heldPivot = delayedAnswer();
    const menuQuery = vi.fn(async ({ endpoint, params, context }: Request): Promise<ApiResponse<unknown>> => {
      if (endpoint === configurationTreeEndpoint.id) {
        return treeRefused ? timeout : ok(windowPage(params as TreeParams, 3, treeUnits));
      }
      if (endpoint === configurationPivotEndpoint.id) return heldPivot.promise;
      if (endpoint === configurationHistoryEndpoint.id) return history(params, context);
      return ok(null);
    });
    await render(menuQuery);
    await vi.waitFor(() => expect(trendPanel()?.querySelector('[data-outcome-retry]')).toBeTruthy());

    menuQuery.mockClear();
    await act(async () => platform.setPage({ axis: 'equipment' }));
    await vi.waitFor(() => expect(menuQuery.mock.calls.filter(([request]) => request.endpoint === configurationPivotEndpoint.id)).toHaveLength(1));
    const retry = trendPanel()?.querySelector<HTMLButtonElement>('[data-outcome-retry]');
    expect(retry).toBeTruthy();

    treeRefused = false;
    menuQuery.mockClear();
    await act(async () => retry!.click());
    await vi.waitFor(() => expect(menuQuery.mock.calls.filter(([request]) => request.endpoint === configurationTreeEndpoint.id)).toHaveLength(1));
    expect(menuQuery.mock.calls.filter(([request]) => request.endpoint === configurationPivotEndpoint.id)).toHaveLength(0);

    await act(async () => heldPivot.resolve(pivot({ offset: 0 }, pivotUnits)));
    await awaitHistory();
    expect(menuQuery.mock.calls.filter(([request]) => request.endpoint === configurationHistoryEndpoint.id).map(([request]) => request.params))
      .toEqual([{ itemId, equipment: pivotUnits }]);
  });

  const DENIED = '이 Scope에 접근 권한이 없습니다';
  const KEY_WARNING = '필터 값이 올바르지 않습니다';
  const calls = (menuQuery: { mock: { calls: [Request, ...unknown[]][] } }, endpoint: string) =>
    menuQuery.mock.calls.filter(([request]) => request.endpoint === endpoint);

  it('FABLE-1 drops the disabled pivot denial on the item axis while the tree is still pending', async () => {
    openTrend(true);
    const heldTree = delayedAnswer();
    const menuQuery = vi.fn(async ({ endpoint, params, context }: Request): Promise<ApiResponse<unknown>> => {
      if (endpoint === configurationTreeEndpoint.id) return heldTree.promise;
      if (endpoint === configurationPivotEndpoint.id) return { ...ok(null), outcome: 'forbidden' };
      if (endpoint === configurationHistoryEndpoint.id) return history(params, context);
      return ok(null);
    });
    await render(menuQuery);
    await vi.waitFor(() => expect(trendPanel()?.textContent).toContain(DENIED));
    menuQuery.mockClear();

    await act(async () => platform.setPage({ axis: null }));
    await settleQueries();
    // The pivot is off on the item axis and the tree has not answered: nothing has refused, so history waits.
    expect(host.textContent).not.toContain(DENIED);
    expect(trendPanel()?.querySelector('[aria-busy="true"]')).toBeTruthy();
    expect(calls(menuQuery, configurationPivotEndpoint.id)).toHaveLength(0);
    expect(calls(menuQuery, configurationHistoryEndpoint.id)).toHaveLength(0);

    await act(async () => heldTree.resolve(ok(windowPage({ offset: 0 } as TreeParams, 3, treeUnits))));
    await awaitHistory();
    expect(calls(menuQuery, configurationHistoryEndpoint.id).map(([request]) => request.params)).toEqual([{ itemId, equipment: treeUnits }]);
  });

  it('FABLE-1 does not bring the old pivot denial back on the equipment axis while the reopened pivot and the tree are pending', async () => {
    openTrend(true);
    const heldTree = delayedAnswer();
    const reopenedPivot = delayedAnswer();
    let pivotReads = 0;
    const menuQuery = vi.fn(async ({ endpoint, params, context }: Request): Promise<ApiResponse<unknown>> => {
      if (endpoint === configurationTreeEndpoint.id) return heldTree.promise;
      if (endpoint === configurationPivotEndpoint.id) {
        pivotReads += 1;
        return pivotReads === 1 ? { ...ok(null), outcome: 'forbidden' } : reopenedPivot.promise;
      }
      if (endpoint === configurationHistoryEndpoint.id) return history(params, context);
      return ok(null);
    });
    await render(menuQuery);
    await vi.waitFor(() => expect(trendPanel()?.textContent).toContain(DENIED));

    await act(async () => platform.setPage({ axis: null }));
    await settleQueries();
    menuQuery.mockClear();
    await act(async () => platform.setPage({ axis: 'equipment' }));
    await vi.waitFor(() => expect(calls(menuQuery, configurationPivotEndpoint.id)).toHaveLength(1));
    await settleQueries();
    // The pivot was reopened, so its old denial is discarded; neither query that is on has answered.
    expect(host.textContent).not.toContain(DENIED);
    expect(trendPanel()?.querySelector('[aria-busy="true"]')).toBeTruthy();
    expect(calls(menuQuery, configurationHistoryEndpoint.id)).toHaveLength(0);

    await act(async () => reopenedPivot.resolve(pivot({ offset: 0 }, pivotUnits)));
    await awaitHistory();
    expect(calls(menuQuery, configurationHistoryEndpoint.id).map(([request]) => request.params)).toEqual([{ itemId, equipment: pivotUnits }]);
    expect(calls(menuQuery, configurationTreeEndpoint.id)).toHaveLength(0);
  });

  it('FABLE-2 offers no Retry for a disabled pivot timeout, and Retry re-asks the tree once it is the source', async () => {
    openTrend(true);
    const heldTree = delayedAnswer();
    let treeReads = 0;
    const menuQuery = vi.fn(async ({ endpoint, params, context }: Request): Promise<ApiResponse<unknown>> => {
      if (endpoint === configurationTreeEndpoint.id) {
        treeReads += 1;
        return treeReads === 1 ? heldTree.promise : ok(windowPage(params as TreeParams, 3, treeUnits));
      }
      if (endpoint === configurationPivotEndpoint.id) return timeout;
      if (endpoint === configurationHistoryEndpoint.id) return history(params, context);
      return ok(null);
    });
    await render(menuQuery);
    await vi.waitFor(() => expect(trendPanel()?.querySelector('[data-outcome-retry]')).toBeTruthy());
    menuQuery.mockClear();

    await act(async () => platform.setPage({ axis: null }));
    await settleQueries();
    // A Retry here could only target the disabled pivot, which sends nothing.
    expect(host.querySelector('[data-outcome-retry]')).toBeNull();
    expect(trendPanel()?.querySelector('[aria-busy="true"]')).toBeTruthy();
    expect(menuQuery).not.toHaveBeenCalled();

    await act(async () => heldTree.resolve(timeout));
    const retry = await vi.waitFor(() => {
      const button = trendPanel()?.querySelector<HTMLButtonElement>('[data-outcome-retry]');
      expect(button).toBeTruthy();
      return button!;
    });
    await act(async () => retry.click());
    await awaitHistory();
    expect(calls(menuQuery, configurationTreeEndpoint.id)).toHaveLength(1);
    expect(calls(menuQuery, configurationPivotEndpoint.id)).toHaveLength(0);
    expect(calls(menuQuery, configurationHistoryEndpoint.id).map(([request]) => request.params)).toEqual([{ itemId, equipment: treeUnits }]);
  });

  it.each([
    { key: 'ref', links: ['mode=reference&ref=ETCH0125', 'mode=reference&ref=ETCH0227'], outside: REF_OUTSIDE_CONTEXT },
    { key: 'filter', links: ['filter=value.ETCH0125.number%3Agt%3A0', 'filter=value.ETCH0227.number%3Agt%3A0'], outside: null },
  ])('FABLE-3 warns for each of two out-of-Context $key links in a row when the server repeats one refusal', async ({ links, outside }) => {
    const message = outside ?? (await import('../endpoints')).FILTER_OUTSIDE_CONTEXT;
    const [first, second] = links.map(keys => {
      const url = new URL(window.location.href);
      for (const [key, value] of new URLSearchParams(keys)) url.searchParams.set(key, value);
      return url;
    });
    const secondAnswer = delayedAnswer();
    // The same outcome, message and correlation ID for every rejected request, each time as a new envelope.
    const refusal = (): ApiResponse<unknown> => ({ outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'outside-context', message });
    const menuQuery = vi.fn(async ({ params }: Request): Promise<ApiResponse<unknown>> => {
      const asked = JSON.stringify(params);
      if (asked.includes('ETCH0227')) return secondAnswer.promise;
      return asked.includes('ETCH0125') ? refusal() : ok(windowPage(params as TreeParams, 3, treeUnits));
    });
    window.history.replaceState(null, '', first);
    await render(menuQuery);
    await vi.waitFor(() => expect(host.textContent).toContain(KEY_WARNING));
    expect(calls(menuQuery, configurationTreeEndpoint.id)).toHaveLength(1);

    menuQuery.mockClear();
    await act(async () => platform.navigate(second.pathname + second.search));
    await vi.waitFor(() => expect(calls(menuQuery, configurationTreeEndpoint.id)).toHaveLength(1));
    await settleQueries();
    // The second link has not been answered: the first link's rejection does not apply to its keys.
    expect(host.textContent).not.toContain(KEY_WARNING);

    await act(async () => secondAnswer.resolve(refusal()));
    await vi.waitFor(() => expect(host.textContent).toContain(KEY_WARNING));
    const recover = [...host.querySelectorAll('button')].find(button => button.textContent?.includes('되돌리기') || button.textContent?.includes('초기화'))!;
    expect(recover).toBeDefined();
    await act(async () => recover.click());
    await vi.waitFor(() => expect(host.querySelector('[data-matrix-viewport]')).not.toBeNull());
    expect(window.location.search).not.toContain('ETCH');
  });

  it('FABLE-4 checks an item-axis link against the tree, not against the units of the pivot that the link turns off', async () => {
    const equipmentLink = new URL(window.location.href);
    equipmentLink.searchParams.set('axis', 'equipment');
    equipmentLink.searchParams.set('mode', 'reference');
    window.history.replaceState(null, '', equipmentLink);
    // The two endpoints disagree on the set (the R4.2 fixture): only then can the pivot's units mislead the item axis.
    const menuQuery = vi.fn(async ({ endpoint, params }: Request): Promise<ApiResponse<unknown>> =>
      endpoint === configurationPivotEndpoint.id ? pivot(params, pivotUnits) : ok(windowPage(params as TreeParams, 3, treeUnits)));
    await render(menuQuery);
    await vi.waitFor(() => expect(host.querySelector('[role="grid"]')?.textContent).toContain(pivotUnits[0]));
    menuQuery.mockClear();

    const itemLink = new URL(window.location.href);
    itemLink.searchParams.delete('axis');
    itemLink.searchParams.set('ref', treeUnits[0]);
    await act(async () => platform.navigate(itemLink.pathname + itemLink.search));
    await vi.waitFor(() => expect(calls(menuQuery, configurationTreeEndpoint.id).map(([request]) => (request.params as TreeParams).ref)).toEqual([treeUnits[0]]));
    await vi.waitFor(() => expect(host.querySelector(`[role="columnheader"][aria-label="${treeUnits[0]} 기준"]`)).not.toBeNull());
    expect(host.textContent).not.toContain(KEY_WARNING);
    expect(calls(menuQuery, configurationPivotEndpoint.id)).toHaveLength(0);
  });

  it('FB1 reads nothing from the pivot state on the first commit of an item-axis link, and a settled tree carries the trends across the switch', async () => {
    openTrend(true);
    registerLentPanel('hw-time/trend', SourceTrend);
    const heldTree = delayedAnswer();
    let treeHeld = true;
    const menuQuery = vi.fn(async ({ endpoint, params, context }: Request): Promise<ApiResponse<unknown>> => {
      if (endpoint === configurationTreeEndpoint.id) return treeHeld ? heldTree.promise : ok(windowPage(params as TreeParams, 3, treeUnits));
      if (endpoint === configurationPivotEndpoint.id) return pivot(params, treeUnits);
      if (endpoint === configurationHistoryEndpoint.id) return history(params, context);
      if (endpoint === configurationLendingEndpoint.id) return ok(lendingFixture(params as LendingParams));
      return providedSource();
    });
    await render(menuQuery);
    await awaitHistory();
    await vi.waitFor(() => expect(sourceResult(liveSlot)).toBe('linked motion'));
    menuQuery.mockClear();

    // One navigation turns the pivot off and names another history and HW Time item; the tree has not answered.
    const nextItem = 'cfg-000001';
    const itemLink = new URL(window.location.href);
    itemLink.searchParams.delete('axis');
    itemLink.searchParams.set('trendItem', nextItem);
    await act(async () => platform.navigate(itemLink.pathname + itemLink.search));
    await settleQueries();
    expect(menuQuery.mock.calls.map(([request]) => request.endpoint)).toEqual([]);
    expect(trendPanel()?.querySelector('[aria-busy="true"]')).toBeTruthy();
    expect(hwTimeSlot(liveSlot)).toBeNull();

    treeHeld = false;
    await act(async () => heldTree.resolve(ok(windowPage({ offset: 0 } as TreeParams, 3, treeUnits))));
    await awaitHistory();
    await vi.waitFor(() => expect(sourceResult(liveSlot)).toBe('linked motion'));
    expect(calls(menuQuery, configurationHistoryEndpoint.id).map(([request]) => request.params)).toEqual([{ itemId: nextItem, equipment: treeUnits }]);
    expect(calls(menuQuery, configurationLendingEndpoint.id).map(([request]) => request.params)).toEqual([{ itemId: nextItem }]);

    // With both queries settled on one unit set, the switch back to the item axis reads the tree's state in the same
    // render: no trend gate closes, so nothing is read again.
    await act(async () => platform.setPage({ axis: 'equipment' }));
    await vi.waitFor(() => expect(calls(menuQuery, configurationPivotEndpoint.id)).toHaveLength(1));
    await settleQueries();
    menuQuery.mockClear();
    await act(async () => platform.setPage({ axis: null }));
    await settleQueries();
    expect(menuQuery.mock.calls.map(([request]) => request.endpoint)).toEqual([]);
    expect(trendPanel()?.querySelector('[data-lane-scroll]')).toBeTruthy();
    expect(sourceResult(liveSlot)).toBe('linked motion');
  });

  it('FB1 asks the history of a new item once with the tree units, never with the units of the pivot the link turns off', async () => {
    openTrend(true);
    // The two endpoints disagree on the set (the R4.2 fixture), so a read from the pivot's state shows in the request.
    const menuQuery = vi.fn(async ({ endpoint, params, context }: Request): Promise<ApiResponse<unknown>> => {
      if (endpoint === configurationTreeEndpoint.id) return ok(windowPage(params as TreeParams, 3, treeUnits));
      if (endpoint === configurationPivotEndpoint.id) return pivot(params, pivotUnits);
      if (endpoint === configurationHistoryEndpoint.id) return history(params, context);
      return ok(null);
    });
    await render(menuQuery);
    await awaitHistory();
    expect(calls(menuQuery, configurationHistoryEndpoint.id).map(([request]) => request.params)).toEqual([{ itemId, equipment: pivotUnits }]);
    menuQuery.mockClear();

    const nextItem = 'cfg-000001';
    const itemLink = new URL(window.location.href);
    itemLink.searchParams.delete('axis');
    itemLink.searchParams.set('trendItem', nextItem);
    await act(async () => platform.navigate(itemLink.pathname + itemLink.search));
    await awaitHistory();
    await settleQueries();
    expect(calls(menuQuery, configurationHistoryEndpoint.id).map(([request]) => request.params)).toEqual([{ itemId: nextItem, equipment: treeUnits }]);
    expect(calls(menuQuery, configurationLendingEndpoint.id).map(([request]) => request.params)).toEqual([{ itemId: nextItem }]);
    expect(calls(menuQuery, configurationPivotEndpoint.id)).toHaveLength(0);
  });

  it.each([
    { key: 'ref', keys: 'mode=reference&ref=PHOTO0107', asked: { ref: 'PHOTO0107' } },
    // Reference mode pins the first pivot unit, so its row shows whatever the table window renders in jsdom.
    { key: 'filter', keys: 'mode=reference&filter=value.PHOTO0107.number%3Agt%3A0', asked: { filters: [expect.anything()] } },
  ])('FB2 lets the pivot answer an equipment-axis link whose $key names a unit outside the tree list kept from the item axis', async ({ keys, asked }) => {
    // The two endpoints disagree on the set (the R4.2 fixture): PHOTO0107 is in the pivot's list only.
    const menuQuery = vi.fn(async ({ endpoint, params }: Request): Promise<ApiResponse<unknown>> =>
      endpoint === configurationPivotEndpoint.id ? pivot(params, pivotUnits) : ok(windowPage(params as TreeParams, 3, treeUnits)));
    await render(menuQuery);
    await vi.waitFor(() => expect(host.querySelector(`[data-matrix-column="${treeUnits[0]}"]`)).not.toBeNull());
    menuQuery.mockClear();

    const link = new URL(window.location.href);
    link.searchParams.set('axis', 'equipment');
    for (const [name, value] of new URLSearchParams(keys)) link.searchParams.set(name, value);
    await act(async () => platform.navigate(link.pathname + link.search));
    await vi.waitFor(() => expect(calls(menuQuery, configurationPivotEndpoint.id)).toHaveLength(1));
    await vi.waitFor(() => expect(host.querySelector('[role="grid"]')?.textContent).toContain(pivotUnits[0]));
    await settleQueries();
    expect(host.textContent).not.toContain(KEY_WARNING);
    expect(calls(menuQuery, configurationPivotEndpoint.id).map(([request]) => request.params)).toEqual([expect.objectContaining(asked)]);
  });

  it.each([
    { key: 'ref', keys: 'mode=reference&ref=PHOTO0108', outside: REF_OUTSIDE_CONTEXT },
    { key: 'filter', keys: 'filter=value.PHOTO0108.number%3Agt%3A0', outside: null },
  ])('FB3 does not carry the pivot rejection of a $key to the item axis, and the pivot answers again on the way back', async ({ keys, outside }) => {
    const message = outside ?? (await import('../endpoints')).FILTER_OUTSIDE_CONTEXT;
    const equipmentLink = new URL(window.location.href);
    equipmentLink.searchParams.set('axis', 'equipment');
    for (const [name, value] of new URLSearchParams(keys)) equipmentLink.searchParams.set(name, value);
    window.history.replaceState(null, '', equipmentLink);
    // The pivot rejects the key and the tree accepts it.
    const menuQuery = vi.fn(async ({ endpoint, params }: Request): Promise<ApiResponse<unknown>> => endpoint === configurationPivotEndpoint.id
      ? { outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'outside-context', message }
      : ok(windowPage(params as TreeParams, 3, treeUnits)));
    await render(menuQuery);
    await vi.waitFor(() => expect(host.textContent).toContain(KEY_WARNING));
    menuQuery.mockClear();

    const itemLink = new URL(equipmentLink);
    itemLink.searchParams.delete('axis');
    await act(async () => platform.navigate(itemLink.pathname + itemLink.search));
    await vi.waitFor(() => expect(host.querySelector(`[data-matrix-column="${treeUnits[0]}"]`)).not.toBeNull());
    await settleQueries();
    expect(host.textContent).not.toContain(KEY_WARNING);
    expect(calls(menuQuery, configurationPivotEndpoint.id)).toHaveLength(0);

    // Back on the equipment axis the rejection comes from the pivot's own answer to this request, asked again.
    menuQuery.mockClear();
    await act(async () => platform.navigate(equipmentLink.pathname + equipmentLink.search));
    await vi.waitFor(() => expect(host.textContent).toContain(KEY_WARNING));
    expect(calls(menuQuery, configurationPivotEndpoint.id)).toHaveLength(1);
  });

  it.each([
    { key: 'ref', keys: 'mode=reference&ref=PHOTO0107', outside: REF_OUTSIDE_CONTEXT, asked: { ref: 'PHOTO0107' } },
    { key: 'filter', keys: 'mode=reference&filter=value.PHOTO0107.number%3Agt%3A0', outside: null, asked: { filters: [expect.anything()] } },
  ])('FB3 does not carry the tree rejection of a $key to the equipment axis: the pivot answers the link', async ({ keys, outside, asked }) => {
    const message = outside ?? (await import('../endpoints')).FILTER_OUTSIDE_CONTEXT;
    const itemLink = new URL(window.location.href);
    for (const [name, value] of new URLSearchParams(keys)) itemLink.searchParams.set(name, value);
    window.history.replaceState(null, '', itemLink);
    // The tree rejects the key and the pivot accepts it: PHOTO0107 is in the pivot's list only.
    const menuQuery = vi.fn(async ({ endpoint, params }: Request): Promise<ApiResponse<unknown>> => endpoint === configurationPivotEndpoint.id
      ? pivot(params, pivotUnits)
      : { outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'outside-context', message });
    await render(menuQuery);
    await vi.waitFor(() => expect(host.textContent).toContain(KEY_WARNING));
    expect(calls(menuQuery, configurationPivotEndpoint.id)).toHaveLength(0);
    menuQuery.mockClear();

    const equipmentLink = new URL(itemLink);
    equipmentLink.searchParams.set('axis', 'equipment');
    await act(async () => platform.navigate(equipmentLink.pathname + equipmentLink.search));
    await vi.waitFor(() => expect(calls(menuQuery, configurationPivotEndpoint.id)).toHaveLength(1));
    await vi.waitFor(() => expect(host.querySelector('[role="grid"]')?.textContent).toContain(pivotUnits[0]));
    await settleQueries();
    expect(host.textContent).not.toContain(KEY_WARNING);
    expect(calls(menuQuery, configurationPivotEndpoint.id).map(([request]) => request.params)).toEqual([expect.objectContaining(asked)]);
  });

  it('FB sweep: a pivot state does not come back after the pivot was off while the matrix was not mounted', async () => {
    openTrend(true);
    const reopenedPivot = delayedAnswer();
    const menuQuery = vi.fn(async ({ endpoint, params, context }: Request): Promise<ApiResponse<unknown>> => {
      if (endpoint === configurationTreeEndpoint.id) return ok(windowPage(params as TreeParams, 3, treeUnits));
      if (endpoint === configurationPivotEndpoint.id) return (params as TreeParams).q ? reopenedPivot.promise : { ...ok(null), outcome: 'forbidden' };
      if (endpoint === configurationHistoryEndpoint.id) return history(params, context);
      return ok(null);
    });
    await render(menuQuery);
    await vi.waitFor(() => expect(trendPanel()?.textContent).toContain(DENIED));

    // An item-axis link with an invalid page key: the warning replaces the workspace, so the matrix dispatches nothing.
    const invalidLink = new URL(window.location.href);
    invalidLink.searchParams.delete('axis');
    invalidLink.searchParams.set('status', 'unknown-status');
    await act(async () => platform.navigate(invalidLink.pathname + invalidLink.search));
    await vi.waitFor(() => expect(host.textContent).toContain(KEY_WARNING));
    menuQuery.mockClear();

    // Back on the equipment axis with another search: the pivot is asked anew and held.
    const equipmentLink = new URL(window.location.href);
    equipmentLink.searchParams.set('axis', 'equipment');
    equipmentLink.searchParams.set('status', 'all');
    equipmentLink.searchParams.set('q', 'again');
    await act(async () => platform.navigate(equipmentLink.pathname + equipmentLink.search));
    await vi.waitFor(() => expect(calls(menuQuery, configurationPivotEndpoint.id)).toHaveLength(1));
    // The tree answered under this Context and is on: its state carries the trend while the pivot starts.
    await awaitHistory();
    expect(host.textContent).not.toContain(DENIED);
    expect(calls(menuQuery, configurationHistoryEndpoint.id).map(([request]) => request.params)).toEqual([{ itemId, equipment: treeUnits }]);

    await act(async () => reopenedPivot.resolve(pivot({ offset: 0, q: 'again' }, pivotUnits)));
    await vi.waitFor(() => expect(calls(menuQuery, configurationHistoryEndpoint.id).map(([request]) => request.params))
      .toEqual([{ itemId, equipment: treeUnits }, { itemId, equipment: pivotUnits }]));
  });

  const EXCLUDE = '이 1대 빼고 다시 조회';
  const TIMED_OUT = '시간이 초과';
  const trendReads = (menuQuery: { mock: { calls: [Request, ...unknown[]][] } }) => menuQuery.mock.calls.map(([request]) => request.endpoint)
    .filter(endpoint => endpoint === configurationHistoryEndpoint.id || endpoint === configurationLendingEndpoint.id || endpoint === sourceRuns.id);
  const pageLink = (keys: string) => {
    const url = new URL(window.location.href);
    for (const [name, value] of new URLSearchParams(keys)) url.searchParams.set(name, value);
    return url;
  };
  const recoverButton = () => [...host.querySelectorAll('button')].find(button => button.textContent?.includes('되돌리기') || button.textContent?.includes('초기화'));

  it('FABLE3-C1 offers no recovery from the earlier tree request while the new search of an item-axis link is pending', async () => {
    openTrend(true);
    const nextTree = delayedAnswer();
    // A timeout whose units the SDK verifies against the granted equipment: its recovery excludes PHOTO0108 from the selection.
    const excluding = (): ApiResponse<unknown> => ({
      outcome: 'timeout', data: null, trust: null, assessments: [], correlationId: 'tree-timeout', message: 'Read timed out',
      recovery: { affectedEquipmentIds: ['PHOTO0108'], authorizedEquipmentIds: ['PHOTO0103', 'PHOTO0108'] },
    });
    const menuQuery = vi.fn(async ({ endpoint, params, context }: Request): Promise<ApiResponse<unknown>> => {
      if (endpoint === configurationTreeEndpoint.id) return (params as TreeParams).q ? nextTree.promise : excluding();
      if (endpoint === configurationPivotEndpoint.id) return pivot(params, treeUnits);
      if (endpoint === configurationHistoryEndpoint.id) return history(params, context);
      return ok(null);
    });
    const session = testSession(['analytics:view']);
    const adapter = testAdapter({
      session: () => session,
      validateScope: async () => ({ status: 'valid', grantedRooms: ['PHOTO'] }),
      menuQuery,
      listEquipmentFacts: async () => ({ version: 'facts:1', items: treeUnits.map(equipmentId => ({ equipmentId, room: 'PHOTO', axes: {} })) }),
    });
    await act(async () => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      <Configuration /><DraftProbe />
    </PlatformProvider></I18nProvider>));
    await settleQueries();
    // On the equipment axis the pivot carries the trends; the tree has timed out for this request.
    await awaitHistory();
    const selection = platform.global.selection;
    menuQuery.mockClear();

    const itemLink = pageLink('q=next');
    itemLink.searchParams.delete('axis');
    await act(async () => platform.navigate(itemLink.pathname + itemLink.search));
    await vi.waitFor(() => expect(calls(menuQuery, configurationTreeEndpoint.id)).toHaveLength(1));
    await settleQueries();
    // The tree is asked the new search and has not answered: the earlier request's timeout is not this request's answer.
    expect(host.textContent).not.toContain(EXCLUDE);
    expect(trendPanel()?.textContent).not.toContain(TIMED_OUT);
    expect(host.querySelector('[data-outcome-retry]')).toBeNull();
    expect(trendPanel()?.querySelector('[aria-busy="true"]')).toBeTruthy();
    expect(platform.global.selection).toEqual(selection);
    expect(trendReads(menuQuery)).toEqual([]);

    // The new request's own timeout is actionable: its recovery belongs to the request on screen.
    await act(async () => nextTree.resolve(excluding()));
    await vi.waitFor(() => expect(trendPanel()?.textContent).toContain(EXCLUDE));
    expect(trendPanel()?.textContent).toContain(TIMED_OUT);
  });

  it('FABLE3-C1 offers no Retry for the timeout of an earlier search while the new search is pending', async () => {
    openTrend(false);
    const nextTree = delayedAnswer();
    const menuQuery = vi.fn(async ({ endpoint, params, context }: Request): Promise<ApiResponse<unknown>> => {
      if (endpoint === configurationTreeEndpoint.id) return (params as TreeParams).q ? nextTree.promise : timeout;
      if (endpoint === configurationHistoryEndpoint.id) return history(params, context);
      return ok(null);
    });
    await render(menuQuery);
    await vi.waitFor(() => expect(trendPanel()?.querySelector('[data-outcome-retry]')).toBeTruthy());
    menuQuery.mockClear();

    await searchFor('next');
    await vi.waitFor(() => expect(calls(menuQuery, configurationTreeEndpoint.id)).toHaveLength(1));
    await settleQueries();
    // A Retry here would re-ask the new search in the name of the old search's timeout.
    expect(host.querySelector('[data-outcome-retry]')).toBeNull();
    expect(trendPanel()?.textContent).not.toContain(TIMED_OUT);
    expect(trendPanel()?.querySelector('[aria-busy="true"]')).toBeTruthy();
    expect(calls(menuQuery, configurationTreeEndpoint.id)).toHaveLength(1);

    await act(async () => nextTree.resolve(ok(windowPage({ offset: 0, q: 'next' } as TreeParams, 3, treeUnits))));
    await awaitHistory();
    expect(calls(menuQuery, configurationHistoryEndpoint.id).map(([request]) => request.params)).toEqual([{ itemId, equipment: treeUnits }]);
  });

  it('FABLE3-C1 keeps the unit cap on screen without the period recovery of the earlier reply while a new search is pending', async () => {
    openTrend(false);
    const SHORTEN = '기간 12시간으로 줄이기';
    const CAP = '최대 20대';
    const nextTree = delayedAnswer();
    const capped = (): ApiResponse<unknown> => ({ ...ok(null), outcome: 'too_large', message: 'fixed_equipment_limit: 22/20', recovery: { maxHours: 12 } });
    const menuQuery = vi.fn(async ({ endpoint, params }: Request): Promise<ApiResponse<unknown>> => {
      if (endpoint === configurationTreeEndpoint.id) return (params as TreeParams).q ? nextTree.promise : capped();
      return ok(null);
    });
    await render(menuQuery);
    const matrix = () => host.querySelector<HTMLElement>('[data-dock-panel="matrix"]');
    await vi.waitFor(() => {
      expect(matrix()?.textContent).toContain(SHORTEN);
      expect(trendPanel()?.textContent).toContain(SHORTEN);
    });
    menuQuery.mockClear();

    await searchFor('next');
    await vi.waitFor(() => expect(calls(menuQuery, configurationTreeEndpoint.id)).toHaveLength(1));
    await settleQueries();
    // The cap is the Context's population and stays; the period limit was the earlier reply's and is not offered.
    expect(matrix()?.textContent).toContain(CAP);
    expect(trendPanel()?.textContent).toContain(CAP);
    expect(host.textContent).not.toContain(SHORTEN);
    expect(trendReads(menuQuery)).toEqual([]);

    await act(async () => nextTree.resolve(capped()));
    await vi.waitFor(() => {
      expect(matrix()?.textContent).toContain(SHORTEN);
      expect(trendPanel()?.textContent).toContain(SHORTEN);
    });
  });

  it.each([
    { key: 'ref', links: ['mode=reference&ref=ETCH0125', 'mode=reference&ref=ETCH0227'], outside: REF_OUTSIDE_CONTEXT },
    { key: 'filter', links: ['filter=value.ETCH0125.number%3Agt%3A0', 'filter=value.ETCH0227.number%3Agt%3A0'], outside: null },
  ])('FABLE3-C2 warns about the out-of-Context $key the pivot rejects, with the pivot rejection first and with the tree denial first', async ({ links, outside }) => {
    const message = outside ?? (await import('../endpoints')).FILTER_OUTSIDE_CONTEXT;
    registerLentPanel('hw-time/trend', SourceTrend);
    const [pivotFirst, treeFirst] = links.map(keys => pageLink(`axis=equipment&trendItem=${itemId}&${keys}`));
    const heldTree = delayedAnswer();
    const heldPivot = delayedAnswer();
    const rejection = (): ApiResponse<unknown> => ({ outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'outside-context', message });
    const menuQuery = vi.fn(async ({ endpoint, params }: Request): Promise<ApiResponse<unknown>> => {
      const asked = JSON.stringify(params);
      if (endpoint === configurationTreeEndpoint.id) return asked.includes('ETCH0125') ? heldTree.promise : { ...ok(null), outcome: 'forbidden' };
      if (endpoint === configurationPivotEndpoint.id) {
        if (asked.includes('ETCH0125')) return rejection();
        return asked.includes('ETCH0227') ? heldPivot.promise : pivot(params, pivotUnits);
      }
      return ok(null);
    });
    window.history.replaceState(null, '', pivotFirst);
    await render(menuQuery);
    // The pivot's rejection settles while the tree is pending.
    await vi.waitFor(() => expect(host.textContent).toContain(KEY_WARNING));

    // The tree's denial settles while the pivot is pending: the trends fail closed, and nothing has rejected the key yet.
    await act(async () => platform.navigate(treeFirst.pathname + treeFirst.search));
    await vi.waitFor(() => expect(trendPanel()?.textContent).toContain(DENIED));
    await settleQueries();
    expect(host.textContent).not.toContain(KEY_WARNING);
    // The pivot's own answer to this request rejects the key, whatever the target state's source is.
    await act(async () => heldPivot.resolve(rejection()));
    await vi.waitFor(() => expect(host.textContent).toContain(KEY_WARNING));
    expect(trendReads(menuQuery)).toEqual([]);

    const recover = recoverButton();
    expect(recover).toBeDefined();
    await act(async () => recover!.click());
    // Without the key the matrix is back and the tree's denial still closes the trends.
    await vi.waitFor(() => expect(trendPanel()?.textContent).toContain(DENIED));
    expect(window.location.search).not.toContain('ETCH');
    expect(host.textContent).not.toContain(KEY_WARNING);
    expect(trendReads(menuQuery)).toEqual([]);
  });

  it.each([
    { key: 'ref', keys: 'mode=reference&ref=ETCH0125', outside: REF_OUTSIDE_CONTEXT },
    { key: 'filter', keys: 'filter=value.ETCH0125.number%3Agt%3A0', outside: null },
  ])('FABLE3-C2 warns about the out-of-Context $key when the tree denial and the pivot rejection arrive with no answer held', async ({ keys, outside }) => {
    const message = outside ?? (await import('../endpoints')).FILTER_OUTSIDE_CONTEXT;
    registerLentPanel('hw-time/trend', SourceTrend);
    const menuQuery = vi.fn(async ({ endpoint, params }: Request): Promise<ApiResponse<unknown>> => {
      if (endpoint === configurationTreeEndpoint.id) return { ...ok(null), outcome: 'forbidden' };
      if (endpoint === configurationPivotEndpoint.id) {
        return JSON.stringify(params).includes('ETCH0125')
          ? { outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'outside-context', message }
          : pivot(params, pivotUnits);
      }
      return ok(null);
    });
    window.history.replaceState(null, '', pageLink(`axis=equipment&trendItem=${itemId}&${keys}`));
    await render(menuQuery);
    await vi.waitFor(() => expect(host.textContent).toContain(KEY_WARNING));
    const recover = recoverButton();
    expect(recover).toBeDefined();
    await act(async () => recover!.click());
    await vi.waitFor(() => expect(trendPanel()?.textContent).toContain(DENIED));
    expect(window.location.search).not.toContain('ETCH');
    expect(trendReads(menuQuery)).toEqual([]);
  });

  it('FABLE3-C2 sweep: checks an equipment-axis ref against the list the pivot answered while the tree denial is the target state', async () => {
    openTrend(true);
    // The pivot lists PHOTO0107 and PHOTO0106; the tree denies, so the target state has no unit list of its own.
    const menuQuery = vi.fn(async ({ endpoint, params }: Request): Promise<ApiResponse<unknown>> =>
      endpoint === configurationPivotEndpoint.id ? pivot(params, pivotUnits) : { ...ok(null), outcome: 'forbidden' });
    await render(menuQuery);
    await vi.waitFor(() => expect(trendPanel()?.textContent).toContain(DENIED));
    await vi.waitFor(() => expect(host.querySelector('[role="grid"]')).not.toBeNull());
    await settleQueries();
    expect(host.textContent).not.toContain(KEY_WARNING);
    menuQuery.mockClear();

    // PHOTO0108 is outside the pivot's list: the link is rejected by that list, as on an axis whose query is the target state.
    const link = pageLink(`ref=${treeUnits[0]}`);
    await act(async () => platform.navigate(link.pathname + link.search));
    await vi.waitFor(() => expect(host.textContent).toContain(KEY_WARNING));
    await settleQueries();
    expect(calls(menuQuery, configurationPivotEndpoint.id)).toHaveLength(0);
    expect(trendReads(menuQuery)).toEqual([]);
  });

  // Scrolling asks the tree for a later window of rows; unlike a cell focus it selects nothing, so a held navigation stays held.
  function scrollMatrixDown() {
    const viewport = host.querySelector<HTMLElement>('[data-matrix-viewport]')!;
    viewport.scrollTop = 32 * 100;
    act(() => { viewport.dispatchEvent(new Event('scroll', { bubbles: true })); });
  }

  // Sol's probe (W-3485-FINAL-FB3 N1): the tree's request is its page keys and its row window. The page keys never change here.
  it.each([
    { name: 'period recovery', outcome: 'timeout', recovery: { maxHours: 12 }, action: '기간 12시간으로 줄이기' },
    { name: 'Retry', outcome: 'timeout', recovery: { retryable: true }, action: '다시 시도' },
    // The unit cap is the Context's population and stays on screen; only its reply's recovery belongs to the window.
    { name: 'period recovery of a unit cap', outcome: 'too_large', recovery: { maxHours: 12 }, action: '기간 12시간으로 줄이기' },
  ] as const)('FABLE4-N1 offers no $name from an earlier tree window while the window Next difference moved to is pending', async ({ outcome, recovery, action }) => {
    const capped = outcome === 'too_large';
    const NOTICE = capped ? '최대 20대' : TIMED_OUT;
    openTrend(false);
    const navigationId = (await import('../endpoints')).configurationTreeNavigationEndpoint.id;
    const heldNavigation = delayedAnswer();
    const heldScroll = delayedAnswer();
    const heldWindow = delayedAnswer();
    const refusal = (): ApiResponse<unknown> => ({ ...ok(null), outcome, message: capped ? 'fixed_equipment_limit: 22/20' : 'Read timed out', recovery });
    const destination = TREE_WINDOW * 2;
    const menuQuery = vi.fn(async ({ endpoint, params, context }: Request): Promise<ApiResponse<unknown>> => {
      if (endpoint === navigationId) return heldNavigation.promise;
      if (endpoint === configurationTreeEndpoint.id) {
        const { offset } = params as TreeParams;
        if (offset === 0) return ok(windowPage(params as TreeParams, FULL_TREE, treeUnits));
        return offset === destination ? heldWindow.promise : heldScroll.promise;
      }
      if (endpoint === configurationHistoryEndpoint.id) return history(params, context);
      return ok(null);
    });
    await render(menuQuery);
    await awaitHistory();
    const period = [platform.global.from, platform.global.to];
    const offsets = () => calls(menuQuery, configurationTreeEndpoint.id).map(([request]) => (request.params as TreeParams).offset);
    const offered = () => [...(trendPanel()?.querySelectorAll('button') ?? [])].some(button => button.textContent?.includes(action));

    // Next difference is asked from the first window and held.
    const next = await vi.waitFor(() => {
      const button = host.querySelector<HTMLButtonElement>('button[aria-label="다음 차이"]');
      expect(button).toBeTruthy();
      return button!;
    });
    await act(async () => next.click());
    await vi.waitFor(() => expect(calls(menuQuery, navigationId)).toHaveLength(1));

    // The grid moves to another window. A unit list is the Context's population, not one window's evidence (R2.3): the
    // history stays as it is while that window loads, and nothing is read again.
    menuQuery.mockClear();
    scrollMatrixDown();
    await vi.waitFor(() => expect(offsets()).toHaveLength(1));
    await settleQueries();
    const scrolledParams = calls(menuQuery, configurationTreeEndpoint.id)[0]![0].params;
    const scrolled = offsets()[0]!;
    expect(scrolled).toBeGreaterThan(0);
    expect(scrolled).not.toBe(destination);
    expect(trendPanel()?.querySelector('[data-lane-scroll]')).toBeTruthy();
    expect(trendPanel()?.querySelector('[aria-busy="true"]')).toBeNull();
    expect(trendReads(menuQuery)).toEqual([]);
    // That window's read is refused with a recovery of its own.
    await act(async () => heldScroll.resolve(refusal()));
    await vi.waitFor(() => expect(offered()).toBe(true));
    expect(trendPanel()?.textContent).toContain(NOTICE);
    menuQuery.mockClear();

    // Next difference answers and moves the grid to a third window, whose read is held. Only the first row differs from the
    // refused window's request: the expansion and every page key are the same.
    await act(async () => heldNavigation.resolve(ok({ focus: `cfg-${String(destination).padStart(6, '0')}`, expanded: [], offset: destination, ordinal: destination + 1, total: FULL_TREE, linkedMotion: null })));
    await vi.waitFor(() => expect(offsets()).toEqual([destination]));
    expect(calls(menuQuery, configurationTreeEndpoint.id)[0]![0].params).toEqual({ ...(scrolledParams as TreeParams), offset: destination });
    await settleQueries();
    // The refusal answered another window: neither its recovery nor its message is this request's.
    expect(offered()).toBe(false);
    expect(host.textContent).not.toContain(action);
    if (capped) expect(trendPanel()?.textContent).toContain(NOTICE);
    else {
      expect(trendPanel()?.textContent).not.toContain(NOTICE);
      expect(trendPanel()?.querySelector('[aria-busy="true"]')).toBeTruthy();
    }
    expect([platform.global.from, platform.global.to]).toEqual(period);
    expect(trendReads(menuQuery)).toEqual([]);

    // The current window's own refusal is actionable.
    await act(async () => heldWindow.resolve(refusal()));
    await vi.waitFor(() => expect(offered()).toBe(true));
    expect(trendPanel()?.textContent).toContain(NOTICE);

    // The window is the mounted matrix's scroll position: after a page-key warning replaced the matrix, the next matrix asks
    // the first window again, not the one the earlier matrix had moved to.
    const invalid = pageLink('hwTrendItem=not-a-row');
    await act(async () => platform.navigate(invalid.pathname + invalid.search));
    await vi.waitFor(() => expect(host.textContent).toContain(KEY_WARNING));
    expect(host.querySelector('[data-matrix-viewport]')).toBeNull();
    const recover = recoverButton();
    expect(recover).toBeDefined();
    await act(async () => recover!.click());
    await vi.waitFor(() => expect(host.querySelector(`[data-matrix-row="${itemId}"]`)).not.toBeNull());
    expect(trendPanel()?.textContent).not.toContain(NOTICE);
  });

  // Sol's probe (W-3485-FINAL-FB4 R1): the unit a page key names leaves the applied Context between two windows of one request.
  it.each([
    { key: 'ref', keys: 'mode=reference&ref=PHOTO0103', outside: REF_OUTSIDE_CONTEXT },
    { key: 'filter', keys: 'filter=value.PHOTO0103.number%3Agt%3A0', outside: null },
  ])('FABLE5-R1 keeps the warning for a $key the tree rejects at a later window: the page asks nothing again and shows no rows under the key', async ({ keys, outside }) => {
    const message = outside ?? (await import('../endpoints')).FILTER_OUTSIDE_CONTEXT;
    window.history.replaceState(null, '', pageLink(keys));
    const afterRejection = delayedAnswer();
    let rejected = false;
    const menuQuery = vi.fn(async ({ endpoint, params }: Request): Promise<ApiResponse<unknown>> => {
      if (endpoint !== configurationTreeEndpoint.id) return ok(null);
      const asked = params as TreeParams;
      if (!JSON.stringify(asked).includes('PHOTO0103')) return ok(windowPage(asked, FULL_TREE, treeUnits));
      if (asked.offset > 0) {
        rejected = true;
        return { outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'outside-context', message };
      }
      // Once rejected, a read of the key the page should not send is held: its rows would otherwise hide that it was sent.
      return rejected ? afterRejection.promise : ok(windowPage(asked, FULL_TREE, treeUnits));
    });
    await render(menuQuery);
    await vi.waitFor(() => expect(host.querySelector(`[data-matrix-row="${itemId}"]`)).not.toBeNull());
    const treeRequests = () => calls(menuQuery, configurationTreeEndpoint.id).map(([request]) => request.params as TreeParams);

    scrollMatrixDown();
    await vi.waitFor(() => expect(treeRequests()).toHaveLength(2));
    const scrolled = treeRequests()[1]!.offset;
    expect(scrolled).toBeGreaterThan(0);
    await vi.waitFor(() => expect(host.textContent).toContain(KEY_WARNING));
    await settleQueries();
    // The warning replaced the matrix. That changes nothing the tree is asked: the rejected request stays the page's
    // request, so the warning stands with no read behind it and no rows of the earlier window under the rejected key.
    expect(treeRequests().map(({ offset }) => offset)).toEqual([0, scrolled]);
    expect(host.textContent).toContain(KEY_WARNING);
    expect(host.querySelector('[data-matrix-row]')).toBeNull();
    // The applied page keys (a value filter is not written to the address bar).
    expect(JSON.stringify(platform.page)).toContain('PHOTO0103');

    // Removing the key is the user's action: the request changes, and the matrix that follows starts at the top, asked once.
    menuQuery.mockClear();
    const recover = recoverButton();
    expect(recover).toBeDefined();
    await act(async () => recover!.click());
    await vi.waitFor(() => expect(host.querySelector(`[data-matrix-row="${itemId}"]`)).not.toBeNull());
    await settleQueries();
    expect(host.textContent).not.toContain(KEY_WARNING);
    expect(JSON.stringify(platform.page)).not.toContain('PHOTO0103');
    expect(treeRequests().map(({ offset, expanded }) => [offset, expanded])).toEqual([[0, []]]);
    expect(JSON.stringify(treeRequests())).not.toContain('PHOTO0103');
  });

  const RECIPE = '이 패널 만든 방법';
  const matrixToolbar = () => host.querySelector('[data-configuration-toolbar]');
  const recipeBack = () => [...host.querySelectorAll<HTMLButtonElement>('[data-dock-panel="matrix"] button')].find(button => (button.getAttribute('aria-label') ?? button.textContent)?.includes('앞면으로'));
  // The matrix panel's menu item turns the panel over: the matrix component unmounts while its panel shows how it is built.
  async function openMatrixRecipe() {
    const trigger = await vi.waitFor(() => {
      const found = host.querySelector<HTMLElement>('[data-dock-group-actions][data-dock-active="matrix"] [data-dock-group-menu]');
      expect(found).not.toBeNull();
      return found!;
    });
    await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    const item = await vi.waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent?.includes(RECIPE));
      expect(found).toBeDefined();
      return found!;
    });
    await act(async () => item.click());
    await vi.waitFor(() => expect(recipeBack()).toBeDefined());
    expect(matrixToolbar()).toBeNull();
  }
  async function closeMatrixRecipe() {
    await act(async () => recipeBack()!.click());
    await vi.waitFor(() => expect(matrixToolbar()).not.toBeNull());
  }
  const retryIn = (panel: HTMLElement | null) => panel?.querySelector<HTMLButtonElement>('[data-outcome-retry]') ?? null;

  // Sol's probe (W-3485-FINAL-FB4 R2).
  it('FABLE5-R2 Retry in the history re-asks the tree while the matrix shows its recipe, and the matrix coming back reads nothing again', async () => {
    openTrend(false);
    let timedOut = true;
    const menuQuery = vi.fn(async ({ endpoint, params, context }: Request): Promise<ApiResponse<unknown>> => {
      if (endpoint === configurationTreeEndpoint.id) return timedOut ? timeout : ok(windowPage(params as TreeParams, 3, treeUnits));
      if (endpoint === configurationHistoryEndpoint.id) return history(params, context);
      return ok(null);
    });
    await render(menuQuery);
    await vi.waitFor(() => expect(retryIn(trendPanel())).toBeTruthy());

    await openMatrixRecipe();
    // The history still shows the tree's timeout and its Retry: no matrix is mounted to ask the tree.
    const retry = retryIn(trendPanel());
    expect(retry).toBeTruthy();
    menuQuery.mockClear();
    timedOut = false;
    await act(async () => retry!.click());
    await awaitHistory();
    expect(calls(menuQuery, configurationTreeEndpoint.id).map(([request]) => (request.params as TreeParams).offset)).toEqual([0]);
    expect(calls(menuQuery, configurationPivotEndpoint.id)).toHaveLength(0);
    expect(calls(menuQuery, configurationHistoryEndpoint.id).map(([request]) => request.params)).toEqual([{ itemId, equipment: treeUnits }]);
    expect(matrixToolbar()).toBeNull();

    // The page asked the tree, not the matrix: the matrix that comes back draws the answer the page already has.
    menuQuery.mockClear();
    await closeMatrixRecipe();
    await vi.waitFor(() => expect(host.querySelector(`[data-matrix-row="${itemId}"]`)).not.toBeNull());
    await settleQueries();
    expect(menuQuery.mock.calls.map(([request]) => request.endpoint)).toEqual([]);
  });

  it('FABLE5-R2 keeps the refused window and its Retry while no matrix is mounted, and each next matrix starts at the top with one read', async () => {
    openTrend(false);
    const heldWindow = delayedAnswer();
    let later: 'held' | 'ok' = 'held';
    const menuQuery = vi.fn(async ({ endpoint, params, context }: Request): Promise<ApiResponse<unknown>> => {
      if (endpoint === configurationTreeEndpoint.id) {
        const asked = params as TreeParams;
        return asked.offset > 0 && later === 'held' ? heldWindow.promise : ok(windowPage(asked, FULL_TREE, treeUnits));
      }
      if (endpoint === configurationHistoryEndpoint.id) return history(params, context);
      return ok(null);
    });
    await render(menuQuery);
    await awaitHistory();
    const treeOffsets = () => calls(menuQuery, configurationTreeEndpoint.id).map(([request]) => (request.params as TreeParams).offset);

    // A later window times out: the history shows that refusal and its Retry.
    menuQuery.mockClear();
    scrollMatrixDown();
    await vi.waitFor(() => expect(treeOffsets()).toHaveLength(1));
    const scrolled = treeOffsets()[0]!;
    expect(scrolled).toBeGreaterThan(0);
    await act(async () => heldWindow.resolve(timeout));
    await vi.waitFor(() => expect(retryIn(trendPanel())).toBeTruthy());

    // The recipe replaces the matrix. The page still asks the refused window, so its refusal and Retry stand, and Retry
    // re-asks that window, not the first one.
    menuQuery.mockClear();
    await openMatrixRecipe();
    await settleQueries();
    expect(treeOffsets()).toEqual([]);
    const retry = retryIn(trendPanel());
    expect(retry).toBeTruthy();
    later = 'ok';
    await act(async () => retry!.click());
    await awaitHistory();
    expect(treeOffsets()).toEqual([scrolled]);
    expect(calls(menuQuery, configurationHistoryEndpoint.id).map(([request]) => request.params)).toEqual([{ itemId, equipment: treeUnits }]);

    // The matrix that comes back has no scroll position: it starts at the top, with one read of the first window.
    menuQuery.mockClear();
    await closeMatrixRecipe();
    await vi.waitFor(() => expect(host.querySelector(`[data-matrix-row="${itemId}"]`)).not.toBeNull());
    await settleQueries();
    expect(treeOffsets()).toEqual([0]);
    expect(trendReads(menuQuery)).toEqual([]);

    // The same after a page-key warning: the window is held while the warning shows (no read), and the page asks the first
    // window once when the warning ends, never the window the earlier matrix had moved to.
    scrollMatrixDown();
    await vi.waitFor(() => expect(treeOffsets()).toEqual([0, scrolled]));
    await vi.waitFor(() => expect(host.querySelector('[data-matrix-viewport]')?.getAttribute('aria-busy')).toBe('false'));
    menuQuery.mockClear();
    const invalid = pageLink('hwTrendItem=not-a-row');
    await act(async () => platform.navigate(invalid.pathname + invalid.search));
    await vi.waitFor(() => expect(host.textContent).toContain(KEY_WARNING));
    await settleQueries();
    expect(treeOffsets()).toEqual([]);
    const recover = recoverButton();
    expect(recover).toBeDefined();
    await act(async () => recover!.click());
    await vi.waitFor(() => expect(host.querySelector(`[data-matrix-row="${itemId}"]`)).not.toBeNull());
    await settleQueries();
    expect(treeOffsets()).toEqual([0]);
  });

  // Sol's probe (W-3485-FINAL-FB5 R1): the page's query keeps the rows of the search before, and outlives the matrix that showed them.
  it('FABLE6-R1 shows a reopened matrix loading while its search is pending, not the rows its earlier mount kept, and keeps rows again once it has shown its own', async () => {
    const searches = new Map<string, ReturnType<typeof delayedAnswer>>();
    const menuQuery = vi.fn(async ({ endpoint, params }: Request): Promise<ApiResponse<unknown>> => {
      if (endpoint !== configurationTreeEndpoint.id) return ok(null);
      const asked = params as TreeParams;
      if (!asked.q) return ok(windowPage(asked, 3, treeUnits));
      if (!searches.has(asked.q)) searches.set(asked.q, delayedAnswer());
      return searches.get(asked.q)!.promise;
    });
    await render(menuQuery);
    const rowIds = () => [...host.querySelectorAll('[data-matrix-row]')].map(row => row.getAttribute('data-matrix-row'));
    const loading = () => host.querySelector('[data-dock-panel="matrix"] .ap-query-view-loading');
    const searched = () => calls(menuQuery, configurationTreeEndpoint.id).map(([request]) => (request.params as TreeParams).q);
    await vi.waitFor(() => expect(rowIds()).toHaveLength(3));

    // One mounted matrix keeps its rows while its next search loads.
    menuQuery.mockClear();
    await searchFor('Pressure');
    await vi.waitFor(() => expect(searched()).toEqual(['Pressure']));
    await settleQueries();
    expect(rowIds()).toHaveLength(3);
    expect(loading()).toBeNull();

    // The recipe replaces the matrix and the matrix comes back before the search answers: this mount has shown no rows of
    // its own, so it loads. The search it asks is the one already in flight.
    await openMatrixRecipe();
    await closeMatrixRecipe();
    await settleQueries();
    expect(host.querySelector<HTMLInputElement>('input[type="search"]')?.value).toBe('Pressure');
    expect(rowIds()).toEqual([]);
    expect(loading()).not.toBeNull();
    expect(searched()).toEqual(['Pressure']);

    await act(async () => searches.get('Pressure')!.resolve(ok(windowPage(calls(menuQuery, configurationTreeEndpoint.id)[0]![0].params as TreeParams, 1, treeUnits))));
    await vi.waitFor(() => expect(rowIds()).toEqual([itemId]));
    expect(loading()).toBeNull();
    expect(searched()).toEqual(['Pressure']);

    // Now the rows are this mount's own: its next search keeps them, as the first mount's did.
    await searchFor('Gas');
    await vi.waitFor(() => expect(searched()).toEqual(['Pressure', 'Gas']));
    await settleQueries();
    expect(rowIds()).toEqual([itemId]);
    expect(loading()).toBeNull();
  });
});
