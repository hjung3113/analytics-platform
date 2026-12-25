// A row holds its height (`px`), which is stored, and the limit of its drawing, which is not. A number the person did not drag is drawn no higher than the
// area they could see when the row got it. A number they dragged has no limit. The height itself never depends on the screen.
import { allot, sumWeights } from './shares';

/** The key is a symbol: a spread takes it along with the row, and `JSON.stringify` leaves it out, so no limit reaches storage. */
export const LIMIT: unique symbol = Symbol('row limit');

/** The limit of a height given while nobody knew the visible area: `share` of that area above `fixed`, and never less than `least`. */
export type WaitingLimit = { least: number; fixed: number; share: number };
export type RowLimit = number | WaitingLimit;
export type RowSize = { px?: number; [LIMIT]?: RowLimit };

/** The size of a row, or of the place it left, without what else it holds. */
export function sizeOf({ px, [LIMIT]: limit }: RowSize): RowSize {
  return px === undefined ? {} : limit === undefined ? { px } : { px, [LIMIT]: limit };
}

export const isWaiting = ({ [LIMIT]: limit }: RowSize): boolean => typeof limit === 'object';

export function sameSize(left: RowSize, right: RowSize): boolean {
  const [mine, theirs] = [left[LIMIT], right[LIMIT]];
  if (left.px !== right.px || typeof mine !== typeof theirs) return false;
  return mine === theirs || (typeof mine === 'object' && typeof theirs === 'object'
    && mine.least === theirs.least && mine.fixed === theirs.fixed && mine.share === theirs.share);
}

export const limitAt = (limit: RowLimit, visible: number): number =>
  typeof limit === 'number' ? limit : Math.max(limit.least, Math.floor(limit.fixed + limit.share * visible));

/** `row` once the visible area is known: a waiting limit becomes a number, or ends when the height is within it. */
export function resolveLimit<T extends RowSize>(row: T, visible: number): T {
  const { [LIMIT]: limit, ...rest } = row;
  if (typeof limit !== 'object') return row;
  const height = limitAt(limit, visible);
  return (row.px !== undefined && row.px > height ? { ...rest, [LIMIT]: height } : rest) as T;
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
  const total = sumWeights(weights);
  const [least, fixed] = [allot(limit.least, weights), allot(limit.fixed, weights)];
  return heights.map((height, at) => ({
    px: height, [LIMIT]: { least: least[at] ?? 0, fixed: fixed[at] ?? 0, share: limit.share * (weights[at] ?? 0) / total },
  }));
}

/** The size of rows that become one. A part without a limit counts with its whole height, so the row is drawn as high as they were together. */
export function joinSizes(parts: readonly RowSize[]): RowSize {
  const px = sumWeights(parts.map(part => part.px ?? 0));
  const limits = parts.map((part): RowLimit => part[LIMIT] ?? part.px ?? 0);
  if (parts.every(part => part[LIMIT] === undefined)) return { px };
  const waiting = limits.map(limit => typeof limit === 'number' ? { least: limit, fixed: limit, share: 0 } : limit);
  const total = (key: keyof WaitingLimit) => sumWeights(waiting.map(limit => limit[key]));
  return { px, [LIMIT]: limits.some(limit => typeof limit === 'object')
    ? { least: total('least'), fixed: total('fixed'), share: total('share') } : total('fixed') };
}
