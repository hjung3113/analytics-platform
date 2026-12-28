import { itemAt } from '../../itemAt';
import { pieceGapTrim, timelineRowInset } from '../chartMarks';
import { MOST_COLORS, type TimelineLayout } from './timelineLayout';
import type { TimelineChunk, TimelinePaint } from '../timelineTypes';

/** Rows go down to this height, and an overlapped bar gets a line of its own while the line is at least this high. */
export const LEAST_LINE = 4;

/** The bars of one row over all chunks, in start order, with the line each one takes where bars overlap. */
export type RowBars = {
  count: number; start: Float64Array; end: Float64Array;
  /** The latest end among a bar and the ones before it: where a search by time begins. */
  latest: Float64Array;
  chunk: Uint32Array; bar: Uint32Array;
  /** A bar that meets others takes line `line` of `lines`; one that stands alone has 1 line. */
  line: Uint8Array; lines: Uint8Array;
};
export type StripFrame = { view: readonly [number, number]; /** Width and height of the plot, scroll and row height in CSS px. */ width: number; height: number; scroll: number; rowHeight: number; dpr: number };
/** One line of pixels and the place it is stretched to, in device px. */
export type StripLine = { row: number; /** The part of the row it is, of `count`. */ line: number; count: number; top: number; height: number };
export type Strip = {
  width: number; lines: StripLine[];
  /** `lines.length` lines of `width`: 0 is empty, else the palette number plus one. */
  pixels: Uint8Array;
  /** What the lines were made from, and room for the next frame. */
  layout: TimelineLayout; paint: TimelinePaint; frame: StripFrame; spare: Uint8Array | null;
  /** Whether it has all rows in sight: a strip stopped before that goes on when it is handed back as `past`. */
  whole: boolean;
};

const rowsOf = new WeakMap<TimelineLayout, (RowBars | undefined)[]>();

// Keep short queues flat. In wider ones, each parent holds the earliest end in its range of lines.
// Searching the left range first finds the lowest free line even if a carried bar starts earlier.
const FLAT_LINES = 8;
function indexEnds(ends: number[]) {
  const base = 2 ** Math.ceil(Math.log2(ends.length));
  const queue = new Float64Array(base * 2).fill(Infinity);
  queue.set(ends, base);
  for (let node = base - 1; node > 0; node--) {
    queue[node] = Math.min(itemAt(queue, node * 2), itemAt(queue, node * 2 + 1));
  }
  return queue;
}

function firstFree(queue: Float64Array, from: number, nextLine: number) {
  if (itemAt(queue, 1) > from) return nextLine;
  const base = queue.length / 2;
  let node = 1;
  while (node < base) {
    node *= 2;
    if (itemAt(queue, node) > from) node++;
  }
  return node - base;
}

function setEnd(queue: Float64Array, line: number, to: number) {
  let node = queue.length / 2 + line;
  queue[node] = to;
  while (node > 1) {
    node >>>= 1;
    const earliest = Math.min(itemAt(queue, node * 2), itemAt(queue, node * 2 + 1));
    if (itemAt(queue, node) === earliest) break;
    queue[node] = earliest;
  }
}

/** Gives each bar the first free line in its overlap group in amortized logarithmic time. */
function takeLines(bars: RowBars) {
  const { count, start, end, line, lines } = bars; const free: number[] = [];
  let queue: Float64Array | undefined;
  let first = 0; let until = -Infinity;
  const close = (last: number) => { lines.fill(Math.min(255, Math.max(1, free.length)), first, last); };
  for (let i = 0; i < count; i++) {
    const from = start[i] ?? 0, to = end[i] ?? 0;
    if (from >= until) { close(i); first = i; free.length = 0; queue = undefined; }
    let at = 0;
    if (queue) {
      at = firstFree(queue, from, free.length);
      free[at] = to;
      if (free.length <= queue.length / 2) setEnd(queue, at, to);
      else queue = indexEnds(free);
    } else {
      while (at < free.length && itemAt(free, at) > from) at++;
      free[at] = to;
      if (at === FLAT_LINES) queue = indexEnds(free);
    }
    line[i] = Math.min(254, at);
    if (to > until) until = to;
  }
  close(count);
}

