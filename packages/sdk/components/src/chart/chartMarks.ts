import { readColorToken } from '@ap/ui/theme';
import { getChartFontGeneration } from './chartTextMeasure';

export const MIN_MAX_TOKENS = { min: 'chart-status-good', max: 'chart-status-critical' } as const;
export const MIN_MAX_OUTLINE_WIDTH = 3;
export const MIN_MAX_DASH = [6, 3];

const AXIS_FONT_FALLBACK = 12;
const MARK_FONT_FALLBACK = 12;
const AXIS_FONT_WEIGHT = 400;
export const ACTIVE_ROW_FONT_WEIGHT = 'bold';

/**
 * The family of the chart text that inherits the root `textStyle` (axis, legend and value labels) and of the row labels the SDK
 * measures; an option's own `fontFamily`, `font` or `graphic` text does not get it. Dynamic-subset glyphs may arrive after
 * the first canvas draw, and zrender 6.1.0 keeps text widths per font string for the tab's life (`contain/text.js`) with no way to
 * clear them. So after web fonts change, the family ends with an unused family named after the font generation: a new font string
 * makes zrender measure again (#3638, #3658). Generation 0 adds nothing.
 */
export function chartFontFamily(): string {
  const family = (typeof window !== 'undefined' && getComputedStyle(document.documentElement).getPropertyValue('--font-sans').trim())
    || "'Inter Variable', 'Pretendard Variable', system-ui, sans-serif";
  const generation = getChartFontGeneration();
  return generation === 0 ? family : `${family}, 'font-generation-${generation}'`;
}

export function rowAxisFont(fontSize = chartAxisFontSize()) {
  return { fontSize, fontFamily: chartFontFamily(), fontWeight: AXIS_FONT_WEIGHT };
}

export function chartGroupFont(fontFamily = chartFontFamily()) {
  return { fontSize: chartMarkFontSize(), fontFamily, fontWeight: 400 };
}

function readTextSize(element: Element | undefined, token: string, fallback: number) {
  if (typeof window === 'undefined') return fallback;
  const css = getComputedStyle(element ?? document.documentElement);
  const size = Number.parseFloat(css.getPropertyValue(token));
  return Number.isFinite(size) && size > 0 ? size : fallback;
}

export function chartAxisFontSize(element?: Element) {
  return readTextSize(element, '--text-caption', AXIS_FONT_FALLBACK);
}

export function chartMarkFontSize(element?: Element) {
  return Math.max(MARK_FONT_FALLBACK, readTextSize(element, '--text-chart-mark', MARK_FONT_FALLBACK));
}

/** Name of the elements that outline a bar piece for its status, over the bars and their labels; its highlight and selection bear none. The engine names an element only when it makes it, so an outline keeps its position in its group. */
export const BAR_STATUS_OUTLINE = 'statusOutline';

/**
 * Chart mark, axis and grid defaults (#2725): the one home of their numbers. `CHART_ECHARTS_GEOMETRY` is the ECharts theme every
 * `EChart` starts from, so `AnalysisChart`, `AnalysisChartFrame`, `topNBar` and a consumer's own option get the same defaults; an
 * option value still wins. Colours stay in the option (`chartTheme()`), resolved per build, so a theme switch needs no re-init. The one
 * exception is axis label and axis name text (size, weight and `text-secondary` colour): `chartEChartsTheme` reads it from the element's
 * tokens into the instance theme, `EChartImpl` rewrites it in place on a theme change, and an option value still wins per key (#3590).
 */
