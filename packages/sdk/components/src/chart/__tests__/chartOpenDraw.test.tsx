import { act, cleanup, render } from '@testing-library/react';
import type { ECharts } from 'echarts/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { AnalysisChart, type ChartSpec } from '../AnalysisChart';
import { AnalysisChartFrame, type ChartSeries } from '../AnalysisChartFrame';
import { InWorkspacePanelProvider } from '../../workspace/panelContext';

// #4426: a chart that opens in a stable container paints its plot once, at the container's size, with the option built for that width.
// The real engine draws through an SVG painter here (jsdom has no canvas 2d context); its `refresh` is the full clear-and-paint a
// canvas painter does. Sizes come from the stubbed layout: a container 900px wide whose fill host leaves 480px.

const state = vi.hoisted(() => ({
  charts: [] as { chart: ECharts; paints: { width: number; height: number }[] }[],
  // Reported to the ResizeObservers on demand: a real one delivers a frame after observe and after each size change.
  deliver: () => {},
}));
vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: vi.fn((el: HTMLElement | null, theme?: string | object | null) => {
      const chart = actual.init(el, theme, { renderer: 'svg' });
      const painter = chart.getZr().painter;
      const refresh = painter.refresh;
      const paints: { width: number; height: number }[] = [];
      painter.refresh = function (...args) {
        paints.push({ width: chart.getWidth(), height: chart.getHeight() });
        return refresh.apply(this, args);
      };
      state.charts.push({ chart, paints });
      return chart;
    }),
  };
});

const CONTAINER = { width: 900, fillHostHeight: 480 };
/** Four rows of 28px and the axis room. */
const ROWS_HEIGHT = 172;
let observed: { callback: ResizeObserverCallback; targets: Set<Element> }[] = [];

/** The nearest ancestor with an inline height (the sized plot frame) gives the layout height, as a browser would. */
const inlineHeight = (node: HTMLElement) => {
  for (let el: HTMLElement | null = node; el; el = el.parentElement) {
    const height = Number.parseFloat(el.style.height);
    if (height) return height;
  }
  return 0;
};
const rectOf = (node: HTMLElement) => {
  const height = inlineHeight(node) || CONTAINER.fillHostHeight;
  return { width: CONTAINER.width, height, top: 0, left: 0, right: CONTAINER.width, bottom: height, toJSON: () => ({}) } as DOMRect;
};

beforeEach(() => {
  state.charts.length = 0;
  observed = [];
  state.deliver = () => {
    const snapshot = observed.slice();
    act(() => {
      for (const { callback, targets } of snapshot) {
        for (const target of targets) callback([{ target, contentRect: rectOf(target as HTMLElement) } as ResizeObserverEntry], {} as ResizeObserver);
      }
    });
  };
  vi.stubGlobal('ResizeObserver', class {
    private entry = { callback: undefined as unknown as ResizeObserverCallback, targets: new Set<Element>() };
    constructor(callback: ResizeObserverCallback) { this.entry.callback = callback; observed.push(this.entry); }
    observe(target: Element) { this.entry.targets.add(target); }
    unobserve(target: Element) { this.entry.targets.delete(target); }
    disconnect() { observed = observed.filter(item => item !== this.entry); }
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return CONTAINER.width; });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return inlineHeight(this) || CONTAINER.fillHostHeight; });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) { return rectOf(this); });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    // zrender also sizes text and off-screen layers through a 2d context: any method it calls is a no-op.
    const context: Record<string, unknown> = { canvas: this, measureText: (text: string) => ({ width: text.length * 7 }) };
    return new Proxy(context, {
      get: (target, key: string) => (key in target ? target[key] : () => context),
      set: (target, key: string, value) => { target[key] = value; return true; },
    }) as never;
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** Lets the engine's animation frames and the ResizeObserver's first delivery run. */
async function settle() {
  for (let frame = 0; frame < 3; frame++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
    state.deliver();
  }
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
}

