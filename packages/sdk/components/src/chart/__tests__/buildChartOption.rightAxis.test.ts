import { describe, expect, it } from 'vitest';
import type { EChartsCoreOption } from 'echarts/core';
import { buildChartOption } from '../buildChartOption';
import { setOptionMode } from '../optionMerge';
import { baselineInput } from '../__fixtures__/baselineInput';
import type { ChartSeries } from '../AnalysisChartFrame';

const X = ['2026-09-01T00:00:00', '2026-09-02T00:00:00'] as const;
const time = (id: string, axis?: 'left' | 'right'): ChartSeries => ({ id, name: id, color: 'chart-blue', axis, points: [[X[0], 1], [X[1], 2]] });
const vertical = (extra = {}, displayed = [time('a'), time('b', 'right')]) => buildChartOption(baselineInput({
  displayed, xType: 'time', horizontal: false, stacked: false, rowPitch: undefined, activeCategory: undefined, extremes: undefined, markLines: [{ y: 5, label: '목표' }], categories: [], ...extra,
})) as unknown as { yAxis: unknown; grid: { right: number }; series: { id: string; yAxisIndex?: number; tooltip?: { valueFormatter: (v: number | null) => string }; markLine?: { data: Record<string, unknown>[] } }[]; tooltip: { valueFormatter: (v: number | null) => string } };

describe('right value axis (#1657)', () => {
  it('keeps one y axis and no yAxisIndex without rightAxis', () => {
    const o = vertical();
    expect(Array.isArray(o.yAxis)).toBe(false);
    expect(o.series.every(s => s.yAxisIndex === undefined && s.tooltip === undefined)).toBe(true);
  });

  it('adds a second y axis with the right unit and draws only axis:right series on it', () => {
    const o = vertical({ unit: 's', rightAxis: { unit: '%', valueFormat: (v: number) => `${v}!` } });
    const axes = o.yAxis as { name: string; position?: string; min: number }[];
    expect(axes).toHaveLength(2);
    expect(axes.map(a => a.name)).toEqual(['s', '%']);
    expect(axes[1]?.position).toBe('right');
    expect(o.series.find(s => s.id === 'a')!.yAxisIndex).toBeUndefined();
    expect(o.series.find(s => s.id === 'b')!.yAxisIndex).toBe(1);
  });

  it('gives each series its own axis unit and format in the tooltip', () => {
    const o = vertical({ unit: 's', rightAxis: { unit: '%', valueFormat: (v: number) => `${v}!` }, valueFormat: (v: number) => `${v}`, lang: 'en' });
    expect(o.tooltip.valueFormatter(3)).toBe('3 s');
    const right = o.series.find(s => s.id === 'b')!.tooltip!.valueFormatter;
    expect(right(3)).toBe('3! %');
    expect(right(null)).toBe('Not measured');
  });

  it('leaves reference lines on the left axis and makes room on the right', () => {
    const o = vertical({ rightAxis: { unit: '%', valueFormat: String } });
    const markLine = o.series.find(s => s.markLine)!.markLine!;
    expect(markLine.data[0]).toEqual({ name: '목표', yAxis: 5, label: { position: 'insideStartTop' } });
    expect(o.grid.right).toBeGreaterThan(vertical().grid.right);
  });

  it('lets setOptionMode merge a one-axis option into a two-axis one without a rebuild', () => {
    const before = vertical() as unknown as EChartsCoreOption;
    const after = vertical({ rightAxis: { unit: '%', valueFormat: String } }) as unknown as EChartsCoreOption;
    const mode = setOptionMode(before, after);
    expect(mode).toEqual({ replaceMerge: expect.arrayContaining(['yAxis', 'series']) });
  });
});

describe('units on value axes with no numeric extent', () => {
  const emptyRows: ChartSeries = { ...time('a'), points: [['R1', null], ['R2', null]] };

  it('omits the unit on a blank horizontal value axis and keeps it for a measured zero', () => {
    const input = baselineInput({ displayed: [emptyRows], categories: ['R1', 'R2'], unit: '건', markLines: undefined });
    expect.soft(buildChartOption(input).xAxis).toHaveProperty('name', '');
    const measured = { ...emptyRows, points: [['R1', 0], ['R2', null]] } satisfies ChartSeries;
    expect(buildChartOption({ ...input, displayed: [measured] }).xAxis).toHaveProperty('name', '건');
  });

  it.each([
    { empty: 'left', names: ['', '%'] },
    { empty: 'right', names: ['건', ''] },
  ] as const)('omits only the unit of the blank $empty value axis', ({ empty, names }) => {
    const displayed = (['left', 'right'] as const).map(axis => {
      const series = time(axis, axis);
      return axis === empty ? { ...series, points: series.points.map(([x]) => [x, null] as [string, null]) } : series;
    });
    const option = vertical({ unit: '건', rightAxis: { unit: '%', valueFormat: String }, markLines: undefined }, displayed);
    expect(option.yAxis).toMatchObject(names.map(name => ({ name })));
  });

  it('aligns dual axes without throwing a RangeError on 200,000 points (L1)', () => {
    const count = 200_000;
    const categories: string[] = [];
    const leftPoints: [string, number | null][] = [];
    const rightPoints: [string, number | null][] = [];
    for (let idx = 0; idx < count; idx += 1) {
      const x = `P${idx}`;
      categories.push(x);
      leftPoints.push([x, idx % 100]);
      rightPoints.push([x, (idx % 50) * 0.5]);
    }
    const option = vertical(
      { xType: 'category', categories, unit: '건', rightAxis: { unit: '%', valueFormat: String }, markLines: undefined },
      [{ ...time('a'), points: leftPoints }, { ...time('b', 'right'), points: rightPoints }],
    );
    const axes = option.yAxis as { min: number; max: number; interval: number }[];
    expect(axes).toHaveLength(2);
    expect(axes[0]!.max).toBeGreaterThanOrEqual(99);
    expect(axes[1]!.max).toBeGreaterThanOrEqual(24.5);
  });
});
