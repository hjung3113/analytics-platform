import { act, cleanup, render, waitFor } from '@testing-library/react';
import * as echarts from 'echarts/core';
import type { ECharts, EChartsCoreOption } from 'echarts/core';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { applyMotionPreference } from '@ap/ui';
import { I18nProvider } from '@ap/kernel';
import { installResizeObserver } from '../../dock/__tests__/harness';
import { AnalysisChart } from '../AnalysisChart';
import { EChart } from '../EChart';
import { heatmapStates } from '../heatmap.design';
import { heatmapHoverByDom } from '../heatmapGridContext';

const WIDTH = 640;
const HEIGHT = 360;
const state = vi.hoisted(() => ({ charts: [] as ECharts[] }));

vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: vi.fn((el: HTMLElement | null, theme?: string | object | null) => {
      const instance = actual.init(el, theme, { renderer: 'canvas', width: WIDTH, height: HEIGHT });
      state.charts.push(instance);
      return instance;
    }),
  };
});

/** Canvases cleared for a repaint since the last reset. zrender clears a layer once for every repaint of it. */
const repainted: HTMLCanvasElement[] = [];
const contexts = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
function fakeContext(canvas: HTMLCanvasElement) {
  const known = contexts.get(canvas);
  if (known) return known;
  const values: Record<string, unknown> = {
    canvas,
    measureText: (text: string) => ({ width: text.length * 7 }),
    clearRect: () => { repainted.push(canvas); },
    createLinearGradient: () => ({ addColorStop() {} }),
  };
  const context = new Proxy(values, {
    get: (target, key: string) => (key in target ? target[key] : () => undefined),
    set: (target, key: string, value) => { target[key] = value; return true; },
  }) as unknown as CanvasRenderingContext2D;
  contexts.set(canvas, context);
  return context;
}

const observer = installResizeObserver();
beforeAll(() => { observer.resize(WIDTH, HEIGHT); });
afterAll(() => { observer.restore(); });
beforeEach(() => {
  state.charts.length = 0;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) { return fakeContext(this) as never; });
  applyMotionPreference('reduce');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.documentElement.removeAttribute('data-motion');
});

async function open(chart: React.ReactNode) {
  render(<I18nProvider>{chart}</I18nProvider>);
  await waitFor(() => expect(state.charts).toHaveLength(1));
  const instance = state.charts[0]!;
  await frames();
  // The data layer is the first canvas the engine makes.
  const data = instance.getDom().querySelector('canvas')!;
  return { instance, data };
}
/** Two frames: the engine applies hover states on its next frame, then paints. */
const frames = () => act(async () => { for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame); });
/** Runs one hover step and returns the canvases it repainted. */
async function repaints(instance: ECharts, step: () => void) {
  await frames();
  repainted.length = 0;
  act(step);
  await frames();
  return [...repainted];
}

