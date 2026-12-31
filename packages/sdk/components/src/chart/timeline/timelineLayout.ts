import { itemAt } from '../../itemAt';
import type { RowFold, ShownRow } from './timelineFold';
import type { TimelineChunk, TimelineData, TimelinePaint, TimelinePlacement, TimelineRows } from '../timelineTypes';

/**
 * The bars of one chunk by row: `bar[from[row]..from[row + 1]]` in start order. `latest` is, for each entry, the latest end among that
 * entry and the ones before it in the row, so a search by time starts at a long bar instead of passing it.
 */
type RowIndex = { from: Uint32Array; bar: Uint32Array; latest: Float64Array };
type PlacedChunk = { chunk: TimelineChunk; placement: TimelinePlacement; index: RowIndex; /** Carried bars that another chunk draws. */ elsewhere: ReadonlySet<number> };
type Span = readonly [number, number];
export type TimelineLayout = { rows: readonly ShownRow[]; chunks: readonly PlacedChunk[]; /** Parts of the domain whose bars or rows have not arrived. */ loading: readonly Span[]; /** Those whose bars could not be read. */ failed: readonly Span[] };
export type TimelineBar = { chunk: TimelineChunk; bar: number };

// Kept by the placement and the chunk, so a chunk that arrives later leaves the indexes of the others alone.
const indexes = new WeakMap<TimelinePlacement, { chunk: TimelineChunk; rowCount: number; index: RowIndex }>();
const leaving = new WeakMap<TimelineChunk, ReadonlySet<string>>();

function rowIndex(chunk: TimelineChunk, placement: TimelinePlacement, rowCount: number): RowIndex {
  const kept = indexes.get(placement);
  if (kept?.chunk === chunk && kept.rowCount === rowCount) return kept.index;
  const { row } = placement, barOf = (place: number) => 'bar' in placement ? itemAt(placement.bar, place) : place;
  const from = new Uint32Array(rowCount + 1);
  for (let i = 0; i < row.length; i++) { const r = itemAt(row, i); if (r < rowCount) from[r + 1] = itemAt(from, r + 1) + 1; }
  for (let r = 0; r < rowCount; r++) from[r + 1] = itemAt(from, r + 1) + itemAt(from, r);
  const bar = new Uint32Array(itemAt(from, rowCount)), next = from.slice();
  for (let i = 0; i < row.length; i++) { const r = itemAt(row, i); if (r < rowCount) { const at = itemAt(next, r); bar[at] = barOf(i); next[r] = at + 1; } }
  const latest = new Float64Array(bar.length), { start, end } = chunk;
  for (let r = 0; r < rowCount; r++) {
    const a = itemAt(from, r), b = itemAt(from, r + 1);
    let sorted = true; for (let i = a + 1; i < b && sorted; i++) sorted = itemAt(start, itemAt(bar, i - 1)) <= itemAt(start, itemAt(bar, i));
    if (!sorted) bar.subarray(a, b).sort((x, y) => itemAt(start, x) - itemAt(start, y) || x - y);
    for (let i = a, max = -Infinity; i < b; i++) latest[i] = max = Math.max(max, itemAt(end, itemAt(bar, i)));
  }
  const index = { from, bar, latest }; indexes.set(placement, { chunk, rowCount, index });
  return index;
}

/** The ids of the bars that started in this chunk and run on past it: the only ones a later chunk can carry. */
function leavingIds(chunk: TimelineChunk) {
  let ids = leaving.get(chunk);
  if (!ids) { const found = new Set<string>(); for (let i = chunk.carried; i < chunk.end.length; i++) if (itemAt(chunk.end, i) >= chunk.to) found.add(chunk.barId(i)); leaving.set(chunk, ids = found); }
  return ids;
}

/** Parts the missing time into what could not be read and what is still loading. */
function splitMissing(missing: readonly Span[], failed: TimelineData['failed'] = []): Pick<TimelineLayout, 'loading' | 'failed'> {
  const lost = [...failed].sort((a, b) => a.from - b.from), waits: Span[] = [], gone: Span[] = [];
  for (const [from, to] of missing) {
    let at = from;
    for (const part of lost) {
      const start = Math.max(at, part.from), end = Math.min(to, part.to); if (end <= start) continue;
      if (start > at) waits.push([at, start]);
      const last = gone.at(-1);
      if (last?.[1] === start) gone[gone.length - 1] = [last[0], end]; else gone.push([start, end]);
      at = end;
    }
    if (at < to) waits.push([at, to]);
  }
  return { loading: waits, failed: gone };
}

