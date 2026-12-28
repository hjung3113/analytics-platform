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
  /** Per-pixel winning rank matching `pixels`; zero on single-colour rows. */
  scores: Int32Array;
  /** What the lines were made from, and room for the next frame. */
  layout: TimelineLayout; paint: TimelinePaint; frame: StripFrame; spare: Uint8Array | null; spareScores: Int32Array | null;
  /** Whether it has all rows in sight: a strip stopped before that goes on when it is handed back as `past`. */
  whole: boolean;
};

/** Quantises real cover to 22 bits; covers within one step (under a millionth of a pixel) count as equal. */
const COVER_MAX = 0x3FFFFF;
const FULL_COVER = COVER_MAX << 8;
const EMPHASIS_BASE = 0x40000000;
const emphasisCache = new WeakMap<TimelinePaint['palette'], Uint8Array>();
const singleColorCache = new WeakMap<TimelinePaint, WeakMap<TimelineLayout, Uint8Array>>();

function emphasisOf(paint: TimelinePaint): Uint8Array {
  let flags = emphasisCache.get(paint.palette);
  if (!flags) {
    flags = new Uint8Array(MOST_COLORS + 1);
    for (let i = 0, last = Math.min(MOST_COLORS, paint.palette.length); i < last; i++) if (paint.palette[i]?.emphasis) flags[i + 1] = 1;
    emphasisCache.set(paint.palette, flags);
  }
  return flags;
}

/** Rank of a bar in device px `px`: empty (0) < least-width only < real cover (more cover, then higher palette) < emphasis (higher palette). */
function pixelScore(value: number, emphasis: boolean, sPx: number, ePx: number, px: number): number {
  if (emphasis) return EMPHASIS_BASE | value;
  const cover = Math.min(ePx, px + 1) - Math.max(sPx, px);
  return cover > 0 ? (Math.max(1, Math.round(cover * COVER_MAX)) << 8) | value : value;
}

function isSingleColorRow(layout: TimelineLayout, paint: TimelinePaint, colors: (Uint8Array | undefined)[], bars: RowBars, row: number): boolean {
  let byLayout = singleColorCache.get(paint); if (!byLayout) singleColorCache.set(paint, byLayout = new WeakMap());
  let flags = byLayout.get(layout); if (!flags) byLayout.set(layout, flags = new Uint8Array(layout.rows.length));
  const cached = flags[row]; if (cached) return cached === 1;
  const { count, chunk: chunks, bar: numbers } = bars;
  let first = -1, color: Uint8Array | undefined, chunkOfColor = -1;
  for (let i = 0; i < count; i++) {
    const chunk = chunks[i] ?? 0; if (chunk !== chunkOfColor) { color = colors[chunk]; chunkOfColor = chunk; }
    const v = Math.min(MOST_COLORS - 1, color ? color[numbers[i] ?? 0] ?? 0 : 0);
    if (first < 0) first = v; else if (v !== first) { flags[row] = 2; return false; }
  }
  flags[row] = 1; return true;
}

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

