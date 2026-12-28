import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { getInstanceByDom, type ECharts } from 'echarts/core';
import { I18nProvider } from '@ap/kernel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeclaredQueryPanelContext, WorkspacePanelVisibleContext } from '../../workspace/panelContext';
import { AnalysisChart } from '../AnalysisChart';
import { AnalysisChartFrame, type AnalysisChartFrameProps } from '../AnalysisChartFrame';
import { frameOverrides } from '../__fixtures__/frameOverrides';
import type { HeatmapSpec } from '../heatmapOption';

const builds = vi.hoisted(() => ({ count: 0 }));
vi.mock('../buildChartOption', async importActual => {
  const actual = await importActual<typeof import('../buildChartOption')>();
  return { ...actual, buildChartOption: (...args: Parameters<typeof actual.buildChartOption>) => { builds.count += 1; return actual.buildChartOption(...args); } };
});
vi.mock('../heatmapOption', async importActual => {
  const actual = await importActual<typeof import('../heatmapOption')>();
  return { ...actual, buildHeatmapOption: (...args: Parameters<typeof actual.buildHeatmapOption>) => { builds.count += 1; return actual.buildHeatmapOption(...args); } };
});

const WIDTH = 550;
const HEIGHT = 320;
const HOUR = 3_600_000;
/** 12px advances that give `2026-01-01 00:00` the width it has in each face: 93.8px in the fallback, 102.7px in the app's font. */
const FALLBACK = { digit: 6.77, other: 3.145 };
const ARRIVED = { digit: 7.4, other: 3.48 };

let face: typeof FALLBACK;
let subset: { status: string };
let arrive: () => Promise<void>;
/** Letters keep their width, so a chart can change its date labels alone. */
const widthOf = (text: string) => [...text].reduce((sum, glyph) => sum + (/[a-z]/i.test(glyph) ? 7 : /\d/.test(glyph) ? face.digit : face.other), 0);

beforeEach(() => {
  face = FALLBACK;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const height = (element: HTMLElement) => (element.getAttribute('role') === 'img'
    ? Number.parseFloat(element.parentElement?.parentElement?.style.height || String(HEIGHT)) : HEIGHT);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(WIDTH);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return height(this); });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return Number.parseFloat(this.style.height) || height(this); });
  // jsdom supplies the DOM. The engine lays out and paints its real canvas scene.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return new Proxy({ canvas: this, measureText: (text: string) => ({ width: widthOf(text) }) },
      { get: (target, key) => Reflect.get(target, key) ?? (() => undefined) }) as unknown as CanvasRenderingContext2D;
  });
  subset = { status: 'loading' };
  // Loaded before the first draw: each test draws in a font of its own, because the renderer keeps text widths per font for good.
  const loaded = { status: 'loaded' };
  const fonts = Object.assign(new EventTarget(), {
    status: 'loading', ready: new Promise(() => {}), forEach: (visit: (entry: { status: string }) => void) => { visit(loaded); visit(subset); },
  });
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
  arrive = () => act(async () => {
    face = ARRIVED;
    subset.status = fonts.status = 'loaded';
    fonts.dispatchEvent(new Event('loadingdone'));
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, 'fonts');
});

const frames = () => act(async () => { for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame); });
const times = (start: string, count: number, step: number) =>
  Array.from({ length: count }, (_, index) => new Date(Date.parse(`${start}Z`) + index * step).toISOString().slice(0, 19));

async function mount(chart: React.ReactNode) {
  const view = render(<I18nProvider>{chart}</I18nProvider>);
  const { plot, main } = await waitFor(() => {
    const plot = view.container.querySelector<HTMLElement>('[role="img"]')!;
    const engine = getInstanceByDom(plot);
    expect(engine?.getOption()).toBeDefined();
    return { plot, main: engine! };
  });
  await frames();
  return { ...view, plot, main };
}

const frame = (props: Partial<AnalysisChartFrameProps> = {}, xs = times('2025-12-31T00:00:00', 25, HOUR)) => (
  <AnalysisChartFrame chartId="synthetic" title="Synthetic" unit="s" {...frameOverrides({ xType: 'time', height: HEIGHT, ...props })}
    series={[{ id: 's', name: 'S', unit: 's', kind: 'line', color: 'chart-blue', points: xs.map((x, index) => [x, index]) }]} />
);

