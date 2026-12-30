import fc from 'fast-check';
import { expect, it, vi } from 'vitest';
import { itemAt } from '../../../itemAt';
import { layoutTimeline } from '../timelineLayout';
import { createTimelineMoving, type MovingWindow } from '../timelineMoving';
import { barAt, drawStrip, winningPixel, type Strip, type StripFrame } from '../timelineStrip';
import * as stripPainter from '../timelineStrip';
import { createWindowSheets } from '../timelineWindowSheets';
import * as windowCache from '../timelineWindows';
import { RESTING_LEVEL, WINDOW_STEPS, windowsIn, windowTime } from '../timelineWindows';
import type { TimelineChunk, TimelinePaint } from '../../timelineTypes';

const domain: [number, number] = [0, 4096];
const base: StripFrame = { view: domain, columns: 3072, height: 24, scroll: 0, rowHeight: 24, dpr: 1 };
const rows = Array.from({ length: 3 }, (_, i) => ({ id: String(i), label: String(i) }));

function fixture(perRow: number, rowCount = rows.length) {
  const starts = Float64Array.from({ length: perRow * rowCount }, (_, i) => 8 + (i % perRow) * 4080 / perRow);
  const chunk: TimelineChunk = { key: 'a', from: 0, to: 4096, carried: 0, start: starts, end: starts.map(x => x + 1 / perRow), barId: String };
  const layout = layoutTimeline({ revision: 'r', domain, chunks: [chunk] }, {
    rows, placements: new Map([['a', { row: Uint32Array.from(starts, (_, i) => Math.floor(i / perRow)) }]]),
  });
  const paint: TimelinePaint = { colorOf: new Map(), palette: [] };
  return { layout, paint };
}

it('finishes each newly visible oversized row only once per retained window', () => {
  const moving = createTimelineMoving(20);
  moving.update('r', domain, fixture(100).layout, { colorOf: new Map(), palette: [] }, base);
  for (const scroll of [0, 24, 48]) {
    const frame = { ...base, scroll };
    const cold = moving.plan(frame, true);
    expect(cold.kind).toBe('windows');
    expect(cold.weighed).toBeGreaterThan(20);
    expect(moving.plan(frame, true).weighed).toBeLessThanOrEqual(20);
  }
});

it('samples the finished steps for pointer ownership and draws an exact standing frame', () => {
  const { layout, paint } = fixture(150);
  const moving = createTimelineMoving(20);
  moving.update('r', domain, layout, paint, base);
  const shown = moving.plan(base, true);
  if (shown.kind !== 'windows') throw new Error('Expected windows');
  const picture = shown.row(0);
  for (let x = 0; x < picture.width; x++) {
    const hit = barAt(picture, x, 10);
    expect(Boolean(hit)).toBe(Boolean(picture.pixels[x]));
  }
  const standing = moving.plan(base, false);
  expect(standing.kind).toBe('exact');
  expect(drawStrip(layout, paint, base).whole).toBe(true);
});

it.each([
  ['row height of an unsplit row', { rowHeight: 48, height: 48 }, false],
  ['box height with the same visible row', { height: 23 }, false],
  ['plot width', { columns: 3096 }, false],
  ['device pixel ratio', { dpr: 2, columns: 6144 }, true],
] as const)('retains compatible records after changing %s', (_, change, dropped) => {
  const { layout, paint } = fixture(150);
  const moving = createTimelineMoving(10);
  moving.update('r', domain, layout, paint, base);
  moving.plan(base, true);
  const frame = { ...base, ...change };
  moving.update('r', domain, layout, paint, frame);
  expect(moving.plan(frame, true).weighed > 10).toBe(dropped);
});

it.each(['query', 'domain', 'order', 'colors', 'emphasis', 'tokens'] as const)('updates window validity for %s', change => {
  const { layout, paint } = fixture(150);
  const palette: TimelinePaint['palette'][number][] = [{ colorToken: 'chart-series-1', emphasis: false, label: 'A' }];
  const colorOf = new Map(paint.colorOf);
  const original = { palette, colorOf };
  const moving = createTimelineMoving(10);
  moving.update('r', domain, layout, original, base);
  moving.plan(base, true);
  const next = { ...original };
  if (change === 'emphasis') palette[0]!.emphasis = true;
  if (change === 'tokens') palette[0]!.colorToken = 'chart-series-2';
  if (change === 'colors') colorOf.set('a', Uint8Array.of(0));
  moving.update(change === 'query' ? 'r2' : 'r', change === 'domain' ? [0, 8192] : domain,
    change === 'order' ? { ...layout, rows: [...rows].reverse() } : layout, next, base);
  expect(moving.plan(base, true).weighed > 10).toBe(change !== 'tokens');
});

it('retains only live window rows and stores single-line pixels without scores or owners', () => {
  const { layout, paint } = fixture(150);
  const moving = createTimelineMoving(10);
  moving.update('r', domain, layout, paint, base);
  const first = moving.plan(base, true);
  const second = moving.plan({ ...base, scroll: 24 }, true);
  if (first.kind !== 'windows' || second.kind !== 'windows') throw new Error('Expected windows');
  for (const { records } of second.windows) {
    expect([...records.keys()]).toEqual([1]);
    const row = records.get(1);
    expect(row?.pixels.byteLength).toBe(1032);
    expect(row).not.toHaveProperty('scores');
    expect(row).not.toHaveProperty('owners');
  }
  for (const { records } of first.windows) expect([...records.keys()]).toEqual([0]);
  const deadline = () => false;
  moving.warm(deadline);
  expect(moving.size()).toBeLessThanOrEqual(40);
  moving.clear();
  expect(moving.size()).toBe(0);
});

