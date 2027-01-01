import { wallClockEpochMs, type Text } from '@ap/contracts';
import type { Tone } from '@ap/ui';
import type { ThemeColorToken } from '@ap/ui/theme';
import type { EChartsCoreOption } from 'echarts/core';
import { chartTheme, token } from './EChart';
import { brushOptions } from './analysisChartShared';
import { chartColors as colors, cellKey as keyOf, heatmapReadingDetail } from './analysisChartData';
import { chartDiagnostic as diagnostic, type ChartRow } from './chartRows';
import { heatmapSymbol, heatmapSymbolSize } from './analysisChartGeometry';
import { heatmapPlotWidthByGrid, heatmapSizeByGrid, type HeatmapGridSpec } from './heatmapGridContext';
import { CHART_MARKS, chartFontFamily, rowAxisFont } from './chartMarks';
import { valueWithUnit } from './chartUnit';
import { sameDrawing } from './chartDrawing';
import { ownDecimals } from './chartNumbers';
import type { FitNames } from './chartTextLayout';
import { cellValuesFit } from './chartTextFit';
import { createTextWidths, getChartFontGeneration, plainNumberHeight, type ChartTextFont, type TextWidthOf, type TextWidths } from './chartTextMeasure';
import { drawnTickLabels, shortestLabelPitch, timeLabelsFit } from './chartTimeLabels';
import { itemAt } from '../itemAt';
import { heatmapRampScale, type HeatmapRampScale } from './heatmapScale';
import { chartColorContrast, heatmapEdgeFrame, heatmapMissingOutlines, heatmapOutlineColors, heatmapSelectionOutlines, heatmapStatusEdges, heatmapStatusLabelSize, heatmapStatusOutlines, statusColorToken, statusMarker, statusRing, statusText, type ChartStatus, type HeatmapStatusEdge } from './chartStatus';
import { kindItemTooltip } from './kindItemTooltip';
import { HEATMAP_CATEGORY_TOKENS, UNKNOWN_HEATMAP_CATEGORY_TOKENS } from './heatmapCategories';
import { referenceMarkOptions, type ChartReferenceOptions } from './referenceMarks';

const HEATMAP_TEXT_CONTRAST = 4.5;
/** Between the axis labels and the canvas edge, in px. */
const PLOT_INSET = 16;

