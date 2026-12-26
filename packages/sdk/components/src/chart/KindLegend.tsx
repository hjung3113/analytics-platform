import { cn } from '@ap/ui';
import { legendColor, type KindProjection } from './analysisChartShared';
import { token } from './EChart';
import { CHART_MARKS } from './chartMarks';
import { ChartUnitLine } from './ChartUnitLine';
import type { UnitPart } from './chartUnit';
import { ChartLegendSample, ChartStatusLegend } from './ChartStatusLegend';
import { ChartLegendLabel } from './analysisChartFrameParts';

/** Accessible legends use the same geometry and token as the canvas marks. */
export function KindLegend({ items, label, unitParts = [], singleLine = false }: { /** The head of the row, where the picture has no axis that says its unit. */ unitParts?: readonly UnitPart[]; singleLine?: boolean; compact?: boolean; items: KindProjection['legend']; label?: string }) {
  return <ul aria-label={label} className={cn(singleLine ? 'contents' : 'flex flex-wrap gap-3 px-4 py-2 text-xs text-text-secondary', singleLine && 'text-xs')}><ChartUnitLine as="li" parts={unitParts} />{items.map((item, i) => <li key={i} className={cn('flex items-center gap-1', singleLine && 'min-w-0 max-w-full shrink-0')}>
    {item.status ? <ChartStatusLegend statuses={[item.status]} singleLine={singleLine} /> : <>
      {item.symbol === 'circle' ? <ChartLegendSample kind="circle" fill={legendColor(item.color)} opacity={item.opacity} fixed={singleLine} />
        : item.symbol === 'rect' ? <ChartLegendSample kind="rect" fill={legendColor(item.color)} stroke={item.stroke ? token(item.stroke) : undefined} rx={CHART_MARKS.legendSwatchRadius} dashed={item.unknown} opacity={item.opacity} fixed={singleLine} />
        : item.symbol === 'triangle' ? <ChartLegendSample kind="triangle" fill={legendColor(item.color)} opacity={item.opacity} fixed={singleLine} />
        : item.symbol === 'line' ? <ChartLegendSample kind="line" stroke={legendColor(item.color)} strokeWidth={2} dash={item.dash} opacity={item.opacity} fixed={singleLine} />
        : <ChartLegendSample kind="diamond" fill={legendColor(item.color)} opacity={item.opacity} fixed={singleLine} />}
      {singleLine ? <ChartLegendLabel name={item.label} /> : item.label}
    </>}
  </li>)}</ul>;
}
