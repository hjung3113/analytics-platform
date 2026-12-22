import { format, type EChartsCoreOption } from 'echarts/core';
import { formatText, type Lang } from '@ap/kernel';
import type { ThemeColorToken } from '@ap/ui/theme';
import { COMPONENTS_MESSAGES } from '../messages';
import { isNotApplicable } from './chartApplicability';
import { REMAINDER_COLOR } from './categoryTopN';
import { CHART_TOOLTIP_FIT, chartTheme, strokeToken, token } from './EChart';
import { kindItemTooltip } from './kindItemTooltip';
import { boundSeries, boundText, projectChartBounds, type ChartBounds, type ChartBoundLabels } from './chartBounds';
import { lineStatusSeries } from './linePointStatus';
import { noteLabelWidths, selectionLabelRow } from './annotationLayout';
import { rowSelectionLabel } from './rowSelectionLabel';
import { selectionBand } from './selectionBand';
import { GRID_BOTTOM, GRID_TOP, rowAxisLabelWidth, rowLabelGutter, SHARE_MAX, SHARE_UNIT } from './analysisChartGeometry';
import { toMs, unknownLabel, percent } from './analysisChartShared';
import { itemAt, lastAt } from '../itemAt';
import type { HistogramBin, HistogramSpec } from './AnalysisChart';
import type { ChartRow } from './analysisChartData';
import { chartDiagnostic } from './analysisChartData';
import type { ChartSeries } from './AnalysisChartFrame';
import { chartPointKey, statusBorderColor, statusColor, statusKey, statusMarker, statusText, type ChartStatus } from './chartStatus';
import { escapeHtml } from './chartText';
import { barStatusBackingSeries, type SelectedLineValue } from './chartStatusBacking';
import { barHasArea, barSelectionBleed, selectedBarPaint, type SelectedBarDecoration } from './barSelectionPaint';
import { groupedRowText, MIN_LABEL_TEXT, MIN_PLOT_WIDTH, rowGroupLayout, rowGroupSeries, rowLabel, rowLabelSeries, type ChartRowGroups } from './chartRowGroups';
import { emptyCategoryLabels, emptyCategorySeries } from './chartEmptyCategories';
import { helperSeriesId } from './helperSeriesId';
import type { AxisTooltip, AxisTooltipRow } from './chartAxisTooltip';
import type { Selection } from './useChartRange';
import { laneLayout, type LaneLayout, type SeriesExtremes } from './chartLanes';
import { ACTIVE_ROW_FONT_WEIGHT, rowAxisFont, axisBreakGraphic, barRadius, chartAxisFontSize, chartFontFamily, chartMarkFontSize, CHART_MARKS, lineSymbolShown, MIN_MAX_DASH, MIN_MAX_OUTLINE_WIDTH, MIN_MAX_TOKENS, rangeBandFill, selectionRing } from './chartMarks';
import { chartTextLineHeight, measureChartText } from './chartTextMeasure';
import type { ProjectedRowLabels } from './projectCategoryVisibility';
import { insideLabelStyle, labelFitsSegment, labelWidth, segmentLabelStyle, shortNumber, stackEnd, type LabelRect, type RowTotal, type ValueLabels } from './chartValueLabels';
import { frameReferenceLines, verticalLines, isFiniteReferenceMark, referenceBandData, referenceLineOption, referenceMarkOptions, referenceValues, type ChartReferenceMark } from './referenceMarks';
import { axisEnds, valueAxisLabel } from './valueAxis';
import { DEFAULT_TICKS, fittedValueAxisTicks, MIN_TICK_PITCH } from './valueAxisTicks';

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
const AXIS_NAME_GAP = 15;
/** Histogram numeric axis uses the same sparse tick budget as the frame. */
export function buildHistogramOption({ spec, bins, rows, countLabel, selectedKey }: {
  spec: HistogramSpec; bins: HistogramBin[]; rows: ChartRow[]; countLabel: string; selectedKey?: string;
}): EChartsCoreOption {
  const theme = chartTheme();
  const ids = new Set<string>();
  const declared = spec.referenceMarks ?? spec.referenceLines?.map<ChartReferenceMark>(line => ({ ...line, type: 'line', axis: 'x' })) ?? [];
  const references = declared.filter(mark => {
    const id = mark.type === 'line' ? mark.id : undefined;
    if (!isFiniteReferenceMark(mark) || (id !== undefined && ids.has(id))) {
      chartDiagnostic('histogram: non-finite or duplicate reference mark dropped');
      return false;
    }
    if (id !== undefined) ids.add(id);
    return true;
  });
  let min = bins[0]?.start ?? 0; let max = bins.at(-1)?.end ?? 1;
  for (const value of referenceValues(references, 'x', { bandExtent: 'optional' })) { min = Math.min(min, value); max = Math.max(max, value); }
  if (min < (bins[0]?.start ?? 0) || max > (bins.at(-1)?.end ?? 1)) {
    const span = { min, max }; const xEnds = axisEnds(extent => extent.min, extent => extent.max);
    min = xEnds.min(span); max = xEnds.max(span);
  }
  const yReferences = referenceValues(references, 'y', { bandExtent: 'required' });
  const bands = referenceBandData(theme, references);
  const sharedMax = spec.yMax !== undefined && Number.isFinite(spec.yMax) && spec.yMax > 0
    ? Math.max(spec.yMax, ...bins.map(bin => bin.count), ...yReferences) : undefined;
  // Rounded by itself, so histograms that share a maximum keep one scale whatever else each of them marks.
  const fixedMax = sharedMax === undefined ? undefined : axisEnds(() => 0, extent => extent.max).max({ min: 0, max: sharedMax });
  const continuity = spec.markContinuity;
  const lines = referenceLineOption(theme, references, { histogramMidpoint: min / 2 + max / 2 });
  const yMin = Math.min(0, ...yReferences);
  const ends = axisEnds(() => yMin, extent => sharedMax ?? Math.max(extent.max, ...yReferences));
  const statusPeaks: { bin: HistogramBin; status: ChartStatus }[] = [];
  for (const [i, bin] of bins.entries()) {
    const status = itemAt(rows, i).status;
    if (!status) continue;
    const previous = rows[i - 1]?.status;
    if (previous && itemAt(bins, i - 1).end === bin.start && statusKey(previous) === statusKey(status)) {
      if (bin.count > lastAt(statusPeaks).bin.count) statusPeaks[statusPeaks.length - 1] = { bin, status };
    } else statusPeaks.push({ bin, status });
  }
  return {
    ...(continuity ? { dataZoom: [] } : {}),
    grid: { top: 32, bottom: 56, left: 40, right: 40, outerBoundsMode: 'same', outerBoundsContain: 'axisLabel' },
    tooltip: kindItemTooltip<{ dataIndex: number; seriesIndex?: number }>(p => {
      if (p.seriesIndex !== undefined && p.seriesIndex !== 0) return undefined;
      const row = rows[p.dataIndex];
      if (!row) return undefined;
      return [`${row.label} ${spec.xUnit}`, `${countLabel}: ${row.value}`, percent(row.share ?? 0), row.status ? statusText(row.status) : undefined];
    }),
    xAxis: { type: 'value', min, max, ...(continuity ? { animation: false } : {}), name: `${spec.xLabel} (${spec.xUnit})`, nameLocation: 'middle', nameGap: 32,
      splitNumber: DEFAULT_TICKS, axisLine: theme.axisLine, axisLabel: { ...theme.axisLabel, hideOverlap: true }, splitLine: { show: false } },
    yAxis: { type: 'value', min: yReferences.length ? ends.min : yMin,
            ...(fixedMax !== undefined || yReferences.length ? { max: fixedMax ?? ends.max } : {}),
      ...(continuity ? { animation: false } : {}),
      minInterval: 1, name: countLabel,
      // The second label row uses the space above the axis, so the name moves into the empty margin beside it.
      ...(verticalLines(references).length > 1 ? { nameLocation: 'middle', nameGap: 32 } : {}), axisLine: theme.axisLine, axisLabel: valueAxisLabel(theme.axisLabel), splitLine: theme.splitLine },
    series: [
      { type: 'custom', ...(continuity ? { id: 'histogram-bins' } : {}), clip: true, emphasis: { disabled: true }, encode: { x: [0, 1], y: 2 },
        renderItem: (params: { dataIndex: number }, api: { value: (dimension: number) => unknown; coord: (point: unknown[]) => number[]; visual: (key: string) => string }) => {
          const [left, top] = api.coord([api.value(0), api.value(2)]);
          const [right, baseline] = api.coord([api.value(1), 0]);
          const selected = selectedKey !== undefined && rows[params.dataIndex]?.key === selectedKey;
          const width = Math.max(0, (right ?? NaN) - (left ?? NaN));
          const height = Math.max(0, (baseline ?? NaN) - (top ?? NaN));
          return { type: 'rect', shape: { x: left, y: top, width, height },
            ...(continuity ? { transition: ['shape'] } : {}),
            style: { fill: api.visual('color'), ...(selected ? { stroke: token('chart-selection-outline'), lineWidth: selectionRing(selected) } : {}) } };
        },
        data: bins.map((bin, i) => {
          const { key, status } = itemAt(rows, i);
          return { ...(continuity ? { id: key } : {}), value: [bin.start, bin.end, bin.count], itemStyle: { color: status ? statusColor(status) : token('chart-series-1') } };
        }),
        ...(!continuity || lines.data?.length ? { markLine: lines } : {}),
        ...(bands.length ? { markArea: { silent: true, data: bands } } : {}),
      },
      ...(!continuity || statusPeaks.length ? [{ type: 'scatter', ...(continuity ? { id: 'histogram-status' } : {}), silent: true, tooltip: { show: false }, symbolSize: 0, z: 3,
        data: statusPeaks.map(({ bin, status }) => ({
          value: [bin.start + (bin.end - bin.start) / 2, bin.count], label: { ...statusMarker(status), position: 'top' },
        })) }] : []),
    ],
  };
}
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
  bounds?: ChartBounds;
  boundLabels?: ChartBoundLabels;
  rowGroups?: ChartRowGroups;
  statuses?: ReadonlyMap<string, ChartStatus>;
  emphasisFocus?: 'series' | 'none';
  displayed: readonly ChartSeries[];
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
  lang: Lang;
  stacked: boolean | undefined;
  /** An approved stackMode request enables line stacking and has aligned time data. */
  explicitStack?: boolean;
  areaFill?: boolean;
  palette: ChartPalette;
  /** Stable and live: the tooltip calls it when it opens, so a consumer's new `valueFormat` never rebuilds the option. */
  valueFormat: (v: number) => string;
  /** Read hover-only metadata from the current Frame by series ID or category key. */
  tooltipSeriesUnit?: (seriesId: string) => string | undefined;
  tooltipRowName?: (category: string) => string | undefined;
  /** Plain `name: text` tooltip line of a declared row label (`horizontal.rowLabels`); the Frame passes a live reader. */
  tooltipRowLabel?: (category: string) => string | undefined;
  /** Item mode resolves the installed option's raw index to a point before reading its live metadata. */
  itemTooltipText?: (seriesId: string, x: string, value: number) => { category: string; detail: string } | undefined;
  /** Axis mode reads membership from the current projection even when the installed drawing is retained. */
  axisApplicability?: () => ReadonlyMap<string, ReadonlySet<string>>;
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
  /** Each total's text under the render's own formatter: the text and the grid room are built from it, not from the lazy `valueFormat`. */
  totalText?: ReadonlyMap<string, string>;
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

