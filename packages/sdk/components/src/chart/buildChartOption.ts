import { format, type EChartsCoreOption } from 'echarts/core';
import { formatText, type Lang } from '@ap/kernel';
import type { ThemeColorToken } from '@ap/ui/theme';
import { COMPONENTS_MESSAGES } from '../messages';
import { absentLabel, absentValueText, collectBarSlotMarks, isNotApplicable, type BarSlotMark } from './chartApplicability';
import { REMAINDER_COLOR } from './categoryTopN';
import { CHART_TOOLTIP_FIT, chartTheme, strokeToken, token } from './EChart';
import { boundSeries, boundText, projectChartBounds, type ChartBounds, type ChartBoundLabels } from './chartBounds';
import { lineStatusSeries } from './linePointStatus';
import { noteLabelWidths, selectionLabelRow } from './annotationLayout';
import { rowSelectionLabel } from './rowSelectionLabel';
import { selectionBand } from './selectionBand';
import { GRID_BOTTOM, GRID_TOP, rowAxisLabelWidth, rowLabelGutter, SHARE_MAX } from './analysisChartGeometry';
import { toMs } from './analysisChartShared';
import { pointTimeText } from './chartTimeLabels';
import { itemAt, lastAt } from '../itemAt';
import type { ChartSeries } from './AnalysisChartFrame';
import { chartPointKey, statusBorderColor, statusMarker, statusText, type ChartStatus } from './chartStatus';
import { escapeHtml } from './chartText';
import { barStatusBackingSeries } from './chartStatusBacking';
import { barHasArea, barSelectionBleed, selectedBarPaint, type SelectedBarDecoration } from './barSelectionPaint';
import { groupedRowText, MIN_LABEL_TEXT, MIN_PLOT_WIDTH, rowGroupLayout, rowGroupSeries, rowLabel, rowLabelSeries, type ChartRowGroups } from './chartRowGroups';
import { emptyCategoryLabels, emptyCategorySeries } from './chartEmptyCategories';
import { helperSeriesId } from './helperSeriesId';
import type { AxisTooltip, AxisTooltipRow } from './chartAxisTooltip';
import { axisName, bareUnit, frameUnitPlaces, leastGroupGutter, ownUnit, rowValueAxisName, unitTexts, valueWithUnit, type FrameUnitPlaces } from './chartUnit';
import type { Selection } from './useChartRange';
import { laneLayout, type LaneLayout, type SeriesExtremes } from './chartLanes';
import { ACTIVE_ROW_FONT_WEIGHT, rowAxisFont, axisBreakGraphic, barMaxWidthFor, barRadius, chartAxisFontSize, chartFontFamily, chartMarkFontSize, CHART_MARKS, COLUMN_MIN_WIDTH, lineSymbolShown, MIN_MAX_DASH, MIN_MAX_OUTLINE_WIDTH, MIN_MAX_TOKENS, minTimeInterval, rangeBandFill, resolveBarSlotRect, selectionRing } from './chartMarks';
import { createTextWidths, type TextWidths } from './chartTextMeasure';
import type { ProjectedRowLabels } from './projectCategoryVisibility';
import { partialTotalText } from './chartNumbers';
import { labelFitsSegment, type PlotFoot } from './chartTextFit';
import type { FitNames, FitText, FitValue } from './chartTextLayout';
// The names and values an option declares are written there, so whoever draws an option has the writer too.
import './chartTextLayout';
import { insideLabelStyle, labelWidth, segmentLabelStyle, stackEnd, type LabelRect, type RowTotal, type ValueLabels } from './chartValueLabels';
import { frameReferenceLines, referenceMarkOptions, referenceValues, type ChartReferenceMark } from './referenceMarks';
import { axisEnds, valueAxisLabel } from './valueAxis';
import { alignedAxisPair, DEFAULT_TICKS, fittedValueAxisTicks, stepAlignedEnds } from './valueAxisTicks';
import { createTimeAxisLayout, timeBucketStep, zoomEndpoint, type TimeAxisLayout } from './chartTimeTicks';

/** Above bars (2), lines and the status marks (3). */
const SELECTION_LABEL_Z = 5;
const SELECTION_LABEL_GAP = 2;
const SELECTION_LABEL_PADDING = [1, 4] as const;
/** The plot's horizontal margin (grid left 52 + right 20). */
export const PLOT_MARGIN = 72;
/** Vertical clearance between rows of annotation labels, in px. */
const NOTE_LABEL_GAP = 2;
/** Smallest pixel budget of a lane name: a zero-width lane would otherwise be truncated to nothing. */
const MIN_LANE_LABEL_PX = 40;
/** Gap between a bar end (or the lane column) and its total label; the partial marker adds its own width. */
const TOTAL_GAP = 4;
const ROW_LABEL_ANCHOR_SIZE = 1;
const PARTIAL_TOTAL_FONT_STYLE = 'italic';
const PARTIAL_MARKER = 8;
/** Upper bound of the category-label allowance in a `containLabel` horizontal grid. */
const MAX_CATEGORY_ROOM = 160;
const GRID_LEFT = 52;
const GRID_RIGHT = 20;
/** Extra right grid room for the right value axis' labels and name (a left axis gets 52, the plain right margin is 20). */
const RIGHT_AXIS_ROOM = 32;

export type LinePattern = 'solid' | number[];
export function linePattern(series: ChartSeries, previous: boolean): LinePattern {
  if (previous) return series.dashed ? [8, 3, 2, 3] : [2, 2];
  return series.dashed ? [8, 4] : 'solid';
}

/** CSS token values, resolved when the option is rebuilt: the theme can change between rebuilds, so the builder never reads them itself. */
export type ChartPalette = {
  theme: ReturnType<typeof chartTheme>;
  selection: string;
  annotation: string;
  annotationLabel: string;
  brushFill: string;
  brushBorder: string;
  /** Outline colours of the per-series minimum and maximum segments (Show Min/Max). */
  minMax: { min: string; max: string; neutral: string };
  /** Surface behind labels that need a chip to read on the plot. */
  labelSurface: string;
  /** Index-aligned with the displayed series: the line stroke and the fill. */
  series: { stroke: string; fill: string }[];
  /** Index-aligned with the displayed series: the segment label colour that reads on that fill, and whether it sits on a surface chip (`segmentLabelStyle`). */
  segmentText: { color: string; chip: boolean }[];
  /** Total label colour. */
  totalText: string;
};

export function resolveChartPalette(displayed: readonly { color: ThemeColorToken }[]): ChartPalette {
  return {
    theme: chartTheme(),
    // Selection, its range band and the Brush band share the selection colour (#2736), so every chart marks a choice the same way.
    selection: token('chart-selection-outline'),
    annotation: token('chart-series-3'),
    annotationLabel: token('cat-purple'),
    // Fill derives rgba from the resolved token (#297): a literal rgba would copy the token's values.
    brushFill: rangeBandFill(token('chart-selection-outline')),
    brushBorder: token('chart-selection-outline'),
    // `neutral` outlines a piece whose fill is the outline's own token, so the outline cannot vanish into it.
    // eslint-disable-next-line shadcn/no-raw-colors -- CSS variable name for token(), not a class
    minMax: { min: token(MIN_MAX_TOKENS.min), max: token(MIN_MAX_TOKENS.max), neutral: token('text-primary') },
    labelSurface: token('surface-card'),
    series: displayed.map(s => ({ stroke: token(strokeToken(s.color)), fill: token(s.color) })),
    segmentText: displayed.map(s => { const l = segmentLabelStyle(s.color); return { color: token(l.text), chip: l.chip }; }),
    // eslint-disable-next-line shadcn/no-raw-colors -- CSS variable name for token(), not a class
    totalText: token('text-primary'),
  };
}