it('samples independent winners for seeded overlapping bars over zoom, pan and scroll', () => {
  let seed = 5013;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const bars = Array.from({ length: 460 }, (_, i) => {
    const row = i % 2, start = Math.floor(random() * 4080 * 8) / 8;
    return { row, start, end: start + (i % 4 ? random() * 16 : 0.125), color: i % 3 };
  }).sort((a, b) => a.start - b.start);
  const chunk: TimelineChunk = {
    key: 'a', from: 0, to: 4096, carried: 0, start: Float64Array.from(bars, bar => bar.start), end: Float64Array.from(bars, bar => bar.end), barId: String,
  };
  const layout = layoutTimeline({ revision: 'r', domain, chunks: [chunk] }, { rows, placements: new Map([['a', { row: Uint32Array.from(bars, bar => bar.row) }]]) });
  const paint: TimelinePaint = {
    colorOf: new Map([['a', Uint8Array.from(bars, bar => bar.color)]]),
    palette: [0, 1, 2].map(i => ({ colorToken: 'chart-series-1', label: String(i), emphasis: i === 2 })),
  };
  const moving = createTimelineMoving(30);
  const initial = { ...base, columns: 240, dpr: 2, height: 4, rowHeight: 4 };
  moving.update('r', domain, layout, paint, initial);
  for (let turn = 0; turn < 24; turn++) {
    const row = turn % 2;
    const length = 500 + Math.floor(random() * 3500);
    const from = Math.floor(random() * (4096 - length));
    const frame = { ...initial, scroll: row * 4, view: [from, from + length] as const };
    const grid = { domain, width: 240 };
    const plan = moving.plan(frame, true);
    if (plan.kind !== 'windows') continue;
    const previous = moving.plan(frame, true);
    expect(previous.weighed).toBeLessThanOrEqual(30);
    const places = windowsIn(grid, plan.level, frame.view);
    const shown = plan.row(row);
    const results: number[] = [];
    for (let x = 0; x < grid.width; x++) {
      const at = plan.windows.findIndex(window => x >= window.left && x < window.right);
      const { left, right, edge } = itemAt(plan.windows, at);
      const made = windowTime(grid, itemAt(places, at)).made, width = WINDOW_STEPS + 2 * edge;
      const step = edge + Math.floor((x + 0.5 - left) * WINDOW_STEPS / (right - left));
      const dpr = frame.dpr / Math.SQRT2, least = Math.round(1.5 * dpr), scale = width / (made[1] - made[0]);
      let lighter = false, rank = 0, winner = -1;
      for (const [i, bar] of bars.entries()) {
        if (bar.row !== row || bar.start > made[1] || bar.end < made[0]) continue;
        const start = (bar.start - made[0]) * scale, end = (bar.end - made[0]) * scale;
        const nominal = Math.round(start), length = Math.round(end) - nominal;
        const left = Math.min(nominal, width - least), right = Math.ceil(left + Math.max(least, length - (length / dpr >= 6 ? dpr : 0)));
        const lit = step >= left && step < Math.max(least, right);
        const cover = Math.max(0, Math.min(end, step + 1) - Math.max(start, step));
        const emphasis = bar.color === 2;
        if (!lit && (emphasis || cover === 0)) continue;
        lighter ||= lit;
        const score = ((emphasis ? 2 ** 22 : cover ? Math.max(1, Math.round(cover * (2 ** 22 - 1))) : 0) * 256) + bar.color + 1;
        if (score >= rank) { rank = score; winner = i; }
      }
      results.push(lighter ? winner : -1);
    }
    const owners = results.map((_, x) => barAt(shown, (x + 0.5) / frame.dpr, 2)?.bar ?? -1);
    expect(owners).toEqual(results);
    expect(Array.from(shown.pixels)).toEqual(results.map(i => i < 0 ? 0 : itemAt(bars, i).color + 1));
    const exact = drawStrip(layout, paint, frame);
    const reach = Math.ceil(3 * (domain[1] - domain[0]) * (grid.width / WINDOW_STEPS) / (length * 2 ** plan.level));
    for (let x = reach; x < grid.width - reach; x++) {
      if (exact.pixels[x] === 3) expect(shown.pixels.subarray(x - reach, x + reach + 1).includes(3)).toBe(true);
    }
  }
});

it('draws adjacent windows without smoothing and clips the transparent pass to whole device pixels', () => {
  const { layout, paint } = fixture(150);
  const moving = createTimelineMoving(10);
  const frame = { ...base, view: [123.25, 3345.75] as const };
  moving.update('r', domain, layout, paint, frame);
  const plan = moving.plan(frame, true);
  if (plan.kind !== 'windows') throw new Error('Expected windows');
  const putImageData = vi.fn();
  class Image {
    data: Uint8ClampedArray;
    constructor(width: number, height: number) { this.data = new Uint8ClampedArray(width * height * 4); }
  }
  const saved = globalThis.ImageData;
  globalThis.ImageData = Image as typeof ImageData;
  const mock = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ putImageData } as unknown as CanvasRenderingContext2D);
  const drawImage = vi.fn(), rect = vi.fn(), noop = () => {};
  const destination = { save: noop, restore: noop, beginPath: noop, setTransform: noop, rect, clip: noop, drawImage, imageSmoothingEnabled: true };
  try {
    const sheets = createWindowSheets();
    const origin = 176;
    const colors = { bars: Uint32Array.of(0, 0xFF123456), ground: 0xFF654321 };
    sheets.draw(destination as unknown as CanvasRenderingContext2D, origin, frame, plan.windows, colors, 0, frame.columns, false);
    const edges = drawImage.mock.calls.map(([, , , source, , left, , width]: number[]) => {
      expect(width).toBeGreaterThanOrEqual(source!);
      expect(Number.isInteger(left) && Number.isInteger(width)).toBe(true);
      return [left!, left! + width!];
    });
    expect(edges.length).toBeGreaterThan(1);
    for (let i = 1; i < edges.length; i++) expect(edges[i]?.[0]).toBe(edges[i - 1]?.[1]);
    expect(destination.imageSmoothingEnabled).toBe(false);
    sheets.draw(destination as unknown as CanvasRenderingContext2D, origin, frame, plan.windows, colors, 0, 50, true);
    expect(rect).toHaveBeenLastCalledWith(176, 0, 50, 24);
    expect(mock).toHaveBeenLastCalledWith('2d', { alpha: true });
    const image = putImageData.mock.lastCall?.[0] as Image;
    expect(new Uint32Array(image.data.buffer)).toContain(0);

    const resized = { ...frame, columns: frame.columns - 1 };
    const resizedPlan = moving.plan(resized, true);
    if (resizedPlan.kind !== 'windows') throw new Error('Expected resized windows');
    putImageData.mockClear();
    drawImage.mockClear();
    sheets.draw(destination as unknown as CanvasRenderingContext2D, origin, resized, resizedPlan.windows,
      { bars: colors.bars.slice(), ground: colors.ground }, 0, resized.columns, false);
    expect(drawImage).toHaveBeenCalled();
    expect(putImageData).not.toHaveBeenCalled();
  } finally {
    globalThis.ImageData = saved;
    mock.mockRestore();
  }
});

it.each(['add', 'replace', 'remove'] as const)('invalidates carried time on chunk %s and retains an untouched window', event => {
  const { layout: sample, paint } = fixture(150);
  const original = itemAt(sample.chunks, 0);
  const chunk = { ...original.chunk, from: 1310, start: original.chunk.start.map(x => 1310 + x / 2), end: original.chunk.end.map(x => 1310 + x / 2) };
  const layout = layoutTimeline({ revision: 'r', domain, chunks: [chunk] }, { rows, placements: new Map([['a', original.placement]]) });
  const moving = createTimelineMoving(10);
  const carried: TimelineChunk = { key: 'carried', from: 1300, to: 1310, carried: 1, start: Float64Array.of(1), end: Float64Array.of(1301), barId: () => 'carried' };
  const withChunk = layoutTimeline({ revision: 'r', domain, chunks: [carried] }, { rows, placements: new Map([['carried', { row: Uint32Array.of(0) }]]) });
  const added = { ...layout, chunks: [...withChunk.chunks, ...layout.chunks] };
  const replaced = { ...layout, chunks: [...withChunk.chunks.map(part => ({
    ...part, chunk: { ...part.chunk, key: 'replacement' },
  })), ...layout.chunks] };
  moving.update('r', domain, event === 'add' ? layout : added, paint, base);
  const before = moving.plan(base, true);
  moving.update('r', domain, event === 'remove' ? layout : event === 'replace' ? replaced : added, paint, base);
  const after = moving.plan(base, true);
  if (before.kind !== 'windows' || after.kind !== 'windows') throw new Error('Expected windows');
  expect(after.windows[0]?.records === before.windows[0]?.records).toBe(false);
  expect(after.windows.at(-1)?.records === before.windows.at(-1)?.records).toBe(true);
});

