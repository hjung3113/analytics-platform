import type { ChartSeries } from './AnalysisChartFrame';

export function isNotApplicable(series: ChartSeries, x: string, value: number | null | undefined): boolean {
  return value == null && series.notApplicable?.has(x) === true;
}
