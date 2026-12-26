import { cn } from '@ap/ui';
import { ChartLegendLabel } from './analysisChartFrameParts';
import type { ChartStatus } from './chartStatus';
import { statusColor, statusGlyph, statusKey } from './chartStatus';

/** The glyph that marks a status, as a legend sample. */
export function ChartStatusSample({ status, fixed = false }: { status: ChartStatus; fixed?: boolean }) {
  return <svg aria-hidden width="16" height="16" className={fixed ? 'shrink-0' : undefined}><text x="2" y="12" fill={statusColor(status)} fontSize="12">{statusGlyph(status)}</text></svg>;
}

export function ChartStatusLegend({ statuses, singleLine = false }: { statuses: readonly ChartStatus[]; singleLine?: boolean }) {
  return statuses.map(status => <span key={statusKey(status)} className={cn('inline-flex items-center gap-1 text-xs text-text-secondary', singleLine && 'min-w-0 max-w-full')} data-chart-status-legend>
    <ChartStatusSample status={status} fixed={singleLine} />
    {singleLine ? <ChartLegendLabel name={status.label} /> : status.label}
  </span>);
}