export type ChartOptionInput = {
  yFit?: boolean;
  /** Where the fitted value axis stops short of 0, measured from the drawn chart; draws the break mark (#2725). */
  axisBreak?: 'bottom' | 'top';
  /** In a panel the chart fills: the room under the plot shrinks where the plot is low. */
  lowFoot?: boolean;
  bounds?: ChartBounds;
  boundLabels?: ChartBoundLabels;
  rowGroups?: ChartRowGroups;
  statuses?: ReadonlyMap<string, ChartStatus>;
  emphasisFocus?: 'series' | 'none';
  displayed: readonly ChartSeries[];
  /** Raw visible series before percent share projection, used by `classifySlot` for bar slot marks (#4560 M1). */
  rawDisplayed?: readonly ChartSeries[];
  /** Consumer series IDs that helper IDs must avoid even while hidden, so a legend toggle keeps each helper's ID (#2718). */
  reservedSeriesIds?: readonly string[];
  previousIds: ReadonlySet<string>;
  xType: 'time' | 'category';
  horizontal: boolean;
  percent?: boolean;
  negativeShares?: boolean;
  emptyLabels?: ReadonlyMap<string, string>;
  categories: readonly string[];
  categoryOther?: { key: string; label: string; groupLabel: string };
  zoom: readonly [number, number];
  /** The chart's own, so that its next option finds the ticks it already fitted. */
  timeAxisLayout?: TimeAxisLayout;
  /** The chart's own, so that its next option measures no text it already knows. */
  textWidths?: TextWidths;
  brushMode: boolean;
  directRange?: boolean;
  markContinuity?: boolean;
  selection: Selection | null;
  annotations: readonly { text: string; from: string; to: string }[];
  noteSpans: readonly { from: number; to: number }[];
  noteLevels: readonly number[];
  timeExtent: number;
  chartWidth: number;
  /** Mounted ECharts tooltip layout, read at hover time. */
  axisTooltip?: () => AxisTooltip | undefined;
  /** Horizontal value axis only: the measured width bucketed by the Frame, so the tick budget follows a resize without the whole option changing. Absent = `chartWidth`. */
  tickRoom?: number;
  markLines?: { y: number; label: string }[];
  referenceMarks?: readonly ChartReferenceMark[];
  categoryValueMarks?: { label: string; byCategory: ReadonlyMap<string, number> };
  rowLabels?: ProjectedRowLabels;
  emptyCategoryLabel?: string;
  unit: string;
  /** Where the Frame says the unit, decided from its whole data; decided here from the drawn data when omitted. */
  unitPlaces?: FrameUnitPlaces;
  /** Whether a vertical chart declares bars, drawn or hidden; read from the drawn series when omitted. */
  declaresBars?: boolean;
  lang: Lang;
  stacked: boolean | undefined;
  /** An approved stackMode request enables line stacking and has aligned time data. */
  explicitStack?: boolean;
  areaFill?: boolean;
  palette: ChartPalette;
  /** Stable and live: the tooltip calls it when it opens, so a consumer's new `valueFormat` never rebuilds the option. */
  valueFormat: (v: number) => string;
  /** The same for a declared bound, which keeps its own digits; `valueFormat` when omitted. */
  boundFormat?: (v: number) => string;
  /** Read hover-only metadata from the current Frame by series ID or category key. */
  tooltipSeriesUnit?: (seriesId: string) => string | undefined;
  tooltipRowName?: (category: string) => string | undefined;
  /** Plain `name: text` tooltip line of a declared row label (`horizontal.rowLabels`); the Frame passes a live reader. */
  tooltipRowLabel?: (category: string) => string | undefined;
  /** Item mode resolves the installed option's raw index to a point before reading its live metadata. */
  itemTooltipText?: (seriesId: string, x: string, value: number) => { category: string; detail: string } | undefined;
  /** Axis mode reads membership from the current projection even when the installed drawing is retained. */
  axisApplicability?: () => ReadonlyMap<string, ReadonlySet<string>>;
  /** Live reader: what stands for a value the series does not have at `x`. */
  absentText?: (seriesId: string, x: string) => string;
  /** Horizontal only. Set = row-pitch viewport: the frame scrolls the plot, so category zoom is off (one viewport model, 06 §16). */
  rowPitch?: number;
  /** Row-pitch plain rows only. Category-label gutter: absent = `ROW_LABEL_GUTTER`, a number = that width (px), 'auto' = the longest label, capped at `ROW_LABEL_GUTTER`. */
  rowLabelWidth?: 'auto' | number;
  /** Resolved on the chart element after the renderer mounts. */
  rowAxisFontSize?: number;
  /** Horizontal only. The controlled row highlight: a border on that row's bars and a bold category label. */
  activeCategory?: string | null;
  /** Horizontal stacked only. Each series' piece starts at its own lane's left edge; the value axis shows lane names instead of numbers. */
  startAlign?: boolean;
  /** Horizontal only. Per series id, the rows to outline as minimum and maximum (see `seriesExtremes`). */
  extremes?: ReadonlyMap<string, SeriesExtremes>;
  /** Horizontal stacked only; absent = no value labels and the option is unchanged. */
  valueLabels?: ValueLabels;
  /** Append the axis unit to bar-end total labels and measure the resulting text. */
  totalUnit?: boolean;
  selectedPointKeys?: readonly string[];
  exactPointOutline?: boolean;
  /** Rendered text for selected plot data, keyed by series and datum index. */
  selectedPointText?: ReadonlyMap<string, string>;
  highlightedValues?: readonly string[];
  /** Per category total to draw (`resolveRowTotals`); only read when `valueLabels` includes `total`. */
  totals?: ReadonlyMap<string, RowTotal>;
  /** The text of each drawn total under the render's own formatter, not from the lazy `valueFormat`. */
  totalText?: ReadonlyMap<string, string>;
  /** The text of every total, drawn or not: the grid room is built from it, so it stays the same while zooming. Omitted = `totalText`. */
  totalRoomText?: ReadonlyMap<string, string>;
  /** Each segment value's text under the render's own formatter, for the same reason. */
  segmentText?: ReadonlyMap<number, string>;
  /** Precomputed stacked-bar sign and outer-segment metadata for selection-only redraws. */
  barStackMeta?: BarStackMeta;
  /** Vertical, unstacked charts only (the Frame resolves that). Set = a second value axis on the right; a series with `axis: 'right'` is drawn on it with this unit and format in its tooltip. Absent = one axis and the option is unchanged. */
  rightAxis?: { unit: string; valueFormat: (v: number) => string };
};

export type BarStackMeta = {
  barSeries: ChartSeries[];
  signedBars: boolean;
  posEnds: Map<string | number, ChartSeries>;
  negEnds: Map<string | number, ChartSeries>;
};

export function resolveBarStackMeta(
  input: Pick<ChartOptionInput, 'displayed' | 'horizontal' | 'xType' | 'stacked' | 'startAlign'>,
): BarStackMeta {
  const { displayed, horizontal, xType, stacked, startAlign } = input;
  const barSeries: ChartSeries[] = [];
  for (let s = 0; s < displayed.length; s++) {
    const series = itemAt(displayed, s);
    if (horizontal || series.kind === 'bar') barSeries.push(series);
  }
  let signedBars = false;
  const posEnds = new Map<string | number, ChartSeries>();
  const negEnds = new Map<string | number, ChartSeries>();
  const tracksStackEnds = !!stacked && !(horizontal && startAlign);
  const isTime = xType === 'time';
  for (let s = 0; s < barSeries.length; s++) {
    const series = itemAt(barSeries, s);
    const pts = series.points;
    if (tracksStackEnds) {
      for (let idx = 0; idx < pts.length; idx++) {
        const pt = itemAt(pts, idx);
        const key = pt[0];
        const value = pt[1];
        if (value === null || isNotApplicable(series, key, value)) continue;
        if (value < 0) signedBars = true;
        if (!value || !Number.isFinite(value)) continue;
        const k = isTime ? idx : key;
        if (value < 0) negEnds.set(k, series);
        else posEnds.set(k, series);
      }
    } else if (!signedBars) {
      for (let idx = 0; idx < pts.length; idx++) {
        const pt = itemAt(pts, idx);
        const value = pt[1];
        if (value !== null && value < 0 && !isNotApplicable(series, pt[0], value)) {
          signedBars = true;
          break;
        }
      }
    }
  }
  return { barSeries, signedBars, posEnds, negEnds };
}

/** What a label that does not fit lays out as: ECharts has no hide switch for a layout callback, so the label collapses to nothing. */
const YIELDED = { fontSize: 0, width: 0, height: 0 };

const CATEGORY_MARK_SIZE = 8;
/** From the axis line to its names: the distance ECharts leaves. */
const AXIS_LABEL_MARGIN = 8;
/** The least room under a low plot: one line of an axis outside the grid, or a margin where the grid holds its labels. */
const [LABEL_LINE, PLOT_EDGE] = [24, 4];

// Several observations at the same X can share a selection while painting different values.
export const selectedPointLabelKey = (seriesId: string, index: number) => JSON.stringify([seriesId, index]);
/** Identifies bars that paint a status glyph. Stacked bars can also paint a separate selected value. */
export const paintsStatusMarker = (series: Pick<ChartSeries, 'kind'>, horizontal: boolean, status: ChartStatus | undefined) =>
  status !== undefined && (horizontal ? 'bar' : series.kind ?? 'line') === 'bar';

function rowEndLabels(
  { categories, displayed, stacked, rowLabels }: ChartOptionInput,
  lanes: LaneLayout | null,
) {
  if (!rowLabels?.byCategory.size) return [];
  const ends = new Map<string, number>();
  for (const { points } of displayed) {
    for (const [category, value] of points) {
      if (!rowLabels.byCategory.has(category) || value === null || !Number.isFinite(value)) continue;
      const end = ends.get(category) ?? 0;
      ends.set(category, stacked ? end + Math.max(0, value) : Math.max(end, value));
    }
  }
  return categories.flatMap(category => {
    const text = rowLabels.byCategory.get(category);
    if (text === undefined) return [];
    const end = ends.get(category);
    return [{ category, end: end === undefined ? 0 : (lanes?.span ?? end), text }];
  });
}

/** The categories a zoomed category axis draws. */
export const zoomedCategories = (categories: readonly string[], zoom: readonly [number, number]) => new Set(categories.slice(
  zoomEndpoint(0, categories.length - 1, zoom[0]), zoomEndpoint(0, categories.length - 1, zoom[1]) + 1,
));

/** Whether a zoomed time axis draws a bucket; undefined without buckets. */
export function zoomedTimes(boundaries: readonly number[] | undefined, zoom: readonly [number, number]) {
  if (!boundaries?.length) return undefined;
  const [from, to] = [zoomEndpoint(itemAt(boundaries, 0), lastAt(boundaries), zoom[0]), zoomEndpoint(itemAt(boundaries, 0), lastAt(boundaries), zoom[1])];
  return (x: string) => { const time = toMs(x); return time >= from && time <= to; };
}

/** How far below 0 a horizontal value axis has to reach: a value, a declared mark, or the negative pieces of a stacked row. */
export function lowestValue({ series, stacked, others }: { series: readonly ChartSeries[]; stacked: boolean; others: Iterable<number | null> }): number {
  let min = 0;
  for (const value of others) min = Math.min(min, value ?? 0);
  const sums = new Map<string, number>();
  for (const { points } of series) for (const [x, value] of points) {
    if (value === null || !(value < 0)) continue;
    const sum = stacked ? (sums.get(x) ?? 0) + value : value;
    if (stacked) sums.set(x, sum);
    min = Math.min(min, sum);
  }
  return min;
}

