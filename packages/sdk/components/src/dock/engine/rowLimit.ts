// A row holds its height (`px`), which is stored, and the limit of its drawing, which is not. A number the person did not drag is drawn no higher than the
// area they could see when the row got it. A number they dragged has no limit. The height itself never depends on the screen.
import { allot, sumWeights } from './shares';

/** The key is a symbol: a spread takes it along with the row, and `JSON.stringify` leaves it out, so no limit reaches storage. */
export const LIMIT: unique symbol = Symbol('row limit');

declare const DRAWN: unique symbol;
/** A height on screen: a stored height under its limit and minimum, or drawn for an estimate before measurement. */
export type DrawnPx = number & { readonly [DRAWN]: true };
/** A height that is stored: any number but a drawn one. */
export type StoredPx = number & { readonly [DRAWN]?: never };

/** Marks a height as drawn on screen so it cannot be written to a stored place. */
export const asDrawn = (px: number): DrawnPx => px as DrawnPx;

/**
 * The limit of a height given while nobody knew the visible area, never less than `least`: that area, for a row that several rows became the heights
 * those are drawn at, or for a part of a row its share of the limit of that row.
 */
export type WaitingLimit = { least: number; of: 'area' | readonly RowSize[] | LimitShare };
type LimitShare = { limit: WaitingLimit; weights: readonly number[]; at: number };
export type RowLimit = number | WaitingLimit;
export type RowSize = { px?: StoredPx; [LIMIT]?: RowLimit };

/** The size of a row, or of the place it left, without what else it holds. */
export function sizeOf({ px, [LIMIT]: limit }: RowSize): RowSize {
  return px === undefined ? {} : limit === undefined ? { px } : { px, [LIMIT]: limit };
}

export const isWaiting = ({ [LIMIT]: limit }: RowSize): boolean => typeof limit === 'object';

export const sameSize = (left: RowSize, right: RowSize): boolean => left.px === right.px && sameLimit(left[LIMIT], right[LIMIT]);

function sameLimit(left?: RowLimit, right?: RowLimit): boolean {
  if (left === right) return true;
  if (typeof left !== 'object' || typeof right !== 'object' || left.least !== right.least) return false;
  const { of: mine } = left;
  const { of: theirs } = right;
  if (mine === theirs || mine === 'area' || theirs === 'area') return mine === theirs;
  if ('limit' in mine || 'limit' in theirs) {
    return 'limit' in mine && 'limit' in theirs && mine.at === theirs.at && sameLimit(mine.limit, theirs.limit)
      && mine.weights.length === theirs.weights.length && mine.weights.every((weight, at) => weight === theirs.weights[at]);
  }
  return mine.length === theirs.length && theirs.every((size, at) => sameSize(size, mine[at] ?? {}));
}

function limitAt(limit: RowLimit, visible: number): number {
  if (typeof limit === 'number') return limit;
  const { least, of } = limit;
  if (of === 'area') return Math.max(least, visible);
  if (!('limit' in of)) return Math.max(least, sumWeights(of.map(size => heightAt(size, visible))));
  const whole = limitAt(of.limit, visible);
  // No limit has no shares: an unknown area counts as one without end.
  return Math.max(least, Number.isFinite(whole) ? allot(whole, of.weights)[of.at] ?? 0 : whole);
}

/** The height of `size` under its limit while `visible` px can be seen. */
export const heightAt = ({ px = 0, [LIMIT]: limit }: RowSize, visible: number): DrawnPx =>
  asDrawn(limit === undefined ? px : Math.min(px, limitAt(limit, visible)));

/** `row` once the visible area is known: a waiting limit becomes a number, or ends when the height is within it. */
export function resolveLimit<T extends RowSize>(row: T, visible: number): T {
  const { [LIMIT]: limit, ...rest } = row;
  if (typeof limit !== 'object') return row;
  const height = limitAt(limit, visible);
  return (row.px !== undefined && row.px > height ? { ...rest, [LIMIT]: height } : rest) as T;
}

/** `size` with a limit that is no lower than the row is drawn at in any case. */
export function atLeast(size: RowSize, minimum: number): RowSize {
  const { [LIMIT]: limit } = size;
  if (limit === undefined) return size;
  return { ...size, [LIMIT]: typeof limit === 'number' ? Math.max(limit, minimum) : { ...limit, least: Math.max(limit.least, minimum) } };
}

/** The size of a row shared out over the rows it becomes. Together they are drawn no higher than it was. */
export function divideSize({ px, [LIMIT]: limit }: RowSize, weights: readonly number[]): RowSize[] {
  if (px === undefined) return weights.map(() => ({}));
  const heights = allot(px, weights);
  if (limit === undefined) return heights.map(height => ({ px: height }));
  if (typeof limit === 'number') {
    const limits = allot(limit, weights);
    return heights.map((height, at) => ({ px: height, [LIMIT]: limits[at] }));
  }
  return heights.map((height, at) => ({ px: height, [LIMIT]: { least: 0, of: { limit, weights, at } } }));
}

/** The size of rows that become one. When one of them has a limit, the row is drawn as high as they are together, each no lower than its minimum. */
export function joinSizes(parts: readonly RowSize[], minimums: readonly number[]): RowSize {
  const px = sumWeights(parts.map(part => part.px ?? 0));
  if (parts.every(part => part[LIMIT] === undefined)) return { px };
  const drawn = parts.map((part, at): RowSize => {
    const minimum = minimums[at] ?? 0;
    return { ...atLeast(sizeOf(part), minimum), px: Math.max(part.px ?? 0, minimum) };
  });
  return { px, [LIMIT]: drawn.some(isWaiting) ? { least: 0, of: drawn } : sumWeights(drawn.map(size => heightAt(size, 0))) };
}