it.each([1, 1.25, 2, 3, 6])('keeps an own-level least-width bar within the step bounds at DPR %s', dpr => {
  const { layout, paint } = fixture(1);
  const moving = createTimelineMoving(0);
  const frame: StripFrame = { ...base, view: [0, 2304], columns: 2048, dpr };
  moving.update('r', domain, layout, paint, frame);
  const plan = moving.plan(frame, true);
  if (plan.kind !== 'windows') throw new Error('Expected windows');
  expect(plan.level).toBe(1);
  const shown = plan.row(0), exact = drawStrip(layout, paint, frame);
  const start = shown.pixels.indexOf(1), end = shown.pixels.lastIndexOf(1) + 1;
  const k = Math.max(1, Math.round(1.5 * dpr / Math.SQRT2));
  expect(Math.abs(start - exact.pixels.indexOf(1))).toBeLessThanOrEqual(2);
  expect(end - start).toBeGreaterThanOrEqual(k - 1);
  expect(end - start).toBeLessThanOrEqual(2 * k + 1);
});

it('restores the emphasized mark whose coarser step begins at the right edge', () => {
  const dense = fixture(150, 1);
  const mark: TimelineChunk = { key: 'mark', from: 160, to: 164, carried: 0, start: Float64Array.of(163.75), end: Float64Array.of(163.8125), barId: () => 'mark' };
  const markLayout = layoutTimeline({ revision: 'r', domain, chunks: [mark] }, { rows, placements: new Map([['mark', { row: Uint32Array.of(1) }]]) });
  const layout = { ...dense.layout, chunks: [...dense.layout.chunks, ...markLayout.chunks] };
  const paint: TimelinePaint = {
    palette: [{ label: 'ordinary', colorToken: 'chart-series-1', emphasis: false }, { label: 'mark', colorToken: 'chart-series-2', emphasis: true }],
    colorOf: new Map([['mark', Uint8Array.of(1)]]),
  };
  const frame = { ...base, columns: 1024, height: 48, view: [100, 164] as const };
  const moving = createTimelineMoving(0);
  moving.update('r', domain, layout, paint, frame);
  const picture = moving.plan(frame, true);
  if (picture.kind !== 'windows') throw new Error('Expected windows');
  expect(picture.level).toBe(0);
  expect(picture.row(1).pixels.includes(2)).toBe(false);
  expect(moving.plan(frame, false).kind).toBe('exact');
  const exact = drawStrip(layout, paint, frame);
  expect(barAt(exact, 1021, 30)?.chunk.barId(0)).toBe('mark');
});

it('records the right-edge emphasis limit at DPR 3 when the exact mark is five pixels wide', () => {
  const dense = fixture(150, 1), domain: [number, number] = [0, 3072];
  const mark: TimelineChunk = { key: 'mark', from: 3071, to: 3072, carried: 0, start: Float64Array.of(3071.875), end: Float64Array.of(3071.9375), barId: () => 'mark' };
  const received = layoutTimeline({ revision: 'r', domain, chunks: [mark] }, { rows, placements: new Map([['mark', { row: Uint32Array.of(1) }]]) });
  const layout = { ...dense.layout, chunks: [...dense.layout.chunks, ...received.chunks] };
  const paint: TimelinePaint = {
    palette: [{ label: 'ordinary', colorToken: 'chart-series-1', emphasis: false }, { label: 'mark', colorToken: 'chart-series-2', emphasis: true }],
    colorOf: new Map([['mark', Uint8Array.of(1)]]),
  };
  const frame = { ...base, columns: 3072, dpr: 3, height: 48, view: domain };
  const moving = createTimelineMoving(0);
  moving.update('r', domain, layout, paint, frame);
  const picture = moving.plan(frame, true);
  if (picture.kind !== 'windows') throw new Error('Expected windows');
  const exact = drawStrip(layout, paint, frame);
  expect(barAt(exact, (3067 + 0.5) / 3, 32)?.chunk.barId(0)).toBe('mark');
  expect(picture.row(1).pixels.subarray(3064, 3071).includes(2)).toBe(false);
});

it('stores scores when a row gains split lines and drops them when it returns to one line', () => {
  const { layout, paint } = fixture(150);
  const extra: TimelineChunk = { key: 'extra', from: 5, to: 6, carried: 0, start: Float64Array.of(5), end: Float64Array.of(24), barId: () => 'extra' };
  const extraLayout = layoutTimeline({ revision: 'r', domain, chunks: [extra] }, { rows, placements: new Map([['extra', { row: Uint32Array.of(0) }]]) });
  const overlap = { ...layout, chunks: [...extraLayout.chunks, ...layout.chunks] };
  const moving = createTimelineMoving(10);
  const low = { ...base, height: 4, rowHeight: 4 };
  moving.update('r', domain, overlap, paint, low);
  const before = moving.plan(low, true), taller = moving.plan(base, true);
  if (before.kind !== 'windows' || taller.kind !== 'windows') throw new Error('Expected windows');
  const original = before.windows[0]?.records.get(0);
  const split = taller.windows[0]?.records.get(0);
  expect(original?.lines).toHaveLength(1);
  expect(split?.lines.length).toBeGreaterThan(1);
  expect(split?.scores?.byteLength).toBe((split?.pixels.byteLength ?? 0) * 4);
  expect(split).not.toHaveProperty('owners');
  const after = moving.plan(low, true);
  expect(after.kind === 'windows' && after.windows[0]?.records.get(0)).not.toHaveProperty('scores');
});

type ReferenceBar = { id: string; from: number; to: number; color: number; row: string };
type ReferenceLine = { bar: ReferenceBar; order: number; line: number; count: number };

function referenceLines(bars: ReferenceBar[], height: number): ReferenceLine[] {
  const lines: ReferenceLine[] = [];
  let group: ReferenceLine[] = [], ends: number[] = [];
  const close = () => {
    for (const entry of group) {
      lines.push(height >= 4 * ends.length ? { ...entry, count: ends.length } : { ...entry, line: 0, count: 1 });
    }
    group = [];
    ends = [];
  };
  for (const [order, bar] of bars.entries()) {
    if (ends.every(end => end <= bar.from)) close();
    const free = ends.findIndex(end => end <= bar.from);
    const line = free < 0 ? ends.length : free;
    ends[line] = bar.to;
    group.push({ bar, order, line, count: 1 });
  }
  close();
  return lines;
}

/** How far two orders of floating point can put the same edge apart, in columns. */
const HALF = 1e-6;

