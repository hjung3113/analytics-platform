import { itemAt } from '../../itemAt';
import type { TimelineChunk, TimelineData, TimelinePaint, TimelinePlacement, TimelineRows } from '../timelineTypes';

type OverviewChunk = {
  chunk: TimelineChunk;
  placement: TimelinePlacement;
  colors: Uint8Array | undefined;
};

type OverviewRowSize = { height: number; ratio: number };
type OverviewCounts = {
  cells: OverviewCells;
  revision: TimelineData['revision'];
  rows: TimelineRows['rows'];
  size: OverviewRowSize;
  /** Only inputs that contributed to the counts. Missing placements have nothing to cache. */
  chunks: ReadonlyMap<TimelineChunk, OverviewChunk>;
};

export function countOverview(data: TimelineData, rows: TimelineRows, paint: TimelinePaint, size: OverviewRowSize, previous?: OverviewCounts): OverviewCounts {
  const chunks = new Map<TimelineChunk, OverviewChunk>();
  for (const chunk of data.chunks) {
    const placement = rows.placements.get(chunk.key);
    if (placement) chunks.set(chunk, { chunk, placement, colors: paint.colorOf.get(chunk.key) });
  }

  const { height, ratio } = size;
  const [from, to] = data.domain;
  const colorCount = Math.max(1, paint.palette.length);
  // The accumulator only adds. Reuse it exactly when every old contribution still has the same inputs.
  const reusable = previous && previous.revision === data.revision && previous.rows === rows.rows
    && previous.size.height === height && previous.size.ratio === ratio
    && previous.cells.domain[0] === from && previous.cells.domain[1] === to && previous.cells.colorCount === colorCount
    && [...previous.chunks].every(([chunk, before]) => {
      const now = chunks.get(chunk);
      return now && now.placement === before.placement && now.colors === before.colors;
    }) ? previous : undefined;
  const cells = reusable?.cells ?? new OverviewCells(rows.rows.length, colorCount, [from, to], height);
  const arrivals = [...chunks.values()].filter(({ chunk }) => !reusable?.chunks.has(chunk));
  if (arrivals.length) cells.add(arrivals);
  return { cells, revision: data.revision, rows: rows.rows, size, chunks };
}

const ALPHA_SHIFT = new Uint8Array(Uint32Array.of(1).buffer)[0] === 1 ? 24 : 0;
const RGB_MASK = ~(255 << ALPHA_SHIFT);

export function paintOverview(context: CanvasRenderingContext2D, counts: OverviewCounts, width: number, colors: readonly number[], fallback: number, scratch?: ImageData) {
  const { cells, size: { height, ratio } } = counts;
  const image = scratch?.width === width && scratch.height === height ? scratch : new ImageData(width, height);
  const pixels = new Uint32Array(image.data.buffer);
  if (image === scratch) pixels.fill(0);
  const pitch = height / Math.max(1, cells.rowCount);
  const laneHeight = pitch - Math.min(ratio, pitch / 4);
  let top = 0, bottom = 0, last = -1;
  const repeatLine = () => {
    for (let at = top + width; at < bottom; at += width) pixels.copyWithin(at, top, top + width);
  };
  cells.paint(width, (lane, x, color, strength) => {
    if (lane !== last) {
      repeatLine();
      last = lane;
      const y = Math.round(lane * pitch);
      top = y * width;
      bottom = Math.max(y + 1, Math.round(lane * pitch + laneHeight)) * width;
    }
    const rgba = colors[color] ?? fallback;
    const opacity = rgba >>> ALPHA_SHIFT & 255;
    const alpha = opacity && Math.max(1, Math.round(strength * opacity));
    pixels[top + x] = (rgba & RGB_MASK) | (alpha << ALPHA_SHIFT);
  });
  repeatLine();
  context.putImageData(image, 0, 0);
  return image;
}

// At 1860 and 3840 device pixels this gives about 8.8 and 4.3 cells per pixel.
const TIME_CELLS = 16_384;
const BLOCK_SHIFT = 7;
const BLOCK_CELLS = 1 << BLOCK_SHIFT;
const CELL_MASK = BLOCK_CELLS - 1;
const PREFIX_END = 2 * BLOCK_CELLS;
const UNION_START = PREFIX_END + 1;
const EMPTY_BLOCK = new Float64Array(UNION_START + BLOCK_CELLS);
// Subtracting the cut-cell edges can round mathematically equal weights differently.
const WEIGHT_TIE_TOLERANCE = 1e-11;
// An instant has no duration. Quarter opacity keeps its one pixel visible over either ground.
const INSTANT_STRENGTH = 0.25;
export const overviewDeviceRow = (lane: number, rowCount: number, laneCount: number) => Math.floor(lane * rowCount / laneCount);

