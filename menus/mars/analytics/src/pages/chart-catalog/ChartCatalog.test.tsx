// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Activity } from 'lucide-react';
import { createRegistry, I18nProvider, PlatformProvider, usePlatform } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { manifests } from '../../index';
import { type CatalogData } from '../../endpoints';
import ChartCatalog from './ChartCatalog';
import { formatWallClock, groupId, menuPermission, spaceId } from '@ap/contracts';
import { TEST_AXES } from '../../test-axes';
import { supportFor } from './support';
import * as sequenceData from './sequenceSampleData';

// Canvas is an external rendering boundary; keep the real public chart components and controls.
const canvas = await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());
const registry = createRegistry({
  permissions: [menuPermission('analytics:view')],
  spaces: [{ id: spaceId('mars'), label: { ko: '분석', en: 'Analytics' }, description: { ko: '분석 목적', en: 'Analysis purpose' }, permission: menuPermission('analytics:view'), homeMenuId: 'productivity-overview' }],
  groups: [{ id: groupId('analytics'), label: { ko: '분석', en: 'Analytics' }, icon: Activity, space: spaceId('mars') }], menus: manifests,
});
const fixture: CatalogData = {
  current: [{ at: '2026-09-25T09:00:00', sourceAt: '2026-09-25T09:00:00', value: 24 }, { at: '2026-09-25T21:00:00', sourceAt: '2026-09-25T21:00:00', value: 32 }],
  previous: [{ at: '2026-09-25T09:00:00', sourceAt: '2026-09-24T09:00:00', value: 21 }, { at: '2026-09-25T21:00:00', sourceAt: '2026-09-24T21:00:00', value: 29 }],
  previousFrom: '2026-09-24T09:00:00', previousTo: '2026-09-25T09:00:00',
  heatmap: { xLabels: ['2026-09-25T09:00:00', '2026-09-25T21:00:00'], yLabels: ['PHOTO'], cells: [{ x: '2026-09-25T09:00:00', y: 'PHOTO', value: 24 }, { x: '2026-09-25T21:00:00', y: 'PHOTO', value: null }] },
  donut: [{ id: 'EQ1', label: 'EQ1', value: 24 }, { id: 'EQ2', label: 'EQ2', value: 32 }],
  scatter: [{ id: 'EQ1', x: 24, y: 32, group: 'PHOTO' }, { id: 'EQ2', x: null, y: 40, group: 'PHOTO' }],
  boxPlot: [{ id: 'EQ1', label: 'EQ1', stats: { min: 10, q1: 20, median: 25, q3: 30, max: 40, n: 18 } }],
  pareto: Array.from({ length: 6 }, (_, i) => ({ id: `EQ${i + 1}`, label: `EQ${i + 1}`, value: 40 - i * 5 })),
};
const session = testSession(['analytics:view', 'platform:view']);
const query = vi.fn(async () => ({ outcome: 'ok' as const, data: fixture, assessments: [{ kind: 'collection' as const, state: 'confirmed' as const }, { kind: 'coverage' as const, state: 'confirmed' as const }], trust: null, correlationId: 'catalog' }));
function ContextControls() {
  const { setGlobal } = usePlatform();
  return <><button onClick={() => setGlobal({ from: '2026-09-24T09:00:00' })}>Change time</button><button onClick={() => setGlobal({ scopeId: 'FDRY' })}>Change Scope</button><button onClick={() => setGlobal({ roomNames: ['PHOTO'] })}>Carry room</button><button onClick={() => setGlobal({ roomNames: [] })}>Remove room</button></>;
}
function mount(kind: string = 'line') {
  window.history.replaceState(null, '', `/analytics/chart-catalog?v=1&scopeId=MEM&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00&kind=${kind}`);
  const adapter = testAdapter({ session: () => session, menuQuery: query });
  return render(<I18nProvider><PlatformProvider equipmentAxes={TEST_AXES} adapter={adapter} registry={registry}><ChartCatalog /><ContextControls /></PlatformProvider></I18nProvider>);
}
const scrollIntoView = vi.fn();
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
async function table() { click('표로 보기'); return screen.findByRole('table', { name: /차트/ }); }
const summary = () => screen.getByRole('region', { name: '선택 요약' });
/** Every chart image on screen holds a registered engine: the named image commits before the lazily loaded engine's mount
 * effect creates and draws it, so a probe read waits for that (#3577, #3585). */
