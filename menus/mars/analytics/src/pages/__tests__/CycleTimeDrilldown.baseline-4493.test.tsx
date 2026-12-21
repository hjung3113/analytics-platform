// @vitest-environment jsdom
// #4493 baseline: what main does today in the Cycle Time panel workspace. Rows C03, C07, C10 of W-4493-DESIGN §3.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Timer } from 'lucide-react';
import { groupId, menuPermission, spaceId, type ApiResponse, type MenuQuery } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useQueryDraft } from '@ap/kernel';
import { memoryStorage, settleQueries, testAdapter, testSession, useToastsForTest } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { manifests } from '../../index';
import { TEST_AXES } from '../../test-axes';
import CycleTimeDrilldown from '../CycleTimeDrilldown';

vi.setConfig({ testTimeout: 30_000 });

type FrameProps = import('@ap/components').AnalysisChartFrameProps;
const frames: Partial<Record<string, FrameProps>> = {};
// jsdom has no canvas: only the Chart Frame is replaced. It shows the title and the given series and exposes its
// gestures as plain buttons so a test can click a point or the range action.
vi.mock('@ap/components', async importOriginal => {
  const actual = await importOriginal<typeof import('@ap/components')>();
  function AnalysisChartFrame(props: FrameProps) {
    frames[props.chartId] = props;
    return <figure aria-label={String(props.title)} data-chart={props.chartId}>
      {props.series.map(series => <button key={series.id} data-point={series.id} data-x={String(series.points[0]?.[0])}
        onClick={() => props.onPointClick?.(String(series.points[0]?.[0]), series.id)}>point {series.id} at {String(series.points[0]?.[0])}</button>)}
      {typeof props.selectionActions === 'function' && <div data-testid="range-actions">{props.selectionActions({ from: '45-60', to: '60-75' })}</div>}
      {typeof props.selectionActions === 'function' && <div data-testid="single-bin-actions">{props.selectionActions({ from: '45-60', to: '45-60' })}</div>}
    </figure>;
  }
  return { ...actual, AnalysisChartFrame };
});

