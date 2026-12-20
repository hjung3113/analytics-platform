// @vitest-environment node
import * as echarts from 'echarts/core';
import { BarChart, BoxplotChart, CustomChart, LineChart, ScatterChart } from 'echarts/charts';
import { BrushComponent, DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { describe, expect, it } from 'vitest';
import { baselineInput } from '../__fixtures__/baselineInput';
import { boxPlotData } from '../analysisChartKinds';
import { buildChartOption, resolveChartPalette } from '../buildChartOption';
import { histogramData } from '../histogram';
import { topNData } from '../topNBar';
import type { ChartReferenceMark } from '../referenceMarks';
import { axisEnds } from '../valueAxis';

echarts.use([LineChart, BarChart, CustomChart, ScatterChart, BoxplotChart, BrushComponent, DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, ToolboxComponent, TooltipComponent, SVGRenderer]);

/** 4.34 less a rounding error, as a computed mean arrives. */
const NOISY = 4.3374999999999995;
const LONG = /\d\.\d{4,}/;

/** The texts a chart really draws. */
function texts(option: unknown): string[] {
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 900, height: 700 });
  chart.setOption({ animation: false, ...(option as object) });
  const svg = chart.renderToSVGString();
  chart.dispose();
  return [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(match => match[1] ?? '');
}

const band = (axis: 'x' | 'y', to: number): ChartReferenceMark => ({ type: 'band', axis, from: 2, to, label: 'range' });

describe('the ends of an axis that holds fixed values (#4448)', () => {
  it.each([
    [0, NOISY, 0, 4.34],
    [-NOISY, NOISY, -4.34, 4.34],
    [-3, 50, -3, 50],
    [0, 4.3, 0, 4.3],
    [0, 0.0012345, 0, 0.00124],
    [0, 1234.2, 0, 1235],
    [0, 123456, 0, 123456],
    [1000.123, 1000.987, 1000.123, 1000.987],
    // A narrow range far from zero: the end never moves inwards.
    [10000000000.006, 10000000002.004, 10000000000, 10000000002.01],
  ])('moves %d and %d outwards to a short number', (low, high, min, max) => {
    const ends = axisEnds(extent => extent.min, extent => extent.max);
    expect([ends.min({ min: low, max: high }), ends.max({ min: low, max: high })]).toEqual([min, max]);
  });

  it('leaves an empty or a flat range as it is', () => {
    const ends = axisEnds(extent => extent.min, extent => extent.max);
    expect(ends.max({ min: NOISY, max: NOISY })).toBe(NOISY);
    expect(ends.max({ min: Infinity, max: -Infinity })).toBe(-Infinity);
  });

  it.each([false, true])('draws short labels in a Frame with a reference band (horizontal %s)', horizontal => {
    const input = baselineInput({
      horizontal, stacked: false, xType: 'category', rowPitch: undefined, activeCategory: undefined, extremes: undefined, valueLabels: undefined, totals: undefined,
      categories: ['Q1', 'Q2'], displayed: [{ id: 'a', name: 'A', color: 'chart-blue', points: [['Q1', 1.2], ['Q2', NOISY]] }],
      markLines: undefined, referenceMarks: [band(horizontal ? 'x' : 'y', 4)],
    });
    const drawn = texts(buildChartOption({ ...input, palette: resolveChartPalette(input.displayed) }));
    expect(drawn).toContain('4.34');
    expect(drawn.filter(text => LONG.test(text))).toEqual([]);
  });

  it('draws short labels in a Frame with computed limits', () => {
    const input = baselineInput({
      horizontal: false, stacked: false, xType: 'category', rowPitch: undefined, activeCategory: undefined, extremes: undefined, valueLabels: undefined, totals: undefined, markLines: undefined,
      categories: ['Q1', 'Q2'], displayed: [{ id: 'a', name: 'A', color: 'chart-blue', points: [['Q1', 1.2], ['Q2', 3]] }], bounds: new Map([['Q1', { lower: 1, upper: NOISY }]]),
    });
    const drawn = texts(buildChartOption(input));
    expect(drawn).toContain('4.34');
    expect(drawn.filter(text => LONG.test(text))).toEqual([]);
  });

  it('draws short labels in a box plot with a reference band', () => {
    const drawn = texts(boxPlotData({ kind: 'boxPlot', whisker: 'minMax', referenceMarks: [band('y', 4)], groups: [{ id: 'a', label: 'A', stats: { min: 1, q1: 2, median: 3, q3: 4, max: NOISY } }] }, 'ko', 's').option([]));
    expect(drawn).toContain('4.34');
    expect(drawn.filter(text => LONG.test(text))).toEqual([]);
  });

  it('draws short labels in a histogram with a computed reference band', () => {
    const drawn = texts(histogramData({ kind: 'histogram', xUnit: 's', xLabel: 'Duration', bins: [{ start: 0, end: 1, count: 3 }, { start: 1, end: 2, count: 4 }], referenceMarks: [band('y', NOISY)] }, 'ko').option([]));
    expect(drawn).toContain('4.34');
    expect(drawn.filter(text => LONG.test(text))).toEqual([]);
  });

  it('draws short labels in a histogram whose x band or shared maximum fixes an end', () => {
    const histogram = (extra: object) => texts(histogramData({ kind: 'histogram', xUnit: 's', xLabel: 'Duration', bins: [{ start: 0, end: 1, count: 3 }, { start: 1, end: 2, count: 4 }], ...extra }, 'ko').option([]));
    expect(histogram({ referenceMarks: [band('x', 4.737499999999999)] }).filter(text => LONG.test(text))).toEqual([]);
    expect(histogram({ yMax: 4.1, referenceMarks: [band('y', NOISY)] }).filter(text => LONG.test(text))).toEqual([]);
  });

  it('keeps one count scale in histograms that share a maximum', () => {
    const ends = (count: number, yMax: number, from?: number) => {
      const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 900, height: 700 });
      chart.setOption(histogramData({ kind: 'histogram', xUnit: 's', xLabel: 'Duration', yMax, bins: [{ start: 0, end: 1, count }],
        referenceMarks: from === undefined ? [] : [{ type: 'band', axis: 'y', from, to: 1, label: 'range' }] }, 'ko').option([]));
      // @ts-expect-error getModel is how the drawn scale can be read; it is not in the public types.
      const extent: [number, number] = chart.getModel().getComponent('yAxis').axis.scale.getExtent();
      chart.dispose();
      return extent;
    };
    expect(ends(1, 100, -0.14159)).toEqual(ends(99, 100, -0.14159));
    // A band below the shared maximum leaves the top alone.
    expect([ends(4, NOISY)[1], ends(4, NOISY, 0)[1], ends(4, NOISY, -10)[1]]).toEqual([4.34, 4.34, 4.34]);
    // The rounded top does not make the lower end coarser.
    expect(ends(4, 99.91, -0.0001)).toEqual([-0.1, 100]);
  });

  it('draws short labels in Top N bars with a computed reference band', () => {
    const drawn = texts(topNData({ kind: 'topNBar', items: [{ id: 'a', label: 'A', value: 3, colorToken: 'chart-series-1' }], referenceMarks: [band('x', NOISY)] }, 'ko', 's').option([]));
    expect(drawn).toContain('4.34');
    expect(drawn.filter(text => LONG.test(text))).toEqual([]);
  });
});
