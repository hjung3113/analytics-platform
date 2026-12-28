import { describe, expect, it, vi } from 'vitest';
import * as indexed from '../../../itemAt';
import { bandsOf, barAt, barBox, barSpan, drawStrip, enoughInView, rowBars, type Strip, type StripFrame } from '../timelineStrip';
import { layoutTimeline } from '../timelineLayout';
import { firstFocus } from '../timelineFocus';
import type { TimelineChunk, TimelinePaint } from '../../timelineTypes';

type Bar = [id: string, start: number, end: number, color?: number, row?: number];
/** One chunk around the default view, on two rows. */
function timeline(...bars: Bar[]) {
  bars.sort((a, b) => a[1] - b[1]);
  const chunk: TimelineChunk = { key: 'k', from: -1, to: 101, carried: 0, start: Float64Array.from(bars, b => b[1]), end: Float64Array.from(bars, b => b[2]), barId: i => bars[i]![0] };
  const layout = layoutTimeline({ revision: 'r', domain: [chunk.from, chunk.to], chunks: [chunk] }, { rows: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], placements: new Map([['k', { row: Uint32Array.from(bars, b => b[4] ?? 0) }]]) });
  const paint: TimelinePaint = { palette: [], colorOf: new Map([['k', Uint8Array.from(bars, b => b[3] ?? 0)]]) };
  return { layout, paint };
}
const frame = (more: Partial<StripFrame> = {}): StripFrame => ({ view: [0, 100], width: 100, height: 48, scroll: 0, rowHeight: 24, dpr: 1, ...more });
/** The lines of a row, top to bottom, as text: a digit is a palette number, a dot nothing. */
function picture({ layout, paint }: ReturnType<typeof timeline>, at = frame(), row = 0) {
  const { lines, pixels, width } = drawStrip(layout, paint, at);
  return lines.map((line, i) => ({ ...line, text: [...pixels.subarray(i * width, (i + 1) * width)].map(v => v ? v - 1 : '.').join('') })).filter(line => line.row === row);
}
const idAt = ({ layout, paint }: ReturnType<typeof timeline>, x: number, y: number, at = frame()) => { const hit = barAt(layout, paint, at, x, y); return hit && hit.chunk.barId(hit.bar); };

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
    expect(only?.text.slice(0, 41)).toBe(`${'0'.repeat(10)}${'1'.repeat(9)}${'0'.repeat(20)}..`);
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
    const at = frame({ rowHeight }), rows = seen(at), found = new Set<string>();
    for (const [y, text] of rows) for (let x = 0; x < 100; x++) {
      const hit = barAt(mixed.layout, mixed.paint, at, x + 0.5, y + 0.5);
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
    expect(barAt(layout, { palette: [], colorOf: new Map() }, frame({ view: [65_500, 65_537] }), 99, 12)?.chunk.key).toBe('65536');
  });
});

describe('bars that share a pixel', () => {
  const packed = timeline(['grey', 50, 50.1], ['marked', 50.2, 50.3, 3], ['later', 50.4, 50.5]);
  it('show the higher palette number, whatever their order', () => {
    expect(picture(packed, frame({ rowHeight: 4 }))[0]?.text.slice(49, 53)).toBe('.33.');
  });
  it('keep the higher number where a later bar with a lower one overlaps only a part', () => {
    const partly = timeline(['marked', 10, 30, 3], ['later', 20, 50]);
    expect(picture(partly, frame({ rowHeight: 4 }))[0]?.text.slice(9, 51)).toBe(`.${'3'.repeat(19)}${'0'.repeat(20)}..`);
  });
  it('are answered by the one whose colour is on top', () => {
    expect(idAt(packed, 50.5, 2, frame({ rowHeight: 4 }))).toBe('marked');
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
    const steps: [typeof many, Partial<StripFrame>][] = [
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
        const hits = painted.map((_, x) => Number(barAt(layout, paint, at, (x + 0.5) / dpr, 12) !== null));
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
