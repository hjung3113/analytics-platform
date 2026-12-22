import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { getInstanceByDom, type ECharts } from 'echarts/core';
import { I18nProvider } from '@ap/kernel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspacePanelVisibleContext } from '../../workspace/panelContext';
import { AnalysisChart } from '../AnalysisChart';
import { setChartTextMeasurer } from '../chartTextMeasure';
import type { HeatmapSpec } from '../heatmapOption';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const HEIGHT = 320;
const isTime = (text: string) => /\d{2}[:-]\d{2}/.test(text);

let panelWidth: number;
let glyph: number;
let measured: string[];
/** Every time text painted, in order, whichever canvas it went to. */
let painted: string[];
let arrive: () => Promise<void>;
const observers = new Map<Element, ResizeObserverCallback>();

beforeEach(() => {
  glyph = 6;
  measured = [];
  painted = [];
  vi.stubGlobal('ResizeObserver', class {
    constructor(private notify: ResizeObserverCallback) {}
    observe(element: Element) { observers.set(element, this.notify); }
    disconnect() {}
  });
  const height = (element: HTMLElement) => (element.getAttribute('role') === 'img'
    ? Number.parseFloat(element.parentElement?.parentElement?.style.height || String(HEIGHT)) : HEIGHT);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => panelWidth);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return height(this); });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return Number.parseFloat(this.style.height) || height(this); });
  // jsdom supplies the DOM. The engine lays out and paints its real canvas scene.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return new Proxy({
      canvas: this,
      fillText: (text: string) => { if (isTime(text)) painted.push(text); },
      measureText: (text: string) => ({ width: text.length * glyph }),
    }, { get: (target, key) => Reflect.get(target, key) ?? (() => undefined) }) as unknown as CanvasRenderingContext2D;
  });
  setChartTextMeasurer(text => { measured.push(text); return text.length * glyph; });
  const face = { status: 'loading' };
  // Loaded before the first draw: each test draws in a font of its own, because the renderer keeps text widths per font for good.
  const loaded = { status: 'loaded' };
  const fonts = Object.assign(new EventTarget(), {
    status: 'loading', ready: new Promise(() => {}), forEach: (visit: (entry: typeof face) => void) => { visit(loaded); visit(face); },
  });
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
  arrive = () => act(async () => {
    face.status = fonts.status = 'loaded';
    fonts.dispatchEvent(new Event('loadingdone'));
  });
});

afterEach(() => {
  cleanup();
  observers.clear();
  setChartTextMeasurer(undefined);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, 'fonts');
});

const columns = (start: string, count: number, step: number) =>
  Array.from({ length: count }, (_, index) => new Date(Date.parse(`${start}Z`) + index * step).toISOString().slice(0, 19).replace('T', ' '));

function heatmap(xLabels: string[], { rows = 1, value = 1 } = {}): HeatmapSpec {
  const yLabels = Array.from({ length: rows }, (_, index) => `EQ${index + 1}`);
  return {
    kind: 'heatmap', xType: 'time', xLabels, yLabels, ...(rows > 1 && { minRowHeight: 32 }),
    cells: yLabels.flatMap(y => xLabels.map(x => ({ x, y, value }))),
  };
}

async function mount(spec: HeatmapSpec, { width, visible = true }: { width: number; visible?: boolean }) {
  panelWidth = width;
  const wrap = (next: HeatmapSpec, shown: boolean) => <I18nProvider><WorkspacePanelVisibleContext value={shown}>
    <AnalysisChart chartId="synthetic-time-columns" title="Synthetic time columns" unit="s" size="fill" height={HEIGHT} spec={next} />
  </WorkspacePanelVisibleContext></I18nProvider>;
  const view = render(wrap(spec, visible));
  const plot = await screen.findByRole('img', { name: 'Synthetic time columns' });
  const main = await waitFor(() => {
    const engine = getInstanceByDom(plot);
    expect(engine).toBeDefined();
    if (visible) expect(engine!.getOption()).toBeDefined();
    return engine!;
  });
  return { ...view, main, plot, update: (next: HeatmapSpec, shown = true) => view.rerender(wrap(next, shown)) };
}

