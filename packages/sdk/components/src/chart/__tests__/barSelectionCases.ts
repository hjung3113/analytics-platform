import type { ChartSeries } from '../AnalysisChartFrame';
import { chartPointKey } from '../chartStatus';

export const marks = [
  { name: 'bar-v', horizontal: false, stacked: false, lanes: false, slot: 0 },
  { name: 'bar-h', horizontal: true, stacked: false, lanes: false, slot: 0 },
  { name: 'stack-v-inner', horizontal: false, stacked: true, lanes: false, slot: 0 },
  { name: 'stack-v-outer', horizontal: false, stacked: true, lanes: false, slot: 1 },
  { name: 'stack-h-inner', horizontal: true, stacked: true, lanes: false, slot: 0 },
  { name: 'stack-h-outer', horizontal: true, stacked: true, lanes: false, slot: 1 },
  { name: 'stack-h-lanes', horizontal: true, stacked: true, lanes: true, slot: 1 },
] as const;
export type Mark = typeof marks[number];
export const rows = ['Alpha', 'Beta', 'Gamma'];
export const pointKey = (slot: number, x: string) => chartPointKey({ seriesId: `s${slot}`, x });

export function bars(mark: Mark, { sign = 1, value = 61, color = 'chart-series-1' }: {
  sign?: number; value?: number | null; color?: ChartSeries['color'];
} = {}): ChartSeries[] {
  const signedValue = value === null ? null : value * sign;
  return Array.from({ length: mark.stacked ? 2 : 1 }, (_, slot) => ({
    id: `s${slot}`, name: `Series ${slot}`, kind: 'bar', unit: 'kW',
    color: slot === mark.slot ? color : 'chart-series-2',
    points: [['Alpha', slot === mark.slot ? signedValue : 57 * sign], ['Beta', (82 + slot) * sign], ['Gamma', (40 + slot) * sign]],
  }));
}
