import { itemAt } from '../../itemAt';
import type { TimelineChunk, TimelineData, TimelinePaint, TimelinePlacement, TimelineRows } from '../timelineTypes';

type OverviewChunk = {
  chunk: TimelineChunk;
  placement: TimelinePlacement;
  colors: Uint8Array | undefined;
};

type OverviewSize = { width: number; height: number; ratio: number };
type OverviewCounts = {
  pixels: OverviewPixels;
  revision: TimelineData['revision'];
  rows: TimelineRows['rows'];
  size: OverviewSize;
  /** Only inputs that contributed to the counts. Missing placements have nothing to cache. */
  chunks: ReadonlyMap<TimelineChunk, OverviewChunk>;
};

export function countOverview(data: TimelineData, rows: TimelineRows, paint: TimelinePaint, size: OverviewSize, previous?: OverviewCounts): OverviewCounts {
  const chunks = new Map<TimelineChunk, OverviewChunk>();
  for (const chunk of data.chunks) {
    const placement = rows.placements.get(chunk.key);
    if (placement) chunks.set(chunk, { chunk, placement, colors: paint.colorOf.get(chunk.key) });
  }

  const { width, height, ratio } = size;
  const [from, to] = data.domain;
  const colorCount = Math.max(1, paint.palette.length);
  // The accumulator only adds. Reuse it exactly when every old contribution still has the same inputs.
  const reusable = previous && previous.revision === data.revision && previous.rows === rows.rows
    && previous.size.width === width && previous.size.height === height && previous.size.ratio === ratio
    && previous.pixels.domain[0] === from && previous.pixels.domain[1] === to && previous.pixels.colorCount === colorCount
    && [...previous.chunks].every(([chunk, before]) => {
      const now = chunks.get(chunk);
      return now && now.placement === before.placement && now.colors === before.colors;
    }) ? previous : undefined;
  const pixels = reusable?.pixels ?? new OverviewPixels(width, rows.rows.length, colorCount, [from, to], height);
  for (const [chunk, part] of chunks) {
    if (!reusable?.chunks.has(chunk)) pixels.add(part);
  }
  return { pixels, revision: data.revision, rows: rows.rows, size, chunks };
}

export function paintOverview(context: CanvasRenderingContext2D, counts: OverviewCounts, colors: readonly string[], fallback: string) {
  const { pixels, size: { width, height, ratio } } = counts;
  const pitch = height / Math.max(1, pixels.rowCount);
  const laneHeight = pitch - Math.min(ratio, pitch / 4);
  context.clearRect(0, 0, width, height);
  pixels.paint(0, width, (lane, x, color, strength) => {
    const y = Math.round(lane * pitch);
    const high = Math.max(1, Math.round(lane * pitch + laneHeight) - y);
    context.globalAlpha = strength;
    context.fillStyle = colors[color] ?? fallback;
    context.fillRect(x, y, 1, high);
  });
}

type Coverage = { time: Float64Array; exact?: Map<number, bigint> };
// Each populated column stores alternating start/end boundaries of the union.
type Busy = { time: number[][]; exact?: Map<number, bigint[]> };
export const overviewDeviceRow = (lane: number, rowCount: number, laneCount: number) => Math.floor(lane * rowCount / laneCount);
const POINT = -1;
// An instant has no duration. Quarter opacity keeps its one pixel visible over either ground.
const INSTANT_STRENGTH = 0.25;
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

/** Keep the union ordered and disjoint, including when a chunk arrives out of order. */
function include<T extends number | bigint>(intervals: T[], left: T, right: T) {
  let first = intervals.length;
  while (first > 0 && itemAt(intervals, first - 1) >= left) first -= 2;
  if (first === intervals.length) { intervals.push(left, right); return; }
  const start = itemAt(intervals, first);
  if (right < start) { intervals.splice(first, 0, left, right); return; }
  const end = itemAt(intervals, first + 1);
  if (end > right) right = end;
  let after = first + 2;
  while (after < intervals.length && itemAt(intervals, after) <= right) {
    const end = itemAt(intervals, after + 1);
    if (end > right) right = end;
    after += 2;
  }
  if (left < start) intervals[first] = left;
  intervals[first + 1] = right;
  if (after > first + 2) intervals.splice(first + 2, after - first - 2);
}