const days = Array.from({ length: 40 }, (_, day) => `d${day}`);
const lines: EChartsCoreOption = {
  xAxis: { type: 'category', data: days }, yAxis: { type: 'value' }, tooltip: { trigger: 'axis' },
  series: ['a', 'b'].map((id, at) => ({
    id, type: 'line', showSymbol: false, data: days.map((_, day) => at + (day % 5)),
    lineStyle: { width: 2 }, emphasis: { lineStyle: { width: 6 } },
  })),
};
type Mark = { type: string; zlevel: number; z: number; z2: number; style: { lineWidth?: number; fill?: unknown; text?: string }; parent?: { type: string; __temp?: boolean; zlevel: number } };
/** Marks as they lie on screen, back to front: the canvases by layer, and the engine's own order within each. */
const marks = (instance: ECharts) => ([...instance.getZr().storage.getDisplayList(true)] as unknown as Mark[]).sort((a, b) => a.zlevel - b.zlevel);
const dots = (instance: ECharts) => marks(instance).filter(mark => mark.parent?.__temp);
const guides = (instance: ECharts) => marks(instance).filter(mark => mark.type.toLowerCase() === 'line' && mark.z === 50);
const canvases = (instance: ECharts) => instance.getDom().querySelectorAll('canvas').length;
/** The pointer itself, through the engine's hit test. */
const pointer = (instance: ECharts, day: number, value: number) => {
  const [zrX, zrY] = instance.convertToPixel('grid', [day, value]) as [number, number];
  instance.getZr().handler.dispatch('mousemove', { zrX, zrY, event: {} } as never);
};
/** What one canvas would paint, back to front: the same marks on their declared layers, 0 unless a test says otherwise. */
function declaredOrder(instance: ECharts, declared: (mark: Mark) => number = () => 0) {
  const all = marks(instance);
  const held = all.flatMap(mark => [mark, ...(mark.parent?.type === 'text' ? [mark.parent] : [])].map(owner => ({ owner, zlevel: owner.zlevel, level: declared(mark) })));
  for (const { owner, level } of held) owner.zlevel = level;
  // The engine's own list, without the split.
  const storage = instance.getZr().storage;
  const order = [...Object.getPrototypeOf(storage).getDisplayList.call(storage, true)] as Mark[];
  for (const { owner, zlevel } of held) owner.zlevel = zlevel;
  return order;
}
/** Compares the marks themselves, so two marks with the same `z` cannot trade places unnoticed. */
function expectDeclaredOrder(instance: ECharts, declared?: (mark: Mark) => number) {
  const expected = declaredOrder(instance, declared);
  const order = marks(instance);
  expect(order).toHaveLength(expected.length);
  expect(order.findIndex((mark, at) => mark !== expected[at])).toBe(-1);
}
const leave = (instance: ECharts) => instance.getZr().handler.dispatch('mouseout', { zrX: -1, zrY: -1, event: {} } as never);

it('moves the guide line and the hover dots without repainting the lines', async () => {
  const { instance, data } = await open(<EChart option={lines} ariaLabel="lines" />);
  expect(canvases(instance)).toBe(1);
  await repaints(instance, () => pointer(instance, 10, 0));
  expect(dots(instance)).toHaveLength(2);
  expect(guides(instance)).toHaveLength(1);

  const moved = await repaints(instance, () => pointer(instance, 20, 0));
  expect(moved.length).toBeGreaterThan(0);
  expect(moved).not.toContain(data);
  expect(dots(instance)).toHaveLength(2);

  const left = await repaints(instance, () => leave(instance));
  expect(left.length).toBeGreaterThan(0);
  expect(dots(instance)).toHaveLength(0);
  expect(guides(instance)).toHaveLength(0);
});

it('lets the pointer through its own added canvas only', async () => {
  const { instance, data } = await open(<EChart option={lines} ariaLabel="through" />);
  const host = instance.getDom();
  // A caller may put its tooltip, with canvases or another chart of its own, inside the chart.
  const tooltip = host.appendChild(document.createElement('div'));
  for (const id of ['', 'zr_0', 'zr_1']) {
    const canvas = tooltip.appendChild(document.createElement('canvas'));
    if (id) canvas.dataset.zrDomId = id;
  }
  await repaints(instance, () => pointer(instance, 10, 0));
  // jsdom has no stylesheet, so the rule is read from the class and matched by the DOM.
  const rule = /\[&(\S+)\]:pointer-events-none/.exec(host.className)![1]!.replaceAll('_', ' ');
  const added = [...data.parentElement!.querySelectorAll('canvas')].filter(canvas => canvas !== data);
  expect(added).toHaveLength(1);
  expect([...host.querySelectorAll(`:scope${rule}`)]).toEqual(added);
});

it('still widens the line under the pointer and restores it', async () => {
  const { instance } = await open(<EChart option={lines} ariaLabel="emphasis" />);
  const width = () => Math.max(...marks(instance).filter(mark => mark.type === 'ec-polyline').map(mark => mark.style.lineWidth ?? 0));
  expect(width()).toBe(2);
  await repaints(instance, () => pointer(instance, 10, 0));
  expect(width()).toBe(6);
  await repaints(instance, () => leave(instance));
  expect(width()).toBe(2);
});

