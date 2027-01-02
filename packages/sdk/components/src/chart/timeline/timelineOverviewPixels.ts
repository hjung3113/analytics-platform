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

export type OverviewScratch = { image?: ImageData; pixels?: Uint32Array<ArrayBuffer> };
/** `edges` holds the pixel of the inner edge of a colour that needs one. */
export type OverviewInk = { colors: readonly number[]; alphaFloors: Uint8Array; edges: readonly (number | undefined)[] };

export function paintOverview(context: CanvasRenderingContext2D, counts: OverviewCounts, width: number, { colors, alphaFloors, edges }: OverviewInk, scratch: OverviewScratch = {}) {
  const { cells, size: { height, ratio } } = counts;
  const length = width * height;
  if (!scratch.pixels || scratch.pixels.length < length) {
    scratch.pixels = new Uint32Array(Math.max(length, (scratch.pixels?.length ?? 0) * 2));
    scratch.image = undefined;
  }
  const pixels = scratch.pixels;
  if (scratch.image?.width !== width || scratch.image.height !== height) {
    scratch.image = new ImageData(new Uint8ClampedArray(pixels.buffer, 0, length * 4), width, height);
  }
  pixels.fill(0, 0, length);
  const pitch = height / Math.max(1, cells.rowCount);
  const laneHeight = pitch - Math.min(ratio, pitch / 4);
  let top = 0, bottom = 0, last = -1;
  const edgeSize = Math.max(1, Math.round(ratio));
  /** The runs of colours with an edge in the lane on hand: [from, to) and the edge colour. */
  let runs: { from: number; to: number; color: number; edge: number }[] = [];
  const repeatLine = () => {
    for (let at = top + width; at < bottom; at += width) pixels.copyWithin(at, top, top + width);
    for (const { from, to, edge } of runs) for (let line = top, left = bottom - width; line < bottom; line += width, left -= width) {
      const whole = Math.min(line - top, left - top) < edgeSize * width;
      for (let x = from; x < to; x++) {
        // The edge keeps the density of the time it stands in.
        if (whole || x < from + edgeSize || x >= to - edgeSize) pixels[line + x] = ((pixels[line + x] ?? 0) & ~RGB_MASK) | (edge & RGB_MASK);
      }
    }
    runs = [];
  };
  cells.paint(width, (lane, x, color, strength) => {
    if (lane !== last) {
      repeatLine();
      last = lane;
      const y = Math.round(lane * pitch);
      top = y * width;
      bottom = Math.max(y + 1, Math.round(lane * pitch + laneHeight)) * width;
    }
    const edge = edges[color], run = runs.at(-1);
    if (edge !== undefined) {
      if (run?.to === x && run.color === color) run.to++;
      else runs.push({ from: x, to: x + 1, color, edge });
    }
    const rgba = colors[color] ?? 0;
    const opacity = rgba >>> ALPHA_SHIFT & 255;
    const floor = alphaFloors[color] ?? 0;
    const alpha = opacity && Math.max(1, Math.round(floor + strength * (opacity - floor)));
    pixels[top + x] = (rgba & RGB_MASK) | (alpha << ALPHA_SHIFT);
  });
  repeatLine();
  context.putImageData(scratch.image, 0, 0);
  return scratch;
}

// At 1860 and 3840 device pixels this gives about 8.8 and 4.3 cells per pixel.
const TIME_CELLS = 16_384;
const MAX_GRID_STEPS = 2 ** 53 / TIME_CELLS;
const PERIOD_BITS = new DataView(new ArrayBuffer(8));
const BLOCK_SHIFT = 7;
const BLOCK_CELLS = 1 << BLOCK_SHIFT;
const CELL_MASK = BLOCK_CELLS - 1;
const PREFIX_END = 2 * BLOCK_CELLS;
const UNION_START = PREFIX_END + 1;
const UNION_END = UNION_START + BLOCK_CELLS;
const EMPTY_BLOCK = new Float64Array(UNION_END + BLOCK_CELLS);
const MAX_EXACT = Number.MAX_SAFE_INTEGER;
// An instant has no duration. Quarter opacity keeps its one pixel visible over either ground.
const INSTANT_STRENGTH = 0.25;
export const overviewDeviceRow = (lane: number, rowCount: number, laneCount: number) => Math.floor(lane * rowCount / laneCount);

