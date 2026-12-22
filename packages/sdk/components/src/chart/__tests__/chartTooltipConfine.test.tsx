import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import * as echarts from 'echarts/core';
import { BarChart, CustomChart, LineChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { AnalysisChart, type ChartSpec, type ScatterSpec } from '../AnalysisChart';
import type { ChartSeries } from '../AnalysisChartFrame';
import { DeclaredQueryPanelContext } from '../../workspace/panelContext';
import { buildChartOption, resolveChartPalette } from '../buildChartOption';
import { baselineInput } from '../__fixtures__/baselineInput';
import { CHART_ECHARTS_THEME } from '../chartMarks';

echarts.use([LineChart, BarChart, CustomChart, ScatterChart, BrushComponent, DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent, SVGRenderer]);

// Load the renderer with the test file so chart mount does not pay for the cold import.
await import('../EChartImpl');

// ECharts registers no pointer listeners in a Node process (zrender `env.node`). These charts prove the tooltip pipeline, so they run as
// browser ones: the flag is off while a chart is mounted and back afterwards. `zrender` is ECharts' dependency and not this package's, so a
// static import cannot resolve it: the module ECharts itself loads is imported at runtime through ECharts.
const require = createRequire(import.meta.url);
const env = (await import(pathToFileURL(require.resolve('zrender/lib/core/env.js', { paths: [require.resolve('echarts')] })).href)).default as { node: boolean };

/** A panel narrower than the long tooltip of #3496 (measured ≈ 680–1125 px) but wider than a short one. */
const CHART_WIDTH = 320;
const CHART_HEIGHT = 240;
/** The one-line width of a tooltip such as «ID: p1 · 이름: p1 · 그룹: G · 설비: … · 소요 시간 (s): 4 s · HTM 하한: … · HTM 상한: …» at 14px. */
const LONG_TOOLTIP_WIDTH = 681;
const SHORT_TOOLTIP_WIDTH = 120;
/** ECharts' gap between the pointer and an item tooltip (`TooltipView` `refixTooltipPosition`). */
const POINTER_GAP = 20;
const FIT = { confine: true, extraCssText: 'box-sizing:border-box;max-width:100%;white-space:normal;overflow-wrap:anywhere' };

type ChartLike = {
  setOption: (option: object, opts?: unknown) => void;
  convertToPixel: (finder: string, value: number[]) => number[];
  getWidth: () => number;
  getZr: () => { handler: { dispatch: (name: string, event: object) => void }; findHover: (x: number, y: number) => { target?: unknown } };
  dispose: () => void;
};

const state = vi.hoisted(() => ({ charts: [] as ChartLike[], options: [] as object[], roots: [] as (HTMLElement | null)[] }));

vi.mock('echarts/core', async importOriginal => {
  const actual = await importOriginal<typeof import('echarts/core')>();
  return {
    ...actual,
    init: vi.fn((el: HTMLElement | null, theme?: string | object | null, opts?: { width?: number; height?: number }) => {
      const instance = actual.init(el, theme, { renderer: 'svg', width: opts?.width ?? CHART_WIDTH, height: opts?.height ?? CHART_HEIGHT });
      const origSetOption = instance.setOption.bind(instance);
      instance.setOption = ((option: Parameters<typeof origSetOption>[0], setOpts?: Parameters<typeof origSetOption>[1]) => {
        state.options.push(option as object);
        return origSetOption(option, setOpts);
      }) as typeof instance.setOption;
      state.charts.push(instance as unknown as ChartLike);
      state.roots.push(el);
      return instance;
    }),
  };
});

const scatter: ScatterSpec = {
  kind: 'scatter', xLabel: '모듈', xUnit: 'unused', yLabel: '소요 시간',
  groups: [{ id: 'g', label: 'G' }],
  points: [{ id: 'p1', category: 'c1', x: null, y: 4, group: 'g' }, { id: 'p2', category: 'c2', x: null, y: 6, group: 'g' }],
  xCategories: { order: ['c1', 'c2'], jitter: 0, groups: { header: '설비', byCategory: new Map([['c1', { group: 'EQ-0103', label: 'PM1' }], ['c2', { group: 'EQ-0104', label: 'PM1' }]]) } },
};
const SCATTER_TIP = 'ID: p1 · 이름: p1 · 그룹: G · 설비: EQ-0103 · 모듈: PM1 · 소요 시간 (s): 4 s';

const declared = (spec: ChartSpec) => (
  <I18nProvider>
    <DeclaredQueryPanelContext.Provider value={{ trust: null, lang: 'ko' }}>
      <AnalysisChart chartId="tooltip-fit" title="Chart" unit="s" spec={spec} />
    </DeclaredQueryPanelContext.Provider>
  </I18nProvider>
);

/** ECharts appends the tooltip to the render target supplied by each test. A hidden tooltip keeps its last text. */
const tooltipOf = (target: Element | null) => {
  const tip = target?.lastElementChild as HTMLElement | undefined;
  return !tip || tip.tagName.toLowerCase() === 'svg' || tip.style.visibility === 'hidden' || tip.style.display === 'none' ? null : tip;
};
/** The tooltip box's left edge in chart px: ECharts moves the box with a transform (or `left` where a browser lacks transforms). */
const boxLeft = (tip: HTMLElement) => {
  const moved = /translate(?:3d)?\((-?[\d.]+)px/.exec(`${tip.style.transform} ${tip.style.getPropertyValue('-webkit-transform') ?? ''}`);
  return moved ? Number(moved[1]) : parseFloat(tip.style.left);
};

/**
 * jsdom has no layout: every box measures 0. The tooltip's `offsetWidth` (what ECharts' positioning reads) stands in for it: its natural
 * one-line width, or the chart's width when the element carries the wrap rule ECharts gives it, as a browser lays that rule out.
 */
function layoutTooltips(width: number) {
  const natural = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!.get!;
  // zrender maps the viewport to the host using four hidden corner markers. Model equal bounds for both elements.
  const isMarker = ({ style }: HTMLElement) => style.position === 'absolute' && style.visibility === 'hidden' && style.width === '0px' && style.height === '0px';
  const left = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetLeft')!.get!;
  const top = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop')!.get!;
  const rect = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) {
    return isMarker(this) && this.style.right === '0px' ? CHART_WIDTH : left.call(this);
  });
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
    return isMarker(this) && this.style.bottom === '0px' ? CHART_HEIGHT : top.call(this);
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return isMarker(this) ? new DOMRect(this.offsetLeft, this.offsetTop) : rect.call(this);
  });
  return vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    // The raw ECharts test appends to the root. SDK charts supply the plot's sibling host.
    if (this.style.position !== 'absolute' || isMarker(this)
      || !state.roots.some(plot => plot && (plot === this.parentElement || plot.nextElementSibling === this.parentElement))) return natural.call(this);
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