const firstDraw = () => waitFor(() => {
  const engines = [...canvas.handlers.keys()];
  expect(screen.getAllByRole('img').every(plot => engines.some(element => plot.contains(element)))).toBe(true);
});
function openChartTrust() {
  const button = document.querySelector<HTMLButtonElement>('footer button[aria-label^="데이터 신뢰"]')!;
  fireEvent.click(button);
  return screen.getByRole('dialog');
}
beforeEach(() => { Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView }); scrollIntoView.mockClear(); vi.stubGlobal('localStorage', memoryStorage()); query.mockClear(); canvas.init.mockClear(); canvas.dispose.mockClear(); canvas.options.length = 0; });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('chart catalog route and lifetime', () => {
  it('opens and restores the histogram through the catalog tabs', async () => {
    mount();
    const histogram = () => screen.findByRole('img', { name: '분포 · PM2 · Pump' });
    const tab = await screen.findByRole('tab', { name: /^히스토그램 / });
    fireEvent.mouseDown(tab, { button: 0 });
    await histogram();
    const kind = new URLSearchParams(window.location.search).get('kind');
    expect(kind).toBe('histogram');
    cleanup();
    mount(kind!);
    expect((await screen.findByRole('tab', { name: /^히스토그램 / })).getAttribute('aria-selected')).toBe('true');
    await histogram();
  });

  it.each(['line', 'bar', 'breakdown'] as const)('changes stack mode on the additive %s sample', async kind => {
    mount(kind);
    const mode = await screen.findByRole('radiogroup', { name: '쌓기' });
    const firstId = kind === 'breakdown' ? 'run' : 'current';
    const selectedOption = () => (canvas.options.slice().reverse() as {
      series?: { id: string; stack?: string }[];
      xAxis?: unknown;
      yAxis?: unknown;
    }[]).find(option => option.series?.some(series => series.id === firstId));
    const plotted = () => selectedOption()?.series;
    fireEvent.click(within(mode).getByRole('radio', { name: '쌓기' }));
    await waitFor(() => expect(plotted()?.filter(series => series.stack).length).toBeGreaterThan(1));
    fireEvent.click(within(mode).getByRole('radio', { name: '100%' }));
    expect(within(mode).getByRole('radio', { name: '100%' }).getAttribute('aria-checked')).toBe('true');
    const option = selectedOption();
    expect(kind === 'breakdown' ? option?.xAxis : option?.yAxis).toMatchObject({ min: 0, max: 100, name: '%' });
    fireEvent.click(within(mode).getByRole('radio', { name: '없음' }));
    expect(plotted()?.some(series => series.stack)).toBe(false);
  });

  it('explains why breakdown min/max is disabled in percent mode and restores the preference in raw mode', async () => {
    mount('breakdown');
    const checkbox = await screen.findByRole<HTMLButtonElement>('checkbox', { name: '최소·최대 표시' });
    const mode = screen.getByRole('radiogroup', { name: '쌓기' });
    fireEvent.click(checkbox);
    fireEvent.click(within(mode).getByRole('radio', { name: '100%' }));
    expect(checkbox.disabled).toBe(true);
    const reason = screen.getByText('100% 쌓기에서는 최소·최대 표시를 사용할 수 없음');
    expect(checkbox.getAttribute('aria-describedby')).toBe(reason.id);
    fireEvent.click(within(mode).getByRole('radio', { name: '쌓기' }));
    expect(checkbox.disabled).toBe(false);
    expect(checkbox.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(checkbox);
    expect(checkbox.getAttribute('aria-checked')).toBe('false');
  });

  it('fills the catalog line sample on request', async () => {
    mount();
    await screen.findByRole('img');
    await firstDraw();
    fireEvent.click(screen.getByRole('checkbox', { name: '면 채움' }));
    const option = canvas.options.at(-1) as { series: { type: string; areaStyle?: unknown }[] };
    expect(option.series.filter(series => series.type === 'line' && series.areaStyle)).toHaveLength(2);
  });

  it('drops the visible 지원 N/8 tag but keeps the support counts in the tab name', async () => {
    mount();
    const tab = await screen.findByRole('tab', { name: /^선 / });
    expect(tab.textContent).not.toMatch(/지원\s*\d+\/8/);
    expect(tab.getAttribute('aria-label')).toMatch(/지원 \d+ · 조건부 \d+ · 미지원 \d+/);
  });
  it('restores a kind, uses shared tab keyboard navigation, and falls back safely for unknown values', async () => {
    mount('nonsense');
    const tab = await screen.findByRole('tab', { name: /^선 / });
    expect(tab.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('status', { name: '차트 종류 안내' }).textContent).toContain('nonsense');
    tab.focus(); fireEvent.keyDown(tab, { key: 'ArrowRight' });
    await waitFor(() => expect(screen.getByRole('tab', { name: /^막대 / }).getAttribute('aria-selected')).toBe('true'));
    expect(new URLSearchParams(window.location.search).get('kind')).toBe('bar');
    const state = window.location.href;
    cleanup(); mount(new URL(state).searchParams.get('kind')!);
    expect((await screen.findByRole('tab', { name: /^막대 / })).getAttribute('aria-selected')).toBe('true');
  });
  it('keeps the collapsed support column hidden and puts its handle after focus mode in the chart-type row', async () => {
    mount();
    const handle = await screen.findByRole('button', { name: '동작·지원 열기' });
    const focusToggle = screen.getByRole('button', { name: '집중' });
    expect(handle.previousElementSibling).toBe(focusToggle);
    expect(within(handle.parentElement!).getByRole('tablist', { name: '차트 종류' })).toBeTruthy();
    expect(handle.getAttribute('aria-expanded')).toBe('false');
    expect(document.getElementById(handle.getAttribute('aria-controls')!)?.hidden).toBe(true);
    expect(screen.queryByRole('complementary', { name: '동작·지원' })).toBeNull();
    expect(screen.queryByRole('separator', { name: '동작·지원 너비' })).toBeNull();
  });
  it('dismisses the overlay on Escape and returns focus to the tab-row handle', async () => {
    vi.stubGlobal('innerWidth', 1439);
    mount(); await screen.findByRole('img');
    const handle = screen.getByRole('button', { name: '동작·지원 열기' });
    handle.focus();
    fireEvent.click(handle);
    const panel = screen.getByRole('complementary', { name: '동작·지원' });
    expect(screen.queryByRole('separator', { name: '동작·지원 너비' })).toBeNull();
    expect(document.activeElement).toBe(panel);
    expect(handle.getAttribute('aria-expanded')).toBe('true');
    expect(handle.getAttribute('aria-controls')).toBe(panel.id);
    fireEvent.keyDown(panel, { key: 'Escape' });
    expect(screen.queryByRole('complementary', { name: '동작·지원' })).toBeNull();
    expect(handle.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(handle);
  });
  it('opens/closes the rail with focus return, supports separator keys, and keeps the width while the page stays open', async () => {
    vi.stubGlobal('innerWidth', 1440);
    mount(); await screen.findByRole('img');
    const handle = screen.getByRole('button', { name: '동작·지원 열기' });
    handle.focus();
    fireEvent.click(handle);
    expect(document.activeElement).toBe(handle);
    const separator = screen.getByRole('separator');
    fireEvent.keyDown(separator, { key: 'ArrowLeft' }); expect(separator.getAttribute('aria-valuenow')).toBe('316');
    fireEvent.keyDown(separator, { key: 'ArrowRight' }); expect(separator.getAttribute('aria-valuenow')).toBe('300');
    fireEvent.keyDown(separator, { key: 'End' }); expect(separator.getAttribute('aria-valuenow')).toBe('420');
    fireEvent.keyDown(separator, { key: 'Home' }); expect(separator.getAttribute('aria-valuenow')).toBe('240');
    fireEvent.keyDown(separator, { key: 'Enter' }); expect(separator.getAttribute('aria-valuenow')).toBe('300');
    fireEvent.keyDown(separator, { key: 'End' });
    click('동작·지원 접기');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '동작·지원 열기' }));
    click('동작·지원 열기'); expect(screen.getByRole('separator').getAttribute('aria-valuenow')).toBe('420');
    click('너비 초기화'); expect(screen.getByRole('separator').getAttribute('aria-valuenow')).toBe('300');
  });
  it('closes docked support on Escape from an aside control and returns focus to the handle', async () => {
    vi.stubGlobal('innerWidth', 1440);
    mount(); await screen.findByRole('img');
    const handle = screen.getByRole('button', { name: '동작·지원 열기' });
    fireEvent.click(handle);
    const reset = screen.getByRole('button', { name: '너비 초기화' });
    reset.focus();
    fireEvent.keyDown(reset, { key: 'Escape' });
    expect(handle.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(handle);
  });
  it.each(['표로 보기', 'Change time'])('dismisses the overlay and keeps focus on %s', async name => {
    vi.stubGlobal('innerWidth', 1439);
    mount(); await screen.findByRole('img');
    const handle = screen.getByRole('button', { name: '동작·지원 열기' });
    fireEvent.click(handle);
    const panel = screen.getByRole('complementary', { name: '동작·지원' });
    expect(document.activeElement).toBe(panel);
    const target = screen.getByRole('button', { name });
    act(() => target.focus());
    expect(handle.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(target);
  });
  it('keeps the overlay open when focus returns to the handle, then closes on activation', async () => {
    vi.stubGlobal('innerWidth', 1439);
    mount(); await screen.findByRole('img');
    const handle = screen.getByRole('button', { name: '동작·지원 열기' });
    fireEvent.click(handle);
    act(() => handle.focus());
    expect(handle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(handle);
    expect(handle.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(handle);
  });
  it('clamps to actual content width when docked and restores the preferred width across the overlay breakpoint', async () => {
    vi.stubGlobal('innerWidth', 1440);
    mount(); await screen.findByRole('img'); click('동작·지원 열기');
    fireEvent.keyDown(screen.getByRole('separator'), { key: 'End' });
    const workspace = screen.getByRole('region', { name: '차트 카탈로그 작업 영역' });
    let width = 800;
    vi.spyOn(workspace, 'getBoundingClientRect').mockImplementation(() => ({ width, top: 126, left: 0, right: width, bottom: 800, height: 674, x: 0, y: 126, toJSON: () => ({}) }));
    fireEvent(window, new Event('resize'));
    const separator = screen.getByRole('separator');
    expect(separator.getAttribute('aria-valuenow')).toBe('296');
    separator.focus();
    vi.stubGlobal('innerWidth', 1439);
    fireEvent(window, new Event('resize'));
    expect(screen.queryByRole('separator')).toBeNull();
    const panel = screen.getByRole('complementary', { name: '동작·지원' });
    expect(document.activeElement).toBe(panel);
    width = 1100;
    vi.stubGlobal('innerWidth', 1440);
    fireEvent(window, new Event('resize'));
    expect(screen.getByRole('separator').getAttribute('aria-valuenow')).toBe('420');
    expect(document.activeElement).toBe(panel);
    vi.stubGlobal('innerWidth', 1439);
    fireEvent(window, new Event('resize'));
    fireEvent.keyDown(panel, { key: 'Escape' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '동작·지원 열기' }));
  });
  it.each(['aside', 'aside control', 'handle', 'chart control'] as const)('keeps focus on the %s when docking ends', async position => {
    vi.stubGlobal('innerWidth', 1440);
    mount(); await screen.findByRole('img');
    const handle = screen.getByRole('button', { name: '동작·지원 열기' });
    fireEvent.click(handle);
    const panel = screen.getByRole('complementary', { name: '동작·지원' });
    const targets = {
      aside: panel,
      'aside control': within(panel).getByRole('button', { name: '너비 초기화' }),
      handle,
      'chart control': screen.getByRole('button', { name: '표로 보기' }),
    };
    const target = targets[position];
    target.focus();
    vi.stubGlobal('innerWidth', 1439);
    fireEvent(window, new Event('resize'));
    expect(screen.queryByRole('separator')).toBeNull();
    // A focused chart control would sit under the overlay, so crossing the breakpoint dismisses support instead.
    expect(handle.getAttribute('aria-expanded')).toBe(position === 'chart control' ? 'false' : 'true');
    expect(document.activeElement).toBe(target);
  });
  it('keeps the overlay preference through focus mode entered from the overlay', async () => {
    vi.stubGlobal('innerWidth', 1366);
    mount(); await screen.findByRole('img');
    click('동작·지원 열기');
    const focusToggle = screen.getByRole('button', { name: '집중' });
    focusToggle.focus();
    fireEvent.click(focusToggle);
    expect(screen.queryByRole('button', { name: /동작·지원/ })).toBeNull();
    expect(screen.queryByRole('complementary', { name: '동작·지원' })).toBeNull();
    fireEvent.keyDown(focusToggle, { key: 'Escape' });
    expect(focusToggle.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('complementary', { name: '동작·지원' }).hidden).toBe(false);
    expect(document.activeElement).toBe(focusToggle);
  });
  it('pointer resizing changes only support width', async () => {
    vi.stubGlobal('innerWidth', 1440);
    mount('donut'); await screen.findByRole('img'); click('동작·지원 열기');
    const separator = screen.getByRole('separator');
    separator.setPointerCapture = vi.fn(); separator.releasePointerCapture = vi.fn();
    vi.stubGlobal('PointerEvent', MouseEvent);
    const count = query.mock.calls.length;
    fireEvent.pointerDown(separator, { button: 0, clientX: 900, pointerId: 1 });
    fireEvent.pointerMove(separator, { clientX: 860, pointerId: 1 });
    fireEvent.pointerUp(separator, { pointerId: 1 });
    expect(separator.getAttribute('aria-valuenow')).toBe('340');
    expect(query.mock.calls.length).toBe(count);
  });
  it('recovers focus during a breakpoint-crossing drag and starts the next drag at the retained width', async () => {
    vi.stubGlobal('innerWidth', 1440);
    vi.stubGlobal('PointerEvent', MouseEvent);
    mount(); await screen.findByRole('img');
    const handle = screen.getByRole('button', { name: '동작·지원 열기' });
    fireEvent.click(handle);
    screen.getByRole('complementary', { name: '동작·지원' }).blur();
    const separator = screen.getByRole('separator');
    separator.setPointerCapture = vi.fn();
    fireEvent.pointerDown(separator, { button: 0, clientX: 900, pointerId: 1 });
    fireEvent.pointerMove(separator, { clientX: 860, pointerId: 1 });
    expect(separator.getAttribute('aria-valuenow')).toBe('340');
    vi.stubGlobal('innerWidth', 1439);
    fireEvent(window, new Event('resize'));
    const panel = screen.getByRole('complementary', { name: '동작·지원' });
    expect(document.activeElement).toBe(panel);
    fireEvent.keyDown(panel, { key: 'Escape' });
    expect(document.activeElement).toBe(handle);
    vi.stubGlobal('innerWidth', 1440);
    fireEvent(window, new Event('resize'));
    fireEvent.click(handle);
    const nextSeparator = screen.getByRole('separator');
    nextSeparator.setPointerCapture = vi.fn();
    nextSeparator.releasePointerCapture = vi.fn();
    expect(nextSeparator.getAttribute('aria-valuenow')).toBe('340');
    fireEvent.pointerMove(nextSeparator, { clientX: 840, pointerId: 1 });
    expect(nextSeparator.getAttribute('aria-valuenow')).toBe('340');
    fireEvent.pointerDown(nextSeparator, { button: 0, clientX: 800, pointerId: 2 });
    fireEvent.pointerMove(nextSeparator, { clientX: 780, pointerId: 2 });
    fireEvent.pointerUp(nextSeparator, { pointerId: 2 });
    expect(nextSeparator.getAttribute('aria-valuenow')).toBe('360');
  });
  it.each(['heatmap', 'donut', 'scatter', 'boxPlot', 'pareto'] as const)('%s keeps selection/table/instance through layout changes, Details only on explicit actions, Reset clears', async kind => {
    vi.stubGlobal('innerWidth', 1440);
    mount(kind); await screen.findByRole('img'); await firstDraw();
    const dataTable = await table();
    const checkbox = within(dataTable).getAllByRole('checkbox')[0];
    fireEvent.click(checkbox);
    expect(checkbox.getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByRole('status', { name: '상세 결과' })).toBeNull();
    fireEvent.click(within(summary()).getByRole('button', { name: '상세' }));
    expect(screen.getByRole('status', { name: '상세 결과' }).textContent).toContain(kind === 'heatmap' ? 'PHOTO' : 'EQ1');
    const init = canvas.init.mock.calls.length; expect(init).toBeGreaterThan(0); const fetches = query.mock.calls.length;
    click('동작·지원 열기');
    fireEvent.keyDown(screen.getByRole('separator'), { key: 'End' });
    click('동작·지원 접기'); click('집중');
    expect(within(dataTable).getAllByRole('checkbox')[0].getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('table', { name: /차트/ })).toBe(dataTable);
    expect(canvas.init.mock.calls.length).toBe(init); expect(query.mock.calls.length).toBe(fetches);
    click('집중'); click('초기화');
    expect(checkbox.getAttribute('aria-checked')).toBe('false');
    expect(within(summary()).queryByRole('button', { name: '상세' })).toBeNull();
    fireEvent.click(within(dataTable).getAllByRole('button', { name: '상세' })[0]);
    expect(screen.getByRole('status', { name: '상세 결과' }).textContent).toContain(kind === 'heatmap' ? 'PHOTO' : 'EQ1');
  });
  it('formats heatmap wall-clock coordinates, ranges and trust, and reveals Details without moving focus', async () => {
    mount('heatmap'); await screen.findByRole('img');
    const dataTable = await table();
    expect(dataTable.textContent).toContain('2026-09-25 09:00:00');
    expect(screen.getByRole('region', { name: '차트 작업 영역' }).textContent).not.toMatch(/2026-09-\d{2}T/);
    const details = within(dataTable).getAllByRole('button', { name: '상세' })[0];
    details.focus(); fireEvent.click(details);
    const result = screen.getByRole('status', { name: '상세 결과' });
    expect(result.textContent).toContain('PHOTO · 2026-09-25 09:00:00');
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'nearest' });
    expect(scrollIntoView.mock.instances.at(-1)).toBe(result);
    expect(document.activeElement).toBe(details);
    expect(fixture.heatmap.cells[0].x).toBe('2026-09-25T09:00:00');
    expect(new URLSearchParams(window.location.search).get('from')).toBe('2026-09-25T09:00:00');
  });
  it('writes the heatmap columns as short dates on the axis only', async () => {
    mount('heatmap'); await screen.findByRole('img'); await firstDraw();
    const { xAxis } = canvas.options.at(-1) as { xAxis: { data: string[]; axisLabel: { formatter?: (label: string, index: number) => string } } };
    expect(xAxis.data).toEqual(['2026-09-25 09:00:00', '2026-09-25 21:00:00']);
    expect(xAxis.data.map((label, index) => xAxis.axisLabel.formatter?.(label, index))).toEqual(['09-25 09:00', '21:00']);
  });
  it('does not offer Details for the generated Pareto remainder', async () => {
    mount('pareto'); await screen.findByRole('img'); const dataTable = await table();
    const remainder = within(dataTable).getByRole('row', { name: /기타/ });
    expect(within(remainder).queryByRole('button', { name: '상세' })).toBeNull();
    fireEvent.click(within(remainder).getByRole('checkbox'));
    expect(within(summary()).queryByRole('button', { name: '상세' })).toBeNull();
  });
  it.each(['Change time', 'Change Scope'])('%s clears chart selection and detail output', async action => {
    mount('donut'); await screen.findByRole('img'); const dataTable = await table();
    fireEvent.click(within(dataTable).getAllByRole('checkbox')[0]);
    fireEvent.click(within(summary()).getByRole('button', { name: '상세' }));
    click(action);
    await waitFor(() => expect(screen.queryByRole('status', { name: '상세 결과' })).toBeNull());
    await screen.findByRole('img');
    const currentTable = screen.queryByRole('table', { name: /차트/ }) ?? await table();
    expect(within(currentTable).getAllByRole('checkbox')[0].getAttribute('aria-checked')).toBe('false');
  });
  it('discards Details when a non-applied Context changes and is restored without refetching or remounting', async () => {
    mount('donut'); await screen.findByRole('img'); await firstDraw(); click('Carry room');
    const dataTable = await table();
    fireEvent.click(within(dataTable).getAllByRole('checkbox')[0]);
    fireEvent.click(within(summary()).getByRole('button', { name: '상세' }));
    expect(screen.getByRole('status', { name: '상세 결과' }).textContent).toContain('EQ1');
    const fetches = query.mock.calls.length;
    const instances = canvas.init.mock.calls.length;
    click('Remove room');
    expect(screen.queryByRole('status', { name: '상세 결과' })).toBeNull();
    click('Carry room');
    await waitFor(() => expect(within(dataTable).getAllByRole('checkbox')[0].getAttribute('aria-checked')).toBe('false'));
    expect(screen.queryByRole('status', { name: '상세 결과' })).toBeNull();
    expect(screen.getByRole('table', { name: /차트/ })).toBe(dataTable);
    expect(canvas.init.mock.calls.length).toBe(instances);
    expect(query.mock.calls.length).toBe(fetches);
  });
  it('changing kind clears kind-specific selection and Details', async () => {
    mount('donut'); await screen.findByRole('img'); const dataTable = await table(); fireEvent.click(within(dataTable).getAllByRole('checkbox')[0]);
    fireEvent.click(within(summary()).getByRole('button', { name: '상세' }));
    fireEvent.mouseDown(screen.getByRole('tab', { name: /^산점도 / }), { button: 0, ctrlKey: false });
    await waitFor(() => expect(screen.queryByRole('status', { name: '상세 결과' })).toBeNull());
    // ADR-0086: the new kind's reply reaches the screen one macrotask later, so wait for the summary region.
    expect(within(await screen.findByRole('region', { name: '선택 요약' })).queryByRole('button', { name: '상세' })).toBeNull();
  });
  it.each(['line', 'bar'] as const)('%s exposes Compare with a visible previous period', async kind => {
    mount(kind); await screen.findByRole('img'); click('비교');
    expect(screen.getAllByText(/이전 동일 기간/).length).toBeGreaterThan(0);
  });
  it.each(['line', 'bar'] as const)('%s preserves zoom, legend, table, selection and unaffected focus across layout', async kind => {
    vi.stubGlobal('innerWidth', 1440);
    mount(kind); await screen.findByRole('img'); await firstDraw();
    const brush = screen.getByRole('button', { name: '구간 선택' });
    click('비교'); click('확대');
    fireEvent.click(brush, { detail: 0 });
    const editor = () => screen.getByRole('dialog', { name: '시작과 끝으로 구간 선택' });
    fireEvent.click(within(editor()).getByRole('button', { name: '선택' }));
    click('표로 보기');
    const dataTable = screen.getByRole('table', { name: /차트/ });
    const previousLegend = screen.getByRole('checkbox', { name: /이전 동일 기간/ }) as HTMLInputElement;
    fireEvent.click(previousLegend);
    const selection = summary().textContent;
    const init = canvas.init.mock.calls.length; expect(init).toBeGreaterThan(0);
    const fetches = query.mock.calls.length;
    click('동작·지원 열기');
    fireEvent.click(brush, { detail: 0 }); // Brush off; the selection stays (#3141)
    fireEvent.click(brush, { detail: 0 });
    const rangeStart = within(editor()).getByRole('combobox', { name: '구간 시작' });
    expect(document.activeElement).toBe(rangeStart);
    fireEvent.keyDown(screen.getByRole('separator'), { key: 'End' });
    expect(document.activeElement).toBe(rangeStart);
    fireEvent.keyDown(editor(), { key: 'Escape' });
    click('동작·지원 접기'); click('집중'); click('집중');
    expect(screen.getByRole('table', { name: /차트/ })).toBe(dataTable);
    expect(previousLegend.checked).toBe(false);
    expect(summary().textContent).toBe(selection);
    const lastOption = () => canvas.options.at(-1) as { dataZoom: { start: number; end: number }[] };
    await waitFor(() => expect(lastOption().dataZoom[0]).toMatchObject({ start: 25, end: 75 }));
    expect(canvas.init.mock.calls.length).toBe(init); expect(query.mock.calls.length).toBe(fetches);
  });
  it('Escape respects an inner handler and otherwise restores focus mode to its toggle', async () => {
    mount(); await screen.findByRole('img'); click('집중');
    const control = screen.getByRole('button', { name: '집중' });
    control.addEventListener('keydown', event => event.preventDefault(), { once: true });
    fireEvent.keyDown(control, { key: 'Escape' }); expect(control.getAttribute('aria-pressed')).toBe('true');
    fireEvent.keyDown(control, { key: 'Escape' }); expect(control.getAttribute('aria-pressed')).toBe('false');
    expect(document.activeElement).toBe(control);
  });

  it('formats the chart footer update from the response trust in the viewer zone', async () => {
    vi.stubEnv('TZ', 'America/Los_Angeles');
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-19T00:00:00Z'));
    const updatedAt = '2026-11-08T09:00:00+09:00';
    query.mockResolvedValueOnce({ outcome: 'ok', data: fixture, assessments: [{ kind: 'collection', state: 'confirmed' }, { kind: 'coverage', state: 'confirmed' }], trust: { updatedAt, dataThrough: null, coverage: 1, provisional: true, sourceLogicVersions: ['v1', 'v2'], source: 'Synthetic' }, correlationId: 'footer' } as never);
    mount('line');
    await screen.findByRole('img');
    const details = openChartTrust();
    const footer = document.querySelector('footer')!;
    expect(footer.textContent).toContain('일부 데이터 빠짐 외 1건');
    expect(footer.textContent).toContain('잠정');
    expect(footer.textContent).toContain('로직 버전 혼재');
    expect(footer.textContent).not.toContain('11월 7일 16:00');
    expect(details.textContent).toContain('11월 7일 16:00');
    expect(details.textContent).not.toContain(formatWallClock('2026-09-26T09:00:00'));
  });

  it('uses an em dash for an invalid or absent response trust instant', async () => {
    query.mockResolvedValueOnce({ outcome: 'ok', data: fixture, assessments: [{ kind: 'collection', state: 'confirmed' }, { kind: 'coverage', state: 'confirmed' }], trust: { updatedAt: 'not-an-instant', dataThrough: null, coverage: null, provisional: false, source: 'Synthetic' }, correlationId: 'invalid-footer' } as never);
    mount('line');
    await screen.findByRole('img');
    expect(openChartTrust().textContent).toContain('—');
    cleanup();
    query.mockResolvedValueOnce({ outcome: 'ok', data: fixture, assessments: [{ kind: 'collection', state: 'confirmed' }, { kind: 'coverage', state: 'confirmed' }], trust: null, correlationId: 'empty-footer' });
    mount('line');
    await screen.findByRole('img');
    expect(openChartTrust().textContent).toContain('—');
  });
});