export function timelineAvailability(data: TimelineData, rows: TimelineRows): Pick<TimelineLayout, 'loading' | 'failed'> {
  const missing: Span[] = [];
  let reached = data.domain[0];
  for (const chunk of data.chunks) {
    if (!rows.placements.has(chunk.key)) continue;
    if (chunk.from > reached) missing.push([reached, chunk.from]);
    reached = Math.max(reached, chunk.to);
  }
  if (reached < data.domain[1]) missing.push([reached, data.domain[1]]);
  return splitMissing(missing, rows.failed?.length ? [...data.failed ?? [], ...rows.failed] : data.failed);
}

/**
 * Pairs the chunks with their rows. A carried bar is drawn by the chunk it started in or, while that one is missing or has no rows yet,
 * by the first chunk that carries it.
 */
export function layoutTimeline(data: TimelineData, rows: TimelineRows): TimelineLayout {
  const chunks: PlacedChunk[] = [], drawn = new Set<string>();
  for (const chunk of data.chunks) {
    const placement = rows.placements.get(chunk.key);
    if (!placement) continue;
    const elsewhere = new Set<number>();
    for (let i = 0; i < chunk.carried; i++) { const id = chunk.barId(i); if (drawn.has(id)) elsewhere.add(i); else drawn.add(id); }
    for (const id of leavingIds(chunk)) drawn.add(id);
    chunks.push({ chunk, placement, index: rowIndex(chunk, placement, rows.rows.length), elsewhere });
  }
  return { rows: rows.rows, chunks, ...timelineAvailability(data, rows) };
}

/** Visits the bars of one row that touch `from`–`to`. Returns true if the visitor stops the search with false. */
export function barsInRow({ chunks }: TimelineLayout, row: number, from: number, to: number, visit: (chunk: TimelineChunk, bar: number) => void | false): boolean {
  // Every chunk is asked, not only those in the window: a bar can run on for hours after the chunk it started in.
  for (const { chunk, index, elsewhere } of chunks) {
    const last = itemAt(index.from, row + 1); let low = itemAt(index.from, row);
    if (low === last || itemAt(index.latest, last - 1) < from) continue;
    for (let high = last; low < high;) { const middle = (low + high) >>> 1; if (itemAt(index.latest, middle) < from) low = middle + 1; else high = middle; }
    for (let i = low; i < last; i++) {
      const bar = itemAt(index.bar, i);
      if (itemAt(chunk.start, bar) > to) break;
      if (itemAt(chunk.end, bar) >= from && !elsewhere.has(bar) && visit(chunk, bar) === false) return true;
    }
  }
  return false;
}

/** The shown bars that touch `from`–`to`, each once however many rows it is on, in start order. */
export function barsIn(layout: TimelineLayout, from: number, to: number): TimelineBar[] {
  const seen = new Map<TimelineChunk, Set<number>>(), found: TimelineBar[] = [];
  for (let row = 0; row < layout.rows.length; row++) barsInRow(layout, row, from, to, (chunk, bar) => {
    let bars = seen.get(chunk); if (!bars) seen.set(chunk, bars = new Set());
    if (!bars.has(bar)) { bars.add(bar); found.push({ chunk, bar }); }
  });
  return found.sort((a, b) => itemAt(a.chunk.start, a.bar) - itemAt(b.chunk.start, b.bar));
}

