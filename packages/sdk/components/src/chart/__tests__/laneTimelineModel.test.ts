import { afterEach, describe, expect, it, vi } from 'vitest';
import { fillVisibleRects, hitTest, laneWindow, prepareLanes, RectBuffer, segmentSummary, segmentText, visibleRects } from '../laneTimelineGeometry';
import { GUTTER, laneIndex, laneMarkCorners, ROW_HEIGHT } from '../laneTimelineModel';
import { timelineRowInset } from '../chartMarks';
import { createLaneStyle, paintFrame } from '../laneTimelineLod';
import { recordingContext, type Op } from './laneTimelineLod.helpers';
import { oldHitTest, oldPrepareLanes, oldVisibleRects, randomLanes, rng } from './laneTimelineOracle';
import { itemAt } from '../../itemAt';

afterEach(() => vi.restoreAllMocks());

describe('window query and paint order match the old linear scan', () => {
  it.each(Array.from({ length: 60 }, (_, seed) => seed))('seed %i', seed => {
    const random = rng(seed + 1000);
    const lanes = randomLanes(seed, 3 + (seed % 5), 40 + (seed % 7) * 25, { longShare: seed % 3 === 0 ? 0.05 : 0, spanning: seed % 4 === 0 });
    const model = prepareLanes(lanes, []); const old = oldPrepareLanes(lanes);
    for (let q = 0; q < 12; q++) {
      const a = random() * 1000 - 20; const view: [number, number] = [a, a + (q % 3 === 0 ? 0.5 : random() * 600) + 0.01];
      const width = 352 + Math.floor(random() * 900); const height = 24 + Math.floor(random() * 120); const scroll = Math.floor(random() * 40);
      const got = visibleRects(model, view, width, height, scroll); const want = oldVisibleRects(old, view, width, height, scroll);
      expect(got.map(r => [r.segment.id, r.index, r.x, r.y, r.width, r.height])).toEqual(want.map(r => [r.segment.id, r.index, r.x, r.y, r.width, r.height]));
    }
  });
  it('buffer API reports the same rects as the array form', () => {
    const model = prepareLanes(randomLanes(7, 4, 200), []); const buf = new RectBuffer();
    const view: [number, number] = [100, 400];
    const n = fillVisibleRects(model, view, 800, 96, 0, buf); const rects = visibleRects(model, view, 800, 96, 0);
    expect(n).toBe(rects.length);
    expect(Array.from({ length: n }, (_, i) => [buf.flat[i], buf.x[i], buf.width[i]])).toEqual(rects.map(r => [r.index, r.x, r.width]));
  });
});

describe('hit test matches the old reverse linear search', () => {
  it.each(Array.from({ length: 60 }, (_, seed) => seed))('seed %i', seed => {
    const random = rng(seed + 5000);
    const lanes = randomLanes(seed + 100, 4 + (seed % 4), 60 + (seed % 5) * 40, { longShare: seed % 3 === 0 ? 0.05 : 0 });
    const model = prepareLanes(lanes, []); const old = oldPrepareLanes(lanes);
    const view: [number, number] = seed % 2 ? [0, 1000] : [200, 200 + random() * 300 + 1];
    const width = 352 + Math.floor(random() * 800); const height = 24 * (2 + (seed % 3)) + 5; const scroll = seed % 5 === 0 ? 12 : 0;
    const rects = oldVisibleRects(old, view, width, height, scroll);
    const probe = (x: number, y: number) => expect(hitTest(model, view, width, height, scroll, x, y)?.index).toBe(oldHitTest(rects, x, y)?.index);
    for (let i = 0; i < 150; i++) probe(random() * (width + 20) - 10, random() * (height + 30) - 10);
    // Inclusive edges and rect corners (including sub-1.5px widths and the right-edge clamp).
    for (const rect of rects.slice(0, 80)) { probe(rect.x, rect.y); probe(rect.x + rect.width, rect.y + rect.height); probe(rect.x - 1e-9, rect.y); probe(rect.x + rect.width / 2, rect.y + rect.height); probe(width - 0.75, rect.y + 1); }
    for (let row = 0; row <= height / 24 + 1; row++) probe(GUTTER + 50, row * 24 - scroll); // row boundary
  });
  it('does not hit lanes outside the visible rows', () => {
    const model = prepareLanes(randomLanes(3, 6, 50), []);
    expect(hitTest(model, model.domain, 600, 24, 0, 300, 60)).toBeUndefined();
  });
});