const HOUR_MS = 3_600_000;
const CATEGORY_MARK_SIZE = 8;
const DAY_MS = 24 * HOUR_MS;
const SHORTEST_MONTH_MS = 28 * DAY_MS;
const HOUR_TICK_STEPS = [1, 2, 3, 4, 6, 8, 12, 24].map(hours => hours * HOUR_MS);
const DAY_TICK_STEPS = [1, 2, 7, 14].map(days => days * DAY_MS);
const MONTH_TICK_STEPS = [1, 2, 3, 6, 12];

function minimumGap(values: readonly number[]) {
  let step = Infinity;
  for (let index = 1; index < values.length; index++) {
    step = Math.min(step, itemAt(values, index) - itemAt(values, index - 1));
  }
  return step;
}

type TimeBuckets = {
  boundaries: number[];
  step?: number;
  calendar?: { boundaries: number[]; step: number; inferred: boolean };
};

export function timeBucketStep(series: readonly Pick<ChartSeries, 'points'>[]): TimeBuckets {
  const values = new Set<string>();
  for (const { points } of series) {
    for (const [x] of points) values.add(x);
  }
  const boundaries = [...values].map(toMs).sort((a, b) => a - b);
  const buckets: TimeBuckets = { boundaries };
  if (boundaries.length > 1) {
    const step = minimumGap(boundaries);
    buckets.step = step;
    if (step >= DAY_MS) {
      const months = boundaries.map(monthIndex);
      // Calendar-month buckets have unequal millisecond spans and at most one boundary per month.
      const monthly = step >= SHORTEST_MONTH_MS && new Set(months).size === months.length;
      if (monthly) {
        buckets.calendar = { boundaries, step: minimumGap(months), inferred: true };
      } else {
        // For a coarse grid on shorter buckets, keep the first on-phase boundary of each month.
        const first = itemAt(boundaries, 0);
        const monthStarts = new Map<number, number>();
        for (const [index, value] of boundaries.entries()) {
          const month = itemAt(months, index);
          if ((value - first) % step === 0 && !monthStarts.has(month)) monthStarts.set(month, value);
        }
        buckets.calendar = { boundaries: [...monthStarts.values()], step: 1, inferred: false };
      }
    }
  }
  // Recomputed on every option build: a cache keyed by array identity would keep stale ticks when points change in place.
  return buckets;
}

