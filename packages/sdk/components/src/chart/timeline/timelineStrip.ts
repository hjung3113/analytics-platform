import { itemAt } from '../../itemAt';
import { CHART_MARKS, pieceGapTrim, timelineRowInset } from '../chartMarks';
import { MOST_COLORS, type TimelineLayout } from './timelineLayout';
import type { TimelineChunk, TimelinePaint } from '../timelineTypes';

export type RowStretch = { from: number; to: number; text: string };
export type RowStretches = ReadonlyMap<number, readonly RowStretch[]>;
export const stretchBandHeight = (rowHeight: number) => rowHeight >= 32 ? 14 : 0;

/** Rows go down to this height, and an overlapped bar gets a line of its own while the line is at least this high. */
export const LEAST_LINE = 4;

/** The bars of one row over all chunks, in start order, with the line each one takes where bars overlap. */
export type RowBars = {
  count: number; start: Float64Array; end: Float64Array;
  /** The latest end among a bar and the ones before it: where a search by time begins. */
  latest: Float64Array;
  chunk: Uint32Array; bar: Uint32Array; overlaps?: boolean; maxStart?: Float64Array;
  /** A bar that meets others takes line `line` of `lines`; one that stands alone has 1 line. */
  line: Uint8Array; lines: Uint8Array;
};
export type StripFrame = { view: readonly [number, number]; /** Device columns in the plot. */ columns: number; /** Height, scroll and row height in CSS px. */ height: number; scroll: number; rowHeight: number; dpr: number; rowStretches?: RowStretches; /** For a window, view is relative to this time. */ viewOrigin?: number };
/** One line of pixels and the place it is stretched to, in device px. */
export type StripLine = { row: number; /** The part of the row it is, of `count`. */ line: number; count: number; top: number; height: number };
export type Strip = {
  width: number; lines: StripLine[];
  /** `lines.length` lines of `width`: 0 is empty, else the palette number plus one. */
  pixels: Uint8Array;
  /** Per-pixel rank and its index in RowBars, including cover waiting for a pixel to light. */
  scores: Int32Array; owners: Uint32Array;
  bands: Band[];
  /** What the lines were made from, and room for the next frame. */
  layout: TimelineLayout; paint: TimelinePaint; frame: StripFrame; spare: Uint8Array | null; spareScores: Int32Array | null; spareOwners: Uint32Array | null;
  /** For a stretched moving strip, maps a screen device column to its source window frame and column. */
  sample?: (px: number) => { frame: StripFrame; px: number } | null;
  /** Whether it has all rows in sight: a strip stopped before that goes on when it is handed back as `past`. */
  whole: boolean;
};

/** The part of a strip that says what is painted, not by which bar. */
export type StripFills = Pick<Strip, 'width' | 'lines' | 'pixels' | 'frame'>;

/** Quantises real cover to 22 bits; covers within one step (under a millionth of a pixel) count as equal. */
const COVER_MAX = 0x3FFFFF;
const FULL_COVER = COVER_MAX << 8;
const EMPHASIS_BASE = 0x40000000;

function emphasisOf(paint: TimelinePaint): Uint8Array {
  const flags = new Uint8Array(MOST_COLORS + 1);
  for (let i = 0, last = Math.min(MOST_COLORS, paint.palette.length); i < last; i++) if (paint.palette[i]?.emphasis) flags[i + 1] = 1;
  return flags;
}