const frames = () => act(async () => { for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame); });
const resize = async (plot: HTMLElement, width: number) => {
  panelWidth = width;
  act(() => observers.get(plot)?.([{ contentRect: { width, height: plot.clientHeight } } as ResizeObserverEntry], {} as ResizeObserver));
  await frames();
};

type DisplayText = { ignore?: boolean; style: { text: string }; transform?: number[] };
function ticks(chart: ECharts) {
  return chart.getZr().storage.getDisplayList(true).flatMap(element => {
    const { style, transform } = element as unknown as DisplayText;
    return element.type === 'tspan' && isTime(style.text) ? [{ text: style.text, x: transform?.[4] ?? 0 }] : [];
  }).sort((a, b) => a.x - b.x);
}

/** Reads the axis as a person does, left to right, and checks the day read at each tick against the column under it. */
function expectDaysReadable(chart: ECharts, xLabels: string[]) {
  const drawn = ticks(chart);
  expect(drawn.length).toBeGreaterThan(1);
  let year = xLabels[0]!.slice(0, 4);
  let day = '';
  for (const [index, { text, x }] of drawn.entries()) {
    const column = xLabels[Number(chart.convertFromPixel({ xAxisIndex: 0 }, x))]!;
    const date = /^(?:(\d{4})-)?(\d{2}-\d{2})/.exec(text);
    if (date) { year = date[1] ?? year; day = date[2]!; }
    expect(`${year}-${day}`, `the day read at ${text}`).toBe(column.slice(0, 10));
    const half = text.length * glyph / 2;
    expect(x - half).toBeGreaterThanOrEqual(0);
    expect(x + half).toBeLessThanOrEqual(chart.getWidth());
    const next = drawn[index + 1];
    if (next) expect(next.x - next.text.length * glyph / 2).toBeGreaterThan(x + half);
  }
  return drawn.map(tick => tick.text);
}

const THREE_HOURS = columns('2026-09-25T00:00:00', 16, 3 * HOUR);
const NEW_YEAR = columns('2025-12-31T23:30:00', 13, 5 * MINUTE);

