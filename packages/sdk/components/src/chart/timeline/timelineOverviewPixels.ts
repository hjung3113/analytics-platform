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
  for (const [chunk, part] of chunks) {
    if (!reusable?.chunks.has(chunk)) cells.add(part);
  }
  return { cells, revision: data.revision, rows: rows.rows, size, chunks };
}

export function paintOverview(context: CanvasRenderingContext2D, counts: OverviewCounts, width: number, colors: readonly string[], fallback: string) {
  const { cells, size: { height, ratio } } = counts;
  const pitch = height / Math.max(1, cells.rowCount);
  const laneHeight = pitch - Math.min(ratio, pitch / 4);
  context.clearRect(0, 0, width, height);
  cells.paint(width, (lane, x, color, strength) => {
    const y = Math.round(lane * pitch);
    const high = Math.max(1, Math.round(lane * pitch + laneHeight) - y);
    context.globalAlpha = strength;
    context.fillStyle = colors[color] ?? fallback;
    context.fillRect(x, y, 1, high);
  });
}

// At 1860 and 3840 device pixels this gives about 8.8 and 4.3 cells per pixel.
const TIME_CELLS = 16_384;
const BLOCK_SHIFT = 7;
const BLOCK_CELLS = 1 << BLOCK_SHIFT;
const CELL_MASK = BLOCK_CELLS - 1;
// Subtracting the cut-cell edges can round mathematically equal weights differently.
const WEIGHT_TIE_TOLERANCE = 1e-11;
// An instant has no duration. Quarter opacity keeps its one pixel visible over either ground.
const INSTANT_STRENGTH = 0.25;
export const overviewDeviceRow = (lane: number, rowCount: number, laneCount: number) => Math.floor(lane * rowCount / laneCount);

type CellBlocks = (Float64Array | undefined)[];
type Kind = { time?: CellBlocks; instants?: number[] };
type Cell = { intervals: number[]; prefix?: number[] };
type Row = {
  kinds: (Kind | undefined)[];
  /** Covered duration followed by the first covered offset in each block. */
  union: CellBlocks;
  /** Only cells with more than one piece of the union need an interval list. */
  edges: (Cell | undefined)[];
};

function writableBlock(blocks: CellBlocks, index: number, valuesPerCell = 1) {
  return blocks[index] ??= new Float64Array(valuesPerCell * BLOCK_CELLS);
}

function addWholeCells(sum: number, blocks: CellBlocks, from: number, to: number) {
  for (let cell = from; cell < to;) {
    const index = cell >> BLOCK_SHIFT, start = index << BLOCK_SHIFT;
    const end = Math.min(start + BLOCK_CELLS, to), block = blocks[index];
    if (block) for (let i = cell - start; i < end - start; i++) sum += block[i] ?? 0;
    cell = end;
  }
  return sum;
}