type RunningTime = {
  /** Raw cell durations and the 129 sums at their edges, relative to this block. */
  blocks: (Float64Array | undefined)[];
  /** Time before each block, including gaps between allocated blocks. */
  bases: number[];
  total: number;
  largest: number;
  /** Only cells whose duration outgrew an exact Number. */
  wide?: Map<number, bigint>;
  touched: boolean;
};
const runningTime = (): RunningTime => ({ blocks: [], bases: [], total: 0, largest: 0, touched: false });
type Kind = { time?: RunningTime; instants?: number[] };
type Row = {
  kinds: (Kind | undefined)[];
  /** Covered duration, running time, and the two ends of the busy extent in each cell. */
  union: RunningTime;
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
        const duration = block[i] ?? 0;
        local += duration;
        time.largest = Math.max(time.largest, duration);
      }
      block[PREFIX_END] = local;
    }
    sum += block[PREFIX_END] ?? 0;
  }
  time.total = sum;
  time.touched = false;
}

/** Join one chunk’s row intervals before adding them to the cells. */
function include(intervals: number[], left: number, right: number) {
  let first = intervals.length;
  while (first > 0 && itemAt(intervals, first - 1) >= left) first -= 2;
  if (first === intervals.length) { intervals.push(left, right); return; }
  const start = itemAt(intervals, first);
  if (right < start) { intervals.splice(first, 0, left, right); return; }
  const end = itemAt(intervals, first + 1);
  if (left >= start && right <= end) return;
  right = Math.max(right, end);
  let after = first + 2;
  while (after < intervals.length && itemAt(intervals, after) <= right) {
    right = Math.max(right, itemAt(intervals, after + 1));
    after += 2;
  }
  intervals[first] = Math.min(left, start);
  intervals[first + 1] = right;
  if (after > first + 2) intervals.splice(first + 2, after - first - 2);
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

type PixelEdges = {
  width: number;
  cells: Int32Array;
  cuts: Float64Array;
  remainders: Float64Array;
  ends: Int32Array;
  indices: Int32Array;
  runs: number;
};

function pixelColumns(width: number) {
  const boundaries: PixelEdges = {
    width: 0, cells: new Int32Array(width + 1), cuts: new Float64Array(width + 1), remainders: new Float64Array(width + 1),
    ends: new Int32Array((TIME_CELLS >> BLOCK_SHIFT) + 1),
    indices: new Int32Array((TIME_CELLS >> BLOCK_SHIFT) + 1),
    runs: 0,
  };
  return {
    boundaries, busy: new Float64Array(width),
    best: new Float64Array(width), winners: new Int32Array(width),
  };
}

function pixelEdges(edges: PixelEdges, width: number, span: number) {
  if (edges.width === width) return;
  edges.width = width;
  const { cells, cuts, remainders, ends, indices } = edges;
  edges.runs = 0;
  let previousBlock = -1;
  for (let x = 1; x <= width; x++) {
    const numerator = x * TIME_CELLS;
    const cell = Math.floor(numerator / width);
    const remainder = numerator - cell * width;
    cells[x] = cell & CELL_MASK;
    remainders[x] = remainder;
    cuts[x] = (span * remainder) / width;
    const index = cell >> BLOCK_SHIFT;
    if (previousBlock !== index) {
      if (edges.runs) ends[edges.runs - 1] = x;
      indices[edges.runs++] = index;
      previousBlock = index;
    }
  }
  ends[edges.runs - 1] = width + 1;
}

function measureUnion({ blocks, bases, total }: RunningTime, edges: PixelEdges, span: number, busy: Float64Array) {
  const { cells, cuts, ends, indices } = edges;
  let edge = 1, leftBase = 0, leftLocal = 0, leftCut = 0;
  for (let run = 0; run < edges.runs; run++) {
    const index = itemAt(indices, run), end = itemAt(ends, run), block = blocks[index] ?? EMPTY_BLOCK;
    const base = bases[index] ?? total;
    // Express the previous prefix in this block's units. Keep the fractional cut separate.
    leftLocal -= base - leftBase;
    leftBase = base;
    if (block === EMPTY_BLOCK && leftLocal === 0 && leftCut === 0) {
      busy.fill(0, edge - 1, end - 1);
      edge = end;
      continue;
    }
    for (; edge < end; edge++) {
      const offset = cells[edge] ?? 0;
      const local = block[BLOCK_CELLS + offset] ?? 0;
      const covered = block[offset] ?? 0, at = cuts[edge] ?? 0;
      let cut = 0;
      if (covered === span) cut = at;
      else if (covered > 0) {
        const first = block[UNION_START + offset] ?? 0, last = block[UNION_END + offset] ?? 0;
        cut = at <= first ? 0 : at >= last ? covered : covered * (at - first) / (last - first);
      }
      busy[edge - 1] = (local - leftLocal) + (cut - leftCut);
      leftLocal = local; leftCut = cut;
    }
  }
}

function weighKind(time: RunningTime, color: number, edges: PixelEdges, best: Float64Array, winners: Int32Array) {
  const { blocks, bases, total } = time;
  const { width, cells, remainders, ends, indices } = edges;
  let edge = 1, leftBase = 0, leftLocal = 0, leftCut = 0;
  for (let run = 0; run < edges.runs; run++) {
    const index = itemAt(indices, run), end = itemAt(ends, run), block = blocks[index] ?? EMPTY_BLOCK;
    const base = bases[index] ?? total;
    leftLocal -= base - leftBase;
    leftBase = base;
    if (block === EMPTY_BLOCK && leftLocal === 0 && leftCut === 0) {
      edge = end;
      continue;
    }
    for (; edge < end; edge++) {
      const offset = cells[edge] ?? 0;
      const local = block[BLOCK_CELLS + offset] ?? 0;
      const cut = (block[offset] ?? 0) * (remainders[edge] ?? 0);
      const sum = (local - leftLocal) * width + (cut - leftCut);
      leftLocal = local; leftCut = cut;
      const x = edge - 1;
      if (sum > (best[x] ?? 0)) {
        winners[x] = color;
        best[x] = sum;
      }
    }
  }
}

/** Same cell intersections as the prefix path, for sums too wide for exact Number arithmetic. */
function weighWide(kinds: Row['kinds'], width: number, winners: Int32Array) {
  for (let x = 0; x < width; x++) {
    const left = x * TIME_CELLS, right = left + TIME_CELLS;
    let best = 0n;
    for (let color = kinds.length - 1; color >= 0; color--) {
      const time = kinds[color]?.time;
      if (!time) continue;
      let sum = 0n;
      for (let cell = Math.floor(left / width), edge = cell * width; edge < right; cell++, edge += width) {
        const duration = time.wide?.get(cell) ?? BigInt(time.blocks[cell >> BLOCK_SHIFT]?.[cell & CELL_MASK] ?? 0);
        sum += duration * BigInt(Math.min(right, edge + width) - Math.max(left, edge));
      }
      if (sum > best) {
        winners[x] = color;
        best = sum;
      }
    }
  }
}

/** First whole unit at or after a pixel edge. An instant exactly at the edge goes right. */
function instantEdge(column: number, span: number, width: number) {
  const numerator = column * TIME_CELLS;
  const scaled = numerator * span;
  if (scaled <= MAX_EXACT) {
    const remainder = scaled % width;
    return (scaled - remainder) / width + Number(remainder !== 0);
  }
  return Number((BigInt(numerator) * BigInt(span) + BigInt(width - 1)) / BigInt(width));
}

export class OverviewCells {
  readonly #rows: (Row | undefined)[] = [];
  readonly #span: number;
  readonly #timeScale: number;
  readonly #gridScale: number;
  readonly #gridStart: number;
  #columns?: ReturnType<typeof pixelColumns>;
  readonly rowCount: number;

  constructor(readonly laneCount: number, readonly colorCount: number, readonly domain: readonly [number, number], backingHeight = laneCount) {
    this.rowCount = Math.min(laneCount, backingHeight);
    const [start, end] = domain;
    if (end <= start) {
      this.#timeScale = this.#gridScale = this.#span = 1;
      this.#gridStart = 0;
      return;
    }
    const elapsed = end - start;
    // Lift tiny periods so their reciprocal grid step fits, and halve the
    // endpoints when the difference would overflow.
    this.#timeScale = elapsed < 2 ** -984 ? 2 ** 128 : Number.isFinite(elapsed) ? 1 : 0.5;
    const left = start * this.#timeScale, right = end * this.#timeScale;
    const period = right - left, back = right - period;
    // The exponent gives the lower power of two exactly. At equality,
    // TwoDiff resolves which side the exact difference lies on.
    PERIOD_BITS.setFloat64(0, period);
    const limit = 2 ** ((PERIOD_BITS.getUint32(0) >>> 20) - 1023);
    const error = (right - (period + back)) + (back - left);
    this.#gridScale = MAX_GRID_STEPS / limit / (period > limit || error > 0 ? 2 : 1);
    // Scaling by a power of two preserves the significand. Round each absolute
    // timestamp once, then subtract the grid origin; the difference is at most 2^39 steps.
    this.#gridStart = this.#round(start);
    this.#span = Math.max(1, this.#round(end) - this.#gridStart);
  }

  #round(at: number) {
    return Math.round(at * this.#timeScale * this.#gridScale);
  }

  #offset(at: number) {
    return Math.min(this.#span, this.#round(at) - this.#gridStart) * TIME_CELLS;
  }

  add(parts: readonly OverviewChunk[]) {
    const [start, end] = this.domain, span = this.#span;
    if (end <= start) return;
    const instants = new Set<number[]>();
    const touchedTimes = new Set<RunningTime>();
    let from = end, to = start;
    for (const part of parts) {
      from = Math.min(from, Math.max(start, part.chunk.from));
      to = Math.max(to, Math.min(end, part.chunk.to));
      this.#countChunk(part, instants, touchedTimes);
    }
    for (const points of instants) points.sort((a, b) => a - b);
    const fromBlock = Math.floor(this.#offset(from) / span) >> BLOCK_SHIFT;
    const toBlock = Math.floor(this.#offset(to) / span) >> BLOCK_SHIFT;
    for (const time of touchedTimes) sumBlocks(time, fromBlock, toBlock);
  }

  #countChunk({ chunk, placement, colors }: OverviewChunk, instants: Set<number[]>, touchedTimes: Set<RunningTime>) {
    const [start, end] = this.domain, span = this.#span;
    const intervals = new Map<RunningTime, number[]>();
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
        kinds: [], union: runningTime(),
      };
      const index = colors?.[bar] ?? 0, color = index < this.colorCount ? index : 0;
      const kind = row.kinds[color] ??= {};
      const first = this.#offset(left), last = this.#offset(right);
      if (first === last) {
        const points = kind.instants ??= [];
        // The final instant belongs to the last column.
        points.push(point && left === end ? span * TIME_CELLS : first);
        instants.add(points);
        continue;
      }
      const time = kind.time ??= runningTime();
      if (!time.touched) { time.touched = true; touchedTimes.add(time); }
      let pieces = intervals.get(row.union);
      if (!pieces) { pieces = []; intervals.set(row.union, pieces); }
      include(pieces, first, last);
      for (let cell = Math.floor(first / span), edge = cell * span; edge < last; cell++, edge += span) {
        const cellStart = Math.max(edge, first), cellEnd = Math.min(edge + span, last);
        const duration = cellEnd - cellStart;
        const index = cell >> BLOCK_SHIFT, offset = cell & CELL_MASK;
        const weights = writableBlock(time, index, 2);
        const previous = weights[offset] ?? 0;
        const next = previous + duration;
        if (next > MAX_EXACT) {
          const wide = time.wide ??= new Map();
          wide.set(cell, (wide.get(cell) ?? BigInt(previous)) + BigInt(duration));
        }
        weights[offset] = next;
      }
    }
    for (const [time, pieces] of intervals) {
      if (!time.touched) { time.touched = true; touchedTimes.add(time); }
      for (let i = 0; i < pieces.length; i += 2) {
        const first = itemAt(pieces, i), last = itemAt(pieces, i + 1);
        for (let cell = Math.floor(first / span), edge = cell * span; edge < last; cell++, edge += span) {
          const left = Math.max(0, first - edge), right = Math.min(span, last - edge);
          const block = writableBlock(time, cell >> BLOCK_SHIFT, 4), offset = cell & CELL_MASK;
          const busy = block[offset] ?? 0, start = UNION_START + offset, end = UNION_END + offset;
          block[start] = busy ? Math.min(block[start] ?? 0, left) : left;
          block[end] = Math.max(block[end] ?? 0, right);
          block[offset] = busy + (right - left);
        }
      }
    }
  }

  paint(width: number, visit: (lane: number, x: number, color: number, strength: number) => void) {
    const span = this.#span, pixel = span * TIME_CELLS / width;
    if (!this.#columns || this.#columns.busy.length < width) {
      this.#columns = pixelColumns(Math.max(width, (this.#columns?.busy.length ?? 0) * 2));
    }
    const { busy, best, winners, boundaries } = this.#columns;
    pixelEdges(boundaries, width, span);
    for (let lane = 0; lane < this.#rows.length; lane++) {
      const row = this.#rows[lane];
      if (!row) continue;
      // The union already decides every pixel when there is only one duration kind.
      const firstKind = row.kinds.findIndex(kind => kind?.time !== undefined);
      const competing = row.kinds.some((kind, color) => color > firstKind && kind?.time !== undefined);
      const hasInstants = row.kinds.some(kind => kind?.instants !== undefined);
      if (firstKind >= 0) measureUnion(row.union, boundaries, span, busy);
      else busy.fill(0, 0, width);
      if (competing) {
        winners.fill(-1, 0, width);
        // The prefixes must fit, as must the scaled interior and either cut.
        const wide = row.kinds.some(({ time } = {}) => time &&
          (time.total > MAX_EXACT || time.largest * (TIME_CELLS + 2 * width) > MAX_EXACT));
        if (wide) weighWide(row.kinds, width, winners);
        else {
          best.fill(0, 0, width);
          // Descending palette order makes an equal weight keep the first winner.
          for (let color = row.kinds.length - 1; color >= firstKind; color--) {
            const time = row.kinds[color]?.time;
            if (time) weighKind(time, color, boundaries, best, winners);
          }
        }
      }
      for (let x = 0; x < width; x++) {
        const covered = busy[x] ?? 0;
        if (covered > 0) {
          const winner = competing ? winners[x] ?? -1 : firstKind;
          if (winner >= 0) {
            visit(lane, x, winner, covered >= pixel ? 1 : Math.sqrt(covered / pixel));
          }
        } else if (hasInstants) {
          const from = instantEdge(x, span, width), to = instantEdge(x + 1, span, width);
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