function monthIndex(value: number) {
  const date = new Date(value);
  return date.getUTCFullYear() * 12 + date.getUTCMonth();
}

function niceTickStep(ladder: readonly number[], bucketStep: number, minStep: number) {
  if (minStep <= bucketStep) return bucketStep;
  return ladder.find(candidate => candidate >= minStep && candidate % bucketStep === 0);
}

function lowerBound(values: readonly number[], target: number) {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (itemAt(values, middle) < target) low = middle + 1;
    else high = middle;
  }
  return low;
}

// ECharts dataZoom rounds percent endpoints to the nearest ordinal index or millisecond.
function zoomEndpoint(first: number, last: number, percent: number) {
  return Number((first + (last - first) * (percent / 100)).toFixed(0));
}

function timeAxisTicks({ step, boundaries, calendar }: TimeBuckets, zoom: readonly [number, number], width: number) {
  if (!boundaries.length) return { axisLabel: { hideOverlap: true } };
  if (step === undefined) {
    const customValues = [boundaries[0]];
    return { axisTick: { customValues }, axisLabel: { hideOverlap: true, customValues } };
  }

  const first = itemAt(boundaries, 0);
  const span = lastAt(boundaries) - first;
  const minStep = span * (zoom[1] - zoom[0]) / 100 * MIN_TICK_PITCH / Math.max(width, 1);
  // Round the window as ECharts' dataZoom does (nearest millisecond, `toFixed(0)`), so the slice and the fallback test see exactly the
  // ticks the engine keeps: no edge bucket is dropped, and no clipped candidate suppresses the fallback.
  const from = zoomEndpoint(first, lastAt(boundaries), zoom[0]);
  const to = zoomEndpoint(first, lastAt(boundaries), zoom[1]);
  const visible = (values: readonly number[]) => values.slice(lowerBound(values, from), lowerBound(values, to + 1));
  let customValues: number[];
  let formatter = '{yyyy}-{MM}-{dd}';
  if (calendar && (calendar.inferred || minStep > Math.max(step, lastAt(DAY_TICK_STEPS)))) {
    const minMonths = minStep / SHORTEST_MONTH_MS;
    const tickMonths = niceTickStep(MONTH_TICK_STEPS, calendar.step, minMonths)
      ?? Math.ceil(minMonths / calendar.step) * calendar.step;
    const firstMonth = monthIndex(first);
    customValues = visible(calendar.boundaries).filter(value => (monthIndex(value) - firstMonth) % tickMonths === 0);
    if (!customValues.length) {
      const observed = visible(boundaries);
      if (observed.length) {
        const anchorMonth = monthIndex(itemAt(observed, 0));
        const ticksByMonth = new Map<number, number>();
        for (const value of observed) {
          const month = monthIndex(value);
          if ((month - anchorMonth) % tickMonths === 0 && !ticksByMonth.has(month)) ticksByMonth.set(month, value);
        }
        customValues = [...ticksByMonth.values()];
      }
    }
    formatter = '{yyyy}-{MM}';
  } else {
    const ladder = step < DAY_MS ? HOUR_TICK_STEPS : DAY_TICK_STEPS;
    const tickStep = niceTickStep(ladder, step, minStep) ?? Math.ceil(minStep / step) * step;
    // The encoding uses UTC digits for wall-clock time. Use its midnight grid when the buckets share that phase.
    const anchor = DAY_MS % tickStep === 0 && first % step === 0 ? 0 : first;
    const observed = visible(boundaries);
    customValues = observed.filter(value => (value - anchor) % tickStep === 0);
    if (!customValues.length && observed.length) {
      customValues = observed.filter(value => (value - itemAt(observed, 0)) % tickStep === 0);
    }
  }
  return {
    minInterval: step,
    axisTick: { customValues },
    axisLabel: { hideOverlap: true, customValues, ...(step >= DAY_MS ? { formatter } : {}) },
  };
}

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