it('renders the TopN catalog consumer through the SDK table and explicit details', async () => {
  const previous = query.getMockImplementation()!;
  query.mockImplementation(async () => ({ outcome: 'ok', data: { ...fixture, topNBar: Array.from({ length: 12 }, (_, i) => ({ id: `item-${i}`, label: `Item ${i + 1}`, value: 12 - i, colorToken: 'chart-series-1' as const })) }, assessments: [{ kind: 'collection', state: 'confirmed' }, { kind: 'coverage', state: 'confirmed' }], trust: null, correlationId: 'topn' }));
  try {
    mount('topNBar'); await screen.findByRole('img');
    expect(screen.getByRole('button', { name: '숨기기' }).getAttribute('aria-expanded')).toBe('true');
    const dataTable = await table();
    expect(within(dataTable).getAllByRole('checkbox')).toHaveLength(8);
    expect(within(dataTable).getByText('Item 1')).toBeTruthy();
    fireEvent.click(within(dataTable).getAllByRole('button', { name: '상세' })[0]);
    expect(await screen.findByRole('status', { name: '상세 결과' })).toBeTruthy();
  } finally { query.mockImplementation(previous); }
});
it('renders the standalone Lane consumer with labels and keyboard selection', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  // The lane chart starts only with a 2d context (#1862): a minimal fake with the methods its renderer calls.
  const noop = () => {};
  const fake2d = { setTransform: noop, clearRect: noop, save: noop, restore: noop, beginPath: noop, rect: noop, clip: noop, fillRect: noop, fillText: noop, moveTo: noop, lineTo: noop, stroke: noop, strokeRect: noop, setLineDash: noop, measureText: () => ({ width: 10 }) };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fake2d as unknown as CanvasRenderingContext2D);
  const previous = query.getMockImplementation()!;
  query.mockImplementation(async () => ({ outcome: 'ok', data: { ...fixture, lane: [{ id: 'lane', label: 'Lane 1', segments: [{ id: 'segment', start: 0, end: 10 }] }] }, assessments: [{ kind: 'collection', state: 'confirmed' }, { kind: 'coverage', state: 'confirmed' }], trust: null, correlationId: 'lane' }));
  try {
    mount('lane'); await screen.findByRole('img');
    expect(screen.getByText('Lane 1', { exact: true })).toBeTruthy();
    const timeline = screen.getByRole('region', { name: 'Lane 시간선 차트' });
    fireEvent.keyDown(timeline, { key: 'Enter' });
    expect(summary().textContent).toContain('깊이 0');
    // The lane chart carries the Frame tool row's table and export (#2792); the catalog manifest enables export.
    expect(screen.getByRole('button', { name: '표로 보기' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '내보내기' })).toBeTruthy();
  } finally { query.mockImplementation(previous); vi.unstubAllGlobals(); }
});