/** Rank of a bar in device px `px`: empty (0) < least-width only < real cover (more cover, then higher palette) < emphasis (higher palette). */
function pixelScore(value: number, sPx: number, ePx: number, px: number): number {
  const cover = Math.min(ePx, px + 1) - Math.max(sPx, px);
  return cover > 0 ? (Math.max(1, Math.round(cover * COVER_MAX)) << 8) | value : value;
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
    else bars.overlaps = true;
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
  let count = 0, max = -Infinity, ordered = true;
  for (const [number, { chunk: part, index, elsewhere }] of layout.chunks.entries()) {
    const { carried, start: starts, end: ends } = part;
    for (let i = itemAt(index.from, row), last = itemAt(index.from, row + 1); i < last; i++) {
      const at = index.bar[i] ?? 0; if (at < carried && elsewhere.has(at)) continue;
      const until = ends[at] ?? 0; if (until > max) max = until;
      const begin = starts[at] ?? 0;
      if (count > 0 && begin < (start[count - 1] ?? 0)) ordered = false;
      start[count] = begin; end[count] = until; latest[count] = max; chunk[count] = number; bar[count++] = at;
    }
  }
  const bars: RowBars = { count, start, end, latest, chunk, bar, line: new Uint8Array(count), lines: new Uint8Array(count) };
  // A carried bar can follow a gap in loaded chunks. Preserve the painter's first stopping point.
  if (!ordered) {
    let seen = -Infinity;
    bars.maxStart = start.subarray(0, count).map(value => seen = Math.max(seen, value));
  }
  takeLines(bars);
  return rows[row] = bars;
}
/** The first bar of a row that can still run at `time`. */
export function firstAt({ count, latest }: RowBars, time: number, origin = 0) {
  let low = 0; for (let high = count; low < high;) { const middle = (low + high) >>> 1; if (itemAt(latest, middle) - origin < time) low = middle + 1; else high = middle; }
  return low;
}

type RowGeometry = Pick<StripFrame, 'rowHeight' | 'scroll' | 'dpr' | 'rowStretches'>;
function stretchOf({ rowHeight, rowStretches }: RowGeometry, row: number) {
  return rowStretches?.has(row) ? stretchBandHeight(rowHeight) : 0;
}
const rowPitch = (frame: RowGeometry, row: number) => frame.rowHeight - stretchOf(frame, row);

/** Top and height of a row's painted area in device px. */
export function rowBox(frame: RowGeometry, row: number) {
  const { rowHeight, scroll, dpr } = frame, band = stretchOf(frame, row);
  const inset = Math.round(timelineRowInset(rowHeight) * dpr);
  // At eight device pixels a row can spare one pixel. The regular rounded
  // inset takes over at ten, adding only one more pixel at that step.
  const bottomInset = Math.max(inset, rowHeight * dpr >= 8 ? 1 : 0);
  const top = Math.round((row * rowHeight - scroll + band) * dpr) + inset;
  return { top, height: Math.max(1, Math.round(((row + 1) * rowHeight - scroll) * dpr) - bottomInset - top),
    pitch: rowHeight - band };
}
/** Where a row, or line `line` of its `lines`, stands in device px. */
export function lineBox(frame: StripFrame, row: number, line: number, lines: number) {
  const { top, height } = rowBox(frame, row);
  if (lines === 1) return { top, height };
  const from = Math.round(height * line / lines), to = Math.round(height * (line + 1) / lines);
  return { top: top + from, height: Math.max(1, to - from - (line + 1 < lines ? 1 : 0)) };
}
/** Split a group only while each line can keep its minimum height. */
export const isSplit = (rowHeight: number, lines: number) => lines > 1 && rowHeight / lines >= LEAST_LINE;

/** Device px for 1 ms. A place is always `(time - from) * scale`: another order of the same sum can fall in the column beside it. */
const scaleOf = ([from, to]: readonly [number, number], columns: number) => columns / (to - from);

/**
 * The device px a bar covers inside the plot; `to` is not included. At either edge a touching bar keeps the least width of a mark.
 * One wide enough ends a px early so that the next is seen to begin.
 */
export function barSpan({ view, columns: plot, dpr, viewOrigin = 0 }: StripFrame, start: number, end: number) {
  start -= viewOrigin; end -= viewOrigin;
  if (start > view[1] || end < view[0]) return null;
  const scale = scaleOf(view, plot), least = Math.round(1.5 * dpr);
  const at = Math.round((start - view[0]) * scale), length = Math.round((end - view[0]) * scale) - at;
  const left = Math.min(at, plot - least);
  const right = left + Math.max(least, length - pieceGapTrim(length / dpr) * dpr);
  // The drawing loop visits integer columns below the bound, including the column before a fractional end.
  return { from: Math.max(0, left), to: Math.min(plot, Math.max(least, Math.ceil(right))) };
}
/** Device columns, with an exclusive end. */
export type Columns = { from: number; to: number };
/**
 * The columns that can show one edge of a bar: from the column its time falls in to the one its outline is rounded to. `paintRow` may give
 * the bar any of them, and none beyond. `null` where the edge is out of view.
 */