type RunningTime = {
  /** Raw cell durations and the 129 sums at their edges, relative to this block. */
  blocks: (Float64Array | undefined)[];
  /** Time before each block, including gaps between allocated blocks. */
  bases: number[];
  total: number;
  touched: boolean;
};
const runningTime = (): RunningTime => ({ blocks: [], bases: [], total: 0, touched: false });
type Kind = { time?: RunningTime; instants?: number[] };
type Cell = { intervals: number[]; prefix: number[] };
type Row = {
  kinds: (Kind | undefined)[];
  /** Covered duration, running time, then the first covered offset in each block. */
  union: RunningTime;
  /** Only cells with more than one piece of the union need an interval list. */
  edges: (Cell | undefined)[];
};

function writableBlock({ blocks }: RunningTime, index: number, valuesPerCell: number) {
  return blocks[index] ??= new Float64Array(valuesPerCell * BLOCK_CELLS + 1);
}

/** Rebuild local sums only in blocks the chunk could touch, then carry their totals forward. */
function sumBlocks(time: RunningTime, from: number, to: number) {
  const { bases, blocks } = time;
  let sum = bases[from] ?? time.total;
  for (let index = bases.length; index < from; index++) bases[index] = sum;
  for (let index = from; index < blocks.length; index++) {
    bases[index] = sum;
    const block = blocks[index];
    if (!block) continue;
    if (index <= to) {
      let local = 0;
      for (let i = 0; i < BLOCK_CELLS; i++) {
        block[BLOCK_CELLS + i] = local;
        local += block[i] ?? 0;
      }
      block[PREFIX_END] = local;
    }
    sum += block[PREFIX_END] ?? 0;
  }
  time.total = sum;
  time.touched = false;
}

/** Keep the union ordered and disjoint, including when a chunk arrives out of order. */
function include(intervals: number[], left: number, right: number) {
  let first = intervals.length;
  while (first > 0 && itemAt(intervals, first - 1) >= left) first -= 2;
  if (first === intervals.length) { intervals.push(left, right); return true; }
  const start = itemAt(intervals, first);
  if (right < start) { intervals.splice(first, 0, left, right); return true; }
  const end = itemAt(intervals, first + 1);
  if (left >= start && right <= end) return false;
  right = Math.max(right, end);
  let after = first + 2;
  while (after < intervals.length && itemAt(intervals, after) <= right) {
    right = Math.max(right, itemAt(intervals, after + 1));
    after += 2;
  }
  intervals[first] = Math.min(left, start);
  intervals[first + 1] = right;
  if (after > first + 2) intervals.splice(first + 2, after - first - 2);
  return true;
}

