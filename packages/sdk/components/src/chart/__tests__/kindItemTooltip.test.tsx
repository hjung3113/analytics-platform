import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { BarChart, BoxplotChart, CustomChart, LineChart, PieChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { createSourceFile, forEachChild, isStringLiteralLike, ScriptTarget, type Node } from 'typescript';
import { AnalysisChart, type ChartSpec, type DonutSpec, type HistogramSpec, type ScatterSpec, type TopNBarSpec } from '../AnalysisChart';
import type { HeatmapSpec } from '../heatmapOption';
import { DeclaredQueryPanelContext } from '../../workspace/panelContext';
import { baselineInput } from '../__fixtures__/baselineInput';
import { buildChartOption, resolveChartPalette } from '../buildChartOption';
import type { ChartSeries } from '../AnalysisChartFrame';
import { EChart } from '../EChart';

echarts.use([BarChart, BoxplotChart, CustomChart, LineChart, PieChart, ScatterChart, BrushComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent, SVGRenderer]);

// Load the renderer with the test file so chart mount does not pay for the cold import.
await import('../EChartImpl');

// ECharts registers no pointer listeners in a Node process (zrender `env.node`); as in `chartTooltipConfine.test.tsx`, the flag is off
// while a chart is mounted so the hover reaches the tooltip.
const require = createRequire(import.meta.url);
const env = (await import(pathToFileURL(require.resolve('zrender/lib/core/env.js', { paths: [require.resolve('echarts')] })).href)).default as { node: boolean };

const CHART_WIDTH = 320;
const CHART_HEIGHT = 240;
/** A one-line tooltip wider than the chart: «3–4 s · 개수: 100 · 90.9% · ■ <long status>» at 14px. */
const LONG_TOOLTIP_WIDTH = 1100;
const MARKUP = '<img src=x onerror=1>';
const LONG_STATUS = '한계 초과 구간입니다. 장비 점검 후 재측정이 필요합니다. 한계 초과 구간입니다. 장비 점검 후 재측정이 필요합니다.';

type ChartLike = {
  convertToPixel: (finder: string, value: number[]) => number[];
  getWidth: () => number;
  getZr: () => { handler: { dispatch: (name: string, event: object) => void }; findHover: (x: number, y: number) => { target?: unknown } };
  dispose: () => void;
};
type TooltipOption = { renderMode: string; formatter: (p: { seriesIndex: number; dataIndex: number }) => string };

const state = vi.hoisted(() => ({ charts: [] as ChartLike[], options: [] as { tooltip?: TooltipOption }[], roots: [] as (HTMLElement | null)[] }));

vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: vi.fn((el: HTMLElement | null, theme?: string | object | null, opts?: { width?: number; height?: number }) => {
      const instance = actual.init(el, theme, { renderer: 'svg', width: opts?.width ?? CHART_WIDTH, height: opts?.height ?? CHART_HEIGHT });
      const origSetOption = instance.setOption.bind(instance);
      instance.setOption = ((option: Parameters<typeof origSetOption>[0], setOpts?: Parameters<typeof origSetOption>[1]) => {
        state.options.push(option as { tooltip?: TooltipOption });
        return origSetOption(option, setOpts);
      }) as typeof instance.setOption;
      state.charts.push(instance as unknown as ChartLike);
      state.roots.push(el);
      return instance;
    }),
  };
});

const histogramWith = (statusLabel: string): HistogramSpec => ({ kind: 'histogram', xLabel: 'Duration', xUnit: 's', bins: [{ start: 3, end: 4, count: 100 }, { start: 6, end: 7, count: 10 }],
  binStatus: bin => bin.start === 3 ? { tone: 'danger', label: statusLabel } : undefined });
const topNBarWith = (label: string): TopNBarSpec => ({ kind: 'topNBar', expanded: true, items: [{ id: 'a', label, value: 3, colorToken: 'chart-blue' }] });
const categoryScatter: ScatterSpec = {
  kind: 'scatter', xLabel: '모듈', xUnit: 'unused', yLabel: '소요 시간',
  groups: [{ id: 'g', label: 'G' }],
  points: [{ id: 'p1', category: 'c1', x: null, y: 4, group: 'g' }, { id: 'p2', category: 'c2', x: null, y: 6, group: 'g' }],
  xCategories: { order: ['c1', 'c2'], jitter: 0, groups: { header: '설비', byCategory: new Map([['c1', { group: 'EQ-0103', label: 'PM1' }], ['c2', { group: 'EQ-0104', label: 'PM1' }]]) } },
};
const heatmap: HeatmapSpec = { kind: 'heatmap', xLabels: ['A'], yLabels: ['Row'], categories: [{ id: 'c', label: { ko: 'Cat', en: 'Cat' }, tone: 'neutral' }],
  cells: [{ x: 'A', y: 'Row', value: 15, category: 'c', status: { tone: 'warning', label: 'Warn', reason: 'why' } }] };
