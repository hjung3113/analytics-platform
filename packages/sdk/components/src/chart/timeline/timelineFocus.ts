import { itemAt } from '../../itemAt';
import type { TimelineLayout } from './timelineLayout';
import { enoughInView, firstAt, rowBars, type BarPlace } from './timelineStrip';

export type FocusKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown' | 'Home' | 'End';
export const isFocusKey = (key: string): key is FocusKey => ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key);

function placeAt(layout: TimelineLayout, row: number, index: number): BarPlace {
  const bars = rowBars(layout, row);
  return { chunk: itemAt(layout.chunks, itemAt(bars.chunk, index)).chunk, bar: itemAt(bars.bar, index), row };
}
/** The bar of a row whose start is nearest to `time`. */
function nearest(layout: TimelineLayout, row: number, time: number) {
  const { count, start } = rowBars(layout, row); let low = 0;
  for (let high = count; low < high;) { const middle = (low + high) >>> 1; if (itemAt(start, middle) < time) low = middle + 1; else high = middle; }
  if (low === count || (low > 0 && time - itemAt(start, low - 1) <= itemAt(start, low) - time)) low--;
  return placeAt(layout, row, low);
}
/** The next row from `row` on, itself included, that has bars. */
function filledRow(layout: TimelineLayout, row: number, by: 1 | -1) {
  for (let at = row; at >= 0 && at < layout.rows.length; at += by) if (rowBars(layout, at).count) return at;
  return null;
}

/** Where a key moves the keyboard's place: along the row, to the nearest bar of the next row that has any, or to the ends of the row. */
export function stepFocus(layout: TimelineLayout, from: BarPlace, key: FocusKey, rowKey?: (barId: string) => string | undefined): BarPlace {
  const bars = rowBars(layout, from.row);
  if (key === 'ArrowUp' || key === 'ArrowDown') {
    const by = key === 'ArrowUp' ? -1 : 1;
    const same = rowKey?.(from.chunk.barId(from.bar));
    if (rowKey && same !== undefined) {
      for (let row = from.row + by; row >= 0 && row < layout.rows.length; row += by) {
        const next = rowBars(layout, row);
        for (let i = 0; i < next.count; i++) {
          const place = placeAt(layout, row, i);
          if (rowKey(place.chunk.barId(place.bar)) === same) return place;
        }
      }
      return from;
    }
    const row = filledRow(layout, from.row + by, by);
    return row === null ? from : nearest(layout, row, itemAt(from.chunk.start, from.bar));
  }
  if (key === 'Home' || key === 'End') return placeAt(layout, from.row, key === 'Home' ? 0 : bars.count - 1);
  for (let i = firstAt(bars, itemAt(from.chunk.start, from.bar)); i < bars.count; i++) {
    if (itemAt(bars.bar, i) !== from.bar || itemAt(layout.chunks, itemAt(bars.chunk, i)).chunk !== from.chunk) continue;
    return placeAt(layout, from.row, Math.max(0, Math.min(bars.count - 1, i + (key === 'ArrowLeft' ? -1 : 1))));
  }
  return from;
}
/** Where the keyboard begins: enough in view, touching it, or nearest by start. */
export function firstFocus(layout: TimelineLayout, topRow: number, { view }: { view: readonly [number, number] }): BarPlace | null {
  const row = filledRow(layout, topRow, 1) ?? filledRow(layout, topRow, -1); if (row === null) return null;
  const bars = rowBars(layout, row), [from, to] = view;
  let touching: number | undefined;
  for (let i = firstAt(bars, from); i < bars.count; i++) {
    const start = itemAt(bars.start, i), end = itemAt(bars.end, i);
    if (start > to) break;
    if (enoughInView(start, end, view)) return placeAt(layout, row, i);
    if (end >= from) touching ??= i;
  }
  return touching === undefined ? nearest(layout, row, from) : placeAt(layout, row, touching);
}
