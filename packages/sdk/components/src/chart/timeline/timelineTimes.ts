import type { TimelineData } from '../timelineTypes';
import type { TimelineLayout } from './timelineLayout';

/** Why a time has no bars: they have not arrived, could not be read, or there is no data. */
export type EmptyTime = { kind: 'loading' | 'failed' | 'gap'; from: number; to: number; /** Omitted, it is every row. */ rowIds?: readonly string[] };

/** Every time without bars in the order it is drawn: of two at one place the later one is seen. The picture, the pointer, the legend and the table all read this. */
export function emptyTimes({ loading, failed }: TimelineLayout, gaps: TimelineData['gaps'] = []): EmptyTime[] {
  const of = (kind: EmptyTime['kind'], spans: TimelineLayout['loading']) => spans.map(([from, to]): EmptyTime => ({ kind, from, to }));
  return [...of('loading', loading), ...of('failed', failed), ...gaps.map(({ from, to, rowIds }): EmptyTime => ({ kind: 'gap', from, to, ...(rowIds && { rowIds }) }))];
}
/** What is seen at a time of a row. */
export const emptyTimeAt = (times: readonly EmptyTime[], time: number, rowId: string | undefined): EmptyTime | undefined =>
  times.filter(({ from, to, rowIds }) => time >= from && time < to && (!rowIds || (rowId !== undefined && rowIds.includes(rowId)))).at(-1);
