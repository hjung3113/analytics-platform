import { act, cleanup, render } from '@testing-library/react';
import * as echarts from 'echarts/core';
import type { ECharts, EChartsCoreOption } from 'echarts/core';
import { StrictMode } from 'react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { commitDockPanelGeometry, observeDockPanelGeometry } from '../../dock/panelGeometry';
import { WorkspacePanelVisibleContext } from '../../workspace/panelContext';
import { EChart } from '../EChart';
import EChartImpl from '../EChartImpl';
import { chartChunk } from '../engineChunk';
import { createHeatmapColumnAxis } from '../heatmapColumnAxis';

// #4573. ECharts and zrender are real. zrender keeps the frame function it finds when it loads, so the frames are held from the start.
const frames = vi.hoisted(() => {
  const waiting = new Map<number, FrameRequestCallback>();
  let last = 0;
  window.requestAnimationFrame = globalThis.requestAnimationFrame = callback => { waiting.set(++last, callback); return last; };
  window.cancelAnimationFrame = globalThis.cancelAnimationFrame = id => { waiting.delete(id); };
  return {
    waiting,
    /** Runs what waits now, as one frame of the browser. */
    run() {
      const now = [...waiting.values()];
      waiting.clear();
      for (const callback of now) callback(0);
    },
  };
});

const MARKS = 3640;
const WIDTH = 640;
const HEIGHT = 360;
/** zrender's clock. Each painted mark moves it on, so one frame has time for only a few. */
let clock = 0;
let painted = 0;