export type HeatmapCell = {
  x: string; y: string; value: number | null; status?: ChartStatus; category?: string;
  /** Localized judgment and optional reason for the tooltip, selection summary, accessible name and data table. */
  reading?: Pick<ChartStatus, 'label' | 'reason'> & {
    /** The category conveys this judgment in the visible table and selection summary. */
    categoryCoversLabel?: boolean;
  };
  /** Set to false to disable Details and cell activation while keeping the cell selectable. */
  actionable?: boolean;
  /** Set to false for a placeholder that has no mark to share through markSelection. */
  markSelectable?: boolean;
};
export type HeatmapCategory = {
  id: string; label: Text; tone: Tone;
  /**
   * The edge on which a cell of this category marks its `status`: a thin ring around the cell with a band on that edge, in place of the
   * status outline and glyph. The legend swatch shows the same mark while such a cell is drawn, and the status texts give the name without
   * a glyph. For judgements with a direction, `top` above a limit and `bottom` below one stay apart without colour. Default: none.
   */
  statusEdge?: HeatmapStatusEdge;
  /**
   * The label of the one judgement that `label` already conveys in other words («Above the upper limit» for a category «Over»). Declare it
   * from the text the status is built from. A status marked by `statusEdge` whose label equals this or `label`, in the current language, is
   * named in the legend by the category alone, which shows its mark. Every other status keeps its own swatch and name beside the category,
   * however many there are. Default: only a status with the category's own name is conveyed.
   */
  coversStatus?: Text;
};
export type HeatmapSpec = ChartReferenceOptions & {
  kind: 'heatmap';
  /** Explicit axis order. Missing coordinates remain empty; null is an unmeasured cell. */
  xLabels: string[]; yLabels: string[]; cells: HeatmapCell[];
  /**
   * `time`: x labels are wall-clock times (`YYYY-MM-DD`, or with ` HH:mm` or ` HH:mm:ss`; `T` may replace the space) in ascending order, and
   * the axis writes them by the shared date rule. Default `category`: labels are printed as given. Tooltip, table and callbacks keep the given label.
   */
  xType?: 'category' | 'time';
  /** Label for explicit null values. Defaults to the localized Not measured label. */
  nullLabel?: string;
  /** Controlled plot outline and fallback action cell by axis label. Null clears it; `label` can replace the default summary label. */
  selectedCell?: { x: string; y: string; label?: string } | null;
  /** Opt-in categorical fill and legend; missing/unknown category ids use the unknown fill and label. */
  categories?: readonly HeatmapCategory[];
  /** Positive row floor in px; fill plots scroll vertically, other sizes grow. Shows every y label. */
  minRowHeight?: number;
  /** Reveal this y label inside a row-floor plot when it changes. Independent of cell selection. */
  revealRow?: string;
  /** Keep status outlines and accessible text; omit repeated cell glyphs. Default: marker. */
  statusDisplay?: 'marker' | 'border';
  /** Thresholds are only for approved real judgements, not inferred status. */
  scale?: { type: 'sequential'; domain?: [number, number] }
    | { type: 'diverging'; pivot: number; pivotLabel?: string; domain?: [number, number]; lowerIsBetter?: boolean }
    | { type: 'threshold'; breaks: [number, number]; labels: [string, string, string] };
  valueFormat?: (v: number) => string;
  /** Explicit drill from Details only; canvas clicks select. */
  onCellClick?: (x: string, y: string) => void;
  /** Opt-in canvas gesture; the keyboard selection action invokes the same callback. */
  cellActivation?: { on: 'click' | 'dblclick'; onActivate: (x: string, y: string) => void };
};

const sequential = [colors.seq0, colors.seq1, colors.seq2, colors.seq3, colors.seq4] as const;
const diverging = [colors.div0, colors.div1, colors.div2, colors.div3, colors.div4] as const;

const DATE_LENGTH = 'YYYY-MM-DD'.length;
const MINUTE_LENGTH = 'YYYY-MM-DDTHH:mm'.length;
function labelTime(label: string) {
  const text = label.replace(' ', 'T');
  if (text.length === DATE_LENGTH) return wallClockEpochMs(`${text}T00:00:00`);
  return wallClockEpochMs(text.length === MINUTE_LENGTH ? `${text}:00` : text);
}

/**
 * The times of the columns when the axis fits labels to them, else null. The one answer for the axis and for whoever must know that the
 * drawing depends on a font: a declared time heatmap whose names are not all ascending times is drawn, and behaves, as a category one.
 */
export function heatmapColumnTimes({ xType, xLabels }: Pick<HeatmapSpec, 'xType' | 'xLabels'>): number[] | null {
  if (xType !== 'time' || xLabels.length === 0) return null;
  const times: number[] = [];
  for (const label of xLabels) {
    const time = labelTime(label);
    if (time === null || time <= (times.at(-1) ?? -Infinity)) {
      diagnostic('heatmap time labels must be ascending wall-clock times; labels are printed as given');
      return null;
    }
    times.push(time);
  }
  return times;
}

type FittedColumns = { every: number; texts: string[] };
type TimeColumns = {
  /** Copied, so new contents in a reused array are new columns. */
  labels: string[];
  plotWidth: number;
  font: string;
  axisLabel: { interval: (index: number) => boolean; formatter: (label: string, index: number) => string };
};
/** By chart. The engine and the pinned column axis redraw when these functions change, so equal columns keep theirs. */
const timeColumns = new WeakMap<object, TimeColumns>();
/** One layout pass asks for two widths, before and after the axis labels take their room. */
const FITTED_WIDTHS = 8;

