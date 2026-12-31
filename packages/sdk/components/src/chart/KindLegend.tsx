import { cn } from '@ap/ui';
import { legendColor, type KindProjection } from './analysisChartShared';
import { token } from './EChart';
import { CHART_MARKS } from './chartMarks';
import { ChartUnitLine } from './ChartUnitLine';
import type { UnitPart } from './chartUnit';
import { CHART_LEGEND_ITEM, CHART_LEGEND_ROW, ChartLegendLabel, ChartLegendSample, ChartStatusLegend } from './ChartStatusLegend';
import { timelinePaletteCss } from './timeline/timelinePalette';

const swatchColor = (item: KindProjection['legend'][number]) =>
  item.soft && typeof item.color === 'string' ? timelinePaletteCss({ colorToken: item.color, soft: true }) : legendColor(item.color);

/** Accessible legends use the same geometry and token as the canvas marks. */
export function KindLegend({ items, label, unitParts = [], singleLine = false }: { /** The head of the row, where the picture has no axis that says its unit. */ unitParts?: readonly UnitPart[]; singleLine?: boolean; compact?: boolean; items: KindProjection['legend']; label?: string }) {
  return <ul aria-label={label} className={cn(singleLine ? 'contents' : cn(CHART_LEGEND_ROW, 'px-4 py-2 text-xs text-text-secondary'), singleLine && 'text-xs')}><ChartUnitLine as="li" parts={unitParts} />{items.map((item, i) => <li key={i} className={cn(CHART_LEGEND_ITEM, singleLine && 'min-w-0 max-w-full shrink-0')}>
    {item.status ? <ChartStatusLegend statuses={[item.status]} singleLine={singleLine} /> : <>
      {item.symbol === 'circle' ? <ChartLegendSample kind="circle" fill={swatchColor(item)} opacity={item.opacity} fixed={singleLine} />
        : item.symbol === 'rect' ? <ChartLegendSample kind="rect" fill={swatchColor(item)} stroke={item.stroke ? token(item.stroke) : undefined} rx={CHART_MARKS.legendSwatchRadius} dashed={item.unknown} opacity={item.opacity} fixed={singleLine} />
        : item.symbol === 'triangle' ? <ChartLegendSample kind="triangle" fill={swatchColor(item)} opacity={item.opacity} fixed={singleLine} />
        : item.symbol === 'line' ? <ChartLegendSample kind="line" stroke={swatchColor(item)} strokeWidth={2} dash={item.dash} opacity={item.opacity} fixed={singleLine} />
        : <ChartLegendSample kind="diamond" fill={swatchColor(item)} opacity={item.opacity} fixed={singleLine} />}
      {singleLine ? <ChartLegendLabel name={item.label} /> : item.label}
    </>}
  </li>)}</ul>;
}
