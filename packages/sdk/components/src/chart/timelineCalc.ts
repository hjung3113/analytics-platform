import { TIMELINE_NO_ROW, type TimelineChunk, type TimelinePlacement } from './timelineTypes';

/**
 * Pure columnar calculations for timeline row placement, bar painting, and range aggregation (#4934).
 * Consumers supply integer lookup tables (`rowOf`, `colorOfKind`); the SDK knows no domain names.
 */

/** Per-chunk integer columns describing each bar's kind and optional member list. */
export type TimelineColumns = {
  /** One kind number per bar. */
  readonly kind: Uint16Array;
  /** Compressed sparse list of member numbers: bar `i` has members `id[at[i]] … id[at[i + 1] - 1]`. */
  readonly members?: { at: Uint32Array; id: Uint32Array };
};

/** Mapping from kind or member numbers to row numbers (`< TIMELINE_NO_ROW`, or `TIMELINE_NO_ROW` for unplaced). */
export type TimelineRowBasis = {
  /** Whether to place bars by their `kind` column (short form) or `members` list (list form). */
  readonly by: 'kind' | 'member';
  /** Lookup table from kind or member number to row number or `TIMELINE_NO_ROW`. */
  readonly rowOf: Uint32Array;
  /** Total number of rows; valid row numbers are `0 .. rowCount - 1` (and below `TIMELINE_NO_ROW`). */
  readonly rowCount: number;
};

/** Per-row aggregation totals for a half-open range `[from, to)`, indexed by row number. */
export type TimelineRangeSums = {
  /** The queried `[from, to)` range. */
  range: [number, number];
  /** Count of bars with `from <= start < to` per row. */
  started: Uint32Array;
  /** Count of bars with `start < from` and `end > from` per row. */
  carriedIn: Uint32Array;
  /** Sum of clipped overlap `max(0, min(end, to) - max(start, from))` in ms per row. */
  ms: Float64Array;
};

function clampRowCount(rowCount: number): number {
  if (!Number.isFinite(rowCount) || rowCount <= 0) return 0;
  return Math.min(Math.floor(rowCount), TIMELINE_NO_ROW);
}

/**
 * Assigns each bar to zero, one, or more rows according to `basis`.
 * `by: 'kind'` returns `{ row }`; `by: 'member'` returns `{ bar, row }` in bar order with duplicate rows per bar collapsed.
 * Out-of-table numbers, missing `members`, and `TIMELINE_NO_ROW` leave a bar unplaced; `unplaced` counts bars with no row.
 */
export function placeTimelineBars(
  columns: TimelineColumns,
  basis: TimelineRowBasis,
): { placement: TimelinePlacement; unplaced: number } {
  const n = columns.kind.length;
  const maxRow = clampRowCount(basis.rowCount);
  const rowOf = basis.rowOf;
  const rowOfLen = rowOf.length;

  if (basis.by === 'kind') {
    const kind = columns.kind;
    const row = new Uint32Array(n);
    let unplaced = 0;
    for (let i = 0; i < n; i++) {
      const k = kind[i] ?? 0;
      const r = k < rowOfLen ? (rowOf[k] ?? TIMELINE_NO_ROW) : TIMELINE_NO_ROW;
      if (r < maxRow) {
        row[i] = r;
      } else {
        row[i] = TIMELINE_NO_ROW;
        unplaced++;
      }
    }
    return { placement: { row }, unplaced };
  }

  const members = columns.members;
  if (!members || maxRow === 0 || n === 0) {
    return {
      placement: { bar: new Uint32Array(0), row: new Uint32Array(0) },
      unplaced: n,
    };
  }

  const { at, id } = members;
  const idLen = id.length;
  const atLen = at.length;
  // Each member makes at most one entry.
  const barBuf = new Uint32Array(idLen);
  const rowBuf = new Uint32Array(idLen);
  let outLen = 0;
  let unplaced = 0;
  // The last bar put on each row, counted from 1: a second member of the bar on the same row adds nothing.
  const lastBar = new Uint32Array(maxRow);

  for (let i = 0; i < n; i++) {
    const mStart = i < atLen ? (at[i] ?? 0) : idLen;
    const mEndRaw = i + 1 < atLen ? (at[i + 1] ?? mStart) : mStart;
    const mEnd = mEndRaw < idLen ? mEndRaw : idLen;
    if (mStart >= mEnd) {
      unplaced++;
      continue;
    }

    const first = outLen;
    for (let j = mStart; j < mEnd; j++) {
      const m = id[j] ?? 0;
      if (m >= rowOfLen) continue;
      const r = rowOf[m] ?? TIMELINE_NO_ROW;
      if (r >= maxRow || lastBar[r] === i + 1) continue;
      lastBar[r] = i + 1;
      barBuf[outLen] = i;
      rowBuf[outLen] = r;
      outLen++;
    }
    if (outLen === first) unplaced++;
  }

  return {
    placement: { bar: barBuf.slice(0, outLen), row: rowBuf.slice(0, outLen) },
    unplaced,
  };
}

