import type { CustomSeriesOption } from 'echarts/charts';
import { escapeHtml } from './chartText';
type RenderItem = Exclude<CustomSeriesOption['renderItem'], undefined | string>;
type RenderParams = Parameters<RenderItem>[0];
type RenderApi = Parameters<RenderItem>[1];
import { ACTIVE_ROW_FONT_WEIGHT, chartGroupFont, rowAxisFont } from './chartMarks';
import { fitsLine } from './chartTextFit';
import { measureChartText, type ChartTextFont, type TextWidthOf } from './chartTextMeasure';
import { ROW_LABEL_ROOM, rowAxisLabelWidth, rowLabelWidths } from './analysisChartGeometry';
import { labelDatum, labelTooltip } from './chartLabelData';
import { helperSeriesId } from './helperSeriesId';
import { itemAt } from '../itemAt';

/** A reading aid only: the category remains the identity; no hierarchy, collapse or group values. */
export type ChartRowGroups = {
  /** Header in the keyboard table, selection summary and CSV. */
  header: string;
  /** Missing categories have an empty group; label replaces only the displayed row name. */
  byCategory: ReadonlyMap<string, { group: string; label?: string }>;
};
const LABEL_GAP = 12;
export const rowLabel = (groups: ChartRowGroups | undefined, category: string) => groups?.byCategory.get(category)?.label ?? category;
export const rowGroup = (groups: ChartRowGroups, category: string) => groups.byCategory.get(category)?.group ?? '';
export const groupedRowText = (groups: ChartRowGroups | undefined, category: string) => groups ? `${groups.header}: ${rowGroup(groups, category)} · ${rowLabel(groups, category)}` : category;

/** Least width of the plot of grouped rows while their label columns are cut to the chart (#3470). */
export const MIN_PLOT_WIDTH = 32;
/** Least text width a label column keeps when the chart is too narrow for both. */
export const MIN_LABEL_TEXT = 28;
/** What the gutter holds besides its two texts: the margin before the group name, the two gaps between group, rows and plot, and the axis margin. */
export const GUTTER_ROOM = LABEL_GAP * 3 + ROW_LABEL_ROOM;
/** One break opportunity after each run of `-`, `_` or space: the pieces a name draws one per line. */
const NAME_PIECE = /(?<=[-_ ])(?![-_ ])/u;

/** What the chart leaves for the label columns: its own width and the right-hand room already paid for. */
export type RowGroupSpace = { chartWidth: number; gridRight: number };
type RowLabelStyle = { label: (category: string) => string; font: ChartTextFont; active: string | null };

export function rowGroupRuns(groups: ChartRowGroups, categories: readonly string[]) {
  const runs: { group: string; start: number; end: number }[] = [];
  categories.forEach((category, index) => {
    const group = rowGroup(groups, category);
    const previous = runs.at(-1);
    if (previous?.group === group) previous.end = index;
    else runs.push({ group, start: index, end: index });
  });
  return runs;
}

/**
 * Explicit gutter with no containLabel: vertical band/reveal geometry is unchanged, even with a fixed row pitch.
 * Both columns are sized from the width the browser measures for their names in their drawing fonts (#3638; the per-glyph estimate only
 * where nothing measures, as in SSR). Without `space` the columns take their text (#2356). With it, a whole line per name that would leave
 * the plot less than `MIN_PLOT_WIDTH` cuts the columns to what keeps that plot, and the names wrap (#3470: a gutter wider than the chart
 * makes ECharts pull the grid and the group labels off the canvas). Width priority when space is short: the row column is the identity, so
 * it keeps its whole text before the group column takes anything beyond its `MIN_LABEL_TEXT` floor. Each column keeps at least
 * `MIN_LABEL_TEXT` while the plot can still shrink to 0; when even the floors do not fit they share what is left. A row label that is cut
 * has its whole name on hover (`rowLabelSeries`). The gutter never exceeds `chartWidth - gridRight`.
 */
export function rowGroupLayout(groups: ChartRowGroups, categories: readonly string[], space?: RowGroupSpace, rowStyle?: RowLabelStyle, widthOf: TextWidthOf = measureChartText) {
  const { label, font, active } = rowStyle ?? { label: (category: string) => rowLabel(groups, category), font: rowAxisFont(), active: null };
  const runs = rowGroupRuns(groups, categories);
  const groupFont = chartGroupFont();
  let groupText = 0;
  for (const { group } of runs) groupText = Math.max(groupText, widthOf(group, groupFont));
  let rowText = 0;
  for (const category of categories) {
    const { plain, bold } = rowLabelWidths(label(category), font, widthOf);
    rowText = Math.max(rowText, plain, bold);
  }
  let groupTextWidth = groupText;
  let rowTextWidth = rowText;
  const leftCap = space ? Math.max(0, Math.floor(space.chartWidth - space.gridRight)) : Number.POSITIVE_INFINITY;
  if (space && groupText + rowText > leftCap - GUTTER_ROOM - MIN_PLOT_WIDTH) {
    const room = Math.max(0, leftCap - GUTTER_ROOM);
    const groupFloor = Math.min(groupText, MIN_LABEL_TEXT);
    const rowFloor = Math.min(rowText, MIN_LABEL_TEXT);
    if (groupFloor + rowFloor > room) {
      groupTextWidth = Math.round(room * groupFloor / (groupFloor + rowFloor));
      rowTextWidth = room - groupTextWidth;
    } else {
      const budget = Math.max(groupFloor + rowFloor, room - MIN_PLOT_WIDTH);
      rowTextWidth = Math.min(rowText, Math.max(rowFloor, budget - groupFloor));
      groupTextWidth = budget - rowTextWidth;
    }
  }
  const groupWidth = groupTextWidth + LABEL_GAP;
  const gutter = Math.min(rowTextWidth + GUTTER_ROOM + groupTextWidth, leftCap);
  const rowWidth = Math.max(0, gutter - groupWidth - LABEL_GAP);
  const axisWidth = rowAxisLabelWidth(rowWidth);
  // The axis writes each name with the same test in the same weight, so a name has its hover exactly where it is not whole on its line.
  const rowCut = categories.some(category => !fitsLine(label(category), axisWidth, category === active ? { ...font, fontWeight: ACTIVE_ROW_FONT_WEIGHT } : font, widthOf));
  return { gutter, groupWidth, groupTextWidth, groupFont, rowWidth, axisWidth, cut: groupTextWidth < groupText, rowCut, runs };
}

