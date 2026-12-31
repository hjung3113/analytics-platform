import { describe, expect, it, vi } from 'vitest';
import * as indexed from '../../../itemAt';
import { itemAt } from '../../../itemAt';
import { pieceGapTrim, timelineRowInset } from '../../chartMarks';
import { bandsOf, barAt, barBox, barSpan, drawStrip, edgeColumns, enoughInView, firstAt, isSplit, LEAST_LINE, lineBox, ownsAnyOf, rowBars, rowBox, visibleRows, type Strip, type StripFrame, type StripLine } from '../timelineStrip';
import { createTimelineMoving } from '../timelineMoving';
import { foldPlacements, foldRows } from '../timelineFold';
import { layoutTimeline, MOST_COLORS, type TimelineLayout } from '../timelineLayout';
import { firstFocus } from '../timelineFocus';
import type { TimelineChunk, TimelinePaint } from '../../timelineTypes';

it.each([1, 1.25, 1.5, 2])('preserves dense rows and adds monotonic spacing at DPR %s', dpr => {
  const gaps = Array.from({ length: 466 }, (_, i) => {
    const rowHeight = 1.5 + i / 10;
    const { height } = rowBox({ rowHeight, scroll: 0, dpr }, 0);
    const gap = Math.round(rowHeight * dpr) - height;
    if (rowHeight * dpr < 8 || rowHeight === 24 || rowHeight === 32) {
      expect(gap).toBe(2 * Math.round(timelineRowInset(rowHeight) * dpr));
    } else expect(gap).toBeGreaterThan(0);
    return { gap, height };
  });
  expect(gaps.every(({ gap, height }, i) => i === 0 ||
    (gap >= gaps[i - 1]!.gap && height >= gaps[i - 1]!.height - (gap <= 2 ? 1 : 2)))).toBe(true);
  expect(gaps.every((_, i) => {
    const rowHeight = 1.5 + i / 10;
    const before = rowBox({ rowHeight, scroll: 0, dpr }, 0);
    const after = rowBox({ rowHeight: Math.min(48, rowHeight * 1.15), scroll: 0, dpr }, 0);
    return after.height >= before.height;
  })).toBe(true);
  if (dpr === 1) expect(rowBox({ rowHeight: 10, scroll: 0, dpr }, 0)).toMatchObject({ top: 1, height: 8 });
});

/** Palette-order painter for Rule 5, with the same minimum span at both edges. */
function oldDrawStrip(layout: TimelineLayout, paint: TimelinePaint, frame: StripFrame): Strip {
  const width = frame.columns, lines: StripLine[] = [];
  const colors = layout.chunks.map(({ chunk }) => paint.colorOf.get(chunk.key));
  const first = Math.max(0, Math.floor(frame.scroll / frame.rowHeight)), last = Math.min(layout.rows.length, Math.ceil((frame.scroll + frame.height) / frame.rowHeight));
  let pixels = new Uint8Array((last - first) * width);
  const box = (row: number, line: number, count: number) => {
    const inset = Math.round(timelineRowInset(frame.rowHeight) * frame.dpr);
    const top = Math.round((row * frame.rowHeight - frame.scroll) * frame.dpr) + inset;
    const bottomInset = frame.rowHeight * frame.dpr >= 8 ? Math.max(1, inset) : inset;
    const height = Math.max(1, Math.round(((row + 1) * frame.rowHeight - frame.scroll) * frame.dpr) - bottomInset - top);
    if (count === 1) return { top, height };
    const from = Math.round(height * line / count), to = Math.round(height * (line + 1) / count);
    return { top: top + from, height: Math.max(1, to - from - (line + 1 < count ? 1 : 0)) };
  };
  const add = (row: number, line: number, count: number) => {
    const at = lines.length * width;
    if (at + width > pixels.length) { const more = new Uint8Array(Math.max(at + width, pixels.length * 2)); more.set(pixels); pixels = more; }
    pixels.fill(0, at, at + width); lines.push({ row, line, count, ...box(row, line, count) });
    return at;
  };
  const [viewFrom, viewTo] = frame.view, { dpr } = frame, scale = width / (viewTo - viewFrom), least = Math.round(1.5 * dpr), edge = width - least;
  for (let row = first; row < last; row++) {
    const bars = rowBars(layout, row), whole = add(row, 0, 1), splits = frame.rowHeight >= 2 * LEAST_LINE; let split: Map<number, number> | null = null;
    const { count, start: starts, end: ends, chunk: chunks, bar: numbers, lines: shares } = bars;
    let color: Uint8Array | undefined, chunkOfColor = -1, lastFrom = 0, lastTo = 0, lastValue = 0;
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
  }
  return { width, lines, pixels, layout, paint, frame, spare: null, whole: true } as Strip;
}

function withEmphasis(t: ReturnType<typeof timeline>, ...indices: number[]) {
  const max = Math.max(0, ...indices), set = new Set(indices);
  const palette = Array.from({ length: max + 1 }, (_, i) => ({
    colorToken: 'chart-series-1' as const, label: `c${i}`, emphasis: set.has(i),
  }));
  return { layout: t.layout, paint: { ...t.paint, palette } as TimelinePaint };
}

type Bar = [id: string, start: number, end: number, color?: number, row?: number];
/** One chunk around the default view, on two rows. */
function timeline(...bars: Bar[]) {
  bars.sort((a, b) => a[1] - b[1]);
  const chunk: TimelineChunk = { key: 'k', from: -1, to: 101, carried: 0, start: Float64Array.from(bars, b => b[1]), end: Float64Array.from(bars, b => b[2]), barId: i => bars[i]![0] };
  const layout = layoutTimeline({ revision: 'r', domain: [chunk.from, chunk.to], chunks: [chunk] }, { rows: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], placements: new Map([['k', { row: Uint32Array.from(bars, b => b[4] ?? 0) }]]) });
  const paint: TimelinePaint = { palette: [], colorOf: new Map([['k', Uint8Array.from(bars, b => b[3] ?? 0)]]) };
  return { layout, paint };
}
type FixtureFrame = Partial<Omit<StripFrame, 'columns'>> & { width?: number };
const frame = ({ width = 100, dpr = 1, ...more }: FixtureFrame = {}): StripFrame =>
  ({ view: [0, 100], columns: Math.round(width * dpr), height: 48, scroll: 0, rowHeight: 24, dpr, ...more });
/** The lines of a row, top to bottom, as text: a digit is a palette number, a dot nothing. */
function picture({ layout, paint }: ReturnType<typeof timeline>, at = frame(), row = 0) {
  const { lines, pixels, width } = drawStrip(layout, paint, at);
  return lines.map((line, i) => ({ ...line, text: [...pixels.subarray(i * width, (i + 1) * width)].map(v => v ? v - 1 : '.').join('') })).filter(line => line.row === row);
}
const idAt = ({ layout, paint }: ReturnType<typeof timeline>, x: number, y: number, at = frame()) => { const hit = barAt(drawStrip(layout, paint, at), x, y); return hit && hit.chunk.barId(hit.bar); };

describe('bars that overlap in one row', () => {
  const two = timeline(['long', 0, 40], ['inside', 10, 20, 1], ['alone', 60, 90]);
  it('take a line each of the same row, and a bar that stands alone keeps the whole height', () => {
    const [whole, upper, lower] = picture(two);
    expect(whole?.text).toBe(`${'.'.repeat(60)}${'0'.repeat(29)}${'.'.repeat(11)}`);
    expect(upper?.text.slice(0, 41)).toBe(`${'0'.repeat(39)}..`);
    expect(lower?.text.slice(8, 21)).toBe(`..${'1'.repeat(9)}..`);
    expect(upper!.top).toBe(whole!.top);
    expect(lower!.top).toBeGreaterThanOrEqual(upper!.top + upper!.height);
    expect(lower!.top + lower!.height).toBe(whole!.top + whole!.height);
  });
  it('are found at the line they are drawn on', () => {
    expect([idAt(two, 15, 5), idAt(two, 15, 18), idAt(two, 5, 18), idAt(two, 70, 5), idAt(two, 70, 18)]).toEqual(['long', 'inside', null, 'alone', 'alone']);
  });
  it('take the line that is free again', () => {
    const chain = picture(timeline(['a', 0, 40], ['b', 10, 20], ['c', 20, 50]));
    expect(chain).toHaveLength(3);
  });
  it('do not count as overlapping when one ends as the next starts', () => {
    const touching = picture(timeline(['a', 0, 20], ['b', 20, 40]));
    expect(touching).toHaveLength(1);
    expect(touching[0]?.text.slice(0, 41)).toBe(`${'0'.repeat(19)}.${'0'.repeat(19)}..`);
  });
  it('are split at 4 px a line and drawn over each other below that', () => {
    expect(picture(two, frame({ rowHeight: 8 }))).toHaveLength(3);
    const [only, ...rest] = picture(two, frame({ rowHeight: 7 }));
    expect(rest).toEqual([]);
    // px 19 is lit by `long` ([0, 40]) and equally 100% covered by `inside` ([10, 20], trimmed px), so higher palette 1 wins px 19.
    expect(only?.text.slice(0, 41)).toBe(`${'0'.repeat(10)}${'1'.repeat(10)}${'0'.repeat(19)}..`);
    // Emphasis only competes inside its span, so trimmed px 19 shows the long bar.
    expect(picture(withEmphasis(two, 1), frame({ rowHeight: 7 }))[0]?.text.slice(0, 41)).toBe(`${'0'.repeat(10)}${'1'.repeat(9)}${'0'.repeat(20)}..`);
  });
});