/** An edge on exactly half a column rounds up, or down when `halfDown` says so. Nothing else depends on it. */
function referenceRaster(lines: ReferenceLine[], view: readonly [number, number], width: number, dpr: number, row: number, frame: StripFrame, flags: readonly boolean[], halfDown = false) {
  const inset = Math.round(frame.rowHeight * 0.05 * frame.dpr);
  const top = Math.round((row * frame.rowHeight - frame.scroll) * frame.dpr) + inset;
  const bottomGap = Math.max(inset, frame.rowHeight * frame.dpr >= 8 ? 1 : 0);
  const bottom = Math.round(((row + 1) * frame.rowHeight - frame.scroll) * frame.dpr) - bottomGap;
  const height = Math.max(1, bottom - top);
  const least = Math.max(1, Math.round(1.5 * dpr));
  const scale = width / (view[1] - view[0]);
  const rasterX = (time: number) => (time - view[0]) * scale;
  const nearest = (at: number) => Math.abs(at - Math.floor(at) - 0.5) < HALF ? Math.floor(at) + Number(!halfDown) : Math.round(at);
  const candidates = lines.filter(({ bar }) => bar.from <= view[1] && bar.to >= view[0]).map(entry => {
    const start = rasterX(entry.bar.from), end = rasterX(entry.bar.to);
    const length = nearest(end) - nearest(start);
    const left = Math.min(nearest(start), width - least);
    const right = Math.max(least, Math.ceil(left + Math.max(least, length - (length / dpr >= 6 ? dpr : 0))));
    const y = Math.round(height * entry.line / entry.count);
    const next = Math.round(height * (entry.line + 1) / entry.count);
    return { ...entry, start, end, left, right, y, endY: y + Math.max(1, next - y - Number(entry.line + 1 < entry.count)) };
  });

  const edges = [...new Set(candidates.flatMap(({ y, endY }) => [top + y, top + endY]))].sort((a, b) => a - b);
  let bandIndex = -1;
  const bandFor = Array.from({ length: Math.round(frame.height * frame.dpr) }, (_, y) => {
    while ((edges[bandIndex + 1] ?? Infinity) <= y) bandIndex++;
    return bandIndex;
  });
  const bands = edges.map(() => new Array<ReferenceBar | null | undefined>(width));
  const read = (x: number, y: number) => {
    const band = bands[bandFor[y] ?? -1];
    if (!band) return undefined;
    if (band[x] !== undefined) return band[x] ?? undefined;

    const byLine = new Map<string, { lit: boolean; rank: number; order: number; bar: ReferenceBar }>();
    for (const { bar, order, line, count, start, end, left, right, y: from, endY } of candidates) {
      if (y - top < from || y - top >= endY) continue;
      const lit = x >= left && x < right;
      const cover = Math.max(0, Math.min(end, x + 1) - Math.max(start, x));
      const emphasized = flags[bar.color];
      if (!lit && (emphasized || cover === 0)) continue;
      const rank = (emphasized ? 2 ** 22 : cover ? Math.max(1, Math.round(cover * (2 ** 22 - 1))) : 0) * 256 + bar.color;
      const key = `${count}:${line}`;
      const previous = byLine.get(key);
      if (!previous || previous.rank <= rank) byLine.set(key, { lit: lit || previous?.lit === true, rank, order, bar });
      else if (lit) previous.lit = true;
    }
    const winner = [...byLine.values()].filter(entry => entry.lit).sort((a, b) => b.rank - a.rank || b.order - a.order)[0]?.bar;
    band[x] = winner ?? null;
    return winner;
  };
  return Object.assign(read, { edges });
}

it('lets the half-column choice of the reference move a tied edge and nothing else', () => {
  const frame: StripFrame = { ...base, columns: 200, rowHeight: 4, height: 4 };
  const read = (bars: [number, number][], halfDown: boolean) => {
    const lines = referenceLines(bars.map(([from, to], i) => ({ id: String(i), from, to, color: i, row: 'r' })), 4);
    const raster = referenceRaster(lines, [0, 200], 200, 1, 0, frame, [false, false], halfDown);
    return Array.from({ length: 200 }, (_, x) => raster(x, 1)?.id);
  };
  // Both cover three quarters of column 100: the later colour wins, whichever way halves go.
  const even: [number, number][] = [[99.25, 100.75], [100.25, 101.75]];
  expect(read(even, true)).toEqual(read(even, false));
  expect(read(even, true)[100]).toBe('1');
  expect(read([[27.5, 28]], false).indexOf('0')).toBe(28);
  expect(read([[27.5, 28]], true).indexOf('0')).toBe(27);
});

function referenceWeight(bars: ReferenceBar[], [from, to]: StripFrame['view']) {
  const first = bars.findIndex(bar => bar.to >= from);
  if (first < 0) return 0;
  const stop = bars.findIndex((bar, i) => i >= first && bar.from > to);
  return stop < 0 ? bars.length - first : stop - first + 1;
}

function checkRemovedOverlap(offset: number) {
  const domain: [number, number] = [0, 2048];
  const frame = { ...base, columns: 2048, rowHeight: 4, height: 4, view: domain };
  const starts = Float64Array.from([10, 20, 30, 40, 1500 + offset]);
  const original: TimelineChunk = { key: 'a', from: 0, to: 1510 + offset, carried: 0, start: starts, end: starts.map(start => start + 20), barId: i => `original-${i}` };
  original.end.set([15, 25, 35, 45]);
  const overlap: TimelineChunk = { key: 'b', from: 1510 + offset, to: 2048, carried: 0, start: Float64Array.of(1510 + offset), end: Float64Array.of(1530 + offset), barId: () => 'overlap' };
  const placements = new Map([['a', { row: new Uint32Array(5) }], ['b', { row: new Uint32Array(1) }]]);
  const paint: TimelinePaint = { palette: [], colorOf: new Map() };
  const moving = createTimelineMoving(1);
  const layout = (chunks: TimelineChunk[]) => layoutTimeline({ revision: 'r', domain, chunks }, { rows, placements });
  moving.update('r', domain, layout([original, overlap]), paint, frame);
  const before = moving.plan(frame, true);
  moving.update('r', domain, layout([original]), paint, frame);
  const after = moving.plan(frame, true);
  if (before.kind !== 'windows' || after.kind !== 'windows') throw new Error('Expected two windows');
  // The old overlap invalidates even the distant, unsplit record when its chunk goes away.
  expect(after.windows[0]?.records).not.toBe(before.windows[0]?.records);
}

const commands = ['zoom', 'pan', 'scroll', 'height', 'all', 'add', 'replace', 'remove', 'same colors', 'colors',
  'emphasis', 'tokens', 'order', 'domain', 'width', 'DPR', 'box height', 'slice', 'rest', 'pan pixels', 'pan fraction'] as const;