/** The rows a bar of a chunk is on, from the top. */
export function rowsOf({ rows, chunks }: TimelineLayout, chunk: TimelineChunk, bar: number): number[] {
  return placedRows(chunks.find(part => part.chunk === chunk)?.placement, bar, rows.length);
}
/** The same from a placement on `rowCount` rows. */
export function placedRows(placement: TimelinePlacement | undefined, bar: number, rowCount: number): number[] {
  const places: number[] = []; if (!placement) return places;
  if ('bar' in placement) {
    const { bar: bars, row } = placement;
    let low = 0, high = bars.length;
    while (low < high) { const mid = (low + high) >>> 1; if (itemAt(bars, mid) < bar) low = mid + 1; else high = mid; }
    for (let i = low; i < bars.length && itemAt(bars, i) === bar; i++) { const on = itemAt(row, i); if (on < rowCount) places.push(on); }
  } else {
    const on = itemAt(placement.row, bar);
    if (on < rowCount) places.push(on);
  }
  return places.sort((a, b) => a - b);
}
export type BarPlaces = TimelineBar & { rows: number[] };
/** Where these bars are drawn. A bar that no chunk with rows has is left out; one on no row has no rows. One pass over the ids, however many are asked. */
export function findBars(layout: TimelineLayout, ids: Iterable<string>): Map<string, BarPlaces> {
  const wanted = new Set(ids), found = new Map<string, BarPlaces>();
  for (const { chunk, elsewhere } of layout.chunks) for (let bar = 0; bar < chunk.start.length && wanted.size; bar++) {
    const id = chunk.barId(bar);
    if (elsewhere.has(bar) || !wanted.delete(id)) continue;
    found.set(id, { chunk, bar, rows: rowsOf(layout, chunk, bar) });
  }
  return found;
}
const cachedPlaces = new WeakMap<TimelineLayout, Map<string, BarPlaces | undefined>>();
/** Where a bar is drawn: its rows, none when it is on no row. `undefined` when no chunk with rows has it. Results are cached per layout. */
export function placesOf(layout: TimelineLayout, id: string): BarPlaces | undefined {
  let byId = cachedPlaces.get(layout);
  if (byId?.has(id)) return byId.get(id);
  const places = findBars(layout, [id]).get(id);
  if (!byId) cachedPlaces.set(layout, byId = new Map());
  byId.set(id, places);
  return places;
}

const shownRowNumbers = new WeakMap<readonly ShownRow[], Map<string, number>>();
/** Where each row ID is shown in `rows`: a folded child maps to its group's heading row. */
export function shownRowIndex(rows: readonly ShownRow[]): ReadonlyMap<string, number> {
  let byId = shownRowNumbers.get(rows);
  if (!byId) {
    byId = new Map();
    for (const [at, { id, heading }] of rows.entries()) {
      byId.set(id, at);
      if (heading?.folded) for (const row of heading.rows) byId.set(row.id, at);
    }
    shownRowNumbers.set(rows, byId);
  }
  return byId;
}

/** Identity of a bar at one shown row of a timeline. */
export type TimelineBarIdentity = {
  revision: TimelineData['revision'];
  barId: string;
  rowId: string;
  /** Group ID when captured on a group heading row, so reopening finds the bar's first child in that group. */
  headingGroupId?: string;
  /** Optional fast-path hint from the chunk/index where it was captured; always verified against `barId`. */
  hint?: TimelineBar;
};

export function barIdentity(
  revision: TimelineData['revision'],
  chunk: TimelineChunk,
  bar: number,
  shownRow: ShownRow,
): TimelineBarIdentity {
  return {
    revision,
    barId: chunk.barId(bar),
    rowId: shownRow.id,
    ...(shownRow.heading ? { headingGroupId: shownRow.heading.groupId } : undefined),
    hint: { chunk, bar },
  };
}

export function sameBarIdentity(a: TimelineBarIdentity, b: TimelineBarIdentity): boolean {
  return a.revision === b.revision && a.barId === b.barId && a.rowId === b.rowId
    && a.headingGroupId === b.headingGroupId
    && a.hint?.chunk === b.hint?.chunk && a.hint?.bar === b.hint?.bar;
}

const rawRowNumbers = new WeakMap<TimelineRows['rows'], Map<string, number>>();
function rawRowIndex(rows: TimelineRows['rows']): ReadonlyMap<string, number> {
  let byId = rawRowNumbers.get(rows);
  if (!byId) {
    byId = new Map();
    for (const [at, { id }] of rows.entries()) byId.set(id, at);
    rawRowNumbers.set(rows, byId);
  }
  return byId;
}

export type ResolveBarPlaceInput = {
  revision: TimelineData['revision'];
  layout: TimelineLayout;
  placements?: TimelineRows['placements'];
  rawRows?: TimelineRows['rows'];
  fold?: RowFold | null;
  /** `'exact'` stays tied to the hit shown row ID (pointer, chooser); `'follow'` follows moved, folded, reopened or fallback copies (keyboard). */
  mode: 'exact' | 'follow';
  /** Fallback row selector for `'follow'` mode when the remembered row is gone (defaults to the topmost remaining copy). */
  fallbackRow?: (copies: BarPlaces) => number;
};