describe('single-point domain at the Date limits matches the old clamp', () => {
  it.each([8.64e15, -8.64e15])('%s', t => {
    const lanes = [{ id: 'l', label: 'L', segments: [{ id: 's', start: t, end: t }] }];
    expect(prepareLanes(lanes, []).domain).toEqual(oldPrepareLanes(lanes).domain);
    expect(prepareLanes(lanes, []).domain.map(v => Math.abs(v) <= 8.64e15)).toEqual([true, true]);
  });
});

describe('window query cost', () => {
  const n = 200_000;
  const cases = [
    ['one early segment spanning the whole domain', (i: number, random: () => number) => (i === 0 ? { start: 0, end: n * 10 } : { start: i * 10, end: i * 10 + 5 + random() * 5 })],
    ['3% long segments', (i: number, random: () => number) => (random() < 0.03 ? { start: i * 10, end: i * 10 + 40_000 } : { start: i * 10, end: i * 10 + 5 + random() * 5 })],
    ['long segments that all end after the query (running max pinned by a spanning one)', (i: number) => (i === 0 ? { start: 0, end: 2_000_000 } : { start: i, end: i + 1_000_000 })],
  ] as const;
  it.each(cases)('%s: a narrow query scans a short span of a 200k lane', (_name, make) => {
    const random = rng(42);
    const segments = Array.from({ length: n }, (_, i) => ({ id: `s${i}`, ...make(i, random) }));
    const model = prepareLanes([{ id: 'a', label: 'A', segments }], []);
    const stats = { scanned: 0 }; const out: number[] = [];
    const started = performance.now();
    const first = _name.startsWith('long segments that') ? 1_500_000 : 100_000; const step = _name.startsWith('long segments that') ? 1 : 9_000;
    for (let q = 0; q < 200; q++) { out.length = 0; const a = first + q * step; laneWindow(itemAt(model.cols, 0), a, a + 200, out, stats); }
    const elapsed = performance.now() - started;
    // Linear would scan 200k per query; the index scans the long side list plus a short run.
    expect(stats.scanned / 200).toBeLessThan(itemAt(model.cols, 0)?.count / 20);
    // Same answer as a linear scan.
    out.length = 0; laneWindow(itemAt(model.cols, 0), first, first + 200, out);
    const want = segments.flatMap((s, i) => (s.end >= first && s.start <= first + 200 ? [i] : []));
    expect(out.sort((x, y) => x - y)).toEqual(want);
    console.info(`LaneTimeline ${_name}: ${(stats.scanned / 200).toFixed(0)} scanned/query, ${(elapsed / 200).toFixed(3)} ms/query`);
  });
});