// One scene for each seed: several in one test pass the time limit on a slow machine.
it.each(Array.from({ length: 12 }, (_, i) => 5013 + i))('matches independent device pixels, sheet colors, hits and work through randomized timeline commands (seed %s)', seed => {
  fc.assert(fc.property(
    fc.shuffledSubarray([...commands], { minLength: commands.length }),
    fc.array(fc.constantFrom(...commands), { minLength: 4, maxLength: 10 }),
    fc.integer({ min: 0, max: 15 }),
    fc.constantFrom(0, 1_794_790_800_000),
    fc.constantFrom(1120, 1519, 1700),
    fc.constantFrom(1.1, 1.25, 1.5, 2),
    (ordered, extra, offset, epoch, cssWidth, ratio) => {
      const absolute = (from: number, to: number): [number, number] => [epoch + from, epoch + to];
      const ids = ['dense', 'few', 'empty', 'next'];
      const dense: ReferenceBar[] = Array.from({ length: 30 }, (_, i) => {
        const from = i * 13 + offset;
        return { id: `a${i}`, from, to: from + (i % 5 === 0 ? 32 : i % 3 === 0 ? 0.125 : 4), row: ids[i % 7 === 0 ? 3 : 0]!, color: i % 3 };
      });
      dense.push({ id: 'alone', from: 150, to: 165, row: 'few', color: 1 });
      const carried = { id: 'carry', from: 370, to: 480, row: 'dense', color: 1 };
      dense.push(carried);
      const baseBars = dense.sort((a, b) => a.from - b.from);
      const carriedOnly = { id: 'carry-only', from: 398, to: 457, row: 'few', color: 2 };
      const later = (shift: number) => [carried, carriedOnly, ...Array.from({ length: 8 }, (_, i) => ({
        id: `b${i}`, from: 416 + i * 24 + shift, to: 438 + i * 24 + shift, row: 'dense', color: i % 3,
      }))];

      const part = (key: string, bars: ReferenceBar[], from: number, to: number, carried: number) => {
        const chunk: TimelineChunk = { key, from: epoch + from, to: epoch + to, carried, start: Float64Array.from(bars, bar => epoch + bar.from),
          end: Float64Array.from(bars, bar => epoch + bar.to), barId: i => bars[i]!.id };
        return { bars, chunk, colors: Uint8Array.from(bars, bar => bar.color) };
      };
      const a = part('a', baseBars, 0, 416, 0);
      let b: ReturnType<typeof part> | undefined;
      let widthCss: number = cssWidth;
      let domain: [number, number] = absolute(0, 768), frame: StripFrame = { view: domain, columns: Math.round(widthCss * ratio), height: 33, rowHeight: 12, scroll: 0, dpr: ratio };
      let order = [...ids], layout: ReturnType<typeof layoutTimeline> | undefined;
      const positions = new Map<ReturnType<typeof part>, { row: Uint32Array }>();
      const placementOf = (source: ReturnType<typeof part>) => {
        let placement = positions.get(source);
        if (!placement) {
          placement = { row: Uint32Array.from(source.bars, bar => order.indexOf(bar.row)) };
          positions.set(source, placement);
        }
        return placement;
      };
      const palette: TimelinePaint['palette'][number][] = [0, 1, 2].map(i => ({ label: String(i), colorToken: 'chart-series-1', emphasis: i === 2 }));
      const newPaint = (): TimelinePaint => ({ palette, colorOf: new Map((b ? [a, b] : [a]).map(source => [source.chunk.key, source.colors])) });
      let paint = newPaint();
      const limit = 8, moving = createTimelineMoving(limit);
      const create = windowCache.createWindows;
      let values: ReturnType<typeof create>['values'] | undefined;
      const caches = vi.spyOn(windowCache, 'createWindows').mockImplementation((...args) => {
        const cache = create(...args);
        values = cache.values;
        return cache;
      });
      const draws = vi.spyOn(stripPainter, 'drawStrip');
      vi.stubGlobal('ImageData', class { data: Uint8ClampedArray; constructor(width: number, height: number) { this.data = new Uint8ClampedArray(width * height * 4); } });
      const images = new Map<HTMLCanvasElement, Uint32Array>();
      const contexts = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
        return { putImageData: ({ data }: ImageData) => { images.set(this, new Uint32Array(data.buffer)); } } as unknown as CanvasRenderingContext2D;
      });
      const sheets = createWindowSheets();
      let prior: ReturnType<typeof drawStrip> | undefined;
      let rest: { start: number; span: number; width: number } | undefined;
      const testedPans = new Set<string>();
      try {
        for (const command of ['initial', 'add', 'replace', 'remove', 'rest scale', 'rest', 'pan pixels', 'pan fraction', 'width', 'rest', 'box height', 'rest', ...ordered, ...extra] as const) {
          const previousLayout = layout, oldPaint = paint;
          switch (command) {
            case 'rest scale': frame = { ...frame, view: absolute(150, 150 + Math.round(widthCss * frame.dpr) / 8) }; break;
            case 'pan pixels': case 'pan fraction': {
              const shift = command === 'pan pixels' ? 4 : 4.0625;
              if (frame.view[1] + shift <= domain[1]) frame = { ...frame, view: [frame.view[0] + shift, frame.view[1] + shift] };
              break;
            }
            case 'zoom': frame = { ...frame, view: absolute(96, 330) }; break;
            case 'pan': frame = { ...frame, view: absolute(265, 501) }; break;
            case 'scroll': frame = { ...frame, scroll: (frame.scroll + frame.rowHeight) % (3 * frame.rowHeight) }; break;
            case 'height': frame = { ...frame, rowHeight: frame.rowHeight >= 12 ? 4 : 16, scroll: 0 }; break;
            case 'all': frame = { ...frame, rowHeight: Math.max(4, frame.height / order.length), scroll: 0 }; break;
            case 'add': b = part('b', later(0), 416, 768, 2); break;
            case 'replace': b = part('b', later(6), 416, 768, 2); break;
            case 'remove': b = undefined; break;
            case 'colors': a.colors = a.colors.map(color => (color + 1) % 3); paint = newPaint(); break;
            case 'same colors': paint = newPaint(); break;
            case 'emphasis': palette[1]!.emphasis = !palette[1]!.emphasis; paint = newPaint(); break;
            case 'tokens': palette[0]!.colorToken = 'chart-series-3'; paint = newPaint(); break;
            case 'order': order = [...order.slice(1), order[0]!]; positions.clear(); break;
            case 'domain': domain = absolute(0, domain[1] - epoch === 768 ? 832 : 768); break;
            case 'width': widthCss = widthCss === cssWidth ? cssWidth + 480 : cssWidth; break;
            case 'DPR': frame = { ...frame, dpr: frame.dpr === ratio ? (ratio === 2 ? 1.1 : 2) : ratio }; break;
            case 'box height': frame = { ...frame, height: frame.height === 33 ? 19 : 33 }; break;
            default: break;
          }
          if (!previousLayout || command === 'add' || command === 'replace' || command === 'remove' || command === 'order' || command === 'domain') {
            const sources = b ? [a, b] : [a];
            layout = layoutTimeline({ revision: 'r', domain, chunks: sources.map(source => source.chunk) }, {
              rows: order.map(id => ({ id, label: id })),
              placements: new Map(sources.map(source => [source.chunk.key, placementOf(source)])),
            });
            if (command === 'add' || command === 'replace' || command === 'remove') paint = newPaint();
          }
          if (!layout) throw new Error('Expected a layout');
          if (oldPaint !== paint || previousLayout !== layout) prior = undefined;
          if (command === 'domain' || command === 'DPR' || command === 'order') rest = undefined;
          moving.update('r', domain, layout, paint, frame);
          const standing = command === 'rest' || command === 'slice';
          const bars = order.map(id => (b ? [a, b] : [a]).flatMap(source => source.bars.flatMap((bar, i) =>
            bar.row === id && !(source === b && i === 0) ? [{ ...bar, color: source.colors[i]! }] : [])));
          const rowLines = bars.map(row => referenceLines(row, frame.rowHeight));
          frame = { ...frame, columns: Math.round(widthCss * frame.dpr) };
          const width = Math.round(widthCss * frame.dpr), height = Math.round(frame.height * frame.dpr);
          const flags = palette.map(entry => entry.emphasis);
          const relative: [number, number] = [frame.view[0] - epoch, frame.view[1] - epoch];
          const exact = rowLines.map((lines, row) => referenceRaster(lines, relative, width, frame.dpr, row, frame, flags));
          draws.mockClear();
          const previousWindows = new Map(Array.from(values?.() ?? [], ({ place, value }) =>
            [`${place.level}:${place.index}`, value as MovingWindow['records']]));
          const plan = moving.plan(frame, !standing, prior);
          const planned = [...draws.mock.calls];
          const weighted = draws.mock.results.reduce((sum, result) => sum + result.value.weighed, 0);
          const first = Math.floor(frame.scroll / frame.rowHeight), last = Math.min(order.length, Math.ceil((frame.scroll + frame.height) / frame.rowHeight));
          if (standing) expect(plan.kind).toBe('exact');
          if (plan.kind === 'exact') {
            const strip = drawStrip(layout, paint, frame, prior);
            if (!standing) expect(plan.weighed).toBe(weighted + strip.weighed);
            if (!standing) expect(plan.weighed).toBeLessThanOrEqual(limit);
            prior = strip;
            compare(() => strip, exact);
            if (standing) {
              const span = relative[1] - relative[0];
              const weight = bars.slice(first, last).reduce((total, row) => total + referenceWeight(row, [0, domain[1] - epoch]), 0);
              if (span >= domain[1] - epoch || weight <= limit) rest = undefined;
              else {
                const shift = rest && (relative[0] - rest.start) * width / rest.span;
                if (!rest || rest.span !== span || rest.width !== width || shift !== Math.round(shift!)) rest = { start: relative[0], span, width };
              }
              let boundaries = 0;
              moving.warm(() => command === 'slice' && ++boundaries > 3);
            }
          } else {
            expect(plan.weighed).toBe(weighted);
            for (const [i, [, , at, , , row]] of planned.entries()) {
              const shift = (at.viewOrigin ?? 0) - epoch;
              const local = bars[row!]!.map(bar => ({ ...bar, from: bar.from - shift, to: bar.to - shift }));
              expect(draws.mock.results[i]?.value.weighed).toBe(referenceWeight(local, at.view));
            }
            const span = domain[1] - epoch, viewSpan = relative[1] - relative[0];
            const heightClasses = bars.map(row => row.some((bar, i) =>
              row.slice(0, i).some(other => other.to > bar.from)) ? Math.max(1, Math.floor(frame.rowHeight / 4)) : 1);
            const referenceWindows = (level: number) => {
              const resting = level === RESTING_LEVEL ? rest : undefined;
              const start = resting?.start ?? 0;
              const step = resting ? resting.span / width : span / (1024 * 2 ** level);
              const windowMs = 1024 * step;
              const dpr = frame.dpr / (resting ? 1 : Math.SQRT2);
              const edge = Math.max(4, Math.round(1.5 * dpr));
              const result = [];
              for (let index = Math.floor((Math.max(0, relative[0]) - start) / windowMs);
                start + index * windowMs < Math.min(span, relative[1]); index++) {
                const column = index * 1024;
                if (start + (index + 1) * windowMs <= relative[0]) continue;
                const made = [start + (column - edge) * step, start + (column + 1024 + edge) * step] as const;
                const x = (column * step - (relative[0] - start)) * width / (resting?.span ?? viewSpan);
                const left = Math.round(x), right = resting ? left + 1024
                  : Math.round(((column + 1024) * step - relative[0]) * width / viewSpan);
                result.push({ index, made, left, right, edge, dpr });
              }
              return result;
            };
            const own = Math.floor(Math.log2(span * width / (1024 * viewSpan)));
            const coarsest = Math.floor(Math.log2(width / 1024));
            let level = rest?.width === width && Math.abs(viewSpan - rest.span) * width <= 0.001 * rest.span ? RESTING_LEVEL : own;
            let shown = referenceWindows(level);
            const cost = () => shown.reduce((total, { index, made }) => {
              const kept = previousWindows.get(`${level}:${index}`);
              for (let row = first; row < last; row++) {
                if (kept?.get(row)?.heightClass !== heightClasses[row]) total += referenceWeight(bars[row]!, made);
              }
              return total;
            }, 0);
            while (level !== coarsest && cost() > limit) {
              level = level === RESTING_LEVEL ? own : level - 1;
              shown = referenceWindows(level);
            }
            expect(plan.level).toBe(level);
            expect(plan.windows.map(({ left, right }) => [left, right])).toEqual(shown.map(({ left, right }) => [left, right]));
            if (weighted > limit) {
              expect(plan.level).toBe(coarsest);
              const expectedTimes = shown.map(({ made }) => made);
              const jobs = new Set<string>();
              for (const [, , at, , , row] of planned) {
                const index = expectedTimes.findIndex(([from, to]) => from === at.view[0] && to === at.view[1]);
                expect(index).toBeGreaterThanOrEqual(0);
                const kept = previousWindows.get(`${coarsest}:${shown[index]!.index}`)?.get(row!);
                const rowBars = bars[row!]!;
                const overlaps = rowBars.some((bar, i) => rowBars.slice(0, i).some(other => other.to > bar.from));
                const heightClass = overlaps ? Math.max(1, Math.floor(frame.rowHeight / 4)) : 1;
                expect(kept?.heightClass).not.toBe(heightClass);
                expect(jobs.has(`${at.view}:${row}`)).toBe(false);
                jobs.add(`${at.view}:${row}`);
              }
              draws.mockClear();
              expect(moving.plan(frame, true, prior).weighed).toBeLessThanOrEqual(limit);
            }
            const image = new Uint32Array(width * height);
            const ctx = {
              save() {}, restore() {}, setTransform() {}, beginPath() {}, rect() {}, clip() {},
              drawImage(canvas: HTMLCanvasElement, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number) {
                const source = images.get(canvas)!;
                for (let y = Math.max(0, dy); y < Math.min(height, dy + dh); y++) {
                  const line = sy + Math.floor((y + 0.5 - dy) * sh / dh);
                  for (let x = Math.max(0, dx); x < Math.min(width, dx + dw); x++) {
                    image[y * width + x] = source[line * canvas.width + sx + Math.floor((x + 0.5 - dx) * sw / dw)]!;
                  }
                }
              },
            };
            sheets.retain(plan.windows);
            sheets.draw(ctx as unknown as CanvasRenderingContext2D, 0,
              frame, plan.windows, { bars: Uint32Array.of(0, 1, 2, 3), ground: 0 }, 0, width, false);
            const stretched = (halfDown: boolean) => {
              const sample = shown.map(({ left, right, edge, made, dpr }) => ({
                left, right, edge, rows: rowLines.map((lines, row) => referenceRaster(lines, made, 1024 + 2 * edge, dpr, row, frame, flags, halfDown)),
              }));
              return order.map((_, row) => Object.assign((x: number, y: number) => {
                const window = sample.find(({ left, right }) => x >= left && x < right);
                if (!window) return undefined;
                return window.rows[row]!(window.edge + Math.floor((2 * (x - window.left) + 1) * 512 / (window.right - window.left)), y);
              }, { edges: sample.flatMap(({ rows }) => rows[row]!.edges) }));
            };
            // Accepted (ADR-0145): at the resting scale an edge on exactly half a column can round to either side.
            compare(plan.row, stretched(false), image, level === RESTING_LEVEL ? () => [stretched(true)] : undefined);
            if (level === RESTING_LEVEL && rest?.span === viewSpan) {
              const offsetPx = (relative[0] - rest.start) * width / rest.span;
              const integral = offsetPx === Math.round(offsetPx);
              const either = integral ? [false, true].map(halfDown => rowLines.map((lines, row) => referenceRaster(lines, relative, width, frame.dpr, row, frame, flags, halfDown))) : [];
              const margin = Math.round(1.5 * frame.dpr);
              for (let row = first; row < last; row++) {
                const strip = plan.row(row);
                for (const band of strip.bands) {
                  const y = Math.min(height - 1, band.top);
                  if (y < 0) continue;
                  for (let x = margin; x < width - margin; x++) {
                    const color = image[y * width + x] ?? 0;
                    const expected = (dx: number) => (exact[row]!(x + dx, y)?.color ?? -1) + 1;
                    if (!(color === expected(0) || (!integral && (color === expected(-1) || color === expected(1))) || either.some(read => color === (read[row]!(x, y)?.color ?? -1) + 1))) {
                      expect.fail(`${command} rest scale differs from exact at ${x},${y}`);
                    }
                  }
                }
              }
              testedPans.add(integral ? 'whole' : 'fractional');
            }
            const step = level === RESTING_LEVEL ? 1 : span * width / (1024 * viewSpan * 2 ** level);
            const reach = Math.ceil(3 * step), edge = Math.max(reach, Math.round(1.5 * frame.dpr));
            for (let y = 0; y < height; y++) for (let x = edge; x < width - edge; x++) {
              if (exact.slice(first, last).some(read => flags[read(x, y)?.color ?? -1])) {
                const nearby = image.subarray(y * width + x - reach, y * width + x + reach + 1);
                if (!nearby.some(value => value > 0 && flags[value - 1])) expect.fail(`${command} lost emphasis near ${x},${y}`);
              }
            }
          }

          function compare(stripFor: (row: number) => Strip, expected: typeof exact, image?: Uint32Array, others?: () => (typeof exact)[]) {
            let either: (typeof exact)[] | undefined;
            for (let row = first; row < last; row++) {
              const strip = stripFor(row);
              const top = Math.max(0, Math.round((row * frame.rowHeight - frame.scroll) * frame.dpr));
              const bottom = Math.min(height, Math.round(((row + 1) * frame.rowHeight - frame.scroll) * frame.dpr));
              // Lines between two edges are copies, in the picture and in the reference: the lines beside the edges of both tell all.
              const edges = [...expected[row]!.edges, ...strip.bands.flatMap(band => band.row === row ? [band.top, band.top + band.height] : [])];
              const lines = new Set([top, bottom - 1, ...edges.flatMap(at => [at - 1, at])].filter(y => y >= top && y < bottom));
              for (const y of lines) for (let x = 0; x < width; x++) {
                const winner = expected[row]!(x, y);
                const cssY = (y + Math.min(y + 1, frame.height * frame.dpr)) / (2 * frame.dpr);
                const cssX = (x + Math.min(x + 1, widthCss * frame.dpr)) / (2 * frame.dpr);
                const hit = barAt(strip, cssX, cssY);
                const color = winner ? winner.color + 1 : 0;
                const band = strip.bands.find(band => band.row === row && y >= band.top && y < band.top + band.height);
                const at = band ? winningPixel(strip, band, x) : -1;
                const actual = [hit?.chunk.barId(hit.bar), strip.pixels[at] ?? 0, image?.[y * width + x] ?? color];
                if (actual[0] !== winner?.id || actual[1] !== color || actual[2] !== color) {
                  either ??= others?.() ?? [];
                  if (either.some(read => {
                    const other = read[row]!(x, y), otherColor = other ? other.color + 1 : 0;
                    return actual[0] === other?.id && actual[1] === otherColor && actual[2] === otherColor;
                  })) continue;
                  expect(actual, `${command} row ${row} device pixel ${x},${y}`).toEqual([winner?.id, color, color]);
                }
              }
            }
          }
        }
        expect(testedPans).toEqual(new Set(['whole', 'fractional']));
        checkRemovedOverlap(offset);
      } finally {
        caches.mockRestore();
        draws.mockRestore();
        contexts.mockRestore();
        vi.unstubAllGlobals();
      }
    },
  ), { seed, numRuns: 1, endOnFailure: true });
}, 30_000);