const hover = (chart: ChartLike, [x, y]: readonly number[]) => {
  act(() => { chart.getZr().handler.dispatch('mousemove', { zrX: x, zrY: y, offsetX: x, offsetY: y }); });
};
const mountScatter = async () => {
  render(declared(scatter));
  await act(() => vi.dynamicImportSettled());
  const plot = screen.getByRole('img', { name: /^Chart/ });
  await waitFor(() => expect(state.options.length).toBeGreaterThan(0));
  const chart = state.charts[0]!;
  // The chart draws its points after its first commit (an entry animation starts them at scale 0); a point is hoverable once it is drawn.
  const pointOf = () => chart.convertToPixel('grid', [0, 4]);
  await waitFor(() => {
    const [x, y] = pointOf();
    expect(chart.getZr().findHover(x!, y!).target).toBeDefined();
  });
  const [x, y] = pointOf();
  return { plot, chart, point: [x!, y!] as const };
};
const frameOption = (itemTooltipText?: Parameters<typeof buildChartOption>[0]['itemTooltipText']) => {
  const categories = ['c1', 'c2', 'c3'];
  const displayed: ChartSeries[] = [{ id: 'a', name: 'A very long series name', color: 'chart-blue', kind: 'bar', points: categories.map(x => [x, 3] as [string, number]) }];
  const input = baselineInput({ displayed, categories });
  return buildChartOption({ ...input, palette: resolveChartPalette(input.displayed), ...(itemTooltipText ? { itemTooltipText } : {}) }) as { grid: { left: number }; tooltip: object };
};