describe('validation and diagnostics are unchanged', () => {
  const run = (segments: object[], extra: object[] = []) => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const model = prepareLanes([{ id: 'a', label: 'A', segments: segments as never }, ...(extra as never[])], []);
    return { model, messages: spy.mock.calls.map(c => c[0]) };
  };
  it.each([
    ['duplicate segment id', [{ id: 'x', start: 0, end: 1 }, { id: 'x', start: 0, end: 1 }], 'LaneTimeline: invalid range or duplicate segment ID dropped', 1],
    ['NaN start', [{ id: 'x', start: NaN, end: 1 }], 'LaneTimeline: invalid range or duplicate segment ID dropped', 0],
    ['reversed range', [{ id: 'x', start: 2, end: 1 }], 'LaneTimeline: invalid range or duplicate segment ID dropped', 0],
    ['out of range', [{ id: 'x', start: 0, end: 9e15 }], 'LaneTimeline: invalid range or duplicate segment ID dropped', 0],
    ['negative depth', [{ id: 'x', start: 0, end: 1, depth: -1 }], 'LaneTimeline: invalid depth; using zero', 1],
    ['fractional depth', [{ id: 'x', start: 0, end: 1, depth: 1.5 }], 'LaneTimeline: invalid depth; using zero', 1],
    ['invalid colour', [{ id: 'x', start: 0, end: 1, colorToken: 'nope' }], 'LaneTimeline: invalid segment color; using palette', 1],
  ])('%s', (_name, segments, message, kept) => {
    const { model, messages } = run(segments);
    expect(messages).toEqual([message]); expect(model.flat).toHaveLength(kept);
    if (kept) { expect(model.cols[0]?.depth[0]).toBe(0); expect(model.cols[0]?.color[0]).toBe(0); }
  });
  it('drops a duplicate lane id (and its segments) and ID duplicates across lanes', () => {
    const { model, messages } = run([{ id: 'x', start: 0, end: 1 }], [{ id: 'a', label: 'dup', segments: [{ id: 'y', start: 0, end: 1 }] }, { id: 'b', label: 'B', segments: [{ id: 'x', start: 0, end: 1 }, { id: 'z', start: 0, end: 2 }] }]);
    expect(messages).toEqual(['LaneTimeline: duplicate lane ID dropped', 'LaneTimeline: invalid range or duplicate segment ID dropped']);
    expect(model.flat.map(i => i.segment.id)).toEqual(['x', 'z']); expect(model.lanes.map(l => l.id)).toEqual(['a', 'b']);
  });
  it('reports a duplicate lane before the segment diagnostics of the lane kept', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    prepareLanes([{ id: 'a', label: 'A', segments: [{ id: 's', start: 0, end: 1, depth: -1 }] }, { id: 'a', label: 'Duplicate', segments: [] }], []);
    expect(spy.mock.calls.map(c => c[0])).toEqual(['LaneTimeline: duplicate lane ID dropped', 'LaneTimeline: invalid depth; using zero']);
  });
  it('keeps the explicit token as an index, never a resolved colour', () => {
    const { model } = run([{ id: 'x', start: 0, end: 1, colorToken: 'chart-series-2' }, { id: 'y', start: 0, end: 1, neutral: true }]);
    expect(model.tokens).toEqual(['chart-series-2']); expect(Array.from(itemAt(model.cols, 0)?.color)).toEqual([1, 0]);
  });
});

describe('model access', () => {
  it('flat is array-like and byId resolves lazily to the same items', () => {
    const lanes = randomLanes(9, 3, 30); const model = prepareLanes(lanes, []);
    expect(model.flat).toHaveLength(90); expect(model.flat[90]).toBeUndefined();
    expect(model.flat.map(i => i.index)).toEqual(Array.from({ length: 90 }, (_, i) => i));
    const item = itemAt(model.flat, 47); expect(item?.laneIndex).toBe(1); expect(model.byId.get(item?.segment.id)).toEqual(item);
    expect(model.byId.get('missing')).toBeUndefined();
    expect(item?.segment).toBe(lanes[1]?.segments[17]); // the caller's own object
  });
  it('byId resolves every id of a larger model and rejects near-miss ids', () => {
    const model = prepareLanes(randomLanes(11, 5, 800), []);
    expect(model.flat.every(item => model.byId.get(item.segment.id)?.index === item.index)).toBe(true);
    expect(model.byId.get('s0-800')).toBeUndefined(); expect(model.byId.get('')).toBeUndefined();
  });
  it('tooltip and summary text show the normalised depth for an input depth of -1', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const segment = { id: 'b', start: 0, end: 1, depth: -1 };
    const model = prepareLanes([{ id: 'a', label: 'A', segments: [segment] }], []);
    const text = segmentText(model, itemAt(model.flat, 0), undefined, 'en');
    expect(text).toContain('Depth 0'); expect(text).not.toContain('Depth -1');
    expect(model.flat[0]?.segment).toBe(segment);
    expect(segmentSummary(segment, 'en')).toContain('Depth -1');
  });
});

