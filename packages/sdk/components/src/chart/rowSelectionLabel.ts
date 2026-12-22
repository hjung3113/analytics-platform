import type { CustomSeriesOption } from 'echarts/charts';
import { CHART_MARKS } from './chartMarks';
type RenderItem = Exclude<CustomSeriesOption['renderItem'], undefined | string>;

type LabelStyle = { color: string; fontFamily: string; fontSize: number; fontWeight: number; backgroundColor: string; padding: readonly [number, number]; borderRadius: number };

/** The label may reach this far, in px, into each bar beside its boundary. */
const MAX_BAR_REACH = 2;

/**
 * The selection label of a horizontal chart: centred on the lower boundary of the last selected row, at the plot's end (#4522). A markArea on a
 * category axis ends at a row's centre, on the bar, so this reads the boundary from the live axis and stays right at any row pitch, row grouping
 * or Zoom. There is no label when that boundary is not among the visible rows, when the gap between bars is too low for the text, or when the
 * whole chip does not fit across the plot. The summary, and for several rows the band, still show the selection.
 */
export function rowSelectionLabel(
  lastRow: number | null,
  name: string,
  style: LabelStyle,
  /** Width of the drawn chip and height of its text line, measured in the font given above. */
  chip: { width: number; lineHeight: number },
  /** Room each line of the value axis name takes inward from the plot's end, top line first; the last stands on the plot's bottom edge. */
  axisName: { widths: readonly number[]; lineHeight: number },
) {
  const { color, fontFamily, fontSize, fontWeight, backgroundColor, padding, borderRadius } = style;
  return {
    type: 'custom', silent: true, animation: false, clip: false, tooltip: { show: false },
    // No axis dimension: a Zoom that hides the row would otherwise filter the datum out.
    encode: { x: -1, y: -1 },
    // What `renderItem` draws from is data as well: a declared panel holds an equal drawing, and functions compare equal.
    data: lastRow === null ? [] : [{ name, value: [lastRow], drawnFrom: { style, chip, axisName } }],
    renderItem: ((params, api) => {
      const grid = params.coordSys as unknown as { x: number; y: number; width: number; height: number };
      const size = api.size?.([0, 1]);
      if (lastRow === null || !Array.isArray(size)) return;
      const pitch = Math.abs(size[1] ?? NaN);
      const gap = pitch * Number.parseFloat(CHART_MARKS.barCategoryGap) / 100;
      if (!((fontSize - gap) / 2 <= MAX_BAR_REACH)) return;
      const y = (api.coord([0, lastRow])[1] ?? NaN) + pitch / 2;
      const bottom = grid.y + grid.height;
      // Half a px for rounding: the visible end counts, the top edge belongs to a hidden row.
      if (!(y > grid.y + 0.5 && y <= bottom + 0.5)) return;
      // A gap lower than the chip takes the text without its vertical padding.
      const paddingY = gap < fontSize + 2 * padding[0] ? 0 : padding[0];
      const reach = chip.lineHeight / 2 + paddingY;
      const beside = axisName.widths.filter((_, n) => {
        const lineBottom = bottom - (axisName.widths.length - 1 - n) * axisName.lineHeight;
        return y + reach > lineBottom - axisName.lineHeight && y - reach < lineBottom;
      });
      const x = grid.x + grid.width - Math.max(0, ...beside);
      if (x - chip.width < grid.x) return;
      return {
        type: 'text',
        style: {
          x, y, text: name, fill: color, fontFamily, fontSize, fontWeight,
          align: 'right', verticalAlign: 'middle', backgroundColor, borderRadius,
          padding: [paddingY, padding[1]],
        },
      };
    }) satisfies RenderItem,
  };
}