/**
 * Maps each bar's kind to a palette color index using `colorOfKind`.
 * A kind outside `colorOfKind` paints `0`.
 */
export function paintTimelineBars(columns: TimelineColumns, colorOfKind: Uint8Array): Uint8Array {
  const kind = columns.kind;
  const n = kind.length;
  const colorLen = colorOfKind.length;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const k = kind[i] ?? 0;
    if (k < colorLen) {
      out[i] = colorOfKind[k] ?? 0;
    }
  }
  return out;
}

function hasStartChunk(ordered: readonly TimelineChunk[], s: number): boolean {
  let lo = 0;
  let hi = ordered.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const c = ordered[mid];
    if (!c) break;
    if (s < c.from) {
      hi = mid - 1;
    } else if (s >= c.to) {
      lo = mid + 1;
    } else {
      return true;
    }
  }
  return false;
}

/** The chunks in time order. Throws when a window is empty or two of them overlap. */
function orderChunks(chunks: readonly TimelineChunk[]): TimelineChunk[] {
  const ordered = [...chunks].sort((a, b) => a.from - b.from || a.to - b.to);
  let previous: TimelineChunk | undefined;
  for (const chunk of ordered) {
    if (!(chunk.from < chunk.to)) throw new RangeError(`sumTimelineRange: chunk '${chunk.key}' has an empty window`);
    if (previous && chunk.from < previous.to) throw new RangeError(`sumTimelineRange: chunks '${previous.key}' and '${chunk.key}' overlap`);
    previous = chunk;
  }
  return ordered;
}

/**
 * For each ordered chunk, 1 at the carried bars it owns: those whose start chunk is not given and that no earlier chunk carries.
 * Decided from the chunks alone, before columns, rows or the near end of the range, so none of those can move a bar to another chunk.
 * Bars that start at or after `to` are left out; every copy of a bar has the same start.
 */
function ownedCarried(ordered: readonly TimelineChunk[], to: number): Uint8Array[] {
  const seen = new Set<string>();
  return ordered.map(chunk => {
    const owned = new Uint8Array(chunk.carried);
    for (let i = 0; i < owned.length; i++) {
      const s = chunk.start[i] ?? to;
      if (s >= to) break;
      if (hasStartChunk(ordered, s)) continue;
      const id = chunk.barId(i);
      if (seen.has(id)) continue;
      seen.add(id);
      owned[i] = 1;
    }
    return owned;
  });
}

type ChunkOwnTotals = {
  row: Uint32Array;
  started: Uint32Array;
  ms: Float64Array;
  lastEnd: number;
};

type BasisLookup = {
  byKind: boolean;
  rowOf: Uint32Array;
  rowOfLen: number;
  maxRow: number;
  seenRow: Uint32Array | null;
  stamp: number;
};

type BarTarget = {
  started: Uint32Array;
  carriedIn: Uint32Array | null;
  ms: Float64Array;
  touched: Uint32Array | null;
  touchedCount: number;
};

const EMPTY_U32 = new Uint32Array(0);
const EMPTY_F64 = new Float64Array(0);

const ownTotalsCache = new WeakMap<
  TimelineRowBasis,
  WeakMap<TimelineColumns, WeakMap<TimelineChunk, ChunkOwnTotals>>
>();

function applyBarToRow(
  r: number,
  target: BarTarget,
  isStarted: boolean,
  isCarriedIn: boolean,
  overlap: number,
): void {
  if (isStarted) {
    const prev = target.started[r] ?? 0;
    if (prev === 0 && target.touched) {
      target.touched[target.touchedCount] = r;
      target.touchedCount++;
    }
    target.started[r] = prev + 1;
  }
  if (isCarriedIn && target.carriedIn) {
    target.carriedIn[r] = (target.carriedIn[r] ?? 0) + 1;
  }
  target.ms[r] = (target.ms[r] ?? 0) + overlap;
}