export function buildChartOption(i: ChartOptionInput): EChartsCoreOption {
  const { horizontal, xType, categories, palette, lang } = i;
  const markFontSize = chartMarkFontSize();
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
  const highlightRowLabel = (key: string, label: string) => key === active ? `{active|${label}}` : label;
  // ECharts passes the category key to the formatter. Keep the rendered text in the option as well so drawing equality sees renames.
  const categoryLabels = horizontal && (groups || other)
    ? Object.fromEntries(categories.map(key => [key, highlightRowLabel(key, axisLabel(key))]))
    : undefined;
  const horizontalAxisLabel = groups || active !== null || other ? {
    ...(categoryLabels ? { categoryLabels } : {}),
    formatter: (key: string) => categoryLabels && Object.hasOwn(categoryLabels, key) ? categoryLabels[key] : highlightRowLabel(key, key),
    ...(active !== null ? { rich: { active: { ...measuredAxisFont, fontWeight: ACTIVE_ROW_FONT_WEIGHT, color: theme.axisLabel.color } } } : {}),
  } : {};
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
  const references = referenceMarkOptions(theme, marks);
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
  const horizontalEnds = axisEnds(extent => Math.min(extent.min, markMin, ...valueReferences), extent => Math.max(extent.max, ...valueReferences));
  const bounds = projectChartBounds(i);
  const segments = horizontal && !!i.stacked && i.displayed.length > 1 && (i.valueLabels === 'segment' || i.valueLabels === 'both');
  const totalTexts = horizontal && !!i.stacked && (i.valueLabels === 'total' || i.valueLabels === 'both') && i.totals?.size ? i.totals : null;
  const totalSuffix = i.totalUnit && i.unit ? ` ${i.unit}` : '';
  const formattedTotal = (x: string, t: RowTotal) => i.totalText?.get(x) ?? i.valueFormat(t.value);
  const textOf = (x: string, t: RowTotal) => `${t.partial ? '≥ ' : ''}${formattedTotal(x, t)}${totalSuffix}`;
  const totalFont = totalTexts && totalSuffix ? chartFontFamily() : undefined;
  const totalWidth = (x: string, t: RowTotal) => totalFont
    ? Math.ceil(measureChartText(textOf(x, t), {
      fontFamily: totalFont, fontSize: markFontSize, fontWeight: t.partial ? 400 : 'bold',
      fontStyle: t.partial ? PARTIAL_TOTAL_FONT_STYLE : undefined,
    }))
    : labelWidth(`≥ ${formattedTotal(x, t)}`); // Keep the existing gutter when no unit suffix is drawn.
  const totalRoom = totalTexts ? Math.max(...[...totalTexts].map(([x, t]) => totalWidth(x, t))) + TOTAL_GAP + PARTIAL_MARKER : 0;
  const timeBuckets = xType === 'time' ? timeBucketStep(i.displayed) : undefined;
  const zoomedAxis = (!horizontal || i.rowPitch === undefined) && (i.zoom[0] !== 0 || i.zoom[1] !== 100);
  const visibleCategories = zoomedAxis && xType === 'category' ? new Set(categories.slice(
    zoomEndpoint(0, categories.length - 1, i.zoom[0]), zoomEndpoint(0, categories.length - 1, i.zoom[1]) + 1,
  )) : undefined;
  const timeBoundaries = timeBuckets?.boundaries;
  const timeWindow = zoomedAxis && timeBoundaries?.length
    ? i.zoom.map(percent => zoomEndpoint(itemAt(timeBoundaries, 0), lastAt(timeBoundaries), percent))
    : undefined;
  const inWindow = (x: string) => {
    if (visibleCategories) return visibleCategories.has(x);
    if (!timeWindow) return true;
    const time = toMs(x);
    return time >= itemAt(timeWindow, 0) && time <= itemAt(timeWindow, 1);
  };
  const hasValueOn = (axis: 'left' | 'right') => i.displayed.some(series =>
    (i.rightAxis ? series.axis ?? 'left' : 'left') === axis
    && series.points.some(([x, value]) => Number.isFinite(value) && inWindow(x)));
  const hasVisibleCategoryMark = categoryMarks && [...categoryMarks.byCategory].some(([x, value]) => Number.isFinite(value) && inWindow(x));
  const valueAxisName = i.percent || hasVisibleCategoryMark || hasValueOn('left') ? i.unit : '';
  const rightAxisName = i.rightAxis && hasValueOn('right') ? i.rightAxis.unit : '';
  const rowLabelData = horizontal ? rowEndLabels(i, lanes) : [];
  const rowLabelFont = rowLabelData.length ? { fontFamily: chartFontFamily(), fontSize: markFontSize, fontWeight: 'bold' as const } : undefined;
  const rowGutter = rowLabelGutter(i.rowLabelWidth, autoRowGutter && !groups ? categories.map(axisLabel) : [], measuredAxisFont);
  // Without rowPitch the category labels also eat `containLabel` plot width. Their width is estimated (capped).
  const categoryRoom = i.rowPitch !== undefined ? rowGutter : 52 + Math.min(MAX_CATEGORY_ROOM, Math.max(0, ...categories.map(text => labelWidth(text))));
  const baseGridRight = GRID_RIGHT + totalRoom + (i.rightAxis ? RIGHT_AXIS_ROOM : 0);
  const anchorRoom = TOTAL_GAP + ROW_LABEL_ANCHOR_SIZE;
  const fullLabelWidth = rowLabelFont ? Math.ceil(rowLabelData.reduce((max, { text }) => Math.max(max, measureChartText(text, rowLabelFont)), 0)) : 0;
  // The row identity columns on the left and the minimum plot come first; the bar-end text takes what is left (#3771).
  // The tooltip and export retain text that the canvas ellipsizes.
  const leftNeed = !rowLabelFont ? 0 : groups && groupStyle
    ? rowGroupLayout(groups, categories, { chartWidth: i.chartWidth, gridRight: Math.min(baseGridRight, Math.max(0, i.chartWidth)) }, groupStyle).gutter
    : categoryRoom;
  const labelWidthBudget = Math.max(0, i.chartWidth - baseGridRight - leftNeed - MIN_PLOT_WIDTH - anchorRoom);
  const labelWidthOnCanvas = Math.min(fullLabelWidth, labelWidthBudget);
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
  const groupLayout = groups && groupStyle ? rowGroupLayout(groups, categories, { chartWidth: i.chartWidth, gridRight }, groupStyle) : undefined;
  const xValue = (x: string) => (xType === 'time' ? toMs(x) : x);
  // Pixels per axis unit from the plot width and the zoom window, so a label can be cut to its own area (#399 AC-2).
  const plotWidth = Math.max(0, i.chartWidth - (groupLayout ? groupLayout.gutter + 20 : PLOT_MARGIN) - (i.rightAxis ? RIGHT_AXIS_ROOM : 0));
  const zoomed = Math.max((i.zoom[1] - i.zoom[0]) / 100, 0.01);
  const units = xType === 'time' ? i.timeExtent : categories.length;
  const pxPerUnit = units > 0 ? plotWidth / (units * zoomed) : 0;
  // A narrow plot (a 400px drawer) cannot hold five numeric ticks: fewer ticks, and any that still touch are dropped; a wide plot keeps ECharts' defaults instead of printing `1,0002,000`.
  const gridPlotWidth = (i.tickRoom ?? i.chartWidth) - (groupLayout?.gutter ?? (i.rowPitch !== undefined ? pitchGutter : categoryRoom)) - gridRight;
  const valueAxisTicks = fittedValueAxisTicks(gridPlotWidth);
  const noteWidths = noteLabelWidths(i.noteSpans, pxPerUnit, plotWidth);
  // The selection label is one more row of the note labels, above the plot, so it hides no bar's end (#4522) and never lands on a note saved over
  // it (#320). Where notes hold the first row it goes above them if the grid has the headroom, else to the next free row. Rows leave the grid alone.
  const gridTop = !groupLayout && !horizontal && barSeries.length && (valueAxisName || rightAxisName) ? CHART_MARKS.barAxisNameTop : GRID_TOP;
  const axisNameGap = Math.min(AXIS_NAME_GAP, gridRight);
  const axisNameMaxWidth = Math.max(0, i.chartWidth - gridRight);
  // An inside label gets ECharts' default outline in the band colour, which reads as the word drawn twice (#2790): plain text in the selection colour on the card surface, so it keeps 4.5:1 over the band and a line's area fill with any accent.
  const selectionAxis = horizontal ? 'yAxis' : 'xAxis';
  const selectionName = formatText(COMPONENTS_MESSAGES.chartSelection, lang);
  const selectionFont = { fontFamily: chartFontFamily(), fontSize: markFontSize, fontWeight: 400 };
  const selectionWidth = i.selection ? measureChartText(selectionName, selectionFont) + 2 * SELECTION_LABEL_PADDING[1] : 0;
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
    // Without a row pitch the value axis name ends beside the plot and stands on its bottom edge, in the caption size of the mounted chart.
    // ECharts shortens each of its lines to the canvas.
    const nameRoom = () => {
      const font = rowAxisFont(i.rowAxisFontSize);
      const drawn = format.truncateText(valueAxisName, axisNameMaxWidth, `${font.fontWeight} ${font.fontSize}px ${font.fontFamily}`, '...');
      return {
        widths: drawn.split('\n').map(line => Math.max(0, Math.ceil(measureChartText(line, font) - axisNameGap + SELECTION_LABEL_PADDING[1]))),
        lineHeight: chartTextLineHeight(font),
      };
    };
    const axisName = i.selection && i.rowPitch === undefined && !lanes && valueAxisName ? nameRoom() : { widths: [], lineHeight: 0 };
    return rowSelectionLabel(ends.length && Math.min(...ends) >= 0 ? Math.max(...ends) : null, selectionName, { ...selectionChip, ...selectionFont },
      { width: selectionWidth, lineHeight: chartTextLineHeight(selectionFont) }, axisName);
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
        if (!t) return [];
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
    label: { show: true, position: 'right', distance: TOTAL_GAP, color: palette.totalText, ...rowLabelFont,
      ...(labelWidthOnCanvas < fullLabelWidth ? { width: labelWidthOnCanvas, overflow: 'truncate', ellipsis: '…' } : {}),
    },
    // `text` is data as well as the formatter's result: a declared panel holds an equal drawing, and functions compare equal (#3771).
    data: rowLabelData.map(({ category, end, text }) => ({ value: [end, category], text, label: { formatter: () => text } })),
  } : undefined;
  const plotEmptyLabels = emptyLabels && barEndLabelSeries
    ? new Map([...emptyLabels].filter(([category]) => !i.rowLabels?.byCategory.has(category)))
    : emptyLabels;
  const selectedLineValues: SelectedLineValue[] = [];
  const stackLineValues = !horizontal && i.stacked && i.explicitStack && selectedPoints.size
    ? new Map<string | number, { positive: number; negative: number }>() : undefined;
  // Fallbacks use the same anchors and text as the native end labels. Build reservations only for selected stacks.
  const barLabelSpace = selectedPoints.size && i.stacked && (totalTexts || barEndLabelSeries || categoryMarks)
    ? (category: string) => {
      const total = totalTexts?.get(category);
      const rowLabel = barEndLabelSeries && i.rowLabels?.byCategory.has(category);
      const marker = categoryMarks?.byCategory.get(category);
      return {
        ...(total ? { total: { at: lanes ? lanes.span : stackEnd(i.displayed, category), text: textOf(category, total),
          partial: total.partial, marker: total.partial ? PARTIAL_MARKER : ROW_LABEL_ANCHOR_SIZE, gap: TOTAL_GAP + (total.partial ? 2 * PARTIAL_MARKER : ROW_LABEL_ANCHOR_SIZE) } } : {}),
        ...(rowLabel ? { rowLabel: { at: lanes ? lanes.span : stackEnd(i.displayed, category), width: labelWidthOnCanvas + anchorRoom } } : {}),
        ...(marker === undefined ? {} : { marker: { at: marker, width: CATEGORY_MARK_SIZE } }),
      };
    } : undefined;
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
  function itemTooltip(p: TooltipPoint) {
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
  /** A value as the axis tooltip reads it: on the series' own axis and unit (a right-axis series, or one with its own unit); the unknown label without one. */
  function seriesTooltipValue(s: ChartSeries, v: number | null | undefined) {
    if (v === null || v === undefined) return unknownLabel(lang);
    const right = i.rightAxis && s.axis === 'right' ? i.rightAxis : null;
    const axis = right ?? i;
    const unit = i.tooltipSeriesUnit ? i.tooltipSeriesUnit(s.id) : s.unit?.trim();
    return `${axis.valueFormat(v)} ${unit || axis.unit}`;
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
        : (y === null ? emptyLabels?.get(x) : undefined) ?? seriesTooltipValue(s, y);
      const status = statuses.get(chartPointKey({ seriesId: s.id, x }));
      const bound = bounds && !i.previousIds.has(s.id) ? ` · ${boundText(bounds, x, i.valueFormat)}` : '';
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
    const markRow = categoryMarks && mark !== undefined ? escapeHtml(`${categoryMarks.label}: ${i.valueFormat(mark)} ${i.unit}`) : undefined;
    const fixed = markRow === undefined ? [] : [markRow];
    const rowLabel = tooltipRowLabel(category);
    if (rowLabel !== undefined) fixed.push(rowLabel);
    // Group and remainder labels carry chart metadata. Other headers use the engine's axis label, including its time precision.
    const axisLabel = items.find(p => p.axisValueLabel !== undefined)?.axisValueLabel;
    let header: string | undefined;
    if (category !== undefined) {
      const label = tooltipRowName(category) ?? axisLabel ?? category;
      header = escapeHtml(label);
    }
    const layout = i.axisTooltip?.();
    const lines = layout ? layout.fit(rows, { horizontal, header, fixed, summary: tooltipMore })
      : [...(header === undefined ? [] : [header]), ...rows.map(row => row.html), ...fixed];
    return lines.join('<br/>');
  }
  const formatSegment = (value: number) => i.percent ? `${i.valueFormat(value)}${SHARE_UNIT}` : shortNumber(value, lang);
  const shareAxis = i.percent ? { max: SHARE_MAX } : {};
  const fitY = i.yFit && !horizontal && i.displayed.every(series => (series.kind ?? 'line') === 'line');
  /** The only shown series is a solid line: it gets a light area (#2725). */
  const only = i.displayed.length === 1 ? itemAt(i.displayed, 0) : undefined;
  const areaLine = !horizontal && only !== undefined && (only.kind ?? 'line') === 'line' && linePattern(only, i.previousIds.has(only.id)) === 'solid';
  /** Value labels inside a bar piece: the text token that reads on that fill, on a surface chip when the fill is outside the checked set. */
  const insideLabel = (n: number) => insideLabelStyle(itemAt(palette.segmentText, n), palette.labelSurface);
  const boundExtent = bounds?.extent;
  /** A vertical value axis hides the labels that overlap (#3462): its ticks and extent stay ECharts'. */
  const valueAxis = { type: 'value', ...(fitY ? { scale: true } : { min: valueMin }), ...shareAxis, name: valueAxisName, nameTextStyle: { align: 'right' }, splitLine: theme.splitLine, axisLabel: valueAxisLabel({}),
    ...(boundExtent || valueReferences.length ? {
      ...axisEnds(extent => Math.min(fitY ? extent.min : 0, extent.min, boundExtent?.min ?? Infinity, ...valueReferences),
        extent => Math.max(extent.max, boundExtent?.max ?? -Infinity, ...valueReferences)),
    } : {}),
  };
  const option = {
    // Row-pitch mode: no containLabel, so the category band is exactly height - top - bottom = rows × pitch and row i starts at top + i × pitch (the reveal maths relies on it).
    grid: groupLayout ? { left: groupLayout.gutter, right: gridRight, top: GRID_TOP, bottom: GRID_BOTTOM, containLabel: false } : horizontal && i.rowPitch !== undefined ? { left: pitchGutter, right: gridRight, top: GRID_TOP, bottom: GRID_BOTTOM, containLabel: false }
      : { left: GRID_LEFT, right: gridRight, top: gridTop, bottom: GRID_BOTTOM, ...(horizontal ? { containLabel: true } : {}) },
    ...(fitY && i.axisBreak ? { graphic: [axisBreakGraphic(i.axisBreak, { left: 52, top: GRID_TOP, bottom: GRID_BOTTOM }, { line: theme.axisLine.lineStyle.color, surface: palette.labelSurface })] } : {}),
    tooltip: i.itemTooltipText ? {
      trigger: 'item', ...CHART_TOOLTIP_FIT, renderMode: 'html', textStyle: { fontSize: chartAxisFontSize() }, formatter: itemTooltip,
    } : {
      trigger: 'axis', ...CHART_TOOLTIP_FIT, textStyle: { fontSize: chartAxisFontSize() },
      formatter: rowTooltip,
      ...(i.axisTooltip ? {
        position: (point: [number, number], _params: unknown, dom: HTMLElement, _rect: unknown, sizes: { contentSize: [number, number] }) =>
          i.axisTooltip?.()?.position(point, sizes.contentSize, dom),
      } : {}),
      valueFormatter: (v: number | null) => (v === null || v === undefined ? unknownLabel(lang) : `${i.valueFormat(v)} ${i.unit}`),
    },
    // Lane mode: ticks sit at scale intervals and cannot mark lane starts, so the numbers and the unit go; lane names are drawn by the overlay's markLine.
    xAxis: lanes ? { type: 'value', min: 0, max: lanes.span || undefined, axisLabel: { show: false }, axisTick: { show: false }, splitLine: { show: false } }
      : horizontal ? { type: 'value', min: markMin < 0 || valueReferences.length ? horizontalEnds.min : valueMin,
        ...(valueReferences.length ? { max: horizontalEnds.max } : {}),
        ...shareAxis, name: valueAxisName,
        // Keep the horizontal end name inside the canvas without moving the ticks or row gutters.
        ...(i.rowPitch === undefined ? {
          nameGap: axisNameGap,
          nameTextStyle: { align: 'right', verticalAlign: 'bottom' },
          nameTruncate: { maxWidth: axisNameMaxWidth },
        } : {}),
        splitLine: theme.splitLine, ...valueAxisTicks } : timeBuckets
      ? { type: 'time', axisLine: categoryAxisLine, splitLine: { show: false }, ...timeAxisTicks(timeBuckets, i.zoom, plotWidth) }
      : { type: 'category', data: categories, axisLine: categoryAxisLine, axisTick: { alignWithLabel: true }, ...(other ? { axisLabel: { formatter: axisLabel } } : {}) },
    yAxis: horizontal ? { type: 'category', data: categories, inverse: true, axisLine: categoryAxisLine, axisLabel: { interval: i.rowPitch !== undefined ? 0 : 'auto', ...(i.rowPitch !== undefined ? { width: rowAxisLabelWidth(pitchGutter), overflow: 'truncate', ellipsis: '…' } : {}), ...measuredAxisFont, ...horizontalAxisLabel, ...(groupLayout ? { width: groupLayout.axisWidth, overflow: 'truncate' } : {}) }, axisTick: { alignWithLabel: true } } : i.rightAxis ? [valueAxis, rightValueAxis(rightAxisName)] : valueAxis,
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
            && (kind !== 'bar' || barHasArea(y));
          const text = isSelected && (!marker || (kind === 'bar' && i.stacked))
            ? i.selectedPointText?.get(selectedPointLabelKey(s.id, index)) ?? `${axis.valueFormat(y)} ${s.unit?.trim() || axis.unit}`.trim()
            : undefined;
          const selectedPaint = isSelected && barDecorations ? (barPaint ??= selectedBarPaint(palette, color)) : undefined;
          const stackLabel = selectedPaint && i.stacked && text !== undefined
            ? { text, ink: selectedPaint.ink, series: s.name, fill: color } : undefined;
          const label = text !== undefined && !stackLabel ? {
            show: true, position: horizontal ? 'insideRight' : 'top', ...(horizontal ? insideLabel(n) : {}), text,
            ...(selectedPaint && !horizontal ? { offset: [0, -barSelectionBleed(selectedPaint.innerStroke)] } : {}),
            formatter: (p: { data: { label: { text: string } } }) => p.data.label.text,
          } : undefined;
          if (!horizontal && i.stacked && kind === 'line' && y !== null) {
            let value = y;
            if (stackLineValues && Number.isFinite(y) && y !== 0) {
              // ECharts stacks time lines by index and category lines by name, within each sign.
              const stackKey = isTime ? index : x;
              const totals = stackLineValues.get(stackKey) ?? { positive: 0, negative: 0 };
              const sign = y > 0 ? 'positive' : 'negative';
              value = totals[sign] += y;
              stackLineValues.set(stackKey, totals);
            }
            if (label) selectedLineValues.push({ category: x, value, text: label.text });
          }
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
          const pointLabel = marker ? { ...marker, position: 'insideRight' } : valueLabel;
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
      ...barStatusBackingSeries(i, statuses, lanes, highlightedValues, nativeBarBorders, takenSeriesIds, roundsEnd, selectedBars, barLabelSpace, selectedLineValues),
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
        markArea: { silent: true, data: [...areas, ...(references.markArea?.data ?? [])] },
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
function rightValueAxis(name: string) {
  return { type: 'value', min: 0, position: 'right', name, nameTextStyle: { align: 'left' }, splitLine: { show: false }, axisLabel: valueAxisLabel({}) };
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