/** First instant with time >= target. */
function lowerBound(times: readonly number[], target: number) {
  let lo = 0, hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (itemAt(times, mid) < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function unionAt(row: Row, block: Float64Array, cell: number, offset: number, right: number, span: number) {
  const covered = block[offset] ?? 0;
  if (covered === 0 || right === 0) return 0;
  if (covered === span) return right;
  const start = block[UNION_START + offset] ?? 0;
  if (right <= start) return 0;
  const edge = row.edges[cell];
  if (!edge) return Math.min(covered, right - start);
  const { intervals, prefix } = edge;
  if (right >= itemAt(intervals, intervals.length - 1)) return covered;
  // Find the last start before the edge. A short list needs only one or two comparisons.
  let lo = 0, hi = intervals.length >>> 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    if (itemAt(intervals, mid << 1) < right) lo = mid;
    else hi = mid;
  }
  const at = lo << 1;
  return itemAt(prefix, lo) + (Math.min(right, itemAt(intervals, at + 1)) - itemAt(intervals, at));
}

type PixelEdges = {
  cells: Int32Array;
  cuts: Float64Array;
  shares: Float64Array;
  ends: number[];
  indices: number[];
};

function measureUnion(row: Row, edges: PixelEdges, span: number, busy: Float64Array) {
  const { blocks, bases, total } = row.union;
  const { cells, cuts, ends, indices } = edges;
  let edge = 1, leftBase = 0, leftLocal = 0, leftCut = 0;
  for (let run = 0; run < ends.length; run++) {
    const index = itemAt(indices, run), end = itemAt(ends, run), block = blocks[index] ?? EMPTY_BLOCK;
    const base = bases[index] ?? total;
    // Each right edge is the next pixel's left edge. Keep the base, local
    // prefix and cut separate so a small cut never rounds against the entire history.
    let delta = base - leftBase;
    leftBase = base;
    for (; edge < end; edge++) {
      const cell = cells[edge] ?? 0, offset = cell & CELL_MASK;
      const local = block[BLOCK_CELLS + offset] ?? 0;
      const cut = unionAt(row, block, cell, offset, cuts[edge] ?? 0, span);
      busy[edge - 1] = delta + (local - leftLocal) + (cut - leftCut);
      delta = 0; leftLocal = local; leftCut = cut;
    }
  }
}

function weighKind(time: RunningTime, color: number, edges: PixelEdges, best: Float64Array, winners: Int32Array) {
  const { blocks, bases, total } = time;
  const { cells, shares, ends, indices } = edges;
  let edge = 1, leftBase = 0, leftLocal = 0, leftCut = 0;
  for (let run = 0; run < ends.length; run++) {
    const index = itemAt(indices, run), end = itemAt(ends, run), block = blocks[index] ?? EMPTY_BLOCK;
    const base = bases[index] ?? total;
    let delta = base - leftBase;
    leftBase = base;
    if (block === EMPTY_BLOCK && delta === 0 && leftLocal === 0 && leftCut === 0) {
      edge = end;
      continue;
    }
    for (; edge < end; edge++) {
      const offset = (cells[edge] ?? 0) & CELL_MASK;
      const local = block[BLOCK_CELLS + offset] ?? 0;
      const cut = (block[offset] ?? 0) * (shares[edge] ?? 0);
      const sum = delta + (local - leftLocal) + (cut - leftCut);
      delta = 0; leftLocal = local; leftCut = cut;
      const x = edge - 1, highest = best[x] ?? 0;
      if (sum > 0 && highest - sum <= highest * WEIGHT_TIE_TOLERANCE) {
        winners[x] = color;
        best[x] = Math.max(highest, sum);
      }
    }
  }
}

export class OverviewCells {
  readonly #rows: (Row | undefined)[] = [];
  readonly #span: number;
  readonly rowCount: number;

  constructor(readonly laneCount: number, readonly colorCount: number, readonly domain: readonly [number, number], backingHeight = laneCount) {
    this.rowCount = Math.min(laneCount, backingHeight);
    this.#span = domain[1] - domain[0];
  }

  add(parts: readonly OverviewChunk[]) {
    const [start, end] = this.domain, span = this.#span;
    const dirty = new Map<Row, Set<number>>();
    const instants = new Set<number[]>();
    const touchedTimes = new Set<RunningTime>();
    let from = end, to = start;
    for (const part of parts) {
      from = Math.min(from, Math.max(start, part.chunk.from));
      to = Math.max(to, Math.min(end, part.chunk.to));
      this.#countChunk(part, dirty, instants, touchedTimes);
    }
    for (const points of instants) points.sort((a, b) => a - b);
    for (const [row, cells] of dirty) {
      for (const cell of cells) {
        const part = row.edges[cell];
        if (!part) continue;
        const { intervals } = part;
        const { prefix } = part;
        let sum = 0;
        for (let i = 0; i < intervals.length; i += 2) {
          prefix[i / 2] = sum;
          sum += itemAt(intervals, i + 1) - itemAt(intervals, i);
        }
        const union = writableBlock(row.union, cell >> BLOCK_SHIFT, 3);
        const offset = cell & CELL_MASK;
        union[offset] = sum;
        union[UNION_START + offset] = itemAt(intervals, 0);
        if (intervals.length === 2) row.edges[cell] = undefined;
      }
    }
    const fromBlock = Math.floor((from - start) * TIME_CELLS / span) >> BLOCK_SHIFT;
    const toBlock = Math.floor((to - start) * TIME_CELLS / span) >> BLOCK_SHIFT;
    for (const time of touchedTimes) sumBlocks(time, fromBlock, toBlock);
  }

  #countChunk({ chunk, placement, colors }: OverviewChunk, dirty: Map<Row, Set<number>>, instants: Set<number[]>, touchedTimes: Set<RunningTime>) {
    const [start, end] = this.domain, span = this.#span;
    // In these units an integral or fractional timestamp is offset once, and each cell is exactly span units wide.
    for (let i = 0; i < placement.row.length; i++) {
      const lane = itemAt(placement.row, i);
      if (lane >= this.laneCount) continue;
      const bar = 'bar' in placement ? itemAt(placement.bar, i) : i;
      const barStart = itemAt(chunk.start, bar), barEnd = itemAt(chunk.end, bar);
      const left = Math.max(start, chunk.from, barStart), right = Math.min(end, chunk.to, barEnd);
      const point = !(right > left);
      if (point && (barStart !== barEnd || barStart !== left || barStart !== right ||
        (barStart === end ? chunk.from >= end : barStart >= chunk.to))) continue;
      const row = this.#rows[overviewDeviceRow(lane, this.rowCount, this.laneCount)] ??= {
        kinds: [], union: runningTime(), edges: [],
      };
      const index = colors?.[bar] ?? 0, color = index < this.colorCount ? index : 0;
      const kind = row.kinds[color] ??= {};
      const first = (left - start) * TIME_CELLS, last = (right - start) * TIME_CELLS;
      if (point) {
        const points = kind.instants ??= [];
        points.push(first);
        instants.add(points);
        continue;
      }
      const time = kind.time ??= runningTime();
      if (!time.touched) { time.touched = true; touchedTimes.add(time); }
      if (!row.union.touched) { row.union.touched = true; touchedTimes.add(row.union); }
      for (let cell = Math.floor(first / span), edge = cell * span; edge < last; cell++, edge += span) {
        const cellStart = Math.max(edge, first), cellEnd = Math.min(edge + span, last);
        const duration = cellEnd - cellStart;
        const index = cell >> BLOCK_SHIFT, offset = cell & CELL_MASK;
        const weights = writableBlock(time, index, 2), union = writableBlock(row.union, index, 3);
        weights[offset] = (weights[offset] ?? 0) + duration;
        const busy = union[offset] ?? 0;
        if (busy === span) continue;
        if (duration === span) {
          union[offset] = span;
          row.edges[cell] = undefined;
          continue;
        }
        const left = cellStart - edge, right = cellEnd - edge;
        const before = union[UNION_START + offset] ?? 0, after = before + busy;
        let part = row.edges[cell];
        if (!part && (!busy || (left <= after && right >= before))) {
          const start = busy ? Math.min(before, left) : left;
          union[UNION_START + offset] = start;
          union[offset] = (busy ? Math.max(after, right) : right) - start;
          continue;
        }
        part ??= row.edges[cell] = { intervals: [before, after], prefix: [] };
        if (!include(part.intervals, left, right)) continue;
        let touched = dirty.get(row);
        if (!touched) { touched = new Set(); dirty.set(row, touched); }
        touched.add(cell);
      }
    }
  }

  paint(width: number, visit: (lane: number, x: number, color: number, strength: number) => void) {
    const span = this.#span, scaledDomain = span * TIME_CELLS;
    const cells = new Int32Array(width + 1), cuts = new Float64Array(width + 1);
    const edges = new Float64Array(width + 1), shares = new Float64Array(width + 1);
    for (let x = 1; x <= width; x++) {
      const edge = x * scaledDomain / width;
      const cell = Math.floor(edge / span), cut = edge - cell * span;
      edges[x] = edge;
      cells[x] = cell;
      cuts[x] = cut;
      shares[x] = cut / span;
    }
    const ends: number[] = [], indices: number[] = [];
    for (let edge = 1; edge <= width;) {
      const index = (cells[edge] ?? 0) >> BLOCK_SHIFT;
      do { edge++; } while (edge <= width && (cells[edge] ?? 0) >> BLOCK_SHIFT === index);
      ends.push(edge);
      indices.push(index);
    }
    const boundaries = { cells, cuts, shares, ends, indices };
    const busy = new Float64Array(width), best = new Float64Array(width), winners = new Int32Array(width);
    for (let lane = 0; lane < this.#rows.length; lane++) {
      const row = this.#rows[lane];
      if (!row) continue;
      // The union already decides every pixel when there is only one duration kind.
      const firstKind = row.kinds.findIndex(kind => kind?.time !== undefined);
      const competing = row.kinds.some((kind, color) => color > firstKind && kind?.time !== undefined);
      if (firstKind >= 0) measureUnion(row, boundaries, span, busy);
      else busy.fill(0);
      if (competing) {
        best.fill(0); winners.fill(-1);
        for (let color = firstKind; color < row.kinds.length; color++) {
          const time = row.kinds[color]?.time;
          if (time) weighKind(time, color, boundaries, best, winners);
        }
      }
      for (let x = 0; x < width; x++) {
        const from = edges[x] ?? 0, to = edges[x + 1] ?? 0;
        const winner = competing ? (winners[x] ?? -1) : firstKind;
        const covered = busy[x] ?? 0;
        if (winner >= 0 && covered > 0) {
          visit(lane, x, winner, Math.min(1, Math.sqrt(covered / (to - from))));
        } else if (covered <= 0) {
          for (let color = row.kinds.length - 1; color >= 0; color--) {
            const points = row.kinds[color]?.instants;
            if (!points) continue;
            const point = points[lowerBound(points, from)];
            if (point !== undefined && (point < to || x === width - 1)) {
              visit(lane, x, color, INSTANT_STRENGTH);
              break;
            }
          }
        }
      }
    }
  }
}