describe('breakdown support rows match the controls on the screen (#580h)', () => {
  const controls = { zoom: '확대', selection: '구간 선택', reset: '초기화', compare: '비교', annotate: '주석', export: '내보내기', drill: /단계로 이동/ } as const;
  it('every claimed capability has its control and every unsupported one has none', async () => {
    mount('breakdown');
    await screen.findByRole('checkbox', { name: '최소·최대 표시' });
    const row = supportFor('breakdown', manifests.find(menu => menu.id === 'chart-catalog')!.features);
    for (const [id, name] of Object.entries(controls)) {
      const cell = row.find(item => item.id === id)!;
      const found = screen.queryAllByRole('button', { name });
      if (cell.status === 'unsupported') expect(found, id).toHaveLength(0); else expect(found.length, id).toBeGreaterThan(0);
    }
  });
});

// #1471: the asynchronous sequence request is independent of the catalogue envelope.
it('restores sequence from the declared kind key and reflects request errors in page-head trust', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(sequenceData, 'loadSequenceRange').mockRejectedValue(new Error('range unavailable'));
  query.mockResolvedValueOnce({ outcome: 'ok', data: fixture, assessments: [{ kind: 'collection', state: 'clear' as never }, { kind: 'coverage', state: 'clear' as never }], trust: { updatedAt: '2026-11-08T09:00:00', dataThrough: null, coverage: 1, provisional: false, source: 'Synthetic' } as never, correlationId: 'sequence' });
  mount('sequence');
  expect((await screen.findByRole('tab', { name: /^순서 트랙/ })).getAttribute('aria-selected')).toBe('true');
  await screen.findByText('구간 불러오기 실패');
  await waitFor(() => expect(screen.getAllByRole('button', { name: /데이터 신뢰/ }).some(button => button.title.includes('데이터 수집 누락'))).toBe(true));
  expect(new URLSearchParams(window.location.search).get('kind')).toBe('sequence');
  expect(manifests.find(menu => menu.id === 'chart-catalog')?.pageKeys).toContain('kind');
});
