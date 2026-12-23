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
import '../chartTextLayout';
import type { ChartSeries } from '../AnalysisChartFrame';

echarts.use([LineChart, BarChart, CustomChart, ScatterChart, BrushComponent, DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent, SVGRenderer]);

// As in buildChartOption.rowGroupsHover.test.ts: the charts run as browser ones so zrender answers the pointer.
const require = createRequire(import.meta.url);
const env = (await import(pathToFileURL(require.resolve('zrender/lib/core/env.js', { paths: [require.resolve('echarts')] })).href)).default as { node: boolean };

/** The case of #3638: row names wider than the 28px floor on a chart too narrow for both label columns. */
const steps = ['PM1-Chuck', 'PM2-Chuck', 'PM3-Chuck'];
const categories = steps.map((step, n) => `s${n}-${step}`);
const rowGroups = { header: '설비', byCategory: new Map(steps.map((step, n) => [categories[n]!, { group: 'PHOTO0103', label: step }])) };
const displayed: ChartSeries[] = [{ id: 'a', name: 'A', color: 'chart-blue', kind: 'bar', points: categories.map(x => [x, 86400] as [string, number]) }];
const totals = new Map(categories.map(row => [row, { value: 86400, partial: false, missing: [] }]));
const CHART_WIDTH = 200;
type Built = { grid: { left: number }; yAxis: { axisLabel?: { width?: number } } };
type Chart = { setOption: (option: object) => void; renderToSVGString: () => string; dispose: () => void; getZr: () => { handler: { dispatch: (name: string, event: object) => void } } };

beforeEach(() => { vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('a cut row label shows in full on hover (#3638)', () => {
  it('hovering the cell of a truncated row label opens the tooltip with its whole name, and leaving closes it', () => {
    vi.useFakeTimers();
    const input = baselineInput({ displayed, categories, rowGroups, rowPitch: 28, activeCategory: null, markLines: [], chartWidth: CHART_WIDTH, startAlign: true, valueLabels: 'both', totals, valueFormat: (v: number) => `${v / 3600} h` });
    const option = buildChartOption({ ...input, palette: resolveChartPalette(input.displayed) }) as unknown as Built;
    expect(option.yAxis.axisLabel!.width!).toBeLessThan(63);

    const node = env.node;
    env.node = false;
    const root = document.createElement('div');
    document.body.appendChild(root);
    let chart: Chart | undefined;
    onTestFinished(() => {
      try { chart?.dispose(); } finally { root.remove(); env.node = node; }
    });
    chart = echarts.init(root, CHART_ECHARTS_THEME, { renderer: 'svg', width: CHART_WIDTH, height: 160 }) as unknown as Chart;
    chart.setOption({ ...(option as object), animation: false });
    const drawn = [...chart.renderToSVGString().matchAll(/<text[^>]*text-anchor="end"[^>]*>([^<]*)<\/text>/g)].map(m => m[1]!);
    expect(drawn).toContain('PM1-');
    expect(drawn).not.toContain('PM1-Chuck');
    const zr = chart.getZr();
    const tooltipText = () => {
      const tip = root.lastElementChild as HTMLElement | null;
      return !tip || tip.style.visibility === 'hidden' ? '' : (tip.textContent ?? '').trim();
    };
    const cell = [option.grid.left - 10, 36] as const;
    zr.handler.dispatch('mousemove', { zrX: cell[0], zrY: cell[1], offsetX: cell[0], offsetY: cell[1] });
    expect(tooltipText()).toBe('PM1-Chuck');
    zr.handler.dispatch('mouseout', { zrEventControl: 'only_globalout' });
    vi.advanceTimersByTime(1000);
    expect(tooltipText()).toBe('');
  });
});