function addBarToRows(
  i: number,
  cols: TimelineColumns,
  basis: BasisLookup,
  target: BarTarget,
  isStarted: boolean,
  isCarriedIn: boolean,
  overlap: number,
): void {
  if (basis.byKind) {
    const k = cols.kind[i] ?? 0;
    if (k >= basis.rowOfLen) return;
    const r = basis.rowOf[k] ?? TIMELINE_NO_ROW;
    if (r >= basis.maxRow) return;
    applyBarToRow(r, target, isStarted, isCarriedIn, overlap);
    return;
  }

  const members = cols.members;
  const seenRow = basis.seenRow;
  if (!members || !seenRow) return;
  const at = members.at;
  const memberIds = members.id;
  const atLen = at.length;
  const idLen = memberIds.length;
  const mStart = i < atLen ? (at[i] ?? 0) : idLen;
  const mEndRaw = i + 1 < atLen ? (at[i + 1] ?? mStart) : mStart;
  const mEnd = mEndRaw < idLen ? mEndRaw : idLen;
  if (mStart >= mEnd) return;

  let stamp = (basis.stamp + 1) >>> 0;
  if (stamp === 0) {
    seenRow.fill(0);
    stamp = 1;
  }
  basis.stamp = stamp;

  for (let j = mStart; j < mEnd; j++) {
    const memberId = memberIds[j] ?? 0;
    if (memberId >= basis.rowOfLen) continue;
    const r = basis.rowOf[memberId] ?? TIMELINE_NO_ROW;
    if (r >= basis.maxRow || seenRow[r] === stamp) continue;
    seenRow[r] = stamp;
    applyBarToRow(r, target, isStarted, isCarriedIn, overlap);
  }
}

function getOrBuildOwnTotals(
  basis: TimelineRowBasis,
  cols: TimelineColumns,
  chunk: TimelineChunk,
  lookup: BasisLookup,
  getScratch: () => BarTarget,
): ChunkOwnTotals {
  let byCols = ownTotalsCache.get(basis);
  if (!byCols) {
    byCols = new WeakMap();
    ownTotalsCache.set(basis, byCols);
  }
  let byChunk = byCols.get(cols);
  if (!byChunk) {
    byChunk = new WeakMap();
    byCols.set(cols, byChunk);
  }
  const existing = byChunk.get(chunk);
  if (existing) return existing;

  const start = chunk.start;
  const end = chunk.end;
  const barCount = Math.min(start.length, end.length, cols.kind.length);
  const ownStart = chunk.carried > 0 ? Math.min(chunk.carried, barCount) : 0;

  let totals: ChunkOwnTotals;
  if (ownStart >= barCount) {
    totals = { row: EMPTY_U32, started: EMPTY_U32, ms: EMPTY_F64, lastEnd: -Infinity };
  } else {
    const scratch = getScratch();
    scratch.touchedCount = 0;
    let lastEnd = -Infinity;

    for (let i = ownStart; i < barCount; i++) {
      const s = start[i] ?? 0;
      const e = end[i] ?? s;
      if (e > lastEnd) lastEnd = e;
      const duration = e > s ? e - s : 0;
      addBarToRows(i, cols, lookup, scratch, true, false, duration);
    }

    const n = scratch.touchedCount;
    const touched = scratch.touched;
    if (n === 0 || !touched) {
      totals = { row: EMPTY_U32, started: EMPTY_U32, ms: EMPTY_F64, lastEnd };
    } else {
      const row = new Uint32Array(n);
      const outStarted = new Uint32Array(n);
      const outMs = new Float64Array(n);
      for (let t = 0; t < n; t++) {
        const r = touched[t] ?? 0;
        row[t] = r;
        outStarted[t] = scratch.started[r] ?? 0;
        outMs[t] = scratch.ms[r] ?? 0;
        scratch.started[r] = 0;
        scratch.ms[r] = 0;
      }
      totals = { row, started: outStarted, ms: outMs, lastEnd };
    }
  }

  byChunk.set(chunk, totals);
  return totals;
}

function addOwnTotals(totals: ChunkOwnTotals, started: Uint32Array, ms: Float64Array): void {
  const rows = totals.row;
  const ownStarted = totals.started;
  const ownMs = totals.ms;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i] ?? 0;
    started[r] = (started[r] ?? 0) + (ownStarted[i] ?? 0);
    ms[r] = (ms[r] ?? 0) + (ownMs[i] ?? 0);
  }
}

