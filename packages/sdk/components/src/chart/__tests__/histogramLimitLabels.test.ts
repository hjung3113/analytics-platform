import { describe, expect, it } from 'vitest';
import type { HistogramSpec } from '../AnalysisChart';
import { buildHistogramOption } from '../buildChartOption';

type Option = { grid: { top: number }; series: { markLine: { data: { name: string; label: { offset?: [number, number] } }[] } }[] };
const build = (referenceLines: NonNullable<HistogramSpec['referenceLines']>) => buildHistogramOption({
  spec: { kind: 'histogram', bins: [], xLabel: 'time', xUnit: 's', referenceLines },
  bins: [{ start: 1.5, end: 3, count: 4 }, { start: 3, end: 4.5, count: 2 }],
  rows: [{ key: 'a', label: 'a', value: 4 }, { key: 'b', label: 'b', value: 2 }], countLabel: 'count',
}) as unknown as Option;
const heights = (option: Option) => option.series[0]!.markLine.data.map(line => line.label.offset?.[1] ?? 0);
const lower = { id: 'lower', value: 2.4, label: 'HTM lower 2.4s' };
const upper = { id: 'upper', value: 4, label: 'HTM upper 4s' };

describe('histogram limit labels', () => {
  it('puts each label on its own row above the plot, with room for every row', () => {
    const single = build([lower]);
    const both = build([lower, upper]);
    const [first, second] = heights(both);
    // Two labels face each other from their lines, so a narrow panel cannot hold them on one row.
    expect(Math.abs(first! - second!)).toBeGreaterThanOrEqual(12);
    expect(both.grid.top - single.grid.top).toBe(Math.abs(first! - second!));
  });

  it('keeps a single label and its plot where they were', () => {
    expect(heights(build([lower]))).toEqual([0]);
    expect(build([lower]).grid.top).toBe(32);
    expect(build([]).grid.top).toBe(32);
  });
});