export const CHART_MARKS = {
  heatmapGap: 8,
  heatmapGapPitchShare: 0.25,
  heatmapRadius: 2,
  heatmapSelectionOffset: 1,
  heatmapCompactSelectionWidth: 2,
  heatmapCompactSelectionHalo: 1,
  heatmapCompactSelectionMinSide: 8,
  heatmapHoverWidth: 1,
  heatmapHoverOpacity: 0.35,
  heatmapBrushWidth: 1,
  heatmapLabelPadding: 1,
  heatmapStatusLabelGap: 2,
  heatmapStatusInlineGap: 4,
  heatmapUnknownWidth: 1,
  /** A judgement marked by an edge (#4647): a closed ring, and a band on the declared edge that includes it. Thinner in proportion in cells lower than `heatmapEdgeFullHeight`. */
  heatmapEdgeRing: 1,
  heatmapEdgeBand: 3,
  heatmapEdgeFullHeight: 12,
  barMaxWidth: 40,
  /** Wider cap for SDK upright columns (Frame, Pareto) and box plot boxes (#4560 C2); theme default `barMaxWidth` stays 40 for rows and consumer options. */
  columnMaxWidth: 64,
  barCategoryGap: '35%',
  barGap: '12%',
  barRadius: 3,
  /** Minimum bar thickness along the value axis for 0 and tiny (< 2px) unstacked/lane/ranked bars (#4560 M1). */
  barMinLength: 2,
  /** Depth along the value axis of a dashed box drawn for a null bar slot (#4560 M1). */
  nullBoxDepth: 14,
  /** Dash pattern of a null bar slot box, shared between the plot and its legend key (#4560 M1). */
  nullBoxDash: [3, 2] as readonly number[],
  /** Length of the tick on the y-axis for each row whose name is omitted for lack of height (#4560 M4). */
  hiddenRowTickLength: 4,
  /** Thin gap between touching pieces: stacked bars, donut slices and histogram bins (#4560 C3). */
  pieceGap: 1,
  /** Pieces thinner than this (px along the stacking/rim direction) give up no pixel of their own (#4560 C3). */
  pieceGapMinSize: 6,
  barAxisNameTop: 32,
  /** The top margin of a vertical plot without bars whose axis has a name: the engine's gap of 15px and a line of 12px. */
  axisNameTop: 27,
  /** Donut slices that touch have square corners; a single slice needs none (#4560 C3). */
  donutRadius: 0,
  timelineRadius: 2,
  timelineRowGapRatio: 0.1,
  timelineGapLabelPadding: 4,
  timelineGapLabelRowHeight: 20,
  /** Height of the neutral event-count strip along the bottom of a timeline axis (#4560 D1, pick 5). */
  densityStripHeight: 8,
  legendSwatchRadius: 2,
  lineWidth: 2,
  /** Dashed and dotted lines (compare, previous period) stay lighter than the solid line. */
  patternLineWidth: 1.5,
  /** A line with more points than this draws them only on hover. */
  maxShownSymbols: 12,
  /** Area under the only solid line of a chart without bars. */
  singleLineAreaOpacity: 0.09,
  /** Hover (#2736): the hovered line widens by this much. Other series keep their look by default (#2342 owner decision). */
  hoverLineWidthGain: 1,
  /** Hover (#2736): the other series' opacity when a chart opts into dimming (`emphasisFocus: 'series'`), instead of ECharts' 0.1. */
  blurOpacity: 0.3,
  /** Selection (#2736): a selected mark keeps its own fill and gets a ring of this width in the selection colour. */
  selectionRingWidth: 1.5,
  /** Selection (#2736): a selected line point is a solid circle of this size (other points stay 5px hollow), so its ring shows. */
  selectedPointSize: 8,
  /** Range (#2736): fill opacity of a dragged or selected range band, in the selection colour, on every chart. */
  rangeBandOpacity: 0.1,
  /** Range (#2736): outline of a canvas chart's range band and LaneTimeline's selected segment, the confirmed range-brush look. */
  rangeOutlineWidth: 2,
} as const;

/**
 * Plot heights by size step, px (#2725). `regular` is the AnalysisChart kinds' default and `regularFrame` the time-series Frame's; both sit
 * in the 240–280 band. Row-based charts (topNBar, horizontal bars with `rowPitch`) grow by rows instead: `rowPitch` per row.
 */
export const CHART_HEIGHTS = { compact: 200, regularFrame: 260, regular: 280, hero: 360, fillMin: 320, rowPitch: 28 } as const;

/**
 * Break mark on a line chart whose value axis does not reach 0 (#2725): two short slashes across the end of the category baseline, on a
 * surface-coloured gap, so a fitted axis never reads as starting at 0. `side` is where the axis stops short of 0: `bottom` when every value
 * is above 0, `top` when every value is below. Silent: it takes no pointer events.
 */