function scanBars(
  chunk: TimelineChunk,
  cols: TimelineColumns,
  lookup: BasisLookup,
  target: BarTarget,
  from: number,
  to: number,
  startIndex: number,
  endIndex: number,
  owned: Uint8Array | null,
): void {
  const start = chunk.start;
  const end = chunk.end;
  for (let i = startIndex; i < endIndex; i++) {
    if (owned && owned[i] === 0) continue;
    const s = start[i] ?? 0;
    if (s >= to) break;
    const e = end[i] ?? s;

    const isStarted = s >= from;
    const isCarriedIn = s < from && e > from;
    if (!isStarted && !isCarriedIn) continue;

    const clipStart = s > from ? s : from;
    const clipEnd = e < to ? e : to;
    const overlap = clipEnd > clipStart ? clipEnd - clipStart : 0;
    addBarToRows(i, cols, lookup, target, isStarted, isCarriedIn, overlap);
  }
}

/**
 * Aggregates `started`, `carriedIn`, and clipped overlap `ms` per row over the half-open range `[from, to)`.
 * Counts each bar at most once per row across chunks regardless of chunk arrival order, without calling `barId`
 * for non-carried bars. A carried bar belongs to its start chunk when that is given, else to the first chunk that carries it,
 * even while that chunk has no columns yet. Returns zeros when `from >= to`, before the chunks are
 * looked at. Otherwise throws when a chunk window is empty or two of them overlap.
 * Do not change a chunk, its columns or a basis, nor their arrays, after passing them; keep the same objects between calls
 * (a new object is computed again).
 */
export function sumTimelineRange(
  chunks: readonly TimelineChunk[],
  columnsByKey: ReadonlyMap<string, TimelineColumns>,
  basis: TimelineRowBasis,
  range: readonly [number, number],
): TimelineRangeSums {
  const from = range[0];
  const to = range[1];
  const maxRow = clampRowCount(basis.rowCount);
  const started = new Uint32Array(maxRow);
  const carriedIn = new Uint32Array(maxRow);
  const ms = new Float64Array(maxRow);

  if (!(from < to)) return { range: [from, to], started, carriedIn, ms };

  const ordered = orderChunks(chunks);
  if (maxRow === 0) return { range: [from, to], started, carriedIn, ms };
  const ownedByChunk = ownedCarried(ordered, to);
  const byKind = basis.by === 'kind';
  const lookup: BasisLookup = {
    byKind,
    rowOf: basis.rowOf,
    rowOfLen: basis.rowOf.length,
    maxRow,
    seenRow: byKind ? null : new Uint32Array(maxRow),
    stamp: 0,
  };
  const resultTarget: BarTarget = {
    started,
    carriedIn,
    ms,
    touched: null,
    touchedCount: 0,
  };
  let scratch: BarTarget | null = null;
  const getScratch = (): BarTarget => {
    if (!scratch) {
      scratch = {
        started: new Uint32Array(maxRow),
        carriedIn: null,
        ms: new Float64Array(maxRow),
        touched: new Uint32Array(maxRow),
        touchedCount: 0,
      };
    }
    return scratch;
  };

  for (let c = 0; c < ordered.length; c++) {
    const chunk = ordered[c];
    if (!chunk) continue;
    const owned = ownedByChunk[c];
    const cols = columnsByKey.get(chunk.key);
    if (!owned || !cols || (!byKind && !cols.members)) continue;

    if (owned.length > 0) {
      const carriedEnd = Math.min(owned.length, chunk.start.length, chunk.end.length, cols.kind.length);
      scanBars(chunk, cols, lookup, resultTarget, from, to, 0, carriedEnd, owned);
    }

    if (chunk.from >= to) continue;

    const withinBounds = chunk.from >= from && chunk.to <= to;
    const beforeFrom = chunk.to <= from;
    if (withinBounds || beforeFrom) {
      const totals = getOrBuildOwnTotals(basis, cols, chunk, lookup, getScratch);
      if (withinBounds && totals.lastEnd <= to) {
        addOwnTotals(totals, started, ms);
        continue;
      }
      if (beforeFrom && totals.lastEnd <= from) {
        continue;
      }
    }

    const barCount = Math.min(chunk.start.length, chunk.end.length, cols.kind.length);
    const ownStart = chunk.carried > 0 ? Math.min(chunk.carried, barCount) : 0;
    scanBars(chunk, cols, lookup, resultTarget, from, to, ownStart, barCount, null);
  }

  return { range: [from, to], started, carriedIn, ms };
}
