import type { CustomSeriesOption } from 'echarts/charts';
import { CHART_MARKS } from './chartMarks';
type RenderItem = Exclude<CustomSeriesOption['renderItem'], undefined | string>;

type LabelStyle = { color: string; fontSize: number; backgroundColor: string; padding: readonly [number, number]; borderRadius: number };

/**
 * The selection label of a horizontal chart: centred on the lower boundary of the last selected row, at the plot's end (#4522). A markArea on a
 * category axis ends at a row's centre, on the bar, so this reads the row's height from the live axis and stays right at any row pitch, row
 * grouping or Zoom. Where the gap between bars is lower than the chip, the chip drops its vertical padding and covers no more than its text needs.
 */
export function rowSelectionLabel(
  rows: { first: number; last: number } | null,
  name: string,
  { color, fontSize, backgroundColor, padding, borderRadius }: LabelStyle,
  /** Room the value axis name takes at the plot's end when the last row's boundary is the axis line. */
  axisNameInset: (last: number) => number,
) {
  return {
    type: 'custom', silent: true, animation: false, clip: false, tooltip: { show: false },
    // No axis dimension: a Zoom that hides the row would otherwise filter the datum out.
    encode: { x: -1, y: -1 },
    data: rows ? [{ name, value: [rows.first, rows.last] }] : [],
    renderItem: ((params, api) => {
      const grid = params.coordSys as unknown as { x: number; y: number; width: number; height: number };
      const size = api.size?.([0, 1]);
      if (!rows || !Array.isArray(size)) return;
      const pitch = Math.abs(size[1] ?? NaN);
      const edge = (row: number, side: -1 | 1) => (api.coord([0, row])[1] ?? NaN) + side * pitch / 2;
      const bottom = grid.y + grid.height;
      // Zoomed out of view. A selection cut by the window keeps its label at the window's edge.
      if (!(edge(rows.last, 1) > grid.y && edge(rows.first, -1) < bottom)) return;
      const gap = pitch * Number.parseFloat(CHART_MARKS.barCategoryGap) / 100;
      return {
        type: 'text',
        style: {
          x: grid.x + grid.width - axisNameInset(rows.last), y: Math.min(bottom, edge(rows.last, 1)), text: name, fill: color, fontSize,
          align: 'right', verticalAlign: 'middle', backgroundColor, borderRadius,
          padding: [gap < fontSize + 2 * padding[0] ? 0 : padding[0], padding[1]],
        },
      };
    }) satisfies RenderItem,
  };
}