export function axisBreakGraphic(side: 'bottom' | 'top', at: { left: number; top: number; bottom: number }, colors: { line: string; surface: string }, /** The room under the plot can shrink, and the mark goes with it. */ follows = false) {
  const stroke = { stroke: colors.line, lineWidth: 1 };
  return {
    type: 'group', left: at.left - 5, ...(side === 'bottom' ? { bottom: at.bottom - 4, ...(follows && { onFoot: at.bottom - 4 }) } : { top: at.top - 4 }), silent: true, z: 100,
    children: [
      { type: 'polygon', shape: { points: [[1, 8], [5, 0], [9, 0], [5, 8]] }, style: { fill: colors.surface } },
      { type: 'line', shape: { x1: 1, y1: 8, x2: 5, y2: 0 }, style: stroke },
      { type: 'line', shape: { x1: 5, y1: 8, x2: 9, y2: 0 }, style: stroke },
    ],
  };
}

/** Ring width of a mark: `selectionRingWidth` when selected, none otherwise. Pair it with the `chart-selection-outline` colour. */
export function selectionRing(selected: boolean): number {
  return selected ? CHART_MARKS.selectionRingWidth : 0;
}

/** The range band fill: a resolved `rgb(r,g,b)` colour at `rangeBandOpacity`. Another colour form is returned unchanged. */
export function rangeBandFill(color: string): string {
  return color.replace(/^rgb\((.+)\)$/, (_, rgb: string) => `rgba(${rgb},${CHART_MARKS.rangeBandOpacity})`);
}

/** Neutral colour token for timeline event-count bars (5.81:1 on light surface-card, 7.12:1 on dark base; #4560 D1, pick 5). */
// eslint-disable-next-line shadcn/no-raw-colors -- CSS variable name for readColorToken(), not a Tailwind class
export const DENSITY_STRIP_TOKEN = 'text-muted' as const;

/**
 * Neutral event-count strip drawn along the bottom of a timeline axis (#4560 D1, pick 5).
 * Touching non-empty bars leave a `pieceGap` (1px) seam when the bin width is at least `pieceGapMinSize` (6px).
 */
export function paintDensityStrip(
  ctx: CanvasRenderingContext2D,
  bins: readonly number[],
  { left, bottom, width, height, fill }: { left: number; bottom: number; width: number; height: number; fill: string },
): boolean {
  const max = bins.reduce((best, count) => (count > best ? count : best), 0);
  if (max <= 0 || !bins.length || !(width > 0) || !(height > 0)) return false;
  const step = width / bins.length;
  const gap = pieceGapTrim(step);
  ctx.fillStyle = fill;
  for (let i = 0; i < bins.length; i++) {
    const count = bins[i] ?? 0;
    if (count <= 0) continue;
    const barHeight = (count / max) * height;
    const touchesNext = gap > 0 && (bins[i + 1] ?? 0) > 0;
    ctx.fillRect(left + i * step, bottom - barHeight, touchesNext ? step - gap : step, barHeight);
  }
  return true;
}

/**
 * Canvas range band (LaneTimeline, OrderedIntervalPlot): `rangeBandOpacity` fill in `color` across the full plot height with a
 * `rangeOutlineWidth` outline inset by 1px, so the outline stays inside the canvas. The caller clips to the plot.
 */
export function paintRangeBand(ctx: CanvasRenderingContext2D, color: string, x0: number, x1: number, height: number): void {
  const alpha = ctx.globalAlpha;
  ctx.fillStyle = color; ctx.globalAlpha = CHART_MARKS.rangeBandOpacity; ctx.fillRect(x0, 0, x1 - x0, height); ctx.globalAlpha = alpha;
  ctx.strokeStyle = color; ctx.lineWidth = CHART_MARKS.rangeOutlineWidth; ctx.strokeRect(x0, 1, x1 - x0, height - 2);
}

const barCorners = {
  top: [CHART_MARKS.barRadius, CHART_MARKS.barRadius, 0, 0],
  right: [0, CHART_MARKS.barRadius, CHART_MARKS.barRadius, 0],
  bottom: [0, 0, CHART_MARKS.barRadius, CHART_MARKS.barRadius],
  left: [CHART_MARKS.barRadius, 0, 0, CHART_MARKS.barRadius],
};

/** Maximum bar thickness for the given bar direction (#4560 C2). */
export function barMaxWidthFor(horizontal: boolean): number {
  return horizontal ? CHART_MARKS.barMaxWidth : CHART_MARKS.columnMaxWidth;
}

/** Minimum upright column width passed to ECharts so dense subpixel slots follow the 65% cap as far as the engine allows (#4560 AC9). */
export const COLUMN_MIN_WIDTH = 1e-4;

