import { graphic } from 'echarts/core';
import type { CustomSeriesOption } from 'echarts/charts';
import type { ChartPalette } from './buildChartOption';
import { CHART_MARKS } from './chartMarks';
import { chartColorContrast } from './chartStatus';
import { labelFitsSegment, VALUE_DISTANCE } from './chartTextFit';
import type { LabelRect } from './chartValueLabels';

export type BarRenderItem = Exclude<CustomSeriesOption['renderItem'], string | undefined>;
export type BarOverlayElement = Extract<ReturnType<BarRenderItem>, { type: 'group' }>['children'][number];

const CHIP_PADDING = 3;
const CHIP_BORDER = 1;
const SWATCH_SIZE = 8;
const STATUS_END_ROOM = 16;
const LABEL_LAYER = 10;
const SELECTION_BLUR = { style: { opacity: 1 } };
const { heatmapCompactSelectionWidth: ACCENT_WIDTH, heatmapCompactSelectionHalo: HALO } = CHART_MARKS;
const HALO_WIDTH = ACCENT_WIDTH + 2 * HALO;
const OUTLINE_CONTRAST = 3;

export const barHasArea = (value: number, stacked = false) => Number.isFinite(value) && (value !== 0 || !stacked);

export function selectedBarPaint(palette: ChartPalette, fill: string) {
  const surfaceContrast = chartColorContrast(palette.labelSurface, fill);
  const ink = surfaceContrast >= chartColorContrast(palette.totalText, fill) ? palette.labelSurface : palette.totalText;
  // Midtone consumer fills can fall between the accent and surface below 3:1 on both.
  const needsInnerStroke = surfaceContrast < OUTLINE_CONTRAST && chartColorContrast(palette.selection, fill) < OUTLINE_CONTRAST;
  return { ink, innerStroke: needsInnerStroke ? ink : undefined };
}

export type SelectedBarDecoration = {
  replacesHighlight: boolean;
  innerStroke?: string;
  label?: { text: string; ink: string; series: string; fill: string };
};

export function barSelectionOutline(piece: LabelRect, radius: number[] | undefined, palette: ChartPalette, innerStroke: string | undefined): BarOverlayElement[] {
  const geometry = (offset: number) => ({ x: piece.x - offset, y: piece.y - offset, width: piece.width + 2 * offset,
    height: piece.height + 2 * offset, r: radius });
  // Align the inside edge with the native perimeter to preserve narrow fills and status strokes.
  const shape = geometry(HALO_WIDTH / 2 + (innerStroke ? HALO : 0));
  return [
    ...(innerStroke ? [{ type: 'rect' as const, shape: geometry(HALO / 2), blur: SELECTION_BLUR,
      style: { fill: 'none', stroke: innerStroke, lineWidth: HALO } }] : []),
    { type: 'rect', shape, blur: SELECTION_BLUR, style: { fill: 'none', stroke: palette.labelSurface, lineWidth: HALO_WIDTH } },
    { type: 'rect', shape, blur: SELECTION_BLUR, style: { fill: 'none', stroke: palette.selection, lineWidth: ACCENT_WIDTH } },
  ];
}

export function barSelectionBleed(innerStroke: string | undefined) {
  return HALO_WIDTH + (innerStroke ? HALO : 0);
}

export function barSelectionClip(piece: LabelRect, plot: LabelRect, bleed: number) {
  // Permit the complete outline at a true value end or baseline. A range cut still clips at the grid.
  const epsilon = 0.01;
  const left = piece.x >= plot.x - epsilon ? bleed : 0;
  const top = piece.y >= plot.y - epsilon ? bleed : 0;
  const right = piece.x + piece.width <= plot.x + plot.width + epsilon ? bleed : 0;
  const bottom = piece.y + piece.height <= plot.y + plot.height + epsilon ? bleed : 0;
  return { type: 'rect' as const, shape: { x: plot.x - left, y: plot.y - top,
    width: plot.width + left + right, height: plot.height + top + bottom } };
}

const inset = ({ x, y, width, height }: LabelRect, amount: number) => ({
  x: x + amount, y: y + amount, width: Math.max(0, width - 2 * amount), height: Math.max(0, height - 2 * amount),
});

type StackLabel = NonNullable<SelectedBarDecoration['label']>;