/** The two faces fit different columns: every 12 hours in the fallback, every 18 in the arrived one. */
const COLUMNS = times('2026-09-25T00:00:00', 36, 3 * HOUR);
function heatmap(spec: Partial<HeatmapSpec> = {}, rows = 28) {
  const yLabels = Array.from({ length: rows }, (_, index) => `EQ${index + 1}`);
  return <AnalysisChart chartId="synthetic" title="Synthetic" unit="s" size="fill" height={HEIGHT} spec={{
    kind: 'heatmap', xType: 'time', xLabels: COLUMNS, yLabels, minRowHeight: 32, cells: yLabels.flatMap(y => COLUMNS.map(x => ({ x, y, value: 1 }))), ...spec,
  }} />;
}

/** The time labels in the scene, left to right, with their boxes on the canvas. */
function labels(chart: ECharts) {
  return chart.getZr().storage.getDisplayList(true).flatMap(mark => {
    const { style, transform } = mark as unknown as { style: { text: string }; transform?: number[] };
    if (mark.type !== 'tspan' || !/\d{2}[:-]\d{2}/.test(style.text)) return [];
    const x = transform?.[4] ?? 0;
    return [{ text: style.text, x, left: x - widthOf(style.text) / 2, right: x + widthOf(style.text) / 2 }];
  }).sort((a, b) => a.x - b.x);
}
const texts = (chart: ECharts) => labels(chart).map(label => label.text);
function expectClear(drawn: ReturnType<typeof labels>) {
  expect(drawn.length).toBeGreaterThan(1);
  for (const [index, label] of drawn.entries()) {
    expect(label.left, label.text).toBeGreaterThanOrEqual(0);
    expect(label.right, label.text).toBeLessThanOrEqual(WIDTH);
    const next = drawn[index + 1];
    if (next) expect(next.left, `${label.text} | ${next.text}`).toBeGreaterThan(label.right);
  }
}
type Models = { getModel(): { getComponent(name: 'dataZoom'): { getPercentRange(): [number, number] } } };
const zoomOf = (chart: ECharts) => (chart as unknown as Models).getModel().getComponent('dataZoom').getPercentRange();