const BAR_GAP_RATIO = Number.parseFloat(CHART_MARKS.barGap) / 100;
const CATEGORY_GAP_RATIO = Number.parseFloat(CHART_MARKS.barCategoryGap) / 100;
const SINGLE_TIME_BAND_RATIO = 0.8;

/** Minimum positive spacing between sorted timestamps, or Infinity when fewer than 2 points exist. */
export function minTimeInterval(times: readonly number[]): number {
  let min = Infinity;
  for (let i = 1; i < times.length; i++) {
    const diff = (times[i] ?? 0) - (times[i - 1] ?? 0);
    if (diff < min) min = diff;
  }
  return min;
}

export type BarPlotRect = { x: number; y: number; width: number; height: number };

/**
 * Shared bar slot placement (width and offset from category/time coord) for both `barStatusBackingSeries`
 * and `barSlotMarksSeries`, including category and time axes and ECharts' 1px band floor (#4560 B1).
 */
export function resolveBarSlotPlacement(
  api: {
    barLayout?: (option: { count: number; barMaxWidth?: number; barMinWidth?: number; barGap?: string; barCategoryGap?: string }) => { width: number; offset: number }[] | null | undefined;
    size?: (value: number[]) => unknown;
  },
  coordSys: { width?: number; height?: number } | undefined,
  { count, slot, horizontal, singleTime, interval, barMinWidth }: {
    count: number; slot: number; horizontal: boolean; singleTime: boolean; interval: number; barMinWidth?: number;
  },
): { width: number; offset: number } | undefined {
  const barMaxWidth = barMaxWidthFor(horizontal);
  const minW = barMinWidth ?? (horizontal ? 1 : COLUMN_MIN_WIDTH);
  const layouts = api.barLayout?.({
    count,
    barMaxWidth,
    barMinWidth: minW,
    barGap: CHART_MARKS.barGap,
    barCategoryGap: CHART_MARKS.barCategoryGap,
  });
  if (layouts?.[slot]) return layouts[slot];
  let band: number;
  if (singleTime) {
    const span = horizontal ? coordSys?.height : coordSys?.width;
    if (typeof span !== 'number') return undefined;
    band = span * SINGLE_TIME_BAND_RATIO;
  } else {
    const size = api.size?.(horizontal ? [0, interval] : [interval, 0]);
    if (!Array.isArray(size)) return undefined;
    band = Math.abs(size[horizontal ? 1 : 0] ?? NaN);
  }
  if (!Number.isFinite(band) || band <= 0) return undefined;
  // ECharts `barGrid.js` floors the band at 1px before applying `barCategoryGap`.
  const effectiveBand = Math.max(1, band);
  const width = Math.max(minW, Math.min(barMaxWidth, effectiveBand * (1 - CATEGORY_GAP_RATIO) / (count + (count - 1) * BAR_GAP_RATIO)));
  const totalWidth = width * (count + (count - 1) * BAR_GAP_RATIO);
  return { width, offset: -totalWidth / 2 + slot * width * (1 + BAR_GAP_RATIO) };
}

/**
 * Computes the signed `[start, start + length]` span along the value axis for a bar or slot mark:
 * grows away from the baseline into the plot (and inwards at an axis boundary or trailing lane),
 * enforces `minLen`, and never leaves `plot` (#4560 B1, B2).
 */
export function fitBarAlongPlot(
  base: number,
  rawLen: number,
  horizontal: boolean,
  plot: BarPlotRect | undefined,
  minLen: number,
): { start: number; length: number } | undefined {
  if (!Number.isFinite(base) || !Number.isFinite(rawLen)) return undefined;
  if (!(minLen > 0) || Math.abs(rawLen) >= minLen) return { start: base, length: rawLen };
  const posDir = horizontal ? 1 : -1;
  if (!plot) {
    const dir = rawLen !== 0 ? Math.sign(rawLen) : posDir;
    return { start: base, length: dir * minLen };
  }
  const plotMin = horizontal ? plot.x : plot.y;
  const plotMax = horizontal ? plot.x + plot.width : plot.y + plot.height;
  if (base < plotMin - 0.5 || base > plotMax + 0.5) return undefined;
  const b = Math.min(plotMax, Math.max(plotMin, base));
  let dir = rawLen !== 0 ? Math.sign(rawLen) : posDir;
  const dirRoom = dir > 0 ? plotMax - b : b - plotMin;
  const oppRoom = dir > 0 ? b - plotMin : plotMax - b;
  // Lead decision (#4560 C3): a mark under 2 px at the plot edge grows inwards also when its value is not 0; being seen comes before the direction of 2 px, and the number is in the tooltip and the table.
  if (dirRoom < minLen - 0.01 && oppRoom > dirRoom + 0.01) dir = -dir;
  const avail = dir > 0 ? plotMax - b : b - plotMin;
  const len = Math.min(minLen, Math.max(0, avail));
  if (!(len > 0)) return undefined;
  return { start: b, length: dir * len };
}

