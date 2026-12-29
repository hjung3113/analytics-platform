import { itemAt } from '../../itemAt';
import type { TimelineData } from '../timelineTypes';
import type { TimelineLayout } from './timelineLayout';

/** Why a time has no bars: they have not arrived, could not be read, or there is no data. */
export type EmptyTime = { kind: 'loading' | 'failed' | 'gap'; from: number; to: number; /** Omitted, it is every row. */ rowIds?: readonly string[] };

/** Every time without bars in the order it is drawn: of two at one place the later one is seen. The picture, the pointer, the legend and the table all read this. */
export function emptyTimes({ loading, failed }: Pick<TimelineLayout, 'loading' | 'failed'>, gaps: TimelineData['gaps'] = []): EmptyTime[] {
  const of = (kind: EmptyTime['kind'], spans: TimelineLayout['loading']) => spans.map(([from, to]): EmptyTime => ({ kind, from, to }));
  return [...of('loading', loading), ...of('failed', failed), ...gaps.map(({ from, to, rowIds }): EmptyTime => ({ kind: 'gap', from, to, ...(rowIds && { rowIds }) }))];
}
/** What is seen at a time of a row. */
export const emptyTimeAt = (times: readonly EmptyTime[], time: number, rowId: string | undefined): EmptyTime | undefined =>
  times.filter(({ from, to, rowIds }) => time >= from && time < to && (!rowIds || (rowId !== undefined && rowIds.includes(rowId)))).at(-1);

/** A stretch that is drawn, in px; with `text` it has a name to write in it. */
export type Cover = { left: number; right: number; text?: string };
/** The widest part of each named stretch that nothing drawn after it covers, where one of at least `least` px is left. Goes from the last drawn to the first, so each stretch is met once. */
export function placeNames(covers: readonly Cover[], from: number, to: number, least: number) {
  const places: { text: string; left: number; right: number }[] = [];
  // Too narrow a part is no use to any name, so only as many are kept as fit the plot.
  let free = [{ left: from, right: to }];
  for (let at = covers.length - 1; at >= 0 && free.length; at--) {
    const { text, left, right } = itemAt(covers, at), rest: typeof free = []; let best = { left, right: left };
    for (const part of free) {
      if (part.right <= left || part.left >= right) { rest.push(part); continue; }
      const own = { left: Math.max(left, part.left), right: Math.min(right, part.right) }; if (own.right - own.left > best.right - best.left) best = own;
      if (left - part.left >= least) rest.push({ left: part.left, right: left });
      if (part.right - right >= least) rest.push({ left: right, right: part.right });
    }
    free = rest; if (text !== undefined && best.right - best.left >= least) places.push({ text, ...best });
  }
  return places;
}
