import type { ChartSeries } from './AnalysisChartFrame';
import { measureChartText, type ChartTextFont, type TextWidthOf } from './chartTextMeasure';
import { ACTIVE_ROW_FONT_WEIGHT, CHART_MARKS, rowAxisFont } from './chartMarks';
import { itemAt } from '../itemAt';

/** ECharts stacks time marks by index, so each kind needs a common ordered timeline. */
export function projectTimeStack(series: ChartSeries[]) {
  const reference = new Map<string, ChartSeries['points']>();
  let duplicate = false;
  let mismatched = false;
  const displayed = series.map(s => {
    const first = new Map<string, number | null>();
    for (const [x, value] of s.points) {
      if (first.has(x)) duplicate = true;
      else first.set(x, value);
    }
    const points = [...first].sort(([a], [b]) => a.localeCompare(b));
    const kind = s.kind ?? 'line';
    const timeline = reference.get(kind);
    if (!timeline) reference.set(kind, points);
    else if (timeline.length !== points.length || points.some(([x], n) => x !== itemAt(timeline, n)[0])) mismatched = true;
    return { ...s, points };
  });
  return { displayed, duplicate, mismatched };
}

export const SHARE_UNIT = '%';
export const SHARE_MAX = 100;

/** Normalize the measured values at each x. Scaling by the largest value keeps the total finite. */
export function projectStackShares(series: ChartSeries[]) {
  const largest = new Map<string, number>();
  const totals = new Map<string, number>();
  for (const item of series) {
    for (const [x, y] of item.points) {
      if (y === null) continue;
      if (y < 0) return { kind: 'negative' } as const;
      if (Number.isFinite(y)) largest.set(x, Math.max(largest.get(x) ?? 0, y));
    }
  }
  const normalized = (x: string, y: number | null) => {
    const scale = largest.get(x);
    return scale && y !== null && Number.isFinite(y) ? y / scale : null;
  };
  for (const item of series) {
    for (const [x, y] of item.points) totals.set(x, (totals.get(x) ?? 0) + (normalized(x, y) ?? 0));
  }
  const displayed = series.map(item => ({
    ...item, unit: SHARE_UNIT, points: item.points.map(([x, y]): ChartSeries['points'][number] => {
      const value = normalized(x, y);
      const total = totals.get(x);
      return [x, value === null || total === undefined || total === 0 ? null : (value / total) * SHARE_MAX];
    }),
  }));
  return { kind: 'shares', displayed } as const;
}

/** Each axis caps the gap at a quarter of its pitch (`heatmapGapPitchShare`), leaving at least three-quarters to the cell. */
export function heatmapCellGap(pitch: number): number {
  return Math.min(CHART_MARKS.heatmapGap, Math.max(0, pitch * CHART_MARKS.heatmapGapPitchShare));
}

export function heatmapSymbolSize(plotWidth: number, plotHeight: number, xCount: number, yCount: number): [number, number] {
  const pitchX = xCount ? Math.max(0, plotWidth / xCount) : 0;
  const pitchY = yCount ? Math.max(0, plotHeight / yCount) : 0;
  return [pitchX - heatmapCellGap(pitchX), pitchY - heatmapCellGap(pitchY)];
}

export function heatmapCellRadius(width: number, height: number): number {
  return Math.min(CHART_MARKS.heatmapRadius, width / 2, height / 2);
}

export function roundedHeatmapPath({ x, y, width, height }: { x: number; y: number; width: number; height: number }, radius: number): string {
  const right = x + width;
  const bottom = y + height;
  return `M${x + radius} ${y}H${right - radius}Q${right} ${y} ${right} ${y + radius}V${bottom - radius}Q${right} ${bottom} ${right - radius} ${bottom}H${x + radius}Q${x} ${bottom} ${x} ${bottom - radius}V${y + radius}Q${x} ${y} ${x + radius} ${y}Z`;
}

export function heatmapSymbol([width, height]: [number, number]) {
  if (width <= 0 || height <= 0) return 'rect';
  return `path://${roundedHeatmapPath({ x: 0, y: 0, width, height }, heatmapCellRadius(width, height))}`;
}

