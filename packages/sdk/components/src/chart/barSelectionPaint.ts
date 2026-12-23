import { graphic } from 'echarts/core';
import type { CustomSeriesOption } from 'echarts/charts';
import type { ChartPalette } from './buildChartOption';
import { CHART_MARKS } from './chartMarks';
import { chartColorContrast } from './chartStatus';
import { labelFitsSegment } from './chartTextFit';
import type { LabelRect } from './chartValueLabels';

export type BarRenderItem = Exclude<CustomSeriesOption['renderItem'], string | undefined>;
export type BarOverlayElement = Extract<ReturnType<BarRenderItem>, { type: 'group' }>['children'][number];

const LABEL_GAP = 5;
const CHIP_PADDING = 3;
const CHIP_BORDER = 1;
const SWATCH_SIZE = 8;
const STATUS_END_ROOM = 16;
const LABEL_LAYER = 10;
const SELECTION_BLUR = { style: { opacity: 1 } };
const { heatmapCompactSelectionWidth: ACCENT_WIDTH, heatmapCompactSelectionHalo: HALO } = CHART_MARKS;
const HALO_WIDTH = ACCENT_WIDTH + 2 * HALO;
const OUTLINE_CONTRAST = 3;

export const barHasArea = (value: number) => Number.isFinite(value) && value !== 0;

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

type Interval = { start: number; end: number };
export type StackLabelRoom = {
  horizontal: boolean;
  direction: number;
  end: number;
  band: number;
  position: number;
  count: number;
  obstacles: Interval[];
  occupied: LabelRect[];
};

type StackValue = NonNullable<SelectedBarDecoration['label']>;

export function fittedStackLabel({ label, piece, plot, border, hasStatus, font }: {
  label: StackValue;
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
    return { type: 'text', z2: LABEL_LAYER, blur: SELECTION_BLUR,
      style: { ...style, fill: label.ink, x: interior.x + interior.width / 2, y: interior.y + interior.height / 2 } };
  }
}

const stackText = (text: string, font: string) => ({ text, font, align: 'center' as const, verticalAlign: 'middle' as const });

export function fallbackStackLabel(label: StackValue, piece: LabelRect, plot: LabelRect, font: string, palette: ChartPalette, room: StackLabelRoom): BarOverlayElement[] {
  const { horizontal, direction, end, band, position, count, obstacles } = room;
  const crossCenter = horizontal ? piece.y + piece.height / 2 : piece.x + piece.width / 2;
  const crossWidth = band / count;
  // Keep each chip in its own category band and reserve disjoint slots for selections on the same side.
  const crossStart = crossCenter - band / 2 + position * crossWidth + CHIP_BORDER;
  const crossEnd = crossCenter - band / 2 + (position + 1) * crossWidth - CHIP_BORDER;
  const bounds = inset(plot, CHIP_BORDER);
  const near = horizontal ? bounds.x : bounds.y;
  const far = near + (horizontal ? bounds.width : bounds.height);
  const start = Math.max(direction * end + LABEL_GAP, direction > 0 ? near : -far);
  const limit = direction > 0 ? far : -near;
  if (start >= limit || crossEnd <= crossStart) return [];

  const style = stackText(label.text, font);
  function firstGap(length: number, cross: number, crossSize: number) {
    const blocks = [...obstacles];
    for (const box of room.occupied) {
      const crossAt = horizontal ? box.y : box.x;
      const crossLength = horizontal ? box.height : box.width;
      if (cross + crossSize <= crossAt || cross >= crossAt + crossLength) continue;
      const at = horizontal ? box.x : box.y;
      blocks.push({ start: at, end: at + (horizontal ? box.width : box.height) });
    }
    let cursor = start;
    const occupied = blocks.map(interval => direction > 0 ? interval : { start: -interval.end, end: -interval.start });
    for (const block of occupied.sort((a, b) => a.start - b.start)) {
      if (length <= Math.min(limit, block.start - LABEL_GAP) - cursor) return cursor;
      cursor = Math.max(cursor, block.end + LABEL_GAP);
      if (cursor >= limit) return;
    }
    return length <= limit - cursor ? cursor : undefined;
  }

  const chip = (text: string, box: LabelRect, swatch: number): BarOverlayElement[] => {
    const width = box.width + swatch + 2 * CHIP_PADDING;
    const height = Math.max(box.height, swatch ? SWATCH_SIZE : 0) + 2 * CHIP_PADDING;
    const length = horizontal ? width : height;
    const crossSize = horizontal ? height : width;
    if (crossSize > crossEnd - crossStart) return [];
    const cross = (crossStart + crossEnd - crossSize) / 2;
    const gap = firstGap(length, cross, crossSize);
    if (gap === undefined) return [];
    const anchor = gap * direction;
    const x = horizontal ? anchor - (direction < 0 ? width : 0) : cross;
    const y = horizontal ? cross : anchor - (direction < 0 ? height : 0);
    const shape = { x, y, width, height, r: 2 };
    if (x < bounds.x || y < bounds.y || x + width > bounds.x + bounds.width || y + height > bounds.y + bounds.height) return [];
    return [
      { type: 'rect', z2: LABEL_LAYER, shape, blur: SELECTION_BLUR, style: { fill: palette.labelSurface, stroke: palette.totalText, lineWidth: CHIP_BORDER } },
      ...(swatch ? [{ type: 'rect' as const, z2: LABEL_LAYER + 1, blur: SELECTION_BLUR,
        shape: { x: x + CHIP_PADDING, y: y + (height - SWATCH_SIZE) / 2, width: SWATCH_SIZE, height: SWATCH_SIZE },
        style: { fill: label.fill } }] : []),
      { type: 'text', z2: LABEL_LAYER + 1, blur: SELECTION_BLUR, style: { ...style, text, x: x + (width + swatch) / 2, y: y + height / 2, fill: palette.totalText } },
    ];
  };
  const full = `${label.series} ${label.text}`;
  const fullBox = new graphic.Text({ style: { ...style, text: full } }).getBoundingRect();
  const expanded = chip(full, fullBox, 0);
  return expanded.length ? expanded : chip(label.text, new graphic.Text({ style }).getBoundingRect(), SWATCH_SIZE + CHIP_PADDING);
}
