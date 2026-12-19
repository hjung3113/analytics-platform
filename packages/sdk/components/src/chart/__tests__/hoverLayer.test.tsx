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
type Mark = { type: string; zlevel: number; z: number; z2: number; style: { lineWidth?: number; fill?: unknown; text?: string }; parent?: { __temp?: boolean } };
/** Marks in the order the engine paints them, back to front. */
const marks = (instance: ECharts) => instance.getZr().storage.getDisplayList(true) as unknown as Mark[];
const dots = (instance: ECharts) => marks(instance).filter(mark => mark.parent?.__temp);
const guides = (instance: ECharts) => marks(instance).filter(mark => mark.type.toLowerCase() === 'line' && mark.z === 50);
const canvases = (instance: ECharts) => instance.getDom().querySelectorAll('canvas').length;
/** The pointer itself, through the engine's hit test. */
const pointer = (instance: ECharts, day: number, value: number) => {
  const [zrX, zrY] = instance.convertToPixel('grid', [day, value]) as [number, number];
  instance.getZr().handler.dispatch('mousemove', { zrX, zrY, event: {} } as never);
};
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
  // Back to front by `z`, then `z2`: what one canvas would paint, so no canvas boundary changes what covers what.
  const byZ = [...order].sort((a, b) => a.z - b.z || a.z2 - b.z2);
  expect(order.map(mark => [mark.z, mark.z2])).toEqual(byZ.map(mark => [mark.z, mark.z2]));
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
