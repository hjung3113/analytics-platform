import { itemAt } from '../../itemAt';
import type { TimelineChunk, TimelinePlacement } from '../timelineTypes';

export type OverviewChunk = {
  chunk: TimelineChunk;
  placement: TimelinePlacement | undefined;
  colors: Uint8Array | undefined;
};

type Coverage = { time: Float64Array; exact?: Map<number, bigint> };
const POINT = -1;
const UNIT_SHIFT = 1074n;
const bits = new DataView(new ArrayBuffer(8));

/** Express any finite timestamp in units of the smallest positive IEEE-754 number. */
function exactTime(time: number): bigint {
  bits.setFloat64(0, time);
  const value = bits.getBigUint64(0);
  const exponent = (value >> 52n) & 2047n;
  const fraction = value & ((1n << 52n) - 1n);
  const magnitude = exponent === 0n ? fraction : ((1n << 52n) | fraction) << (exponent - 1n);
  return value >> 63n ? -magnitude : magnitude;
}

const asExact = (time: number) => BigInt(Math.max(0, time)) << UNIT_SHIFT;

/** Multiply timestamps by the column count, so a column boundary is an integer multiple of the domain span. */
export class OverviewPixels {
  readonly #lanes: (Coverage | undefined)[][];
  readonly #span: number;
  readonly #integerDomain: boolean;
  #exactDomain?: { start: bigint; span: bigint; width: bigint };

  constructor(readonly width: number, readonly laneCount: number, readonly colorCount: number, readonly domain: readonly [number, number]) {
    this.#span = domain[1] - domain[0];
    this.#integerDomain = domain.every(Number.isSafeInteger) && this.#span * width <= 2 ** 52;
    this.#lanes = Array.from({ length: laneCount }, () => []);
  }

  /** Columns touched by a chunk, using the same boundaries as accumulation. */
  columns(from: number, to: number): [number, number] {
    const left = Math.max(this.domain[0], from), right = Math.min(this.domain[1], to);
    if (left >= right) return [0, 0];
    if (this.#integerDomain && Number.isSafeInteger(left) && Number.isSafeInteger(right)) {
      return [Math.floor((left - this.domain[0]) * this.width / this.#span),
        Math.ceil((right - this.domain[0]) * this.width / this.#span)];
    }
    const { start, span, width } = this.#units();
    return [Number((exactTime(left) - start) * width / span),
      Number(((exactTime(right) - start) * width + span - 1n) / span)];
  }

  #units() {
    if (this.#exactDomain) return this.#exactDomain;
    const start = exactTime(this.domain[0]);
    return this.#exactDomain = { start, span: exactTime(this.domain[1]) - start, width: BigInt(this.width) };
  }

  add({ chunk, placement, colors }: OverviewChunk, from: number, to: number) {
    if (!placement) return;
    const [start, end] = this.domain;
    for (let i = from; i < to; i++) {
      const lane = this.#lanes[itemAt(placement.row, i)];
      if (!lane) continue;
      const bar = 'bar' in placement ? itemAt(placement.bar, i) : i;
      const barStart = itemAt(chunk.start, bar), barEnd = itemAt(chunk.end, bar);
      const left = Math.max(start, chunk.from, barStart), right = Math.min(end, chunk.to, barEnd);
      const point = !(right > left);
      if (point && (barStart !== barEnd || barStart !== left || barStart !== right ||
        (barStart === end ? chunk.from >= end : barStart >= chunk.to))) continue;
      const index = colors?.[bar] ?? 0;
      const color = index < this.colorCount ? index : 0;
      const coverage = lane[color] ??= { time: new Float64Array(this.width) };
      if (this.#integerDomain && Number.isSafeInteger(left) && Number.isSafeInteger(right)) {
        const first = (left - start) * this.width, last = (right - start) * this.width, span = this.#span;
        const column = Math.min(this.width - 1, Math.floor(first / span));
        if (point) {
          if (!coverage.time[column]) coverage.time[column] = POINT;
          continue;
        }
        for (let x = column; x * span < last; x++) {
          const duration = Math.min((x + 1) * span, last) - Math.max(x * span, first);
          const sum = Math.max(0, itemAt(coverage.time, x)) + duration;
          if (sum <= Number.MAX_SAFE_INTEGER) coverage.time[x] = sum;
          else this.#addExact(coverage, x, asExact(duration));
        }
      } else {
        const { start: origin, span, width } = this.#units();
        const first = (exactTime(left) - origin) * width, last = (exactTime(right) - origin) * width;
        const column = Math.min(this.width - 1, Number(first / span));
        if (point) {
          if (!coverage.time[column]) coverage.time[column] = POINT;
          continue;
        }
        for (let x = column, edge = BigInt(column) * span; edge < last; x++, edge += span) {
          const stop = edge + span;
          this.#addExact(coverage, x, (stop < last ? stop : last) - (edge > first ? edge : first));
        }
      }
    }
  }

  #addExact(coverage: Coverage, x: number, duration: bigint) {
    const exact = coverage.exact ??= new Map();
    exact.set(x, (exact.get(x) ?? asExact(itemAt(coverage.time, x))) + duration);
    coverage.time[x] = Infinity;
  }

  paint(from: number, to: number, visit: (lane: number, x: number, color: number) => void) {
    for (let row = 0; row < this.laneCount; row++) {
      const lane = itemAt(this.#lanes, row);
      for (let x = from; x < to; x++) {
        let winner = -1, best = POINT;
        let exactBest: bigint | undefined;
        for (let color = 0; color < lane.length; color++) {
          const cover = lane[color]?.time[x] ?? 0;
          const exact = cover === Infinity ? lane[color]?.exact?.get(x) : undefined;
          if (exact !== undefined || exactBest !== undefined) {
            const weight = exact ?? asExact(cover);
            if (weight > 0n && weight >= (exactBest ?? asExact(best))) {
              winner = color; best = cover; exactBest = exact;
            }
          } else if (cover !== 0 && cover >= best) {
            winner = color; best = cover;
          }
        }
        if (winner >= 0) visit(row, x, winner);
      }
    }
  }
}