/** Every how many columns a tick is written, and its text. No label is left for the engine to drop: each one is dated against the tick drawn before it. */
export function fitTimeColumns(times: readonly number[], width: number | undefined, font: ChartTextFont): FittedColumns {
  const write = (every: number) => {
    const ticks: number[] = [];
    for (let index = 0; index < times.length; index += every) ticks.push(itemAt(times, index));
    return drawnTickLabels(ticks, times);
  };
  // Without a laid-out plot there is nothing to fit.
  if (width === undefined) return { every: 1, texts: write(1) };
  const pitch = width / times.length;
  // No closer stride can fit. The margin keeps a rounding error from passing over one that fits exactly.
  let every = Math.max(1, Math.min(times.length, Math.ceil(shortestLabelPitch(font) / pitch - 1e-9)));
  let texts = write(every);
  while (every < times.length && !timeLabelsFit(texts, index => (index * every + 0.5) * pitch, font, width + PLOT_INSET)) {
    every += 1;
    texts = write(every);
  }
  return { every, texts };
}

/**
 * The time columns' tick rule. The engine asks for it inside its own layout, on the first draw as on a resize, and the pinned column axis asks
 * the same functions. Both read one fit, made for the plot width of the chart's engine and the font this option was built in. An arrived font
 * makes a new rule. `plotWidth` serves a plot no engine reports for.
 */
function timeColumnAxis(labels: readonly string[], times: readonly number[], heatmapGrid: HeatmapGridSpec | null, plotWidth: number): TimeColumns {
  const font = rowAxisFont();
  const fontKey = JSON.stringify(font);
  const owner = heatmapGrid ?? labels;
  const held = timeColumns.get(owner);
  if (held && held.plotWidth === plotWidth && held.font === fontKey && sameDrawing(held.labels, labels)) return held;

  const fitted = new Map<number | undefined, FittedColumns>();
  const current = () => {
    const width = (heatmapGrid && heatmapPlotWidthByGrid.get(heatmapGrid)?.()) ?? (plotWidth > 0 ? plotWidth : undefined);
    let columns = fitted.get(width);
    if (!columns) {
      if (fitted.size >= FITTED_WIDTHS) fitted.clear();
      fitted.set(width, columns = fitTimeColumns(times, width, font));
    }
    return columns;
  };
  const next: TimeColumns = {
    labels: [...labels], plotWidth, font: fontKey,
    axisLabel: {
      interval: index => index % current().every === 0,
      formatter: (_, index) => {
        const { every, texts } = current();
        return texts[index / every] ?? '';
      },
    },
  };
  timeColumns.set(owner, next);
  return next;
}

/** The colour ramp of a heatmap drawn without categories or valid thresholds. */
export function heatmapRamp({ scale, validThreshold, cells }: { scale: HeatmapSpec['scale']; validThreshold: boolean; cells: readonly HeatmapCell[] }): HeatmapRampScale {
  if (!validThreshold) diagnostic('threshold breaks must be increasing; using sequential scale');
  let domain = scale && 'domain' in scale ? scale.domain : undefined;
  const values = cells.flatMap(cell => cell.value === null ? [] : [cell.value]);
  if (!domain) {
    domain = values.length ? [Math.min(...values), Math.max(...values)] : [0, 0];
  }
  const decimals = ownDecimals([...values, ...domain, ...(scale?.type === 'diverging' ? [scale.pivot] : [])]);
  if (scale?.type !== 'diverging') return heatmapRampScale(domain, sequential, decimals);
  const [low, lowMiddle, middle, highMiddle, high] = diverging;
  return heatmapRampScale(domain, scale.lowerIsBetter === false ? [high, highMiddle, middle, lowMiddle, low] : diverging, decimals, scale.pivot);
}

