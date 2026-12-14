import { expect, it } from 'vitest';
import { buildHistogramOption } from '../buildChartOption';

function option(count: number, yMax?: number) {
  return buildHistogramOption({
    spec: { kind: 'histogram', xLabel: 'Time', xUnit: 's', bins: [], yMax, markContinuity: true },
    bins: [{ start: 0, end: 1, count }], rows: [{ key: 'bin', label: '0–1', value: count }], countLabel: 'Runs',
  }) as { yAxis: { max?: number }; series: { id?: string; markLine?: unknown; data: { id?: string }[] }[] };
}

it('preserves bin identities as counts shrink and holds the count axis at the supplied maximum', () => {
  const full = option(15, 15);
  const subset = option(2, 15);
  expect(full.yAxis.max).toBe(15);
  expect(subset.yAxis.max).toBe(15);
  expect(subset.series[0]?.data[0]?.id).toBe(full.series[0]?.data[0]?.id);
  expect(subset.series[0]?.data[0]?.id).toBe('bin');
});

it('omits reference and status renderers when continuity has no marks for them', () => {
  const { series } = option(2, 15);
  expect(series.map(entry => entry.id)).toEqual(['histogram-bins']);
  expect(series[0]?.markLine).toBeUndefined();
});

it('expands the supplied maximum when the data goes beyond it', () => {
  expect(option(20, 15).yAxis.max).toBe(20);
});
