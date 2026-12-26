import { usePanelPreview } from '../workspace/panelPreview';
import type { useI18n, useMessages } from '@ap/kernel';
import { cn } from '@ap/ui';
import type { COMPONENTS_MESSAGES } from '../messages';
import { AbsentKey } from './AbsentKey';
import type { AbsentState } from './chartApplicability';
import type { AnalysisChartFrameProps, ChartSeries } from './AnalysisChartFrame';
import { ChartLegendLabel } from './analysisChartFrameParts';
import { linePattern } from './buildChartOption';
import { ChartBoundsLegend } from './ChartBoundsLegend';
import type { BoundProjection } from './chartBounds';
import { CHART_MARKS, MIN_MAX_DASH, MIN_MAX_OUTLINE_WIDTH, MIN_MAX_TOKENS } from './chartMarks';
import type { ChartStatus } from './chartStatus';
import { ChartStatusLegend } from './ChartStatusLegend';
import { ChartUnitLine } from './ChartUnitLine';
import { withUnit, type UnitPart } from './chartUnit';
import { strokeToken, token } from './EChart';

function svgDasharray(pattern: ReturnType<typeof linePattern>): string | undefined {
  return Array.isArray(pattern) ? pattern.join(' ') : undefined;
}

export function FrameLegend({
  legend, chrome, side, compact, horizontal, unitParts, unitReserved, ownUnitOf, visibleIds, hidden, toggleSeries, allSeries, series,
  compareSeries, showPeriodGroups, currentPeriodId, previousPeriodId, bounds, absent, statusLegend,
  plotCategoryValueMarks, showMinMax, t, m,
}: {
  legend: boolean | undefined;
  chrome: NonNullable<AnalysisChartFrameProps['chrome']>;
  /** The keys stand in a column beside the plot. */
  side: boolean;
  compact: boolean;
  horizontal: boolean;
  /** The unit no axis of the picture says. */
  unitParts: readonly UnitPart[];
  /** The row of the unit line stays while no drawn series needs it. */
  unitReserved: boolean;
  /** The unit of a series that its axis does not say. */
  ownUnitOf: (series: ChartSeries) => string;
  visibleIds: Set<string> | null;
  hidden: Set<string>;
  toggleSeries: (s: ChartSeries) => void;
  allSeries: ChartSeries[];
  series: ChartSeries[];
  compareSeries: ChartSeries[] | undefined;
  showPeriodGroups: boolean;
  currentPeriodId: string;
  previousPeriodId: string;
  bounds: BoundProjection | undefined;
  /** Why a drawn line stops. */
  absent: readonly AbsentState[];
  statusLegend: ChartStatus[];
  plotCategoryValueMarks: { byCategory: ReadonlyMap<string, number>; label: string } | undefined;
  showMinMax: boolean;
  t: ReturnType<typeof useI18n>['t'];
  m: ReturnType<typeof useMessages<keyof typeof COMPONENTS_MESSAGES>>;
}) {
  const preview = usePanelPreview();
  const periodLegendColumnCount = Math.max(series.length, compareSeries?.length ?? 0);
  const usePeriodLegendGrid = periodLegendColumnCount <= 4;

  function renderLegendSeries(s: ChartSeries, previous: boolean) {
    const kind = horizontal ? 'bar' : s.kind ?? 'line';
    const legendText = withUnit(s.name, ownUnitOf(s));
    const standard = chrome === 'standard';
    // eslint-disable-next-line shadcn/no-raw-colors -- CSS variable name for token(), not a class
    const stroke = token(kind === 'bar' && s.color === 'chart-remainder' ? 'border-control' : strokeToken(s.color));
    const Item = preview ? 'span' : 'label';
    return <Item key={s.id} className={cn(standard && 'min-w-0 max-w-full shrink-0', 'inline-flex items-center gap-1.5 text-text-secondary', !preview && 'cursor-pointer', compact ? 'text-tiny' : 'text-xs')}>
      {!preview && <input type="checkbox" className={cn('size-3.5 accent-accent-primary', standard && 'shrink-0')} checked={visibleIds ? visibleIds.has(s.id) : !hidden.has(s.id)} onChange={() => toggleSeries(s)} />}
      {kind === 'bar'
        // eslint-disable-next-line shadcn/no-inline-styles -- swatch color is the series token resolved at runtime
        ? <span aria-hidden className={cn('inline-block size-3 border-2', standard && 'shrink-0')} style={{ backgroundColor: token(s.color), borderColor: stroke, borderRadius: CHART_MARKS.legendSwatchRadius }} />
        : <svg aria-hidden width="32" height="14" className={standard ? 'shrink-0' : undefined}><line x1="0" y1="7" x2="32" y2="7" stroke={stroke} strokeWidth="2" strokeDasharray={svgDasharray(linePattern(s, previous))} /></svg>}
      {standard ? <ChartLegendLabel name={legendText} /> : legendText}
    </Item>;
  }

  function renderPeriodLegendGroup(id: string, title: string, series: ChartSeries[], previous: boolean) {
    if (chrome === 'standard') return <div role="group" aria-labelledby={id} className="contents">
      <strong id={id} className="text-xs font-medium text-text-secondary">{title}</strong>
      {series.map(s => renderLegendSeries(s, previous))}
    </div>;
    if (!usePeriodLegendGrid) return <div role="group" aria-labelledby={id} className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <strong id={id} className={cn('min-w-20 font-medium text-text-secondary', compact ? 'text-tiny' : 'text-xs')}>{title}</strong>
      {series.map(s => renderLegendSeries(s, previous))}
    </div>;

    return <div role="group" aria-labelledby={id} className="col-span-full grid grid-cols-subgrid items-center gap-x-4">
      <strong id={id} className={cn('col-start-1 min-w-20 font-medium text-text-secondary', compact ? 'text-tiny' : 'text-xs')}>{title}</strong>
      {/* eslint-disable-next-line shadcn/no-inline-styles -- legend column is the per-series index computed at runtime */}
      {series.map((s, index) => <div key={s.id} data-legend-series-id={s.id} style={{ gridColumn: index + 2 }}>{renderLegendSeries(s, previous)}</div>)}
    </div>;
  }

  const categoryValueMarkLegend = plotCategoryValueMarks ? <span data-chart-category-mark-legend className={cn('inline-flex items-center gap-1 text-xs text-text-secondary', chrome === 'standard' && 'min-w-0 max-w-full')}>
    <svg aria-hidden width="16" height="16" className={chrome === 'standard' ? 'shrink-0' : undefined}><path d="M8 3 13 8 8 13 3 8Z" fill="currentColor" /></svg>
    {chrome === 'standard' ? <ChartLegendLabel name={plotCategoryValueMarks.label} /> : plotCategoryValueMarks.label}
  </span> : null;
  const minMaxLegend = showMinMax ? <span className="inline-flex items-center gap-1 text-xs text-text-secondary">
    <svg aria-hidden width="44" height="16" className="shrink-0">
      <path d="M0 8 H20" stroke={token(MIN_MAX_TOKENS.max)} strokeWidth={MIN_MAX_OUTLINE_WIDTH} />
      <path d="M24 8 H44" stroke={token(MIN_MAX_TOKENS.min)} strokeWidth={MIN_MAX_OUTLINE_WIDTH} strokeDasharray={MIN_MAX_DASH.join(' ')} />
    </svg>
    <span>{m('chartMinMaxLegend')}</span>
  </span> : null;
  if (chrome !== 'standard' && legend === false && !categoryValueMarkLegend && !minMaxLegend) return <ChartUnitLine parts={unitParts} reserve={unitReserved} compact={compact} place="row" />;
  const unit = <ChartUnitLine parts={unitParts} reserve={unitReserved} compact={compact} place={side && chrome === 'standard' ? 'stack' : 'wrap'} />;
  if (chrome !== 'standard') return <div role="group" aria-label={m('chartLegend')} className={cn('px-4 pt-2', showPeriodGroups ? 'flex flex-col gap-2' : 'flex flex-wrap items-center gap-x-4 gap-y-1')}>
      {unit}
      {legend !== false && <>
        {/* eslint-disable-next-line shadcn/no-inline-styles -- legend column count depends on the visible period groups at runtime */}
        {showPeriodGroups ? usePeriodLegendGrid ? <div data-period-legend-grid className="grid items-center gap-x-4 gap-y-2" style={{ gridTemplateColumns: `repeat(${periodLegendColumnCount + 1}, max-content)` }}>
          {renderPeriodLegendGroup(currentPeriodId, t('currentPeriod'), series, false)}
          {renderPeriodLegendGroup(previousPeriodId, t('previousPeriod'), compareSeries ?? [], true)}
        </div> : <>
          {renderPeriodLegendGroup(currentPeriodId, t('currentPeriod'), series, false)}
          {renderPeriodLegendGroup(previousPeriodId, t('previousPeriod'), compareSeries ?? [], true)}
        </> : allSeries.map(s => renderLegendSeries(s, false))}
        <ChartBoundsLegend bounds={bounds} />
        <ChartStatusLegend statuses={statusLegend} />
        <AbsentKey states={absent} compact={compact} />
      </>}
      {categoryValueMarkLegend}
      {minMaxLegend}
    </div>;
  return <>{unit}{legend !== false && <>
      {showPeriodGroups ? <>
        {renderPeriodLegendGroup(currentPeriodId, t('currentPeriod'), series, false)}
        {renderPeriodLegendGroup(previousPeriodId, t('previousPeriod'), compareSeries ?? [], true)}
      </> : allSeries.map(series => renderLegendSeries(series, false))}
      <ChartBoundsLegend bounds={bounds} singleLine /><ChartStatusLegend statuses={statusLegend} singleLine /><AbsentKey states={absent} />
    </>}{categoryValueMarkLegend}{minMaxLegend}
  </>;
}