const CATEGORIES = ['EQ1', 'EQ2', 'EQ3', 'EQ4'];
const line: ChartSeries = { id: 'cycle', name: 'Cycle', color: 'chart-blue', kind: 'line', points: CATEGORIES.map((_, i) => [`2026-01-0${i + 1}T00:00:00`, (i + 1) * 10] as [string, number]) };
const bars: ChartSeries = { ...line, kind: 'bar', points: CATEGORIES.map((x, i) => [x, (i + 1) * 10] as [string, number]) };
const panel = (chart: React.ReactElement) => <I18nProvider><InWorkspacePanelProvider value>{chart}</InWorkspacePanelProvider></I18nProvider>;
const frame = (series: ChartSeries, extra: Record<string, unknown> = {}) => panel(
  <AnalysisChartFrame chartId="open" title="Open" unit="s" xType="time" series={[series]} size="fill" {...extra} />,
);
const analysis = (spec: ChartSpec) => panel(<AnalysisChart chartId="open" title="Open" unit="s" size="fill" spec={spec} />);

// The very first chart of the file waits for the engine chunk; every later one mounts the engine in its own first commit.
const CHARTS: Record<string, { first: React.ReactElement; second: React.ReactElement }> = {
  trend: {
    first: frame(line),
    second: frame(line),
  },
  bars: {
    first: frame(bars, { xType: 'category', orientation: 'horizontal', horizontal: { rowPitch: 28, rowGroups: { header: 'Equipment', byCategory: new Map(CATEGORIES.map(id => [id, { group: id, label: 'Module 1' }])) } } }),
    second: frame(bars, { xType: 'category', orientation: 'horizontal', horizontal: { rowPitch: 28, rowGroups: { header: 'Equipment', byCategory: new Map(CATEGORIES.map(id => [id, { group: id, label: 'Module 1' }])) } } }),
  },
  histogram: {
    first: analysis({ kind: 'histogram', xLabel: 'Duration', xUnit: 's', bins: [{ start: 0, end: 1, count: 3 }, { start: 1, end: 2, count: 7 }] }),
    second: analysis({ kind: 'histogram', xLabel: 'Duration', xUnit: 's', bins: [{ start: 0, end: 1, count: 3 }, { start: 1, end: 2, count: 7 }] }),
  },
  heatmap: {
    first: analysis({ kind: 'heatmap', xLabels: ['x1', 'x2'], yLabels: ['y1', 'y2'], cells: [{ x: 'x1', y: 'y1', value: 3 }, { x: 'x2', y: 'y2', value: 5 }] }),
    second: analysis({ kind: 'heatmap', xLabels: ['x1', 'x2'], yLabels: ['y1', 'y2'], cells: [{ x: 'x1', y: 'y1', value: 3 }, { x: 'x2', y: 'y2', value: 5 }] }),
  },
  scatter: {
    first: analysis({ kind: 'scatter', points: [{ id: 'p1', x: 1, y: 2 }, { id: 'p2', x: 2, y: 3 }], xUnit: 's', xLabel: 'X', yLabel: 'Y' }),
    second: analysis({ kind: 'scatter', points: [{ id: 'p1', x: 1, y: 2 }, { id: 'p2', x: 2, y: 3 }], xUnit: 's', xLabel: 'X', yLabel: 'Y' }),
  },
};

describe('a chart paints its plot once when it opens in a stable container (#4426)', () => {
  it.each(Object.keys(CHARTS))('%s', async kind => {
    const charts: { paints: { width: number; height: number }[]; at: { width: number; height: number } }[] = [];
    for (const mount of ['first', 'second'] as const) {
      const before = state.charts.length;
      render(CHARTS[kind]![mount]);
      await act(() => vi.dynamicImportSettled());
      await settle();
      const opened = state.charts.slice(before);
      expect(opened).toHaveLength(1);
      charts.push({ paints: opened[0]!.paints, at: { width: opened[0]!.chart.getWidth(), height: opened[0]!.chart.getHeight() } });
      cleanup();
    }
    // Horizontal rows size the plot by their count; every other chart fills its host.
    const height = kind === 'bars' ? ROWS_HEIGHT : CONTAINER.fillHostHeight;
    for (const opened of charts) {
      expect(opened.paints).toEqual([{ width: CONTAINER.width, height }]);
      expect(opened.at).toEqual({ width: CONTAINER.width, height });
    }
  }, 30_000);
});