/**
 * Single source of truth for the drawn rectangle of a bar or slot mark (native min-length, status ring,
 * selection, dashed null box, all-0 stack neutral line) in its series' axis and slot (#4560 B1, B2).
 */
export function resolveBarSlotRect(
  api: {
    coord: (at: number[]) => number[];
    barLayout?: (option: { count: number; barMaxWidth?: number; barMinWidth?: number; barGap?: string; barCategoryGap?: string }) => { width: number; offset: number }[] | null | undefined;
    size?: (value: number[]) => unknown;
  },
  coordSys: Partial<BarPlotRect> | undefined,
  options: {
    category: number;
    start: number;
    end: number;
    count: number;
    slot: number;
    horizontal: boolean;
    singleTime: boolean;
    interval: number;
    minLen: number;
    barMinWidth?: number;
  },
): BarPlotRect | undefined {
  const place = resolveBarSlotPlacement(api, coordSys, options);
  if (!place) return undefined;
  const [fromX = NaN, fromY = NaN] = api.coord(options.horizontal ? [options.start, options.category] : [options.category, options.start]);
  const [toX = NaN, toY = NaN] = api.coord(options.horizontal ? [options.end, options.category] : [options.category, options.end]);
  const plot = typeof coordSys?.x === 'number' && typeof coordSys?.y === 'number' && typeof coordSys?.width === 'number' && typeof coordSys?.height === 'number'
    ? { x: coordSys.x, y: coordSys.y, width: coordSys.width, height: coordSys.height }
    : undefined;
  const base = options.horizontal ? fromX : fromY;
  const rawLen = options.horizontal ? toX - fromX : toY - fromY;
  const span = fitBarAlongPlot(base, rawLen, options.horizontal, plot, options.minLen);
  if (!span) return undefined;
  return options.horizontal
    ? { x: Math.min(span.start, span.start + span.length), y: fromY + place.offset, width: Math.abs(span.length), height: place.width }
    : { x: fromX + place.offset, y: Math.min(span.start, span.start + span.length), width: place.width, height: Math.abs(span.length) };
}

/** Width of an upright column or box plot box in a slot of `bandWidth` px: 65% of the slot, capped at `columnMaxWidth` (#4560 C2, AC9). */
export function columnSlotWidth(bandWidth: number): number {
  return Math.min(CHART_MARKS.columnMaxWidth, Math.max(0, bandWidth * (1 - CATEGORY_GAP_RATIO)));
}

/** Gap painted at the seam of a touching piece of `length` px: `pieceGap` when at least `pieceGapMinSize`, else 0 (#4560 C3). */
export function pieceGapTrim(length: number): number {
  return length >= CHART_MARKS.pieceGapMinSize ? CHART_MARKS.pieceGap : 0;
}

/** ZRender measures corners from the normalized rectangle even when its value grows in the negative direction. */
export function barRadius(horizontal: boolean, value: number) {
  if (horizontal) return value < 0 ? barCorners.left : barCorners.right;
  return value < 0 ? barCorners.bottom : barCorners.top;
}

/** Spacing only across rows, leaving interval start and end coordinates intact. */
export function timelineRowInset(rowHeight: number) {
  return (rowHeight / 2) * CHART_MARKS.timelineRowGapRatio;
}

export function timelineCorners(width: number, height: number, { start, end }: { start: boolean; end: boolean }) {
  const r = CHART_MARKS.timelineRadius;
  if (Math.min(width, height) < r * 2 || (!start && !end)) return undefined;
  return [start ? r : 0, end ? r : 0, end ? r : 0, start ? r : 0];
}

export function fillTimelineRect(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, corners?: number[]) {
  if (!corners || typeof ctx.roundRect !== 'function') {
    ctx.fillRect(x, y, width, height);
    return;
  }
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, corners);
  ctx.fill();
}