export function buildHeatmapOption({ spec, columnTimes = heatmapColumnTimes(spec), cells, rows, scale, validThreshold, ramp, plotSize, heatmapGrid, rowFloor, effectiveControlledKey, isOutlinedKey, valueText, unit, textWidths = createTextWidths() }: {
  spec: HeatmapSpec; columnTimes?: readonly number[] | null; cells: readonly HeatmapCell[]; rows: readonly ChartRow[];
  scale: HeatmapSpec['scale']; validThreshold: boolean; ramp: HeatmapRampScale | undefined;
  plotSize: { width: number; height: number }; heatmapGrid: HeatmapGridSpec | null; rowFloor: number | undefined;
  effectiveControlledKey: string | null; isOutlinedKey: (key: string) => boolean; valueText: (value: number | null) => string;
  /** Read after the value in the tooltip. The cells leave it to the chart's one unit line. */
  unit?: string;
  /** Held by the chart, so a rebuild with the same values measures none of them again. */
  textWidths?: TextWidths;
}): EChartsCoreOption {
  const theme = chartTheme();
  // One computed-style read per token for this option, not two per cell; index and selection lookups by map and set (#822).
  const read = new Map<ThemeColorToken, string>();
  const tone = (name: ThemeColorToken) => { let value = read.get(name); if (value === undefined) { value = token(name); read.set(name, value); } return value; };
  const xIndex = new Map(spec.xLabels.map((label, index) => [label, index] as const));
  const yIndex = new Map(spec.yLabels.map((label, index) => [label, index] as const));
  const borderOnly = spec.statusDisplay === 'border';
  const categories = spec.categories !== undefined ? new Map(spec.categories.map(category => [category.id, category])) : undefined;
  const categoryTokens = (cell: HeatmapCell) => {
    const category = cell.category === undefined ? undefined : categories?.get(cell.category);
    return category ? HEATMAP_CATEGORY_TOKENS[category.tone] : UNKNOWN_HEATMAP_CATEGORY_TOKENS;
  };
  function cellColor(value: number | null) {
    if (value === null) return tone(colors.unknown);
    if (scale?.type === 'threshold' && validThreshold) return tone(value < scale.breaks[0] ? colors.good : value < scale.breaks[1] ? colors.warn : colors.critical);
    const shade = ramp?.colorFor(value);
    return shade === undefined ? undefined : tone(shade);
  }
  const heatmapSeries = () => {
    const size = heatmapSymbolSize(plotSize.width, plotSize.height, spec.xLabels.length, spec.yLabels.length);
    const takenIds = new Set<string>();
    const selectionStroke = tone(colors.selection);
    const paint = heatmapOutlineColors(tone, theme.tooltip.textStyle.color);
    const surface = tone('surface-card');
    const foreground = theme.tooltip.textStyle.color;
    // eslint-disable-next-line shadcn/no-raw-colors -- SDK theme token for a light label on the darkest chart fills
    const valueLight = tone('text-on-accent');
    const labelFontSize = theme.referenceLine.label.fontSize;
    let measured: { generation: number; font: ChartTextFont; widthOf: TextWidthOf } | undefined;
    /** The font is read when a cell is first drawn, so an option that never is keeps the widths of the one that was, and again when one arrives. */
    const labelFont = () => {
      const generation = getChartFontGeneration();
      if (measured?.generation !== generation) measured = { generation, font: { fontFamily: chartFontFamily(), fontSize: labelFontSize, fontWeight: 400 }, widthOf: textWidths.pass() };
      return measured;
    };
    const labelBox = (text: string | undefined, glyph: ChartStatus | undefined, inline = false) => {
      const { font, widthOf } = labelFont();
      return heatmapStatusLabelSize(text, glyph, font, widthOf, inline);
    };
    /** A label between the band and the ring opposite. */
    const fitsEdge = (text: string, box: { width: number; height: number }) => {
      const { width, height } = labelBox(text, undefined);
      const { ring, band } = heatmapEdgeFrame(box);
      return cellValuesFit([{ width, height: plainNumberHeight(text, labelFont().font) ?? height, padding: CHART_MARKS.heatmapLabelPadding, covered: { width: 2 * ring, height: ring + band } }], box);
    };
    type StatusPaint = ReturnType<typeof paint.status>;
    const labelPadding = (cell: { width: number; height: number }, statusPaint: StatusPaint | undefined) => {
      const ring = statusRing(Math.min(cell.width, cell.height));
      return CHART_MARKS.heatmapLabelPadding + (statusPaint ? ring.border + (statusPaint.backing ? ring.backing : 0) : 0);
    };
    /** Each different value the plot draws. */
    const drawnValues = new Set<string>();
    let decided: { size: readonly [number, number]; generation: number; writes: boolean } | undefined;
    /**
     * Whether the grid writes its values: all do, or none, so that a missing one never reads as a cell without data. A cell without a mark
     * decides, for its neighbours cannot tell why a mark elsewhere would take their numbers.
     */
    const gridWrites = (size: readonly [number, number]): boolean => {
      const generation = getChartFontGeneration();
      if (decided?.size !== size || decided.generation !== generation) {
        const cell = { width: size[0], height: size[1] };
        decided = { size, generation, writes: cellValuesFit(Array.from(drawnValues, text => ({ ...labelBox(text, undefined), padding: labelPadding(cell, undefined) })), cell) };
      }
      return decided.writes;
    };
    const textByFill = new Map<string, { color: string; backgroundColor?: string }>();
    const categoryText = new Map<ThemeColorToken, { color: string; backgroundColor?: string }>();
    const labelPaint = (fill: string) => {
      const cached = textByFill.get(fill);
      if (cached) return cached;
      let color = foreground;
      let contrast = chartColorContrast(foreground, fill);
      for (const candidate of [valueLight, surface]) {
        const score = chartColorContrast(candidate, fill);
        if (score > contrast) { color = candidate; contrast = score; }
      }
      const result = contrast >= HEATMAP_TEXT_CONTRAST ? { color } : { color: foreground, backgroundColor: surface };
      textByFill.set(fill, result);
      return result;
    };
    const categoryLabelPaint = ({ fill, text }: { fill: ThemeColorToken; text: ThemeColorToken }) => {
      const cached = categoryText.get(fill);
      if (cached) return cached;
      const color = tone(text);
      const background = tone(fill);
      const result = chartColorContrast(color, background) >= HEATMAP_TEXT_CONTRAST ? { color } : labelPaint(background);
      categoryText.set(fill, result);
      return result;
    };
    const missingCells: (number | null)[][] = [];
    const statusCells: Parameters<typeof heatmapStatusOutlines>[0][number][] = [];
    const edgeCells: Parameters<typeof heatmapStatusEdges>[0][number][] = [];
    const selectionItems: Parameters<typeof heatmapSelectionOutlines>[0][number][] = [];
    const data = cells.map((cell, index) => {
      const key = keyOf(cell.x, cell.y);
      const controlled = key === effectiveControlledKey;
      const outlined = isOutlinedKey(key);
      const x = xIndex.get(cell.x) ?? -1;
      const y = yIndex.get(cell.y) ?? -1;
      const value = [x, y, cell.value];
      const category = categories && categoryTokens(cell);
      const fill = category ? tone(category.fill) : cellColor(cell.value);
      const status = cell.status;
      const statusPaint = status && fill !== undefined ? paint.status(status, fill) : undefined;
      const edge = rows[index]?.statusEdge;
      if (statusPaint && edge) edgeCells.push({ value, stroke: statusPaint.stroke, edge });
      else if (status && fill !== undefined) statusCells.push({ value, status, fill, opacity: 1 });
      if (outlined && x >= 0 && y >= 0) selectionItems.push({ x, y, dashed: cell.value === null && !controlled });
      if (!status && cell.value === null) missingCells.push(value);
      const markerStatus = borderOnly || edge ? undefined : status;
      const marker = markerStatus && statusMarker(markerStatus, { fontSize: labelFontSize, color: tone(statusColorToken(markerStatus)), surface });
      const label = valueText(cell.value);
      const combined = marker ? `${label}\n{statusGap| }\n${marker.formatter}` : label;
      if (cell.value !== null && x >= 0 && y >= 0) drawnValues.add(label);
      const formatter = () => {
        const next = (heatmapGrid && heatmapSizeByGrid.get(heatmapGrid)) ?? size;
        // SSR and engine substitutes can provide their own symbol size without the visual stage.
        if (!next[0] && !next[1] && !(heatmapGrid && heatmapSizeByGrid.has(heatmapGrid))) return combined;
        const box = { width: next[0], height: next[1] };
        const fits = (text: string | undefined, glyph: ChartStatus | undefined, inline = false) => cellValuesFit([{ ...labelBox(text, glyph, inline), padding: labelPadding(box, statusPaint) }], box);
        const markAlone = () => marker && fits(undefined, markerStatus) ? marker.formatter : '';
        if (edge) return (cell.value === null || gridWrites(next)) && fitsEdge(label, box) ? label : '';
        if (cell.value !== null) {
          if (!gridWrites(next)) return markAlone();
          // The grid has answered for a cell without a mark. One with a mark has less room, and gives way by itself.
          if (!status) return combined;
          if (marker && !fits(label, markerStatus) && fits(label, markerStatus, true)) return `${label}{markGap| }${marker.formatter}`;
        }
        // The word for a missing reading is no value, so it comes here at once: it stands for its own cell alone.
        return fits(label, markerStatus) ? combined : markAlone() || (fits(label, undefined) ? label : '');
      };
      return {
        value,
        // The text is data as well as the formatter's result: a declared panel holds an equal drawing, and functions compare equal.
        labelText: label,
        itemStyle: { color: fill, borderWidth: 0 },
        label: {
          ...marker, show: true, position: 'inside', fontSize: labelFontSize, formatter,
          ...(marker && { rich: { ...marker.rich, statusGap: { height: CHART_MARKS.heatmapStatusLabelGap, lineHeight: CHART_MARKS.heatmapStatusLabelGap }, markGap: { width: CHART_MARKS.heatmapStatusInlineGap } } }),
          ...(category ? categoryLabelPaint(category) : labelPaint(fill ?? surface)),
          textBorderWidth: 0,
          // To the middle of the room the band leaves.
          ...(edge && { offset: [0, (edge === 'top' ? 1 : -1) * (CHART_MARKS.heatmapEdgeBand - CHART_MARKS.heatmapEdgeRing) / 2] }),
        },
      };
    });
    return [
      { type: 'scatter', symbol: heatmapSymbol(size[0] > 0 && size[1] > 0 ? size : [CHART_MARKS.heatmapGap, CHART_MARKS.heatmapGap]), symbolSize: size, itemStyle: { opacity: 1 }, emphasis: { disabled: true, focus: 'none', scale: false, itemStyle: { color: 'inherit', opacity: 1 } }, ...referenceMarkOptions(theme, spec.referenceMarks), data },
      ...heatmapMissingOutlines(missingCells, size, takenIds, tone(colors.pattern)),
      ...heatmapStatusOutlines(statusCells, size, takenIds, paint.status),
      ...heatmapStatusEdges(edgeCells, size, takenIds),
      ...heatmapSelectionOutlines(selectionItems, size, takenIds, selectionStroke, () => surface),
    ];
  };
  const columns = columnTimes ? timeColumnAxis(spec.xLabels, columnTimes, heatmapGrid, plotSize.width) : undefined;
  return {
    tooltip: kindItemTooltip<{ dataIndex: number }>(params => {
      const row = rows[params.dataIndex];
      return row && [`${row.x} · ${row.y}: ${row.value === null ? valueText(null) : valueWithUnit(valueText(row.value), unit)}`, row.categoryLabel, statusText(row.status, row.statusEdge), heatmapReadingDetail(row)];
    }),
    grid: { top: PLOT_INSET, bottom: PLOT_INSET, left: PLOT_INSET, right: PLOT_INSET, containLabel: true },
    xAxis: { type: 'category', data: columns?.labels ?? spec.xLabels, axisLine: theme.axisLine, axisLabel: { ...theme.axisLabel, ...(columns ? { ...columns.axisLabel, hideOverlap: false } : { fitNames: {} }) }, splitLine: theme.splitLine },
    yAxis: { type: 'category', data: spec.yLabels, axisLine: theme.axisLine, axisLabel: { ...theme.axisLabel, fitNames: { all: !!rowFloor } satisfies FitNames }, splitLine: theme.splitLine },
    ...brushOptions({ heatmap: true }),
    series: heatmapSeries(),
  };
}
