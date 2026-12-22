import type { CustomSeriesOption } from 'echarts/charts';

type RenderItem = Exclude<CustomSeriesOption['renderItem'], undefined | string>;

/** A markArea's layer: over the grid lines, under the bars (z 2). */
const SELECTION_BAND_Z = 1;
/** Half a px for rounding at the plot's edges. */
const EDGE_TOLERANCE = 0.5;
/** A time range cut by the plot's end stays at least this wide, in px. */
const MIN_CUT_WIDTH = 8;

/**
 * The band of a selected range, cut at the plot (#4531). A markArea takes a category at its centre and stops a time range at the last bucket's
 * start, so one row or the last hour had no band. This reads the live axis: categories are covered from outer edge to outer edge, and a time
 * range runs to its own end or the plot's. The last point of a line stands on the plot's end, where a narrow strip shows the range instead.
 */
export function selectionBand(
  /** Category positions, or times in ms; in either order. */
  range: readonly [number, number] | null,
  { horizontal, category }: { horizontal: boolean; category: boolean },
  style: { fill: string; opacity: number },
) {
  return {
    type: 'custom', silent: true, animation: false, clip: false, tooltip: { show: false }, z: SELECTION_BAND_Z,
    // No axis dimension: a Zoom that hides an end would otherwise filter the datum out, and a time would stretch the axis.
    encode: { x: -1, y: -1 },
    // What `renderItem` draws from is data as well: a declared panel holds an equal drawing, and functions compare equal.
    data: range === null ? [] : [{ value: [...range], drawnFrom: { horizontal, category, style } }],
    renderItem: ((params, api) => {
      if (range === null) return;
      const { x, y, width, height } = params.coordSys as unknown as { x: number; y: number; width: number; height: number };
      const along = horizontal ? 1 : 0;
      const at = (value: number) => api.coord(horizontal ? [0, value] : [value, 0])[along] ?? NaN;
      const size = category ? api.size?.([1, 1]) : undefined;
      const half = Array.isArray(size) ? Math.abs(size[along] ?? NaN) / 2 : 0;
      const ends = range.map(at);
      const [plotStart, plotEnd] = horizontal ? [y, y + height] : [x, x + width];
      const from = Math.min(...ends) - half;
      const to = Math.max(...ends) + half;
      // The first time may stand on the visible end itself, but not after it: half a millisecond, in px, tells the two apart.
      const visible = category ? from < plotEnd - EDGE_TOLERANCE : from <= plotEnd + Math.abs(at(range[0] + 1) - at(range[0])) / 2;
      if (!(visible && to > plotStart + EDGE_TOLERANCE)) return;
      const end = Math.min(to, plotEnd);
      const start = Math.max(plotStart, !category && to > plotEnd ? Math.min(from, plotEnd - MIN_CUT_WIDTH) : from);
      return {
        type: 'rect',
        shape: horizontal ? { x, y: start, width, height: end - start } : { x: start, y, width: end - start, height },
        style,
      };
    }) satisfies RenderItem,
  };
}
