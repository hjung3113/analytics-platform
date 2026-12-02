import type { CustomSeriesOption } from 'echarts/charts';
import { chartMarkFontSize } from './chartMarks';
type RenderItem = Exclude<CustomSeriesOption['renderItem'], undefined | string>;
type RenderParams = Parameters<RenderItem>[0];
type RenderApi = Parameters<RenderItem>[1];
import { labelDatum, labelTooltip } from './chartLabelData';
import { helperSeriesId } from './helperSeriesId';

/** A reading aid only: the category remains the identity; no hierarchy, collapse or group values. */
export type ChartRowGroups = {
  /** Header in the keyboard table, selection summary and CSV. */
  header: string;
  /** Missing categories have an empty group; label replaces only the displayed row name. */
  byCategory: ReadonlyMap<string, { group: string; label?: string }>;
};
const LABEL_GAP = 12;
const ROW_ROOM = 8;
const GLYPH_WIDTH = 7;
const WIDE_GLYPH_WIDTH = 12;
const textWidth = (text: string) => [...text].reduce((width, ch) => width + (ch.codePointAt(0)! > 255 ? WIDE_GLYPH_WIDTH : GLYPH_WIDTH), 0);
export const rowLabel = (groups: ChartRowGroups | undefined, category: string) => groups?.byCategory.get(category)?.label ?? category;
export const rowGroup = (groups: ChartRowGroups, category: string) => groups.byCategory.get(category)?.group ?? '';
export const groupedRowText = (groups: ChartRowGroups | undefined, category: string) => groups ? `${groups.header}: ${rowGroup(groups, category)} · ${rowLabel(groups, category)}` : category;

/** Least width of the plot of grouped rows while their label columns are cut to the chart (#3470). */
export const MIN_PLOT_WIDTH = 32;
/** Least text width a label column keeps when the chart is too narrow for both. */
const MIN_LABEL_TEXT = 28;
/** What the gutter holds besides its two texts: the margin before the group name, the two gaps between group, rows and plot, and the axis margin. */
const GUTTER_ROOM = LABEL_GAP * 3 + ROW_ROOM;
/** One break opportunity after each run of `-`, `_` or space: the pieces a name draws one per line. */
const NAME_PIECE = /(?<=[-_ ])(?![-_ ])/u;

/** What the chart leaves for the label columns: its own width and the right-hand room already paid for. */
export type RowGroupSpace = { chartWidth: number; gridRight: number };

/**
 * Explicit gutter with no containLabel: vertical band/reveal geometry is unchanged, even with a fixed row pitch.
 * Without `space` the columns take their text (#2356). With it, a whole line per name that would leave the plot less than `MIN_PLOT_WIDTH`
 * cuts the columns to what keeps that plot, and the names wrap (#3470: a gutter wider than the chart makes ECharts pull the grid and the
 * group labels off the canvas). Each column keeps at least `MIN_LABEL_TEXT` while the plot can still shrink to 0; when even the floors do
 * not fit they share what is left. The row column gets no more than its proportional share of the spare; the rest goes to the group column.
 * The gutter never exceeds `chartWidth - gridRight`.
 */