function kindWeight(blocks: CellBlocks, first: number, last: number, firstShare: number, lastShare: number) {
  const firstBlock = first >> BLOCK_SHIFT, lastBlock = last >> BLOCK_SHIFT;
  const start = first & CELL_MASK, end = last & CELL_MASK;
  const block = blocks[firstBlock];
  let sum = (block?.[start] ?? 0) * firstShare;
  if (first === last) return sum;
  if (firstBlock === lastBlock) {
    if (!block) return 0;
    sum += (block[end] ?? 0) * lastShare;
    for (let i = start + 1; i < end; i++) sum += block[i] ?? 0;
    return sum;
  }
  sum += (blocks[lastBlock]?.[end] ?? 0) * lastShare;
  return addWholeCells(sum, blocks, first + 1, last);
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

/** First index with time >= target. A stride of 2 reads just the interval starts. */
function lowerBound(times: readonly number[], target: number, stride = 1) {
  let lo = 0, hi = times.length / stride;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (itemAt(times, mid * stride) < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function coveredUntil(cell: Cell, target: number) {
  const { intervals, prefix } = cell;
  const at = lowerBound(intervals, target, 2) - 1;
  if (at < 0) return 0;
  return (prefix?.[at] ?? 0) + (Math.min(target, itemAt(intervals, 2 * at + 1)) - itemAt(intervals, 2 * at));
}

function coveredPart(row: Row, cell: number, left: number, right: number, span: number) {
  const block = row.union[cell >> BLOCK_SHIFT], offset = cell & CELL_MASK;
  const covered = block?.[offset] ?? 0;
  if (covered === 0) return 0;
  if (covered === span) return right - left;
  const edge = row.edges[cell];
  if (edge) return (right === span ? covered : coveredUntil(edge, right)) - (left === 0 ? 0 : coveredUntil(edge, left));
  const start = block?.[BLOCK_CELLS + offset] ?? 0;
  return Math.max(0, Math.min(right, start + covered) - Math.max(left, start));
}

export class OverviewCells {
  readonly #rows: (Row | undefined)[] = [];
  readonly #span: number;
  readonly rowCount: number;

  constructor(readonly laneCount: number, readonly colorCount: number, readonly domain: readonly [number, number], backingHeight = laneCount) {
    this.rowCount = Math.min(laneCount, backingHeight);
    this.#span = domain[1] - domain[0];
  }

  add({ chunk, placement, colors }: OverviewChunk) {
    const [start, end] = this.domain, span = this.#span;
    // In these units an integral or fractional timestamp is offset once, and each cell is exactly span units wide.
    const dirty = new Map<Row, Set<number>>();
    const instants = new Set<number[]>();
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
        kinds: [], union: [], edges: [],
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
      const time = kind.time ??= [];
      for (let cell = Math.floor(first / span), edge = cell * span; edge < last; cell++, edge += span) {
        const cellStart = Math.max(edge, first), cellEnd = Math.min(edge + span, last);
        const duration = cellEnd - cellStart;
        const index = cell >> BLOCK_SHIFT, offset = cell & CELL_MASK;
        const weights = writableBlock(time, index), union = writableBlock(row.union, index, 2);
        weights[offset] = (weights[offset] ?? 0) + duration;
        const busy = union[offset] ?? 0;
        if (busy === span) continue;
        if (duration === span) {
          union[offset] = span;
          row.edges[cell] = undefined;
          continue;
        }
        const left = cellStart - edge, right = cellEnd - edge;
        const before = union[BLOCK_CELLS + offset] ?? 0, after = before + busy;
        let part = row.edges[cell];
        if (!part && (!busy || (left <= after && right >= before))) {
          const start = busy ? Math.min(before, left) : left;
          union[BLOCK_CELLS + offset] = start;
          union[offset] = (busy ? Math.max(after, right) : right) - start;
          continue;
        }
        part ??= row.edges[cell] = { intervals: [before, after] };
        if (!include(part.intervals, left, right)) continue;
        let touched = dirty.get(row);
        if (!touched) { touched = new Set(); dirty.set(row, touched); }
        touched.add(cell);
      }
    }
    for (const points of instants) points.sort((a, b) => a - b);
    for (const [row, cells] of dirty) {
      for (const cell of cells) {
        const part = row.edges[cell];
        if (!part) continue;
        const { intervals } = part;
        const prefix = intervals.length > 2 ? part.prefix ??= [] : undefined;
        let sum = 0;
        for (let i = 0; i < intervals.length; i += 2) {
          if (prefix) prefix[i / 2] = sum;
          sum += itemAt(intervals, i + 1) - itemAt(intervals, i);
        }
        const union = writableBlock(row.union, cell >> BLOCK_SHIFT, 2);
        const offset = cell & CELL_MASK;
        union[offset] = sum;
        if (intervals.length === 2) {
          union[BLOCK_CELLS + offset] = itemAt(intervals, 0);
          row.edges[cell] = undefined;
        }
      }
    }
  }

  paint(width: number, visit: (lane: number, x: number, color: number, strength: number) => void) {
    const span = this.#span, scaledDomain = span * TIME_CELLS;
    for (let lane = 0; lane < this.#rows.length; lane++) {
      const row = this.#rows[lane];
      if (!row) continue;
      for (let x = 0; x < width; x++) {
        const left = x * scaledDomain / width, right = (x + 1) * scaledDomain / width;
        const first = Math.floor(left / span), last = Math.ceil(right / span) - 1;
        const start = left - first * span, end = right - last * span;
        let busy = coveredPart(row, first, start, first === last ? end : span, span);
        if (first !== last) busy += coveredPart(row, last, 0, end, span);
        busy = addWholeCells(busy, row.union, first + 1, last);
        let winner = -1;
        if (busy > 0) {
          const firstShare = ((first === last ? end : span) - start) / span;
          const lastShare = end / span;
          let best = 0;
          for (let color = 0; color < row.kinds.length; color++) {
            const time = row.kinds[color]?.time;
            if (!time) continue;
            const sum = kindWeight(time, first, last, firstShare, lastShare);
            if (sum > 0 && best - sum <= best * WEIGHT_TIE_TOLERANCE) {
              winner = color;
              best = Math.max(best, sum);
            }
          }
          if (winner >= 0) visit(lane, x, winner, Math.min(1, Math.sqrt(busy / (right - left))));
        } else {
          for (let color = row.kinds.length - 1; color >= 0; color--) {
            const points = row.kinds[color]?.instants;
            if (!points) continue;
            const point = points[lowerBound(points, left)];
            if (point !== undefined && (point < right || x === width - 1)) {
              visit(lane, x, color, INSTANT_STRENGTH);
              break;
            }
          }
        }
      }
    }
  }
}