it('keeps every source step at the least spans of a wide epoch plot', () => {
  const epoch = 1_794_790_800_000;
  const domain: [number, number] = [epoch, epoch + 2 ** 20];
  const chunk: TimelineChunk = { key: 'epoch', from: epoch, to: domain[1], carried: 0,
    start: new Float64Array(100).fill(epoch + 1), end: new Float64Array(100).fill(epoch + 1), barId: String };
  const layout = layoutTimeline({ revision: 'r', domain, chunks: [chunk] }, {
    rows: [rows[0]!], placements: new Map([[chunk.key, { row: new Uint32Array(100) }]]),
  });
  const frame: StripFrame = { ...base, columns: 4096, dpr: 2, view: [epoch + 1 / 4096, epoch + 1] };
  const moving = createTimelineMoving(20);
  moving.update('r', domain, layout, { colorOf: new Map(), palette: [] }, frame);
  moving.plan(frame, false);
  moving.warm(() => false);
  const plan = moving.plan({ ...frame, view: [epoch, epoch + 1] }, true);
  if (plan.kind !== 'windows') throw new Error('Expected moving windows');
  expect(plan.level).toBe(22);
  expect(plan.windows.map(({ left, right }) => right - left)).toEqual(Array(4).fill(1024));
});

it.each([0, 0.5])('keeps pan gaps at DPR 2 for a %s-column fractional offset', fraction => {
  const { layout, paint } = fixture(1250);
  const moving = createTimelineMoving(20);
  const frame: StripFrame = { ...base, columns: 2520, dpr: 2, view: [800, 2060] };
  moving.update('r', domain, layout, paint, frame);
  moving.plan(frame, false);
  moving.warm(() => false);
  const shift = (317 + fraction) / 2;
  const panned: StripFrame = { ...frame, view: [800 + shift, 2060 + shift] };
  const plan = moving.plan(panned, true);
  if (plan.kind !== 'windows') throw new Error('Expected moving windows');
  const actual = plan.row(0), exact = drawStrip(layout, paint, panned);
  expect(plan.weighed).toBeLessThanOrEqual(20);
  expect(plan.windows.map(({ left, right }) => right - left)).toEqual(Array(plan.windows.length).fill(1024));
  for (let x = 3; x < exact.width - 3; x++) {
    const owner = barAt(actual, (x + 0.5) / frame.dpr, 10);
    const candidates = fraction ? [x - 1, x, x + 1] : [x];
    if (!candidates.some(col => actual.pixels[x] === exact.pixels[col] &&
      owner?.bar === barAt(exact, (col + 0.5) / frame.dpr, 10)?.bar)) {
      expect.fail(`Pan disagrees with the exact raster at column ${x}`);
    }
  }
});