export function rowGroupLayout(groups: ChartRowGroups, categories: readonly string[], space?: RowGroupSpace) {
  const groupText = Math.max(0, ...categories.map(c => textWidth(rowGroup(groups, c))));
  const rowText = Math.max(0, ...categories.map(c => textWidth(rowLabel(groups, c))));
  let groupTextWidth = groupText;
  let rowTextWidth = rowText;
  const leftCap = space ? Math.max(0, Math.floor(space.chartWidth - space.gridRight)) : Number.POSITIVE_INFINITY;
  if (space && groupText + rowText > leftCap - GUTTER_ROOM - MIN_PLOT_WIDTH) {
    const room = Math.max(0, leftCap - GUTTER_ROOM);
    const groupFloor = Math.min(groupText, MIN_LABEL_TEXT);
    const rowFloor = Math.min(rowText, MIN_LABEL_TEXT);
    const rowWant = rowText - rowFloor;
    const wants = groupText - groupFloor + rowWant;
    if (groupFloor + rowFloor > room) {
      groupTextWidth = Math.round(room * groupFloor / (groupFloor + rowFloor));
      rowTextWidth = room - groupTextWidth;
    } else {
      const budget = Math.max(groupFloor + rowFloor, room - MIN_PLOT_WIDTH);
      rowTextWidth = rowFloor + Math.min(rowWant, Math.round((budget - groupFloor - rowFloor) * rowWant / (wants || 1)));
      groupTextWidth = budget - rowTextWidth;
    }
  }
  const rowWidth = rowTextWidth + LABEL_GAP + ROW_ROOM;
  const groupWidth = groupTextWidth + LABEL_GAP;
  const gutter = Math.min(rowWidth + groupWidth + LABEL_GAP, leftCap);
  const runs: { group: string; start: number; end: number }[] = [];
  categories.forEach((category, index) => {
    const group = rowGroup(groups, category);
    const previous = runs.at(-1);
    if (previous?.group === group) previous.end = index;
    else runs.push({ group, start: index, end: index });
  });
  return { gutter, groupWidth, groupTextWidth, rowWidth: Math.max(0, gutter - groupWidth - LABEL_GAP), cut: groupTextWidth < groupText, runs };
}

/**
 * One custom item per run. Coordinates come from the live category axis, so resize and Zoom keep labels and separators aligned.
 * In a cut column each name is bound to the column and to its run's visible height, and zrender fits it there: a one-row run keeps one line
 * that ends in `…`; a longer run draws one piece per line (`MEM-` / `PHOTO-` / `0103`) and only as many lines as stand in the span, so a
 * Zoom that clips the run drops whole lines instead of drawing over its neighbour. Every name of a cut column is a hover target whose
 * tooltip carries its whole name; a column that holds its names is silent, as on main.
 */
export function rowGroupSeries(header: string, layout: ReturnType<typeof rowGroupLayout>, color: string, separator: string, takenSeriesIds: Set<string>) {
  const fontSize = chartMarkFontSize();
  const data = layout.runs.map(run => labelDatum([run.start, run.end], { name: run.group, header }));
  return {
    id: helperSeriesId('__rowGroups', takenSeriesIds), type: 'custom', silent: !layout.cut, animation: false, clip: false, tooltip: labelTooltip(layout.cut),
    encode: { y: [0, 1], x: -1 }, data,
    renderItem: (params: RenderParams, api: RenderApi) => {
      // ECharts hands a custom item the raw index of its datum.
      const { value, name } = data[params.dataIndex]!;
      const grid = params.coordSys as unknown as { x: number; y: number; width: number; height: number };
      const pitch = Math.abs((api.size!([0, 1]) as number[])[1]);
      const start = api.coord([0, value[0]!])[1] - pitch / 2;
      const end = api.coord([0, value[1]!])[1] + pitch / 2;
      const top = Math.max(grid.y, start); const bottom = Math.min(grid.y + grid.height, end);
      if (bottom <= top) return;
      const x = Math.max(0, Math.min(grid.x, grid.x - layout.gutter + LABEL_GAP));
      // A one-row run has one line: the whole name, cut with `…`. A longer run draws the name's pieces one per line; a name with no
      // separator wraps by character instead of losing all but its first line.
      const pieces = name.split(NAME_PIECE);
      const oneLine = value[0] === value[1];
      const fit = !layout.cut ? {} : {
        width: layout.groupTextWidth, height: bottom - top, overflow: oneLine || pieces.length > 1 ? 'truncate' as const : 'break' as const, lineOverflow: 'truncate' as const, ellipsis: '…',
      };
      const showText = !layout.cut || layout.groupTextWidth > 0;
      const showLine = value[0]! > 0 && start >= grid.y && x < grid.x + grid.width;
      return { type: 'group' as const, children: [
        ...(showText ? [{ type: 'text' as const, style: { x, y: (top + bottom) / 2, text: !layout.cut || oneLine ? name : pieces.join('\n'), fill: color, fontSize, verticalAlign: 'middle' as const, ...fit } }] : []),
        ...(showLine ? [{ type: 'line' as const, silent: true, shape: { x1: x, x2: grid.x + grid.width, y1: start, y2: start }, style: { stroke: separator, lineWidth: 1 } }] : []),
      ] };
    },
  };
}