export function buildChartOption(i: ChartOptionInput): EChartsCoreOption {
  const { horizontal, xType, categories, palette, lang } = i;
  const markFontSize = chartMarkFontSize();
  const widthOf = (i.textWidths ?? createTextWidths()).pass();
  const takenSeriesIds = new Set([...i.displayed.map(series => series.id), ...(i.reservedSeriesIds ?? [])]);
  const theme = palette.theme;
  const groups = horizontal && xType === 'category' ? i.rowGroups : undefined;
  const other = i.categoryOther;
  const axisLabel = (x: string) => x === other?.key ? other.label : rowLabel(groups, x);
  const remainderFill = other ? token(REMAINDER_COLOR) : undefined;
  const active = horizontal && i.activeCategory !== other?.key ? i.activeCategory ?? null : null;
  const autoRowGutter = horizontal && i.rowPitch !== undefined && i.rowLabelWidth === 'auto';
  const groupStyle = groups ? { label: axisLabel, font: rowAxisFont(i.rowAxisFontSize), active } : undefined;
  const measuredAxisFont = groupStyle?.font ?? (autoRowGutter ? rowAxisFont(i.rowAxisFontSize) : undefined);
  const horizontalAxisLabel = active !== null ? { rich: { active: { ...measuredAxisFont, fontWeight: ACTIVE_ROW_FONT_WEIGHT, color: theme.axisLabel.color } } } : {};
  const lanes = horizontal && i.startAlign && i.stacked ? laneLayout(i.displayed, categories) : null;
  const { barSeries, signedBars, posEnds, negEnds } = i.barStackMeta ?? resolveBarStackMeta(i);
  const categoryAxisLine = signedBars ? { ...theme.axisLine, onZero: false } : theme.axisLine;
  const isTime = xType === 'time';
  const tracksStackEnds = !!i.stacked && !lanes;
  const roundsEnd = (series: ChartSeries, key: string, value: number, index: number) => {
    if (!tracksStackEnds) return true;
    return (value < 0 ? negEnds : posEnds).get(isTime ? index : key) === series;
  };
  const valueAxisDirection = horizontal ? 'x' : 'y';
  const marks = lanes || i.percent ? undefined : i.referenceMarks ?? frameReferenceLines(i.markLines ?? [], valueAxisDirection);
  const references = referenceMarkOptions(theme, marks, !horizontal && i.rightAxis ? { axisSide: 'left' } : undefined);
  const valueReferences = referenceValues(marks, valueAxisDirection, { bandExtent: 'required' });
  const selectedPoints = new Set(i.selectedPointKeys);
  const highlightedValues = new Set(i.highlightedValues);
  const nativeBarBorders = new Map<string, number>();
  const selectedBars = new Map<string, ReadonlyMap<number, SelectedBarDecoration>>();
  const statuses = i.statuses ?? new Map<string, ChartStatus>();
  const categoryMarks = i.categoryValueMarks;
  const emptyLabels = i.percent ? i.emptyLabels : emptyCategoryLabels(i);
  let markMin = 0;
  if (categoryMarks) {
    for (const value of categoryMarks.byCategory.values()) markMin = Math.min(markMin, value);
  }
  // A signed raw fallback must leave room for the negative side of the stack.
  const valueMin = i.negativeShares || signedBars ? undefined : 0;
  const bounds = projectChartBounds(i);
  const segments = horizontal && !!i.stacked && i.displayed.length > 1 && (i.valueLabels === 'segment' || i.valueLabels === 'both');
  const totalTexts = horizontal && !!i.stacked && (i.valueLabels === 'total' || i.valueLabels === 'both') && i.totals?.size ? i.totals : null;
  const totalSuffix = i.totalUnit && bareUnit(i.unit) ? ` ${bareUnit(i.unit)}` : '';
  const zoomedAxis = (!horizontal || i.rowPitch === undefined) && (i.zoom[0] !== 0 || i.zoom[1] !== 100);
  const visibleCategories = zoomedAxis && xType === 'category' ? zoomedCategories(categories, i.zoom) : undefined;
  // A category outside the zoomed window is not drawn, so its text is not written either.
  const isDrawn = (x: string) => visibleCategories?.has(x) !== false;
  const formattedTotal = (x: string, t: RowTotal) => i.totalText?.get(x) ?? i.valueFormat(t.value);
  const textOf = (x: string, t: RowTotal, text = formattedTotal(x, t)) => `${t.partial ? partialTotalText(text) : text}${totalSuffix}`;
  const totalFont = totalTexts && totalSuffix ? chartFontFamily() : undefined;
  const totalWidth = (x: string, t: RowTotal, text: string) => totalFont
    ? Math.ceil(widthOf(textOf(x, t, text), {
      fontFamily: totalFont, fontSize: markFontSize, fontWeight: t.partial ? 400 : 'bold',
      fontStyle: t.partial ? PARTIAL_TOTAL_FONT_STYLE : undefined,
    }))
    : labelWidth(partialTotalText(text)); // Keep the existing gutter when no unit suffix is drawn.
  // Every row counts, drawn or not. A drawn text can be newer than the held one, so the wider of the two counts.
  const roomTexts = (x: string, t: RowTotal) => {
    const held = i.totalRoomText?.get(x);
    if (held === undefined) return [formattedTotal(x, t)];
    return isDrawn(x) ? [held, formattedTotal(x, t)] : [held];
  };
  let maxTotalWidth = 0;
  if (totalTexts) {
    for (const [x, t] of totalTexts) {
      for (const text of roomTexts(x, t)) {
        const w = totalWidth(x, t, text);
        if (w > maxTotalWidth) maxTotalWidth = w;
      }
    }
  }
  const totalRoom = totalTexts ? maxTotalWidth + TOTAL_GAP + PARTIAL_MARKER : 0;
  const timeBuckets = xType === 'time' ? timeBucketStep(i.displayed) : undefined;
  const timeBoundaries = timeBuckets?.boundaries;
  const inTimeWindow = zoomedAxis ? zoomedTimes(timeBoundaries, i.zoom) : undefined;
  const inWindow = (x: string) => inTimeWindow ? inTimeWindow(x) : isDrawn(x);
  const hasValueOn = (axis: 'left' | 'right') => i.displayed.some(series =>
    (i.rightAxis ? series.axis ?? 'left' : 'left') === axis
    && series.points.some(([x, value]) => Number.isFinite(value) && inWindow(x)));
  const hasVisibleCategoryMark = categoryMarks && [...categoryMarks.byCategory].some(([x, value]) => Number.isFinite(value) && inWindow(x));
  const { places: unitPlaces, startGap } = i.unitPlaces ?? frameUnitPlaces({
    unit: i.unit, rightUnit: i.rightAxis?.unit, horizontal, lanes: lanes !== null, rowPitch: i.rowPitch, rowLabelWidth: i.rowLabelWidth,
    groupGutter: groups && leastGroupGutter(groups, categories), rowLabels: !!i.rowLabels, min: horizontal ? lowestValue({ series: i.displayed, stacked: !!i.stacked, others: [markMin, ...valueReferences] }) : 0,
  });
  const { names: [leftUnit = '', rightUnit = ''] } = unitTexts(unitPlaces, lang);
  const valueAxisName = i.percent || hasVisibleCategoryMark || hasValueOn('left') ? leftUnit : '';
  const rightAxisName = i.rightAxis && hasValueOn('right') ? rightUnit : '';
  const rowLabelData = horizontal ? rowEndLabels(i, lanes) : [];
  const rowLabelFont = rowLabelData.length ? { fontFamily: chartFontFamily(), fontSize: markFontSize, fontWeight: 'bold' as const } : undefined;
  const rowGutter = rowLabelGutter(i.rowLabelWidth, autoRowGutter && !groups ? categories.map(axisLabel) : [], measuredAxisFont, widthOf);
  // Without rowPitch the category labels also eat `containLabel` plot width. Their width is estimated (capped).
  let maxCategoryWidth = 0;
  if (i.rowPitch === undefined) {
    for (const text of categories) {
      const w = labelWidth(text);
      if (w > maxCategoryWidth) maxCategoryWidth = w;
      if (maxCategoryWidth >= MAX_CATEGORY_ROOM) { maxCategoryWidth = MAX_CATEGORY_ROOM; break; }
    }
  }
  const categoryRoom = i.rowPitch !== undefined ? rowGutter : 52 + maxCategoryWidth;
  const baseGridRight = GRID_RIGHT + totalRoom + (i.rightAxis ? RIGHT_AXIS_ROOM : 0);
  const anchorRoom = TOTAL_GAP + ROW_LABEL_ANCHOR_SIZE;
  const fullLabelWidth = rowLabelFont ? Math.ceil(rowLabelData.reduce((max, { text }) => Math.max(max, widthOf(text, rowLabelFont)), 0)) : 0;
  // The row identity columns on the left and the minimum plot come first; the bar-end text takes what is left (#3771).
  // The rows write their texts whole together or not at all (#4747): beside its neighbours, one row without a text reads as a row without a
  // value. The tooltip and the export still hold the texts.
  const leftNeed = !rowLabelFont ? 0 : groups && groupStyle
    ? rowGroupLayout(groups, categories, { chartWidth: i.chartWidth, gridRight: Math.min(baseGridRight, Math.max(0, i.chartWidth)) }, groupStyle, widthOf).gutter
    : categoryRoom;
  const labelWidthBudget = Math.max(0, i.chartWidth - baseGridRight - leftNeed - MIN_PLOT_WIDTH - anchorRoom);
  const labelWidthOnCanvas = fullLabelWidth <= labelWidthBudget ? fullLabelWidth : 0;
  const rawGridRight = baseGridRight + (labelWidthOnCanvas > 0 ? labelWidthOnCanvas + anchorRoom : 0);
  // A declared row-label column on a fixed-pitch chart fits both gutters into the chart, whether or not any text is drawn (#3771):
  // the right gutter first, then the row column down to its floor, then the minimum plot. Without the declaration, as before.
  const fitsPitchGutters = !!i.rowLabels && horizontal && i.rowPitch !== undefined && !groups;
  // Shrink the right totals gutter first when the chart cannot hold it, so `grid.left + grid.right <= chartWidth` holds at any width (#3470).
  const gridRight = groups || fitsPitchGutters ? Math.min(rawGridRight, Math.max(0, i.chartWidth)) : rawGridRight;
  const pitchRoom = Math.max(0, Math.floor(i.chartWidth - gridRight));
  const pitchGutter = fitsPitchGutters
    ? Math.min(rowGutter, Math.max(Math.min(pitchRoom, MIN_LABEL_TEXT), pitchRoom - MIN_PLOT_WIDTH)) : rowGutter;
  // The label columns fit what is left of the chart (#3470); a chart wide enough for both keeps them whole.
  const groupLayout = groups && groupStyle ? rowGroupLayout(groups, categories, { chartWidth: i.chartWidth, gridRight }, groupStyle, widthOf) : undefined;
  const xValue = (x: string) => (xType === 'time' ? toMs(x) : x);
  // Pixels per axis unit from the plot width and the zoom window, so a label can be cut to its own area (#399 AC-2).
  const plotWidth = Math.max(0, i.chartWidth - (groupLayout ? groupLayout.gutter + 20 : PLOT_MARGIN) - (i.rightAxis ? RIGHT_AXIS_ROOM : 0));
  const zoomed = Math.max((i.zoom[1] - i.zoom[0]) / 100, 0.01);
  const units = xType === 'time' ? i.timeExtent : categories.length;
  const pxPerUnit = units > 0 ? plotWidth / (units * zoomed) : 0;
  // A narrow plot (a 400px drawer) cannot hold five numeric ticks: fewer ticks, and any that still touch are dropped; a wide plot keeps ECharts' defaults instead of printing `1,0002,000`.
  const gridPlotWidth = (i.tickRoom ?? i.chartWidth) - (groupLayout?.gutter ?? (i.rowPitch !== undefined ? pitchGutter : categoryRoom)) - gridRight;
  const valueAxisTicks = fittedValueAxisTicks(gridPlotWidth);
  const horizontalEnds = axisEnds(
    extent => Math.min(extent.min, markMin, ...valueReferences),
    extent => Math.max(extent.max, ...valueReferences),
    { splitNumber: valueAxisTicks.splitNumber },
  );
  const narrowHorizontalEnds = (() => {
    if (!horizontal || lanes || i.percent || !valueReferences.length || valueAxisTicks.splitNumber === undefined || valueAxisTicks.splitNumber >= DEFAULT_TICKS) return undefined;
    let lo = Math.min(0, markMin, ...valueReferences);
    let hi = Math.max(0, ...valueReferences);
    const pos = new Map<string, number>();
    const neg = new Map<string, number>();
    for (const series of i.displayed) {
      for (const [x, v] of series.points) {
        if (typeof v !== 'number' || !Number.isFinite(v) || !inWindow(x)) continue;
        if (i.stacked) {
          const map = v >= 0 ? pos : neg;
          const next = (map.get(x) ?? 0) + v;
          map.set(x, next);
          if (next < lo) lo = next;
          if (next > hi) hi = next;
        } else {
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
    }
    return stepAlignedEnds(lo, hi, valueAxisTicks.splitNumber);
  })();
  const noteWidths = noteLabelWidths(i.noteSpans, pxPerUnit, plotWidth);
  // The selection label is one more row of the note labels, above the plot, so it hides no bar's end (#4522) and never lands on a note saved over
  // it (#320). Where notes hold the first row it goes above them if the grid has the headroom, else to the next free row. Rows leave the grid alone.
  // The room of the names follows what is declared: hiding a series or zooming takes a name away, never moves the plot.
  // An axis name is no part of the engine's bounds, so its line is kept free here.
  const nameTop = (i.declaresBars ?? barSeries.length > 0) ? CHART_MARKS.barAxisNameTop : CHART_MARKS.axisNameTop;
  const gridTop = !horizontal && unitPlaces.some(({ onAxis }) => onAxis) ? nameTop : GRID_TOP;
  // An inside label gets ECharts' default outline in the band colour, which reads as the word drawn twice (#2790): plain text in the selection colour on the card surface, so it keeps 4.5:1 over the band and a line's area fill with any accent.
  const selectionAxis = horizontal ? 'yAxis' : 'xAxis';
  const selectionName = formatText(COMPONENTS_MESSAGES.chartSelection, lang);
  const selectionFont = { fontFamily: chartFontFamily(), fontSize: markFontSize, fontWeight: 400 };
  const selectionWidth = i.selection ? widthOf(selectionName, selectionFont) + 2 * SELECTION_LABEL_PADDING[1] : 0;
  const labelRow = markFontSize + NOTE_LABEL_GAP;
  function selectionRow({ from, to }: { from: string; to: string }) {
    if (!i.noteSpans.length) return 0;
    const at = (x: string) => (xType === 'time' ? toMs(x) : categories.indexOf(x));
    const edge = xType === 'time' ? 0 : 0.5;
    const span = { from: at(from), to: at(to) };
    const pad = pxPerUnit > 0 ? Math.max(0, selectionWidth / pxPerUnit - Math.abs(span.to - span.from) - 2 * edge) / 2 : 0;
    const row = selectionLabelRow(span, i.noteSpans, i.noteLevels, { edge, pad });
    return row > 0 && gridTop >= 2 * (labelRow + SELECTION_LABEL_GAP) ? -1 : row;
  }
  const selectionChip = { color: palette.selection, fontSize: markFontSize, backgroundColor: palette.labelSurface, padding: SELECTION_LABEL_PADDING, borderRadius: 2 };
  /** A horizontal chart has rows above the band, not headroom: the label sits in the gap under the last selected row. */
  function horizontalSelectionLabel() {
    const ends = i.selection ? [categories.indexOf(i.selection.from), categories.indexOf(i.selection.to)] : [];
    return rowSelectionLabel(ends.length && Math.min(...ends) >= 0 ? Math.max(...ends) : null, selectionName, { ...selectionChip, ...selectionFont },
      selectionWidth);
  }
  function verticalSelectionLabel(selection: { from: string; to: string }) {
    return { ...selectionChip, padding: [...SELECTION_LABEL_PADDING], textBorderWidth: 0,
      position: ['50%', 0], align: 'center', verticalAlign: 'bottom', offset: [0, selectionRow(selection) * labelRow - SELECTION_LABEL_GAP] };
  }
  const selectionSpan = i.selection ? {
    name: selectionName,
    from: { [selectionAxis]: xValue(i.selection.from) },
    to: { [selectionAxis]: xValue(i.selection.to) },
  } : null;
  const selectedEnds = i.selection ? [i.selection.from, i.selection.to].map(x => (xType === 'time' ? toMs(x) : categories.indexOf(x))) as [number, number] : null;
  const selectedRange = selectedEnds?.every(end => Number.isFinite(end) && (xType === 'time' || end >= 0)) ? selectedEnds : null;
  const areas = [
    ...i.annotations.map((a, n) => [{ name: a.text, [horizontal ? 'yAxis' : 'xAxis']: xType === 'time' ? itemAt(i.noteSpans, n).from : itemAt(categories, itemAt(i.noteSpans, n).from), itemStyle: { color: palette.annotation, opacity: 0.14 }, label: { color: palette.annotationLabel, fontSize: markFontSize, offset: [0, itemAt(i.noteLevels, n) * (markFontSize + NOTE_LABEL_GAP)], width: noteWidths[n], overflow: 'truncate', ellipsis: '…' } }, { [horizontal ? 'yAxis' : 'xAxis']: xType === 'time' ? itemAt(i.noteSpans, n).to : itemAt(categories, itemAt(i.noteSpans, n).to) }]),
  ];
  // A segment label is hidden (ECharts' label layout has no hide switch: a zero font size draws nothing) when ECharts' own resolved boxes say it does not fit (width and height).
  const segmentLayout = (p: { labelRect: LabelRect; rect: LabelRect }) => (labelFitsSegment(p.labelRect, p.rect) ? {} : YIELDED);
  // The totals ride on an invisible scatter series: lanes put them at the lane span (one fixed column), a plain bar at its own end.
  function totalSeries(totals: ReadonlyMap<string, RowTotal>) {
    const missingText = (t: RowTotal) => formatText(COMPONENTS_MESSAGES.chartMissingTotal, lang, { items: t.missing.join(', ') });
    return {
      id: helperSeriesId('__total', takenSeriesIds), type: 'scatter', silent: false, animation: false, z: 4,
      // ECharts draws no label for a symbol of `none`, so the anchor is a 1px transparent dot.
      symbol: 'circle', symbolSize: 1, itemStyle: { color: 'transparent', opacity: 1 },
      // The tooltip renderer is picked once from the global tooltip model (a series-level `renderMode` is ignored) and HTML mode sets a formatter's string as innerHTML.
      // The tip carries series names from server data, so the formatter escapes them (#1879).
      tooltip: i.itemTooltipText ? { show: false } : { trigger: 'item', formatter: (p: { data?: { tip?: string } }) => escapeHtml(p.data?.tip ?? '') },
      label: { show: true, position: 'right', fontSize: markFontSize, fontWeight: 'bold', color: palette.totalText },
      data: categories.flatMap(x => {
        const t = totals.get(x);
        if (!t || !isDrawn(x)) return [];
        const text = textOf(x, t);
        const offset = [TOTAL_GAP + (t.partial ? PARTIAL_MARKER : 0), 0];
        return [{
          value: [lanes ? lanes.span : stackEnd(i.displayed, x), x],
          ...(t.partial ? {
            symbol: 'diamond', symbolSize: PARTIAL_MARKER, itemStyle: { color: 'transparent', borderColor: palette.totalText, borderWidth: 1.5 },
            tip: missingText(t), label: { show: true, position: 'right', offset, formatter: text, fontWeight: 'normal', fontStyle: PARTIAL_TOTAL_FONT_STYLE },
          } : { tooltip: { show: false }, label: { show: true, position: 'right', offset, formatter: text } }),
        }];
      }),
    };
  }
  // Like totals, row labels use transparent scatter anchors so they follow category zoom.
  const barEndLabelSeries = rowLabelFont && labelWidthOnCanvas > 0 ? {
    id: helperSeriesId('__rowLabel', takenSeriesIds), type: 'scatter', silent: true, animation: false, z: 4,
    symbol: 'circle', symbolSize: ROW_LABEL_ANCHOR_SIZE, itemStyle: { color: 'transparent', opacity: 1 },
    tooltip: { show: false },
    label: { show: true, position: 'right', distance: TOTAL_GAP, color: palette.totalText, ...rowLabelFont },
    // `text` is data as well as the formatter's result: a declared panel holds an equal drawing, and functions compare equal (#3771).
    data: rowLabelData.map(({ category, end, text }) => ({ value: [end, category], text, label: { formatter: () => text } })),
  } : undefined;
  const plotEmptyLabels = emptyLabels && barEndLabelSeries
    ? new Map([...emptyLabels].filter(([category]) => !i.rowLabels?.byCategory.has(category)))
    : emptyLabels;
  const categoryMarkSeries = categoryMarks?.byCategory.size ? {
    id: helperSeriesId('__categoryValueMark', takenSeriesIds), type: 'scatter', name: categoryMarks.label, silent: true, animation: false, z: 5,
    symbol: 'diamond', symbolSize: CATEGORY_MARK_SIZE, itemStyle: { color: palette.totalText, borderColor: palette.labelSurface, borderWidth: 1, opacity: 1 },
    data: [...categoryMarks.byCategory].map(([category, value]) => [value, category]),
  } : undefined;
  type TooltipPoint = { seriesId?: string; seriesIndex?: number; name?: string; dataIndex?: number; value?: unknown; marker?: string; axisValueLabel?: string };
  function tooltipRowLabel(category: string | undefined) {
    if (category === undefined) return undefined;
    // The Frame passes a live reader: the tooltip formatter outlives a held drawing whose labels changed (#3771).
    if (i.tooltipRowLabel) {
      const line = i.tooltipRowLabel(category);
      return line === undefined ? undefined : escapeHtml(line);
    }
    const { rowLabels } = i;
    if (!rowLabels) return undefined;
    const text = rowLabels.byCategory.get(category);
    return text === undefined ? undefined : escapeHtml(`${rowLabels.name}: ${text}`);
  }
  const slotMarksLookup = new Map<string, readonly BarSlotMark[]>();
  function itemTooltip(p: TooltipPoint) {
    const slotMark = p.seriesId ? slotMarksLookup.get(p.seriesId)?.[p.dataIndex ?? -1] : undefined;
    if (slotMark && slotMark.kind === 'null') {
      const names = slotMark.seriesIds.map(id => i.displayed.find(s => s.id === id)?.name ?? id).join(', ');
      const singleId = slotMark.seriesIds.length === 1 ? slotMark.seriesIds[0] : undefined;
      const absent = (singleId !== undefined ? i.absentText?.(singleId, slotMark.x) : undefined) ?? absentLabel('null', lang);
      const category = tooltipRowName(slotMark.x) ?? (xType === 'time' ? pointTimeText(slotMark.x) : slotMark.x);
      const rowLabel = tooltipRowLabel(slotMark.x);
      const detail = `${escapeHtml(category)} · ${escapeHtml(`${names}: ${absent}`)}`;
      return rowLabel === undefined ? detail : `${detail}<br/>${rowLabel}`;
    }
    const series = i.displayed.find(series => series.id === p.seriesId);
    const point = series?.points[p.dataIndex ?? series.points.findIndex(([x]) => x === p.name)];
    if (!series || !point || point[1] === null) return '';
    const [x, value] = point;
    const text = i.itemTooltipText?.(series.id, x, value);
    if (!text) return '';
    // ECharts provides the marker HTML from the rendered item's colour. The data text is escaped.
    const rowLabel = tooltipRowLabel(x);
    const detail = `${escapeHtml(text.category)} · ${p.marker ?? ''}${escapeHtml(text.detail)}`;
    return rowLabel === undefined ? detail : `${detail}<br/>${rowLabel}`;
  }
  const hasNotApplicable = i.displayed.some(series => series.notApplicable?.size);
  const tooltipRowName = i.tooltipRowName ?? ((x: string) => {
    if (x === other?.key) return other.groupLabel;
    return groups ? groupedRowText(groups, x) : undefined;
  });
  const notApplicableText = formatText(COMPONENTS_MESSAGES.chartNotApplicable, lang);
  /** The line that names the series lines an axis tooltip left out (#3499), in the axis-label colour (secondary text, as captions read). */
  const tooltipMore = (rest: number) => `<span style="color:${escapeHtml(theme.axisLabel.color)}">${escapeHtml(formatText(COMPONENTS_MESSAGES.chartTooltipMore, lang, { count: rest }))}</span>`;
  /** A value as the axis tooltip reads it: on the series' own axis and unit (a right-axis series, or one with its own unit); why it is absent without one. */
  function seriesTooltipValue(s: ChartSeries, v: number | null | undefined, x?: string) {
    if (v == null || !Number.isFinite(v)) return x === undefined ? absentLabel('null', lang) : i.absentText?.(s.id, x) ?? absentValueText(s, x, lang);
    const right = i.rightAxis && s.axis === 'right' ? i.rightAxis : null;
    const axis = right ?? i;
    const unit = i.tooltipSeriesUnit ? i.tooltipSeriesUnit(s.id) : s.unit?.trim();
    return valueWithUnit(axis.valueFormat(v), unit || axis.unit);
  }
  function seriesTooltipRow(index: number, name: string, value: string, extra = '', marker?: string) {
    const dot = marker || format.getTooltipMarker(itemAt(palette.series, index).fill);
    return `${dot}${escapeHtml(name)}: <strong>${escapeHtml(value)}</strong>${escapeHtml(extra)}`;
  }
  function rowTooltip(params: TooltipPoint[] | TooltipPoint) {
    const items = Array.isArray(params) ? params : [params];
    const liveApplicability = i.axisApplicability?.();
    const hasAbsences = liveApplicability ? liveApplicability.size > 0 : hasNotApplicable;
    const isAbsent = (s: ChartSeries, x: string) => (liveApplicability ? liveApplicability.get(s.id) : s.notApplicable)?.has(x) === true;
    let category: string | undefined;
    const rows: AxisTooltipRow[] = items.flatMap(p => {
      if (p.seriesIndex === categoryMarkSeriesIndex && Array.isArray(p.value) && typeof p.value[1] === 'string') {
        category ??= p.value[1];
        return [];
      }
      const index = i.displayed.findIndex(series => series.id === p.seriesId);
      const s = i.displayed[index];
      const point = s?.points[p.dataIndex ?? s.points.findIndex(([x]) => x === p.name)];
      if (!s || !point) return [];
      const [x, y] = point;
      category ??= x;
      const value = y === null && isAbsent(s, x) ? notApplicableText
        : (y === null ? emptyLabels?.get(x) : undefined) ?? seriesTooltipValue(s, y, x);
      const status = statuses.get(chartPointKey({ seriesId: s.id, x }));
      const bound = bounds && !i.previousIds.has(s.id) ? ` · ${boundText(bounds, x, v => valueWithUnit((i.boundFormat ?? i.valueFormat)(v), i.unit))}` : '';
      // The min/max outlines carry no text, so the tooltip names them (#3325).
      const e = y === null ? undefined : i.extremes?.get(s.id);
      const extreme = e?.min.x === x ? ` · ${formatText(COMPONENTS_MESSAGES.chartMin, lang)}` : e?.max.x === x ? ` · ${formatText(COMPONENTS_MESSAGES.chartMax, lang)}` : '';
      const pointPosition = y !== null && p.seriesIndex !== undefined && p.dataIndex !== undefined
        ? { seriesIndex: p.seriesIndex, dataIndex: p.dataIndex, category: xType === 'time' ? toMs(x) : x, value: y }
        : undefined;
      const extra = `${extreme}${status ? ` · ${statusText(status)}` : ''}${bound}`;
      return [{ value: y, point: pointPosition, html: seriesTooltipRow(index, s.name, value, extra, p.marker) }];
    });
    if (hasAbsences && category !== undefined) {
      const x = category;
      // ECharts can omit a series from axis params when it has no observation at this x.
      for (const [index, s] of i.displayed.entries()) {
        if (!isAbsent(s, x) || items.some(p => p.seriesId === s.id)) continue;
        const value = s.points.find(([key]) => key === x)?.[1];
        if (value == null) rows.push({ value: null, html: seriesTooltipRow(index, s.name, notApplicableText) });
      }
    }
    const mark = category === undefined ? undefined : categoryMarks?.byCategory.get(category);
    // The value mark is not a series line: it stays below the series lines and takes one of the fitted lines.
    const markRow = categoryMarks && mark !== undefined ? escapeHtml(`${categoryMarks.label}: ${valueWithUnit(i.valueFormat(mark), i.unit)}`) : undefined;
    const fixed = markRow === undefined ? [] : [markRow];
    const rowLabel = tooltipRowLabel(category);
    if (rowLabel !== undefined) fixed.push(rowLabel);
    // Group and remainder labels carry chart metadata. Other headers use the engine's axis label, including its time precision.
    const axisLabel = items.find(p => p.axisValueLabel !== undefined)?.axisValueLabel;
    let header: string | undefined;
    if (category !== undefined) {
      const label = tooltipRowName(category) ?? axisLabel ?? (xType === 'time' ? pointTimeText(category) : category);
      header = escapeHtml(label);
    }
    const layout = i.axisTooltip?.();
    const lines = layout ? layout.fit(rows, { horizontal, header, fixed, summary: tooltipMore })
      : [...(header === undefined ? [] : [header]), ...rows.map(row => row.html), ...fixed];
    return lines.join('<br/>');
  }
  const formatSegment = (value: number) => i.segmentText?.get(value) ?? i.valueFormat(value);
  const shareAxis = i.percent ? { max: SHARE_MAX } : {};
  const fitY = i.yFit && !horizontal && i.displayed.every(series => (series.kind ?? 'line') === 'line');
  /** The only shown series is a solid line: it gets a light area (#2725). */
  const only = i.displayed.length === 1 ? itemAt(i.displayed, 0) : undefined;
  const areaLine = !horizontal && only !== undefined && (only.kind ?? 'line') === 'line' && linePattern(only, i.previousIds.has(only.id)) === 'solid';
  /** Value labels inside a bar piece: the text token that reads on that fill, on a surface chip when the fill is outside the checked set. */
  const insideLabel = (n: number) => insideLabelStyle(itemAt(palette.segmentText, n), palette.labelSurface);
  const boundExtent = bounds?.extent;
  const dualScales = (() => {
    if (!i.rightAxis || horizontal || fitY || i.percent) return undefined;
    let hasLeft = false;
    let hasRight = false;
    let leftLow = 0;
    let leftHigh = 0;
    let leftInteger = true;
    let rightLow = 0;
    let rightHigh = 0;
    let rightInteger = true;
    const stackedPos = new Map<string, number>();
    const stackedNeg = new Map<string, number>();
    for (const series of i.displayed) {
      const isRight = series.axis === 'right';
      const isStackedBar = !!i.stacked && !isRight && (series.kind ?? 'line') === 'bar';
      for (const [x, v] of series.points) {
        if (typeof v !== 'number' || !Number.isFinite(v) || !inWindow(x)) continue;
        if (isRight) {
          hasRight = true;
          if (v < rightLow) rightLow = v;
          if (v > rightHigh) rightHigh = v;
          if (rightInteger && !Number.isInteger(v)) rightInteger = false;
        } else {
          hasLeft = true;
          if (v < leftLow) leftLow = v;
          if (v > leftHigh) leftHigh = v;
          if (leftInteger && !Number.isInteger(v)) leftInteger = false;
          if (isStackedBar) {
            const map = v >= 0 ? stackedPos : stackedNeg;
            const next = (map.get(x) ?? 0) + v;
            map.set(x, next);
            if (next < leftLow) leftLow = next;
            if (next > leftHigh) leftHigh = next;
          }
        }
      }
    }
    if (!hasLeft || !hasRight) return undefined;
    if (bounds) {
      let winStart = -Infinity;
      let winEnd = Infinity;
      if (xType === 'category') {
        if (visibleCategories) {
          winStart = categories.findIndex(c => visibleCategories.has(c));
          winEnd = categories.reduce((last, c, idx) => visibleCategories.has(c) ? idx : last, -1);
        } else {
          winStart = 0;
          winEnd = categories.length - 1;
        }
      } else if (zoomedAxis && timeBoundaries?.length) {
        const tMin = timeBoundaries[0] ?? 0;
        const tMax = timeBoundaries.at(-1) ?? tMin;
        const span = tMax - tMin;
        winStart = tMin + span * i.zoom[0] / 100;
        winEnd = tMin + span * i.zoom[1] / 100;
      }
      for (const seg of bounds.segments) {
        if (seg.end < winStart || seg.start > winEnd) continue;
        for (const end of [seg.lower, seg.upper]) {
          if (end === undefined || !Number.isFinite(end)) continue;
          if (end < leftLow) leftLow = end;
          if (end > leftHigh) leftHigh = end;
        }
      }
    }
    for (const ref of valueReferences) {
      if (ref < leftLow) leftLow = ref;
      if (ref > leftHigh) leftHigh = ref;
    }
    return alignedAxisPair(
      { low: leftLow, high: leftHigh, integer: leftInteger },
      { low: rightLow, high: rightHigh, integer: rightInteger },
    );
  })();
  /** A vertical value axis hides the labels that overlap (#3462): its ticks and extent stay ECharts'. */
  const valueAxis = { type: 'value', ...(dualScales ? dualScales.left : fitY ? { scale: true } : { min: valueMin }), ...shareAxis, ...axisName(valueAxisName), nameTextStyle: { align: 'right' }, splitLine: theme.splitLine, axisLabel: valueAxisLabel({}),
    ...(!dualScales && (boundExtent || valueReferences.length) ? {
      ...axisEnds(extent => Math.min(fitY ? extent.min : 0, extent.min, boundExtent?.min ?? Infinity, ...valueReferences),
        extent => Math.max(extent.max, boundExtent?.max ?? -Infinity, ...valueReferences)),
    } : {}),
  };
  // A row pitch or row groups reserve the gutter themselves; elsewhere the names take what they need of it.
  const rowNameRoom = groupLayout?.axisWidth ?? (i.rowPitch === undefined ? undefined : rowAxisLabelWidth(pitchGutter));
  const rowNames: FitNames = {
    ...(groups || other ? { names: categories.map(axisLabel) } : {}),
    ...(rowNameRoom === undefined ? {} : { reserved: true }),
    ...(i.rowPitch === undefined ? {} : { all: true }),
    ...(i.activeCategory === undefined ? {} : { bold: { row: active } }),
  };
  const foot = (least: number) => i.lowFoot && { foot: [least, GRID_BOTTOM] satisfies PlotFoot };
  const option = {
    // Row-pitch mode: no containLabel, so the category band is exactly height - top - bottom = rows × pitch and row i starts at top + i × pitch (the reveal maths relies on it).
    grid: groupLayout ? { left: groupLayout.gutter, right: gridRight, top: GRID_TOP, bottom: GRID_BOTTOM, ...(i.rowPitch === undefined && foot(LABEL_LINE)), containLabel: false, outerBoundsContain: 'axisLabel' } : horizontal && i.rowPitch !== undefined ? { left: pitchGutter, right: gridRight, top: GRID_TOP, bottom: GRID_BOTTOM, containLabel: false, outerBoundsContain: 'axisLabel' }
      : { left: GRID_LEFT, right: gridRight, top: gridTop, bottom: GRID_BOTTOM, ...foot(horizontal ? PLOT_EDGE : LABEL_LINE), ...(horizontal ? { containLabel: true } : { outerBoundsContain: 'axisLabel' }) },
    ...(fitY && i.axisBreak ? { graphic: [axisBreakGraphic(i.axisBreak, { left: 52, top: gridTop, bottom: GRID_BOTTOM }, { line: theme.axisLine.lineStyle.color, surface: palette.labelSurface }, i.lowFoot)] } : {}),
    tooltip: i.itemTooltipText ? {
      trigger: 'item', ...CHART_TOOLTIP_FIT, renderMode: 'html', textStyle: { fontSize: chartAxisFontSize() }, formatter: itemTooltip,
    } : {
      trigger: 'axis', ...CHART_TOOLTIP_FIT, textStyle: { fontSize: chartAxisFontSize() },
      formatter: rowTooltip,
      ...(i.axisTooltip ? {
        position: (point: [number, number], _params: unknown, dom: HTMLElement, _rect: unknown, sizes: { contentSize: [number, number] }) =>
          i.axisTooltip?.()?.position(point, sizes.contentSize, dom),
      } : {}),
      valueFormatter: (v: number | null) => (v === null || v === undefined ? absentLabel('null', lang) : valueWithUnit(i.valueFormat(v), i.unit)),
    },
    // Lane mode: ticks sit at scale intervals and cannot mark lane starts, so the numbers and the unit go; lane names are drawn by the overlay's markLine.
    xAxis: lanes ? { type: 'value', min: 0, max: lanes.span || undefined, axisLabel: { show: false }, axisTick: { show: false }, splitLine: { show: false } }
      : horizontal ? { type: 'value', ...(narrowHorizontalEnds ?? { min: markMin < 0 || valueReferences.length ? horizontalEnds.min : valueMin,
        ...(valueReferences.length ? { max: horizontalEnds.max } : {}) }),
        ...shareAxis, ...rowValueAxisName(valueAxisName, startGap),
        splitLine: theme.splitLine, ...valueAxisTicks } : timeBuckets
      ? { type: 'time', axisLine: categoryAxisLine, splitLine: { show: false }, ...(i.timeAxisLayout ?? createTimeAxisLayout())(timeBuckets, i.zoom, plotWidth) }
      : { type: 'category', data: categories, axisLine: categoryAxisLine, axisTick: { alignWithLabel: true },
        axisLabel: { height: GRID_BOTTOM - AXIS_LABEL_MARGIN, fitNames: { ...(other ? { names: categories.map(axisLabel) } : {}), reserved: true } satisfies FitNames } },
    yAxis: horizontal ? { type: 'category', data: categories, inverse: true, axisLine: categoryAxisLine, axisLabel: { ...(rowNameRoom === undefined ? {} : { width: rowNameRoom }), ...measuredAxisFont, ...horizontalAxisLabel, fitNames: rowNames }, axisTick: { alignWithLabel: true } } : i.rightAxis ? [valueAxis, rightValueAxis(rightAxisName, dualScales?.right)] : valueAxis,
    // Row-pitch mode: the inner scroller is the only viewport. A dataZoom window on top would make the selection summary, Brush and export ambiguous (ADR-0079).
    dataZoom: horizontal && i.rowPitch !== undefined ? [] : [{ type: 'inside', ...(horizontal ? { yAxisIndex: 0 } : { xAxisIndex: 0 }), ...(groups ? { filterMode: 'weakFilter' } : {}), start: i.zoom[0], end: i.zoom[1], zoomOnMouseWheel: 'shift', moveOnMouseMove: i.brushMode ? false : i.directRange ? 'shift' : true }],
    // A rowPitch chart is updated in place (`dataZoom: []` merges, #3669), and an update empties the series first, so its bars are drawn
    // again. With the 120 ms entry animation they would grow from zero on every selection, and a click or the second press of a
    // double-click on the bar misses until they are full again. Without it they stand at their place at once, as a rebuild drew them.
    ...(horizontal && i.rowPitch !== undefined ? { animationDuration: 0 } : {}),
    // Selection and annotation fills keep echarts-native opacity.
    brush: { ...(horizontal ? { yAxisIndex: 0 } : { xAxisIndex: 0 }), brushType: horizontal ? 'lineY' : 'lineX', brushMode: 'single', throttleType: 'debounce', throttleDelay: 120,
      brushStyle: { color: palette.brushFill, borderColor: palette.brushBorder } },
    toolbox: { show: false, feature: { brush: { type: [horizontal ? 'lineY' : 'lineX', 'clear'] } } },
    series: [
      ...i.displayed.flatMap((s, n) => {
        const kind = horizontal ? 'bar' : s.kind ?? 'line';
        const allBarEndsExposed = !i.stacked || lanes !== null || s === barSeries.at(-1);
        const color = kind === 'line' ? itemAt(palette.series, n).stroke : itemAt(palette.series, n).fill;
        const pattern = linePattern(s, i.previousIds.has(s.id));
        const extreme = horizontal ? i.extremes?.get(s.id) : undefined;
        const right = i.rightAxis && s.axis === 'right' ? i.rightAxis : null;
        const axis = right ?? i;
        const itemLine = i.itemTooltipText && kind === 'line';
        const showSymbols = itemLine || i.selectedPointKeys !== undefined && (lineSymbolShown(s.points.length)
          || s.points.some(([x]) => selectedPoints.has(chartPointKey({ seriesId: s.id, x }))));
        const hasStatus = statuses.size > 0;
        const hasSelected = selectedPoints.size > 0;
        const hasOther = other !== undefined;
        const hasHighlight = highlightedValues.size > 0;
        const barDecorations = hasSelected && kind === 'bar' ? new Map<number, SelectedBarDecoration>() : undefined;
        let barPaint: ReturnType<typeof selectedBarPaint> | undefined;
        const datum = (x: string, y: number | null, index: number) => {
          if (isNotApplicable(s, x, y)) return null;
          if (hasOther && x === other.key) {
            const itemStyle = { color: remainderFill };
            return { value: y, itemStyle, emphasis: { itemStyle }, ...(segments ? { label: insideLabelStyle({ color: palette.totalText, chip: true }, palette.labelSurface) } : {}) };
          }
          const isActive = active !== null && x === active;
          const mark = extreme ? (extreme.min.x === x ? 'min' : extreme.max.x === x ? 'max' : null) : null;
          const key = (hasStatus || hasSelected || hasHighlight) ? chartPointKey({ seriesId: s.id, x }) : '';
          const status = hasStatus && paintsStatusMarker(s, horizontal, statuses.get(key)) ? statuses.get(key) : undefined;
          const marker = status ? statusMarker(status) : undefined;
          const isSelected = hasSelected && y !== null && selectedPoints.has(key)
            && (kind !== 'bar' || barHasArea(y, Boolean(i.stacked && !lanes)));
          const text = isSelected && inWindow(x) && (!marker || (kind === 'bar' && i.stacked))
            ? i.selectedPointText?.get(selectedPointLabelKey(s.id, index)) ?? valueWithUnit(axis.valueFormat(y), s.unit?.trim() ? ownUnit(s.unit, axis.unit) : '')
            : undefined;
          const selectedPaint = isSelected && barDecorations ? (barPaint ??= selectedBarPaint(palette, color)) : undefined;
          const stackLabel = selectedPaint && i.stacked && text !== undefined
            ? { text, ink: selectedPaint.ink, series: s.name, fill: color } : undefined;
          const label = text !== undefined && !stackLabel ? {
            show: true, position: horizontal ? 'insideRight' : 'top', ...(horizontal ? insideLabel(n) : {}), text,
            formatter: (p: { data: { label: { text: string } } }) => p.data.label.text,
            // A bar whose row has a declared text at its end keeps its own value inside.
            ...(kind === 'bar' ? { fitValue: {
              text, inside: insideLabel(n), ...(barEndLabelSeries && i.rowLabels?.byCategory.has(x) ? {} : { outside: { color: palette.totalText } }),
              ...(horizontal ? {} : { first: 'outside' }), ...(selectedPaint ? { bleed: barSelectionBleed(selectedPaint.innerStroke) } : {}),
            } satisfies FitValue } : {}),
          } : undefined;
          const valueLabel = stackLabel && segments ? { show: false } : label;
          const hasOwnCue = isActive || mark || status;
          // The outline and selected value contrast against the opaque native fill.
          const selectedBlur = selectedPaint && i.emphasisFocus === 'series'
            ? { blur: { itemStyle: { opacity: 1 }, label: { opacity: 1 } } }
            : undefined;
          if (selectedPaint) barDecorations?.set(index, {
            label: stackLabel, replacesHighlight: Boolean(hasOwnCue), innerStroke: selectedPaint.innerStroke,
          });

          const highlightBar = kind === 'bar' && y !== null && highlightedValues.has(x);
          if (!hasOwnCue) {
            if (!isSelected) return y;
            // A native border insets ECharts' bar shape. Paint the selection separately.
            const itemStyle = kind === 'bar' ? { color, borderColor: itemAt(palette.series, n).stroke, borderWidth: 0 }
              : { borderColor: palette.selection, borderWidth: selectionRing(true) };
            const solidPoint = kind === 'line' ? { symbol: 'circle', symbolSize: CHART_MARKS.selectedPointSize } : {};
            return { value: y, ...(valueLabel ? { label: valueLabel } : {}), ...solidPoint, ...selectedBlur, itemStyle,
              emphasis: { itemStyle: kind === 'bar' ? { ...itemStyle, borderWidth: 1 } : itemStyle } };
          }
          const ordinaryBorder = marker ? { borderWidth: 0 } : { borderColor: itemAt(palette.series, n).stroke, borderWidth: 2 };
          const border = mark
            ? { borderColor: s.color === MIN_MAX_TOKENS[mark] ? palette.minMax.neutral : palette.minMax[mark], borderWidth: MIN_MAX_OUTLINE_WIDTH, borderType: mark === 'min' ? MIN_MAX_DASH : 'solid' }
            : ordinaryBorder;
          const pointLabel = marker ? { ...marker, position: 'insideRight', fitText: 'status' satisfies FitText } : valueLabel;
          // Leave room for the status ring and highlight inside the native border.
          if (highlightBar || (isSelected && kind === 'bar') || (marker && mark)) nativeBarBorders.set(key, border.borderWidth);
          // The active row keeps a series-coloured glow where a min/max outline takes its place.
          return { value: y, ...selectedBlur, itemStyle: {
            color: itemAt(palette.series, n).fill, ...border,
            ...(mark && isActive ? { shadowBlur: 6, shadowColor: itemAt(palette.series, n).stroke } : {}),
          }, emphasis: { itemStyle: isSelected && kind === 'bar' ? { ...border, color } : border }, ...(pointLabel ? { label: pointLabel } : {}) };
        };
        const real = {
          id: s.id, name: s.name, type: kind,
          ...(kind === 'bar' ? { sdkMark: lanes !== null ? ('bar-lane' as const) : ('bar' as const) } : {}),
          ...(kind === 'bar' && lanes !== null ? { zeroStub: true } : {}),
          ...(kind === 'bar' && !horizontal ? { barMaxWidth: barMaxWidthFor(false), barMinWidth: COLUMN_MIN_WIDTH } : {}),
          // Hover updates replace series. Apply and clear emphasis without replaying entrance motion.
          ...(i.highlightedValues !== undefined ? { animation: false } : {}),
          stack: kind === 'bar' ? (i.stacked ? 'total' : undefined) : (i.explicitStack ? 'line-total' : undefined),
          // Over 12 points they show on hover only; a series with a selected point keeps them, since its label rides on the symbol.
          showSymbol: showSymbols, symbolSize: 5, connectNulls: false,
          ...(itemLine ? { showAllSymbol: true } : {}),
          ...(kind === 'line' && s.step ? { step: s.step } : {}),
          lineStyle: { ...(kind === 'line' ? { color } : {}), width: pattern === 'solid' ? CHART_MARKS.lineWidth : CHART_MARKS.patternLineWidth, type: pattern },
          itemStyle: { color: itemAt(palette.series, n).fill, ...(kind === 'bar' ? { borderRadius: allBarEndsExposed ? barRadius(horizontal, 1) : 0 } : {}) },
          ...(kind === 'line' && (i.areaFill ?? areaLine) ? { areaStyle: { opacity: CHART_MARKS.singleLineAreaOpacity } } : {}),
          // Hover marks the target series only: a wider line or a series-coloured bar edge; others keep their look unless the chart opts into dimming (#2342, #2736).
          emphasis: { focus: i.emphasisFocus ?? 'none', ...(kind === 'line'
            ? { lineStyle: { width: (pattern === 'solid' ? CHART_MARKS.lineWidth : CHART_MARKS.patternLineWidth) + CHART_MARKS.hoverLineWidthGain } }
            : { itemStyle: { borderColor: itemAt(palette.series, n).stroke, borderWidth: 1 } }) },
          // The tooltip's own formatter is the left axis'; a right series reads its unit and format.
          ...(right ? { yAxisIndex: 1 } : {}),
          ...(right || s.unit?.trim() ? { tooltip: { valueFormatter: (v: number | null) => seriesTooltipValue(s, v) } } : {}),
          ...(segments && kind === 'bar' ? {
            label: { show: true, position: 'inside', fontSize: markFontSize, ...insideLabel(n), formatter: (p: { value: unknown }) => (typeof p.value === 'number' ? formatSegment(p.value) : '') },
          } : {}),
          ...(segments && kind === 'bar' ? {
            fitText: 'segment' satisfies FitText,
            // The rich glyph identifies the rendered status even when category zoom filters and renumbers the rows.
            labelLayout: (p: { text: string; labelRect: LabelRect; rect: LabelRect }) => p.text.startsWith('{status|') ? {} : segmentLayout(p),
          } : {}),
          data: s.points.map(([x, y], index) => {
            const base = datum(x, y, index);
            const point = kind === 'bar' && base !== null && y && (!allBarEndsExposed || y < 0) && roundsEnd(s, x, y, index)
              ? typeof base === 'object'
                ? { ...base, value: y, itemStyle: { ...base.itemStyle, borderRadius: barRadius(horizontal, y) } }
                : { value: y, itemStyle: { borderRadius: barRadius(horizontal, y) } }
              : base;
            if (isTime) return typeof point === 'object' && point !== null ? { ...point, value: [toMs(x), y] } : [toMs(x), y];
            if (i.markContinuity) return typeof point === 'object' && point !== null ? { ...point, id: x } : { id: x, value: point };
            return point;
          }),
        };
        if (barDecorations?.size) selectedBars.set(s.id, barDecorations);
        // Transparent, silent, no emphasis and out of the axis tooltip (`tooltip.show === false`, ECharts 6): it only pushes the next piece to its lane start.
        const spacer = lanes && n > 0 ? [{
          id: helperSeriesId(`__spacer-${n}`, takenSeriesIds), type: 'bar', stack: 'total', silent: true, tooltip: { show: false }, emphasis: { disabled: true },
          itemStyle: { color: 'transparent', opacity: 1 }, data: lanes.spacers[n - 1],
        }] : [];
        return [...spacer, real];
      }),
      ...barStatusBackingSeries(i, statuses, lanes, highlightedValues, nativeBarBorders, takenSeriesIds, roundsEnd, selectedBars),
      ...barSlotMarksSeries(i, lanes, categories, theme, takenSeriesIds, slotMarksLookup),
      ...lineStatusSeries(i, statuses, highlightedValues, takenSeriesIds),
      ...(bounds ? boundSeries(bounds, takenSeriesIds) : []),
      ...(totalTexts ? [totalSeries(totalTexts)] : []),
      ...(barEndLabelSeries ? [barEndLabelSeries] : []),
      ...(categoryMarkSeries ? [categoryMarkSeries] : []),
      ...(plotEmptyLabels?.size ? [emptyCategorySeries(categories, plotEmptyLabels, theme.axisLabel.color)] : []),
      ...(groups && groupLayout ? [rowGroupSeries(groups.header, groupLayout, theme.axisLabel.color, theme.separator, takenSeriesIds)] : []),
      ...(groups && groupLayout?.rowCut ? [rowLabelSeries(groups, groupLayout, categories, theme.axisLabel.color, takenSeriesIds, axisLabel)] : []),
      // The band stays under the marks; its label is drawn by the raised layer below (#4522).
      ...(selectionSpan || i.markContinuity ? [{
        id: helperSeriesId('__selectionBand', takenSeriesIds),
        ...selectionBand(selectedRange, { horizontal, category: xType !== 'time' }, { fill: palette.selection, opacity: CHART_MARKS.rangeBandOpacity }),
      }] : []),
      {
        id: helperSeriesId('__overlay', takenSeriesIds), type: 'line', data: [], silent: true, symbol: 'none',
        markArea: { silent: true, fitText: 'reference' satisfies FitText, data: [...areas, ...(references.markArea?.data ?? [])] },
        markLine: lanes ? laneMarkLine(lanes, theme, i.chartWidth - (groupLayout?.gutter ?? (i.rowPitch !== undefined ? pitchGutter : 52)) - gridRight)
          : references.markLine,
      },
      // A markArea draws at z 1, under bars (z 2), and a label shares its area's z. This layer paints no fill and lifts only the text,
      // so the bars keep their colour and reference areas stay behind them. A continuity chart keeps the layer so its series list is stable.
      ...(selectionSpan || i.markContinuity ? [{
        id: helperSeriesId('__selectionLabel', takenSeriesIds), z: SELECTION_LABEL_Z,
        ...(horizontal ? horizontalSelectionLabel() : {
          type: 'line', data: [], silent: true, symbol: 'none',
          markArea: {
            silent: true, z: SELECTION_LABEL_Z,
            data: selectionSpan && i.selection ? [[{ name: selectionSpan.name, ...selectionSpan.from, itemStyle: { color: 'transparent' }, label: verticalSelectionLabel(i.selection) }, selectionSpan.to]] : [],
          },
        }),
      }] : []),
    ],
  };
  const categoryMarkSeriesIndex = categoryMarkSeries ? option.series.indexOf(categoryMarkSeries) : -1;
  return option;
}

/** The right value axis: its own scale from 0, no grid lines (the left axis owns them), its unit above the labels. */
function rightValueAxis(name: string, scale?: { min: number; max: number; interval: number }) {
  return { type: 'value', ...(scale ?? { min: 0 }), position: 'right', ...axisName(name), nameTextStyle: { align: 'left' }, splitLine: { show: false }, axisLabel: valueAxisLabel({}) };
}

/** A separator at every lane start with the series name under the plot, cut to its lane's pixel width. Reference markLines are ignored in lane mode: x is no longer one value scale. */
function laneMarkLine(lanes: LaneLayout, theme: ReturnType<typeof chartTheme>, plotWidth: number) {
  if (lanes.span <= 0) return undefined;
  const pxPerUnit = Math.max(0, plotWidth) / lanes.span;
  return {
    silent: true, symbol: 'none', animation: false,
    lineStyle: { color: theme.separator, type: 'dotted', width: 1 },
    data: lanes.lanes.map(lane => ({
      name: lane.name, xAxis: lane.start,
      label: { show: true, formatter: lane.name, position: 'start', align: 'left', fontSize: chartMarkFontSize(), color: theme.axisLabel.color, width: Math.max(MIN_LANE_LABEL_PX, lane.width * pxPerUnit), overflow: 'truncate', ellipsis: '…' },
    })),
  };
}

/**
 * Draws bar slot marks for M1 (#4560 B1, B2, B3): a low 1px dashed box in `text-muted` for null bar slots (and all-null stacks),
 * and a 2px neutral baseline line for all-0 stacks (including percent). Uses the unified `resolveBarSlotRect` geometry, respects
 * each series' value axis (left/right), clips to the plot, and answers hover in item-tooltip mode while staying unclickable.
 */
function barSlotMarksSeries(
  input: ChartOptionInput,
  lanes: LaneLayout | null,
  categories: readonly string[],
  theme: ReturnType<typeof chartTheme>,
  takenSeriesIds: Set<string>,
  lookup: Map<string, readonly BarSlotMark[]>,
) {
  const { marks } = collectBarSlotMarks(input.displayed, input.rawDisplayed ?? input.displayed, {
    stacked: Boolean(input.stacked),
    lanes: lanes !== null,
    percent: Boolean(input.percent),
    horizontal: input.horizontal,
    xType: input.xType,
    categories,
  });
  if (!marks.length) return [];
  const categoryIndex = new Map(categories.map((x, idx) => [x, idx]));
  const bars = input.displayed.filter(s => input.horizontal || s.kind === 'bar');
  const times = input.xType === 'time' ? [...new Set(bars.flatMap(s => s.points.map(([x]) => toMs(x))))].sort((a, b) => a - b) : [];
  const interval = minTimeInterval(times);
  // eslint-disable-next-line shadcn/no-raw-colors -- CSS variable name for token(), not a class
  const muted = token('text-muted');
  const neutral = theme.axisLine.lineStyle.color;
  const dash = [...CHART_MARKS.nullBoxDash];
  const hoverable = Boolean(input.itemTooltipText);

  const byAxis = new Map<'left' | 'right', BarSlotMark[]>();
  for (const mark of marks) {
    const axis = input.rightAxis && !input.horizontal && mark.axis === 'right' ? 'right' : 'left';
    const list = byAxis.get(axis) ?? [];
    list.push(mark);
    byAxis.set(axis, list);
  }

  return [...byAxis.entries()].flatMap(([axis, axisMarks]) => {
    const kept: BarSlotMark[] = [];
    const data = axisMarks.flatMap(mark => {
      const pos = input.xType === 'time' ? toMs(mark.x) : categoryIndex.get(mark.x);
      if (pos === undefined || !Number.isFinite(pos)) return [];
      const idx = kept.length;
      kept.push(mark);
      return [{ value: input.horizontal ? [0, pos, idx] : [pos, 0, idx] }];
    });
    if (!data.length) return [];
    const id = helperSeriesId(axis === 'right' ? '__slotMarks-right' : '__slotMarks', takenSeriesIds);
    lookup.set(id, kept);
    const hasHoverableNull = hoverable && kept.some(m => m.kind === 'null');
    return [{
      id,
      type: 'custom' as const,
      silent: !hasHoverableNull,
      animation: false,
      clip: true,
      tooltip: { show: hasHoverableNull },
      z: 3,
      ...(axis === 'right' ? { yAxisIndex: 1 } : {}),
      encode: input.horizontal ? { x: 0, y: 1 } : { x: 0, y: 1 },
      data,
      renderItem: (
        params: { coordSys?: { x?: number; y?: number; width?: number; height?: number } },
        api: {
          value: (dim: number) => unknown;
          coord: (at: number[]) => number[];
          size?: (val: number[]) => number[];
          barLayout?: (o: object) => { width: number; offset: number }[];
        },
      ) => {
        const idx = Number(api.value(2));
        const mark = kept[idx];
        if (!mark) return;
        const category = Number(api.value(input.horizontal ? 1 : 0));
        const plotSpan = input.horizontal ? (params.coordSys?.width ?? CHART_MARKS.nullBoxDepth) : (params.coordSys?.height ?? CHART_MARKS.nullBoxDepth);
        const minLen = mark.kind === 'zero'
          ? CHART_MARKS.barMinLength
          : Math.min(CHART_MARKS.nullBoxDepth, Math.max(CHART_MARKS.barMinLength, plotSpan - 2));
        const rect = resolveBarSlotRect(api, params.coordSys, {
          category,
          start: 0,
          end: 0,
          count: mark.count,
          slot: mark.slot,
          horizontal: input.horizontal,
          singleTime: times.length <= 1,
          interval,
          minLen,
        });
        if (!rect) return;
        if (mark.kind === 'zero') {
          return { type: 'rect', silent: true, extra: { slotKind: 'zero' }, shape: rect, style: { fill: neutral } };
        }
        // Inset the 1px stroke strictly inside the slot rectangle so narrow slots are never widened past the bar's edges.
        const insetX = rect.width >= 1 ? 0.5 : rect.width / 2;
        const insetY = rect.height >= 1 ? 0.5 : rect.height / 2;
        const shape = {
          x: rect.x + insetX,
          y: rect.y + insetY,
          width: Math.max(0, rect.width - 2 * insetX),
          height: Math.max(0, rect.height - 2 * insetY),
        };
        const isSilent = !hoverable;
        return {
          type: 'rect',
          silent: isSilent,
          ...(isSilent ? {} : { cursor: 'default' }),
          extra: { slotKind: 'null' },
          shape,
          style: { fill: isSilent ? 'none' : 'rgba(0,0,0,0)', stroke: muted, lineWidth: 1, lineDash: dash },
        };
      },
    }];
  });
}