describe('a font that arrives after time labels were fitted (#4577)', () => {
  it('keeps the last dated label of a Frame inside the canvas right after the event', async () => {
    const { main } = await mount(frame());
    expectClear(labels(main));
    expect(labels(main).at(-1)?.text).toBe('2026-01-01 00:00');
    await arrive();
    // Before any frame runs.
    expectClear(labels(main));
    expect(labels(main).at(-1)?.text).toBe('2026-01-01 00:00');
  });

  it('keeps the zoom of a Frame', async () => {
    const { main } = await mount(frame());
    act(() => main.dispatchAction({ type: 'dataZoom', start: 20, end: 60 }));
    await frames();
    const before = zoomOf(main);
    expect(before).toEqual([20, 60]);
    await arrive();
    expect(zoomOf(main)).toEqual(before);
    await frames();
    expect(zoomOf(main)).toEqual(before);
  });

  it('leaves a Brush drag on a Frame running', async () => {
    const { main } = await mount(frame());
    const ranges: number[][] = [];
    main.on('brushEnd', params => { for (const area of (params as { areas: { coordRange: number[] }[] }).areas) ranges.push(area.coordRange); });
    const [left = 0, middle = 0, right = 0] = ['2025-12-31T04:00:00', '2025-12-31T10:00:00', '2025-12-31T16:00:00'].map(x => main.convertToPixel({ xAxisIndex: 0 }, Date.parse(`${x}Z`)));
    const point = (type: 'mousedown' | 'mousemove' | 'mouseup', zrX: number) =>
      act(() => main.getZr().handler.dispatch(type, Object.assign(new MouseEvent(type), { zrX, zrY: 150 })));
    act(() => main.dispatchAction({ type: 'takeGlobalCursor', key: 'brush', brushOption: { brushType: 'lineX', brushMode: 'single' } }));
    point('mousedown', left);
    point('mousemove', left + 20);
    point('mousemove', middle);
    await arrive();
    expect(ranges).toEqual([]);
    point('mousemove', right);
    point('mouseup', right);
    expect(ranges).toHaveLength(1);
  });

  it('gives a heatmap and its pinned axis the same new labels, and leaves selection and scroll alone', async () => {
    const { main, container } = await mount(heatmap({ selectedCell: { x: COLUMNS[4]!, y: 'EQ27' } }));
    const strip = getInstanceByDom(container.querySelector<HTMLElement>('[data-heatmap-column-axis] canvas')!)!;
    const viewport = container.querySelector<HTMLElement>('[data-heatmap-column-axis]')!.parentElement!;
    viewport.scrollTop = 40;
    type Outline = { id?: string; data?: unknown[] };
    const selected = () => (main.getOption() as { series: Outline[] }).series.filter(series => series.id?.includes('election')).map(series => series.data);
    const summary = () => screen.getByRole('region', { name: /선택/ }).textContent;
    const before = { selected: selected(), summary: summary() };
    expect(before.selected).toHaveLength(1);
    const fallback = labels(main);
    expect(labels(strip)).toEqual(fallback);
    const update = vi.spyOn(main, 'setOption');
    await arrive();
    expect(texts(main)).not.toEqual(fallback.map(label => label.text));
    expectClear(labels(main));
    expect(labels(strip)).toEqual(labels(main));
    // The whole option, as for a changed width: no update carries the font alone.
    expect(update).toHaveBeenCalled();
    for (const [option] of update.mock.calls) expect(option).toHaveProperty('series');
    expect({ selected: selected(), summary: summary() }).toEqual(before);
    expect(viewport.scrollTop).toBe(40);
  });

  it('paints the pinned axis once, with the new labels, when no pointer is on the chart', async () => {
    const { container } = await mount(heatmap());
    const strip = getInstanceByDom(container.querySelector<HTMLElement>('[data-heatmap-column-axis] canvas')!)!;
    const fallback = texts(strip);
    const paints: string[][] = [];
    const { painter } = strip.getZr();
    const refresh = painter.refresh;
    painter.refresh = function (...args) { paints.push(texts(strip)); return refresh.apply(this, args); };
    await arrive();
    await frames();
    expect(texts(strip)).not.toEqual(fallback);
    expect(paints).toEqual([texts(strip)]);
  });

  // `Total` is no time, so every name is a category name, which the engine fits again on its own: no option is built (#4604).
  it.each([{ name: 'pinned', rows: 28 }, { name: 'not pinned', rows: 2 }])('keeps the Brush and tooltip of a time heatmap drawn as categories: $name', async ({ rows }) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const xLabels = [...times('2026-09-25T00:00:00', 12, HOUR), 'Total'];
    const yLabels = Array.from({ length: rows }, (_, index) => `EQ${index + 1}`);
    const { main, plot, container } = await mount(heatmap({ xLabels, cells: yLabels.flatMap(y => xLabels.map(x => ({ x, y, value: 1 }))) }, rows));
    const canvas = container.querySelector<HTMLElement>('[data-heatmap-column-axis] canvas');
    expect(canvas !== null).toBe(rows === 28);
    act(() => main.dispatchAction({ type: 'brush', areas: [{ brushType: 'rect', xAxisIndex: 0, yAxisIndex: 0, coordRange: [[1, 3], [0, 1]] }] }));
    const [clientX, clientY] = main.convertToPixel('grid', [xLabels[4]!, 'EQ2']) as [number, number];
    fireEvent.mouseMove(plot.querySelector('canvas')!, { clientX, clientY });
    await frames();
    type BrushAccess = { getModel(): { getComponent(name: 'brush'): { areas: { coordRange: unknown }[] } } };
    const state = () => ({
      areas: (main as unknown as BrushAccess).getModel().getComponent('brush').areas.map(area => area.coordRange),
      tooltip: container.querySelector('[data-chart-tooltip]')!.textContent,
    });
    const before = state();
    expect(before.areas).toEqual([[[1, 3], [0, 1]]]);
    expect(before.tooltip).toContain('EQ2');
    builds.count = 0;
    const update = vi.spyOn(main, 'setOption');
    const repaints = [main, ...(canvas ? [getInstanceByDom(canvas)!] : [])].map(engine => vi.spyOn(engine.getZr().painter, 'refresh'));
    await arrive();
    await frames();
    expect(builds.count).toBe(0);
    expect(update).not.toHaveBeenCalled();
    expect(state()).toEqual(before);
    for (const repaint of repaints) expect(repaint).toHaveBeenCalled();
  });

  it('fits a heatmap again when its plot keeps its width', async () => {
    const yLabels = ['Alpha', 'Beta'];
    const { main } = await mount(heatmap({ yLabels, cells: yLabels.flatMap(y => COLUMNS.map(x => ({ x, y, value: 1 }))) }));
    const columnX = () => COLUMNS.map(x => (main.convertToPixel('grid', [x, 'Beta']) as [number, number])[0]);
    const before = { columns: columnX(), texts: texts(main) };
    await arrive();
    expect(columnX()).toEqual(before.columns);
    expect(texts(main)).not.toEqual(before.texts);
    expectClear(labels(main));
  });

  /** Names whose fit the engine asks for in its own pass, without a new option. */
  const NAMES = Array.from({ length: 12 }, (_, index) => `11-22-33-44-55-66-77-${index + 10}`);
  const drawn = (chart: ECharts) => chart.getZr().storage.getDisplayList(true).flatMap(mark => (mark.type === 'tspan' ? [(mark as unknown as { style: { text: string } }).style.text] : []));
  it.each([['time labels', COLUMNS, 'time'], ['column names', NAMES, 'category']] as const)('fits the %s of a hidden heatmap for an image copy, and keeps them when it is shown (#3591)', async (_name, columns, xType) => {
    const yLabels = ['Alpha', 'Beta'];
    const chart = heatmap({ xType, xLabels: columns, yLabels, cells: yLabels.flatMap(y => columns.map(x => ({ x, y, value: 1 }))) });
    const panel = (visible: boolean) => <WorkspacePanelVisibleContext value={visible}>{chart}</WorkspacePanelVisibleContext>;
    const { main, rerender } = await mount(panel(true));
    const fallback = drawn(main);
    rerender(<I18nProvider>{panel(false)}</I18nProvider>);
    await arrive();
    expect(drawn(main)).toEqual(fallback);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,');
    act(() => { main.getDataURL({ type: 'png' }); });
    const copied = drawn(main);
    expect(copied).not.toEqual(fallback);
    rerender(<I18nProvider>{panel(true)}</I18nProvider>);
    await frames();
    expect(drawn(main)).toEqual(copied);
  });

  // A declared panel holds its last equal drawing, and functions compare equal.
  it('lays out a heatmap in a declared panel again', async () => {
    const { main } = await mount(<DeclaredQueryPanelContext value={{ trust: null, lang: 'ko' }}>{heatmap()}</DeclaredQueryPanelContext>);
    const fallback = texts(main);
    await arrive();
    expect(texts(main)).not.toEqual(fallback);
    expectClear(labels(main));
  });

  /** The hover outlines in the scene, by the canvas range each covers. */
  const outlines = (chart: ECharts) => chart.getZr().storage.getDisplayList(true).flatMap(mark => {
    const { z, shape } = mark as unknown as { z: number; shape: { x: number; y: number; width: number; height: number } };
    return mark.type === 'rect' && z === 4 ? [{ left: shape.x, right: shape.x + shape.width, top: shape.y, bottom: shape.y + shape.height }] : [];
  });
  function pointAt(chart: ECharts, plot: HTMLElement, column: string, row: string) {
    const [x, y] = chart.convertToPixel('grid', [column, row]) as [number, number];
    const move = (dx = 0) => { fireEvent.mouseMove(plot.querySelector('canvas')!, { clientX: x + dx, clientY: y }); };
    const expectOutlined = () => {
      const [outline, ...others] = outlines(chart);
      expect(others).toEqual([]);
      expect(outline).toBeDefined();
      expect(outline!.left).toBeLessThan(x);
      expect(outline!.right).toBeGreaterThan(x);
      expect(outline!.top).toBeLessThan(y);
      expect(outline!.bottom).toBeGreaterThan(y);
    };
    return { move, expectOutlined };
  }

  it.each(['an arrived font', 'new values'])('drops the hover outline for %s and draws it on the cell under the pointer at the next move', async cause => {
    const { main, plot, rerender } = await mount(heatmap({}, 4));
    const { move, expectOutlined } = pointAt(main, plot, COLUMNS[4]!, 'EQ2');
    move();
    expectOutlined();
    if (cause === 'an arrived font') await arrive();
    else rerender(<I18nProvider>{heatmap({ cells: ['EQ1', 'EQ2', 'EQ3', 'EQ4'].flatMap(y => COLUMNS.map(x => ({ x, y, value: 2 }))) }, 4)}</I18nProvider>);
    await frames();
    expect(outlines(main)).toEqual([]);
    move(1);
    expectOutlined();
  });

  // The columns under a resting pointer change here, so an outline kept from before would sit on a cell the pointer is not on.
  it.each([
    { change: 'enter', from: [], to: ['Total', 'Summary', 'Other'] },
    { change: 'leave', from: ['Total', 'Summary', 'Other'], to: [] },
  ])('leaves no outline under a resting pointer and paints once when names that are no times $change', async ({ from, to }) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const hours = COLUMNS.slice(0, 12);
    const chart = (names: string[]) => {
      const xLabels = [...names, ...hours];
      return heatmap({ xLabels, cells: Array.from({ length: 28 }, (_, row) => xLabels.map(x => ({ x, y: `EQ${row + 1}`, value: 1 }))).flat() });
    };
    const { main, plot, rerender } = await mount(chart(from));
    await arrive();
    await frames();
    // The top row: the strip of names changes its height with them, and a lower row would leave the pointer.
    const { move, expectOutlined } = pointAt(main, plot, hours[2]!, 'EQ28');
    move();
    expectOutlined();
    await frames();
    const { painter } = main.getZr();
    const refresh = painter.refresh;
    let paints = 0;
    painter.refresh = function (...args) { paints += 1; return refresh.apply(this, args); };
    rerender(<I18nProvider>{chart(to)}</I18nProvider>);
    await frames();
    expect({ outlines: outlines(main), paints }).toEqual({ outlines: [], paints: 1 });
    move(1);
    expectOutlined();
  });
});