/** Built for a row when it is first drawn or asked about, and kept as long as the layout. */
export function rowBars(layout: TimelineLayout, row: number): RowBars {
  let rows = rowsOf.get(layout); if (!rows) rowsOf.set(layout, rows = []);
  const kept = rows[row]; if (kept) return kept;
  // Made while the rows scroll into sight, so in one pass over arrays of the full size.
  let room = 0; for (const { index } of layout.chunks) room += itemAt(index.from, row + 1) - itemAt(index.from, row);
  const start = new Float64Array(room), end = new Float64Array(room), latest = new Float64Array(room), chunk = new Uint32Array(room), bar = new Uint32Array(room);
  let count = 0, max = -Infinity;
  for (const [number, { chunk: part, index, elsewhere }] of layout.chunks.entries()) {
    const { carried, start: starts, end: ends } = part;
    for (let i = itemAt(index.from, row), last = itemAt(index.from, row + 1); i < last; i++) {
      const at = index.bar[i] ?? 0; if (at < carried && elsewhere.has(at)) continue;
      const until = ends[at] ?? 0; if (until > max) max = until;
      start[count] = starts[at] ?? 0; end[count] = until; latest[count] = max; chunk[count] = number; bar[count++] = at;
    }
  }
  const bars: RowBars = { count, start, end, latest, chunk, bar, line: new Uint8Array(count), lines: new Uint8Array(count) };
  takeLines(bars);
  return rows[row] = bars;
}
/** The first bar of a row that can still run at `time`. */
export function firstAt({ count, latest }: RowBars, time: number) {
  let low = 0; for (let high = count; low < high;) { const middle = (low + high) >>> 1; if (itemAt(latest, middle) < time) low = middle + 1; else high = middle; }
  return low;
}

/** Where a row, or line `line` of its `lines`, stands in device px. */
function lineBox({ rowHeight, scroll, dpr }: StripFrame, row: number, line: number, lines: number) {
  const inset = Math.round(timelineRowInset(rowHeight) * dpr);
  const top = Math.round((row * rowHeight - scroll) * dpr) + inset, height = Math.max(1, Math.round(((row + 1) * rowHeight - scroll) * dpr) - inset - top);
  if (lines === 1) return { top, height };
  const from = Math.round(height * line / lines), to = Math.round(height * (line + 1) / lines);
  return { top: top + from, height: Math.max(1, to - from - (line + 1 < lines ? 1 : 0)) };
}
export const isSplit = (rowHeight: number, lines: number) => lines > 1 && rowHeight / lines >= LEAST_LINE;

/**
 * The device px a bar covers inside the plot; `to` is not included. At either edge a touching bar keeps the least width of a mark.
 * One wide enough ends a px early so that the next is seen to begin.
 */
export function barSpan({ view, width, dpr }: StripFrame, start: number, end: number) {
  if (start > view[1] || end < view[0]) return null;
  const plot = Math.round(width * dpr), scale = plot / (view[1] - view[0]), least = Math.round(1.5 * dpr), at = Math.round((start - view[0]) * scale), length = Math.round((end - view[0]) * scale) - at;
  const left = Math.min(at, plot - least);
  const right = left + Math.max(least, length - pieceGapTrim(length / dpr) * dpr);
  // The drawing loop visits integer columns below the bound, including the column before a fractional end.
  return { from: Math.max(0, left), to: Math.min(plot, Math.max(least, Math.ceil(right))) };
}
/** Enough of the bar is in view to leave the time alone on a move. */
export function enoughInView(start: number, end: number, [from, to]: readonly [number, number]) {
  return Math.min(end, to) - Math.max(start, from) >= Math.min(end - start, (to - from) / 50);
}
const visibleRows = ({ scroll, height, rowHeight }: StripFrame, count: number) => ({ first: Math.max(0, Math.floor(scroll / rowHeight)), last: Math.min(count, Math.ceil((scroll + height) / rowHeight)) });
/** The colours of each chunk of the layout, looked up once and not per bar. */
const colorsOf = (layout: TimelineLayout, paint: TimelinePaint) => layout.chunks.map(({ chunk }) => paint.colorOf.get(chunk.key));