// The public `EChart` loads its code on first use. Loaded here, it draws in its first commit and no test waits for the import.
beforeAll(() => chartChunk.preload());
beforeEach(() => {
  clock = painted = 0;
  frames.waiting.clear();
  echarts.setPlatformAPI({ getTime: () => clock });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(WIDTH);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(HEIGHT);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,');
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return new Proxy({
      canvas: this,
      fill: () => { painted += 1; clock += 0.02; },
      measureText: (text: string) => ({ width: text.length * 7 }),
    }, { get: (target, key) => Reflect.get(target, key) ?? (() => undefined) }) as unknown as CanvasRenderingContext2D;
  });
});
afterEach(() => {
  cleanup();
  echarts.setPlatformAPI({ getTime: () => Date.now() });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Above ECharts' own limit of 3,000 marks, from which it draws a series progressively. */
const option: EChartsCoreOption = {
  animation: false,
  xAxis: { type: 'value' }, yAxis: { type: 'value' },
  series: [{
    id: 'marks', type: 'custom', progressive: MARKS,
    // Two colours in turn: neighbours of one colour would share a fill.
    renderItem: (at: { dataIndex: number }, api: { value(at: number): number; coord(point: number[]): number[] }) => {
      const [x = 0, y = 0] = api.coord([api.value(0), api.value(1)]);
      return { type: 'rect', shape: { x, y, width: 4, height: 4 }, style: { fill: at.dataIndex % 2 ? 'black' : 'gray' } };
    },
    data: Array.from({ length: MARKS }, (_, at) => [at % 130, Math.floor(at / 130)]),
  }],
};

function open(onInit?: (instance: ECharts) => void) {
  let instance!: ECharts;
  const page = (visible: boolean) => <I18nProvider><WorkspacePanelVisibleContext value={visible}>
    <EChartImpl option={option} ariaLabel="plot" onInit={chart => { instance = chart; onInit?.(chart); }} />
  </WorkspacePanelVisibleContext></I18nProvider>;
  const { rerender, unmount } = render(page(true));
  return { instance, unmount, show: (visible: boolean) => { rerender(page(visible)); } };
}

/** The chart is between two parts of one paint: some marks are drawn, and a waiting frame draws the rest. */
function expectSplit() {
  expect(painted).toBeGreaterThan(0);
  expect(painted).toBeLessThan(MARKS);
}

it('runs no queued paint after a chart is closed between two parts of one paint (#4573)', () => {
  const { unmount } = open();
  expectSplit();
  unmount();
  const before = painted;
  expect(() => { frames.run(); }).not.toThrow();
  expect(painted).toBe(before);
  expect(frames.waiting.size, 'nothing waits for a later frame').toBe(0);
});

it('runs no queued paint after a chart that was hidden between two parts is closed (#4573)', () => {
  const { show, unmount } = open();
  expectSplit();
  show(false);
  unmount();
  expect(() => { frames.run(); }).not.toThrow();
});

it('runs no queued paint after a chart whose first draw failed between two parts (#4573)', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { instance } = open(chart => { chart.on('rendered', () => { throw new Error('Synthetic first draw failure'); }); });
  expectSplit();
  expect(instance.isDisposed()).toBe(true);
  expect(() => { frames.run(); }).not.toThrow();
});

it('sends no paint event to a consumer while a chart closes (#4573)', () => {
  const { instance, unmount } = open();
  expectSplit();
  const heard = vi.fn();
  for (const name of ['rendered', 'finished']) { instance.on(name, heard); instance.getZr().on(name, heard); }
  unmount();
  frames.run();
  expect(heard).not.toHaveBeenCalled();
});

it('closes the pinned axis of a heatmap through the same path (#4573)', () => {
  const { instance } = open();
  const viewport = document.createElement('div');
  const host = viewport.appendChild(document.createElement('div'));
  vi.spyOn(viewport, 'clientHeight', 'get').mockReturnValue(HEIGHT / 2);
  const axis = createHeatmapColumnAxis(instance.getDom(), document.createElement('div'));
  axis.layout(instance, host, option);
  const engine = echarts.getInstanceByDom(host.querySelector('canvas')!)!;
  // The axis draws no progressive marks today. One added here stands for a paint in parts.
  const slow = () => { clock += 6; };
  for (let at = 0; at < 8; at++) {
    engine.getZr().add(new echarts.graphic.Rect({ incremental: 1, shape: { x: at, y: 0, width: 5, height: 5 }, beforeBrush: slow } as never));
  }
  engine.getZr().flush();
  axis.clear();
  expect(engine.isDisposed()).toBe(true);
  expect(() => { frames.run(); }).not.toThrow();
});

it('draws every mark after an image was copied between two parts of one paint (#4573)', () => {
  const { instance } = open();
  expectSplit();
  // The copy paints the next part and leaves the rest to the frames.
  expect(instance.getDataURL({ pixelRatio: 1 })).toContain('data:image/png');
  expectSplit();
  for (let at = 0; at < 20; at++) act(() => { frames.run(); });
  expect(painted).toBe(MARKS);
});

it('runs no queued paint after a chart whose scene was cleared between two parts is closed (#4573)', () => {
  const { instance, unmount } = open();
  expectSplit();
  instance.getZr().clear();
  unmount();
  expect(() => { frames.run(); }).not.toThrow();
});

it('runs no queued paint after a hidden chart was cleared, copied at another pixel ratio and closed (#4573)', () => {
  const { instance, show, unmount } = open();
  expectSplit();
  show(false);
  instance.clear();
  // The copy lays out the emptied scene, so the list of marks no longer tells that a part waits.
  instance.renderToCanvas({ pixelRatio: instance.getDevicePixelRatio() + 1 });
  unmount();
  expect(() => { frames.run(); }).not.toThrow();
});

it.each([
  { name: 'its own dispose', dispose: (chart: ECharts) => { chart.dispose(); } },
  { name: 'echarts.dispose', dispose: (chart: ECharts) => { echarts.dispose(chart); } },
])('runs no queued paint after a consumer closed the engine of onReady with $name (#4573)', ({ dispose }) => {
  let instance: ECharts | undefined;
  const { unmount } = render(<I18nProvider><EChart option={option} ariaLabel="plot" onReady={chart => { instance = chart; }} /></I18nProvider>);
  expect(instance).toBeDefined();
  expectSplit();
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
  dispose(instance!);
  expect(instance!.isDisposed()).toBe(true);
  expect(() => { unmount(); }).not.toThrow();
  expect(warned, 'ECharts warns when it is disposed twice').not.toHaveBeenCalled();
  const before = painted;
  expect(() => { frames.run(); }).not.toThrow();
  expect(painted).toBe(before);
});

/** ECharts' own disposer, which does not go through the one `createEngine` sets on the engine. */
const nativeDispose = (chart: ECharts) => (Object.getPrototypeOf(chart) as ECharts).dispose;
it.each([
  { name: 'a consumer called it', close: (chart: ECharts) => { nativeDispose(chart).call(chart); } },
  { name: 'it was put back on the engine and the page closed', close: (chart: ECharts) => { chart.dispose = nativeDispose(chart); } },
])('runs no queued paint after the native disposer closed the engine: $name (#4573)', ({ close }) => {
  const { instance, unmount } = open();
  expectSplit();
  // Our unmount disposes again, which ECharts answers with a warning.
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  close(instance);
  expect(() => { unmount(); }).not.toThrow();
  expect(instance.isDisposed()).toBe(true);
  expect(() => { frames.run(); }).not.toThrow();
});

it('runs no queued paint after a chart mounted twice by StrictMode is closed (#4573)', () => {
  const engines: ECharts[] = [];
  const { unmount } = render(<StrictMode><I18nProvider><EChartImpl option={option} ariaLabel="plot" onInit={chart => { engines.push(chart); }} /></I18nProvider></StrictMode>);
  expectSplit();
  unmount();
  expect(engines.map(engine => engine.isDisposed()), 'the engine starts one commit after the double mount, so there is one').toEqual([true]);
  expect(() => { frames.run(); }).not.toThrow();
});

it('runs no queued paint after a chart is closed while a dock change holds its paint (#4573)', () => {
  let instance!: ECharts;
  const { container, unmount } = render(<I18nProvider><div data-dock-panel=""><EChartImpl option={option} ariaLabel="plot" onInit={chart => { instance = chart; }} /></div></I18nProvider>);
  expectSplit();
  const panel = container.querySelector('[data-dock-panel]')!;
  const release = observeDockPanelGeometry(instance.getDom(), { fill: () => { unmount(); } });
  act(() => { commitDockPanelGeometry([panel]); });
  release?.();
  expect(instance.isDisposed()).toBe(true);
  expect(() => { frames.run(); }).not.toThrow();
});
