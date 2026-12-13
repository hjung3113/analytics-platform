import type { ThemeColorToken } from '@ap/ui/theme';
import type { ChartPoint, ChartSeries } from './AnalysisChartFrame';
import { chartTheme, token } from './EChart';
import { chartMarkFontSize, CHART_MARKS } from './chartMarks';
import { helperSeriesId } from './helperSeriesId';
import { itemAt } from '../itemAt';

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
/** Neutral has no severity hue: use the pattern token when it meets 3:1, otherwise an existing neutral foreground that does. */
export function statusBorderColor(status: ChartStatus, fill: string) {
  const color = statusColor(status);
  if (status.tone !== 'neutral') return color;
  if (contrast(color, fill) >= 3) return color;
  // Reuse the theme text foreground and the card surface as neutral high-contrast alternatives.
  const dark = chartTheme().tooltip.textStyle.color; const light = token('surface-card');
  return contrast(dark, fill) >= contrast(light, fill) ? dark : light;
}
/** Match scatter's effective fill without changing the value series or its default opacity. */
export function statusFill(fill: string, opacity: number) {
  const rgb = (color: string) => color.match(/[\d.]+/g)?.slice(0, 3).map(Number);
  const foreground = rgb(fill); const surface = rgb(token('surface-card'));
  if (!foreground || !surface) return fill;
  return `rgb(${foreground.map((v, n) => v * opacity + (surface[n] ?? NaN) * (1 - opacity)).join(',')})`;
}
/** Keep severity hue; a second, neutral stroke separates a low-contrast outline from its fill. */
export function statusBacking(status: ChartStatus, fill: string) {
  const stroke = statusBorderColor(status, fill);
  if (contrast(stroke, fill) >= 3) return undefined;
  const candidates = [token('surface-card'), chartTheme().tooltip.textStyle.color];
  return candidates.sort((a, b) => Math.min(contrast(stroke, b), contrast(fill, b)) - Math.min(contrast(stroke, a), contrast(fill, a)))[0];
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
/** Pixel rectangles keep a uniform stroke on non-square cells. */
function heatmapRing(baseId: string, z: number, items: readonly { value: (number | null)[]; stroke: string }[],
  [width = 0, height = 0]: readonly number[], role: 'selection' | 'backing' | 'outline', takenSeriesIds: Set<string>) {
  // An engine-fitted heatmap keeps [0, 0] in the input option and measures its cells on every layout pass.
  const unmeasured = width === 0 && height === 0;
  return {
    id: helperSeriesId(baseId, takenSeriesIds), type: 'custom', z, silent: true, animation: false, clip: true, tooltip: { show: false }, emphasis: { disabled: true },
    data: items.map((c, index) => [c.value[0], c.value[1], index]),
    renderItem: (params: { coordSys?: { width: number; height: number } } | null,
      api: { value: (dimension: number) => unknown; coord: (point: unknown[]) => number[]; size?: (size: number[]) => number[] }) => {
      // The band size uses the absolute axis span even when margins leave a negative grid dimension.
      const grid = params?.coordSys;
      if (grid && (grid.width <= 0 || grid.height <= 0)) return;
      const [cx = 0, cy = 0] = api.coord([api.value(0), api.value(1)]);
      const live = unmeasured ? api.size?.([1, 1]) : undefined;
      const cellWidth = live ? Math.max(0, (live[0] ?? 0) - 2) : width;
      const cellHeight = live ? Math.max(0, (live[1] ?? 0) - 2) : height;
      const drawn = cellWidth > 0 && cellHeight > 0;
      let lineWidth: number = CHART_MARKS.selectionRingWidth;
      let inset = 0;
      if (role !== 'selection') {
        // Keep both status strokes inside the cell (#2351).
        const { border, backing } = statusRing(drawn ? Math.min(cellWidth, cellHeight) : Infinity);
        lineWidth = role === 'backing' ? backing : border;
        inset = (role === 'backing' ? border : 0) + lineWidth / 2;
      }
      const shape = {
        x: cx - cellWidth / 2 + inset,
        y: cy - cellHeight / 2 + inset,
        width: Math.max(0, cellWidth - 2 * inset),
        height: Math.max(0, cellHeight - 2 * inset),
      };
      return { type: 'rect', ignore: !drawn || lineWidth <= 0, shape, style: { fill: 'none', stroke: items[Number(api.value(2))]!.stroke, lineWidth }, blur: { style: { opacity: 1 } } };
    },
  };
}

export function heatmapSelectionOutlines(values: readonly (number | null)[][], symbolSize: readonly number[], takenSeriesIds: Set<string>) {
  if (!values.length) return [];
  const stroke = token('chart-selection-outline');
  // Center the stroke on the cell perimeter, leaving its inset status rings readable.
  return [heatmapRing('__selectionOutline', 5, values.map(value => ({ value, stroke })), symbolSize, 'selection', takenSeriesIds)];
}

export function heatmapStatusOutlines(cells: readonly { value: (number | null)[]; status: ChartStatus; fill: string; opacity?: number }[], symbolSize: number[], takenSeriesIds: Set<string>) {
  if (!cells.length) return [];
  const [width = 0, height = 0] = symbolSize;
  // A 0px side (unmeasured plot or a very dense grid) draws no cell, so its ring is kept in the option but not drawn.
  const drawn = width > 0 && height > 0;
  const { backing: backingWidth } = statusRing(drawn ? Math.min(width, height) : Infinity);
  const data = cells.map(c => ({ ...c, effective: statusFill(c.fill, c.opacity ?? 0.8) }));
  const backings = backingWidth ? data.flatMap(c => { const stroke = statusBacking(c.status, c.effective); return stroke ? [{ value: c.value, stroke }] : []; }) : [];
  return [
    ...(backings.length ? [heatmapRing('__statusBacking', 3, backings, symbolSize, 'backing', takenSeriesIds)] : []),
    heatmapRing('__statusOutline', 4, data.map(c => ({ value: c.value, stroke: statusBorderColor(c.status, c.effective) })), symbolSize, 'outline', takenSeriesIds),
  ];
}
export const statusKey = (status: ChartStatus) => JSON.stringify([status.tone, status.label]);
export const statusText = (status: ChartStatus | undefined) => status ? `${statusGlyph(status)} ${status.label}${status.reason ? ` · ${status.reason}` : ''}` : '';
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
/** A surface-backed marker stays legible even when threshold/value fill and status colour are identical. */
export function statusMarker(status: ChartStatus) {
  const fontSize = chartMarkFontSize();
  return {
    show: true, formatter: `{status|${statusGlyph(status)}}`, fontSize,
    rich: { status: { color: statusColor(status), backgroundColor: token('surface-card'), borderColor: statusColor(status), borderWidth: 1, borderRadius: 2, padding: [0, 2], fontSize } },
  };
}