export type ResolvedBarPlace = {
  chunk: TimelineChunk;
  bar: number;
  /** Current row index in `layout.rows`. */
  row: number;
  /** Current shown row in `layout.rows`. */
  shownRow: ShownRow;
  /** All current shown rows for this bar in `layout.rows`, sorted ascending. */
  copies: BarPlaces;
  /** Matched home row index in `layout.rows`, or `undefined` when fallback was used. */
  home: number | undefined;
  /** Current given row indices in `rows.rows` for this shown row. */
  givenRows: readonly number[];
};

function hasSortedNumber(sorted: readonly number[], value: number): boolean {
  let low = 0, high = sorted.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const at = itemAt(sorted, mid);
    if (at < value) low = mid + 1;
    else if (at > value) high = mid;
    else return true;
  }
  return false;
}

function resolveCopies(layout: TimelineLayout, barId: string, hint?: TimelineBar): BarPlaces | undefined {
  if (hint) {
    const placed = layout.chunks.find(part => part.chunk === hint.chunk);
    if (placed && hint.bar >= 0 && hint.bar < placed.chunk.start.length
      && !placed.elsewhere.has(hint.bar) && placed.chunk.barId(hint.bar) === barId) {
      return { chunk: placed.chunk, bar: hint.bar, rows: placedRows(placed.placement, hint.bar, layout.rows.length) };
    }
  }
  return placesOf(layout, barId);
}

/**
 * Turns a stored bar identity into its present place in `layout`, using the row-ID index and fold mapping
 * without scanning all rows, group members or bars.
 */
export function resolveBarPlace(target: TimelineBarIdentity, input: ResolveBarPlaceInput): ResolvedBarPlace | null {
  if (target.revision !== input.revision) return null;
  const { layout, mode, fold, placements, rawRows } = input;
  const copies = resolveCopies(layout, target.barId, target.hint);
  if (!copies?.rows.length) return null;
  const byId = shownRowIndex(layout.rows);
  const direct = byId.get(target.rowId);
  let home: number | undefined;
  if (mode === 'exact') {
    if (direct === undefined || !hasSortedNumber(copies.rows, direct)) return null;
    if (layout.rows[direct]?.id !== target.rowId) {
      // Between frames, a child row that just folded is still drawn on screen until the next frame paints.
      // Confirm the bar still has a copy on that exact raw row before describing it.
      if (!layout.rows[direct]?.heading?.folded || !rawRows || !placements) return null;
      const rawRow = rawRowIndex(rawRows).get(target.rowId);
      if (rawRow === undefined) return null;
      const rawPlaced = placedRows(placements.get(copies.chunk.key), copies.bar, rawRows.length);
      if (!hasSortedNumber(rawPlaced, rawRow)) return null;
      const rawShown = rawRows[rawRow];
      if (!rawShown) return null;
      return { chunk: copies.chunk, bar: copies.bar, row: direct, shownRow: rawShown, copies, home: direct, givenRows: [rawRow] };
    }
    home = direct;
  } else if (direct !== undefined && hasSortedNumber(copies.rows, direct)) {
    home = direct;
  } else if (target.headingGroupId !== undefined) {
    for (const row of copies.rows) {
      if (layout.rows[row]?.group === target.headingGroupId) { home = row; break; }
    }
  }
  const row = home ?? (input.fallbackRow ? input.fallbackRow(copies) : itemAt(copies.rows, 0));
  const shownRow = layout.rows[row];
  if (!shownRow) return null;
  const givenRows = !fold
    ? [row]
    : shownRow.heading
      ? (placements && rawRows
          ? placedRows(placements.get(copies.chunk.key), copies.bar, rawRows.length).filter(r => fold.shownOf[r] === row)
          : [])
      : [itemAt(fold.givenOf, row)];
  return { chunk: copies.chunk, bar: copies.bar, row, shownRow, copies, home, givenRows };
}

/** What a byte of the picture can tell apart beside «empty». A higher number is taken for the last one, in the picture as in every text. */
export const MOST_COLORS = 255;
/** The palette number of a bar: 0 while its chunk has no colours. */
export function colorAt(paint: TimelinePaint, chunk: TimelineChunk, bar: number): number {
  const colors = paint.colorOf.get(chunk.key);
  return colors ? Math.min(MOST_COLORS - 1, itemAt(colors, bar)) : 0;
}