/** Top and height of a row's painted area in device px. */
function rowBox({ rowHeight, scroll, dpr }: StripFrame, row: number) {
  const inset = Math.round(timelineRowInset(rowHeight) * dpr);
  const top = Math.round((row * rowHeight - scroll) * dpr) + inset;
  return { top, height: Math.max(1, Math.round(((row + 1) * rowHeight - scroll) * dpr) - inset - top) };
}
/** Where a row, or line `line` of its `lines`, stands in device px. */
function lineBox(frame: StripFrame, row: number, line: number, lines: number) {
  const { top, height } = rowBox(frame, row);
  if (lines === 1) return { top, height };
  const from = Math.round(height * line / lines), to = Math.round(height * (line + 1) / lines);
  return { top: top + from, height: Math.max(1, to - from - (line + 1 < lines ? 1 : 0)) };
}
/** The row whose painted box covers device y `py`, using the same rounding as `lineBox`. */
function rowAt(frame: StripFrame, count: number, y: number, py: number) {
  const guess = Math.floor((y + frame.scroll) / frame.rowHeight);
  for (let r = Math.max(0, guess - 1), last = Math.min(count - 1, guess + 1); r <= last; r++) {
    const { top, height } = rowBox(frame, r);
    if (py >= top && py < top + height) return r;
  }
  return -1;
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
/** One candidate per run of columns where the inputs to barAt are constant, ordered by distance to the preferred x. */
export function nearestBarColumns(layout: TimelineLayout, frame: StripFrame, row: number, first: number, last: number, x: number) {
  const cuts = new Set([first, last]);
  if (last - first > 8) {
    const bars = rowBars(layout, row), [viewFrom, viewTo] = frame.view;
    const width = Math.round(frame.width * frame.dpr), scale = width / (viewTo - viewFrom);
    const cut = (px: number) => { if (px > first && px < last) cuts.add(px); };
    let previousStart = -Infinity, previousEnd = -Infinity;
    for (let i = firstAt(bars, viewFrom); i < bars.count; i++) {
      const start = itemAt(bars.start, i), end = itemAt(bars.end, i);
      if (start > viewTo) break;
      if (end < viewFrom) continue;
      if (start === previousStart && end === previousEnd) continue;
      previousStart = start; previousEnd = end;
      const span = barSpan(frame, start, end); if (!span) continue;
      const { from, to } = span;
      const sPx = (start - viewFrom) * scale, ePx = (end - viewFrom) * scale;
      // Isolate partial coverage, and split wherever the rounded span lights or stops lighting the column.
      cut(from); cut(to); cut(Math.floor(sPx)); cut(Math.ceil(sPx)); cut(Math.floor(ePx)); cut(Math.ceil(ePx));
      if (cuts.size > last - first) break;
    }
  } else {
    for (let px = first + 1; px < last; px++) cuts.add(px);
  }
  const edges = [...cuts].sort((a, b) => a - b);
  const nearest = Math.ceil(x * frame.dpr - 1);
  const samples = edges.slice(1).map((end, i) => Math.max(itemAt(edges, i), Math.min(end - 1, nearest)));
  return samples.sort((a, b) => Math.abs(a + 0.5 - x * frame.dpr) - Math.abs(b + 0.5 - x * frame.dpr));
}
const visibleRows = ({ scroll, height, rowHeight }: StripFrame, count: number) => ({ first: Math.max(0, Math.floor(scroll / rowHeight)), last: Math.min(count, Math.ceil((scroll + height) / rowHeight)) });
/** The colours of each chunk of the layout, looked up once and not per bar. */
const colorsOf = (layout: TimelineLayout, paint: TimelinePaint) => layout.chunks.map(({ chunk }) => paint.colorOf.get(chunk.key));

/**
 * One line of pixels per visible row, and more for a row where bars overlap and there is height for it. A frame visits each visible bar
 * once, after indexing any new row. In one pixel, emphasis wins, else the bar covering more of the pixel,
 * else least-width only; ties within each go to the higher palette number (ADR-0145). After a scroll the rows that were in `past` are
 * copied from it; `past` is used up by this. `enough` is asked after each new row and may stop it there.
 */
export function drawStrip(layout: TimelineLayout, paint: TimelinePaint, frame: StripFrame, past?: Strip, enough?: () => boolean): Strip {
  const width = Math.round(frame.width * frame.dpr), lines: StripLine[] = [], colors = colorsOf(layout, paint), emphasis = emphasisOf(paint);
  const { first, last } = visibleRows(frame, layout.rows.length), room = (last - first) * width;
  const spare = past?.spare; let pixels = spare && spare.length >= room ? spare : new Uint8Array(room);
  const spareScores = past?.spareScores; let scores = spareScores && spareScores.length >= room ? spareScores : new Int32Array(room);
  const same = past && past.layout === layout && past.paint === paint && past.width === width && past.frame.dpr === frame.dpr && past.frame.rowHeight === frame.rowHeight
    && past.frame.view[0] === frame.view[0] && past.frame.view[1] === frame.view[1] ? past : null;
  let copied = 0;
  const add = (row: number, line: number, count: number) => {
    const at = lines.length * width;
    if (at + width > pixels.length) {
      const size = Math.max(at + width, pixels.length * 2);
      const more = new Uint8Array(size); more.set(pixels); pixels = more;
      const moreScores = new Int32Array(size); moreScores.set(scores); scores = moreScores;
    }
    pixels.fill(0, at, at + width); scores.fill(0, at, at + width); lines.push({ row, line, count, ...lineBox(frame, row, line, count) });
    return at;
  };
  // The whole time over all rows walks every bar of the query, so this loop reads the arrays bare and does what `barSpan` does in place.
  const [viewFrom, viewTo] = frame.view, { dpr } = frame, scale = width / (viewTo - viewFrom), least = Math.round(1.5 * dpr), edge = width - least;
  let row = first;
  for (let stop = false; row < last && !stop; row++) {
    if (same) {
      while (copied < same.lines.length && itemAt(same.lines, copied).row < row) copied++;
      if (same.lines[copied]?.row === row) {
        for (; same.lines[copied]?.row === row; copied++) {
          const { line, count } = itemAt(same.lines, copied), at = add(row, line, count);
          pixels.set(same.pixels.subarray(copied * width, (copied + 1) * width), at);
          scores.set(same.scores.subarray(copied * width, (copied + 1) * width), at);
        }
        continue;
      }
    }
    const bars = rowBars(layout, row), whole = add(row, 0, 1), splits = frame.rowHeight >= 2 * LEAST_LINE; let split: Map<number, number> | null = null;
    const { count, start: starts, end: ends, chunk: chunks, bar: numbers, lines: shares } = bars;
    const singleColor = isSingleColorRow(layout, paint, colors, bars, row);
    let color: Uint8Array | undefined, chunkOfColor = -1;
    // The px the bar before this one covered on the whole row, and its uniform score/value: a bar inside them that cannot beat it changes nothing.
    let lastFrom = 0, lastTo = 0, lastTop = 0;
    for (let i = firstAt(bars, viewFrom); i < count; i++) {
      const start = starts[i] ?? 0; if (start > viewTo) break;
      const end = ends[i] ?? 0; if (end < viewFrom) continue;
      const chunk = chunks[i] ?? 0; if (chunk !== chunkOfColor) { color = colors[chunk]; chunkOfColor = chunk; }
      const value = Math.min(MOST_COLORS - 1, color ? color[numbers[i] ?? 0] ?? 0 : 0) + 1;
      const sPx = (start - viewFrom) * scale, ePx = (end - viewFrom) * scale;
      const at = Math.round(sPx), length = Math.round(ePx) - at, from = at < edge ? at : edge;
      const to = Math.min(width, Math.max(least, Math.ceil(from + Math.max(least, length - pieceGapTrim(length / dpr) * dpr)))), left = Math.max(0, from);
      let line = whole;
      const isLineSplit = splits && isSplit(frame.rowHeight, shares[i] ?? 1);
      if (isLineSplit) {
        const share = shares[i] ?? 1, key = share * 256 + itemAt(bars.line, i); split ??= new Map();
        line = split.get(key) ?? add(row, itemAt(bars.line, i), share); split.set(key, line);
      }
      if (singleColor) {
        if (!isLineSplit) {
          if (value <= lastTop && left >= lastFrom && to <= lastTo) continue;
          lastFrom = left; lastTo = to; lastTop = value;
        }
        for (let x = line + left, endX = line + to; x < endX; x++) if ((pixels[x] ?? 0) < value) pixels[x] = value;
        continue;
      }
      if (emphasis[value]) {
        const score = EMPHASIS_BASE | value;
        if (!isLineSplit) {
          if (score <= lastTop && left >= lastFrom && to <= lastTo) continue;
          lastFrom = left; lastTo = to; lastTop = score;
        }
        for (let x = line + left, endX = line + to; x < endX; x++) if (score > (scores[x] ?? 0)) { scores[x] = score; pixels[x] = value; }
        continue;
      }
      if (ePx > sPx) {
        if (left > 0 && sPx < left) {
          const s = pixelScore(value, false, sPx, ePx, left - 1), x = line + left - 1;
          if (s > (scores[x] ?? 0)) { scores[x] = s; if (pixels[x]) pixels[x] = value; }
        }
        if (ePx > to) for (let px = to, coverTo = Math.min(width, Math.ceil(ePx)); px < coverTo; px++) {
          const s = pixelScore(value, false, sPx, ePx, px), x = line + px;
          if (s > (scores[x] ?? 0)) { scores[x] = s; if (pixels[x]) pixels[x] = value; }
        }
      }
      const fullFrom = Math.max(left, Math.ceil(sPx)), fullTo = Math.min(to, Math.floor(ePx));
      if (fullFrom < fullTo) {
        const full = FULL_COVER | value;
        for (let px = left; px < fullFrom; px++) {
          const s = pixelScore(value, false, sPx, ePx, px), x = line + px;
          if (s > (scores[x] ?? 0)) { scores[x] = s; pixels[x] = value; } else if (!pixels[x]) pixels[x] = (scores[x] ?? 0) & 0xFF;
        }
        for (let x = line + fullFrom, endX = line + fullTo; x < endX; x++) {
          if (full > (scores[x] ?? 0)) { scores[x] = full; pixels[x] = value; } else if (!pixels[x]) pixels[x] = (scores[x] ?? 0) & 0xFF;
        }
        for (let px = fullTo; px < to; px++) {
          const s = pixelScore(value, false, sPx, ePx, px), x = line + px;
          if (s > (scores[x] ?? 0)) { scores[x] = s; pixels[x] = value; } else if (!pixels[x]) pixels[x] = (scores[x] ?? 0) & 0xFF;
        }
      } else {
        for (let px = left; px < to; px++) {
          const x = line + px;
          const s = px >= ePx ? value : pixelScore(value, false, sPx, ePx, px);
          if (s > (scores[x] ?? 0)) { scores[x] = s; pixels[x] = value; } else if (!pixels[x]) pixels[x] = (scores[x] ?? 0) & 0xFF;
        }
      }
    }
    stop = enough?.() === true;
  }
  return { width, lines, pixels, scores, layout, paint, frame, spare: past?.pixels ?? null, spareScores: past?.scores ?? null, whole: row >= last };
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
/** The bar drawn at a place of the plot (CSS px). A pixel between rows belongs to no bar. Where several share the pixel, the highest rank wins, then the later bar. */
export function barAt(layout: TimelineLayout, paint: TimelinePaint, frame: StripFrame, x: number, y: number): BarPlace | null {
  const width = Math.round(frame.width * frame.dpr), px = Math.floor(x * frame.dpr), py = y * frame.dpr;
  const row = rowAt(frame, layout.rows.length, y, py);
  if (row < 0 || x < 0 || x > frame.width || px < 0 || px >= width) return null;
  const bars = rowBars(layout, row), colors = colorsOf(layout, paint), emphasis = emphasisOf(paint);
  const [viewFrom, viewTo] = frame.view, perPx = (viewTo - viewFrom) / width, scale = width / (viewTo - viewFrom);
  const splits = frame.rowHeight >= 2 * LEAST_LINE;
  // Include bars moved in by the minimum width and bars that only cover part of this column.
  const reach = Math.round(1.5 * frame.dpr) + 1;
  const first = firstAt(bars, viewFrom + Math.max(0, px - reach) * perPx);
  const lastStart = px + reach >= width ? viewTo : viewFrom + (px + reach) * perPx;
  let after = bars.count;
  for (let low = first; low < after;) {
    const middle = (low + after) >>> 1;
    if (itemAt(bars.start, middle) <= lastStart) low = middle + 1;
    else after = middle;
  }
  const strongestEmphasis = emphasis.lastIndexOf(1);
  type Hit = { lit: boolean; top: number; order: number; found: BarPlace | null };
  const wholeHit: Hit = { lit: false, top: 0, order: -1, found: null };
  let byLine: Map<number, Hit> | null = null;
  for (let i = after - 1; i >= first; i--) {
    const start = itemAt(bars.start, i), end = itemAt(bars.end, i);
    const span = barSpan(frame, start, end); if (!span) continue;
    const sPx = (start - viewFrom) * scale, ePx = (end - viewFrom) * scale;
    const inSpan = px >= span.from && px < span.to;
    const chunk = itemAt(bars.chunk, i), bar = itemAt(bars.bar, i), value = (colors[chunk] ? Math.min(MOST_COLORS - 1, itemAt(colors[chunk], bar)) : 0) + 1;
    const isEmphasis = emphasis[value] === 1;
    if (!inSpan && (isEmphasis || !(ePx > sPx && px >= Math.floor(sPx) && px < Math.ceil(ePx)))) continue;
    const count = itemAt(bars.lines, i), isLineSplit = splits && isSplit(frame.rowHeight, count);
    let hit = wholeHit;
    if (isLineSplit) {
      const lineNo = itemAt(bars.line, i), box = lineBox(frame, row, lineNo, count);
      if (py < box.top || py >= box.top + box.height) continue;
      const key = count * 256 + lineNo; byLine ??= new Map();
      hit = byLine.get(key) ?? { lit: false, top: 0, order: -1, found: null }; byLine.set(key, hit);
    }
    if (inSpan) hit.lit = true;
    // This emphasis lights its own line and nothing earlier can beat it or win a tie.
    if (isEmphasis && value === strongestEmphasis) return { chunk: itemAt(layout.chunks, chunk).chunk, bar, row };
    const score = pixelScore(value, isEmphasis, sPx, ePx, px);
    if (score > hit.top) { hit.top = score; hit.order = i; hit.found = { chunk: itemAt(layout.chunks, chunk).chunk, bar, row }; }
  }
  let found = wholeHit.lit ? wholeHit.found : null, top = wholeHit.lit ? wholeHit.top : 0, order = wholeHit.lit ? wholeHit.order : -1;
  if (byLine) for (const hit of byLine.values()) if (hit.lit && (hit.top > top || (hit.top === top && hit.order > order))) { top = hit.top; order = hit.order; found = hit.found; }
  return found;
}

/** The box of a bar in one of its rows, in CSS px of the plot; null when it is out of sight. */
export function barBox(layout: TimelineLayout, frame: StripFrame, place: BarPlace) {
  const { chunk, bar, row } = place;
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