/** Convert only the leading bits. Full exact timestamps need more than a double's exponent. */
function exactStrength(covered: bigint, span: bigint) {
  const trim = (value: bigint) => Math.max(0, value.toString(2).length - 53);
  const a = trim(covered), b = trim(span);
  return Math.min(1, Math.sqrt(Number(covered >> BigInt(a)) / Number(span >> BigInt(b))) * 2 ** ((a - b) / 2));
}

/** Multiply timestamps by the column count, so a column boundary is an integer multiple of the domain span. */
export class OverviewPixels {
  readonly #lanes: (Coverage | undefined)[][];
  readonly #busy: Busy[];
  readonly #span: number;
  readonly #integerDomain: boolean;
  #exactDomain?: { start: bigint; span: bigint; width: bigint };

  readonly rowCount: number;

  constructor(readonly width: number, readonly laneCount: number, readonly colorCount: number, readonly domain: readonly [number, number], backingHeight = laneCount) {
    this.rowCount = Math.min(laneCount, backingHeight);
    this.#span = domain[1] - domain[0];
    this.#integerDomain = domain.every(Number.isSafeInteger) && this.#span * width <= 2 ** 52;
    this.#lanes = Array.from({ length: this.rowCount }, () => []);
    this.#busy = Array.from({ length: this.rowCount }, () => ({ time: [] }));
  }

  #units() {
    if (this.#exactDomain) return this.#exactDomain;
    const start = exactTime(this.domain[0]);
    return this.#exactDomain = { start, span: exactTime(this.domain[1]) - start, width: BigInt(this.width) };
  }

  add({ chunk, placement, colors }: OverviewChunk) {
    const [start, end] = this.domain;
    const compressed = this.rowCount < this.laneCount;
    for (let i = 0; i < placement.row.length; i++) {
      const laneIndex = itemAt(placement.row, i);
      const row = compressed ? overviewDeviceRow(laneIndex, this.rowCount, this.laneCount) : laneIndex;
      const lane = this.#lanes[row], busy = this.#busy[row];
      if (!lane || !busy) continue;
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
          const left = Math.max(x * span, first), right = Math.min((x + 1) * span, last);
          const duration = right - left;
          const sum = Math.max(0, itemAt(coverage.time, x)) + duration;
          if (sum <= Number.MAX_SAFE_INTEGER) coverage.time[x] = sum;
          else this.#addExact(coverage, x, asExact(duration));
          const exact = busy.exact?.get(x);
          if (exact) include(exact, asExact(left), asExact(right));
          else include(busy.time[x] ??= [], left, right);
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
          const left = edge > first ? edge : first, right = stop < last ? stop : last;
          this.#addExact(coverage, x, right - left);
          const exact = busy.exact ??= new Map();
          let intervals = exact.get(x);
          if (!intervals) {
            intervals = busy.time[x]?.map(asExact) ?? [];
            delete busy.time[x];
            exact.set(x, intervals);
          }
          include(intervals, left, right);
        }
      }
    }
  }

  #addExact(coverage: Coverage, x: number, duration: bigint) {
    const exact = coverage.exact ??= new Map();
    exact.set(x, (exact.get(x) ?? asExact(itemAt(coverage.time, x))) + duration);
    coverage.time[x] = Infinity;
  }

  paint(from: number, to: number, visit: (lane: number, x: number, color: number, strength: number) => void) {
    for (let row = 0; row < this.rowCount; row++) {
      const lane = itemAt(this.#lanes, row), busy = itemAt(this.#busy, row);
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
        if (winner < 0) continue;
        const exact = busy.exact?.get(x);
        let strength = INSTANT_STRENGTH;
        if (exact) {
          let covered = 0n;
          for (let i = 0; i < exact.length; i += 2) covered += itemAt(exact, i + 1) - itemAt(exact, i);
          strength = exactStrength(covered, this.#units().span);
        } else {
          const intervals = busy.time[x];
          if (intervals) {
            let covered = 0;
            for (let i = 0; i < intervals.length; i += 2) covered += itemAt(intervals, i + 1) - itemAt(intervals, i);
            strength = Math.sqrt(covered / this.#span);
          }
        }
        visit(row, x, winner, strength);
      }
    }
  }
}
