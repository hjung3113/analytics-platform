import { parseDateTime } from '@ap/contracts';
import type { ThemeColorToken } from '@ap/ui/theme';
import type { EChartsCoreOption } from 'echarts/core';
import type { CategoryChartSpec, HistogramBin } from './AnalysisChart';
import type { ChartRow } from './chartRows';
import { CHART_MARKS, rangeBandFill } from './chartMarks';
import type { ChartStatus } from './chartStatus';
import { token } from './EChart';
import type { UnitAxis, UnitColumn } from './chartUnit';
import type { FittedSplit } from './valueAxisTicks';

export const seriesColors: ThemeColorToken[] = ['chart-series-1', 'chart-series-2', 'chart-series-3', 'chart-series-4'];
export const rowKey = (kind: string, id: string) => JSON.stringify([kind, 'row', id]);
const histogramBoundKey = (value: number) => Number.isFinite(value) ? value : String(value);
export const histogramBinKey = ({ start, end }: Pick<HistogramBin, 'start' | 'end'>) =>
  JSON.stringify(['histogram', histogramBoundKey(start), histogramBoundKey(end)]);
export function followedChartKey(spec: CategoryChartSpec): string | null | undefined {
  switch (spec.kind) {
    case 'heatmap': return undefined;
    case 'histogram': return spec.selectedBin ? histogramBinKey(spec.selectedBin) : spec.selectedBin;
    case 'donut': return spec.selectedId == null ? spec.selectedId : JSON.stringify(['slice', spec.selectedId]);
    case 'topNBar': return spec.selectedId == null ? spec.selectedId : JSON.stringify(['topNBar', spec.selectedId]);
    case 'boxPlot':
    case 'pareto':
    case 'scatter':
    default: return spec.selectedId == null ? spec.selectedId : rowKey(spec.kind, spec.selectedId);
  }
}
export type KindProjection = {
  rows: ChartRow[]; total: number; empty: boolean; summary: string; headers: string[]; csvHeaders: string[]; csvValues: (string | number)[][];
  /** Read it only for an open table: it calls the menu's format for every row. */
  readonly tableValues: string[][];
  /** The columns before their units are written into the headers, for a kind that adds to them or reads them. */
  columns?: readonly UnitColumn[];
  /** One row for a kind that builds on this one: as `tableValues` has it, or as a tooltip reads it, with the unit on each value. */
  rowTexts?: (index: number, as: 'cells' | 'reading') => string[];
  numericColumns?: readonly number[];
  /** Columns of unbounded free text (outlier lists, status reasons): the table view lets them wrap instead of widening the table. */
  wrapColumns?: readonly number[];
  legend: { label: string; color: ThemeColorToken | { resolved: string }; soft?: boolean; symbol: string; stroke?: ThemeColorToken; unknown?: boolean; dash?: string; opacity?: number; status?: ChartStatus }[];
  seriesKeys: (string | undefined)[][];
  /** The value axes whose name says a unit, the one of the chart's unit first. Absent = none, so the unit goes to the legend row. */
  unitAxes?: () => UnitAxis[];
  /** `fittedSplit` is the tick count fitted to the drawn plot (undefined or null: ECharts' own count); a kind that fits its axes uses it, the others ignore it. `axisNames` names each of `unitAxes`. `plotWidth`: of the last drawing, for the ticks of a time axis. */
  option: (active: string[], fittedSplit?: FittedSplit, axisNames?: readonly string[], plotWidth?: number) => EChartsCoreOption;
  /** topNBar: every valid, de-duplicated input item's label by id, drawn or not (the outside-top-N selection summary). */
  labels?: ReadonlyMap<string, string>;
  /** Rounding makes the parts, which only the table shows, miss the total. */
  tableRounds?: boolean;
  /** Time scatter only: plotted x times (plus x reference marks) and plotted point count, for following a `TimelineView` outside React. */
  timeScatter?: { times: () => readonly number[]; count: number };
};
/** Text made when a surface first asks for it, then kept as long as the projection: a closed table writes none. */
export function writtenOnce<T>(write: () => T): () => T {
  let written: { value: T } | undefined;
  return () => (written ??= { value: write() }).value;
}
export const legendColor = (color: KindProjection['legend'][number]['color']) => typeof color === 'string' ? token(color) : color.resolved;
export const isBrushableKind = (kind: CategoryChartSpec['kind']) => kind === 'heatmap' || kind === 'scatter';
export const isSingleSelectKind = (kind: CategoryChartSpec['kind']) => kind === 'donut' || kind === 'boxPlot' || kind === 'histogram';
export function brushOptions({ heatmap = false } = {}) {
  const stroke = token('chart-selection-outline');
  return {
    toolbox: { show: false },
    // The dragged band uses the selection colour at the shared band opacity, like the Frame's Brush (#2736).
    brush: { toolbox: [], brushType: 'rect', xAxisIndex: 0, yAxisIndex: 0, inBrush: heatmap ? { liftZ: 0 } : {}, outOfBrush: {},
      brushStyle: heatmap
        ? { color: 'transparent', borderColor: stroke, borderWidth: CHART_MARKS.heatmapBrushWidth, borderType: 'dashed' }
        : { color: rangeBandFill(stroke), borderColor: stroke, borderWidth: 1 } },
  };
}
export const toMs = (v: string) => parseDateTime(v, 'x').getTime();
/** Missing display units fall back to the axis unit. Keep the diagnostic out of deployed apps and tests. */
export function warnMissingChartUnit(seriesId: string) {
  const env = (import.meta as { env?: { MODE?: string; DEV?: boolean; PROD?: boolean } }).env;
  const isDevelopment = env
    ? env.DEV && !env.PROD && env.MODE !== 'test' && env.MODE !== 'production'
    : process.env.NODE_ENV === 'development';
  if (isDevelopment) console.warn(`Chart: series "${seriesId}" has no unit`);
}