/**
 * The hover target of a cut row column (#3638): one invisible item per row over the row label's cell, whose tooltip carries the whole row
 * name, as `rowGroupSeries` does for group names. Nothing is drawn, and a column that holds its names has no series (the option omits it).
 */
export function rowLabelSeries(groups: ChartRowGroups, layout: ReturnType<typeof rowGroupLayout>, categories: readonly string[], color: string, takenSeriesIds: Set<string>, label: (category: string) => string) {
  const data = categories.map((category, index) => ({ ...labelDatum([index, index], { name: label(category), header: groups.header }), index }));
  return {
    id: helperSeriesId('__rowLabels', takenSeriesIds), type: 'custom', silent: false, animation: false, clip: false,
    tooltip: { trigger: 'item', formatter: (p: { data?: { name: string } }) => (p.data ? escapeHtml(p.data.name) : '') },
    encode: { y: [0, 1], x: -1 }, data,
    renderItem: (params: RenderParams, api: RenderApi) => {
      const { value } = itemAt(data, params.dataIndex);
      const grid = params.coordSys as unknown as { x: number; y: number; width: number; height: number };
      const size = api.size?.([0, 1]);
      if (!Array.isArray(size)) return;
      const pitch = Math.abs(size[1] ?? NaN);
      const center = api.coord([0, itemAt(value, 0)])[1] ?? NaN;
      const top = Math.max(grid.y, center - pitch / 2);
      const bottom = Math.min(grid.y + grid.height, center + pitch / 2);
      if (bottom <= top || layout.rowWidth <= 0) return;
      return { type: 'rect' as const, shape: { x: Math.max(0, grid.x - layout.rowWidth), y: top, width: layout.rowWidth, height: bottom - top }, style: { fill: color, opacity: 0 } };
    },
  };
}

/**
 * One custom item per run. Coordinates come from the live category axis, so resize and Zoom keep labels and separators aligned.
 * In a cut column each name is bound to the column and to its run's visible height, and zrender fits it there: a one-row run keeps one line
 * that ends in `…`; a longer run draws one piece per line (`MEM-` / `PHOTO-` / `0103`) and only as many lines as stand in the span, so a
 * Zoom that clips the run drops whole lines instead of drawing over its neighbour. Every name of a cut column is a hover target whose
 * tooltip carries its whole name; a column that holds its names is silent, as on main.
 */
export function rowGroupSeries(header: string, layout: ReturnType<typeof rowGroupLayout>, color: string, separator: string, takenSeriesIds: Set<string>) {
  const data = layout.runs.map(run => labelDatum([run.start, run.end], { name: run.group, header }));
  return {
    id: helperSeriesId('__rowGroups', takenSeriesIds), type: 'custom', silent: !layout.cut, animation: false, clip: false, tooltip: labelTooltip(layout.cut),
    encode: { y: [0, 1], x: -1 }, data,
    renderItem: (params: RenderParams, api: RenderApi) => {
      // ECharts hands a custom item the raw index of its datum.
      const { value, name } = itemAt(data, params.dataIndex);
      const grid = params.coordSys as unknown as { x: number; y: number; width: number; height: number };
      const size = api.size?.([0, 1]);
      if (!Array.isArray(size)) return;
      const pitch = Math.abs(size[1] ?? NaN);
      const first = itemAt(value, 0); const last = itemAt(value, 1);
      const start = (api.coord([0, first])[1] ?? NaN) - pitch / 2;
      const end = (api.coord([0, last])[1] ?? NaN) + pitch / 2;
      const top = Math.max(grid.y, start); const bottom = Math.min(grid.y + grid.height, end);
      if (bottom <= top) return;
      const x = Math.max(0, Math.min(grid.x, grid.x - layout.gutter + LABEL_GAP));
      // A one-row run has one line: the whole name, cut with `…`. A longer run draws the name's pieces one per line; a name with no
      // separator wraps by character instead of losing all but its first line.
      const pieces = name.split(NAME_PIECE);
      const oneLine = first === last;
      const fit = !layout.cut ? {} : {
        width: layout.groupTextWidth, height: bottom - top, overflow: oneLine || pieces.length > 1 ? 'truncate' as const : 'break' as const, lineOverflow: 'truncate' as const, ellipsis: '…',
      };
      const showText = !layout.cut || layout.groupTextWidth > 0;
      const showLine = first > 0 && start >= grid.y && x < grid.x + grid.width;
      return { type: 'group' as const, children: [
        ...(showText ? [{ type: 'text' as const, style: { x, y: (top + bottom) / 2, text: !layout.cut || oneLine ? name : pieces.join('\n'), fill: color, ...layout.groupFont, verticalAlign: 'middle' as const, ...fit } }] : []),
        ...(showLine ? [{ type: 'line' as const, silent: true, shape: { x1: x, x2: grid.x + grid.width, y1: start, y2: start }, style: { stroke: separator, lineWidth: 1 } }] : []),
      ] };
    },
  };
}