it('keeps resting windows for an integral pan and retires the scale after rest between steps', () => {
  const { layout, paint } = fixture(1250);
  const moving = createTimelineMoving(20);
  const frame: StripFrame = { ...base, columns: 2520, dpr: 2, view: [800, 2060] };
  const displaced = (shift: number): StripFrame => ({ ...frame, view: [800 + shift, 2060 + shift] });
  moving.update('r', domain, layout, paint, frame);
  const rest = (at: StripFrame) => { moving.plan(at, false); moving.warm(() => false); };
  const picture = (at: StripFrame) => {
    const plan = moving.plan(at, true);
    if (plan.kind !== 'windows') throw new Error('Expected moving windows');
    return plan;
  };
  rest(frame);
  const first = picture(frame);
  rest(displaced(0.5));
  expect(picture(displaced(0.5)).windows[0]?.records).toBe(first.windows[0]?.records);
  rest(displaced(0.75));
  expect(picture(displaced(0.75)).windows[0]?.records).not.toBe(first.windows[0]?.records);
});

it('falls back within budget on a long pan and weighs a newly visible oversized row once', () => {
  const { layout, paint } = fixture(1250);
  const moving = createTimelineMoving(20);
  const frame: StripFrame = { ...base, columns: 2520, dpr: 2, view: [400, 656] };
  moving.update('r', domain, layout, paint, frame);
  moving.plan(frame, false);
  moving.warm(() => false);
  expect(moving.plan({ ...frame, view: [420, 676] }, true)).toMatchObject({ kind: 'windows', level: RESTING_LEVEL });
  const far: StripFrame = { ...frame, view: [3200, 3456] };
  const fallback = moving.plan(far, true);
  expect(fallback.kind).toBe('windows');
  expect(fallback).not.toMatchObject({ level: RESTING_LEVEL });
  expect(fallback.weighed).toBeLessThanOrEqual(20);
  expect(moving.plan(far, true).weighed).toBeLessThanOrEqual(20);
  const scrolled = { ...far, scroll: 24 };
  const cold = moving.plan(scrolled, true);
  expect(cold).toMatchObject({ kind: 'windows', level: 1 });
  expect(cold.weighed).toBeGreaterThan(20);
  expect(moving.plan(scrolled, true).weighed).toBeLessThanOrEqual(20);
  expect(moving.plan({ ...frame, view: [400, 650] }, true)).not.toMatchObject({ level: RESTING_LEVEL });
});