const donut: DonutSpec = { kind: 'donut', slices: [{ id: 'a', label: 'Alpha', value: 30 }, { id: 'b', label: 'Beta', value: 70 }] };

const declared = (spec: ChartSpec) => (
  <I18nProvider>
    <DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}>
      <AnalysisChart chartId="kind-tooltip" title="Chart" unit="s" spec={spec} />
    </DeclaredQueryPanelContext.Provider>
  </I18nProvider>
);

/** The host beside the plot that ECharts appends the tooltip to (#3498): the plot's next sibling inside the chart box. */
const tooltipHostOf = (plot: HTMLElement) => plot.nextElementSibling as HTMLElement | null;
/** The tooltip ECharts appends to the chart's host; a hidden one keeps its last text, so it reads as none. */
const tooltipOf = (plot: HTMLElement) => {
  const tip = tooltipHostOf(plot)?.lastElementChild as HTMLElement | null;
  return !tip || tip.style.visibility === 'hidden' || tip.style.display === 'none' ? null : tip;
};
/** The tooltip box's left edge in chart px: ECharts moves the box with a transform (or `left` where a browser lacks transforms). */
const boxLeft = (tip: HTMLElement) => {
  const moved = /translate(?:3d)?\((-?[\d.]+)px/.exec(`${tip.style.transform} ${tip.style.getPropertyValue('-webkit-transform') ?? ''}`);
  return moved ? Number(moved[1]) : parseFloat(tip.style.left);
};
/** jsdom has no layout: the tooltip's `offsetWidth` is its natural one-line width, or the chart's width when the element carries the wrap rule. */
function layoutTooltips(width: number) {
  const natural = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!.get!;
  return vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    // The tooltip is the absolutely positioned child of the chart's tooltip host, the plot's sibling.
    if (this.style.position !== 'absolute' || !state.roots.some(plot => tooltipHostOf(plot!) === this.parentElement)) return natural.call(this);
    const wraps = this.style.whiteSpace === 'normal' && this.style.maxWidth === '100%';
    return wraps ? Math.min(width, CHART_WIDTH) : width;
  });
}

let prevNode = env.node;

beforeEach(() => {
  prevNode = env.node;
  env.node = false;
  state.charts = [];
  state.options = [];
  state.roots = [];
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  env.node = prevNode;
  vi.restoreAllMocks();
});

const mount = async (spec: ChartSpec) => {
  render(declared(spec));
  await act(() => vi.dynamicImportSettled());
  const plot = screen.getByRole('img', { name: /^Chart/ });
  await waitFor(() => expect(state.options.length).toBeGreaterThan(0));
  return { plot, chart: state.charts[0]!, tooltip: state.options.at(-1)!.tooltip! };
};
/** Hovers the plot at a data point once the chart draws a hoverable mark there (the entry animation starts marks at scale 0). */
const hoverAt = async (chart: ChartLike, value: readonly [number, number]) => {
  let point: number[] = [];
  await waitFor(() => { point = chart.convertToPixel('grid', [...value]); expect(Number.isFinite(point[0])).toBe(true); });
  const [x, y] = point as [number, number];
  await waitFor(() => expect(chart.getZr().findHover(x, y).target).toBeDefined());
  act(() => { chart.getZr().handler.dispatch('mousemove', { zrX: x, zrY: y, offsetX: x, offsetY: y }); });
};
/** A Chart Frame option as `AnalysisChartFrame` hands it to `EChart`, mounted the same way; `hover` points at its category axis. */
const mountFrame = async () => {
  const categories = ['c1', 'c2', 'c3'];
  const displayed: ChartSeries[] = [{ id: 'a', name: 'A very long series name', color: 'chart-blue', kind: 'bar', points: categories.map(x => [x, 3] as [string, number]) }];
  const input = baselineInput({ displayed, categories });
  const option = buildChartOption({ ...input, palette: resolveChartPalette(input.displayed) }) as { grid: { left: number } };
  render(<I18nProvider><EChart option={option} ariaLabel="Frame chart" /></I18nProvider>);
  await act(() => vi.dynamicImportSettled());
  const plot = screen.getByRole('img', { name: 'Frame chart' });
  await waitFor(() => expect(state.options.length).toBeGreaterThan(0));
  const chart = state.charts[0]!;
  const point = [option.grid.left + 8, 80];
  return {
    plot, chart,
    hover: async () => { act(() => { chart.getZr().handler.dispatch('mousemove', { zrX: point[0], zrY: point[1], offsetX: point[0], offsetY: point[1] }); }); },
  };
};
/** A kind chart mounted through `AnalysisChart`, with `hover` at a data point in grid units. */
const mountKind = async (spec: ChartSpec, value: readonly [number, number]) => {
  const { plot, chart } = await mount(spec);
  return { plot, chart, hover: () => hoverAt(chart, value) };
};

