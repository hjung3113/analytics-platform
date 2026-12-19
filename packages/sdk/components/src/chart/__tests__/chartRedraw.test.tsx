import { act, cleanup, render } from '@testing-library/react';
import type { ECharts } from 'echarts/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, useI18n } from '@ap/kernel';
import { AnalysisChart, type ChartSpec } from '../AnalysisChart';
import { AnalysisChartFrame, type ChartSeries } from '../AnalysisChartFrame';
import { EChart } from '../EChart';
import { InWorkspacePanelProvider } from '../../workspace/panelContext';

// #4426 fix round 1: a re-render that changes nothing drawn does not paint, whatever rebuilt the option. Same harness as
// `chartOpenDraw.test.tsx` (SVG painter, stubbed 900×480 container).

/** The editor's annotation list, replaced on demand as a query answer replaces it. */
const notes = vi.hoisted(() => ({ annotations: [] as unknown[] }));
vi.mock('../useAnnotationEditor', async importOriginal => {
  const actual = await importOriginal<typeof import('../useAnnotationEditor')>();
  return {
    ...actual,
    useAnnotationEditor: () => ({ ...actual.useNoAnnotationEditor(), annotations: notes.annotations }),
  };
});

type TooltipModel = { getComponent: (name: string, index: number) => { get: (key: string) => unknown } };
const state = vi.hoisted(() => ({
  charts: [] as { chart: ECharts; paints: { width: number; height: number }[] }[],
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
let observed: { callback: ResizeObserverCallback; targets: Set<Element> }[] = [];
/** The height the layout reports, in px: the test moves it to change the container after the open. */
let layoutHeight = CONTAINER.fillHostHeight;
/** Computed-style heights read while attaching, in px: a fraction off from what the observer reports later (the case F2 names). */
let attachHeights: number[] = [];

const inlineHeight = (node: HTMLElement) => {
  for (let el: HTMLElement | null = node; el; el = el.parentElement) {
    const height = Number.parseFloat(el.style.height);
    if (height) return height;
  }
  return 0;
};
const rectOf = (node: HTMLElement) => {
  const height = inlineHeight(node) || layoutHeight;
  return { width: CONTAINER.width, height, top: 0, left: 0, right: CONTAINER.width, bottom: height, toJSON: () => ({}) } as DOMRect;
};

beforeEach(() => {
  state.charts.length = 0;
  observed = [];
  layoutHeight = CONTAINER.fillHostHeight;
  attachHeights = [];
  notes.annotations = [];
  vi.stubGlobal('ResizeObserver', class {
    private entry = { callback: undefined as unknown as ResizeObserverCallback, targets: new Set<Element>() };
    constructor(callback: ResizeObserverCallback) { this.entry.callback = callback; observed.push(this.entry); }
    observe(target: Element) { this.entry.targets.add(target); }
    unobserve(target: Element) { this.entry.targets.delete(target); }
    disconnect() { observed = observed.filter(item => item !== this.entry); }
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return CONTAINER.width; });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return inlineHeight(this) || layoutHeight; });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) { return rectOf(this); });
  const getComputedStyle = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((node: Element, pseudo?: string | null) => {
    const style =     getComputedStyle(node, pseudo ?? undefined);
    const next = attachHeights.shift();
    return next === undefined ? style : new Proxy(style, { get: (target, key) => (key === 'height' ? `${next}px` : target[key as keyof CSSStyleDeclaration]) });
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    const context: Record<string, unknown> = { canvas: this, measureText: (text: string) => ({ width: text.length * 7 }) };
    return new Proxy(context, {
      get: (target, key: string) => (key in target ? target[key] : () => context),
      set: (target, key: string, value) => { target[key] = value; return true; },
    }) as never;
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** Delivers the observers' current box, as a frame after each size change does. */
const deliver = () => act(() => {
  for (const { callback, targets } of observed.slice()) {
    for (const target of targets) callback([{ target, contentRect: rectOf(target as HTMLElement) } as ResizeObserverEntry], {} as ResizeObserver);
  }
});
async function settle() {
  for (let frame = 0; frame < 3; frame++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
    deliver();
  }
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
}

const CATEGORIES = ['EQ1', 'EQ2', 'EQ3', 'EQ4'];
const series = (): ChartSeries => ({ id: 'cycle', name: 'Cycle', color: 'chart-blue', kind: 'line', points: CATEGORIES.map((_, i) => [`2026-01-0${i + 1}T00:00:00`, (i + 1) * 10] as [string, number]) });
const heatmap = (): ChartSpec => ({ kind: 'heatmap', xLabels: ['x1', 'x2'], yLabels: ['y1', 'y2'], cells: [{ x: 'x1', y: 'y1', value: 3 }, { x: 'x2', y: 'y2', value: 5 }] });
/** `extra`: a sibling that shares the chart's providers (the language switch). */
const panel = (chart: React.ReactElement, extra?: React.ReactNode) => <I18nProvider><InWorkspacePanelProvider value>{chart}{extra}</InWorkspacePanelProvider></I18nProvider>;
const frame = (unit = 's', extra?: React.ReactNode) => panel(<AnalysisChartFrame chartId="open" title="Open" unit={unit} xType="time" series={[series()]} size="fill" />, extra);
// A histogram names its unit on the axis; a heatmap keeps the unit in its tooltip only.
const analysis = (unit = 's', extra?: React.ReactNode) => panel(<AnalysisChart chartId="open" title="Open" unit={unit} size="fill" spec={{ kind: 'histogram', xLabel: 'Duration', xUnit: unit, bins: [{ start: 0, end: 1, count: 3 }] }} />, extra);
type ChartCase = { open: (unit?: string, extra?: React.ReactNode) => React.ReactElement };
type ChartName = 'AnalysisChartFrame' | 'AnalysisChart';
const CHARTS: Record<ChartName, ChartCase> = {
  AnalysisChartFrame: { open: frame },
  AnalysisChart: { open: analysis },
};
const CHART_NAMES = Object.keys(CHARTS) as ChartName[];
/** Opens one chart and settles it: one engine, and its paint log. */
async function open(element: React.ReactElement) {
  const view = render(element);
  await act(() => vi.dynamicImportSettled());
  await settle();
  const [engine] = state.charts;
  expect(state.charts).toHaveLength(1);
  return { view, paints: engine!.paints };
}
function LangButton() {
  const { setLang } = useI18n();
  return <button onClick={() => setLang('en')}>en</button>;
}
/** The engine keeps its tooltip formatter on the tooltip model; a hover calls it from there. */
function tooltipFormatter(chart: ECharts): (params: unknown) => string {
  const model = (chart as unknown as { getModel: () => TooltipModel }).getModel();
  return model.getComponent('tooltip', 0).get('formatter') as (params: unknown) => string;
}

describe('a chart does not paint again when nothing drawn changed (#4426)', () => {
  it('an annotation answer with nothing to draw keeps the first paint (AnalysisChartFrame)', async () => {
    const { view, paints } = await open(frame());
    expect(paints).toHaveLength(1);
    notes.annotations = [];
    await act(async () => { view.rerender(frame()); });
    await settle();
    expect(paints).toHaveLength(1);
  }, 30_000);

  it('a fill height the observer reports a fraction off from the attach read keeps the first paint, and a later height change is followed', async () => {
    attachHeights = [CONTAINER.fillHostHeight - 0.4];
    const { paints } = await open(analysis());
    expect(paints).toEqual([{ width: CONTAINER.width, height: CONTAINER.fillHostHeight }]);
    layoutHeight = CONTAINER.fillHostHeight - 60;
    deliver();
    await settle();
    expect(paints).toEqual([{ width: CONTAINER.width, height: CONTAINER.fillHostHeight }, { width: CONTAINER.width, height: CONTAINER.fillHostHeight - 60 }]);
  }, 30_000);

  it.each(CHART_NAMES)('%s: a parent re-render with an equal inline series or spec paints nothing', async name => {
    const { view, paints } = await open(CHARTS[name]!.open());
    expect(paints).toHaveLength(1);
    await act(async () => { view.rerender(CHARTS[name]!.open()); });
    await settle();
    expect(paints).toHaveLength(1);
  }, 30_000);

  it.each(CHART_NAMES)('%s: a changed unit repaints, and so does a changed language', async name => {
    const { view, paints } = await open(CHARTS[name]!.open());
    expect(paints).toHaveLength(1);
    await act(async () => { view.rerender(CHARTS[name]!.open('ms')); });
    await settle();
    // The Frame's update also takes its held continuity frame: one more paint than the repaint itself.
    expect(paints.length).toBeGreaterThanOrEqual(2);
    const afterUnit = paints.length;
    await act(async () => { view.rerender(CHARTS[name]!.open('ms', <LangButton />)); });
    await settle();
    expect(paints).toHaveLength(afterUnit);
    await act(async () => { view.getByRole('button', { name: 'en' }).click(); });
    await settle();
    if (name === 'AnalysisChart') expect(paints.length).toBeGreaterThan(afterUnit);
    // This Frame draws no translated text (its translated strings are tooltip text, read at the hover): the language switch paints nothing.
    else expect(paints).toHaveLength(afterUnit);
  }, 30_000);

  it('a changed tooltip callback paints nothing and the next hover uses it', async () => {
    const first = vi.fn(() => 'first');
    const second = vi.fn(() => 'second');
    const option = (formatter: () => string) => ({ tooltip: { formatter }, xAxis: { type: 'category', data: ['a', 'b'] }, yAxis: {}, series: [{ type: 'bar', data: [1, 2] }] });
    const { view, paints } = await open(panel(<EChart option={option(first)} height={480} ariaLabel="plot" />));
    expect(paints).toHaveLength(1);
    await act(async () => { view.rerender(panel(<EChart option={option(second)} height={480} ariaLabel="plot" />)); });
    await settle();
    expect(paints).toHaveLength(1);
    expect(tooltipFormatter(state.charts[0]!.chart)({})).toBe('second');
    expect(first).not.toHaveBeenCalled();
  }, 30_000);
});