it('keeps every mark in its painting order once the hover marks are split off', async () => {
  const layered: EChartsCoreOption = {
    ...lines,
    graphic: [{ type: 'text', z: 120, left: 10, top: 10, style: { text: 'note' } }],
    brush: { xAxisIndex: 0 },
    series: (lines.series as object[]).map((series, at) => at ? series : { ...series, markLine: { z: 5, data: [{ yAxis: 2, name: 'limit' }], label: { formatter: 'limit' } } }),
  };
  const { instance, data } = await open(<EChart option={layered} ariaLabel="layered" />);
  await repaints(instance, () => instance.dispatchAction({ type: 'brush', areas: [{ brushType: 'lineX', xAxisIndex: 0, coordRange: [5, 15] }] }));
  await repaints(instance, () => pointer(instance, 10, 0));

  const order = marks(instance);
  expectDeclaredOrder(instance);
  const at = (found: (mark: Mark) => boolean) => order.findIndex(found);
  const dot = at(mark => mark.parent?.__temp === true);
  expect(dot).toBeGreaterThan(at(mark => mark.type === 'ec-polyline'));
  expect(at(mark => mark.style.text === 'limit')).toBeGreaterThan(dot);
  expect(at(mark => mark.style.text === 'note')).toBeGreaterThan(at(mark => mark.z === 50));
  expect(at(mark => mark.z >= 10000)).toBeGreaterThan(at(mark => mark.z === 50));
  expect(await repaints(instance, () => pointer(instance, 20, 0))).not.toContain(data);
});

it('keeps a declared layer, with its hover dot', async () => {
  const { instance } = await open(<EChart ariaLabel="own layer" option={{
    ...lines, axisPointer: { zlevel: 7 }, series: (lines.series as object[]).map(series => ({ ...series, zlevel: 4 })),
  }} />);
  await repaints(instance, () => pointer(instance, 10, 0));
  expect(guides(instance).map(mark => mark.zlevel)).toEqual([7]);
  expect(dots(instance).map(mark => mark.zlevel)).toEqual([4, 4]);
});

const note = (option: object) => ({ type: 'rect', id: 'note', shape: { x: 0, y: 0, width: WIDTH, height: HEIGHT }, style: { fill: '#123456', ...option } });
const isNote = (mark: Mark) => mark.style.fill === '#123456';

it.each([
  ['over the dots at the same z', { z: 3, z2: 1000 }, 0],
  ['on layer 1, under the guide by z', { z: 0, zlevel: 1 }, 1],
])('keeps a mark %s where it was, during and after a hover', async (_, place, zlevel) => {
  const { instance, data } = await open(<EChart ariaLabel="placed" option={{ ...lines, graphic: [{ ...note({}), silent: true, ...place }] }} />);
  const declared = (mark: Mark) => (isNote(mark) ? zlevel : 0);
  await repaints(instance, () => pointer(instance, 10, 0));
  expect(dots(instance)).toHaveLength(2);
  expectDeclaredOrder(instance, declared);
  expect(marks(instance).findIndex(isNote)).toBeGreaterThan(marks(instance).indexOf(dots(instance)[1]!));
  expect(await repaints(instance, () => pointer(instance, 20, 0))).not.toContain(data);
  await repaints(instance, () => leave(instance));
  expectDeclaredOrder(instance, declared);
  expect(marks(instance).map(mark => mark.zlevel)).toEqual(marks(instance).map(declared));
});

it.each([['behind', 50], ['in front of', 200]])('leaves a chart alone that has progressive marks %s the hover dots', async (_, z2) => {
  const { instance } = await open(<EChart ariaLabel="progressive" option={lines} />);
  act(() => {
    instance.getZr().add(new echarts.graphic.Rect({ z: 3, z2, incremental: 1, silent: true, shape: { x: 0, y: 0, width: 90, height: 90 } }));
  });
  await repaints(instance, () => pointer(instance, 10, 0));
  expect(dots(instance)).toHaveLength(2);
  expect(new Set(marks(instance).map(mark => mark.zlevel))).toEqual(new Set([0]));
});

it('leaves a chart alone that declares the layer the split would use', async () => {
  const { instance } = await open(<EChart ariaLabel="taken" option={{ ...lines, graphic: [{ ...note({ blend: 'destination-out' }), silent: true, zlevel: Number.MIN_VALUE }] }} />);
  await repaints(instance, () => pointer(instance, 10, 0));
  expect(dots(instance).map(mark => mark.zlevel)).toEqual([0, 0]);
});