describe('time columns of a chart the engine sizes (#4577)', () => {
  it.each([
    { name: '3-hour columns', xLabels: THREE_HOURS, width: 340 },
    { name: '3-hour columns', xLabels: THREE_HOURS, width: 550 },
    { name: 'a new year', xLabels: NEW_YEAR, width: 340 },
    { name: 'a new year', xLabels: NEW_YEAR, width: 550 },
  ])('tells the day of every tick at $width px, from the first paint: $name', async ({ xLabels, width }) => {
    const { main } = await mount(heatmap(xLabels), { width });
    const drawn = expectDaysReadable(main, xLabels);
    expect(drawn.some(text => text.startsWith(xLabels === NEW_YEAR ? '2026-01-01 ' : '09-26 '))).toBe(true);
    await frames();
    expect(new Set(painted)).toEqual(new Set(drawn));
  });

  it('keeps a long dated label at the right end inside the chart', async () => {
    const xLabels = columns('2025-12-29T07:00:00', 72, HOUR);
    const { main } = await mount(heatmap(xLabels), { width: 846 });
    expectDaysReadable(main, xLabels);
  });

  it('fits the labels again in the draw that takes a new width', async () => {
    const { main, plot } = await mount(heatmap(THREE_HOURS), { width: 900 });
    const wide = expectDaysReadable(main, THREE_HOURS);
    await frames();
    for (const width of [340, 550]) {
      painted = [];
      await resize(plot, width);
      expect(main.getWidth()).toBe(width);
      const drawn = expectDaysReadable(main, THREE_HOURS);
      expect(drawn.length).toBeLessThan(wide.length);
      expect(new Set(painted)).toEqual(new Set(drawn));
    }
  });

  it('gives the pinned column axis the same labels, also after a resize', async () => {
    const { main, plot, container } = await mount(heatmap(THREE_HOURS, { rows: 28 }), { width: 550 });
    const strip = await waitFor(() => {
      const engine = getInstanceByDom(container.querySelector<HTMLElement>('[data-heatmap-column-axis] canvas')!);
      expect(engine).toBeDefined();
      return engine!;
    });
    expectDaysReadable(main, THREE_HOURS);
    expect(ticks(strip)).toEqual(ticks(main));
    await resize(plot, 340);
    expectDaysReadable(main, THREE_HOURS);
    expect(ticks(strip)).toEqual(ticks(main));
  });

  it('fits to the width a hidden panel has when it is shown', async () => {
    const spec = heatmap(THREE_HOURS);
    const { main, plot, update } = await mount(spec, { width: 900 });
    update(spec, false);
    await resize(plot, 340);
    painted = [];
    update(spec, true);
    await frames();
    expect(main.getWidth()).toBe(340);
    expect(new Set(painted)).toEqual(new Set(expectDaysReadable(main, THREE_HOURS)));
  });

  it('writes the new dates when a reused column array holds other times', async () => {
    const xLabels = columns('2025-12-31T23:00:00', 9, 30 * MINUTE);
    const { main, update } = await mount(heatmap(xLabels), { width: 550 });
    expect(ticks(main)[0]?.text).toBe('12-31 23:00');
    xLabels.splice(0, xLabels.length, ...columns('2026-02-02T08:00:00', 9, 30 * MINUTE));
    update(heatmap(xLabels));
    await frames();
    expect(expectDaysReadable(main, xLabels)[0]).toBe('02-02 08:00');
  });

  it('lays out again for an arrived font, in one step with the pinned axis', async () => {
    const { main, plot, container } = await mount(heatmap(THREE_HOURS, { rows: 28 }), { width: 550 });
    const before = ticks(main).length;
    const strip = getInstanceByDom(container.querySelector<HTMLElement>('[data-heatmap-column-axis] canvas')!)!;
    glyph = 10;
    await arrive();
    // Before any frame runs: no moment shows the two apart.
    expect(expectDaysReadable(strip, THREE_HOURS).length).toBeLessThan(before);
    expectDaysReadable(main, THREE_HOURS);
    expect(ticks(strip)).toEqual(ticks(main));
    // The engine's restore replays the option as last drawn, so it keeps the arrived font.
    const fitted = ticks(main);
    act(() => main.dispatchAction({ type: 'restore' }));
    expect(ticks(main)).toEqual(fitted);
    await resize(plot, 548);
    expectDaysReadable(main, THREE_HOURS);
    expect(ticks(strip)).toEqual(ticks(main));
  });

  it('lets no labels overlap in an arrived font without a pinned axis, and measures them once', async () => {
    const { main, update } = await mount(heatmap(THREE_HOURS), { width: 550 });
    const before = expectDaysReadable(main, THREE_HOURS);
    await frames();
    glyph = 10;
    painted = [];
    await arrive();
    const drawn = expectDaysReadable(main, THREE_HOURS);
    expect(drawn.length).toBeLessThan(before.length);
    expect(new Set(painted)).toEqual(new Set(drawn));
    await frames();
    measured = [];
    update(heatmap([...THREE_HOURS]));
    await frames();
    expect(measured.filter(isTime)).toEqual([]);
    expect(expectDaysReadable(main, THREE_HOURS)).toEqual(drawn);
  });

  it('takes a font that arrived while the panel was hidden when it is shown', async () => {
    const spec = heatmap(THREE_HOURS);
    const { main, update } = await mount(spec, { width: 550 });
    const before = ticks(main);
    update(spec, false);
    glyph = 10;
    await arrive();
    expect(ticks(main)).toEqual(before);
    update(spec, true);
    expect(expectDaysReadable(main, THREE_HOURS).length).toBeLessThan(before.length);
  });

  // A heatmap redraw replaces its engine models. An arrived font is an ordinary redraw, so it costs what new values cost and no more.
  it('keeps the outline and scroll position when a font arrives, and treats the Brush area and tooltip as new values do', async () => {
    const { main, plot, container, update } = await mount(heatmap(THREE_HOURS, { rows: 28 }), { width: 550 });
    await frames();
    const viewport = container.querySelector<HTMLElement>('[data-heatmap-column-axis]')!.parentElement!;
    viewport.scrollTop = 40;
    const point = () => {
      act(() => main.dispatchAction({ type: 'brush', areas: [{ brushType: 'rect', xAxisIndex: 0, yAxisIndex: 0, coordRange: [[1, 3], [2, 4]] }] }));
      const [clientX, clientY] = main.convertToPixel('grid', [THREE_HOURS[4]!, 'EQ27']) as [number, number];
      fireEvent.mouseMove(plot.querySelector('canvas')!, { clientX, clientY });
    };
    point();
    const outlines = () => main.getZr().storage.getDisplayList(true).filter(mark => mark.type === 'rect' && (mark as unknown as { z: number }).z === 4).length;
    type BrushAccess = { getModel(): { getComponent(name: 'brush'): { areas: { coordRange: unknown }[] } } };
    const areas = () => (main as unknown as BrushAccess).getModel().getComponent('brush').areas.map(area => area.coordRange);
    const tooltip = () => container.querySelector('[data-chart-tooltip]')!.textContent;
    const state = () => ({ outlines: outlines(), areas: areas(), tooltip: tooltip(), scroll: viewport.scrollTop });
    const before = state();
    expect(before).toMatchObject({ outlines: 1, areas: [[[1, 3], [2, 4]]], scroll: 40 });
    expect(before.tooltip).toContain('EQ27');
    const count = ticks(main).length;
    glyph = 10;
    await arrive();
    expect(ticks(main).length).toBeLessThan(count);
    await frames();
    const arrived = state();
    expect(arrived).toEqual({ outlines: 1, areas: [], tooltip: '', scroll: 40 });
    point();
    expect(state()).toEqual(before);
    update(heatmap(THREE_HOURS, { rows: 28, value: 2 }));
    await frames();
    expect({ areas: arrived.areas, tooltip: arrived.tooltip }).toEqual({ areas: state().areas, tooltip: state().tooltip });
  });

  it.each(['an arrived font', 'new values'])('ends a running Brush drag for %s, and the next drag selects', async cause => {
    const { main, update } = await mount(heatmap(THREE_HOURS, { rows: 4 }), { width: 550 });
    await frames();
    const point = (type: 'mousedown' | 'mousemove' | 'mouseup', column: number, row: string) => {
      const [zrX, zrY] = main.convertToPixel('grid', [THREE_HOURS[column]!, row]) as [number, number];
      act(() => main.getZr().handler.dispatch(type, Object.assign(new MouseEvent(type), { zrX, zrY })));
    };
    const ranges: unknown[] = [];
    main.on('brushEnd', params => { ranges.push((params as { areas: { coordRange: unknown }[] }).areas.map(area => area.coordRange)); });
    act(() => main.dispatchAction({ type: 'takeGlobalCursor', key: 'brush', brushOption: { brushType: 'rect', brushMode: 'single' } }));
    point('mousedown', 1, 'EQ1');
    point('mousemove', 4, 'EQ2');
    point('mousemove', 6, 'EQ3');
    if (cause === 'new values') update(heatmap(THREE_HOURS, { rows: 4, value: 2 }));
    else {
      const count = ticks(main).length;
      glyph = 10;
      await arrive();
      expect(ticks(main).length).toBeLessThan(count);
    }
    await frames();
    point('mousemove', 9, 'EQ4');
    point('mouseup', 9, 'EQ4');
    expect(ranges).toEqual([]);
    act(() => main.dispatchAction({ type: 'takeGlobalCursor', key: 'brush', brushOption: { brushType: 'rect', brushMode: 'single' } }));
    point('mousedown', 1, 'EQ1');
    point('mousemove', 6, 'EQ3');
    point('mousemove', 9, 'EQ4');
    point('mouseup', 9, 'EQ4');
    expect(ranges).toEqual([[[[1, 9], [0, 3]]]]);
  });

  it('measures no label on hover or for an equal chart', async () => {
    const { main, plot, update } = await mount(heatmap(THREE_HOURS), { width: 550 });
    await frames();
    const labels = () => measured.filter(isTime);
    expect(labels()).not.toHaveLength(0);
    measured = [];
    const hover = vi.fn();
    main.on('mousemove', hover);
    const [clientX, clientY] = main.convertToPixel('grid', [THREE_HOURS[4]!, 'EQ1']) as [number, number];
    fireEvent.mouseMove(plot.querySelector('canvas')!, { clientX, clientY });
    expect(hover).toHaveBeenCalled();
    update(heatmap([...THREE_HOURS]));
    await frames();
    expect(labels()).toEqual([]);
    // New values under the same columns draw again and still keep the fitted labels.
    update(heatmap([...THREE_HOURS], { value: 2 }));
    await frames();
    expect(labels()).toEqual([]);
  });
});