describe('a chart kind declares its tooltip line and the SDK renders it as the shared HTML tooltip (#3498)', () => {
  it.each([
    { kind: 'histogram', spec: histogramWith(LONG_STATUS) as ChartSpec, point: [3.5, 50] as const, line: `3–4 s · 개수: 100 · 90.9% · ■ ${LONG_STATUS}` },
    { kind: 'top-N bar', spec: topNBarWith(LONG_STATUS) as ChartSpec, point: [1.5, 0] as const, line: `${LONG_STATUS} · 3 s` },
  ])('$kind: a tooltip wider than the chart is an HTML box that carries the wrap rule and stays inside the chart', async ({ spec, point, line }) => {
    layoutTooltips(LONG_TOOLTIP_WIDTH);
    const { plot, chart } = await mount(spec);
    await hoverAt(chart, point);
    const tip = tooltipOf(plot);
    expect(tip, 'an HTML tooltip element').not.toBeNull();
    expect(tip!.textContent).toBe(line);
    expect(tip!.style.whiteSpace).toBe('normal');
    expect(tip!.style.maxWidth).toBe('100%');
    expect(tip!.style.boxSizing).toBe('border-box');
    const left = boxLeft(tip!);
    expect(left).toBeGreaterThanOrEqual(0);
    expect(left + tip!.offsetWidth).toBeLessThanOrEqual(chart.getWidth());
  });

  it.each([
    { kind: 'histogram', spec: histogramWith(LONG_STATUS) as ChartSpec, item: { seriesIndex: 0, dataIndex: 0 }, line: `3–4 s · 개수: 100 · 90.9% · ■ ${LONG_STATUS}` },
    { kind: 'scatter', spec: { kind: 'scatter', xLabel: 'X', xUnit: 's', yLabel: 'Y', points: [{ id: 'a', label: 'Point A', x: 1, y: 2, group: 'A' }] } as ChartSpec, item: { seriesIndex: 0, dataIndex: 0 }, line: 'Point A · A: X 1 s · Y 2 s' },
    { kind: 'category scatter', spec: categoryScatter as ChartSpec, item: { seriesIndex: 0, dataIndex: 0 }, line: 'ID: p1 · 이름: p1 · 그룹: G · 설비: EQ-0103 · 모듈: PM1 · 소요 시간 (s): 4 s' },
    { kind: 'box plot', spec: { kind: 'boxPlot', whisker: 'tukey', groups: [{ id: 'a', label: 'Group A', stats: { min: 1, q1: 2, median: 3, q3: 4, max: 5, outliers: [9], n: 12 } }] } as ChartSpec, item: { seriesIndex: 0, dataIndex: 0 }, line: '그룹: Group A · Min: 1 s · Q1: 2 s · 중앙값: 3 s · Q3: 4 s · Max: 5 s · n: 12 · 이상치: 9 s' },
    { kind: 'pareto', spec: { kind: 'pareto', items: [{ id: 'a', label: 'A', value: 3 }, { id: 'b', label: 'B', value: 1 }] } as ChartSpec, item: { seriesIndex: 0, dataIndex: 0 }, line: 'A · 3 s · 75%' },
    { kind: 'heatmap', spec: heatmap as ChartSpec, item: { seriesIndex: 0, dataIndex: 0 }, line: 'A · Row: 15 s · Cat · ◆ Warn · why' },
    { kind: 'donut', spec: donut as ChartSpec, item: { seriesIndex: 0, dataIndex: 0 }, line: 'Alpha: 30 s · 30%' },
    { kind: 'top-N bar', spec: topNBarWith(LONG_STATUS) as ChartSpec, item: { seriesIndex: 0, dataIndex: 0 }, line: `${LONG_STATUS} · 3 s` },
  ])("$kind: the tooltip is HTML mode with the fit rule and its text is main's line", async ({ spec, item, line }) => {
    const { tooltip } = await mount(spec);
    expect(tooltip.formatter(item)).toBe(line);
    expect(tooltip.renderMode).toBe('html');
    expect(tooltip).toEqual(expect.objectContaining({ confine: true, extraCssText: 'box-sizing:border-box;max-width:100%;white-space:normal;overflow-wrap:anywhere' }));
  });

  it.each([
    { kind: 'histogram', spec: histogramWith(MARKUP) as ChartSpec, point: [3.5, 50] as const, line: `3–4 s · 개수: 100 · 90.9% · ■ ${MARKUP}` },
    { kind: 'top-N bar', spec: topNBarWith(MARKUP) as ChartSpec, point: [1.5, 0] as const, line: `${MARKUP} · 3 s` },
  ])('$kind: markup in a label stays text', async ({ spec, point, line }) => {
    const { plot, chart, tooltip } = await mount(spec);
    const text = tooltip.formatter({ seriesIndex: 0, dataIndex: 0 });
    expect(text).toContain('&lt;img');
    expect(text).not.toContain('<img');
    await hoverAt(chart, point);
    const tip = tooltipOf(plot)!;
    expect(tip.querySelector('img')).toBeNull();
    expect(tip.textContent).toBe(line);
  });
});

