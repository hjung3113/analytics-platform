import { cn } from '@ap/ui';
import { ChartLegendLabel } from './analysisChartFrameParts';
import { BOUND_DASH, type BoundProjection } from './chartBounds';
import { ChartLegendSample } from './ChartStatusLegend';
import { CHART_BAND_OPACITY, chartSegmentedBoundsTheme } from './EChart';

export function ChartBoundsLegend({ bounds, singleLine = false }: { bounds: Pick<BoundProjection, 'parts' | 'labels'> | undefined; singleLine?: boolean }) {
  if (!bounds) return null;
  const { lineStyle: { color } } = chartSegmentedBoundsTheme();
  return bounds.parts.map(part => <span key={part} className={cn('inline-flex items-center gap-1 text-xs text-text-secondary', singleLine && 'min-w-0 max-w-full')} data-chart-bound-legend={part}>
    {part === 'band'
      ? <ChartLegendSample kind="band" fill={color} opacity={CHART_BAND_OPACITY} fixed={singleLine} />
      : <ChartLegendSample kind="line" stroke={color} strokeWidth={1} dash={BOUND_DASH[part].join(' ')} fixed={singleLine} />}
    {singleLine ? <ChartLegendLabel name={bounds.labels[part]} /> : bounds.labels[part]}
  </span>);
}
