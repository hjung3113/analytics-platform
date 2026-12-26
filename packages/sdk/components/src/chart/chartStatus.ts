import type { ThemeColorToken } from '@ap/ui/theme';
import type { CustomSeriesOption } from 'echarts/charts';
import type { ChartPoint, ChartSeries } from './AnalysisChartFrame';
import { chartTheme, token } from './EChart';
import { CHART_MARKS, chartMarkFontSize } from './chartMarks';
import { chartTextLineHeight, measureChartText, measureChartTextLines, type ChartTextFont, type TextWidthOf } from './chartTextMeasure';
import { helperSeriesId } from './helperSeriesId';
import { itemAt } from '../itemAt';
import { heatmapCellGap, heatmapCellRadius, heatmapSymbolSize, roundedHeatmapPath } from './analysisChartGeometry';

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
const usableMarker = (marker: string | undefined): marker is string => marker !== undefined && [...marker].length === 1 && !/[\s{}|]/.test(marker);
/** The symbol drawn and written for a status: the menu's `marker` when usable, otherwise the tone glyph. */
export const statusGlyph = (status: ChartStatus) => usableMarker(status.marker) ? status.marker : STATUS_GLYPHS[status.tone];
const STATUS_TOKENS = { danger: 'chart-status-critical', warning: 'chart-status-warn', neutral: 'chart-no-data-pattern' } as const satisfies Record<ChartStatus['tone'], ThemeColorToken>;
export const statusColorToken = (status: ChartStatus) => STATUS_TOKENS[status.tone];
export const statusColor = (status: ChartStatus) => token(statusColorToken(status));
export const chartColorContrast = (a: string, b: string) => {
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
  return chartColorContrast(foreground, fill) >= chartColorContrast(surface, fill) ? foreground : surface;
}