/**
 * One line of pixels per visible row, and more for a row where bars overlap and there is height for it. A frame visits each visible bar
 * once, after indexing any new row. In one pixel the higher palette number wins (ADR-0145). After a scroll
 * the rows that were in `past` are copied from it; `past` is used up by this. `enough` is asked after each new row and may stop it there.
 */
export function drawStrip(layout: TimelineLayout, paint: TimelinePaint, frame: StripFrame, past?: Strip, enough?: () => boolean): Strip {
  const width = Math.round(frame.width * frame.dpr), lines: StripLine[] = [], colors = colorsOf(layout, paint);
  const { first, last } = visibleRows(frame, layout.rows.length);
  const spare = past?.spare; let pixels = spare && spare.length >= (last - first) * width ? spare : new Uint8Array((last - first) * width);
  const same = past && past.layout === layout && past.paint === paint && past.width === width && past.frame.dpr === frame.dpr && past.frame.rowHeight === frame.rowHeight
    && past.frame.view[0] === frame.view[0] && past.frame.view[1] === frame.view[1] ? past : null;
  let copied = 0;
  const add = (row: number, line: number, count: number) => {
    const at = lines.length * width;
    if (at + width > pixels.length) { const more = new Uint8Array(Math.max(at + width, pixels.length * 2)); more.set(pixels); pixels = more; }
    pixels.fill(0, at, at + width); lines.push({ row, line, count, ...lineBox(frame, row, line, count) });
    return at;
  };
  // The whole time over all rows walks every bar of the query, so this loop reads the arrays bare and does what `barSpan` does in place.
  const [viewFrom, viewTo] = frame.view, { dpr } = frame, scale = width / (viewTo - viewFrom), least = Math.round(1.5 * dpr), edge = width - least;
  let row = first;
  for (let stop = false; row < last && !stop; row++) {
    if (same) {
      while (copied < same.lines.length && itemAt(same.lines, copied).row < row) copied++;
      if (same.lines[copied]?.row === row) {
        for (; same.lines[copied]?.row === row; copied++) { const { line, count } = itemAt(same.lines, copied), at = add(row, line, count); pixels.set(same.pixels.subarray(copied * width, (copied + 1) * width), at); }
        continue;
      }
    }
    const bars = rowBars(layout, row), whole = add(row, 0, 1), splits = frame.rowHeight >= 2 * LEAST_LINE; let split: Map<number, number> | null = null;
    const { count, start: starts, end: ends, chunk: chunks, bar: numbers, lines: shares } = bars;
    let color: Uint8Array | undefined, chunkOfColor = -1;
    // The px the bar before this one covered on the whole row, and its value: another bar inside them that is not above it changes nothing.
    let lastFrom = 0, lastTo = 0, lastValue = 0;
    for (let i = firstAt(bars, viewFrom); i < count; i++) {
      const start = starts[i] ?? 0; if (start > viewTo) break;
      const end = ends[i] ?? 0; if (end < viewFrom) continue;
      const chunk = chunks[i] ?? 0; if (chunk !== chunkOfColor) { color = colors[chunk]; chunkOfColor = chunk; }
      const value = Math.min(MOST_COLORS - 1, color ? color[numbers[i] ?? 0] ?? 0 : 0) + 1;
      const at = Math.round((start - viewFrom) * scale), length = Math.round((end - viewFrom) * scale) - at, from = at < edge ? at : edge;
      const to = Math.min(width, Math.max(least, from + (length <= least ? least : Math.max(least, length - pieceGapTrim(length / dpr) * dpr)))), left = Math.max(0, from);
      let line = whole;
      if (splits && isSplit(frame.rowHeight, shares[i] ?? 1)) {
        const share = shares[i] ?? 1, key = share * 256 + itemAt(bars.line, i); split ??= new Map();
        line = split.get(key) ?? add(row, itemAt(bars.line, i), share); split.set(key, line);
      } else {
        if (value <= lastValue && left >= lastFrom && to <= lastTo) continue;
        lastFrom = left; lastTo = to; lastValue = value;
      }
      for (let x = line + left, stop = line + to; x < stop; x++) if ((pixels[x] ?? 0) < value) pixels[x] = value;
    }
    stop = enough?.() === true;
  }
  return { width, lines, pixels, layout, paint, frame, spare: past?.pixels ?? null, whole: row >= last };
}