export function strokeTimelineRect(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, inset: number, corners?: number[]) {
  const w = Math.max(0, width - inset * 2);
  const h = Math.max(0, height - inset * 2);
  if (!corners || typeof ctx.roundRect !== 'function' || inset >= CHART_MARKS.timelineRadius) {
    ctx.strokeRect(x + inset, y + inset, w, h);
    return;
  }
  ctx.beginPath();
  ctx.roundRect(x + inset, y + inset, w, h, corners.map(radius => Math.max(0, radius - inset)));
  ctx.stroke();
}

/** Point symbols of a line: drawn while they stay countable, otherwise only on hover (a series with markPoints keeps them). */
export function lineSymbolShown(points: number, markPoints = false): boolean {
  return markPoints || points <= CHART_MARKS.maxShownSymbols;
}

export function chartAxisTextStyle(element?: Element) {
  // eslint-disable-next-line shadcn/no-raw-colors -- CSS variable name for readColorToken(), not a class
  return { fontSize: chartAxisFontSize(element), fontWeight: AXIS_FONT_WEIGHT, color: readColorToken('text-secondary', element) };
}
/** Category and time axes: the baseline stays (colour from the option), no ticks, no grid lines. */
const baseAxis = { axisTick: { show: false }, splitLine: { show: false } };
/** Value axes: no line and no ticks; their split lines are the only grid (horizontal on a vertical chart). */
const valueAxis = { axisTick: { show: false }, axisLine: { show: false }, splitLine: { show: true, lineStyle: { width: 1, type: 'solid' } } };

/** Dimmed look of the series a hover does not target; drawn only when a chart opts into `focus: 'series'`. */
const blur = { itemStyle: { opacity: CHART_MARKS.blurOpacity }, lineStyle: { opacity: CHART_MARKS.blurOpacity }, areaStyle: { opacity: CHART_MARKS.blurOpacity * CHART_MARKS.singleLineAreaOpacity }, label: { opacity: CHART_MARKS.blurOpacity } };

/**
 * Draw motion (#4044) defaults to zero duration. ECharts merges the theme below declared values in flat, baseOption and media
 * options. Pie and boxplot need series theme values because ECharts reads their series defaults (1000/500ms and 800ms) first.
 */
const drawMotion = { animationDuration: 0, animationDurationUpdate: 0 };

const seriesTheme = {
  bar: {
    barMaxWidth: CHART_MARKS.barMaxWidth, barCategoryGap: CHART_MARKS.barCategoryGap, barGap: CHART_MARKS.barGap,
    itemStyle: { borderRadius: barRadius(false, 1) }, blur,
  },
  line: { lineStyle: { width: CHART_MARKS.lineWidth }, emphasis: { scale: true }, blur },
  scatter: { blur },
  pie: { blur, ...drawMotion },
  boxplot: { blur, animationDuration: drawMotion.animationDuration },
};

/** One theme entry per axis type; ECharts picks the entry by the type of the axis model it builds. */
const axisThemes = { categoryAxis: baseAxis, timeAxis: baseAxis, valueAxis, logAxis: valueAxis };
export type ChartThemeAxisKey = keyof typeof axisThemes;
export const CHART_THEME_AXIS_KEYS = Object.keys(axisThemes) as ChartThemeAxisKey[];

export const CHART_ECHARTS_GEOMETRY = { ...drawMotion, ...seriesTheme, ...axisThemes };

/** The ECharts theme of a chart drawn on `element`: the geometry plus the axis text its CSS tokens give. ECharts merges a theme axis
 * entry under every axis model it builds (a base axis, one a media branch adds or rebuilds by changing its type), so the consumer's
 * explicit axis typography still wins and no SDK code has to judge which axes are new (#3590). */
export function chartEChartsTheme(element?: Element) {
  const axisText = chartAxisTextStyle(element);
  type WithText = { [K in ChartThemeAxisKey]: (typeof axisThemes)[K] & { axisLabel: typeof axisText; nameTextStyle: typeof axisText } };
  const axes = Object.fromEntries(CHART_THEME_AXIS_KEYS.map(key => [key, { ...axisThemes[key], axisLabel: { ...axisText }, nameTextStyle: { ...axisText } }])) as WithText;
  return { ...CHART_ECHARTS_GEOMETRY, ...axes };
}

// Default theme for the server-side SVG renderer and chart geometry tests.
export const CHART_ECHARTS_THEME = {
  ...chartEChartsTheme(),
  textStyle: { fontSize: chartAxisTextStyle().fontSize },
};