describe('Top N ticks for a font that arrives after they were fitted (#4973)', () => {
  const chart = (visible: boolean) => <WorkspacePanelVisibleContext value={visible}><AnalysisChart chartId="synthetic" title="Synthetic" unit="s" spec={{
    kind: 'topNBar', defaultExpanded: true, items: [4e10, 3e10, 2e10, 1e10].map((value, index) => ({ id: String(index), label: `1234567${index}`, value, colorToken: 'chart-series-1' })),
  }} /></WorkspacePanelVisibleContext>;
  const splitOf = (engine: ECharts) => (engine.getOption() as { xAxis: { splitNumber?: number }[] }).xAxis[0]?.splitNumber;

  it.each(['visible', 'hidden'])('fits a %s chart as one opened with that font', async state => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(320);
    face = { digit: 11, other: 5 };
    const { main, rerender, unmount } = await mount(chart(true));
    const fallback = splitOf(main);
    if (state === 'hidden') rerender(<I18nProvider>{chart(false)}</I18nProvider>);
    await arrive();
    if (state === 'hidden') rerender(<I18nProvider>{chart(true)}</I18nProvider>);
    await frames();
    const kept = splitOf(main);
    unmount();
    const anew = splitOf((await mount(chart(true))).main);
    expect(anew).not.toBe(fallback);
    expect(kept).toBe(anew);
  });
});

describe('option builds for a font arrival (#4577)', () => {
  const categories = times('2026-09-25T00:00:00', 6, HOUR);
  it.each([
    { name: 'a time Frame', chart: () => frame(), expected: 1 },
    { name: 'a time heatmap', chart: () => heatmap(), expected: 1 },
    { name: 'a category Frame', chart: () => frame({ xType: 'category' }, categories), expected: 0 },
    { name: 'a category heatmap', chart: () => heatmap({ xType: 'category' }), expected: 0 },
  ])('builds $expected for $name', async ({ chart, expected }) => {
    const { main } = await mount(chart());
    builds.count = 0;
    const update = vi.spyOn(main, 'setOption');
    await arrive();
    await frames();
    expect(builds.count).toBe(expected);
    expect(update.mock.calls.length > 0).toBe(expected > 0);
  });

  it.each([{ name: 'a time Frame', chart: () => frame() }, { name: 'a time heatmap', chart: () => heatmap() }])('builds nothing after the first draw of $name in a font that was ready', async ({ chart }) => {
    subset.status = 'loaded';
    face = ARRIVED;
    const { main } = await mount(chart());
    expectClear(labels(main));
    builds.count = 0;
    await arrive();
    await frames();
    expect(builds.count).toBe(0);
  });
});