describe('no chart tooltip in the chart folder is richText (#3498)', () => {
  // Vitest exposes the source directory even when the runner starts outside the package.
  const CHART_DIR = resolve(import.meta.dirname, '..');
  /** `.ts`/`.tsx` files under `src/chart`, its tests excluded. */
  const chartSources = () => readdirSync(CHART_DIR, { recursive: true, encoding: 'utf8' })
    .filter(path => /\.tsx?$/.test(path) && !path.split(sep).includes('__tests__'))
    .map(path => join(CHART_DIR, path));

  it('rejects richText string literals in chart source, including constant values', () => {
    const richText = (node: Node): true | undefined => {
      if (isStringLiteralLike(node) && node.text === 'richText') return true;
      return forEachChild(node, richText);
    };
    const offenders = chartSources().filter(path => richText(createSourceFile(path, readFileSync(path, 'utf8'), ScriptTarget.Latest)));
    expect(offenders).toEqual([]);
  });
});

describe('the tooltip is drawn beside the named plot, never inside it: assistive technology does not read a `role="img"` subtree (#3498)', () => {
  it.each([
    { kind: 'histogram', mount: () => mountKind(histogramWith('Over') as ChartSpec, [3.5, 50]), text: '3–4 s · 개수: 100 · 90.9% · ■ Over' },
    { kind: 'top-N bar', mount: () => mountKind(topNBarWith('Over') as ChartSpec, [1.5, 0]), text: 'Over · 3 s' },
    { kind: 'Chart Frame axis tooltip', mount: mountFrame, text: 'A very long series name' },
  ])('$kind: after a hover the tooltip is inside the chart box and outside the `role="img"` element', async ({ mount: mountChart, text }) => {
    const { plot, hover } = await mountChart();
    const box = plot.parentElement!;
    await hover();
    await waitFor(() => expect([...box.querySelectorAll('div')].some(node => (node.textContent ?? '').includes(text))).toBe(true));
    // Every element of the chart box that shows the text (the tooltip, and its parent) is outside the image subtree.
    const shown = [...box.querySelectorAll('div')].filter(node => (node.textContent ?? '').includes(text));
    expect(shown.every(node => node.closest('[role="img"]') === null)).toBe(true);
  });
});

describe('a box plot group label without a value adds no `Group:` segment (#3498)', () => {
  const stats = { min: 1, q1: 2, median: 3, q3: 4, max: 5, outliers: [9], n: 12 };
  const statistics = 'Min: 1 s · Q1: 2 s · 중앙값: 3 s · Q3: 4 s · Max: 5 s · n: 12 · 이상치: 9 s';
  const spec: ChartSpec = { kind: 'boxPlot', whisker: 'tukey', groups: [
    { id: 'empty', label: '', stats }, { id: 'blank', label: ' \t', stats }, { id: 'named', label: 'Group C', stats },
    { id: 'unknown', label: 'Group D', stats: null }, { id: 'none', label: 'Group E', stats: { ...stats, outliers: [] } },
  ] };

  it.each([
    { item: { seriesIndex: 0, dataIndex: 0 }, where: 'empty label, box', line: statistics },
    { item: { seriesIndex: 1, dataIndex: 0 }, where: 'empty label, outlier', line: statistics },
    { item: { seriesIndex: 2, dataIndex: 0 }, where: 'empty label, median', line: statistics },
    { item: { seriesIndex: 0, dataIndex: 1 }, where: 'whitespace label', line: statistics },
    { item: { seriesIndex: 0, dataIndex: 2 }, where: 'named label', line: `그룹: Group C · ${statistics}` },
    { item: { seriesIndex: 0, dataIndex: 3 }, where: 'label with Unknown statistics', line: '그룹: Group D · Min: 미확인 · Q1: 미확인 · 중앙값: 미확인 · Q3: 미확인 · Max: 미확인 · n: 미확인 · 이상치: 미확인' },
    { item: { seriesIndex: 0, dataIndex: 4 }, where: 'label with None outliers', line: '그룹: Group E · Min: 1 s · Q1: 2 s · 중앙값: 3 s · Q3: 4 s · Max: 5 s · n: 12 · 이상치: 없음' },
  ])('$where: $line', async ({ item, line }) => {
    const { tooltip } = await mount(spec);
    expect(tooltip.formatter(item)).toBe(line);
  });
});