export function edgeColumns(frame: StripFrame, start: number, end: number, edge: 'start' | 'end'): Columns | null {
  const { view: [from, to], columns, viewOrigin = 0 } = frame, time = (edge === 'start' ? start : end) - viewOrigin;
  const span = time < from || time > to ? null : barSpan(frame, start, end);
  if (!span) return null;
  const px = (time - from) * scaleOf(frame.view, columns);
  const own = edge === 'start' ? Math.floor(px) : Math.ceil(px) - 1, rounded = edge === 'start' ? span.from : span.to - 1;
  return { from: Math.max(0, Math.min(own, rounded)), to: Math.min(columns, Math.max(own, rounded) + 1) };
}
/** Enough of the bar is in view to leave the time alone on a move. */
export function enoughInView(start: number, end: number, [from, to]: readonly [number, number]) {
  return Math.min(end, to) - Math.max(start, from) >= Math.min(end - start, (to - from) / 50);
}
/** Row indices intersecting the plot, with an exclusive end. */
export const visibleRows = ({ scroll, height, rowHeight }: StripFrame, count: number) => ({ first: Math.max(0, Math.floor(scroll / rowHeight)), last: Math.min(count, Math.ceil((scroll + height) / rowHeight)) });
/** The colours of each chunk of the layout, looked up once and not per bar. */
const colorsOf = (layout: TimelineLayout, paint: TimelinePaint) => layout.chunks.map(({ chunk }) => paint.colorOf.get(chunk.key));