/** Plot grid margins (px) above and below the category rows; shared by the option and the row-pitch height/reveal maths. */
export const GRID_TOP = 16;
export const GRID_BOTTOM = 44;
/** Row-pitch mode reserves this left gutter (px) for the category labels instead of containLabel, so the row band stays exactly rows × pitch. */
export const ROW_LABEL_GUTTER = 140;
/** Axis label margin, the bold active row and the truncation room (the label is cut at gutter − 12). */
const ROW_AXIS_INSET = 12;
export const ROW_LABEL_ROOM = 8;

export function rowAxisLabelWidth(gutter: number): number {
  return Math.max(0, gutter - ROW_AXIS_INSET);
}

export function rowLabelWidths(label: string, font: ChartTextFont, widthOf: TextWidthOf = measureChartText) {
  return {
    plain: widthOf(label, font),
    bold: widthOf(label, { ...font, fontWeight: ACTIVE_ROW_FONT_WEIGHT }),
  };
}
export const ROW_LABEL_MIN = 32;

/**
 * The plain-row gutter for `rowLabelWidth`: absent = `ROW_LABEL_GUTTER` (every existing chart), a number = that width (at least 32),
 * 'auto' = the longest label's width as the browser draws it at the axis label font (#3638; the per-glyph estimate where nothing measures),
 * never wider than `ROW_LABEL_GUTTER`, so a label 'auto' cuts is one the default cuts too.
 */
export function rowLabelGutter(width: 'auto' | number | undefined, labels: readonly string[], font?: ChartTextFont, widthOf?: TextWidthOf): number {
  if (width === undefined) return ROW_LABEL_GUTTER;
  if (width !== 'auto') return Number.isFinite(width) ? Math.max(ROW_LABEL_MIN, width) : ROW_LABEL_GUTTER;
  const axisFont = font ?? rowAxisFont();
  let longest = 0;
  for (const label of labels) {
    const { plain, bold } = rowLabelWidths(label, axisFont, widthOf);
    longest = Math.max(longest, plain, bold);
  }
  return Math.min(ROW_LABEL_GUTTER, Math.max(ROW_LABEL_MIN, longest + ROW_AXIS_INSET + ROW_LABEL_ROOM));
}
/** WCAG 2.2 2.5.8 target size: the smallest row pitch (px) a horizontal chart may ask for. */
export const ROW_PITCH_MIN = 24;

/** The pitch actually used: below the minimum (or not a finite number) it is clamped. */
export function clampRowPitch(pitch: number): number {
  return Number.isFinite(pitch) ? Math.max(ROW_PITCH_MIN, pitch) : ROW_PITCH_MIN;
}

/** Heatmap `minRowHeight` room (px) above and below the rows: both grid margins and the category-axis label gutter. */
const HEATMAP_AXIS_HEIGHT = 64;

/** Least canvas height of a heatmap with `minRowHeight`: every row at that floor plus the axis room. A `fill` plot shorter than this scrolls. */
export function heatmapMinCanvasHeight(rows: number, minRowHeight: number): number {
  return rows * minRowHeight + HEATMAP_AXIS_HEIGHT;
}

/** Full chart height in `rowPitch` mode: every row at its pitch plus the axis chrome. The frame scrolls this inside its viewport. */
export function rowPitchChartHeight(rows: number, pitch: number): number {
  return rows * clampRowPitch(pitch) + GRID_TOP + GRID_BOTTOM;
}

/**
 * The scrollTop that brings a row into view, or null when it already lies inside the window. Row `index` starts at
 * `GRID_TOP + index × pitch`, the same geometry the option uses; a hidden row is scrolled to the top edge.
 */
export function revealScrollTop(index: number, pitch: number, scrollTop: number, viewportHeight: number): number | null {
  const rowTop = GRID_TOP + index * pitch;
  return rowTop >= scrollTop && rowTop + pitch <= scrollTop + viewportHeight ? null : rowTop;
}

/** Dev-only misuse diagnostic of the frame's row-focus props. */
export function rowFocusDiagnostic(message: string) { if (process.env.NODE_ENV !== 'production') console.warn(`AnalysisChartFrame: ${message}`); }