describe('rounded corner lookup stays bounded to the visible window (C1)', () => {
  it('examines only the visible window for a five-mark window over a 50k lane and keeps touching, clipped and open ends square', () => {
    const n = 50_000;
    const segments = Array.from({ length: n }, (_, i) => {
      if (i === 25_000) return { id: 'left-touch', start: 249_990, end: 250_000 };
      if (i === 25_001) return { id: 'on-left-bound', start: 250_000, end: 250_010 };
      if (i === 25_002) return { id: 'free-open', start: 250_015, end: 250_025, endBoundary: 'open' as const };
      if (i === 25_003) return { id: 'touch-right-bound', start: 250_030, end: 250_050 };
      if (i === 25_004) return { id: 'right-touch', start: 250_050, end: 250_060 };
      if (i === 25_005) return { id: 'after-window', start: 250_070, end: 250_078 };
      return { id: `s${i}`, start: i * 10, end: i * 10 + 8 };
    });
    const model = prepareLanes([{ id: 'a', label: 'A', segments }], []);
    model.rowInset = timelineRowInset(ROW_HEIGHT);
    const cols = itemAt(model.cols, 0);
    laneIndex(cols);
    let startReads = 0;
    const rawStart = cols.start;
    cols.start = new Proxy(rawStart, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && prop.length > 0 && prop.charCodeAt(0) >= 48 && prop.charCodeAt(0) <= 57) startReads++;
        const v = Reflect.get(target, prop, receiver);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    const view: [number, number] = [250_000, 250_050];
    const log: Op[] = [];
    const ctx = recordingContext(log, { rounded: true });
    const style = createLaneStyle({ model, colors: ['chart-series-1'], neutral: 'chart-no-data', resolve: t => t, outlineMode: 'strong' });
    paintFrame(ctx, style, { view, width: 612, height: 48, scroll: 0 }, new RectBuffer(), 500);
    // Five visible marks in the window plus binary search steps; never a full-lane 50k scan.
    expect(startReads).toBeLessThan(200);
    const marks = log.filter(op => op[0] === 'fillRect' || op[0] === 'roundRect');
    expect(marks).toHaveLength(5);
    expect(marks[0]).toEqual(['fillRect', 112, expect.closeTo(1.2), 1.5, expect.closeTo(21.6)]);
    expect(marks[1]).toEqual(['roundRect', 112, expect.closeTo(1.2), 100, expect.closeTo(21.6), [0, 2, 2, 0]]);
    expect(marks[2]).toEqual(['roundRect', 262, expect.closeTo(1.2), 100, expect.closeTo(21.6), [2, 0, 0, 2]]);
    expect(marks[3]).toEqual(['roundRect', 412, expect.closeTo(1.2), 200, expect.closeTo(21.6), [2, 0, 0, 2]]);
    expect(marks[4]).toEqual(['fillRect', 610.5, expect.closeTo(1.2), 1.5, expect.closeTo(21.6)]);
    const beforeSecondLookup = startReads;
    expect(laneMarkCorners(cols, 25_001, view, 100, 21.6)).toEqual([0, 2, 2, 0]);
    expect(laneMarkCorners(cols, 25_003, view, 200, 21.6)).toEqual([2, 0, 0, 2]);
    // One `cols.start[offset]` read per queried mark; zero window or lane re-scans.
    expect(startReads).toBe(beforeSecondLookup + 2);
  });
  it('indexes endpoints only for exact lanes with a roundable mark and skips the buffer walk on warm repaints (C5)', () => {
    const narrowCount = 400;
    const lanes = [
      { id: 'wide', label: 'Wide', segments: [{ id: 'w0', start: 0, end: 100 }] },
      ...Array.from({ length: 11 }, (_, l) => ({
        id: `narrow-${l}`,
        label: `N${l}`,
        segments: Array.from({ length: narrowCount }, (_, i) => ({
          id: `n${l}-${i}`,
          start: i * 0.25,
          end: i * 0.25 + 0.1,
        })),
      })),
    ];
    const model = prepareLanes(lanes, []);
    model.rowInset = timelineRowInset(ROW_HEIGHT);
    const view: [number, number] = [0, 100];
    const width = 612;
    const height = 300;
    let narrowStartReads = 0;
    for (let l = 0; l < model.cols.length; l++) laneIndex(itemAt(model.cols, l));
    for (let l = 1; l < model.cols.length; l++) {
      const cols = itemAt(model.cols, l);
      const rawStart = cols.start;
      cols.start = new Proxy(rawStart, {
        get(target, prop, receiver) {
          if (typeof prop === 'string' && prop.length > 0 && prop.charCodeAt(0) >= 48 && prop.charCodeAt(0) <= 57) narrowStartReads++;
          const v = Reflect.get(target, prop, receiver);
          return typeof v === 'function' ? v.bind(target) : v;
        },
      });
    }
    const baselineBuf = new RectBuffer();
    const expectedCount = 1 + 11 * narrowCount;
    const style = createLaneStyle({ model, colors: ['chart-series-1'], neutral: 'chart-no-data', resolve: t => t, outlineMode: 'strong' });
    const log: Op[] = [];
    paintFrame(recordingContext(log, { rounded: false }), style, { view, width, height, scroll: 0 }, baselineBuf, 500);
    const squareOnlyReads = narrowStartReads;

    narrowStartReads = 0;
    const roundedBuf = new RectBuffer();
    roundedBuf.ensure(expectedCount);
    paintFrame(recordingContext(log, { rounded: true }), style, { view, width, height, scroll: 0 }, roundedBuf, 500);
    expect(roundedBuf.count).toBe(expectedCount);
    expect(narrowStartReads).toBe(squareOnlyReads);
    expect(itemAt(model.cols, 0).edges).toBeDefined();
    for (let l = 1; l < model.cols.length; l++) expect(itemAt(model.cols, l).edges).toBeUndefined();

    // Warm base repaint: same view must skip walking the buffer for edge caching.
    const measureBufWalk = (rounded: boolean) => {
      let reads = 0;
      const rawLaneIndex = roundedBuf.laneIndex;
      roundedBuf.laneIndex = new Proxy(rawLaneIndex, {
        get(target, prop, receiver) {
          if (typeof prop === 'string' && prop.length > 0 && prop.charCodeAt(0) >= 48 && prop.charCodeAt(0) <= 57) reads++;
          const v = Reflect.get(target, prop, receiver);
          return typeof v === 'function' ? v.bind(target) : v;
        },
      });
      paintFrame(recordingContext(log, { rounded }), style, { view, width, height, scroll: 0 }, roundedBuf, 500);
      roundedBuf.laneIndex = rawLaneIndex;
      return reads;
    };
    const warmSquareReads = measureBufWalk(false);
    const warmRoundedReads = measureBufWalk(true);
    expect(warmRoundedReads).toBe(warmSquareReads);
  });
});