/** A stretch of a row with the same picture from top to bottom, in device px, and the lines of the strip that show in it. */
export type Band = { top: number; height: number; lines: number[] };
/** Parts each row where one of its lines begins or ends. Groups with another number of overlapping bars have lines of other heights, which cross. */
export function bandsOf(lines: readonly StripLine[]): Band[] {
  const bands: Band[] = [];
  for (let first = 0, next = 0; first < lines.length; first = next) {
    const { row, top, height } = itemAt(lines, first); next = first + 1;
    if (lines[next]?.row !== row) { bands.push({ top, height, lines: [first] }); continue; }
    const edges = new Set([top, top + height]);
    for (; lines[next]?.row === row; next++) { const line = itemAt(lines, next); edges.add(line.top).add(line.top + line.height); }
    const at = [...edges].sort((a, b) => a - b);
    for (let i = 0; i + 1 < at.length; i++) {
      const from = itemAt(at, i), to = itemAt(at, i + 1), shown: number[] = [];
      for (let j = first; j < next; j++) { const line = itemAt(lines, j); if (line.top <= from && line.top + line.height >= to) shown.push(j); }
      bands.push({ top: from, height: to - from, lines: shown });
    }
  }
  return bands;
}

export type BarPlace = { chunk: TimelineChunk; bar: number; row: number };
/** The bar drawn at a place of the plot (CSS px), with the padding between rows counted as part of its row: where several share the pixel, the one whose colour is on top, then the later one. */
export function barAt(layout: TimelineLayout, paint: TimelinePaint, frame: StripFrame, x: number, y: number): BarPlace | null {
  const row = Math.floor((y + frame.scroll) / frame.rowHeight); if (row < 0 || row >= layout.rows.length || x < 0 || x > frame.width) return null;
  const bars = rowBars(layout, row), colors = colorsOf(layout, paint), px = Math.floor(x * frame.dpr), py = y * frame.dpr;
  const [viewFrom, viewTo] = frame.view, perPx = (viewTo - viewFrom) / frame.width, time = viewFrom + x * perPx, reach = 3 * perPx;
  let found: BarPlace | null = null; let top = -1;
  for (let i = firstAt(bars, time - reach); i < bars.count; i++) {
    const start = itemAt(bars.start, i), end = itemAt(bars.end, i); if (start > time + reach || start > viewTo) break;
    const span = barSpan(frame, start, end); if (!span || px < span.from || px >= span.to) continue;
    const count = itemAt(bars.lines, i);
    if (isSplit(frame.rowHeight, count)) { const box = lineBox(frame, row, itemAt(bars.line, i), count); if (py < box.top || py >= box.top + box.height) continue; }
    const chunk = itemAt(bars.chunk, i), bar = itemAt(bars.bar, i), color = colors[chunk] ? Math.min(MOST_COLORS - 1, itemAt(colors[chunk], bar)) : 0;
    if (color >= top) { top = color; found = { chunk: itemAt(layout.chunks, chunk).chunk, bar, row }; }
  }
  return found;
}

/** The box of a bar in one of its rows, in CSS px of the plot; null when it is out of sight. */
export function barBox(layout: TimelineLayout, frame: StripFrame, { chunk, bar, row }: BarPlace) {
  const { dpr } = frame, start = itemAt(chunk.start, bar), end = itemAt(chunk.end, bar);
  const span = barSpan(frame, start, end); if (!span) return null;
  const bars = rowBars(layout, row); let line = 0; let lines = 1;
  for (let i = firstAt(bars, start); i < bars.count && itemAt(bars.start, i) <= start; i++) {
    if (itemAt(bars.bar, i) === bar && itemAt(layout.chunks, itemAt(bars.chunk, i)).chunk === chunk) { line = itemAt(bars.line, i); lines = itemAt(bars.lines, i); break; }
  }
  const box = isSplit(frame.rowHeight, lines) ? lineBox(frame, row, line, lines) : lineBox(frame, row, 0, 1);
  if (box.top + box.height <= 0 || box.top >= frame.height * dpr) return null;
  const { from, to } = span;
  return { x: from / dpr, y: box.top / dpr, width: (to - from) / dpr, height: box.height / dpr };
}
