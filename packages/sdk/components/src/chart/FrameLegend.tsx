import { usePanelPreview } from '../workspace/panelPreview';
import type { useI18n, useMessages } from '@ap/kernel';
import { cn } from '@ap/ui';
import type { CHART_MESSAGES } from './messages';
import { AbsentKey } from './AbsentKey';
import type { AbsentState } from './chartApplicability';
import type { AnalysisChartFrameProps, ChartSeries } from './AnalysisChartFrame';
import { linePattern } from './buildChartOption';
import { ChartBoundsLegend } from './ChartBoundsLegend';
import type { BoundProjection } from './chartBounds';
import { CHART_MARKS, MIN_MAX_DASH, MIN_MAX_OUTLINE_WIDTH, MIN_MAX_TOKENS } from './chartMarks';
import type { ChartStatus } from './chartStatus';
import { CHART_LEGEND_GAPS, CHART_LEGEND_ITEM, CHART_LEGEND_ROW, ChartLegendLabel, ChartLegendSample, ChartStatusLegend } from './ChartStatusLegend';
import { ChartUnitLine } from './ChartUnitLine';
import { withUnit, type UnitPart } from './chartUnit';
import { strokeToken, token } from './EChart';

function svgDasharray(pattern: ReturnType<typeof linePattern>): string | undefined {
  return Array.isArray(pattern) ? pattern.join(' ') : undefined;
}