/** Neutral has no severity hue: use the pattern token when it meets 3:1, otherwise an existing neutral foreground that does. */
export function statusBorderColor(status: ChartStatus, fill: string, color = statusColor(status), neutrals = statusNeutrals) {
  if (status.tone !== 'neutral' || chartColorContrast(color, fill) >= 3) return color;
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
  if (chartColorContrast(stroke, fill) >= 3) return undefined;
  const { surface, foreground } = neutrals();
  const score = (color: string) => Math.min(chartColorContrast(stroke, color), chartColorContrast(fill, color));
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
type HeatmapRect = { x: number; y: number; width: number; height: number };
type HeatmapCellApi = { value: (dimension: number) => unknown; coord: (point: unknown[]) => number[]; size?: (size: number[]) => number[]; getDevicePixelRatio?: () => number };

/** Silent marks drawn cell by cell, at the size the engine gives the cells. */
function heatmapCellMarks<T extends { value: (number | null)[] }>(
  id: string,
  z: number,
  items: readonly T[],
  symbolSize: number[],
  drawCell: (item: T, cell: HeatmapRect, api: HeatmapCellApi) => object,
  /** What `drawCell` paints with, written into the data: a held drawing compares data, and any two functions as equal. */
  drawnWith?: (item: T) => object,
) {
  const [width = 0, height = 0] = symbolSize;
  const unmeasured = width === 0 && height === 0;
  return {
    id, type: 'custom', z, silent: true, animation: false, clip: true, tooltip: { show: false }, emphasis: { disabled: true },
    data: items.map((c, index) => {
      const value = [c.value[0], c.value[1], index];
      return drawnWith ? { value, ...drawnWith(c) } : value;
    }),
    renderItem: (params: { coordSys?: { width: number; height: number } } | null, api: HeatmapCellApi) => {
      // The band size uses the absolute axis span even when margins leave a negative grid dimension.
      const grid = params?.coordSys;
      if (grid && (grid.width <= 0 || grid.height <= 0)) return;
      const [cx = 0, cy = 0] = api.coord([api.value(0), api.value(1)]);
      const live = unmeasured ? api.size?.([1, 1]) : undefined;
      const [cellWidth, cellHeight] = live ? heatmapSymbolSize(live[0] ?? 0, live[1] ?? 0, 1, 1) : [width, height];
      return drawCell(itemAt(items, Number(api.value(2))), { x: cx - cellWidth / 2, y: cy - cellHeight / 2, width: cellWidth, height: cellHeight }, api);
    },
  };
}

function heatmapRectRing<T extends HeatmapRingItem>(
  id: string,
  z: number,
  items: readonly T[],
  symbolSize: number[],
  measureRing: (shortSide: number, item: T) => { lineWidth: number; inset: number; stroke?: string },
) {
  return heatmapCellMarks(id, z, items, symbolSize, (item, cell) => {
    const { lineWidth, inset, stroke = item.stroke } = measureRing(Math.min(cell.width, cell.height), item);
    const shape = {
      x: cell.x + inset,
      y: cell.y + inset,
      width: Math.max(0, cell.width - 2 * inset),
      height: Math.max(0, cell.height - 2 * inset),
      r: Math.max(0, heatmapCellRadius(cell.width, cell.height) - inset),
    };
    return { type: 'rect', ignore: cell.width <= 0 || cell.height <= 0 || lineWidth <= 0, shape, style: { fill: 'none', stroke, lineWidth, lineDash: item.value[2] === null ? 'dashed' : undefined }, blur: { style: { opacity: 1 } } };
  }, ({ stroke }) => ({ stroke }));
}

// Pixel borders share the same inset geometry and paint before the selection series.
export function heatmapMissingOutlines(values: readonly (number | null)[][], symbolSize: number[], takenSeriesIds: Set<string>, stroke: string) {
  if (!values.length) return [];
  return [heatmapRectRing(helperSeriesId('__missingOutline', takenSeriesIds), 3, values.map(value => ({ value, stroke })), symbolSize, shortSide => {
    const lineWidth = Math.min(CHART_MARKS.heatmapUnknownWidth, shortSide / 2);
    return { lineWidth, inset: lineWidth / 2 };
  })];
}

type HeatmapStatusCell = { value: (number | null)[]; status: ChartStatus; fill: string; opacity?: number };
type HeatmapStatusPaint = { stroke: string; backing: string | undefined };

function heatmapStatusPaint(status: ChartStatus, fill: string, color = statusColor(status), neutrals = statusNeutrals): HeatmapStatusPaint {
  const stroke = statusBorderColor(status, fill, color, neutrals);
  if (chartColorContrast(stroke, fill) >= 3) return { stroke, backing: undefined };
  const { surface, foreground } = neutrals();
  const backing = chartColorContrast(stroke, surface) >= 3 ? surface : mostContrastingNeutral({ surface, foreground }, stroke);
  return { stroke, backing };
}

export function heatmapOutlineColors(read: (token: ThemeColorToken) => string, foreground: string) {
  const neutrals = () => ({ surface: read('surface-card'), foreground });
  const statusByTone = new Map<ChartStatus['tone'], Map<string, HeatmapStatusPaint>>();
  return {
    status(status: ChartStatus, fill: string) {
      let byFill = statusByTone.get(status.tone);
      if (!byFill) {
        byFill = new Map();
        statusByTone.set(status.tone, byFill);
      }
      let paint = byFill.get(fill);
      if (!paint) {
        paint = heatmapStatusPaint(status, fill, read(statusColorToken(status)), neutrals);
        byFill.set(fill, paint);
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
  getPaint = heatmapStatusPaint,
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

/** The edge of a heatmap cell on which its category marks a status (#4647). */
export type HeatmapStatusEdge = 'top' | 'bottom';

/** Widths of the closed ring and of the band that includes it, in px. */
export function heatmapEdgeFrame({ width, height }: { width: number; height: number }) {
  const share = Math.min(1, Math.max(0, height) / CHART_MARKS.heatmapEdgeFullHeight);
  return { ring: Math.min(CHART_MARKS.heatmapEdgeRing * share, Math.max(0, width) / 4), band: CHART_MARKS.heatmapEdgeBand * share };
}
/** The frame as drawn: marks of full width are whole device pixels, at least one, and the band is thicker than the ring. Thinned marks keep their proportion. */
function snappedEdgeFrame(cell: { width: number; height: number }, ratio: number) {
  const { ring, band } = heatmapEdgeFrame(cell);
  const ringPixels = Math.max(1, Math.round(CHART_MARKS.heatmapEdgeRing * ratio));
  const bandPixels = Math.max(ringPixels + 1, Math.round(CHART_MARKS.heatmapEdgeBand * ratio));
  return {
    ring: ring === CHART_MARKS.heatmapEdgeRing ? ringPixels / ratio : ring,
    band: band === CHART_MARKS.heatmapEdgeBand ? bandPixels / ratio : band,
  };
}

/** Statuses told apart by where the cell is marked: a ring, and a band on one edge. A missing reading keeps its dash in the ring. */
export function heatmapStatusEdges(items: readonly (HeatmapRingItem & { edge: HeatmapStatusEdge })[], symbolSize: number[], takenSeriesIds: Set<string>) {
  if (!items.length) return [];
  return [heatmapCellMarks(helperSeriesId('__statusEdge', takenSeriesIds), 4, items, symbolSize, ({ value, stroke, edge }, cell, api) => {
    const radius = heatmapCellRadius(cell.width, cell.height);
    // On whole device pixels: a 1px line that falls between two is drawn over both at half strength, and the ring fades.
    const ratio = api.getDevicePixelRatio?.() || 1;
    const { ring, band } = snappedEdgeFrame(cell, ratio);
    const snap = (at: number) => Math.round(at * ratio) / ratio;
    const [x, y] = [snap(cell.x), snap(cell.y)];
    const width = Math.max(1 / ratio, snap(cell.x + cell.width) - x);
    const height = Math.max(1 / ratio, snap(cell.y + cell.height) - y);
    const blur = { style: { opacity: 1 } };
    return {
      type: 'group', ignore: cell.width <= 0 || cell.height <= 0,
      children: [
        { type: 'rect', shape: { x: x + ring / 2, y: y + ring / 2, width: Math.max(0, width - ring), height: Math.max(0, height - ring), r: Math.max(0, radius - ring / 2) }, style: { fill: 'none', stroke, lineWidth: ring, lineDash: value[2] === null ? 'dashed' : undefined }, blur },
        { type: 'rect', shape: { x, y: edge === 'top' ? y : y + height - band, width, height: band, r: edge === 'top' ? [radius, radius, 0, 0] : [0, 0, radius, radius] }, style: { fill: stroke }, blur },
      ],
    };
  }, ({ stroke, edge }) => ({ stroke, edge }))];
}

type HeatmapSelectionItem = { x: number; y: number; dashed: boolean };
type RenderSelection = Exclude<CustomSeriesOption['renderItem'], string | undefined>;
const COMPACT_SELECTION_WIDTH = CHART_MARKS.heatmapCompactSelectionWidth;
const COMPACT_SELECTION_HALO = CHART_MARKS.heatmapCompactSelectionHalo;
const COMPACT_SELECTION_DEPTH = COMPACT_SELECTION_WIDTH / 2 + COMPACT_SELECTION_HALO;
const MIN_COMPACT_SELECTION_SIDE = CHART_MARKS.heatmapCompactSelectionMinSide;
const SELECTION_SIDES = [
  { dx: -1, dy: 0, axis: 'x', sign: -1 },
  { dx: 1, dy: 0, axis: 'x', sign: 1 },
  { dx: 0, dy: 1, axis: 'y', sign: -1 },
  { dx: 0, dy: -1, axis: 'y', sign: 1 },
] as const;

type HeatmapCoordinate = Pick<HeatmapSelectionItem, 'x' | 'y'>;
type CellAt = (coordinate: HeatmapCoordinate) => HeatmapRect;
type IsSelected = (x: number, y: number) => boolean;

function compactSelectionOutline(
  items: readonly HeatmapSelectionItem[],
  cellAt: CellAt,
  isSelected: IsSelected,
  protectedCells: readonly HeatmapCoordinate[],
  plot: HeatmapRect,
  gap: readonly [number, number],
  stroke: string,
  surface: string,
): ReturnType<RenderSelection> {
  const solid: string[] = [];
  const dashed: string[] = [];
  const offset = (side: number) => Math.max(COMPACT_SELECTION_DEPTH, (MIN_COMPACT_SELECTION_SIDE - side) / 2);
  for (const item of items) {
    const cell = cellAt(item);
    // An isolated missing selection can use a dash. A shared perimeter stays continuous
    // across missing cells; the inset dash on the cell still identifies the missing reading.
    const isolated = item.dashed && SELECTION_SIDES.every(({ dx, dy }) => !isSelected(item.x + dx, item.y + dy));
    const paths = isolated ? dashed : solid;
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
          const halfGap = itemAt(gap, vertical ? 1 : 0) / 2;
          reach = acrossHalf + halfGap;
          if (isSelected(tangentX + dx, tangentY + dy)) {
            // Meet the perpendicular edge at an inside corner.
            reach += halfGap - offset(acrossHalf * 2);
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
  getSurface: () => string,
): CustomSeriesOption[] {
  if (!items.length) return [];
  const [width = 0, height = 0] = symbolSize;
  const surface = getSurface();
  const rows = new Map<number, Map<number, HeatmapSelectionItem>>();
  for (const item of items) {
    let row = rows.get(item.y);
    if (!row) rows.set(item.y, row = new Map());
    row.set(item.x, item);
  }
  const isSelected: IsSelected = (x, y) => rows.get(y)?.has(x) ?? false;
  const lineWidth = CHART_MARKS.selectionRingWidth;
  const offset = CHART_MARKS.heatmapSelectionOffset + lineWidth / 2;
  const renderItem: RenderSelection = (params, api) => {
    if (params.coordSys.type !== 'cartesian2d') return;
    // ECharts supplies the laid-out Cartesian rectangle, though its declared type only includes `type`.
    const plot = params.coordSys as HeatmapRect & typeof params.coordSys;
    if (plot.width <= 0 || plot.height <= 0) return;
    const index = Number(api.value(2));
    const item = itemAt(items, index);
    const pitch = api.size?.([1, 1]);
    const live = Array.isArray(pitch) ? pitch : undefined;
    const [w, h] = live ? heatmapSymbolSize(live[0] ?? 0, live[1] ?? 0, 1, 1) : [width, height];
    if (w <= 0 || h <= 0) return;
    const gap: [number, number] = [heatmapCellGap(live?.[0] ?? w + CHART_MARKS.heatmapGap), heatmapCellGap(live?.[1] ?? h + CHART_MARKS.heatmapGap)];
    const cellAt: CellAt = ({ x, y }) => {
      const [cx = 0, cy = 0] = api.coord([x, y]);
      return { x: cx - w / 2, y: cy - h / 2, width: w, height: h };
    };
    const compact = Math.min(w, h) < MIN_COMPACT_SELECTION_SIDE || Math.min(...gap) <= 2 * (CHART_MARKS.heatmapSelectionOffset + lineWidth);
    if (compact) {
      if (index !== 0) return;
      return compactSelectionOutline(items, cellAt, isSelected, items, plot, gap, stroke, surface);
    }
    const row = rows.get(item.y);
    if (!row || row.values().next().value !== item) return;
    const radius = heatmapCellRadius(w, h) + offset;
    const rectFor = (entry: HeatmapSelectionItem) => {
      const rect = cellAt(entry);
      return { x: rect.x - offset, y: rect.y - offset, width: w + 2 * offset, height: h + 2 * offset };
    };
    const style = { fill: 'none', stroke, lineWidth };
    // Batch disjoint outlines by row. Each subpath is a rounded ring around one cell.
    if (row.size === 1) return { type: 'rect', shape: { ...rectFor(item), r: radius }, style };
    const pathData = Array.from(row.values(), entry => roundedHeatmapPath(rectFor(entry), radius)).join('');
    return { type: 'path', shape: { pathData }, style };
  };
  return [{
    id: helperSeriesId('__selectionOutline', takenSeriesIds), type: 'custom', z: 5, silent: true, animation: false, clip: false,
    tooltip: { show: false },
    data: items.map(({ x, y }, index) => [x, y, index]), renderItem,
  }];
}
export const statusKey = (status: ChartStatus) => JSON.stringify([status.tone, status.label]);
export const statusLabel = (status: Pick<ChartStatus, 'label' | 'reason'>) => `${status.label}${status.reason ? ` · ${status.reason}` : ''}`;
/** A status marked on an edge has no glyph anywhere, so its text is the name alone. */
export const statusText = (status: ChartStatus | undefined, edge?: HeatmapStatusEdge) => !status ? '' : edge ? statusLabel(status) : `${statusGlyph(status)} ${statusLabel(status)}`;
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

/** Space occupied by the centered value and rich status badge, in the font drawn by EChart: the badge under the value or, `inline`, beside it. */
export function heatmapStatusLabelSize(
  value: string | undefined,
  status: ChartStatus | undefined,
  font: ChartTextFont,
  measure?: TextWidthOf,
  inline = false,
) {
  if (value === undefined && !status) return { width: 0, height: 0 };
  const lineHeight = chartTextLineHeight(font, measure);
  const lines = value?.split('\n') ?? [];
  let width = value === undefined ? 0 : measureChartTextLines(value, font, measure);
  let height = lines.length * lineHeight;
  if (status) {
    const badge = { width: (measure ?? measureChartText)(statusGlyph(status), font) + 2 * (STATUS_MARKER_PADDING_X + STATUS_MARKER_BORDER), height: lineHeight + 2 * STATUS_MARKER_BORDER };
    // Beside a value of several lines the badge stands on the last one.
    if (inline && lines.length) {
      const last = measureChartTextLines(lines.at(-1) ?? '', font, measure) + CHART_MARKS.heatmapStatusInlineGap + badge.width;
      return { width: Math.max(width, last), height: height - lineHeight + Math.max(lineHeight, badge.height) };
    }
    width = Math.max(width, badge.width);
    height += badge.height;
    if (lines.length) height += CHART_MARKS.heatmapStatusLabelGap;
  }
  return { width, height };
}