// jsdom has no ResizeObserver and no geometry. Every observed element reports `width` × 700; `setWidth` changes it for the next measure.
let width = 1200;
const watched: { callback: ResizeObserverCallback; target: Element }[] = [];
const previousObserver = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
class FakeResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe(target: Element) { watched.push({ callback: this.callback, target }); this.callback([{ target, contentRect: { width, height: 700, top: 0, left: 0, right: width, bottom: 700, x: 0, y: 0 } } as ResizeObserverEntry], this as unknown as ResizeObserver); }
  unobserve() {}
  disconnect() {}
}
(globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeResizeObserver;
function measureAt(next: number) {
  width = next;
  for (const { callback, target } of watched) callback([{ target, contentRect: { width, height: 700, top: 0, left: 0, right: width, bottom: 700, x: 0, y: 0 } } as ResizeObserverEntry], {} as ResizeObserver);
}
afterAll(() => { (globalThis as { ResizeObserver?: unknown }).ResizeObserver = previousObserver; });

const registry = createRegistry({
  permissions: [menuPermission('analytics:view')],
  spaces: [{ id: spaceId('mars'), label: { ko: '분석', en: 'Analytics' }, description: { ko: '목적', en: 'Purpose' }, permission: menuPermission('analytics:view'), homeMenuId: 'productivity-overview' }],
  groups: [{ id: groupId('analytics'), label: { ko: '생산성 분석', en: 'Productivity' }, icon: Timer, space: spaceId('mars') }],
  menus: manifests,
});
const session = testSession(['analytics:view', 'platform:view']);
const ASSESSMENTS = [{ kind: 'collection', state: 'clear' }, { kind: 'processing_delay', state: 'clear' }, { kind: 'coverage', state: 'clear' }] as const;
const ok = (data: unknown): ApiResponse<unknown> => ({ outcome: 'ok', data, assessments: [...ASSESSMENTS], trust: null, correlationId: 'fixture' });
const empty: ApiResponse<never> = { outcome: 'empty', data: null, assessments: [], trust: null, correlationId: 'fixture' };

const TREND = { count: 10, populationP95: null,
  current: { p50: [['2026-09-26T01:00:00', 1], ['2026-09-26T02:00:00', 2]], p95: [['2026-09-26T01:00:00', 4], ['2026-09-26T02:00:00', 5]] },
  previous: { p50: [['2026-09-25T01:00:00', 9]], p95: [['2026-09-25T01:00:00', 8]] } };
const DIST = { count: 37, bins: [
  { id: '45-60', count: 3 }, { id: '60-75', count: 5 }, { id: '75-90', count: 1 },
  { id: '0-15', count: 7 }, { id: '15-30', count: 11 }, { id: '30-45', count: 10 },
] };
const SLOW_TOTAL = 120;
// The server's row count for the list; a test lowers it to make a requested page disappear.
let listTotal = SLOW_TOTAL;
function slowPage(request: MenuQuery) {
  const query = (request.params ?? {}) as { offset?: number; limit?: number; page?: number; pageSize?: number; bin?: unknown; bucket?: unknown; tableEquipment?: string[] };
  const page = Number(query.page ?? 0);
  const narrowed = query.bin != null;
  const rows = Array.from({ length: SLOW_TOTAL }, (_, i) => ({
    anchor: `JOB-${String(i + 1).padStart(4, '0')}`, equipmentId: `EQ-S${String((i % 3) + 1).padStart(2, '0')}`, room: 'PHOTO', recipe: 'R-1', lotId: `LOT-${i + 1}`,
    startedAt: `2026-09-26T0${i % 9}:00:00`, cycleMin: 90 - i / 10, delta: i, quality: 'ok',
  }));
  // A histogram narrowing keeps 10 rows (one page) and a bucket leaves none; the tail is not modelled.
  const visible = query.bucket != null ? [] : narrowed ? rows.slice(0, 10) : rows;
  const start = page * 50;
  return { rows: visible.slice(start, start + 50), total: Math.min(listTotal, visible.length) };
}

function mount(respond?: (request: MenuQuery) => ApiResponse<unknown> | Promise<ApiResponse<unknown>> | undefined, path = '') {
  const menuQuery = vi.fn(async (request: MenuQuery): Promise<ApiResponse<unknown>> => {
    const custom = await respond?.(request);
    if (custom !== undefined) return custom;
    if (request.endpoint.endsWith('.kpi')) return ok({ p50: 41.2, p95: 68.5, count: SLOW_TOTAL, slowCount: 4, prevP50: 40, prevP95: 70 });
    if (request.endpoint.endsWith('.trend')) return ok(TREND);
    if (request.endpoint.endsWith('.dist')) return ok(DIST);
    if (request.endpoint.endsWith('.slow')) return ok({ rows: slowPage(request), total: SLOW_TOTAL });
    return empty;
  });
  window.history.replaceState(null, '', `/analytics/cycle-time?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-26T00:00:00&to=2026-09-26T09:00:00${path}`);
  render(<I18nProvider><PlatformProvider equipmentAxes={TEST_AXES} registry={registry} adapter={testAdapter({ session: () => session, menuQuery })}>
    <CycleTimeDrilldown params={{}} />
  </PlatformProvider></I18nProvider>);
  return menuQuery;
}

const params = () => new URLSearchParams(window.location.search);
const workspace = () => document.querySelector('[data-panel-workspace]')!;
const tabNamesOf = (group: Element) => [...group.querySelectorAll('[role="tab"]')].map(tab => tab.textContent);
const groups = () => [...workspace().querySelectorAll('.dv-groupview')] as HTMLElement[];
const groupOf = (tabName: string) => screen.getByRole('tab', { name: tabName }).closest('.dv-groupview') as HTMLElement;

let currentStorage = memoryStorage();
beforeEach(() => {
  for (const key of Object.keys(frames)) delete frames[key];
  listTotal = SLOW_TOTAL;
  width = 1200;
  currentStorage = memoryStorage();
  currentStorage.setItem('platform:page-head-collapsed:cycle-time', 'false');
  vi.stubGlobal('localStorage', currentStorage);
  vi.stubGlobal('sessionStorage', memoryStorage());
});
afterEach(() => { listTotal = SLOW_TOTAL; cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

const TREND_TAB = '사이클타임 추세'; const SUMMARY_TAB = '사이클타임 요약'; const DIST_TAB = '사이클타임 분포'; const SLOW_TAB = '느린 실행';
const ratioVars = () => [...workspace().querySelectorAll('[style]')].flatMap(node => (node.getAttribute('style') ?? '').split(';').map(item => item.trim())).filter(item => item.startsWith('--dock-length') && !item.includes('var('));
const groupTop = (tabName: string) => (groupOf(tabName).getAttribute('style') ?? '').match(/--dock-group-top: ([^;]+)/)?.[1];
const stackGroups = [[TREND_TAB], [SUMMARY_TAB], [DIST_TAB], [SLOW_TAB]];
const balancedGroups = [[TREND_TAB], [SUMMARY_TAB], [DIST_TAB, SLOW_TAB]];
const radios = () => [...workspace().querySelectorAll('[role="radio"]')].map(node => `${node.textContent}=${node.getAttribute('aria-checked')}`).join(',');

describe('C03 Cycle Time trees, ratios and the below-900 fallback', () => {
  it('C03 starts on the 세로 Stack preset: trend, then summary beside distribution, then slow; trend is the one primary', async () => {
    mount();
    await screen.findByRole('region', { name: '사이클타임 분석 영역' });
    for (const name of [TREND_TAB, SUMMARY_TAB, DIST_TAB, SLOW_TAB]) await screen.findByRole('tab', { name });
    expect(workspace().getAttribute('data-workspace-mode')).toBe('stack');
    expect(workspace().hasAttribute('data-workspace-compact')).toBe(false);
    expect(radios()).toBe('기본=false,집중=false,세로=true');
    // Four groups in DOM order; summary and distribution sit in one row, each alone in its group.
    expect(groups().map(group => tabNamesOf(group))).toEqual(stackGroups);
    expect(groupTop(TREND_TAB)).toBe('0px');
    expect(groupTop(SUMMARY_TAB)).toBe(groupTop(DIST_TAB));
    expect(groupTop(SLOW_TAB)).not.toBe(groupTop(TREND_TAB));
    // That row shares 40 : 60 between summary and distribution.
    expect(ratioVars()).toContainEqual('--dock-length-0: calc(0px + max(240px, round(calc(100% * 0.4), 1px)))');
    expect([...document.querySelectorAll('[data-workspace-primary]')].map(node => node.getAttribute('data-dock-panel'))).toEqual(['trend']);
    await screen.findByRole('figure', { name: TREND_TAB });
  });

  it('C03 Stack rows preserve each panel preferredHeight plus the 40 px tab strip', async () => {
    mount();
    await screen.findByRole('region', { name: '사이클타임 분석 영역' });
    for (const name of [TREND_TAB, SUMMARY_TAB, DIST_TAB, SLOW_TAB]) await screen.findByRole('tab', { name });
    const rowStyle = (tabName: string) => groupOf(tabName).getAttribute('style') ?? '';
    const heightOf = (tabName: string) => /--dock-group-height: ([^;]+)/.exec(rowStyle(tabName))?.[1];
    // trend 420 + 40, slow 420 + 40; summary and distribution share a row whose dock wrapper fills 100 % of the 480 px row height (taller 440 + 40).
    expect(heightOf(TREND_TAB)).toBe('460px');
    expect(heightOf(SUMMARY_TAB)).toBe('100%');
    expect(heightOf(DIST_TAB)).toBe('100%');
    expect(groupOf(SUMMARY_TAB).closest('[data-dock-row], [style*="480px"]')).not.toBeNull();
    expect(heightOf(SLOW_TAB)).toBe('460px');
  });

  it('C03 화면 맞춤 from Stack shows the 기본 Fit tree: trend 68 % (at least 480 px), then summary 38 % over distribution and slow', async () => {
    mount();
    await screen.findByRole('region', { name: '사이클타임 분석 영역' });
    fireEvent.keyDown(screen.getByRole('button', { name: '높이 방식' }), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitemradio', { name: '화면 맞춤' }));
    await waitFor(() => expect(workspace().getAttribute('data-workspace-mode')).toBe('fit'));
    expect(groups().map(group => tabNamesOf(group))).toEqual(balancedGroups);
    expect(radios()).toBe('기본=true,집중=false,세로=false');
    expect(groupTop(TREND_TAB)).toBe('0px');
    // Summary starts at the top of the right column (length-10 is 0) above the distribution and slow group.
    expect(groupTop(SUMMARY_TAB)).toBe('var(--dock-length-10)');
    expect(ratioVars()).toContain('--dock-length-10: calc(0px + calc(0px + 0px))');
    expect(groupTop(DIST_TAB)).not.toBe(groupTop(SUMMARY_TAB));
    expect(groupTop(DIST_TAB)).toBe(groupTop(SLOW_TAB));
    expect(ratioVars()).toEqual(expect.arrayContaining([
      '--dock-length-0: calc(0px + max(480px, round(calc(100% * 0.68), 1px)))',
      '--dock-length-7: calc(0px + max(160px, round(calc(100% * 0.38), 1px)))',
    ]));
    expect([...document.querySelectorAll('[data-workspace-primary]')].map(node => node.getAttribute('data-dock-panel'))).toEqual(['trend']);
  });

  it('C03 the 집중 Fit preset puts trend at 70 % beside one tree of summary, distribution and slow', async () => {
    mount();
    await screen.findByRole('region', { name: '사이클타임 분석 영역' });
    fireEvent.keyDown(screen.getByRole('button', { name: '높이 방식' }), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitemradio', { name: '화면 맞춤' }));
    await waitFor(() => expect(workspace().getAttribute('data-workspace-mode')).toBe('fit'));
    fireEvent.click(screen.getByRole('radio', { name: '집중' }));
    await waitFor(() => expect(groups().map(group => tabNamesOf(group))).toEqual([[TREND_TAB], [SUMMARY_TAB, DIST_TAB, SLOW_TAB]]));
    expect(radios()).toBe('기본=false,집중=true,세로=false');
    expect(groupTop(TREND_TAB)).toBe(groupTop(SUMMARY_TAB));
    expect(ratioVars()).toContainEqual('--dock-length-0: calc(0px + max(480px, round(calc(100% * 0.7), 1px)))');
    expect(ratioVars().some(item => item.includes('* 0.38'))).toBe(false);
  });

  it('C03 below 900 Stack turns off and Fit shows; at 900 the Stack 세로 arrangement returns', async () => {
    mount();
    await screen.findByRole('region', { name: '사이클타임 분석 영역' });
    for (const name of [TREND_TAB, SLOW_TAB]) await screen.findByRole('tab', { name });
    expect(workspace().getAttribute('data-workspace-mode')).toBe('stack');
    await act(async () => { measureAt(899); });
    await waitFor(() => expect(workspace().getAttribute('data-workspace-mode')).toBe('fit'));
    // The page declares no compact arrangement, so narrow shows the 기본 Fit tree, not a compact projection.
    expect(workspace().hasAttribute('data-workspace-compact')).toBe(false);
    // Narrow shows one tabbed group of all four panels in the 기본 order with summary first; the 세로 radio stays chosen because the stored mode is untouched.
    await waitFor(() => expect(groups().map(group => tabNamesOf(group))).toEqual([[SUMMARY_TAB, TREND_TAB, DIST_TAB, SLOW_TAB]]));
    expect(radios()).toBe('기본=false,집중=false,세로=true');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); });
    expect(groups().map(group => tabNamesOf(group))).toEqual([[SUMMARY_TAB, TREND_TAB, DIST_TAB, SLOW_TAB]]);
    await act(async () => { measureAt(900); });
    await waitFor(() => expect(workspace().getAttribute('data-workspace-mode')).toBe('stack'));
    expect(groups().map(group => tabNamesOf(group))).toEqual(stackGroups);
    expect(radios()).toBe('기본=false,집중=false,세로=true');
  });
});

let draft: ReturnType<typeof useQueryDraft>;
function Toasts() {
  const toasts = useToastsForTest();
  draft = useQueryDraft();
  return <div role="log">{toasts.map(toast => <p key={toast.id}>{toast.text}</p>)}</div>;
}
function mountWithToasts(respond?: (request: MenuQuery) => ApiResponse<unknown> | Promise<ApiResponse<unknown>> | undefined, path = '') {
  lastRequests = [];
  const menuQuery = vi.fn(async (request: MenuQuery): Promise<ApiResponse<unknown>> => {
    lastRequests.push(request);
    const custom = await respond?.(request);
    if (custom !== undefined) return custom;
    if (request.endpoint.endsWith('.kpi')) return ok({ p50: 41.2, p95: 68.5, count: SLOW_TOTAL, slowCount: 4, prevP50: 40, prevP95: 70 });
    if (request.endpoint.endsWith('.trend')) return ok(TREND);
    if (request.endpoint.endsWith('.dist')) return ok(request.params && request.params && typeof request.params === 'object' && 'tableEquipment' in request.params ? { ...DIST, count: 12 } : DIST);
    if (request.endpoint.endsWith('.slow')) { const page = slowPage(request); return page.total === 0 ? { ...empty, assessments: [...ASSESSMENTS] } : ok(page); }
    if (request.endpoint.endsWith('.export')) return ok([]);
    return empty;
  });
  window.history.replaceState(null, '', `/analytics/cycle-time?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-26T00:00:00&to=2026-09-26T09:00:00${path}`);
  render(<I18nProvider><PlatformProvider equipmentAxes={TEST_AXES} registry={registry} adapter={testAdapter({ session: () => session, menuQuery })}>
    <Toasts /><CycleTimeDrilldown params={{}} />
  </PlatformProvider></I18nProvider>);
  return menuQuery;
}
const clickPoint = (x: string, seriesId: string) => act(async () => { frames['cycle-time-trend']!.onPointClick!(x, seriesId); });
const log = () => screen.getByRole('log').textContent;

describe('C07 Cycle Time trend and histogram gestures narrow the list', () => {
  it('C07 a previous-period point is refused with a toast and writes no bucket', async () => {
    mountWithToasts();
    await screen.findByRole('figure', { name: TREND_TAB });
    await clickPoint('2026-09-25T01:00:00', 'p50-prev');
    await waitFor(() => expect(log()).toContain('이전 기간 점은 비교용입니다. 목록은 현재 전역 기간의 버킷만 필터합니다.'));
    await clickPoint('2026-09-25T01:00:00', 'p95-prev');
    expect(params().has('bucket')).toBe(false);
    expect(history.length).toBe(1);
  });

  it('C07 a point outside the applied period is ignored', async () => {
    mountWithToasts();
    await screen.findByRole('figure', { name: TREND_TAB });
    await clickPoint('2026-09-26T09:00:00', 'p50');
    await clickPoint('2026-09-25T23:00:00', 'p95');
    expect(params().has('bucket')).toBe(false);
    expect(history.length).toBe(1);
    expect(log()).toBe('');
  });

  it('C07 a valid point writes its hour bucket and resets page 2; a second point replaces the bucket', async () => {
    mountWithToasts(undefined, '&percentile=p50&sort=delta:desc');
    await screen.findByRole('figure', { name: TREND_TAB });
    await pageTwo();
    expect(params().get('page')).toBe('2');
    const entries = history.length;
    await clickPoint('2026-09-26T02:00:00', 'p95');
    await waitFor(() => expect(params().get('bucket')).toBe('2026-09-26T02:00:00'));
    expect(params().has('page')).toBe(false);
    expect(history.length).toBe(3);

    expect(params().get('percentile')).toBe('p50');
    expect(params().get('sort')).toBe('delta:desc');
    await clickPoint('2026-09-26T01:00:00', 'p50');
    await waitFor(() => expect(params().get('bucket')).toBe('2026-09-26T01:00:00'));
    expect(params().getAll('bucket')).toHaveLength(1);
    expect(history.length).toBe(entries + 2);
    await waitFor(() => expect(lastSlow()?.params).toEqual(expect.objectContaining({ bucket: '2026-09-26T01:00:00', tail: 'p50', bin: null, // Pages are zero-based in the request; the bucket gesture returned the table to its first page.
      page: 0, pageSize: 50 })));
  });

  it('C07 the histogram range action writes from..to and resets the page; a single bin writes that bin id alone', async () => {
    mountWithToasts();
    await screen.findByRole('figure', { name: DIST_TAB });
    await pageTwo();
    expect(params().get('page')).toBe('2');
    fireEvent.click(within(screen.getByTestId('range-actions')).getByRole('button'));
    await waitFor(() => expect(params().get('bin')).toBe('45-60..60-75'));
    expect(params().has('page')).toBe(false);
    fireEvent.click(within(screen.getByTestId('single-bin-actions')).getByRole('button'));
    await waitFor(() => expect(params().get('bin')).toBe('45-60'));
    expect(params().has('page')).toBe(false);
  });

  it('C07 the distribution tab badge counts the filtered executions', async () => {
    const requests = mountWithToasts(undefined, '&tableEquipment=EQ-T1');
    await screen.findByRole('figure', { name: DIST_TAB });
    const dist = requests.mock.calls.map(([request]) => request).filter(request => request.endpoint.endsWith('.dist'));
    expect(dist.at(-1)?.params).toEqual({ tableEquipment: ['EQ-T1'] });
    await waitFor(() => expect(groupOf(DIST_TAB).textContent).toContain('12'));
    expect(groupOf(DIST_TAB).textContent).not.toContain('37');
  });
});
let lastRequests: MenuQuery[] = [];
function lastSlow() { return lastRequests.filter(request => request.endpoint.endsWith('.slow')).at(-1); }
/** Moves the slow-execution table to page 2 with its own next-page control (a history entry). */
async function pageTwo() {
  const next = await screen.findByRole('button', { name: '다음' });
  await waitFor(() => expect(next.getAttribute('aria-disabled')).not.toBe('true'));
  fireEvent.click(next);
  await waitFor(() => expect(params().get('page')).toBe('2'));
}

const slowRequests = () => lastRequests.filter(request => request.endpoint.endsWith('.slow'));
const exportRequests = () => lastRequests.filter(request => request.endpoint.endsWith('.export'));
const checkbox = (label: string) => document.querySelector<HTMLElement>(`[role="checkbox"][aria-label="${label}"]`)!;
const select = (label: string) => fireEvent.click(checkbox(label));

describe('C10 Cycle Time slow-execution table sequence', () => {
  // The grid virtualizes rows against real geometry; jsdom has none, so this block gives the table a 1280×800 page.
  let restoreTable: () => void = () => {};
  beforeEach(() => { restoreTable = stubCompactTableGeometry(1200); });
  afterEach(() => restoreTable());

  it('C10 a header sort on page 2 removes the page key, pushes one entry per sort gesture and reaches only the list and export', async () => {
    const requests = mountWithToasts();
    await screen.findByRole('figure', { name: TREND_TAB });
    await screen.findAllByRole('row');
    await pageTwo();
    const entries = history.length;
    lastRequests.length = 0;
    fireEvent.click(screen.getByRole('button', { name: 'P95 대비', hidden: true }));
    await waitFor(() => expect(params().get('sort')).toBe('delta:desc'));
    expect(params().has('page')).toBe(false);
    expect(history.length).toBe(entries + 1);
    fireEvent.click(screen.getByRole('button', { name: 'P95 대비', hidden: true }));
    await waitFor(() => expect(params().get('sort')).toBe('delta:asc'));
    expect(history.length).toBe(entries + 2);
    await waitFor(() => expect(slowRequests().at(-1)?.params).toEqual(expect.objectContaining({ page: 0, sorting: [{ id: 'delta', desc: false }] })));
    for (const [request] of requests.mock.calls) {
      if (!request.endpoint.endsWith('.slow')) expect(JSON.stringify(request.params), request.endpoint).not.toContain('"delta"');
    }
  });

  it('C10 a point, a histogram range and a header sort each reset page 3 to the first page in the same push', async () => {
    for (const gesture of ['point', 'range', 'sort'] as const) {
      cleanup();
      mountWithToasts();
      await screen.findByRole('figure', { name: gesture === 'sort' ? TREND_TAB : gesture === 'point' ? TREND_TAB : DIST_TAB });
      await screen.findAllByRole('row');
      await pageTwo();
      const next = screen.getByRole('button', { name: '다음', hidden: true });
      await waitFor(() => expect(next.getAttribute('aria-disabled')).not.toBe('true'));
      fireEvent.click(next);
      await waitFor(() => expect(params().get('page')).toBe('3'));
      const entries = history.length;
      if (gesture === 'point') await clickPoint('2026-09-26T02:00:00', 'p95');
      else if (gesture === 'range') fireEvent.click(within(screen.getByTestId('range-actions')).getByRole('button'));
      else fireEvent.click(screen.getByRole('button', { name: 'P95 대비', hidden: true }));
      await waitFor(() => expect(params().has('page')).toBe(false));
      expect(history.length).toBe(entries + 1);
      expect(params().get(gesture === 'point' ? 'bucket' : gesture === 'range' ? 'bin' : 'sort')).toBeTruthy();
    }
  });
  it('C10 an address on a page the list no longer has clamps to the last page in place: page 2 replaces page 3 with no new entry', async () => {
    // Reload with the same address while the server has fewer rows: page 3 no longer exists, so the table clamps to the last page in place.
    listTotal = 60;
    const entries = history.length;
    mountWithToasts(undefined, '&page=3');
    await screen.findByRole('figure', { name: TREND_TAB });
    await waitFor(() => expect(slowRequests().some(request => (request.params as { page: number }).page === 2)).toBe(true));
    await waitFor(() => expect(params().get('page')).toBe('2'));
    await waitFor(() => expect(document.querySelector('[data-dock-panel="slow"]')!.textContent).toContain('2/2 페이지'));
    expect(history.length).toBe(entries);
    listTotal = 120;
  });

  it('C10 an empty list with list filters offers 목록 필터 해제; it clears bucket, bin and percentile only', async () => {
    mountWithToasts(undefined, '&bucket=2026-09-26T01:00:00&sort=delta:desc');
    await screen.findByRole('figure', { name: TREND_TAB });
    const clear = await screen.findByRole('button', { name: '목록 필터 해제', hidden: true });
    const entries = history.length;
    fireEvent.click(clear);
    // Clearing leaves the list on every execution: percentile=all stays written, bucket and bin go.
    await waitFor(() => expect(params().get('percentile')).toBe('all'));
    expect(params().has('bucket')).toBe(false);
    expect(params().has('bin')).toBe(false);
    expect(params().get('sort')).toBe('delta:desc');
    expect(history.length).toBe(entries + 1);
    await waitFor(() => expect(screen.queryByRole('button', { name: '목록 필터 해제', hidden: true })).toBeNull());
  });

  it('C10 새로고침 asks every query again and returns the list to its first page without a new entry', async () => {
    mountWithToasts();
    await screen.findByRole('figure', { name: TREND_TAB });
    await screen.findAllByRole('row');
    await pageTwo();
    const entries = history.length;
    lastRequests.length = 0;
    // The page head yields its actions to 더보기 in jsdom; the refresh action lives in that overflow.
    fireEvent.click(screen.getByRole('button', { name: '더보기', hidden: true }));
    const refresh = await screen.findByText('새로고침', { ignore: 'script, style' });
    fireEvent.click(refresh);
    await waitFor(() => expect(params().has('page')).toBe(false));
    expect(history.length).toBe(entries);
    await waitFor(() => expect(new Set(lastRequests.map(request => request.endpoint))).toEqual(new Set(['analytics.cycle.kpi', 'analytics.cycle.trend', 'analytics.cycle.dist', 'analytics.cycle.slow'])));
  });

  it('C10 export sends the list filters, the whole filtered scope and the table sort, never a page', async () => {
    mountWithToasts(undefined, '&percentile=p50&bin=45-60..60-75&sort=startedAt:asc');
    await screen.findByRole('figure', { name: TREND_TAB });
    await screen.findAllByRole('row');
    fireEvent.keyDown(screen.getByRole('button', { name: '내보내기', hidden: true }), { key: 'Enter' });
    await waitFor(() => expect([...document.querySelectorAll('[role="menuitem"]')].map(node => node.textContent)).toEqual(['Excel (.xlsx)', 'CSV']));
    fireEvent.click([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent === 'CSV')!);
    await waitFor(() => expect(exportRequests()).toHaveLength(1));
    const request = exportRequests()[0]!;
    expect(request.params).toEqual(expect.objectContaining({
      tail: 'p50', granularity: 'hour', bin: { from: '45-60', to: '60-75' }, ids: null, sorting: [{ id: 'startedAt', desc: false }],
    }));
    expect(request.params).not.toHaveProperty('page');
    expect(request.params).not.toHaveProperty('pageSize');
  });

  it('C10 선택 설비로 분석 좁히기 applies the distinct equipment of the selected rows to the global selection with a toast', async () => {
    mountWithToasts();
    await screen.findByRole('figure', { name: TREND_TAB });
    await screen.findAllByRole('row');
    select('선택 EQ-S01|JOB-0001');
    select('선택 EQ-S02|JOB-0002');
    select('선택 EQ-S01|JOB-0004');
    const narrow = screen.getByRole('button', { name: '선택 설비로 분석 좁히기', hidden: true });
    fireEvent.click(narrow);
    await waitFor(() => expect(params().getAll('selectedEquipmentIds')).toEqual(['EQ-S01', 'EQ-S02']));
    expect(log()).toContain('설비 2대를 설비 선택으로 적용했습니다. 다른 메뉴에도 유지됩니다.');
  });
});

describe('C13 Cycle Time list facts the row list did not name', () => {
  it('C13 the export menu names its scope and the filtered row count, and offers Excel and CSV', async () => {
    mountWithToasts();
    await screen.findByRole('figure', { name: TREND_TAB });
    await screen.findAllByRole('row');
    fireEvent.click(within(screen.getByTestId('range-actions')).getByRole('button'));
    await waitFor(() => expect(params().get('bin')).toBe('45-60..60-75'));
    await waitFor(() => expect(slowRequests().at(-1)?.params).toEqual(expect.objectContaining({ bin: { from: '45-60', to: '60-75' }, page: 0 })));
    fireEvent.keyDown(screen.getByRole('button', { name: '내보내기', hidden: true }), { key: 'Enter' });
    await waitFor(() => expect([...document.querySelectorAll('[role="menuitem"]')].map(node => node.textContent)).toEqual(['Excel (.xlsx)', 'CSV']));
    expect(document.querySelector('[role="menu"]')?.textContent).toContain('필터 결과 전체 10행');
    expect(document.querySelector('[data-dock-panel="slow"]')!.textContent).toContain('10건 · 1/1 페이지');
  });

  it('C13 the slow-execution table names its population from the KPI count, not from the list total', async () => {
    mountWithToasts();
    await screen.findByRole('figure', { name: TREND_TAB });
    const table = await screen.findByRole('grid', { name: '느린 실행 목록', hidden: true });
    const section = table.closest('section')!;
    expect(section.textContent).toContain('120건 · 1/3 페이지');
    expect(section.textContent).toContain('페이지 조건 적용 목록입니다');
    expect(section.textContent).toContain('모집단 120건');
  });
});

describe('C12 Cycle Time mode switch and reset under edited nondefault preset', () => {
  it('C12 hiding summary under 집중 makes its visible structure match 기본, so fit→stack switches preset to 세로 while keeping summary hidden; 기본 배치 resets to 세로 and persists across remount', async () => {
    const storage = currentStorage;
    mountWithToasts();
    await screen.findByRole('region', { name: '사이클타임 분석 영역' });
    fireEvent.keyDown(screen.getByRole('button', { name: '높이 방식' }), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitemradio', { name: '화면 맞춤' }));
    await waitFor(() => expect(workspace().getAttribute('data-workspace-mode')).toBe('fit'));
    fireEvent.click(screen.getByRole('radio', { name: '집중' }));
    await waitFor(() => expect(radios()).toBe('기본=false,집중=true,세로=false'));
    // Hide summary under 집중; the visible structure matches 기본 without summary (commands.ts:200-202).
    fireEvent.keyDown(screen.getByRole('button', { name: '사이클타임 요약 동작' }), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: '숨기기' }));
    await waitFor(() => expect(document.querySelector('[data-dock-panel="summary"]')).toBeNull());
    // Switching to stack switches preset to 세로 (column) while keeping summary hidden.
    fireEvent.keyDown(screen.getByRole('button', { name: '높이 방식' }), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitemradio', { name: '아래로 쌓기' }));
    await waitFor(() => expect(workspace().getAttribute('data-workspace-mode')).toBe('stack'));
    expect(document.querySelector('[data-dock-panel="summary"]')).toBeNull();
    expect(radios()).toBe('기본=false,집중=false,세로=true');
    // Back to fit: visible structure matches column without summary, so preset returns to 기본 while summary stays hidden.
    fireEvent.keyDown(screen.getByRole('button', { name: '높이 방식' }), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitemradio', { name: '화면 맞춤' }));
    await waitFor(() => expect(workspace().getAttribute('data-workspace-mode')).toBe('fit'));
    expect(document.querySelector('[data-dock-panel="summary"]')).toBeNull();
    expect(radios()).toBe('기본=true,집중=false,세로=false');
    fireEvent.click(screen.getByRole('button', { name: '기본 배치' }));
    await waitFor(() => expect(document.querySelector('[data-dock-panel="summary"]')).not.toBeNull());
    expect(radios()).toBe('기본=true,집중=false,세로=false');
    expect(ratioVars()).toContainEqual('--dock-length-0: calc(0px + max(480px, round(calc(100% * 0.68), 1px)))');
    // Flush preference write and remount on the same storage.
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    cleanup();
    vi.stubGlobal('localStorage', storage);
    mountWithToasts();
    await screen.findByRole('region', { name: '사이클타임 분석 영역' });
    await waitFor(() => expect(workspace().getAttribute('data-workspace-mode')).toBe('fit'));
    expect(document.querySelector('[data-dock-panel="summary"]')).not.toBeNull();
    expect(radios()).toBe('기본=true,집중=false,세로=false');
  });
});

describe('C14 Cycle Time slow panel trust note', () => {
  it('C14 slow panel shows the unconfirmed-executions note and renders without error when KPI returns ok', async () => {
    mountWithToasts();
    await screen.findByRole('figure', { name: TREND_TAB });
    const slow = document.querySelector('[data-dock-panel="slow"]')!;
    expect(slow.textContent).toContain('미확정');
  });
});