export function FrameLegend({
  legend, chrome, side, compact, horizontal, unitParts, unitReserved, ownUnitOf, visibleIds, hidden, toggleSeries, allSeries, series,
  compareSeries, showPeriodGroups, currentPeriodId, previousPeriodId, bounds, absent, barNullBox = false, statusLegend,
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
  /** Why a drawn line or bar slot stops. */
  absent: readonly AbsentState[];
  /** Whether a bar slot draws a dashed box for `null`. */
  barNullBox?: boolean;
  statusLegend: ChartStatus[];
  plotCategoryValueMarks: { byCategory: ReadonlyMap<string, number>; label: string } | undefined;
  showMinMax: boolean;
  t: ReturnType<typeof useI18n>['t'];
  m: ReturnType<typeof useMessages<keyof typeof CHART_MESSAGES>>;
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
    const paintedCheckbox = cn('size-3.5 accent-accent-primary', standard && 'shrink-0');
    const checked = visibleIds ? visibleIds.has(s.id) : !hidden.has(s.id);
    const face = <>
      {kind === 'bar'
        ? <ChartLegendSample kind="rect" fill={token(s.color)} stroke={stroke} strokeWidth={2} rx={CHART_MARKS.legendSwatchRadius} fixed={standard} />
        : <ChartLegendSample kind="line" stroke={stroke} strokeWidth={2} dash={svgDasharray(linePattern(s, previous))} fixed={standard} />}
      {standard ? <ChartLegendLabel name={legendText} /> : legendText}
    </>;
    const itemClass = cn(standard && 'min-w-0 max-w-full shrink-0', CHART_LEGEND_ITEM, 'text-xs text-text-secondary', !preview && 'cursor-pointer');
    // Side rows have less than 24px of vertical pitch. Stagger the square input targets so they
    // can reach into the gap without overlapping. The label still toggles from anywhere on the row.
    if (side && !preview) return <span key={s.id} className={cn(itemClass, 'group/legend-key relative')}>
      <input type="checkbox" inert aria-hidden checked={checked} readOnly
        className={cn(paintedCheckbox, 'pointer-events-none absolute start-0 top-1/2 -translate-y-1/2')} />
      <label className="contents">
        <input type="checkbox" checked={checked} onChange={() => toggleSeries(s)} title={legendText}
          className="absolute start-0 top-1/2 size-6 -translate-y-1/2 cursor-pointer appearance-none group-even/legend-key:start-6" />
        <span aria-hidden className="size-3.5 shrink-0" />
        {face}
      </label>
    </span>;
    const Item = preview ? 'span' : 'label';
    return <Item key={s.id} className={itemClass}>
      {!preview && <input type="checkbox" className={paintedCheckbox} checked={checked} onChange={() => toggleSeries(s)} />}
      {face}
    </Item>;
  }

  function renderPeriodLegendGroup(id: string, title: string, series: ChartSeries[], previous: boolean) {
    if (chrome === 'standard') return <div role="group" aria-labelledby={id} className="contents">
      <strong id={id} className="text-xs font-medium text-text-secondary">{title}</strong>
      {series.map(s => renderLegendSeries(s, previous))}
    </div>;
    if (!usePeriodLegendGrid) return <div role="group" aria-labelledby={id} className={CHART_LEGEND_ROW}>
      <strong id={id} className="min-w-20 text-xs font-medium text-text-secondary">{title}</strong>
      {series.map(s => renderLegendSeries(s, previous))}
    </div>;

    return <div role="group" aria-labelledby={id} className={cn('col-span-full grid grid-cols-subgrid items-center', CHART_LEGEND_GAPS)}>
      <strong id={id} className="col-start-1 min-w-20 text-xs font-medium text-text-secondary">{title}</strong>
      {/* eslint-disable-next-line shadcn/no-inline-styles -- legend column is the per-series index computed at runtime */}
      {series.map((s, index) => <div key={s.id} data-legend-series-id={s.id} style={{ gridColumn: index + 2 }}>{renderLegendSeries(s, previous)}</div>)}
    </div>;
  }

  const barNullKey = barNullBox ? <span className={cn(CHART_LEGEND_ITEM, 'shrink-0 text-xs text-text-secondary', chrome === 'standard' && 'min-w-0 max-w-full')}>
    {/* eslint-disable-next-line shadcn/no-raw-colors -- CSS variable name for token(), not a class */}
    <ChartLegendSample kind="rect" fill="none" stroke={token('text-muted')} dashed fixed />
    {m('chartNotMeasured')}
  </span> : null;
  const categoryValueMarkLegend = plotCategoryValueMarks ? <span data-chart-category-mark-legend className={cn(CHART_LEGEND_ITEM, 'text-xs text-text-secondary', chrome === 'standard' && 'min-w-0 max-w-full')}>
    <ChartLegendSample kind="diamond" fixed={chrome === 'standard'} />
    {chrome === 'standard' ? <ChartLegendLabel name={plotCategoryValueMarks.label} /> : plotCategoryValueMarks.label}
  </span> : null;
  const minMaxLegend = showMinMax ? <span className={cn(CHART_LEGEND_ITEM, 'text-xs text-text-secondary')}>
    <ChartLegendSample kind="line" stroke={token(MIN_MAX_TOKENS.max)} strokeWidth={MIN_MAX_OUTLINE_WIDTH} fixed />
    <ChartLegendSample kind="line" stroke={token(MIN_MAX_TOKENS.min)} strokeWidth={MIN_MAX_OUTLINE_WIDTH} dash={MIN_MAX_DASH.join(' ')} fixed />
    <span>{m('chartMinMaxLegend')}</span>
  </span> : null;
  if (chrome !== 'standard' && legend === false && !categoryValueMarkLegend && !minMaxLegend) return <ChartUnitLine parts={unitParts} reserve={unitReserved} compact={compact} place="row" />;
  const unit = <ChartUnitLine parts={unitParts} reserve={unitReserved} compact={compact} place={side && chrome === 'standard' ? 'stack' : 'wrap'} />;
  if (chrome !== 'standard') return <div role="group" aria-label={m('chartLegend')} className={cn('px-4 pt-2', showPeriodGroups ? 'flex flex-col gap-1' : CHART_LEGEND_ROW)}>
      {unit}
      {legend !== false && <>
        {/* eslint-disable-next-line shadcn/no-inline-styles -- legend column count depends on the visible period groups at runtime */}
        {showPeriodGroups ? usePeriodLegendGrid ? <div data-period-legend-grid className={cn('grid items-center', CHART_LEGEND_GAPS)} style={{ gridTemplateColumns: `repeat(${periodLegendColumnCount + 1}, max-content)` }}>
          {renderPeriodLegendGroup(currentPeriodId, t('currentPeriod'), series, false)}
          {renderPeriodLegendGroup(previousPeriodId, t('previousPeriod'), compareSeries ?? [], true)}
        </div> : <>
          {renderPeriodLegendGroup(currentPeriodId, t('currentPeriod'), series, false)}
          {renderPeriodLegendGroup(previousPeriodId, t('previousPeriod'), compareSeries ?? [], true)}
        </> : allSeries.map(s => renderLegendSeries(s, false))}
        <ChartBoundsLegend bounds={bounds} />
        <ChartStatusLegend statuses={statusLegend} />
        {barNullKey}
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
      <ChartBoundsLegend bounds={bounds} singleLine /><ChartStatusLegend statuses={statusLegend} singleLine />{barNullKey}<AbsentKey states={absent} />
    </>}{categoryValueMarkLegend}{minMaxLegend}
  </>;
}