it('prepares nothing for a light picture', () => {
  const { layout, paint } = fixture(1);
  const moving = createTimelineMoving(20), frame: StripFrame = { ...base, view: [400, 656] };
  moving.update('r', domain, layout, paint, frame);
  moving.plan(frame, false);
  expect(moving.warm(() => false)).toBe(false);
  expect(moving.size()).toBe(0);
});

it('prepares the levels while the whole time is in view, so the first zoom weighs no more than the budget', () => {
  const { layout, paint } = fixture(1250);
  const moving = createTimelineMoving(20);
  moving.update('r', domain, layout, paint, base);
  moving.plan(base, false);
  moving.warm(() => false);
  const zoomed = moving.plan({ ...base, view: [100, 4000] }, true);
  expect(zoomed.kind).toBe('windows');
  expect(zoomed.weighed).toBeLessThanOrEqual(20);
});

it('keeps the resting windows over whole-pixel drags of a day in epoch ms', () => {
  const epoch = 1_794_790_800_000, day: [number, number] = [epoch, epoch + 86_400_000];
  const start = Float64Array.from({ length: 1250 }, (_, i) => epoch + i * 69_000);
  const chunk: TimelineChunk = { key: 'day', from: epoch, to: day[1], start, end: start.map(at => at + 30_000), carried: 0, barId: String };
  const layout = layoutTimeline({ revision: 'r', domain: day, chunks: [chunk] }, {
    rows: [rows[0]!], placements: new Map([[chunk.key, { row: new Uint32Array(1250) }]]),
  });
  const paint: TimelinePaint = { palette: [], colorOf: new Map() }, moving = createTimelineMoving(20);
  let frame: StripFrame = { ...base, columns: 2368, dpr: 2, view: [epoch + 20_000_001 / 3, epoch + 200_000_001 / 3] };
  const rest = () => { moving.plan(frame, false); moving.warm(() => false); };
  moving.update('r', day, layout, paint, frame);
  rest();
  const recordsOf = () => {
    const plan = moving.plan(frame, true);
    if (plan.kind !== 'windows') throw new Error('Expected moving windows');
    expect(plan.level).toBe(RESTING_LEVEL);
    return plan.windows[0]?.records;
  };
  const first = recordsOf();
  for (const px of [7, 13, -9]) {
    const offset = px / (frame.columns / frame.dpr) * (frame.view[1] - frame.view[0]);
    frame = { ...frame, view: [frame.view[0] + offset, frame.view[1] + offset] };
    rest();
    expect(recordsOf()).toBe(first);
  }
});

it('keeps a mark at a half column within one column after a whole-column epoch pan', () => {
  const epoch = 1_794_790_800_000, domain: [number, number] = [epoch, epoch + 4096];
  const start = Float64Array.of(epoch + 85.271484375), end = start.slice();
  const chunk: TimelineChunk = { key: 'half', from: epoch, to: domain[1], start, end, carried: 0, barId: String };
  const layout = layoutTimeline({ revision: 'r', domain, chunks: [chunk] }, {
    rows: [rows[0]!], placements: new Map([[chunk.key, { row: new Uint32Array(1) }]]),
  });
  const paint: TimelinePaint = { palette: [], colorOf: new Map() };
  const span = 482.34375, shift = 60.67578125;
  const frame: StripFrame = { ...base, columns: 2520, dpr: 2, view: [epoch, epoch + span] };
  const moving = createTimelineMoving(0);
  moving.update('r', domain, layout, paint, frame);
  moving.plan(frame, false);
  moving.warm(() => false);
  const moved = { ...frame, view: [epoch + shift, epoch + span + shift] as const };
  const plan = moving.plan(moved, true);
  if (plan.kind !== 'windows') throw new Error('Expected windows');
  const exact = drawStrip(layout, paint, moved);
  const column = (start[0]! - moved.view[0]) * moved.columns / span;
  expect(column % 1).toBe(0.5);
  const movingPixels = plan.row(0).pixels;
  const firstMoving = movingPixels.indexOf(1), firstExact = exact.pixels.indexOf(1);
  expect(firstMoving).toBeGreaterThanOrEqual(0);
  expect(firstExact).toBeGreaterThanOrEqual(0);
  expect(Math.abs(firstMoving - firstExact)).toBeLessThanOrEqual(1);
  expect(movingPixels.lastIndexOf(1) - firstMoving).toBe(exact.pixels.lastIndexOf(1) - firstExact);
});

it.each(['scroll', 'row height', 'all rows', 'box height', 'tokens', 'colors', 'emphasis', 'query', 'domain', 'rows', 'width', 'DPR'] as const)(
  'applies the window validity rule to a prepared resting scale after %s', event => {
    const { layout } = fixture(1250);
    const palette: TimelinePaint['palette'][number][] = [{ colorToken: 'chart-series-1', label: 'A', emphasis: false }];
    const paint = { palette, colorOf: new Map<string, Uint8Array>() };
    const moving = createTimelineMoving(20);
    const standing: StripFrame = { ...base, columns: 2520, dpr: 2, height: 66, view: [800, 2060] };
    moving.update('r', domain, layout, paint, standing);
    moving.plan(standing, false);
    moving.warm(() => false);
    const picture = (at: StripFrame) => {
      const plan = moving.plan(at, true);
      if (plan.kind !== 'windows') throw new Error('Expected windows');
      return plan;
    };
    const before = picture(standing);
    expect(before.level).toBe(RESTING_LEVEL);

    const at = { ...standing };
    const nextPaint = { ...paint };
    const changedLayout = event === 'rows' ? { ...layout, rows: [...layout.rows].reverse() } : layout;
    if (event === 'scroll') { at.height = 24; at.scroll = 24; }
    if (event === 'row height') at.rowHeight = 18;
    if (event === 'all rows') at.rowHeight = at.height / 3;
    if (event === 'box height') at.height = 65;
    if (event === 'tokens') palette[0]!.colorToken = 'chart-series-2';
    if (event === 'colors') nextPaint.colorOf = new Map([['a', new Uint8Array(3750)]]);
    if (event === 'emphasis') palette[0]!.emphasis = true;
    if (event === 'width') at.columns += 20;
    if (event === 'DPR') { at.dpr = 1.5; at.columns = 1890; }
    moving.update(event === 'query' ? 'r2' : 'r', event === 'domain' ? [0, 8192] : domain, changedLayout, nextPaint, at);
    const after = picture(at);
    if (event === 'width') {
      expect(after.level).not.toBe(RESTING_LEVEL);
      expect(after.weighed).toBeLessThanOrEqual(20);
      expect(picture(standing).windows.map(window => window.records)).toEqual(before.windows.map(window => window.records));
      moving.plan(at, false);
      moving.warm(() => false);
      expect(picture(at).level).toBe(RESTING_LEVEL);
      expect(picture(standing).level).not.toBe(RESTING_LEVEL);
    } else if (event === 'scroll' || event === 'row height' || event === 'all rows' || event === 'box height' || event === 'tokens') {
      expect(after.level).toBe(RESTING_LEVEL);
      expect(after.windows).toHaveLength(before.windows.length);
      after.windows.forEach((window, index) => expect(window.records).toBe(before.windows[index]?.records));
    } else {
      expect(after.level).not.toBe(RESTING_LEVEL);
      expect(after.windows.some(window => before.windows.some(prior => prior.records === window.records))).toBe(false);
    }
  },
);
