import * as echarts from 'echarts/core';
import { CustomChart, ScatterChart } from 'echarts/charts';
import { GridComponent, MarkLineComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { describe, expect, it } from 'vitest';
import type { HistogramSpec } from '../AnalysisChart';
import { buildHistogramOption } from '../buildChartOption';

echarts.use([CustomChart, ScatterChart, GridComponent, MarkLineComponent, TooltipComponent, SVGRenderer]);

type Option = { grid: { top: number }; series: { markLine: { data: { name: string; label: { offset?: [number, number] } }[] } }[] };
const build = (referenceLines: NonNullable<HistogramSpec['referenceLines']>) => buildHistogramOption({
  spec: { kind: 'histogram', bins: [], xLabel: 'time', xUnit: 's', referenceLines },
  bins: [{ start: 1.5, end: 3, count: 4 }, { start: 3, end: 4.5, count: 2 }],
  rows: [{ key: 'a', label: 'a', value: 4 }, { key: 'b', label: 'b', value: 2 }], countLabel: 'count',
});
const shape = (referenceLines: NonNullable<HistogramSpec['referenceLines']>) => {
  const option = build(referenceLines) as unknown as Option;
  return { top: option.grid.top, rows: option.series[0]!.markLine.data.map(line => line.label.offset?.[1] ?? 0) };
};
const lower = { id: 'lower', value: 2.4, label: 'lower 2.4s' };
const upper = { id: 'upper', value: 4, label: 'upper 4s' };

describe('histogram limit labels', () => {
  it('lifts the label of the neighbouring limit onto a second row inside the same top margin', () => {
    // Two labels face each other from their lines, so a narrow panel cannot hold them on one row.
    expect(shape([lower, upper])).toEqual({ top: 32, rows: [0, -14] });
    expect(shape([upper, lower])).toEqual({ top: 32, rows: [-14, 0] });
  });

  it('keeps a single label and its plot where they were', () => {
    expect(shape([lower])).toEqual({ top: 32, rows: [0] });
    expect(shape([upper])).toEqual({ top: 32, rows: [0] });
    expect(shape([])).toEqual({ top: 32, rows: [] });
  });

  it('never takes height from the plot, however many limits there are', () => {
    const lines = [1.8, 2.2, 2.6, 3, 3.4].map(value => ({ id: String(value), value, label: String(value) }));
    expect(shape(lines)).toEqual({ top: 32, rows: [0, -14, 0, -14, 0] });
  });

  it.each([[176, 128], [200, 128], [240, 128], [250, 280]])('keeps both labels, the axis name and the tick labels apart at %ix%i', (width, height) => {
    const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width, height });
    const option = buildHistogramOption({
      spec: { kind: 'histogram', bins: [], xLabel: 'time', xUnit: 's', referenceLines: [
        { id: 'lower', value: 2.75, label: 'HTM lower 2.75s' }, { id: 'upper', value: 4.35, label: 'HTM upper 4.35s' }] },
      bins: [{ start: 2, end: 3.5, count: 1240 }, { start: 3.5, end: 5, count: 900 }],
      rows: [{ key: 'a', label: 'a', value: 1240 }, { key: 'b', label: 'b', value: 900 }], countLabel: 'Count',
    });
    chart.setOption({ ...option, animation: false });
    chart.renderToSVGString();
    const texts = chart.getZr().storage.getDisplayList(true).flatMap(item => {
      const text = (item as { style?: { text?: unknown } }).style?.text;
      if (typeof text !== 'string' || !text) return [];
      const rect = item.getBoundingRect().clone();
      const transform = item.getComputedTransform();
      if (transform) rect.applyTransform(transform);
      return [{ text, rect }];
    });
    chart.dispose();
    const named = ['HTM lower 2.75s', 'HTM upper 4.35s', 'Count'].map(text => texts.find(item => item.text === text));
    expect(named.every(Boolean)).toBe(true);
    const name = named[2]!;
    expect(name.rect.x).toBeGreaterThanOrEqual(0);
    const overlaps = named.flatMap(item => texts.filter(other => other !== item && other.rect.intersect(item!.rect)).map(other => `${item!.text} / ${other.text}`));
    expect(overlaps).toEqual([]);
  });

  it('draws a limit just outside the bins, where rounding its value would put it off the axis', () => {
    const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 400, height: 280 });
    chart.setOption({ ...build([{ id: 'lower', value: 1.494, label: 'lower 1.494s' }, upper]), animation: false });
    const svg = chart.renderToSVGString();
    chart.dispose();
    expect(svg).toContain('lower 1.494s');
    expect(svg).toContain('upper 4s');
  });
});
