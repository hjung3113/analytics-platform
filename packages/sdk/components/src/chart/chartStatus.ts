import type { ThemeColorToken } from '@ap/ui/theme';
import type { CustomSeriesOption } from 'echarts/charts';
import type { ChartPoint, ChartSeries } from './AnalysisChartFrame';
import { chartTheme, token } from './EChart';
import { CHART_MARKS, chartMarkFontSize } from './chartMarks';
import { measureChartText, type ChartTextFont } from './chartTextMeasure';
import { helperSeriesId } from './helperSeriesId';
import { itemAt } from '../itemAt';
import { HEATMAP_CELL_INSET, heatmapSymbolSize } from './analysisChartGeometry';

/** Consumer-given judgement. The chart never derives a status from a value or a scale. */
export type ChartStatus = {
  /** Colour always accompanies a distinct marker and the label/reason text. */
  tone: 'danger' | 'warning' | 'neutral';
  /** Short name; distinct (tone, label) pairs form the status legend. */
  label: string;
  /** Per-piece text for tooltip, summary, keyboard table and CSV. */
  reason?: string;
  /**
   * Optional one-character symbol that replaces the tone's default glyph, for a menu whose judgement has a direction
   * (for example ▼ for "below the lower limit"). Anything but a single character, or one of `{ } |` (the chart's
   * rich-text syntax), falls back to the tone glyph. Give the same marker to every status with the same (tone, label).
   */
  marker?: string;
};
/** Severity only, no direction: a filled square, a diamond, an open circle (#2363). Danger is a square, not a circle, so it never shares a shape with a plain (circle) point in a legend (#2383). */
export const STATUS_GLYPHS = { danger: '■', warning: '◆', neutral: '○' } as const;
const usableMarker = (marker: string | undefined) => marker !== undefined && [...marker].length === 1 && !/[\s{}|]/.test(marker);
/** The symbol drawn and written for a status: the menu's `marker` when usable, otherwise the tone glyph. */
export const statusGlyph = (status: ChartStatus) => usableMarker(status.marker) ? status.marker! : STATUS_GLYPHS[status.tone];
const STATUS_TOKENS = { danger: 'chart-status-critical', warning: 'chart-status-warn', neutral: 'chart-no-data-pattern' } as const satisfies Record<ChartStatus['tone'], ThemeColorToken>;
export const statusColorToken = (status: ChartStatus) => STATUS_TOKENS[status.tone];
export const statusColor = (status: ChartStatus) => token(statusColorToken(status));
const contrast = (a: string, b: string) => {
  const luminance = (rgb: string) => {
    const channels = rgb.match(/[\d.]+/g)?.slice(0, 3).map(Number);
    if (!channels || channels.length !== 3) return null;
    const scaled = channels.map(v => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
    return itemAt(scaled, 0) * 0.2126 + itemAt(scaled, 1) * 0.7152 + itemAt(scaled, 2) * 0.0722;
  };
  const x = luminance(a); const y = luminance(b);
  return x === null || y === null ? 0 : (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
type NeutralColors = { surface: string; foreground: string };

function statusNeutrals(): NeutralColors {
  return { surface: token('surface-card'), foreground: chartTheme().tooltip.textStyle.color };
}

function mostContrastingNeutral({ surface, foreground }: NeutralColors, fill: string) {
  return contrast(foreground, fill) >= contrast(surface, fill) ? foreground : surface;
}

/** Neutral has no severity hue: use the pattern token when it meets 3:1, otherwise an existing neutral foreground that does. */
export function statusBorderColor(status: ChartStatus, fill: string, color = statusColor(status), neutrals = statusNeutrals) {
  if (status.tone !== 'neutral' || contrast(color, fill) >= 3) return color;
  return mostContrastingNeutral(neutrals(), fill);
}
/** Match scatter's effective fill without changing the value series or its default opacity. */
export function statusFill(fill: string, opacity: number) {
  const rgb = (color: string) => color.match(/[\d.]+/g)?.slice(0, 3).map(Number);
  const foreground = rgb(fill); const surface = rgb(token('surface-card'));
  if (!foreground || !surface) return fill;
  return `rgb(${foreground.map((v, n) => v * opacity + (surface[n] ?? NaN) * (1 - opacity)).join(',')})`;
}
/** Neutral stroke that separates a low-contrast `stroke` from `fill` (>= 3:1 on both sides when possible). */
function contrastingBacking(stroke: string, fill: string, neutrals = statusNeutrals): string | undefined {
  if (contrast(stroke, fill) >= 3) return undefined;
  const { surface, foreground } = neutrals();
  const score = (color: string) => Math.min(contrast(stroke, color), contrast(fill, color));
  return score(surface) >= score(foreground) ? surface : foreground;
}
/** Keep severity hue; a second, neutral stroke separates a low-contrast outline from its fill. */
export function statusBacking(status: ChartStatus, fill: string) {
  return contrastingBacking(statusBorderColor(status, fill), fill);
}
/**
 * Status ring widths for a cell or bar piece whose shorter side is `size` px (#2351): a 2px border and a 2px backing
 * just inside it, together at most a quarter of the size per side, so a thin cell keeps most of its fill. A backing
 * thinner than half a pixel is dropped.
 */
export function statusRing(size: number) {
  const budget = Math.max(0, size / 4);
  const border = Math.min(2, budget);
  const backing = Math.min(2, budget - border);
  return { border, backing: backing >= 0.5 ? backing : 0 };
}
type HeatmapRingItem = { value: (number | null)[]; stroke: string };

function heatmapRectRing<T extends HeatmapRingItem>(
  id: string,
  z: number,
  items: readonly T[],
  symbolSize: number[],
  measureRing: (shortSide: number, item: T) => { lineWidth: number; inset: number; stroke?: string },
) {
  const [width = 0, height = 0] = symbolSize;
  const unmeasured = width === 0 && height === 0;
  return {
    id, type: 'custom', z, silent: true, animation: false, clip: true, tooltip: { show: false }, emphasis: { disabled: true },
    data: items.map((c, index) => [c.value[0], c.value[1], index]),
    renderItem: (params: { coordSys?: { width: number; height: number } } | null, api: { value: (dimension: number) => unknown; coord: (point: unknown[]) => number[]; size?: (size: number[]) => number[] }) => {
      // The band size uses the absolute axis span even when margins leave a negative grid dimension.
      const grid = params?.coordSys;
      if (grid && (grid.width <= 0 || grid.height <= 0)) return;
      const [cx = 0, cy = 0] = api.coord([api.value(0), api.value(1)]);
      const live = unmeasured ? api.size?.([1, 1]) : undefined;
      const [cellWidth, cellHeight] = live ? heatmapSymbolSize(live[0] ?? 0, live[1] ?? 0, 1, 1) : [width, height];
      const cellDrawn = cellWidth > 0 && cellHeight > 0;
      const item = itemAt(items, Number(api.value(2)));
      const { lineWidth, inset, stroke = item.stroke } = measureRing(Math.min(cellWidth, cellHeight), item);
      const shape = {
        x: cx - cellWidth / 2 + inset,
        y: cy - cellHeight / 2 + inset,
        width: Math.max(0, cellWidth - 2 * inset),
        height: Math.max(0, cellHeight - 2 * inset),
      };
      return { type: 'rect', ignore: !cellDrawn || lineWidth <= 0, shape, style: { fill: 'none', stroke, lineWidth }, blur: { style: { opacity: 1 } } };
    },
  };
}

type HeatmapStatusCell = { value: (number | null)[]; status: ChartStatus; fill: string; opacity?: number };
type HeatmapStatusPaint = { stroke: string; backing: string | undefined };

function defaultHeatmapStatusPaint(status: ChartStatus, fill: string): HeatmapStatusPaint {
  const stroke = statusBorderColor(status, fill);
  return { stroke, backing: contrastingBacking(stroke, fill) };
}

export function heatmapOutlineColors(selection: string, read: (token: ThemeColorToken) => string, foreground: string) {
  const neutrals = () => ({ surface: read('surface-card'), foreground });
  const statusByTone = new Map<ChartStatus['tone'], Map<string, HeatmapStatusPaint>>();
  const selectionByFill = new Map<string, { backing: string | undefined }>();
  return {
    gutter: () => mostContrastingNeutral(neutrals(), selection),
    status(status: ChartStatus, fill: string) {
      let byFill = statusByTone.get(status.tone);
      if (!byFill) {
        byFill = new Map();
        statusByTone.set(status.tone, byFill);
      }
      let paint = byFill.get(fill);
      if (!paint) {
        const stroke = statusBorderColor(status, fill, read(statusColorToken(status)), neutrals);
        paint = { stroke, backing: contrastingBacking(stroke, fill, neutrals) };
        byFill.set(fill, paint);
      }
      return paint;
    },
    selection(fill: string) {
      let paint = selectionByFill.get(fill);
      if (!paint) {
        paint = { backing: contrastingBacking(selection, fill, neutrals) };
        selectionByFill.set(fill, paint);
      }
      return paint;
    },
  };
}

/**
 * Opaque, silent borders above the scatter fill. Both rings are drawn inside the cell (#2351)
 * as pixel rectangles: a scatter symbol stretches its stroke unevenly on rectangular cells.
 */
export function heatmapStatusOutlines(
  cells: readonly HeatmapStatusCell[],
  symbolSize: number[],
  takenSeriesIds: Set<string>,
  getPaint = defaultHeatmapStatusPaint,
) {
  if (!cells.length) return [];
  const [width = 0, height = 0] = symbolSize;
  const { backing: backingWidth } = statusRing(width || height ? Math.min(width, height) : Infinity);
  const outlines: HeatmapRingItem[] = [];
  const backings: HeatmapRingItem[] = [];
  for (const cell of cells) {
    const fill = cell.opacity === 1 ? cell.fill : statusFill(cell.fill, cell.opacity ?? 0.8);
    const { stroke, backing } = getPaint(cell.status, fill);
    outlines.push({ value: cell.value, stroke });
    if (backingWidth && backing) backings.push({ value: cell.value, stroke: backing });
  }
  const backingRing = (shortSide: number) => {
    const { border, backing } = statusRing(shortSide);
    return { lineWidth: backing, inset: border + backing / 2 };
  };
  const outlineRing = (shortSide: number) => {
    const { border } = statusRing(shortSide);
    return { lineWidth: border, inset: border / 2 };
  };
  return [
    ...(backings.length ? [heatmapRectRing(helperSeriesId('__statusBacking', takenSeriesIds), 3, backings, symbolSize, backingRing)] : []),
    heatmapRectRing(helperSeriesId('__statusOutline', takenSeriesIds), 4, outlines, symbolSize, outlineRing),
  ];
}

type HeatmapStatusSelection = {
  hasBacking: boolean;
  measureLabel: () => { width: number; height: number };
};
type HeatmapSelectionItem = { x: number; y: number; backing: string | undefined; status?: HeatmapStatusSelection; dashed: boolean };
type HeatmapRect = { x: number; y: number; width: number; height: number };
type RenderSelection = Exclude<CustomSeriesOption['renderItem'], string | undefined>;
type SelectionRingPaint = { fill: 'none'; stroke: string; lineWidth: number; lineDash?: 'dashed' };
const MIN_SELECTION_BACKING = 0.5;
const MAX_SELECTION_BACKING = 2;
const SELECTION_RING_WIDTH = CHART_MARKS.selectionRingWidth;
const STATUS_SELECTION_WIDTH = 2;
const STATUS_SELECTION_HALO = 1;
const STATUS_SELECTION_LABEL_GAP = 1;
// Two sides may together cover at most half of the short side.
const MIN_SELECTION_RING_SIDE = 4 * (SELECTION_RING_WIDTH / 2 + MIN_SELECTION_BACKING);
const COMPACT_SELECTION_WIDTH = 2;
const COMPACT_SELECTION_HALO = 1;
const COMPACT_SELECTION_DEPTH = COMPACT_SELECTION_WIDTH / 2 + COMPACT_SELECTION_HALO;
const MIN_COMPACT_SELECTION_SIDE = 8;
const SELECTION_SIDES = [
  { dx: -1, dy: 0, axis: 'x', sign: -1 },
  { dx: 1, dy: 0, axis: 'x', sign: 1 },
  { dx: 0, dy: 1, axis: 'y', sign: -1 },
  { dx: 0, dy: -1, axis: 'y', sign: 1 },
] as const;

function selectionRings(rects: HeatmapRect[], style: SelectionRingPaint) {
  if (rects.length === 1) return { type: 'rect' as const, shape: itemAt(rects, 0), style };
  // Marks in the same row with the same paint share one path and one canvas draw.
  const pathData = rects.map(({ x, y, width, height }) => `M${x} ${y}h${width}v${height}h${-width}Z`).join('');
  return { type: 'path' as const, shape: { pathData }, style };
}

function statusSelectionRing(cell: HeatmapRect, status: HeatmapStatusSelection, stroke: string, backing: string) {
  const shortSide = Math.min(cell.width, cell.height);
  const severity = statusRing(shortSide);
  const statusDepth = severity.border + (status.hasBacking ? severity.backing : 0);
  const backingWidth = STATUS_SELECTION_WIDTH + 2 * STATUS_SELECTION_HALO;
  const depth = statusDepth + backingWidth;
  if (depth > shortSide / 4) return;
  const { width, height } = status.measureLabel();
  const clearance = 2 * (depth + STATUS_SELECTION_LABEL_GAP);
  if (cell.width < width + clearance || cell.height < height + clearance) return;

  const inset = statusDepth + backingWidth / 2;
  const shape = { x: cell.x + inset, y: cell.y + inset, width: cell.width - 2 * inset, height: cell.height - 2 * inset };
  return {
    type: 'group' as const,
    children: [
      { type: 'rect' as const, shape, style: { fill: 'none', stroke: backing, lineWidth: backingWidth } },
      { type: 'rect' as const, shape, style: { fill: 'none', stroke, lineWidth: STATUS_SELECTION_WIDTH } },
    ],
  };
}

type HeatmapCoordinate = Pick<HeatmapSelectionItem, 'x' | 'y'>;
type CellAt = (coordinate: HeatmapCoordinate) => HeatmapRect;
type IsSelected = (x: number, y: number) => boolean;

function compactSelectionOutline(
  items: readonly HeatmapSelectionItem[],
  cellAt: CellAt,
  isSelected: IsSelected,
  protectedCells: readonly HeatmapCoordinate[],
  plot: HeatmapRect,
  stroke: string,
  surface: string,
): ReturnType<RenderSelection> {
  const solid: string[] = [];
  const dashed: string[] = [];
  const offset = (side: number) => Math.max(COMPACT_SELECTION_DEPTH, (MIN_COMPACT_SELECTION_SIDE - side) / 2);
  for (const item of items) {
    const cell = cellAt(item);
    const paths = item.dashed ? dashed : solid;
    for (const { dx, dy, axis, sign } of SELECTION_SIDES) {
      if (isSelected(item.x + dx, item.y + dy)) continue;
      const vertical = axis === 'x';
      const half = (vertical ? cell.width : cell.height) / 2;
      const acrossHalf = (vertical ? cell.height : cell.width) / 2;
      const edge = cell[axis] + half + sign * (half + offset(half * 2));
      const center = cell[vertical ? 'y' : 'x'] + acrossHalf;
      const endpoint = (direction: number) => {
        // Category y increases upward while canvas y increases downward.
        const tangentX = item.x + (vertical ? 0 : direction);
        const tangentY = item.y - (vertical ? direction : 0);
        let reach = acrossHalf + offset(acrossHalf * 2);
        if (isSelected(tangentX, tangentY)) {
          reach = acrossHalf + HEATMAP_CELL_INSET;
          if (isSelected(tangentX + dx, tangentY + dy)) {
            // Meet the perpendicular edge at an inside corner.
            reach += HEATMAP_CELL_INSET - offset(acrossHalf * 2);
          }
        }
        return center + direction * reach;
      };
      const from = endpoint(-1);
      const to = endpoint(1);
      paths.push(vertical ? `M${edge} ${from}L${edge} ${to}` : `M${from} ${edge}L${to} ${edge}`);
    }
  }

  // Opposite winding carves out the selected fills, including where a stroke passes a diagonal cell.
  // Give the plot perimeter enough room to draw the complete outside stroke at edges and corners.
  const margin = MIN_COMPACT_SELECTION_SIDE + COMPACT_SELECTION_DEPTH;
  const left = plot.x - margin;
  const top = plot.y - margin;
  const width = plot.width + 2 * margin;
  const height = plot.height + 2 * margin;
  const holes = protectedCells.map(point => {
    const { x, y, width, height } = cellAt(point);
    return `M${x} ${y}v${height}h${width}v${-height}Z`;
  });
  const clipPath = {
    type: 'path' as const,
    shape: { pathData: `M${left} ${top}h${width}v${height}h${-width}Z${holes.join('')}` },
  };
  const draw = (pathData: string, color: string, lineWidth: number, lineDash?: 'dashed') => ({
    type: 'path' as const,
    shape: { pathData },
    style: { fill: 'none', stroke: color, lineWidth, lineCap: 'square' as const, lineDash },
  });
  const solidPath = solid.join('');
  const dashedPath = dashed.join('');
  const haloWidth = COMPACT_SELECTION_WIDTH + 2 * COMPACT_SELECTION_HALO;
  return {
    type: 'group',
    clipPath,
    children: [
      ...(solidPath ? [draw(solidPath, surface, haloWidth)] : []),
      ...(dashedPath ? [draw(dashedPath, surface, haloWidth)] : []),
      ...(solidPath ? [draw(solidPath, stroke, COMPACT_SELECTION_WIDTH)] : []),
      ...(dashedPath ? [draw(dashedPath, stroke, COMPACT_SELECTION_WIDTH, 'dashed')] : []),
    ],
  };
}

export function heatmapSelectionOutlines(
  items: readonly HeatmapSelectionItem[],
  symbolSize: number[],
  takenSeriesIds: Set<string>,
  stroke: string,
  getGutterBacking: () => string,
  getSurface: () => string,
): CustomSeriesOption[] {
  if (!items.length) return [];
  const [width = 0, height = 0] = symbolSize;
  const unmeasured = width === 0 && height === 0;
  const gutterBacking = getGutterBacking();
  const surface = getSurface();
  const rows = new Map<number, { selected: Set<number>; ordinary: HeatmapSelectionItem[] }>();
  for (const item of items) {
    let row = rows.get(item.y);
    if (!row) rows.set(item.y, row = { selected: new Set(), ordinary: [] });
    row.selected.add(item.x);
    if (!item.status) row.ordinary.push(item);
  }
  const isSelected: IsSelected = (x, y) => rows.get(y)?.selected.has(x) ?? false;
  const renderItem: RenderSelection = (params, api) => {
    if (params.coordSys.type !== 'cartesian2d') return;
    // ECharts supplies the laid-out Cartesian rectangle, though its declared type only includes `type`.
    const plot = params.coordSys as HeatmapRect & typeof params.coordSys;
    if (plot.width <= 0 || plot.height <= 0) return;
    const index = Number(api.value(2));
    const item = itemAt(items, index);
    const live = unmeasured ? api.size?.([1, 1]) : undefined;
    const [w, h] = Array.isArray(live) ? heatmapSymbolSize(live[0] ?? 0, live[1] ?? 0, 1, 1) : [width, height];
    const shortSide = Math.min(w, h);
    if (shortSide <= 0) return;
    const compact = shortSide < MIN_SELECTION_RING_SIDE;
    const ordinary = rows.get(item.y)!.ordinary;
    // The first ordinary cell in the row draws its siblings. Status and compact edges use their own geometry.
    if (!compact && !item.status && ordinary[0] !== item) return;
    const cellAt: CellAt = ({ x, y }) => {
      const [cx = 0, cy = 0] = api.coord([x, y]);
      return { x: cx - w / 2, y: cy - h / 2, width: w, height: h };
    };
    if (compact || item.status) {
      if (compact && index !== 0) return;
      if (!compact && item.status) {
        const inner = statusSelectionRing(cellAt(item), item.status, stroke, gutterBacking);
        if (inner) return inner;
      }
      if (compact) return compactSelectionOutline(items, cellAt, isSelected, items, plot, stroke, surface);
      // A status fallback has its own box. Protect any other selected fills within reach of its halo.
      const neighbours: HeatmapCoordinate[] = [];
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const x = item.x + dx;
          const y = item.y + dy;
          if (isSelected(x, y)) neighbours.push({ x, y });
        }
      }
      return compactSelectionOutline([item], cellAt, () => false, neighbours, plot, stroke, surface);
    }
    const backingWidth = Math.min(MAX_SELECTION_BACKING, shortSide / 4 - SELECTION_RING_WIDTH / 2);
    const inset = (SELECTION_RING_WIDTH + backingWidth) / 2;
    const solid: HeatmapRect[] = [];
    const dashed: HeatmapRect[] = [];
    const backings = new Map<string, HeatmapRect[]>();
    for (const entry of ordinary) {
      const cell = cellAt(entry);
      (entry.dashed ? dashed : solid).push(cell);
      if (!entry.backing) continue;
      let group = backings.get(entry.backing);
      if (!group) backings.set(entry.backing, group = []);
      group.push({ x: cell.x + inset, y: cell.y + inset, width: w - 2 * inset, height: h - 2 * inset });
    }
    const children = Array.from(backings, ([color, rects]) => selectionRings(rects, { fill: 'none', stroke: color, lineWidth: backingWidth }));
    if (solid.length) children.push(selectionRings(solid, { fill: 'none', stroke, lineWidth: SELECTION_RING_WIDTH }));
    if (dashed.length) children.push(selectionRings(dashed, { fill: 'none', stroke, lineWidth: SELECTION_RING_WIDTH, lineDash: 'dashed' }));
    return children.length === 1 ? children[0] : { type: 'group', children };
  };
  return [{
    id: helperSeriesId('__selectionOutline', takenSeriesIds), type: 'custom', z: 5, silent: true, animation: false, clip: false,
    tooltip: { show: false },
    data: items.map(({ x, y }, index) => [x, y, index]), renderItem,
  }];
}
export const statusKey = (status: ChartStatus) => JSON.stringify([status.tone, status.label]);
export const statusLabel = (status: ChartStatus) => `${status.label}${status.reason ? ` · ${status.reason}` : ''}`;
export const statusText = (status: ChartStatus | undefined) => status ? `${statusGlyph(status)} ${statusLabel(status)}` : '';
export function distinctStatuses(statuses: readonly (ChartStatus | undefined)[]): ChartStatus[] {
  const distinct = new Map<string, ChartStatus>();
  for (const status of statuses) if (status && !distinct.has(statusKey(status))) distinct.set(statusKey(status), status);
  return [...distinct.values()];
}
export const chartPointKey = (point: Pick<ChartPoint, 'seriesId' | 'x'>) => JSON.stringify([point.seriesId, point.x]);
/** One visible projection for all series: no null/non-finite pieces or hidden series. */
export function pointStatuses(series: readonly ChartSeries[], pointStatus?: (point: ChartPoint) => ChartStatus | undefined) {
  const statuses = new Map<string, ChartStatus>();
  if (pointStatus) for (const s of series) {
    for (const [x, value] of s.points) {
      if (value === null || !Number.isFinite(value)) continue;
      const point = { x, seriesId: s.id, value };
      const status = pointStatus(point);
      if (status) statuses.set(chartPointKey(point), status);
    }
  }
  return statuses;
}
const STATUS_MARKER_BORDER = 1;
const STATUS_MARKER_PADDING_X = 2;

/** A surface-backed marker stays legible even when threshold/value fill and status colour are identical. */
export function statusMarker(status: ChartStatus, paint?: { fontSize: number; color: string; surface: string }) {
  const fontSize = paint?.fontSize ?? chartMarkFontSize();
  const color = paint?.color ?? statusColor(status);
  const surface = paint?.surface ?? token('surface-card');
  return {
    show: true, formatter: `{status|${statusGlyph(status)}}`, fontSize,
    rich: { status: { color, backgroundColor: surface, borderColor: color, borderWidth: STATUS_MARKER_BORDER, borderRadius: 2, padding: [0, STATUS_MARKER_PADDING_X], fontSize } },
  };
}

/** Space occupied by the centered value and rich status badge, in the font drawn by EChart. */
export function heatmapStatusLabelSize(
  value: string | undefined,
  status: ChartStatus | undefined,
  font: ChartTextFont,
) {
  if (value === undefined && !status) return { width: 0, height: 0 };
  // zrender uses the wide-character width for its default line height.
  const lineHeight = Math.max(font.fontSize, measureChartText('国', font));
  const lines = value?.split('\n') ?? [];
  let width = Math.max(0, ...lines.map(line => measureChartText(line, font)));
  let height = lines.length * lineHeight;
  if (status) {
    width = Math.max(width, measureChartText(statusGlyph(status), font) + 2 * (STATUS_MARKER_PADDING_X + STATUS_MARKER_BORDER));
    height += lineHeight + 2 * STATUS_MARKER_BORDER;
  }
  return { width, height };
}