// Measurements (skipped by default). Run in a separate process per sample:
//   LANE_BENCH=200000 NODE_OPTIONS=--expose-gc pnpm --filter @ap/components exec vitest run laneTimelineModel
describe.skipIf(!process.env.LANE_BENCH)('bench', () => {
  it('prepareLanes time and retained heap (input and model kept, all lanes queried, one byId.get)', () => {
    const gc = (globalThis as { gc?: () => void }).gc!;
    const heap = () => { for (let i = 0; i < 5; i++) gc(); const m = process.memoryUsage(); return m.heapUsed + m.arrayBuffers; };
    const make = (count: number) => Array.from({ length: 100 }, (_, l) => ({ id: `l${l}`, label: `L${l}`, segments: Array.from({ length: count / 100 }, (_, i) => ({ id: `s${l}-${i}`, start: i * 10, end: i * 10 + 9, depth: i % 4 })) }));
    for (const count of [Number(process.env.LANE_BENCH)]) { // LANE_BENCH=<segment count>: one size per process
      const base = heap(); const input = make(count); const afterInput = heap();
      const timeIt = (fn: () => unknown) => { const t = []; for (let i = 0; i < 5; i++) { const s = performance.now(); fn(); t.push(performance.now() - s); } return t.sort((a, b) => a - b)[2]; };
      const oldMs = timeIt(() => oldPrepareLanes(input)); const newMs = timeIt(() => prepareLanes(input, []));
      const before = heap(); const model = prepareLanes(input, []); const cold = heap();
      visibleRects(model, model.domain, 600, 2400, 0); const queried = heap();
      model.byId.get('s0-1'); const mapped = heap();
      const mb = (n: number) => (n / 1e6).toFixed(2);
      console.info(`BENCH ${count}: input floor ${mb(afterInput - base)} MB; cold columns ${mb(cold - before)} MB (${((cold - before) / count).toFixed(1)} B/seg); +queried indexes ${mb(queried - cold)} MB; +first-id map ${mb(mapped - queried)} MB; model total ${mb(mapped - before)} MB (${((mapped - before) / count).toFixed(1)} B/seg); input+model ${mb(mapped - base)} MB; old prepare ${oldMs?.toFixed(1)} ms, new prepare ${newMs?.toFixed(1)} ms`);
      expect(model.flat.length + input.length).toBe(count + 100);
    }
  });
});