it('paints on one canvas while a mark in front blends with the data', async () => {
  const view = (blend?: string) => <I18nProvider><EChart ariaLabel="blend" option={{ ...lines, graphic: [{ ...note({ blend }), silent: true, z: 10 }] }} /></I18nProvider>;
  const { rerender } = render(view());
  await waitFor(() => expect(state.charts).toHaveLength(1));
  const instance = state.charts[0]!;
  await frames();
  const data = instance.getDom().querySelector('canvas')!;
  const layers = () => new Set(marks(instance).map(mark => mark.zlevel)).size;
  await repaints(instance, () => pointer(instance, 10, 0));
  expect(layers()).toBe(2);

  await repaints(instance, () => rerender(view('destination-out')));
  await repaints(instance, () => pointer(instance, 12, 0));
  expect(await repaints(instance, () => pointer(instance, 20, 0))).toContain(data);
  expect(layers()).toBe(1);

  await repaints(instance, () => rerender(view('source-over')));
  await repaints(instance, () => pointer(instance, 12, 0));
  expect(await repaints(instance, () => pointer(instance, 20, 0))).not.toContain(data);
  expect(layers()).toBe(2);
});

it('shows new data after a hover and keeps the next move off it', async () => {
  const view = (add: number) => <I18nProvider><EChart ariaLabel="update" option={{
    ...lines, series: (lines.series as object[]).map(series => ({ ...series, data: days.map((_, day) => add + (day % 5)) })),
  }} /></I18nProvider>;
  const { rerender } = render(view(0));
  await waitFor(() => expect(state.charts).toHaveLength(1));
  const instance = state.charts[0]!;
  await frames();
  const data = instance.getDom().querySelector('canvas')!;
  await repaints(instance, () => pointer(instance, 10, 0));
  expect(await repaints(instance, () => rerender(view(1)))).toContain(data);
  await repaints(instance, () => pointer(instance, 12, 1));
  const moved = await repaints(instance, () => pointer(instance, 20, 1));
  expect(moved.length).toBeGreaterThan(0);
  expect(moved).not.toContain(data);
});

it('paints a bar selected under the pointer as selected after the pointer leaves a dense chart', async () => {
  const count = 560;
  const { instance, data } = await open(<EChart ariaLabel="bars" option={{
    xAxis: { type: 'category', data: Array.from({ length: count }, (_, i) => String(i)) }, yAxis: { type: 'value' },
    series: [{ id: 's', type: 'bar', selectedMode: 'single', data: Array.from({ length: count }, () => 5), itemStyle: { color: '#111111' }, select: { itemStyle: { color: '#22cc22' } } }],
  }} />);
  const target = { seriesIndex: 0, dataIndex: 9 };
  await repaints(instance, () => instance.dispatchAction({ type: 'highlight', ...target }));
  await repaints(instance, () => instance.dispatchAction({ type: 'select', ...target }));
  expect(await repaints(instance, () => instance.dispatchAction({ type: 'downplay', ...target }))).toContain(data);
  expect(marks(instance).filter(mark => mark.style.fill === 'rgba(34,204,34,1)')).toHaveLength(1);
});

it('moves the heatmap hover outline between cells without repainting them', async () => {
  const design = heatmapStates.hover;
  if ('reason' in design) throw new Error('hover must be rendered');
  const { instance, data } = await open(<AnalysisChart chartId="heat" title={design.sample.title} unit={design.sample.unit} spec={design.sample.spec} />);
  const show = heatmapHoverByDom.get(instance.getDom())!;
  const before = marks(instance).length;
  await repaints(instance, () => show(['A', 'SYN']));
  expect(marks(instance)).toHaveLength(before + 1);
  const moved = await repaints(instance, () => show(['B', 'SYN']));
  expect(moved.length).toBeGreaterThan(0);
  expect(moved).not.toContain(data);
  expect(await repaints(instance, () => show())).not.toContain(data);
  expect(marks(instance)).toHaveLength(before);
});