/** Where the chip of a selected segment may stand: on the value axis px grow with the value, and all but `direction` run its way. */
export type StackLabelRoom = {
  horizontal: boolean;
  direction: number;
  /** From past the end of the stack to the edge of the plot. */
  start: number;
  limit: number;
  /** The band of its category, and the plot across the bars. */
  center: number;
  band: number;
  across: readonly [number, number];
};
/**
 * What a label of a selected segment tells the layout (`chartTextLayout`), which sees what else is drawn: the side of the row it belongs to,
 * and, for a chip, its size and room. A chip is drawn at 0, 0 and hidden until that layout gives it a place.
 */
export type StackValue = { row: string; interior?: LabelRect; chip?: StackLabelRoom & { width: number; height: number; border: number } };

export function fittedStackLabel({ row, label, piece, plot, border, hasStatus, font }: {
  row: string;
  label: StackLabel;
  piece: LabelRect;
  plot: LabelRect;
  border: number;
  hasStatus: boolean;
  font: string;
}): BarOverlayElement | undefined {
  const visible = graphic.clipRectByRect(piece, plot);
  if (!visible?.width || !visible.height) return;
  const interior = inset(visible, border);
  // The native status label stays at the right of the mark.
  if (hasStatus) interior.width = Math.max(0, interior.width - STATUS_END_ROOM);
  const style = stackText(label.text, font);
  if (labelFitsSegment(new graphic.Text({ style }).getBoundingRect(), interior)) {
    const extra: { stackValue: StackValue } = { stackValue: { row, interior } };
    return { type: 'text', ignore: false, extra, z2: LABEL_LAYER, blur: SELECTION_BLUR,
      style: { ...style, fill: label.ink, x: interior.x + interior.width / 2, y: interior.y + interior.height / 2 } };
  }
}

const stackText = (text: string, font: string) => ({ text, font, align: 'center' as const, verticalAlign: 'middle' as const });

/** The chips of a value past its stack: with the name of its series, and for less room with its swatch. */
export function stackValueChips(row: string, label: StackLabel, font: string, palette: ChartPalette, room: StackLabelRoom): BarOverlayElement[] {
  const chip = (text: string, swatch: number): BarOverlayElement => {
    const style = stackText(text, font);
    const box = new graphic.Text({ style }).getBoundingRect();
    const width = box.width + swatch + 2 * CHIP_PADDING;
    const height = Math.max(box.height, swatch ? SWATCH_SIZE : 0) + 2 * CHIP_PADDING;
    const extra: { stackValue: StackValue } = { stackValue: { row, chip: { ...room, width, height, border: CHIP_BORDER } } };
    return { type: 'group', ignore: true, x: 0, y: 0, extra, children: [
      { type: 'rect', z2: LABEL_LAYER, shape: { x: 0, y: 0, width, height, r: 2 }, blur: SELECTION_BLUR, style: { fill: palette.labelSurface, stroke: palette.totalText, lineWidth: CHIP_BORDER } },
      ...(swatch ? [{ type: 'rect' as const, z2: LABEL_LAYER + 1, blur: SELECTION_BLUR,
        shape: { x: CHIP_PADDING, y: (height - SWATCH_SIZE) / 2, width: SWATCH_SIZE, height: SWATCH_SIZE },
        style: { fill: label.fill } }] : []),
      { type: 'text', z2: LABEL_LAYER + 1, blur: SELECTION_BLUR, style: { ...style, x: (width + swatch) / 2, y: height / 2, fill: palette.totalText } },
    ] };
  };
  return [chip(`${label.series} ${label.text}`, 0), chip(label.text, SWATCH_SIZE + CHIP_PADDING)];
}

/** The room of the chips of one side of a row, whose bars end at `end` px, or `direction * end` along the value axis. */
export function stackLabelRoom(piece: LabelRect, plot: LabelRect, { horizontal, direction, end, band }: Pick<StackLabelRoom, 'horizontal' | 'direction' | 'band'> & { end: number }): StackLabelRoom {
  const { x, y, width, height } = inset(plot, CHIP_BORDER);
  const [low, high] = horizontal ? [x, x + width] : [-y - height, -y];
  return { horizontal, direction, band, start: Math.max(direction * end + VALUE_DISTANCE, direction > 0 ? low : -high), limit: direction > 0 ? high : -low,
    center: horizontal ? piece.y + piece.height / 2 : piece.x + piece.width / 2, across: horizontal ? [y, y + height] : [x, x + width] };
}
