import * as echarts from 'echarts/core';
import { BarChart, CustomChart, LineChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { buildChartOption, resolveChartPalette } from '../buildChartOption';
import { baselineInput } from '../__fixtures__/baselineInput';
import { CHART_ECHARTS_THEME } from '../chartMarks';
import type { ChartSeries } from '../AnalysisChartFrame';
import { itemAt } from '../../itemAt';

echarts.use([LineChart, BarChart, CustomChart, ScatterChart, BrushComponent, DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent, SVGRenderer]);

// ECharts registers no pointer listeners in a Node process (zrender `env.node`). This test proves the tooltip pipeline, so its charts run as
// browser ones: the flag is off while a chart is mounted and back afterwards. `zrender` is ECharts' dependency, not this package's, so the
// module ECharts itself loads is imported at runtime through ECharts.
const require = createRequire(import.meta.url);
const env = (await import(pathToFileURL(require.resolve('zrender/lib/core/env.js', { paths: [require.resolve('echarts')] })).href)).default as { node: boolean };

/** The repro of #3470: an equipment column of 14-character names over short module rows, as HW Time draws them. */
const cells: [row: string, label: string][] = [['c1', 'PM1'], ['c2', 'PM2'], ['c3', 'PM1']];
const groups = { header: '설비', byCategory: new Map(cells.map(([row, label], n) => [row, { group: n < 2 ? 'MEM-PHOTO-0103' : 'MEM-PHOTO-0104', label }])) };
const categories = cells.map(cell => cell[0]);
const displayed: ChartSeries[] = [
  { id: 'a', name: 'A', color: 'chart-blue', kind: 'bar', points: categories.map(x => [x, 86400] as [string, number]) },
];
const totals = new Map([['c1', { value: 86400, partial: false, missing: [] }], ['c2', { value: 3600, partial: true, missing: ['A'] }], ['c3', { value: 3600, partial: false, missing: [] }]]);
type Input = Parameters<typeof buildChartOption>[0];
type Built = { grid: { left: number }; series: { type?: string; clip?: boolean }[] };
type Chart = {
  setOption: (option: object) => void; renderToSVGString: () => string; dispose: () => void;
  getZr: () => { handler: { dispatch: (name: string, event: object) => void } };
};
type DrawnText = { text: string; x: number; y: number };

const build = (extra: Pick<Input, 'chartWidth' | 'startAlign' | 'valueLabels' | 'totals' | 'valueFormat' | 'itemTooltipText' | 'rowGroups'> & Partial<Pick<Input, 'displayed' | 'categories' | 'rowPitch' | 'zoom'>>) => {
  const input = baselineInput({ displayed, categories, rowPitch: 28, activeCategory: null, markLines: [], ...extra });
  return buildChartOption({ ...input, palette: resolveChartPalette(input.displayed) }) as unknown as Built;
};
/** The 234px chart of the issue, with the right-hand room of the app's chart: both label columns are cut. */
const narrow = { chartWidth: 234, startAlign: true, valueLabels: 'both', totals, valueFormat: (v: number) => `${v / 3600} h`, rowGroups: groups } as const;
/** The item tooltip mode (`itemTooltipText` set) against the default axis mode. */
const itemTooltip: Input['itemTooltipText'] = (seriesId, x) => ({ category: x, detail: `${seriesId} ${x}` });

const drawnTexts = (svg: string): DrawnText[] => [...svg.matchAll(/<text([^>]*)>([^<]*)<\/text>/g)].map(m => {
  const tr = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(itemAt(m, 1));
  return {
    text: m[2]!,
    x: Number(/(?:^| )x="([-\d.]+)"/.exec(itemAt(m, 1))?.[1] ?? tr?.[1]),
    y: Number(/ y="([-\d.]+)"/.exec(itemAt(m, 1))?.[1] ?? tr?.[2]),
  };
});

// Without this jsdom logs "Not implemented: HTMLCanvasElement.prototype.getContext" for every text it measures (the build measures too).
beforeEach(() => { vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

/**
 * Draws an option in a chart with a real DOM and hands back how it answers the pointer.
 * jsdom has no canvas 2D context, so text widths here are zrender's fallback metrics (narrower than a browser's): a point comes from what it drew.
 */
function mount(option: Built, width: number) {
  const node = env.node;
  env.node = false;
  const root = document.createElement('div');
  document.body.appendChild(root);
  // Queued before the chart exists, so a failure in `init`, `setOption` or below leaves neither the node nor the flag to a later test.
  let chart: Chart | undefined;
  onTestFinished(() => {
    try { chart?.dispose(); } finally { root.remove(); env.node = node; }
  });
  chart = echarts.init(root, CHART_ECHARTS_THEME, { renderer: 'svg', width, height: 160 }) as unknown as Chart;
  chart.setOption({ ...(option as object), animation: false });
  const svg = chart.renderToSVGString();
  const texts = drawnTexts(svg);
  const separators = [...svg.matchAll(/<path[^>]*d="M([-\d.]+) ([-\d.]+)L([-\d.]+) ([-\d.]+)"[^>]*>/g)]
    .map(m => ({ x1: Number(m[1]), y1: Number(m[2]), x2: Number(m[3]), y2: Number(m[4]) }))
    .filter(l => l.y1 === l.y2 && l.x1 < option.grid.left && l.x2 > option.grid.left);
  const zr = chart.getZr();
  /** A canvas point just inside the glyphs of the `nth` drawn line of text. */
  const onText = (text: string, nth = 0) => {
    const line = texts.filter(drawn => drawn.text === text)[nth];
    if (!line || !Number.isFinite(line.x) || !Number.isFinite(line.y)) throw new Error(`no drawn text ${text} #${nth} in ${texts.map(drawn => drawn.text).join('|')}`);
    return [line.x + 6, line.y] as const;
  };
  return {
    drawn: texts.map(text => text.text),
    onText,
    onSeparator: (nth = 0) => {
      const line = separators[nth];
      if (!line) throw new Error(`no separator #${nth}`);
      return [option.grid.left - 4, line.y1] as const;
    },
    onBarRow: (rowText: string, nth = 0) => {
      const row = texts.filter(drawn => drawn.text === rowText)[nth];
      if (!row || !Number.isFinite(row.y)) throw new Error(`no row label ${rowText} #${nth}`);
      return [option.grid.left + 8, row.y] as const;
    },
    hover: ([x, y]: readonly number[]) => zr.handler.dispatch('mousemove', { zrX: x, zrY: y, offsetX: x, offsetY: y }),
    leave: () => zr.handler.dispatch('mouseout', { zrEventControl: 'only_globalout' }),
    /** Read the visible tooltip text, preserving line breaks between the header and rows. */
    tooltipText: () => {
      const tip = root.lastElementChild as HTMLElement | null;
      const hidden = !tip || tip.style.visibility === 'hidden' || tip.style.display === 'none';
      return hidden ? '' : [...tip.childNodes].map(node => node.nodeName === 'BR' ? '\n' : node.textContent).join('').trim();
    },
  };
}

describe('a group name in a cut column shows in full on hover (#3470)', () => {
  it.each([
    { name: 'an axis-trigger chart', itemTooltip: undefined },
    { name: 'an item-trigger chart', itemTooltip },
  ])('on $name, hovering the one-row label that ends in an ellipsis opens the tooltip with the whole name', ({ itemTooltip }) => {
    const chart = mount(build({ ...narrow, itemTooltipText: itemTooltip }), 234);
    expect(chart.drawn).toContain('MEM-PH…');
    chart.hover(chart.onText('MEM-PH…'));
    expect(chart.tooltipText()).toBe('설비: MEM-PHOTO-0104');
  });
  it('a name of the same column that wraps whole tips too: every name of a cut column is hoverable', () => {
    const chart = mount(build(narrow), 234);
    expect(chart.drawn).toEqual(expect.arrayContaining(['MEM-', 'PHOTO-', '0103']));
    chart.hover(chart.onText('PHOTO-'));
    expect(chart.tooltipText()).toBe('설비: MEM-PHOTO-0103');
  });
  it('each label names its own run, and leaving it closes the tooltip', () => {
    vi.useFakeTimers();
    const chart = mount(build(narrow), 234);
    chart.hover(chart.onText('0103'));
    expect(chart.tooltipText()).toBe('설비: MEM-PHOTO-0103');
    chart.hover(chart.onText('MEM-PH…'));
    expect(chart.tooltipText()).toBe('설비: MEM-PHOTO-0104');
    chart.leave();
    vi.advanceTimersByTime(1000);
    expect(chart.tooltipText()).toBe('');
  });
  it('a column that holds every name on one line is silent: hovering a label opens no tooltip', () => {
    const chart = mount(build({ ...narrow, chartWidth: 271 }), 271);
    expect(chart.drawn).toContain('MEM-PHOTO-0103');
    chart.hover(chart.onText('MEM-PHOTO-0103'));
    expect(chart.tooltipText()).toBe('');
    chart.hover(chart.onText('MEM-PHOTO-0104'));
    expect(chart.tooltipText()).toBe('');
  });
  it('a separator line is silent: hovering it opens no tooltip', () => {
    vi.useFakeTimers();
    const chart = mount(build(narrow), 234);
    chart.hover(chart.onSeparator(0));
    expect(chart.tooltipText()).toBe('');
    // Moving from a hovered group label onto the separator line closes/keeps the tooltip silent.
    chart.hover(chart.onText('MEM-PH…'));
    expect(chart.tooltipText()).toBe('설비: MEM-PHOTO-0104');
    chart.hover(chart.onSeparator(0));
    vi.advanceTimersByTime(1000);
    expect(chart.tooltipText()).toBe('');
  });
  it('hovering a bar in a cut grouped chart shows the row tooltip, even after hovering a group label', () => {
    const chart = mount(build(narrow), 234);
    chart.hover(chart.onBarRow('PM1'));
    expect(chart.tooltipText()).toBe('설비: MEM-PHOTO-0103 · PM1\nA: 24 h s');
    chart.hover(chart.onText('MEM-PH…'));
    expect(chart.tooltipText()).toBe('설비: MEM-PHOTO-0104');
    chart.hover(chart.onBarRow('PM1'));
    expect(chart.tooltipText()).toBe('설비: MEM-PHOTO-0103 · PM1\nA: 24 h s');
  });
  it('under zoom [70, 100] after leading runs are filtered out, hovering a label resolves the right run name', () => {
    const zoomCells: [string, string][] = [];
    for (let n = 0; n < 3; n++) for (const m of ['PM1', 'PM2', 'PM3', 'PM4']) zoomCells.push([`r${n}-${m}`, m]);
    const zoomCats = zoomCells.map(c => c[0]);
    const zoomGroups = {
      header: '설비',
      byCategory: new Map(zoomCells.map(([row, label], n) => [row, { group: `MEM-PHOTO-010${Math.floor(n / 4) + 3}`, label }])),
    };
    const zoomSeries: ChartSeries[] = [{ id: 'a', name: 'A', color: 'chart-blue', kind: 'bar', points: zoomCats.map(x => [x, 86400] as [string, number]) }];
    const zoomTotals = new Map(zoomCats.map(c => [c, { value: 86400, partial: false, missing: [] }]));
    const chart = mount(build({ ...narrow, chartWidth: 243, displayed: zoomSeries, categories: zoomCats, rowGroups: zoomGroups, totals: zoomTotals, rowPitch: undefined, zoom: [70, 100] }), 243);
    expect(chart.drawn).toContain('MEM-');
    expect(chart.drawn).not.toContain('0103');
    expect(chart.drawn).not.toContain('0104');
    chart.hover(chart.onText('MEM-'));
    expect(chart.tooltipText()).toBe('설비: MEM-PHOTO-0105');
  });
});