describe('first-fit line placement', () => {
  it('matches a plain first fit across sparse and dense stretches', () => {
    const plain = (bars: Bar[]) => {
      const line: number[] = [], lines: number[] = [], ends: number[] = [];
      let until = -Infinity;
      for (const [, start, end] of bars) {
        if (start >= until) {
          while (lines.length < line.length) lines.push(Math.min(255, ends.length));
          ends.length = 0;
        }
        const available = ends.findIndex(at => at <= start);
        const at = available < 0 ? ends.length : available;
        ends[at] = end;
        line.push(Math.min(254, at));
        until = Math.max(until, end);
      }
      while (lines.length < line.length) lines.push(Math.min(255, ends.length));
      return { line: Uint8Array.from(line), lines: Uint8Array.from(lines) };
    };
    for (const overlap of [1, 2, 6, 7, 12, 260, 400]) {
      const bars: Bar[] = [];
      for (let i = 0; i < overlap; i++) bars.push([`a${i}`, 0, 1 + (i * 31) % 20]);
      for (let i = 0; i < 400; i++) {
        const start = 1 + Math.floor(i / 8);
        bars.push([`b${i}`, start, start + (i * 13) % 11]);
      }
      for (let i = 0; i < 24; i++) {
        const start = 65 + Math.floor(i / 2);
        bars.push([`c${i}`, start, start + i % 3]);
      }
      bars.push(['point', 80, 80], ['touching', 80, 81], ['next', 81, 82]);
      const { layout } = timeline(...bars);
      const { line, lines } = rowBars(layout, 0);
      expect({ line, lines }, `initial overlap ${overlap}`).toEqual(plain(bars));
    }
  });

  it('keeps the bars of a row in start order whichever chunks have arrived', () => {
    const bars = Array.from({ length: 60 }, (_, i) => ({ id: `b${i}`, start: i * 7, end: i * 7 + (i * 53) % 260 }));
    const chunks = [0, 100, 200, 300, 400].map((from): TimelineChunk => {
      const here = bars.filter(({ start, end }) => start < from + 100 && end >= from);
      return { key: `k${from}`, from, to: from + 100, carried: here.filter(({ start }) => start < from).length, start: Float64Array.from(here, b => b.start), end: Float64Array.from(here, b => b.end), barId: i => indexed.itemAt(here, i).id };
    });
    for (let arrived = 1; arrived < 2 ** chunks.length; arrived++) {
      const some = chunks.filter((_, i) => arrived & (1 << i));
      const layout = layoutTimeline({ revision: 'r', domain: [0, 500], chunks: some }, { rows: [{ id: 'r0', label: 'R0' }], placements: new Map(some.map(({ key, start }) => [key, { row: new Uint32Array(start.length) }])) });
      const { start, count, chunk, bar } = rowBars(layout, 0), starts = [...start.subarray(0, count)];
      expect(starts, `chunks ${arrived.toString(2)}`).toEqual([...starts].sort((a, b) => a - b));
      const actualIds = Array.from(bar.subarray(0, count), (index, i) => indexed.itemAt(layout.chunks, indexed.itemAt(chunk, i)).chunk.barId(index));
      const expectedIds = new Set(some.flatMap(part => Array.from(part.start, (_, i) => part.barId(i))));
      expect(actualIds.sort(), `chunks ${arrived.toString(2)}`).toEqual([...expectedIds].sort());
    }
  });

  it('bounds indexed work even when every bar takes a different line', () => {
    const count = 2_048;
    const { layout } = timeline(...Array.from({ length: count }, (_, i): Bar => [`b${i}`, 0, count - i]));
    const read = indexed.itemAt;
    const budget = 3 * count * (2 + Math.ceil(Math.log2(count)));
    let reads = 0;
    const spy = vi.spyOn(indexed, 'itemAt').mockImplementation((items, index) => {
      if (++reads > budget) throw new Error(`Line placement exceeded ${budget} indexed reads`);
      return read(items, index);
    });
    try {
      const { line, lines } = rowBars(layout, 0);
      expect([line.at(-1), lines.at(-1)]).toEqual([254, 255]);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('groups of two and of three overlapping bars in one row', () => {
  const mixed = timeline(['a', 0, 10], ['b', 2, 8, 1], ['c', 20, 30], ['d', 21, 29, 1], ['e', 22, 28, 2], ['alone', 40, 50]);
  /** The row as it is seen, a text for each device px from its top: every band is the highest number of its lines. */
  function seen(at = frame()) {
    const { lines, pixels, width } = drawStrip(mixed.layout, mixed.paint, at), rows = new Map<number, string>();
    for (const band of bandsOf(lines)) {
      const text = Array.from({ length: width }, (_, x) => Math.max(...band.lines.map(line => pixels[line * width + x]!))).map(v => v ? v - 1 : '.').join('');
      for (let y = band.top; y < band.top + band.height; y++) { expect(rows.has(y)).toBe(false); rows.set(y, text); }
    }
    return rows;
  }
  it.each([24, 16, 13, 30.5])('are each seen where the pointer finds them, on a row of %s px', rowHeight => {
    const at = frame({ rowHeight }), strip = drawStrip(mixed.layout, mixed.paint, at), rows = seen(at), found = new Set<string>();
    for (const [y, text] of rows) for (let x = 0; x < 100; x++) {
      const hit = barAt(strip, x + 0.5, y + 0.5);
      expect(text[x]).toBe(hit ? String(mixed.paint.colorOf.get('k')![hit.bar]) : '.'); if (hit) found.add(hit.chunk.barId(hit.bar));
    }
    expect([...found].sort()).toEqual(['a', 'alone', 'b', 'c', 'd', 'e']);
  });
});

describe('the edge of what can be shown', () => {
  it.each([20, 60])('starts keyboard focus at a visible zero-length bar at time %s', time => {
    const all = timeline(['ends-at-left', 10, 20], ['point', time, time]), at = frame({ view: [20, 60] });
    expect(idAt(all, time === 20 ? 0.5 : 99.5, 12, at)).toBe('point');
    const focus = firstFocus(all.layout, 0, at);
    expect(focus?.chunk.barId(focus.bar)).toBe('point');
  });
  it('falls back to the nearest bar when none are visible', () => {
    const { layout } = timeline(['before', 5, 10], ['after', 25, 30]);
    const focus = firstFocus(layout, 0, frame({ view: [18, 22] }));
    expect(focus?.chunk.barId(focus.bar)).toBe('after');
  });
  it.each([1, 1.25, 2])('keeps a short bar at the right edge, seen and found, at %s px per px', dpr => {
    const late = timeline(['last', 99.9, 100]), at = frame({ dpr }), { pixels, width } = drawStrip(late.layout, late.paint, at);
    expect([...pixels.subarray(0, width)].filter(Boolean)).toHaveLength(Math.round(1.5 * dpr));
    expect(idAt(late, 99.5, 12, at)).toBe('last');
    const box = barBox(late.layout, at, { chunk: late.layout.chunks[0]!.chunk, bar: 0, row: 0 })!; expect(box.x + box.width).toBeCloseTo(100);
  });
  it('finds no bar beside the view that the picture leaves out', () => {
    const all = timeline(['before', -0.4, -0.2], ['after', 100.1, 100.2]);
    expect(picture(all)[0]?.text.replaceAll('.', '')).toBe('');
    expect(idAt(all, 99.5, 12)).toBeFalsy(); expect(idAt(all, 0.1, 12)).toBeFalsy();
  });
  it('draws a bar whose colour number is past the palette', () => {
    expect(picture(timeline(['last', 10, 20, 255]))[0]?.text.replaceAll('.', '')).toBe('254'.repeat(9));
  });
  it('tells more than 65,536 chunks apart', () => {
    const none = new Float64Array(0), chunks = Array.from({ length: 65_537 }, (_, i): TimelineChunk => {
      const start = i === 1 ? 0 : i % 65_536 === 0 ? i : null;
      return { key: String(i), from: i, to: i + 1, carried: i === 1 ? 1 : 0, start: start === null ? none : Float64Array.of(start), end: start === null ? none : Float64Array.of(start + 1), barId: () => `of ${start}` };
    });
    const layout = layoutTimeline({ revision: 'r', domain: [0, 65_537], chunks }, { rows: [{ id: 'a', label: 'A' }], placements: new Map(chunks.map(chunk => [chunk.key, { row: new Uint32Array(chunk.start.length) }])) });
    expect(barAt(drawStrip(layout, { palette: [], colorOf: new Map() }, frame({ view: [65_500, 65_537] })), 99, 12)?.chunk.key).toBe('65536');
  });
});

describe('bars that share a pixel', () => {
  it.each([1, 1.25, 2])('lets an emphasized bar compete at the left edge at %s px per px', dpr => {
    const mixed = withEmphasis(timeline(['edge', -1, 0, 0], ['inside', 0, 20, 1]), 0);
    const at = frame({ rowHeight: 4, dpr });
    const { pixels } = drawStrip(mixed.layout, mixed.paint, at);
    for (let px = 0; px < Math.round(1.5 * dpr); px++) {
      expect(pixels[px]).toBe(1);
      expect(idAt(mixed, (px + 0.5) / dpr, 2, at)).toBe('edge');
    }
  });

  const packed = timeline(['grey', 50, 50.1], ['marked', 50.2, 50.3, 3], ['later', 50.4, 50.5]);
  it('show the higher palette number, whatever their order', () => {
    expect(picture(packed, frame({ rowHeight: 4 }))[0]?.text.slice(49, 53)).toBe('.33.');
  });
  it('keep the higher number where a later bar with a lower one overlaps only a part', () => {
    // The last pixel of `marked` is left free for a gap only where nobody competes for it: here both cover it whole.
    const partly = timeline(['marked', 10, 30, 3], ['later', 20, 50]);
    expect(picture(partly, frame({ rowHeight: 4 }))[0]?.text.slice(9, 51)).toBe(`.${'3'.repeat(20)}${'0'.repeat(19)}..`);
  });
  it('are answered by the one whose colour is on top', () => {
    expect(idAt(packed, 50.5, 2, frame({ rowHeight: 4 }))).toBe('marked');
  });

  it('shows Process on a day-wide row mixing long Process with short Stabilize and Purge bars', () => {
    const DAY = 24 * 3_600_000, S = 1000;
    const starts: number[] = [], ends: number[] = [], colors: number[] = [];
    for (let t = 0; t + 131 * S <= DAY; t += 131 * S) {
      starts.push(t, t + 120 * S, t + 123 * S);
      ends.push(t + 120 * S, t + 123 * S, t + 131 * S);
      colors.push(0, 2, 1); // 0=Process (120s), 2=Purge (3s, highest index), 1=Stabilize (8s)
    }
    const chunk: TimelineChunk = { key: 'k', from: 0, to: DAY, carried: 0, start: Float64Array.from(starts), end: Float64Array.from(ends), barId: i => `b${i}` };
    const layout = layoutTimeline({ revision: 'r', domain: [0, DAY], chunks: [chunk] }, { rows: [{ id: 'pm1', label: 'PM1' }], placements: new Map([['k', { row: new Uint32Array(starts.length) }]]) });
    const paint = {
      palette: [
        { colorToken: 'chart-series-4' as const, label: 'Process', emphasis: false },
        { colorToken: 'chart-series-3' as const, label: 'Stabilize', emphasis: false },
        { colorToken: 'chart-series-5' as const, label: 'Purge', emphasis: false },
      ],
      colorOf: new Map([['k', Uint8Array.from(colors)]]),
    } as TimelinePaint;
    const strip = drawStrip(layout, paint, { view: [0, DAY], columns: 2458, height: 24, scroll: 0, rowHeight: 12, dpr: 2 });
    let processPx = 0, purgePx = 0, nonEmpty = 0;
    for (let x = 0; x < strip.width; x++) {
      const v = strip.pixels[x] ?? 0;
      if (v) nonEmpty++;
      if (v === 1) processPx++;
      if (v === 3) purgePx++;
    }
    expect(processPx / nonEmpty).toBeGreaterThan(0.85);
    expect(purgePx / nonEmpty).toBeLessThan(0.01);
  });

  it('scores a bar in every pixel it really covers, even outside its rounded or trimmed span', () => {
    const at = frame({ rowHeight: 4 });
    // Start edge: long (color 0) covers 45% of px 50 but its rounded span starts at px 51; short (color 4) covers 10% and lights px 50.
    const startEdge = timeline(['short', 50.0, 50.1, 4], ['long', 50.55, 60.0, 0]);
    expect(picture(startEdge, at)[0]?.text.slice(49, 53)).toBe('.000');
    expect(idAt(startEdge, 50.05, 2, at)).toBe('long');
    expect(idAt(startEdge, 50.8, 2, at)).toBe('long');
    // Alone, px 50 stays unlit and barAt returns null.
    const startAlone = timeline(['long', 50.55, 60.0, 0]);
    expect(picture(startAlone, at)[0]?.text.slice(49, 53)).toBe('..00');
    expect(idAt(startAlone, 50.8, 2, at)).toBeNull();

    // End edge: long (color 0) covers 45% of px 50 but its span ends at px 49; short (color 4) covers 10% and lights px 50.
    const endEdge = timeline(['long', 40.0, 50.45, 0], ['short', 50.45, 50.55, 4]);
    expect(picture(endEdge, at)[0]?.text.slice(48, 53)).toBe('0.04.');
    expect(idAt(endEdge, 49.5, 2, at)).toBeNull();
    expect(idAt(endEdge, 50.5, 2, at)).toBe('long');
    expect(idAt(endEdge, 51.5, 2, at)).toBe('short');

    // Trimmed px: long (color 0) covers 100% of trimmed px 19; short (color 4) covers 60% and lights px 19.
    const trimmed = timeline(['long', 0, 20, 0], ['short', 19.4, 20, 4]);
    expect(picture(trimmed, at)[0]?.text.slice(18, 22)).toBe('004.');
    expect(idAt(trimmed, 19.5, 2, at)).toBe('long');
    const trimmedAlone = timeline(['long', 0, 20, 0]);
    expect(picture(trimmedAlone, at)[0]?.text.slice(18, 21)).toBe('0..');
    expect(idAt(trimmedAlone, 19.5, 2, at)).toBeNull();

    // Crossing split lines: an unlit waiting score on whole (a, color 0) must not beat or erase a lit px on a split line (b, color 4).
    const cross = timeline(['a', 0, 19.45, 0], ['b', 19.45, 19.55, 4], ['c', 19.5, 19.6, 2]);
    const crossFrame = frame({ rowHeight: 24 });
    const strip = drawStrip(cross.layout, cross.paint, crossFrame);
    for (const band of bandsOf(strip.lines)) {
      const merged = Array.from({ length: strip.width }, (_, x) => {
        let best = 0, bestScore = 0;
        for (const l of band.lines) {
          const idx = l * strip.width + x, v = strip.pixels[idx] ?? 0;
          if (!v) continue;
          const s = strip.scores[idx] ?? 0;
          if (!best || s > bestScore || (s === bestScore && v > best)) { best = v; bestScore = s; }
        }
        return best ? String(best - 1) : '.';
      }).join('');
      for (let y = band.top; y < band.top + band.height; y++) {
        for (let x = 18; x < 22; x++) {
          const hit = barAt(strip, x + 0.5, y + 0.5);
          expect(merged[x]).toBe(hit ? String(cross.paint.colorOf.get('k')![hit.bar]) : '.');
        }
      }
    }
    // At px 19 on the upper split line, b (color 4) is drawn and hit; at unlit trimmed px 18, nothing is drawn or hit.
    expect(idAt(cross, 18.5, 5, crossFrame)).toBeNull();
    expect(idAt(cross, 19.5, 5, crossFrame)).toBe('b');
  });

  it('Rule 1: the single bar covering more of a pixel wins, equal cover goes to the higher palette number', () => {
    // Longer lower-index bar beats shorter higher-index bar on real cover, while on least-width px 51 higher index wins.
    const dominant = timeline(['shortHi', 50, 50.2, 4], ['longLo', 50.2, 50.9, 0]);
    expect(picture(dominant, frame({ rowHeight: 4 }))[0]?.text.slice(49, 53)).toBe('.04.');
    // Single bar cover (not summed): one bar of 25 (color 0) beats two bars of 20 each (color 1).
    const singleBar = timeline(['lo1', 0, 20, 1], ['mid', 20, 45, 0], ['lo2', 45, 65, 1]);
    expect(picture(singleBar, frame({ width: 1, rowHeight: 4 }))[0]?.text).toBe('0');
    // Equal cover in either order goes to the higher palette number.
    const tieA = timeline(['lo', 0, 20, 1], ['hi', 20, 40, 3]);
    const tieB = timeline(['hi', 0, 20, 3], ['lo', 20, 40, 1]);
    expect(picture(tieA, frame({ width: 1, rowHeight: 4 }))[0]?.text).toBe('3');
    expect(picture(tieB, frame({ width: 1, rowHeight: 4 }))[0]?.text).toBe('3');
  });

  it('Rule 1 & 2: a widened least-width bar never beats real cover, keeps least width alone, and pieceGapTrim stays empty alone', () => {
    // [50, 50.2] (color 4) is widened to [50, 52), so px 51 is least-width only; [51, 51.4] (color 0) really covers px 51.
    const leastLoses = timeline(['shortHi', 50, 50.2, 4], ['realLo', 51, 51.4, 0]);
    expect(picture(leastLoses, frame({ rowHeight: 4 }))[0]?.text.slice(49, 54)).toBe('.400.');
    // Two least-width-only bars at px 51: higher palette number wins.
    const bothLeast = timeline(['a', 50, 50.1, 1], ['b', 50.1, 50.2, 4]);
    expect(picture(bothLeast, frame({ rowHeight: 4 }))[0]?.text.slice(51, 52)).toBe('4');
    // Alone, a short bar keeps its least width.
    const alone = timeline(['short', 50, 50.1, 2]);
    expect(picture(alone, frame({ rowHeight: 4 }))[0]?.text.slice(49, 53)).toBe('.22.');
    // pieceGapTrim leaves px 19 empty alone, and lets another bar fill it when present.
    const gapEmpty = timeline(['a', 0, 20, 0], ['b', 20, 40, 1]);
    expect(picture(gapEmpty, frame({ rowHeight: 4 }))[0]?.text.slice(18, 22)).toBe('0.11');
    const gapFilled = timeline(['a', 0, 20, 0], ['fill', 19, 20, 2], ['b', 20, 40, 1]);
    expect(picture(gapFilled, frame({ rowHeight: 4 }))[0]?.text.slice(18, 22)).toBe('0211');
  });

  it('Rule 1 & 3: an emphasis colour beats ordinary cover (least width included), and the higher emphasis wins', () => {
    const emph = withEmphasis(timeline(['long', 50, 50.9, 4], ['mark', 50.0, 50.05, 1]), 1);
    expect(picture(emph, frame({ rowHeight: 4 }))[0]?.text.slice(49, 53)).toBe('.11.');
    // Emphasis least-width at px 51 beats ordinary real cover at px 51.
    const emphLeast = withEmphasis(timeline(['mark', 50, 50.1, 1], ['real', 51, 51.9, 4]), 1);
    expect(picture(emphLeast, frame({ rowHeight: 4 }))[0]?.text.slice(49, 54)).toBe('.114.');
    // Higher emphasis wins regardless of order or length.
    const twoEmph = withEmphasis(timeline(['hi', 50, 50.05, 3], ['lo', 50.05, 50.9, 1]), 1, 3);
    expect(picture(twoEmph, frame({ rowHeight: 4 }))[0]?.text.slice(49, 53)).toBe('.33.');
    const twoEmphRev = withEmphasis(timeline(['lo', 50, 50.45, 1], ['hi', 50.45, 50.5, 3]), 1, 3);
    expect(picture(twoEmphRev, frame({ rowHeight: 4 }))[0]?.text.slice(49, 53)).toBe('.33.');
  });

  it('Rule 4: barAt returns the bar that won the pixel, and agrees with crossing split lines', () => {
    const at = frame({ rowHeight: 4 });
    // Longer lower-index bar beats shorter higher-index bar at px 50; on least-width px 51, higher index wins.
    const dominant = timeline(['shortHi', 50, 50.2, 4], ['longLo', 50.2, 50.9, 0]);
    expect(idAt(dominant, 50.1, 2, at)).toBe('longLo');
    expect(idAt(dominant, 50.5, 2, at)).toBe('longLo');
    expect(idAt(dominant, 51.5, 2, at)).toBe('shortHi');
    // Widened bar loses to real cover at px 51.
    const leastLoses = timeline(['shortHi', 50, 50.2, 4], ['realLo', 51, 51.4, 0]);
    expect(idAt(leastLoses, 51.5, 2, at)).toBe('realLo');
    // Equal rank (same colour, same cover): later bar wins.
    const equalRank = timeline(['first', 50, 52, 0], ['second', 50, 52, 0]);
    expect(idAt(equalRank, 50.5, 2, at)).toBe('second');
    // Emphasis beats ordinary cover in barAt too.
    const emph = withEmphasis(dominant, 4);
    expect(idAt(emph, 50.5, 2, at)).toBe('shortHi');
    // Crossing split lines: least-width bar on whole (color 4) crosses real-cover bar on split line (color 1, emphasis vs ordinary).
    const crossing = withEmphasis(timeline(['alone', 9, 9.2, 4], ['ovA', 10, 20, 1], ['ovB', 12, 18, 2]), 2);
    const crossFrame = frame({ rowHeight: 24 });
    const strip = drawStrip(crossing.layout, crossing.paint, crossFrame);
    for (const band of bandsOf(strip.lines)) {
      const merged = Array.from({ length: strip.width }, (_, x) => {
        let best = 0, bestScore = 0;
        for (const l of band.lines) {
          const idx = l * strip.width + x, s = strip.scores?.[idx] ?? 0, v = strip.pixels[idx] ?? 0;
          if (s > bestScore || (s === bestScore && v > best)) { best = v; bestScore = s; }
        }
        return best ? String(best - 1) : '.';
      }).join('');
      for (let y = band.top; y < band.top + band.height; y++) {
        for (let x = 9; x < 14; x++) {
          const hit = barAt(strip, x + 0.5, y + 0.5);
          expect(merged[x]).toBe(hit ? String(crossing.paint.colorOf.get('k')![hit.bar]) : '.');
        }
      }
    }
  });

  it.each([1, 2])('Rule 5: one-colour rows and single-colour pixels match old drawStrip pixel for pixel at dpr %s', dpr => {
    const oneColor = timeline(
      ['a', 0, 20, 2], ['b', 20, 40, 2], ['c', 50, 50.1, 2], ['d', 50.4, 50.5, 2], ['e', 55, 65, 2], ['f', 58, 62, 2], ['end', 99.8, 100, 2],
      ['r1a', 10, 30, 1, 1], ['r1b', 15, 25, 1, 1], ['r1c', 80, 80.2, 1, 1],
    );
    const disjoint = timeline(['a', 0, 10, 0], ['b', 20, 30, 1], ['c', 40, 40.1, 2], ['d', 60, 75, 3], ['e', 99.9, 100, 4]);
    for (const data of [oneColor, disjoint]) {
      for (const rowHeight of [24, 7, 2]) {
        const at = frame({ dpr, rowHeight });
        const next = drawStrip(data.layout, data.paint, at);
        const old = oldDrawStrip(data.layout, data.paint, at);
        const size = old.width * old.lines.length;
        expect(next.lines).toEqual(old.lines);
        expect([...next.pixels.subarray(0, size)]).toEqual([...old.pixels.subarray(0, size)]);
      }
    }
  });

  it.each([1, 2])('Rule 5: scroll reuse and partial strips match fresh drawStrip at dpr %s', dpr => {
    const multi = withEmphasis(
      timeline(
        ['a1', 10, 10.2, 0], ['a2', 10.2, 10.6, 2], ['a3', 10.6, 10.9, 0], ['a4', 20, 20.1, 1], ['a5', 20.1, 20.9, 3],
        ['a6', 50, 50.1, 4], ['a7', 50.55, 60, 0], ['a8', 60, 70.45, 0], ['a9', 70.45, 70.55, 4],
        ['b1', 10, 10.8, 0, 1], ['b2', 10.8, 10.9, 4, 1], ['b3', 30, 50, 2, 1], ['b4', 35, 45, 3, 1],
        ['b5', 60, 79.45, 0, 1], ['b6', 79.45, 79.55, 4, 1], ['b7', 79.5, 79.6, 2, 1],
      ),
      1,
    );
    const steps: FixtureFrame[] = [
      { dpr, rowHeight: 4 }, { dpr, rowHeight: 4, scroll: 4, height: 4 }, { dpr, rowHeight: 4 },
      { dpr, rowHeight: 24 }, { dpr, rowHeight: 24, scroll: 24, height: 24 }, { dpr, rowHeight: 24 },
    ];
    let past: Strip | undefined;
    for (const step of steps) {
      past = drawStrip(multi.layout, multi.paint, frame(step), past);
      const alone = drawStrip(multi.layout, multi.paint, frame(step)), size = alone.width * alone.lines.length;
      expect(past.lines).toEqual(alone.lines);
      expect([...past.pixels.subarray(0, size)]).toEqual([...alone.pixels.subarray(0, size)]);
      expect([...past.scores.subarray(0, size)]).toEqual([...alone.scores.subarray(0, size)]);
    }
    const at = frame({ dpr, rowHeight: 24 }), alone = drawStrip(multi.layout, multi.paint, at);
    const part = drawStrip(multi.layout, multi.paint, at, undefined, () => true);
    const rest = drawStrip(multi.layout, multi.paint, at, part, () => true);
    const size = alone.width * alone.lines.length;
    expect([part.whole, rest.whole]).toEqual([false, true]);
    expect(rest.lines).toEqual(alone.lines);
    expect([...rest.pixels.subarray(0, size)]).toEqual([...alone.pixels.subarray(0, size)]);
    expect([...rest.scores.subarray(0, size)]).toEqual([...alone.scores.subarray(0, size)]);
  });

  it.each([false, true])('keeps clipped bar scores inside their own row across fresh, scrolled and partial strips (emphasis=%s)', emph => {
    const base = timeline(['top', 15, 20, 0, 0], ['clip', -10, 0.125, 1, 1], ['mid', 4, 5, 0, 1]);
    const data = emph ? withEmphasis(base, 1) : base;
    for (const dpr of [1, 2]) {
      const full = frame({ view: [0, 20], width: 20, height: 16, rowHeight: 8, dpr });
      const fresh = drawStrip(data.layout, data.paint, full);
      expect(fresh.pixels[fresh.width - 1]).toBe(1);
      expect(idAt(data, (fresh.width - 0.5) / dpr, 4, full)).toBe('top');

      const lower = drawStrip(data.layout, data.paint, { ...full, scroll: 8, height: 8 });
      const scrolled = drawStrip(data.layout, data.paint, full, lower);
      const size = fresh.width * fresh.lines.length;
      expect(scrolled.pixels[scrolled.width - 1]).toBe(1);
      expect([...scrolled.pixels.subarray(0, size)]).toEqual([...fresh.pixels.subarray(0, size)]);
      expect([...scrolled.scores.subarray(0, size)]).toEqual([...fresh.scores.subarray(0, size)]);

      const part = drawStrip(data.layout, data.paint, full, undefined, () => true);
      const resumed = drawStrip(data.layout, data.paint, full, part, () => true);
      expect(resumed.pixels[resumed.width - 1]).toBe(1);
      expect([...resumed.pixels.subarray(0, size)]).toEqual([...fresh.pixels.subarray(0, size)]);
      expect([...resumed.scores.subarray(0, size)]).toEqual([...fresh.scores.subarray(0, size)]);
    }
  });

  it.each([false, true])('scores trimmed end pixels at fractional dpr 1.25 (emphasis=%s)', emph => {
    const base = timeline(['long', 0, 16, 0], ['short', 15.5, 16, 2]);
    const data = emph ? withEmphasis(base, 0) : base;
    const at = frame({ view: [0, 100], width: 100, height: 8, rowHeight: 4, dpr: 1.25 });
    const strip = drawStrip(data.layout, data.paint, at);
    expect(strip.pixels[19]).toBe(emph ? 3 : 1);
    expect(idAt(data, 19.5 / 1.25, 2, at)).toBe(emph ? 'short' : 'long');
  });

  it('matches plain palette-order painting pixel for pixel when palette 0 is ordinary and all later colours are emphasised', () => {
    let seed = 0x4934e1;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const cases: { dpr: number; rowHeight: number; scroll: number; rows: number }[] = [
      { dpr: 1, rowHeight: 4, scroll: 0, rows: 3 },
      { dpr: 1, rowHeight: 7, scroll: 0, rows: 3 },
      { dpr: 1, rowHeight: 24, scroll: 0, rows: 2 },
      { dpr: 1.25, rowHeight: 4, scroll: 0, rows: 3 },
      { dpr: 1.25, rowHeight: 12, scroll: 3.5, rows: 3 },
      { dpr: 1.25, rowHeight: 24, scroll: 0, rows: 2 },
      { dpr: 2, rowHeight: 4, scroll: 0, rows: 3 },
      { dpr: 2, rowHeight: 8, scroll: 2.5, rows: 3 },
      { dpr: 2, rowHeight: 24, scroll: 0, rows: 2 },
    ];
    for (let trial = 0; trial < cases.length * 2; trial++) {
      const cfg = cases[trial % cases.length]!;
      const width = 32, height = Math.ceil(cfg.rows * cfg.rowHeight);
      const view: readonly [number, number] = [0, 32];
      const raw: { id: string; start: number; end: number; color: number; row: number }[] = [];
      let id = 0;
      for (let r = 0; r < cfg.rows; r++) {
        const pickColor = () => (rand() < 0.45 ? 0 : 1 + Math.floor(rand() * 4));
        // Left-clipped, right-clipped, touching, zero-length, overlapping/split, and trimmed bars.
        raw.push({ id: `b${id++}`, start: -8 + rand() * 4, end: rand() * 2.5 - 0.5, color: pickColor(), row: r });
        raw.push({ id: `b${id++}`, start: 30 + rand() * 2, end: 36 + rand() * 4, color: pickColor(), row: r });
        const tTouch = 4 + rand() * 6;
        const tMid = tTouch + 2 + rand() * 6;
        raw.push({ id: `b${id++}`, start: tTouch, end: tMid, color: pickColor(), row: r });
        raw.push({ id: `b${id++}`, start: tMid, end: tMid + 2 + rand() * 6, color: pickColor(), row: r });
        const tZero = 1 + rand() * 29;
        raw.push({ id: `b${id++}`, start: tZero, end: tZero, color: pickColor(), row: r });
        const tOv = 12 + rand() * 8;
        raw.push({ id: `b${id++}`, start: tOv, end: tOv + 6, color: pickColor(), row: r });
        raw.push({ id: `b${id++}`, start: tOv + 0.5, end: tOv + 3.5, color: pickColor(), row: r });
        raw.push({ id: `b${id++}`, start: tOv + 1, end: tOv + 2, color: pickColor(), row: r });
        for (let k = 0; k < 10; k++) {
          const s = -2 + rand() * 35;
          const len = rand() < 0.15 ? 0 : rand() < 0.5 ? rand() * 0.8 : rand() * 9;
          raw.push({ id: `b${id++}`, start: s, end: s + len, color: pickColor(), row: r });
        }
      }
      raw.sort((a, b) => a.start - b.start);
      const chunk: TimelineChunk = {
        key: 'k', from: -10, to: 50, carried: 0,
        start: Float64Array.from(raw, b => b.start),
        end: Float64Array.from(raw, b => b.end),
        barId: i => raw[i]!.id,
      };
      const layout = layoutTimeline(
        { revision: `e${trial}`, domain: [-10, 50], chunks: [chunk] },
        { rows: Array.from({ length: cfg.rows }, (_, i) => ({ id: `r${i}`, label: `R${i}` })), placements: new Map([['k', { row: Uint32Array.from(raw, b => b.row) }]]) },
      );
      const paint: TimelinePaint = {
        palette: Array.from({ length: 5 }, (_, i) => ({ colorToken: 'chart-series-1' as const, label: `c${i}`, emphasis: i > 0 })),
        colorOf: new Map([['k', Uint8Array.from(raw, b => b.color)]]),
      };
      const at = frame({ view, width, height, scroll: cfg.scroll, rowHeight: cfg.rowHeight, dpr: cfg.dpr });
      const actual = drawStrip(layout, paint, at);
      const ref = oldDrawStrip(layout, paint, at);
      const size = ref.width * ref.lines.length;
      expect(actual.lines).toEqual(ref.lines);
      expect([...actual.pixels.subarray(0, size)]).toEqual([...ref.pixels.subarray(0, size)]);
    }

    // In a pixel an emphasised bar covers but does not light (trimmed end px 19), ordinary bars decide.
    const trimmedEmph = withEmphasis(timeline(['emph', 0, 20, 3], ['ordLong', 19, 19.6, 0], ['ordShort', 19.6, 19.8, 1]), 3);
    const at = frame({ rowHeight: 4 });
    expect(picture(trimmedEmph, at)[0]?.text.slice(18, 21)).toBe('301');
    expect(idAt(trimmedEmph, 19.5, 2, at)).toBe('ordLong');
  });

  it('picks the later bar on equal scores across split and unsplit lines', () => {
    const wholeLater = timeline(['upper', 4, 5, 0], ['lower', 4.5, 5, 0], ['later', 5, 5, 0]);
    expect(idAt(wholeLater, 5.5, 5, frame({ rowHeight: 24 }))).toBe('later');

    const splitLater = timeline(['earlier', 3.5, 4, 0], ['splitA', 4, 4.1, 0], ['splitB', 4.05, 4.1, 0]);
    expect(idAt(splitLater, 5.5, 5, frame({ rowHeight: 24 }))).toBe('splitA');
  });

  it('matches painted row edges in barAt at fractional row heights, while scrolled, and in unpainted row gaps', () => {
    const rows = timeline(['r0', 0, 100, 0, 0], ['r1', 0, 100, 1, 1]);
    const f1 = frame({ rowHeight: 4.5, dpr: 1, height: 12 });
    expect(idAt(rows, 50, 4.5, f1)).toBe('r0');
    expect(idAt(rows, 50, 5.0, f1)).toBe('r1');

    const f2 = frame({ rowHeight: 4.25, dpr: 2, height: 12 });
    expect(idAt(rows, 50, 3.75, f2)).toBe('r0');
    expect(idAt(rows, 50, 4.25, f2)).toBeNull();
    expect(idAt(rows, 50, 4.5, f2)).toBe('r1');

    const scrolled = frame({ rowHeight: 4.5, dpr: 1, scroll: 4.4, height: 12 });
    expect(idAt(rows, 50, 0.05, scrolled)).toBe('r1');

    const gapped = frame({ rowHeight: 24, dpr: 1, height: 48 });
    expect(idAt(rows, 50, 0.5, gapped)).toBeNull();
    expect(idAt(rows, 50, 1.5, gapped)).toBe('r0');
    expect(idAt(rows, 50, 23.5, gapped)).toBeNull();
    expect(idAt(rows, 50, 24.5, gapped)).toBeNull();
    expect(idAt(rows, 50, 25.5, gapped)).toBe('r1');
  });

  it.each(['plain', 'open', 'folded'])('agrees between drawStrip and barAt at every device pixel centre in seeded %s scenes', mode => {
    let seed = 0x4934b0;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const cases: { dpr: number; rowHeight: number; scroll: number; rows: number }[] = [
      { dpr: 1, rowHeight: 4, scroll: 0, rows: 3 },
      { dpr: 1, rowHeight: 4.5, scroll: 0, rows: 4 },
      { dpr: 1, rowHeight: 4.5, scroll: 4.4, rows: 4 },
      { dpr: 1.25, rowHeight: 4, scroll: 0, rows: 3 },
      { dpr: 1.25, rowHeight: 12, scroll: 3.5, rows: 3 },
      { dpr: 1.25, rowHeight: 24, scroll: 0, rows: 2 },
      { dpr: 2, rowHeight: 4.25, scroll: 0, rows: 4 },
      { dpr: 2, rowHeight: 4.25, scroll: 3.7, rows: 4 },
      { dpr: 2, rowHeight: 8, scroll: 0, rows: 3 },
      { dpr: 2, rowHeight: 13.5, scroll: 5.2, rows: 3 },
      { dpr: 2, rowHeight: 24, scroll: 0, rows: 2 },
    ];
    for (let trial = 0; trial < cases.length * 2; trial++) {
      const cfg = cases[trial % cases.length]!;
      const width = 24;
      const view: readonly [number, number] = [0, 24];
      const raw: { id: string; start: number; end: number; color: number; row: number }[] = [];
      let id = 0;
      for (let r = 0; r < cfg.rows; r++) {
        const pickColor = () => (r === 0 && trial % 2 === 0 ? 0 : Math.floor(rand() * 5));
        // Left-clipped bar, right-clipped bar, touching pair, zero-length bar, crossing/overlapping cluster.
        raw.push({ id: `b${id++}`, start: -8 + rand() * 4, end: rand() * 2.5 - 0.5, color: pickColor(), row: r });
        if (mode !== 'plain') {
          raw.push({ id: `b${id++}`, start: -1, end: 0, color: 4, row: r });
          raw.push({ id: `b${id++}`, start: 24, end: 25, color: 2, row: r });
        }
        const tTouch = 4 + rand() * 5;
        raw.push({ id: `b${id++}`, start: tTouch, end: tTouch + 2 + rand() * 3, color: pickColor(), row: r });
        raw.push({ id: `b${id++}`, start: tTouch + 2 + rand() * 3, end: tTouch + 6 + rand() * 3, color: pickColor(), row: r });
        const tZero = 2 + rand() * 19;
        raw.push({ id: `b${id++}`, start: tZero, end: tZero, color: pickColor(), row: r });
        const tCross = 9 + rand() * 7;
        raw.push({ id: `b${id++}`, start: tCross - 1.5, end: tCross + 0.1, color: pickColor(), row: r });
        raw.push({ id: `b${id++}`, start: tCross + 0.1, end: tCross + 4, color: pickColor(), row: r });
        raw.push({ id: `b${id++}`, start: tCross + 0.5, end: tCross + 2.5, color: pickColor(), row: r });
        if (rand() < 0.5) raw.push({ id: `b${id++}`, start: tCross + 1.0, end: tCross + 2.0, color: pickColor(), row: r });
        for (let k = 0; k < 6; k++) {
          const s = -2 + rand() * 28;
          const len = rand() < 0.2 ? 0 : rand() < 0.5 ? rand() * 0.8 : rand() * 6;
          raw.push({ id: `b${id++}`, start: s, end: s + len, color: pickColor(), row: r });
        }
      }
      raw.sort((a, b) => a.start - b.start);
      const chunk: TimelineChunk = {
        key: 'k', from: -10, to: 40, carried: 0,
        start: Float64Array.from(raw, b => b.start),
        end: Float64Array.from(raw, b => b.end),
        barId: i => raw[i]!.id,
      };
      const rows = Array.from({ length: cfg.rows }, (_, i) => ({ id: `r${i}`, label: `R${i}`, group: 'g' }));
      const placements = new Map([['k', { row: Uint32Array.from(raw, b => b.row) }]]);
      const fold = foldRows(rows, mode === 'plain' ? [] : [{ id: 'g', label: 'G', from: 0, to: 2 }], new Set(mode === 'folded' ? ['g'] : []));
      const layout = layoutTimeline({ revision: `r${trial}`, domain: [-10, 40], chunks: [chunk] }, { rows: fold.rows, placements: foldPlacements(fold, placements) });
      const height = Math.ceil(layout.rows.length * cfg.rowHeight);
      const paint: TimelinePaint = {
        palette: Array.from({ length: 5 }, (_, i) => ({ colorToken: 'chart-series-1' as const, label: `c${i}`, emphasis: i === 4 })),
        colorOf: new Map([['k', Uint8Array.from(raw, b => b.color)]]),
      };
      const at = frame({ view, width, height, scroll: cfg.scroll, rowHeight: cfg.rowHeight, dpr: cfg.dpr });
      const strip = drawStrip(layout, paint, at);
      const plotH = Math.round(height * cfg.dpr);
      const painted = new Map<number, Uint8Array>();
      for (const band of bandsOf(strip.lines)) {
        const merged = new Uint8Array(strip.width);
        for (let px = 0; px < strip.width; px++) {
          let best = 0, bestScore = 0;
          for (const l of band.lines) {
            const idx = l * strip.width + px, v = strip.pixels[idx] ?? 0;
            if (!v) continue;
            const s = strip.scores[idx] ?? 0;
            if (!best || s > bestScore || (s === bestScore && v > best)) { best = v; bestScore = s; }
          }
          merged[px] = best;
        }
        for (let py = Math.max(0, band.top), endY = Math.min(plotH, band.top + band.height); py < endY; py++) painted.set(py, merged);
      }
      const colors = paint.colorOf.get('k')!;
      let mismatch: string | null = null;
      for (let py = 0; py < plotH && !mismatch; py++) {
        const line = painted.get(py);
        const y = (py + 0.5) / cfg.dpr;
        for (let px = 0; px < strip.width; px++) {
          const drawn = line ? line[px]! : 0;
          const hit = barAt(strip, (px + 0.5) / cfg.dpr, y);
          const got = hit ? (colors[hit.bar] ?? 0) + 1 : 0;
          if (got !== drawn) { mismatch = `trial=${trial} dpr=${cfg.dpr} rh=${cfg.rowHeight} scroll=${cfg.scroll} px=${px} py=${py} drawn=${drawn} got=${got}`; break; }
        }
      }
      expect(mismatch).toBeNull();
    }
  });
});

describe('the part of the time that is shown', () => {
  it('cuts a bar at both edges and keeps one that began long before', () => {
    const line = picture(timeline(['long', 0, 100], ['short', 5, 6, 0, 1]), frame({ view: [40, 60] }))[0];
    expect(line?.text).toBe('0'.repeat(100));
  });
  it('draws only the rows in sight', () => {
    const { layout, paint } = timeline(['a', 0, 10], ['b', 0, 10, 0, 1]);
    expect(drawStrip(layout, paint, frame({ scroll: 24, height: 24 })).lines.map(line => line.row)).toEqual([1]);
  });
  it('draws every frame of a series as if it were the first', () => {
    const many = timeline(...Array.from({ length: 60 }, (_, i): Bar => [`b${i}`, i % 20 * 5, i % 20 * 5 + (i % 7) + 1, i % 4, i % 2])), other = timeline(['z', 3, 90, 2, 1]);
    const steps: [typeof many, FixtureFrame][] = [
      [many, {}], [many, { scroll: 24, height: 24 }], [many, { scroll: 13 }], [many, {}], [many, { view: [10, 60] }], [many, { view: [10, 61] }], [many, { view: [9, 61] }],
      [many, { rowHeight: 7 }], [many, { rowHeight: 30, scroll: 5 }], [many, {}], [many, { width: 50, dpr: 2 }], [many, {}], [many, { width: 80 }], [other, { width: 80 }], [{ ...many, paint: other.paint }, { width: 80 }], [many, { width: 80 }],
    ];
    let past: Strip | undefined;
    for (const [{ layout, paint }, at] of steps) {
      past = drawStrip(layout, paint, frame(at), past);
      const alone = drawStrip(layout, paint, frame(at)), size = alone.width * alone.lines.length;
      expect(past.lines).toEqual(alone.lines);
      expect([...past.pixels.subarray(0, size)]).toEqual([...alone.pixels.subarray(0, size)]);
    }
  });
  it('is the same when it was made in parts, also with a scroll in between', () => {
    const { layout, paint } = timeline(['a', 0, 40], ['b', 10, 20, 1], ['c', 5, 60, 2, 1]), alone = drawStrip(layout, paint, frame());
    const part = drawStrip(layout, paint, frame(), undefined, () => true);
    expect([part.whole, part.lines.map(line => line.row)]).toEqual([false, [0, 0, 0]]);
    const rest = drawStrip(layout, paint, frame(), part, () => true), size = alone.lines.length * alone.width;
    expect([rest.whole, alone.whole]).toEqual([true, true]); expect(rest.lines).toEqual(alone.lines);
    expect([...rest.pixels.subarray(0, size)]).toEqual([...alone.pixels.subarray(0, size)]);
    const lower = frame({ scroll: 24, height: 24 }), after = drawStrip(layout, paint, lower, drawStrip(layout, paint, frame(), undefined, () => true)), own = drawStrip(layout, paint, lower);
    expect(after.lines).toEqual(own.lines); expect([...after.pixels.subarray(0, own.width)]).toEqual([...own.pixels.subarray(0, own.width)]);
  });
  it('gives the box of a bar on the line it is drawn on, and none out of sight', () => {
    const two = timeline(['long', 0, 40], ['inside', 10, 20]), place = { chunk: two.layout.chunks[0]!.chunk, bar: 1, row: 0 };
    const [, , lower] = picture(two);
    expect(barBox(two.layout, frame(), place)).toEqual({ x: 10, y: lower!.top, width: 9, height: lower!.height });
    expect(barBox(two.layout, frame({ view: [50, 100] }), place)).toBeNull();
    expect(barBox(two.layout, frame({ scroll: 24 }), place)).toBeNull();
  });
});

it('keeps generated strip, hit, box and span equal before and after a move', () => {
  let seed = 4934;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const view = [100, 150] as const;
  for (let sample = 0; sample < 150; sample++) {
    const width = 176 + random() * 1024;
    const edge = [0, 100, 150, 424][sample % 4]!;
    const start = edge - (sample % 5 === 0 ? 0 : random() * 60);
    const end = Math.min(454, edge + (sample % 3 === 0 ? 0 : random() / 2));
    const { layout, paint } = timeline(['bar', start, end]);
    const place = { chunk: layout.chunks[0]!.chunk, bar: 0, row: 0 };
    const overlap = Math.min(end, view[1]) - Math.max(start, view[0]);
    const movedFrom = Math.max(0, Math.min(374, (start + end - 50) / 2));
    const stays = overlap >= Math.min(end - start, 1);
    expect(enoughInView(start, end, view)).toBe(stays);
    const after: readonly [number, number] = stays ? view : [movedFrom, movedFrom + 50];
    for (const dpr of [1, 1.25, 2]) {
      for (const time of [view, after]) {
        const at = frame({ view: time, width, dpr });
        const strip = drawStrip(layout, paint, at);
        const painted = strip.pixels.subarray(0, strip.width);
        const from = painted.indexOf(1), to = painted.lastIndexOf(1) + 1;
        const box = barBox(layout, at, place);
        const hits = painted.map((_, x) => Number(barAt(strip, (x + 0.5) / dpr, 12) !== null));
        const label = `sample ${sample} at ${dpr} dpr, ${time.join('–')}`;
        expect(hits.every((hit, x) => hit === painted[x]), label).toBe(true);
        if (start <= time[1] && end >= time[0]) {
          expect.soft(to - Math.max(0, from), label).toBeGreaterThanOrEqual(Math.round(1.5 * dpr));
          expect.soft(barSpan(at, start, end), label).toEqual({ from, to });
          expect.soft(box && [Math.round(box.x * dpr), Math.round((box.x + box.width) * dpr)], label).toEqual([from, to]);
        } else {
          expect(from, label).toBe(-1);
          expect(box, label).toBeNull();
          expect(barSpan(at, start, end), label).toBeNull();
        }
      }
    }
  }
});


// origin/main painter with fresh buffers only, using the fixture's backing column count.
const COVER_MAX = 0x3FFFFF;
const FULL_COVER = COVER_MAX << 8;
const EMPHASIS_BASE = 0x40000000;
const emphasisCache = new WeakMap<TimelinePaint, Uint8Array>();

function emphasisOf(paint: TimelinePaint): Uint8Array {
  let flags = emphasisCache.get(paint);
  if (!flags) {
    flags = new Uint8Array(MOST_COLORS + 1);
    for (let i = 0, last = Math.min(MOST_COLORS, paint.palette.length); i < last; i++) if (paint.palette[i]?.emphasis) flags[i + 1] = 1;
    emphasisCache.set(paint, flags);
  }
  return flags;
}

/** Rank of a bar in device px `px`: empty (0) < least-width only < real cover (more cover, then higher palette) < emphasis (higher palette). */
function pixelScore(value: number, emphasis: boolean, sPx: number, ePx: number, px: number): number {
  if (emphasis) return EMPHASIS_BASE | value;
  const cover = Math.min(ePx, px + 1) - Math.max(sPx, px);
  return cover > 0 ? (Math.max(1, Math.round(cover * COVER_MAX)) << 8) | value : value;
}

function mainDrawStrip(layout: TimelineLayout, paint: TimelinePaint, frame: StripFrame) {
  const width = frame.columns, lines: StripLine[] = [], colors = layout.chunks.map(({ chunk }) => paint.colorOf.get(chunk.key)), emphasis = emphasisOf(paint);
  const { first, last } = visibleRows(frame, layout.rows.length), room = (last - first) * width;
  let pixels = new Uint8Array(room), scores = new Int32Array(room), owners = new Uint32Array(room);
  const add = (row: number, line: number, count: number) => {
    const at = lines.length * width;
    if (at + width > pixels.length) {
      const size = Math.max(at + width, pixels.length * 2);
      const more = new Uint8Array(size); more.set(pixels); pixels = more;
      const moreScores = new Int32Array(size); moreScores.set(scores); scores = moreScores;
      const moreOwners = new Uint32Array(size); moreOwners.set(owners); owners = moreOwners;
    }
    // An owner slot is read only when its pixel is lit and has a score.
    pixels.fill(0, at, at + width); scores.fill(0, at, at + width); lines.push({ row, line, count, ...lineBox(frame, row, line, count) });
    return at;
  };
  // The whole time over all rows walks every bar of the query, so this loop reads the arrays bare and does what `barSpan` does in place.
  const [viewFrom, viewTo] = frame.view, { dpr } = frame, scale = width / (viewTo - viewFrom), least = Math.round(1.5 * dpr), edge = width - least;
  for (let row = first; row < last; row++) {
    const bars = rowBars(layout, row), whole = add(row, 0, 1), splits = frame.rowHeight >= 2 * LEAST_LINE; let split: Map<number, number> | null = null;
    const { count, start: starts, end: ends, chunk: chunks, bar: numbers, lines: shares } = bars;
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
          const s = pixelScore(value, false, sPx, ePx, left - 1), x = line + left - 1;
          if (s >= (scores[x] ?? 0)) { scores[x] = s; owners[x] = i; if (pixels[x]) pixels[x] = value; }
        }
        if (ePx > to) for (let px = to, coverTo = Math.min(width, Math.ceil(ePx)); px < coverTo; px++) {
          const s = pixelScore(value, false, sPx, ePx, px), x = line + px;
          if (s >= (scores[x] ?? 0)) { scores[x] = s; owners[x] = i; if (pixels[x]) pixels[x] = value; }
        }
      }
      const fullFrom = Math.max(left, Math.ceil(sPx)), fullTo = Math.min(to, Math.floor(ePx));
      if (fullFrom < fullTo) {
        const full = FULL_COVER | value;
        for (let px = left; px < fullFrom; px++) {
          const s = pixelScore(value, false, sPx, ePx, px), x = line + px;
          if (s >= (scores[x] ?? 0)) { scores[x] = s; owners[x] = i; pixels[x] = value; } else if (!pixels[x]) pixels[x] = (scores[x] ?? 0) & 0xFF;
        }
        for (let x = line + fullFrom, endX = line + fullTo; x < endX; x++) {
          if (full >= (scores[x] ?? 0)) { scores[x] = full; owners[x] = i; pixels[x] = value; } else if (!pixels[x]) pixels[x] = (scores[x] ?? 0) & 0xFF;
        }
        for (let px = fullTo; px < to; px++) {
          const s = pixelScore(value, false, sPx, ePx, px), x = line + px;
          if (s >= (scores[x] ?? 0)) { scores[x] = s; owners[x] = i; pixels[x] = value; } else if (!pixels[x]) pixels[x] = (scores[x] ?? 0) & 0xFF;
        }
      } else {
        for (let px = left; px < to; px++) {
          const x = line + px;
          const s = px >= ePx ? value : pixelScore(value, false, sPx, ePx, px);
          if (s >= (scores[x] ?? 0)) { scores[x] = s; owners[x] = i; pixels[x] = value; } else if (!pixels[x]) pixels[x] = (scores[x] ?? 0) & 0xFF;
        }
      }
    }
  }
  return { lines, pixels, scores, owners };
}

it.each([1, 2])('C7: matches main at rest, including half-column bars, at DPR %s', dpr => {
  const at = frame({ width: 176, view: [0, 1920], dpr });
  let seed = 5013;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const repro = 300 / dpr;
  const bars: Bar[] = [['repro', repro, repro + 1]];
  for (let i = 0; i < 128; i++) {
    const column = Math.floor(random() * at.columns);
    const start = i % 2 ? (column + 0.5) * 1920 / at.columns : 1920 * random();
    bars.push([`bar-${i}`, start, start + 30 * random(), i % 3, i % 2]);
  }
  function comparePicture(layout: TimelineLayout, paint: TimelinePaint) {
    const expected = mainDrawStrip(layout, paint, at);
    const actual = drawStrip(layout, paint, at);
    for (const key of ['lines', 'pixels', 'scores', 'owners'] as const) expect(actual[key]).toEqual(expected[key]);
    return expected;
  }
  const mixed = withEmphasis(timeline(...bars), 0);
  comparePicture(mixed.layout, mixed.paint);
  for (const [id, start, end] of bars) {
    const { layout, paint } = withEmphasis(timeline([id, start, end]), 0);
    const { pixels } = comparePicture(layout, paint);
    const from = pixels.indexOf(1), to = pixels.lastIndexOf(1) + 1;
    expect(from).toBeGreaterThanOrEqual(0);
    expect(barSpan(at, start, end)).toEqual({ from, to });
    const box = barBox(layout, at, { chunk: itemAt(layout.chunks, 0).chunk, row: 0, bar: 0 });
    expect(box).toMatchObject({ x: from / dpr, width: (to - from) / dpr });
  }
});

const shows = (strip: Strip, place: { chunk: TimelineChunk; bar: number; row: number }, edge: 'start' | 'end') => {
  const columns = edgeColumns(strip.frame, place.chunk.start[place.bar]!, place.chunk.end[place.bar]!, edge);
  return columns !== null && ownsAnyOf(strip, place, columns);
};
it('C5: an edge is shown where its bar owns one of its columns, in exact and window pictures, rejects interior-only and cut edges', () => {
  // 1. Exact picture: narrow [100800, 101400] beside [101700, 140000] in 4px row at 1000 ms/px.
  const narrowChunk: TimelineChunk = {
    key: 'k', from: 0, to: 424_000, carried: 0,
    start: Float64Array.of(100_800, 101_700),
    end: Float64Array.of(101_400, 140_000),
    barId: i => (i === 0 ? 'narrow' : 'neighbour'),
  };
  const narrowLayout = layoutTimeline(
    { revision: 'n', domain: [0, 424_000], chunks: [narrowChunk] },
    { rows: [{ id: 'r0', label: 'R0' }], placements: new Map([['k', { row: Uint32Array.of(0, 0) }]]) },
  );
  const narrowPaint: TimelinePaint = {
    palette: [{ colorToken: 'chart-blue', label: 'Run', emphasis: false }],
    colorOf: new Map([['k', Uint8Array.of(0, 0)]]),
  };
  const exactFrame: StripFrame = { view: [0, 424_000], columns: 424, height: 160, scroll: 0, rowHeight: 4, dpr: 1 };
  const exactStrip = drawStrip(narrowLayout, narrowPaint, exactFrame);
  const narrowPlace = { chunk: narrowChunk, bar: 0, row: 0 };
  const neighbourPlace = { chunk: narrowChunk, bar: 1, row: 0 };
  expect(shows(exactStrip, narrowPlace, 'start')).toBe(true);
  expect(shows(exactStrip, narrowPlace, 'end')).toBe(true);
  expect(shows(exactStrip, neighbourPlace, 'start')).toBe(true);

  // 2. Interior pixel alone never counts: [40000, 80000] covered on the right by emphasized [70000, 90000].
  const partialChunk: TimelineChunk = {
    key: 'p', from: 0, to: 424_000, carried: 0,
    start: Float64Array.of(40_000, 70_000),
    end: Float64Array.of(80_000, 90_000),
    barId: i => (i === 0 ? 'base' : 'cover'),
  };
  const partialLayout = layoutTimeline(
    { revision: 'p', domain: [0, 424_000], chunks: [partialChunk] },
    { rows: [{ id: 'r0', label: 'R0' }], placements: new Map([['p', { row: Uint32Array.of(0, 0) }]]) },
  );
  const partialPaint: TimelinePaint = {
    palette: [
      { colorToken: 'chart-blue', label: 'Base', emphasis: false },
      { colorToken: 'chart-status-critical', label: 'Cover', emphasis: true },
    ],
    colorOf: new Map([['p', Uint8Array.of(0, 1)]]),
  };
  const partialStrip = drawStrip(partialLayout, partialPaint, exactFrame);
  const basePlace = { chunk: partialChunk, bar: 0, row: 0 };
  expect(shows(partialStrip, basePlace, 'start')).toBe(true);
  expect(shows(partialStrip, basePlace, 'end')).toBe(false);

  // 3. Bar cut by left plot border [-5000, 6500]: start is out of view, end is owned.
  const cutChunk: TimelineChunk = {
    key: 'c', from: -10_000, to: 424_000, carried: 0,
    start: Float64Array.of(-5_000),
    end: Float64Array.of(6_500),
    barId: () => 'cut',
  };
  const cutLayout = layoutTimeline(
    { revision: 'c', domain: [-10_000, 424_000], chunks: [cutChunk] },
    { rows: [{ id: 'r0', label: 'R0' }], placements: new Map([['c', { row: Uint32Array.of(0) }]]) },
  );
  const cutPaint: TimelinePaint = {
    palette: [{ colorToken: 'chart-blue', label: 'Cut', emphasis: false }],
    colorOf: new Map([['c', Uint8Array.of(0)]]),
  };
  const cutStrip = drawStrip(cutLayout, cutPaint, exactFrame);
  const cutPlace = { chunk: cutChunk, bar: 0, row: 0 };
  expect(shows(cutStrip, cutPlace, 'start')).toBe(false);
  expect(shows(cutStrip, cutPlace, 'end')).toBe(true);

  // 4. Window picture (through createTimelineMoving with low budget to force windows).
  const moving = createTimelineMoving(0);
  moving.update('p', [0, 424_000], partialLayout, partialPaint, exactFrame, true);
  const planned = moving.plan(exactFrame, true);
  expect(planned.kind).toBe('windows');
  if (planned.kind === 'windows') {
    const winStrip = planned.row(0);
    expect(planned.edgeColumns(basePlace, 'start').some(each => ownsAnyOf(winStrip, basePlace, each))).toBe(true);
    expect(planned.edgeColumns(basePlace, 'end').some(each => ownsAnyOf(winStrip, basePlace, each))).toBe(false);
  }

  // Window picture with bar cut by left border.
  const cutMoving = createTimelineMoving(0);
  cutMoving.update('c', [-10_000, 424_000], cutLayout, cutPaint, exactFrame, true);
  const cutPlanned = cutMoving.plan(exactFrame, true);
  expect(cutPlanned.kind).toBe('windows');
  if (cutPlanned.kind === 'windows') {
    const winStrip = cutPlanned.row(0);
    expect(cutPlanned.edgeColumns(cutPlace, 'start').some(each => ownsAnyOf(winStrip, cutPlace, each))).toBe(false);
    expect(cutPlanned.edgeColumns(cutPlace, 'end').some(each => ownsAnyOf(winStrip, cutPlace, each))).toBe(true);
  }
});

it('the columns of an edge are those the painter can give the bar, from the first one to the last', () => {
  let seed = 7; const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let turn = 0; turn < 6_000; turn++) {
    const dpr = [1, 1.25, 1.5, 2][turn % 4] ?? 1;
    // Whole times that fall on a column to within the last bit of the sum: [0, 1078] ms on 424 columns puts 539 at 212.
    const whole = turn >= 4_000, span = whole ? 2 * (1 + Math.floor(random() * 2_000)) : 100_000, columns = whole ? 2 * (100 + Math.floor(random() * 400)) : Math.round(100 * dpr);
    const start = whole ? span / 2 : random() * 110_000 - 5_000;
    const end = start + (whole ? 1 + Math.floor(random() * span / 2) : (turn % 3 ? random() * 4_000 : random() * 60_000) + 1);
    const only: TimelineChunk = { key: 'o', from: -10_000, to: 200_000, carried: 0, start: Float64Array.of(start), end: Float64Array.of(end), barId: () => 'only' };
    const layout = layoutTimeline({ revision: 'o', domain: [-10_000, 200_000], chunks: [only] },
      { rows: [{ id: 'r0', label: 'R0' }], placements: new Map([['o', { row: Uint32Array.of(0) }]]) });
    const frame: StripFrame = { view: [0, span], columns, height: 20, scroll: 0, rowHeight: 20, dpr };
    const { scores } = drawStrip(layout, { palette: [{ colorToken: 'chart-blue', label: 'Run', emphasis: false }], colorOf: new Map([['o', Uint8Array.of(0)]]) }, frame);
    const given = Array.from({ length: columns }, (_, px) => px).filter(px => (scores[px] ?? 0) > 0);
    const first = edgeColumns(frame, start, end, 'start'), last = edgeColumns(frame, start, end, 'end');
    if (start >= 0 && start <= span) expect(first?.from, `start ${start}–${end} at ${dpr}`).toBe(given[0]); else expect(first).toBeNull();
    if (end >= 0 && end <= span) expect(last && last.to - 1, `end ${start}–${end} at ${dpr}`).toBe(given.at(-1)); else expect(last).toBeNull();
    for (const each of [first, last]) if (each) expect(each.to - each.from).toBeLessThanOrEqual(Math.ceil(2 * dpr) + 1);
  }
});
