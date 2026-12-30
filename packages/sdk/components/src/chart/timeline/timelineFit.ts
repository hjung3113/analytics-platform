import { itemAt } from '../../itemAt';
import type { AxisRange } from '../useRangeBrush';
import { barsInRow, type TimelineLayout } from './timelineLayout';
import type { BarPlace } from './timelineStrip';
import { MOST_ROW, type TimelineViewState } from './timelineView';

export const NAME_PITCH = 16;
export const NAME_PAIR_HEIGHT = 2 * NAME_PITCH;

function padded([from, to]: AxisRange, minimum = 0): [number, number] {
  const span = to - from;
  const pad = Math.max(span * 0.05, (minimum - span) / 2);
  return [from - pad, to + pad];
}

export function fitRange(range: AxisRange, layout: TimelineLayout, height: number, rowHeight: number): Partial<TimelineViewState> {
  const [from, to] = range;
  const time = padded(range);
  const hasBar = (row: number) => barsInRow(layout, row, from, to, () => false);
  const first = layout.rows.findIndex((_, row) => hasBar(row));
  if (first < 0) return { time };
  let last = layout.rows.length - 1;
  while (last > first && !hasBar(last)) last--;
  const next = Math.min(MOST_ROW, height / (last - first + 1));
  return next > rowHeight ? { time, rowHeight: next, topRowId: itemAt(layout.rows, first).id } : { time };
}

export function fitBar({ chunk, bar }: BarPlace, leastSpan: number | undefined): [number, number] {
  return padded([itemAt(chunk.start, bar), itemAt(chunk.end, bar)], Math.max(1000, leastSpan ?? 0));
}
