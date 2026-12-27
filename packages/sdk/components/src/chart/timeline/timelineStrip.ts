import { itemAt } from '../../itemAt';
import { pieceGapTrim, timelineRowInset } from '../chartMarks';
import { barsInRow, type TimelineLayout } from './timelineLayout';
import type { TimelineChunk, TimelinePaint } from '../timelineTypes';

/** Rows go down to this height, and an overlapped bar gets a line of its own while the line is at least this high. */
export const LEAST_LINE = 4;

/** The bars of one row over all chunks, in start order, with the line each one takes where bars overlap. */
export type RowBars = {
  count: number; start: Float64Array; end: Float64Array;
  /** The latest end among a bar and the ones before it: where a search by time begins. */
  latest: Float64Array;
  chunk: Uint16Array; bar: Uint32Array;
  /** A bar that meets others takes line `line` of `lines`; one that stands alone has 1 line. */
  line: Uint8Array; lines: Uint8Array;
};
export type StripFrame = { view: readonly [number, number]; /** Width and height of the plot, scroll and row height in CSS px. */ width: number; height: number; scroll: number; rowHeight: number; dpr: number };
/** One line of pixels and the place it is stretched to, in device px. */
export type StripLine = { row: number; top: number; height: number };
export type Strip = { width: number; lines: StripLine[]; /** `lines.length` lines of `width`: 0 is empty, else the palette number plus one. */ pixels: Uint8Array };

const rowsOf = new WeakMap<TimelineLayout, (RowBars | undefined)[]>();

/** Gives each bar the first free line of its group, a group being bars that follow each other without a time that none covers. */
function takeLines(bars: RowBars) {
  const { count, start, end, line, lines } = bars; const free: number[] = [];
  let first = 0; let until = -Infinity;
  const close = (last: number) => { lines.fill(Math.min(255, Math.max(1, free.length)), first, last); };
  for (let i = 0; i < count; i++) {
    const from = itemAt(start, i);
    if (from >= until) { close(i); first = i; free.length = 0; }
    let at = free.findIndex(time => time <= from); if (at < 0) at = free.length;
    free[at] = itemAt(end, i); line[i] = Math.min(254, at); until = Math.max(until, itemAt(end, i));
  }
  close(count);
}