describe('a long chart tooltip stays inside its chart and wraps to its width (#3496)', () => {
  it('category scatter: a one-line tooltip wider than the chart opens with both edges inside the chart', async () => {
    layoutTooltips(LONG_TOOLTIP_WIDTH);
    const { plot, chart, point } = await mountScatter();
    hover(chart, point);
    const tip = tooltipOf(plot.nextElementSibling);
    expect(tip?.textContent).toBe(SCATTER_TIP);
    const left = boxLeft(tip!);
    expect(left).toBeGreaterThanOrEqual(0);
    expect(left + tip!.offsetWidth).toBeLessThanOrEqual(chart.getWidth());
  });

  it('category scatter: the tooltip element carries the wrap rule, so a long line breaks at the chart width', async () => {
    layoutTooltips(LONG_TOOLTIP_WIDTH);
    const { plot, chart, point } = await mountScatter();
    hover(chart, point);
    const tip = tooltipOf(plot.nextElementSibling)!;
    expect(tip.style.whiteSpace).toBe('normal');
    expect(tip.style.maxWidth).toBe('100%');
    expect(tip.style.boxSizing).toBe('border-box');
    // The tooltip's containing block fills the same positioned chart box as the plot.
    expect(tip.parentElement).toHaveClass('absolute', 'inset-0');
    expect(plot.parentElement).toHaveClass('relative');
  });

  it('Chart Frame: an axis tooltip wider than the chart opens inside it and carries the wrap rule', () => {
    const option = frameOption();
    const root = document.createElement('div');
    document.body.appendChild(root);
    const chart = echarts.init(root, CHART_ECHARTS_THEME, { renderer: 'svg', width: CHART_WIDTH, height: CHART_HEIGHT }) as unknown as ChartLike;
    onTestFinished(() => { chart.dispose(); root.remove(); });
    chart.setOption({ ...option, animation: false });
    layoutTooltips(LONG_TOOLTIP_WIDTH);
    hover(chart, [option.grid.left + 8, 80]);
    const tip = tooltipOf(root);
    expect(tip?.textContent).toContain('A very long series name');
    const left = boxLeft(tip!);
    expect(left).toBeGreaterThanOrEqual(0);
    expect(left + tip!.offsetWidth).toBeLessThanOrEqual(chart.getWidth());
    expect(tip!.style.whiteSpace).toBe('normal');
    expect(tip!.style.maxWidth).toBe('100%');
  });

  it.each([
    { kind: 'heatmap cells', spec: { kind: 'heatmap', xLabels: ['A'], yLabels: ['Row'], cells: [{ x: 'A', y: 'Row', value: 15 }] } as ChartSpec },
    { kind: 'pareto', spec: { kind: 'pareto', items: [{ id: 'a', label: 'A', value: 3 }, { id: 'b', label: 'B', value: 1 }] } as ChartSpec },
    { kind: 'scatter', spec: { kind: 'scatter', xLabel: 'X', xUnit: 's', yLabel: 'Y', points: [{ id: 'a', x: 1, y: 2, group: 'A' }] } as ChartSpec },
    { kind: 'category scatter (HTML)', spec: scatter as ChartSpec },
    { kind: 'box plot', spec: { kind: 'boxPlot', whisker: 'tukey', groups: [{ id: 'a', label: 'Group A', stats: { min: 1, q1: 2, median: 3, q3: 4, max: 5, outliers: [9], n: 12 } }] } as ChartSpec },
    { kind: 'top-N bar', spec: { kind: 'topNBar', expanded: true, items: [{ id: 'a', label: 'A', value: 3, colorToken: 'chart-blue' }] } as ChartSpec },
    { kind: 'donut', spec: { kind: 'donut', slices: [{ id: 'a', label: 'A', value: 3 }] } as ChartSpec },
    { kind: 'histogram', spec: { kind: 'histogram', xUnit: 's', xLabel: 'Time', bins: [{ start: 0, end: 1, count: 2 }, { start: 1, end: 2, count: 3 }] } as ChartSpec },
    { kind: 'sankey', spec: { kind: 'sankey', items: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], paths: [{ steps: ['a', 'b'], value: 3 }] } as ChartSpec },
  ])('$kind: the resolved tooltip option confines and carries the wrap rule', async ({ spec }) => {
    render(declared(spec));
    await act(() => vi.dynamicImportSettled());
    await waitFor(() => expect(state.options.length).toBeGreaterThan(0));
    const tooltip = (state.options.at(-1) as { tooltip?: object }).tooltip;
    expect(tooltip).toEqual(expect.objectContaining(FIT));
  });

  it('Chart Frame axis and item tooltips: the resolved options confine and carry the wrap rule', () => {
    expect(frameOption().tooltip).toEqual(expect.objectContaining(FIT));
    expect(frameOption((seriesId, x) => ({ category: x, detail: `${seriesId} ${x}` })).tooltip).toEqual(expect.objectContaining(FIT));
  });
});

describe('a short chart tooltip is as on main', () => {
  it('opens a pointer gap to the right of the point, one line, with the same text', async () => {
    layoutTooltips(SHORT_TOOLTIP_WIDTH);
    const { plot, chart, point } = await mountScatter();
    hover(chart, point);
    const tip = tooltipOf(plot.nextElementSibling);
    expect(tip?.textContent).toBe(SCATTER_TIP);
    expect(boxLeft(tip!)).toBeCloseTo(point[0] + POINTER_GAP, 0);
    expect(tip!.offsetWidth).toBe(SHORT_TOOLTIP_WIDTH);
  });
});