function afterAt({ count, start, maxStart }: RowBars, time: number, low: number, origin: number) {
  for (let high = count; low < high;) {
    const mid = (low + high) >>> 1;
    if (itemAt(maxStart ?? start, mid) - origin <= time) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Counts the bar loop turns, including the first bar beyond the view. */
export function rowWeight(bars: RowBars, [from, to]: StripFrame['view'], origin = 0) {
  const first = firstAt(bars, from, origin);
  const last = afterAt(bars, to, first, origin);
  return last - first + Number(last < bars.count);
}

/** Heights in the same class always split this row the same way. */
export function rowClass(bars: RowBars, frame: StripFrame, row: number) {
  return bars.overlaps ? Math.max(1, Math.floor(rowPitch(frame, row) / LEAST_LINE)) : 1;
}

function sameRaster(past: Strip, layout: TimelineLayout, paint: TimelinePaint, frame: StripFrame) {
  return past.layout === layout && past.paint === paint && past.width === frame.columns && past.frame.dpr === frame.dpr
    && past.frame.viewOrigin === frame.viewOrigin && past.frame.view[0] === frame.view[0] && past.frame.view[1] === frame.view[1];
}

/** Counts the new bar loop turns after reusing compatible rows from the previous strip. */
export function stripWeight(layout: TimelineLayout, paint: TimelinePaint, frame: StripFrame, past?: Strip, limit = Infinity) {
  const same = past && sameRaster(past, layout, paint, frame) ? past : undefined;
  const { first, last } = visibleRows(frame, layout.rows.length);
  let weight = 0, copied = 0;
  for (let row = first; row < last && weight <= limit; row++) {
    const bars = rowBars(layout, row);
    while (same && copied < same.lines.length && itemAt(same.lines, copied).row < row) copied++;
    if (same?.lines[copied]?.row === row && rowClass(bars, same.frame, row) === rowClass(bars, frame, row)) continue;
    weight += rowWeight(bars, frame.view, frame.viewOrigin);
  }
  return weight;
}

type Raster = ReturnType<typeof rasterOf>;
type Buffers = Pick<Strip, 'pixels' | 'scores' | 'owners'>;
function rasterOf(layout: TimelineLayout, paint: TimelinePaint, frame: StripFrame) {
  const { view, dpr, columns: width } = frame;
  const threshold = Math.round(CHART_MARKS.pieceGapMinSize * dpr);
  const gapAt = pieceGapTrim((threshold - 1) / dpr) ? threshold - 1 : threshold + (pieceGapTrim(threshold / dpr) ? 0 : 1);
  return { view, origin: frame.viewOrigin ?? 0, width, gapAt, gap: CHART_MARKS.pieceGap * dpr, least: Math.max(1, Math.round(1.5 * dpr)), colors: colorsOf(layout, paint), emphasis: emphasisOf(paint) };
}

function paintRow(bars: RowBars, row: number, rowHeight: number, raster: Raster, buffers: Buffers, add: (row: number, line: number, count: number) => number) {
  const { view: [viewFrom, viewTo], origin, width, gapAt, gap, least, colors, emphasis } = raster;
  const scale = scaleOf(raster.view, width), edge = width - least;
  const first = firstAt(bars, viewFrom, origin);
  const whole = add(row, 0, 1), splits = rowHeight >= 2 * LEAST_LINE; let split: Map<number, number> | null = null;
  let { pixels, scores, owners } = buffers;
  const { count, start: starts, end: ends, chunk: chunks, bar: numbers, lines: shares } = bars;
  let color: Uint8Array | undefined, chunkOfColor = -1;
  // The px the bar before this one covered on the whole row, and its uniform score/value: a bar inside them that cannot beat it changes nothing.
  let lastFrom = 0, lastTo = 0, lastTop = 0;
  let i = first;
  for (; i < count; i++) {
    const start = (starts[i] ?? 0) - origin; if (start > viewTo) break;
    const end = (ends[i] ?? 0) - origin; if (end < viewFrom) continue;
    const chunk = chunks[i] ?? 0; if (chunk !== chunkOfColor) { color = colors[chunk]; chunkOfColor = chunk; }
    const value = Math.min(MOST_COLORS - 1, color ? color[numbers[i] ?? 0] ?? 0 : 0) + 1;
    const sPx = (start - viewFrom) * scale, ePx = (end - viewFrom) * scale;
    const at = Math.round(sPx), length = Math.round(ePx) - at, from = at < edge ? at : edge;
    const to = Math.min(width, Math.max(least, Math.ceil(from + Math.max(least, length - (length >= gapAt ? gap : 0))))), left = Math.max(0, from);
    let line = whole;
    const isLineSplit = splits && isSplit(rowHeight, shares[i] ?? 1);
    if (isLineSplit) {
      const share = shares[i] ?? 1, key = share * 256 + itemAt(bars.line, i); split ??= new Map();
      const found = split.get(key);
      if (found === undefined) {
        line = add(row, itemAt(bars.line, i), share);
        split.set(key, line);
        ({ pixels, scores, owners } = buffers);
      } else line = found;
    }
    if (emphasis[value]) {
      const score = EMPHASIS_BASE | value;
      if (!isLineSplit) {
        if (score < lastTop && left >= lastFrom && to <= lastTo) continue;
        lastFrom = left; lastTo = to; lastTop = score;
      }
      for (let x = line + left, endX = line + to; x < endX; x++) if (score >= (scores[x] ?? 0)) { scores[x] = score; owners[x] = i; pixels[x] = value; }
      continue;
    }
    if (ePx > sPx) {
      if (left > 0 && sPx < left) {
        const s = pixelScore(value, sPx, ePx, left - 1), x = line + left - 1;
        if (s >= (scores[x] ?? 0)) { scores[x] = s; owners[x] = i; if (pixels[x]) pixels[x] = value; }
      }
      if (ePx > to) for (let px = to, coverTo = Math.min(width, Math.ceil(ePx)); px < coverTo; px++) {
        const s = pixelScore(value, sPx, ePx, px), x = line + px;
        if (s >= (scores[x] ?? 0)) { scores[x] = s; owners[x] = i; if (pixels[x]) pixels[x] = value; }
      }
    }
    const fullFrom = Math.max(left, Math.ceil(sPx)), fullTo = Math.min(to, Math.floor(ePx));
    if (fullFrom < fullTo) {
      const full = FULL_COVER | value;
      for (let px = left; px < fullFrom; px++) {
        const s = pixelScore(value, sPx, ePx, px), x = line + px;
        if (s >= (scores[x] ?? 0)) { scores[x] = s; owners[x] = i; pixels[x] = value; } else if (!pixels[x]) pixels[x] = (scores[x] ?? 0) & 0xFF;
      }
      for (let x = line + fullFrom, endX = line + fullTo; x < endX; x++) {
        if (full >= (scores[x] ?? 0)) { scores[x] = full; owners[x] = i; pixels[x] = value; } else if (!pixels[x]) pixels[x] = (scores[x] ?? 0) & 0xFF;
      }
      for (let px = fullTo; px < to; px++) {
        const s = pixelScore(value, sPx, ePx, px), x = line + px;
        if (s >= (scores[x] ?? 0)) { scores[x] = s; owners[x] = i; pixels[x] = value; } else if (!pixels[x]) pixels[x] = (scores[x] ?? 0) & 0xFF;
      }
    } else {
      for (let px = left; px < to; px++) {
        const x = line + px;
        const s = px >= ePx ? value : pixelScore(value, sPx, ePx, px);
        if (s >= (scores[x] ?? 0)) { scores[x] = s; owners[x] = i; pixels[x] = value; } else if (!pixels[x]) pixels[x] = (scores[x] ?? 0) & 0xFF;
      }
    }
  }
  return i - first + Number(i < count);
}

/**
 * One line of pixels per visible row, and more for a row where bars overlap and there is height for it. A frame visits each visible bar
 * once, after indexing any new row. In one pixel, emphasis wins, else the bar covering more of the pixel,
 * else least-width only; ties within each go to the higher palette number (ADR-0145). After a scroll the rows that were in `past` are
 * copied from it; `past` is used up by this. `enough` is asked after each new row and may stop it there.
 */
export function drawStrip(layout: TimelineLayout, paint: TimelinePaint, frame: StripFrame, past?: Strip, enough?: () => boolean, onlyRow?: number): Strip & { weighed: number } {
  const raster = rasterOf(layout, paint, frame), { width } = raster, lines: StripLine[] = [];
  const { first, last } = onlyRow === undefined ? visibleRows(frame, layout.rows.length) : { first: onlyRow, last: onlyRow + 1 };
  const room = Math.max(0, last - first) * width;
  const spare = past?.spare; let pixels = spare && spare.length >= room ? spare : new Uint8Array(room);
  const spareScores = past?.spareScores; let scores = spareScores && spareScores.length >= room ? spareScores : new Int32Array(room);
  const spareOwners = past?.spareOwners; let owners = spareOwners && spareOwners.length >= room ? spareOwners : new Uint32Array(room);
  const buffers = { pixels, scores, owners };
  const same = past && sameRaster(past, layout, paint, frame) ? past : null;
  let copied = 0;
  const add = (row: number, line: number, count: number) => {
    const at = lines.length * width;
    if (at + width > pixels.length) {
      const size = Math.max(at + width, pixels.length * 2);
      const more = new Uint8Array(size); more.set(pixels); pixels = more;
      const moreScores = new Int32Array(size); moreScores.set(scores); scores = moreScores;
      const moreOwners = new Uint32Array(size); moreOwners.set(owners); owners = moreOwners;
      Object.assign(buffers, { pixels, scores, owners });
    }
    // An owner slot is read only when its pixel is lit and has a score.
    pixels.fill(0, at, at + width); scores.fill(0, at, at + width); lines.push({ row, line, count, ...lineBox(frame, row, line, count) });
    return at;
  };
  let row = first, weighed = 0;
  for (let stop = false; row < last && !stop; row++) {
    if (same) {
      while (copied < same.lines.length && itemAt(same.lines, copied).row < row) copied++;
      if (same.lines[copied]?.row === row && (rowPitch(same.frame, row) === rowPitch(frame, row)
        || rowClass(rowBars(layout, row), same.frame, row) === rowClass(rowBars(layout, row), frame, row))) {
        for (; same.lines[copied]?.row === row; copied++) {
          const { line, count } = itemAt(same.lines, copied), at = add(row, line, count);
          pixels.set(same.pixels.subarray(copied * width, (copied + 1) * width), at);
          scores.set(same.scores.subarray(copied * width, (copied + 1) * width), at);
          owners.set(same.owners.subarray(copied * width, (copied + 1) * width), at);
        }
        continue;
      }
    }
    weighed += paintRow(rowBars(layout, row), row, rowPitch(frame, row), raster, buffers, add);
    stop = enough?.() === true;
  }
  return {
    width, lines, pixels, scores, owners, bands: bandsOf(lines), layout, paint, frame, whole: row >= last, weighed,
    spare: past?.pixels ?? null, spareScores: past?.scores ?? null, spareOwners: past?.owners ?? null,
  };
}

/** A stretch of a row with the same picture from top to bottom, in device px, and the lines of the strip that show in it. */
export type Band = { row: number; top: number; height: number; lines: number[] };
/** Parts each row where one of its lines begins or ends. Groups with another number of overlapping bars have lines of other heights, which cross. */
export function bandsOf(lines: readonly StripLine[]): Band[] {
  const bands: Band[] = [];
  for (let first = 0, next = 0; first < lines.length; first = next) {
    const { row, top, height } = itemAt(lines, first); next = first + 1;
    if (lines[next]?.row !== row) { bands.push({ row, top, height, lines: [first] }); continue; }
    const edges = new Set([top, top + height]);
    for (; lines[next]?.row === row; next++) { const line = itemAt(lines, next); edges.add(line.top).add(line.top + line.height); }
    const at = [...edges].sort((a, b) => a - b);
    for (let i = 0; i + 1 < at.length; i++) {
      const from = itemAt(at, i), to = itemAt(at, i + 1), shown: number[] = [];
      for (let j = first; j < next; j++) { const line = itemAt(lines, j); if (line.top <= from && line.top + line.height >= to) shown.push(j); }
      bands.push({ row, top: from, height: to - from, lines: shown });
    }
  }
  return bands;
}

export type BarPlace = { chunk: TimelineChunk; bar: number; row: number };
/** First band ending below this device y. */
function firstBand({ bands }: Strip, y: number) {
  let low = 0;
  for (let high = bands.length; low < high;) {
    const mid = (low + high) >>> 1, { top, height } = itemAt(bands, mid);
    if (top + height <= y) low = mid + 1; else high = mid;
  }
  return low;
}

/** Finds the lit pixel with the strongest rank, using bar order when owners are available. */
export function rankedPixel(
  pixels: Uint8Array, scores: Int32Array, width: number, lines: readonly number[], x: number, owners?: Uint32Array,
) {
  let best = -1;
  for (const line of lines) {
    const at = line * width + x;
    if (!pixels[at]) continue;
    if (best < 0 || itemAt(scores, at) > itemAt(scores, best)
      || (owners && scores[at] === scores[best] && itemAt(owners, at) > itemAt(owners, best))) best = at;
  }
  return best;
}

/** The winning strip index in a band, or −1 for an unpainted pixel. */
export function winningPixel({ width, pixels, scores, owners }: Strip, { lines }: Band, x: number) {
  return rankedPixel(pixels, scores, width, lines, x, owners);
}

function placeOf({ layout, owners }: Strip, row: number, at: number): BarPlace {
  const bars = rowBars(layout, row), owner = itemAt(owners, at);
  return { row, chunk: itemAt(layout.chunks, itemAt(bars.chunk, owner)).chunk, bar: itemAt(bars.bar, owner) };
}

/** The drawn bar under a plot point in CSS px. */
export function barAt(strip: Strip, x: number, y: number): BarPlace | null {
  return barAtColumn(strip, Math.floor(x * strip.frame.dpr), y);
}

/** The drawn bar in a plot column at a CSS y coordinate. */
export function barAtColumn(strip: Strip, px: number, y: number): BarPlace | null {
  const { dpr, height } = strip.frame, py = y * dpr;
  if (px < 0 || px >= strip.width || y < 0 || y >= height || py >= Math.round(height * dpr)) return null;
  const band = strip.bands[firstBand(strip, py)];
  if (!band || py < band.top) return null;
  const at = winningPixel(strip, band, px);
  return at < 0 ? null : placeOf(strip, band.row, at);
}

/** All drawn bars in a plot column at a CSS y coordinate, ordered by start, end, id, each bar listed once. */
export function barsAtColumn(strip: Strip, px: number, y: number): BarPlace[] {
  const { dpr, height } = strip.frame, py = y * dpr;
  if (px < 0 || px >= strip.width || y < 0 || y >= height || py >= Math.round(height * dpr)) return [];
  const band = strip.bands[firstBand(strip, py)];
  if (!band || py < band.top || !band.lines.length) return [];
  const top = barAtColumn(strip, px, y);
  if (!top) return [];
  const sampled = strip.sample ? strip.sample(px) : { frame: strip.frame, px };
  if (!sampled) return [];
  const { frame: hitFrame, px: hitPx } = sampled;
  const { row } = band;
  const bars = rowBars(strip.layout, row);
  if (!bars.count) return [];
  const { view, columns: plot, dpr: hitDpr, viewOrigin = 0 } = hitFrame;
  const [viewFrom, viewTo] = view;
  const span = viewTo - viewFrom;
  if (span <= 0) return [];
  const scale = plot / span;
  const least = Math.max(1, Math.round(1.5 * hitDpr));
  // Only bars whose barSpan can reach `hitPx` need to be visited.
  const minTime = hitPx < least ? viewFrom : viewFrom + (hitPx - least) / scale;
  const maxTime = hitPx >= plot - least ? viewTo : viewFrom + (hitPx + 1) / scale;
  const pitch = rowPitch(strip.frame, row);
  const splits = pitch >= 2 * LEAST_LINE;
  const firstLine = itemAt(strip.lines, itemAt(band.lines, 0));
  const singleKey = band.lines.length === 1 ? firstLine.count * 256 + firstLine.line : -1;
  let lineKeys: Set<number> | undefined;
  if (singleKey < 0) {
    lineKeys = new Set();
    for (const index of band.lines) {
      const line = itemAt(strip.lines, index);
      lineKeys.add(line.count * 256 + line.line);
    }
  }
  const { count, start: starts, end: ends, chunk: chunks, bar: numbers, lines: shares, line: lineOf, maxStart } = bars;
  const found: { place: BarPlace; start: number; end: number; id: string }[] = [];
  const seen = new Set<string>();
  for (let i = firstAt(bars, minTime, viewOrigin); i < count; i++) {
    const rawStart = starts[i] ?? 0, relStart = rawStart - viewOrigin;
    if (relStart > viewTo) break;
    if (relStart > maxTime) {
      if (!maxStart) break;
      continue;
    }
    const rawEnd = ends[i] ?? 0;
    if (rawEnd - viewOrigin < minTime) continue;
    const share = shares[i] ?? 1;
    const key = splits && isSplit(pitch, share) ? share * 256 + (lineOf[i] ?? 0) : 256;
    if (singleKey >= 0 ? key !== singleKey : !lineKeys?.has(key)) continue;
    const hit = barSpan(hitFrame, rawStart, rawEnd);
    if (!hit || hitPx < hit.from || hitPx >= hit.to) continue;
    const chunk = itemAt(strip.layout.chunks, itemAt(chunks, i)).chunk;
    const bar = itemAt(numbers, i);
    const id = chunk.barId(bar);
    if (seen.has(id)) continue;
    seen.add(id);
    found.push({ place: { row, chunk, bar }, start: rawStart, end: rawEnd, id });
  }
  // The painter can put a bar's sub-pixel edge over a neighbour, outside its own span: what the picture names is always in the list.
  const topId = top.chunk.barId(top.bar);
  if (!seen.has(topId)) found.push({ place: top, start: itemAt(top.chunk.start, top.bar), end: itemAt(top.chunk.end, top.bar), id: topId });
  found.sort((a, b) => a.start - b.start || a.end - b.end || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return found.map(entry => entry.place);
}

function visibleRowBands(strip: Strip, row: number) {
  const { dpr, height } = strip.frame, bottom = Math.min(height * dpr, Math.round(height * dpr));
  const { top } = rowBox(strip.frame, row);
  const bands: Band[] = [];
  for (let i = firstBand(strip, Math.max(0, top)); i < strip.bands.length; i++) {
    const band = itemAt(strip.bands, i);
    if (band.top >= bottom || band.row > row) break;
    if (band.row !== row) continue;
    if (Math.max(0, band.top) < Math.min(bottom, band.top + band.height)) bands.push(band);
  }
  return { bands, bottom };
}

function ownsColumn(strip: Strip, band: Band, px: number, bars: RowBars, place: BarPlace) {
  const at = winningPixel(strip, band, px);
  if (at < 0) return false;
  const owner = itemAt(strip.owners, at);
  return bars.bar[owner] === place.bar && strip.layout.chunks[bars.chunk[owner] ?? -1]?.chunk === place.chunk;
}

/** Whether `place` owns a painted pixel in one of these columns of `strip`, in any visible lane of its row. */
export function ownsAnyOf(strip: Strip, place: BarPlace, { from, to }: Columns): boolean {
  const bars = rowBars(strip.layout, place.row);
  for (const band of visibleRowBands(strip, place.row).bands) {
    for (let px = Math.max(0, from); px < Math.min(strip.width, to); px++) if (ownsColumn(strip, band, px, bars, place)) return true;
  }
  return false;
}

/** The closest owned device column in the visible row, then the closest band by CSS y. */
export function nearestOwnedPoint(strip: Strip, place: BarPlace, x: number, y: number) {
  const { dpr } = strip.frame;
  const { bands, bottom } = visibleRowBands(strip, place.row);
  const bars = rowBars(strip.layout, place.row);
  let best: { x: number; y: number } | null = null, dx = Infinity, dy = Infinity;
  for (const band of bands) {
    const fromY = Math.max(0, band.top), toY = Math.min(bottom, band.top + band.height);
    const sampleY = y * dpr >= fromY && y * dpr < toY ? y : (fromY + toY) / (2 * dpr);
    const distanceY = Math.abs(sampleY - y);
    for (let px = 0; px < strip.width; px++) {
      if (!ownsColumn(strip, band, px, bars, place)) continue;
      const centreX = px + 0.5, distanceX = Math.abs(centreX - x);
      if (distanceX < dx || (distanceX === dx && (best === null || px < best.x || (px === best.x && distanceY < dy)))) {
        best = { x: px, y: sampleY }; dx = distanceX; dy = distanceY;
      }
    }
  }
  return best;
}

/** The box of a bar in one of its rows, in CSS px of the plot; null when it is out of sight. */
export function barBox(layout: TimelineLayout, frame: StripFrame, place: BarPlace) {
  const { chunk, bar } = place;
  const { dpr } = frame, start = itemAt(chunk.start, bar), end = itemAt(chunk.end, bar);
  const span = barSpan(frame, start, end); if (!span) return null;
  const box = barLineBox(layout, frame, place);
  if (box.top + box.height <= 0 || box.top >= frame.height * dpr) return null;
  const { from, to } = span;
  return { x: from / dpr, y: box.top / dpr, width: (to - from) / dpr, height: box.height / dpr };
}

/** Vertical box of a marked copy, shared by exact and stretched pictures. */
export function barLineBox(layout: TimelineLayout, frame: StripFrame, { chunk, bar, row }: BarPlace) {
  const start = itemAt(chunk.start, bar);
  const bars = rowBars(layout, row); let line = 0; let lines = 1;
  for (let i = firstAt(bars, start); i < bars.count && itemAt(bars.start, i) <= start; i++) {
    if (itemAt(bars.bar, i) === bar && itemAt(layout.chunks, itemAt(bars.chunk, i)).chunk === chunk) { line = itemAt(bars.line, i); lines = itemAt(bars.lines, i); break; }
  }
  return isSplit(rowPitch(frame, row), lines) ? lineBox(frame, row, line, lines) : lineBox(frame, row, 0, 1);
}