/** Built for a row when it is first drawn or asked about, and kept as long as the layout. */
export function rowBars(layout: TimelineLayout, row: number): RowBars {
  let rows = rowsOf.get(layout); if (!rows) rowsOf.set(layout, rows = []);
  const kept = rows[row]; if (kept) return kept;
  const numbers = new Map(layout.chunks.map(({ chunk }, i) => [chunk, i]));
  const chunk: number[] = [], bar: number[] = [];
  barsInRow(layout, row, -Infinity, Infinity, (part, i) => { chunk.push(numbers.get(part) ?? 0); bar.push(i); });
  const count = bar.length;
  const bars: RowBars = { count, start: new Float64Array(count), end: new Float64Array(count), latest: new Float64Array(count), chunk: Uint16Array.from(chunk), bar: Uint32Array.from(bar), line: new Uint8Array(count), lines: new Uint8Array(count) };
  for (let i = 0, max = -Infinity; i < count; i++) {
    const part = itemAt(layout.chunks, itemAt(bars.chunk, i)).chunk, at = itemAt(bars.bar, i);
    bars.start[i] = itemAt(part.start, at); bars.end[i] = itemAt(part.end, at); bars.latest[i] = max = Math.max(max, itemAt(part.end, at));
  }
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

/** The device px a bar covers; `to` is not included. A short bar keeps the least width of a mark, and one wide enough ends a px early so that the next is seen to begin. */
function barSpan({ view, width, dpr }: StripFrame, start: number, end: number) {
  const scale = width * dpr / (view[1] - view[0]), from = Math.round((start - view[0]) * scale), length = Math.round((end - view[0]) * scale) - from;
  return { from, to: from + Math.max(Math.round(1.5 * dpr), length - pieceGapTrim(length / dpr) * dpr) };
}
const visibleRows = ({ scroll, height, rowHeight }: StripFrame, count: number) => ({ first: Math.max(0, Math.floor(scroll / rowHeight)), last: Math.min(count, Math.ceil((scroll + height) / rowHeight)) });
/** The colours of each chunk of the layout, looked up once and not per bar. */
const colorsOf = (layout: TimelineLayout, paint: TimelinePaint) => layout.chunks.map(({ chunk }) => paint.colorOf.get(chunk.key));

/**
 * One line of pixels per visible row, and more for a row where bars overlap and there is height for it. A frame costs the visible bars
 * once in a byte array, however many rectangles that would be. In one pixel the higher palette number wins (ADR-0145).
 */
export function drawStrip(layout: TimelineLayout, paint: TimelinePaint, frame: StripFrame, buffer?: Uint8Array): Strip {
  const width = Math.round(frame.width * frame.dpr), lines: StripLine[] = [], colors = colorsOf(layout, paint);
  const { first, last } = visibleRows(frame, layout.rows.length);
  let pixels = buffer && buffer.length >= (last - first) * width ? buffer : new Uint8Array((last - first) * width);
  const add = (row: number, line: number, count: number) => {
    const at = lines.length * width;
    if (at + width > pixels.length) { const more = new Uint8Array(Math.max(at + width, pixels.length * 2)); more.set(pixels); pixels = more; }
    pixels.fill(0, at, at + width); lines.push({ row, ...lineBox(frame, row, line, count) });
    return at;
  };
  for (let row = first; row < last; row++) {
    const bars = rowBars(layout, row), whole = add(row, 0, 1); let split: Map<number, number> | null = null;
    for (let i = firstAt(bars, frame.view[0]); i < bars.count; i++) {
      const start = itemAt(bars.start, i); if (start > frame.view[1]) break;
      const end = itemAt(bars.end, i); if (end < frame.view[0]) continue;
      const count = itemAt(bars.lines, i); let line = whole;
      if (isSplit(frame.rowHeight, count)) {
        const key = count * 256 + itemAt(bars.line, i); split ??= new Map();
        line = split.get(key) ?? add(row, itemAt(bars.line, i), count); split.set(key, line);
      }
      const { from, to } = barSpan(frame, start, end), color = colors[itemAt(bars.chunk, i)], value = (color ? itemAt(color, itemAt(bars.bar, i)) : 0) + 1;
      for (let x = line + Math.max(0, from), stop = line + Math.min(width, to); x < stop; x++) if (itemAt(pixels, x) < value) pixels[x] = value;
    }
  }
  return { width, lines, pixels };
}

export type BarPlace = { chunk: TimelineChunk; bar: number; row: number };
/** The bar drawn at a place of the plot (CSS px): where several share the pixel, the one whose colour is on top, then the later one. */
export function barAt(layout: TimelineLayout, paint: TimelinePaint, frame: StripFrame, x: number, y: number): BarPlace | null {
  const row = Math.floor((y + frame.scroll) / frame.rowHeight); if (row < 0 || row >= layout.rows.length || x < 0 || x > frame.width) return null;
  const bars = rowBars(layout, row), colors = colorsOf(layout, paint), px = Math.floor(x * frame.dpr), py = y * frame.dpr;
  const perPx = (frame.view[1] - frame.view[0]) / frame.width, time = frame.view[0] + x * perPx, reach = 3 * perPx;
  let found: BarPlace | null = null; let top = -1;
  for (let i = firstAt(bars, time - reach); i < bars.count; i++) {
    const start = itemAt(bars.start, i); if (start > time + reach) break;
    const { from, to } = barSpan(frame, start, itemAt(bars.end, i)); if (px < from || px >= to) continue;
    const count = itemAt(bars.lines, i);
    if (isSplit(frame.rowHeight, count)) { const box = lineBox(frame, row, itemAt(bars.line, i), count); if (py < box.top || py >= box.top + box.height) continue; }
    const chunk = itemAt(bars.chunk, i), bar = itemAt(bars.bar, i), color = colors[chunk] ? itemAt(colors[chunk], bar) : 0;
    if (color >= top) { top = color; found = { chunk: itemAt(layout.chunks, chunk).chunk, bar, row }; }
  }
  return found;
}

/** The box of a bar in one of its rows, in CSS px of the plot; null when it is out of sight. */
export function barBox(layout: TimelineLayout, frame: StripFrame, { chunk, bar, row }: BarPlace) {
  const { dpr } = frame, start = itemAt(chunk.start, bar), end = itemAt(chunk.end, bar);
  if (start > frame.view[1] || end < frame.view[0]) return null;
  const bars = rowBars(layout, row); let line = 0; let lines = 1;
  for (let i = firstAt(bars, start); i < bars.count && itemAt(bars.start, i) <= start; i++) {
    if (itemAt(bars.bar, i) === bar && itemAt(layout.chunks, itemAt(bars.chunk, i)).chunk === chunk) { line = itemAt(bars.line, i); lines = itemAt(bars.lines, i); break; }
  }
  const box = isSplit(frame.rowHeight, lines) ? lineBox(frame, row, line, lines) : lineBox(frame, row, 0, 1);
  if (box.top + box.height <= 0 || box.top >= frame.height * dpr) return null;
  const { from, to } = barSpan(frame, start, end);
  return { x: from / dpr, y: box.top / dpr, width: (to - from) / dpr, height: box.height / dpr };
}
