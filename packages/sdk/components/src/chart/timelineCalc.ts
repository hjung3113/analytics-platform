import { TIMELINE_NO_ROW, type TimelineChunk, type TimelinePlacement } from './timelineTypes';

/**
 * Pure columnar calculations for timeline row placement, bar painting, and range aggregation (#4934).
 * Consumers supply integer lookup tables (`rowOf`, `colorOfKind`); the SDK knows no domain names.
 */

/** Per-chunk integer columns describing each bar's kind and optional member list. */
export type TimelineColumns = {
  /** One kind number per bar. */
  kind: Uint16Array;
  /** Compressed sparse list of member numbers: bar `i` has members `id[at[i]] … id[at[i + 1] - 1]`. */
  members?: { at: Uint32Array; id: Uint32Array };
};

/** Mapping from kind or member numbers to row numbers (`< TIMELINE_NO_ROW`, or `TIMELINE_NO_ROW` for unplaced). */
export type TimelineRowBasis = {
  /** Whether to place bars by their `kind` column (short form) or `members` list (list form). */
  by: 'kind' | 'member';
  /** Lookup table from kind or member number to row number or `TIMELINE_NO_ROW`. */
  rowOf: Uint32Array;
  /** Total number of rows; valid row numbers are `0 .. rowCount - 1` (and below `TIMELINE_NO_ROW`). */
  rowCount: number;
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
      // A bar has few members, so its own entries are searched instead of keeping a mark for every row.
      if (r >= maxRow) continue;
      let k = first;
      while (k < outLen && rowBuf[k] !== r) k++;
      if (k < outLen) continue;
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

/**
 * Aggregates `started`, `carriedIn`, and clipped overlap `ms` per row over the half-open range `[from, to)`.
 * Counts each bar at most once per row across chunks regardless of chunk arrival order, without calling `barId`
 * for non-carried bars. A carried bar belongs to its start chunk when that is given, else to the first chunk that carries it,
 * even while that chunk has no columns yet. Returns zeros when `from >= to`, before the chunks are
 * looked at. Otherwise throws when a chunk window is empty or two of them overlap.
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
  const rowOf = basis.rowOf;
  const rowOfLen = rowOf.length;
  const byKind = basis.by === 'kind';
  const seenRow = byKind ? null : new Uint32Array(maxRow);
  let stamp = 0;

  for (let c = 0; c < ordered.length; c++) {
    const chunk = ordered[c];
    if (!chunk) continue;
    const owned = ownedByChunk[c];
    const cols = columnsByKey.get(chunk.key);
    if (!owned || !cols || (!byKind && !cols.members)) continue;

    const start = chunk.start;
    const end = chunk.end;
    const kind = cols.kind;
    const barCount = Math.min(start.length, end.length, kind.length);

    const members = cols.members;
    const at = members?.at;
    const memberIds = members?.id;
    const atLen = at ? at.length : 0;
    const idLen = memberIds ? memberIds.length : 0;

    for (let i = 0; i < barCount; i++) {
      const s = start[i] ?? 0;
      if (s >= to) break;
      const e = end[i] ?? s;

      const isStarted = s >= from;
      const isCarriedIn = s < from && e > from;
      if (!isStarted && !isCarriedIn) continue;

      if (i < owned.length && owned[i] === 0) continue;

      const clipStart = s > from ? s : from;
      const clipEnd = e < to ? e : to;
      const overlap = clipEnd > clipStart ? clipEnd - clipStart : 0;

      if (byKind) {
        const k = kind[i] ?? 0;
        if (k >= rowOfLen) continue;
        const r = rowOf[k] ?? TIMELINE_NO_ROW;
        if (r >= maxRow) continue;
        if (isStarted) started[r] = (started[r] ?? 0) + 1;
        if (isCarriedIn) carriedIn[r] = (carriedIn[r] ?? 0) + 1;
        ms[r] = (ms[r] ?? 0) + overlap;
      } else if (at && memberIds && seenRow) {
        const mStart = i < atLen ? (at[i] ?? 0) : idLen;
        const mEndRaw = i + 1 < atLen ? (at[i + 1] ?? mStart) : mStart;
        const mEnd = mEndRaw < idLen ? mEndRaw : idLen;
        if (mStart >= mEnd) continue;

        stamp = (stamp + 1) >>> 0;
        if (stamp === 0) {
          seenRow.fill(0);
          stamp = 1;
        }

        for (let j = mStart; j < mEnd; j++) {
          const memberId: number = memberIds[j] ?? 0;
          if (memberId >= rowOfLen) continue;
          const r = rowOf[memberId] ?? TIMELINE_NO_ROW;
          if (r >= maxRow || seenRow[r] === stamp) continue;
          seenRow[r] = stamp;
          if (isStarted) started[r] = (started[r] ?? 0) + 1;
          if (isCarriedIn) carriedIn[r] = (carriedIn[r] ?? 0) + 1;
          ms[r] = (ms[r] ?? 0) + overlap;
        }
      }
    }
  }

  return { range: [from, to], started, carriedIn, ms };
}
