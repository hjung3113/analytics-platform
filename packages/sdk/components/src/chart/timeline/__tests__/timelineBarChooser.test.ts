import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { itemAt } from '../../../itemAt';
import { foldPlacements, foldRows, groupRuns } from '../timelineFold';
import { layoutTimeline } from '../timelineLayout';
import { createTimelineMoving } from '../timelineMoving';
import { barAtColumn, barsAtColumn, drawStrip, firstAt, rowBars, type StripFrame } from '../timelineStrip';
import type { TimelineChunk, TimelinePaint, TimelineRows } from '../../timelineTypes';

type Bar = [id: string, start: number, end: number, color?: number, row?: number];

function makeTimeline(...bars: Bar[]) {
  bars.sort((a, b) => a[1] - b[1]);
  const chunk: TimelineChunk = {
    key: 'k', from: -1, to: 101, carried: 0,
    start: Float64Array.from(bars, b => b[1]),
    end: Float64Array.from(bars, b => b[2]),
    barId: i => bars[i]![0],
  };
  const layout = layoutTimeline(
    { revision: 'r', domain: [chunk.from, chunk.to], chunks: [chunk] },
    {
      rows: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
      placements: new Map([['k', { row: Uint32Array.from(bars, b => b[4] ?? 0) }]]),
    },
  );
  const paint: TimelinePaint = { palette: [], colorOf: new Map([['k', Uint8Array.from(bars, b => b[3] ?? 0)]]) };
  return { layout, paint };
}

type FixtureFrame = Partial<Omit<StripFrame, 'columns'>> & { width?: number };
const makeFrame = ({ width = 100, dpr = 1, ...more }: FixtureFrame = {}): StripFrame =>
  ({ view: [0, 100], columns: Math.round(width * dpr), height: 48, scroll: 0, rowHeight: 24, dpr, ...more });

const idsAt = (t: ReturnType<typeof makeTimeline>, px: number, y: number, at = makeFrame()) =>
  barsAtColumn(drawStrip(t.layout, t.paint, at), px, y).map(place => place.chunk.barId(place.bar));

describe('barsAtColumn', () => {
  it('returns the single bar when only one bar covers the pixel (Case 1)', () => {
    const t = makeTimeline(['only', 10, 30], ['other', 60, 80]);
    expect(idsAt(t, 20, 12)).toEqual(['only']);
    expect(idsAt(t, 45, 12)).toEqual([]);
  });

  it('keeps bars on separate visible lines apart (Case 7)', () => {
    const t = makeTimeline(['top', 10, 40], ['bottom', 15, 35, 1]);
    const at = makeFrame({ rowHeight: 24 });
    expect(idsAt(t, 20, 5, at)).toEqual(['top']);
    expect(idsAt(t, 20, 18, at)).toEqual(['bottom']);
  });

  it('returns all overlapping bars in start, end, id order when the row is too low to split (Case 8)', () => {
    const t = makeTimeline(['z', 10, 30], ['a', 10, 30, 1], ['earlier', 5, 40], ['shorter', 10, 20]);
    const at = makeFrame({ rowHeight: 7 });
    expect(idsAt(t, 15, 3, at)).toEqual(['earlier', 'shorter', 'a', 'z']);
  });

  it('matches what the painter drew on both sides of a rounded touching boundary (Case 13)', () => {
    const short = makeTimeline(['left', 0, 4.4], ['right', 4.4, 8]);
    const shortFrame = makeFrame({ width: 100, dpr: 1, rowHeight: 24 });
    const shortStrip = drawStrip(short.layout, short.paint, shortFrame);
    expect(barsAtColumn(shortStrip, 3, 12).map(p => p.chunk.barId(p.bar))).toEqual(['left']);
    expect(barsAtColumn(shortStrip, 4, 12).map(p => p.chunk.barId(p.bar))).toEqual(['right']);

    const long = makeTimeline(['left', 0, 10.4], ['right', 10.4, 20]);
    const longStrip = drawStrip(long.layout, long.paint, shortFrame);
    expect(barsAtColumn(longStrip, 8, 12).map(p => p.chunk.barId(p.bar))).toEqual(['left']);
    expect(barsAtColumn(longStrip, 9, 12).map(p => p.chunk.barId(p.bar))).toEqual([]);
    expect(barsAtColumn(longStrip, 10, 12).map(p => p.chunk.barId(p.bar))).toEqual(['right']);
  });

  it('lists a bar belonging to several rows only once in the pressed row, including folded groups (Case 14)', () => {
    const chunk: TimelineChunk = {
      key: 'k', from: 0, to: 100, carried: 0,
      start: Float64Array.of(10, 10.1),
      end: Float64Array.of(10.5, 10.6),
      barId: i => (i === 0 ? 'shared' : 'second'),
    };
    const rows: TimelineRows = {
      rows: [
        { id: 'r0', label: 'R0', group: 'g' },
        { id: 'r1', label: 'R1', group: 'g' },
      ],
      groups: [{ id: 'g', label: 'Group' }],
      placements: new Map([['k', { bar: Uint32Array.of(0, 0, 1), row: Uint32Array.of(0, 1, 0) }]]),
    };
    const paint: TimelinePaint = { palette: [], colorOf: new Map([['k', Uint8Array.of(0, 1)]]) };

    // Unfolded: pressing row 0 lists `shared` once alongside `second`.
    const openLayout = layoutTimeline({ revision: 'r', domain: [0, 100], chunks: [chunk] }, rows);
    const openFrame = makeFrame({ rowHeight: 7 });
    const openStrip = drawStrip(openLayout, paint, openFrame);
    expect(barsAtColumn(openStrip, 10, 3).map(p => p.chunk.barId(p.bar))).toEqual(['shared', 'second']);
    expect(barsAtColumn(openStrip, 10, 10).map(p => p.chunk.barId(p.bar))).toEqual(['shared']);

    // Folded group: both r0 and r1 collapse into the heading row; `shared` is still listed once.
    const runs = groupRuns(rows.rows, rows.groups!)!;
    const fold = foldRows(rows.rows, runs, new Set(['g']));
    const foldedRows: TimelineRows = { ...rows, rows: fold.rows, placements: foldPlacements(fold, rows.placements) };
    const foldedLayout = layoutTimeline({ revision: 'r', domain: [0, 100], chunks: [chunk] }, foldedRows);
    const foldedStrip = drawStrip(foldedLayout, paint, openFrame);
    expect(barsAtColumn(foldedStrip, 10, 3).map(p => p.chunk.barId(p.bar))).toEqual(['shared', 'second']);
  });

  it('works on the stretched moving picture during a zoom', () => {
    const count = 45_000;
    const start = new Float64Array(count), end = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      start[i] = i * 2;
      end[i] = i * 2 + 1;
    }
    const chunk: TimelineChunk = { key: 'k', from: 0, to: count * 2, carried: 0, start, end, barId: i => `b${i}` };
    const layout = layoutTimeline(
      { revision: 'r', domain: [0, count * 2], chunks: [chunk] },
      { rows: [{ id: 'r0', label: 'R0' }], placements: new Map([['k', { row: new Uint32Array(count) }]]) },
    );
    const paint: TimelinePaint = { palette: [], colorOf: new Map([['k', new Uint8Array(count)]]) };
    const moving = createTimelineMoving(100);
    const at = makeFrame({ view: [0, count * 2], width: 200, rowHeight: 24, dpr: 1 });
    moving.update('r', [0, count * 2], layout, paint, at, false);
    const plan = moving.plan(at, true);
    expect(plan.kind).toBe('windows');
    if (plan.kind !== 'windows') return;
    const strip = plan.row(0);
    const found = barsAtColumn(strip, 50, 12);
    expect(found.length).toBeGreaterThan(1);
    for (let px = 0; px < 200; px++) {
      const hit = barAtColumn(strip, px, 12);
      if (hit) expect(barsAtColumn(strip, px, 12)).toContainEqual({ row: hit.row, chunk: hit.chunk, bar: hit.bar });
    }
  });

  it('stops at the first start past viewTo so skipped carried bars cannot be hit on lit or empty columns (C1)', () => {
    const chunk1: TimelineChunk = {
      key: 'c1', from: 0, to: 100, carried: 0,
      start: Float64Array.of(1, 30),
      end: Float64Array.of(10, 40),
      barId: i => (i === 0 ? 'drawn' : 'later'),
    };
    const chunk3: TimelineChunk = {
      key: 'c3', from: 200, to: 240, carried: 1,
      start: Float64Array.of(5),
      end: Float64Array.of(230),
      barId: () => 'carried',
    };
    const layout = layoutTimeline(
      { revision: 'r', domain: [0, 240], chunks: [chunk1, chunk3] },
      {
        rows: [{ id: 'r0', label: 'R0' }],
        placements: new Map([
          ['c1', { row: Uint32Array.of(0, 0) }],
          ['c3', { row: Uint32Array.of(0) }],
        ]),
      },
    );
    const paint: TimelinePaint = {
      palette: [],
      colorOf: new Map([
        ['c1', Uint8Array.of(0, 0)],
        ['c3', Uint8Array.of(1)],
      ]),
    };
    const at = makeFrame({ view: [0, 20], width: 20, dpr: 1, rowHeight: 7, height: 14 });
    const strip = drawStrip(layout, paint, at);
    expect(barAtColumn(strip, 6, 3)?.chunk.barId(barAtColumn(strip, 6, 3)!.bar)).toBe('drawn');
    expect(barsAtColumn(strip, 6, 3).map(p => p.chunk.barId(p.bar))).toEqual(['drawn']);
    expect(barAtColumn(strip, 12, 3)).toBeNull();
    expect(barsAtColumn(strip, 12, 3)).toEqual([]);
  });

  it('equals the bars whose own drawing alone lights that pixel, and the bar the painter put on top (fast-check property)', () => {
    fc.assert(fc.property(
      fc.double({ min: -1_000, max: 1_000, noNaN: true, noDefaultInfinity: true }),
      fc.double({ min: 1, max: 10_000, noNaN: true, noDefaultInfinity: true }),
      fc.constantFrom(1, 1.25, 1.5, 2),
      fc.integer({ min: 40, max: 200 }),
      fc.array(
        fc.tuple(
          fc.double({ min: -0.1, max: 1.5, noNaN: true, noDefaultInfinity: true }),
          fc.double({ min: 0, max: 0.4, noNaN: true, noDefaultInfinity: true }),
        ),
        { minLength: 1, maxLength: 10 },
      ),
      fc.array(
        fc.tuple(
          fc.double({ min: -0.1, max: 1.1, noNaN: true, noDefaultInfinity: true }),
          fc.double({ min: 2.0, max: 2.5, noNaN: true, noDefaultInfinity: true }),
        ),
        { minLength: 0, maxLength: 4 },
      ),
      (origin, span, dpr, width, firstSpecs, carriedSpecs) => {
        const view: [number, number] = [origin, origin + span];
        const firstBars: Bar[] = firstSpecs.map<Bar>(([offset, len], i) => {
          const s = origin + offset * span;
          return [`a${String(i).padStart(2, '0')}`, s, s + len * span, 0, 0];
        }).sort((a, b) => a[1] - b[1]);
        const carriedBars: Bar[] = carriedSpecs.map<Bar>(([offset, endOffset], i) => {
          const s = origin + offset * span;
          const e = origin + endOffset * span;
          return [`c${String(i).padStart(2, '0')}`, s, Math.max(s, e), 1, 0];
        }).sort((a, b) => a[1] - b[1]);
        const chunk1: TimelineChunk = {
          key: 'c1', from: origin - span, to: origin + 1.6 * span, carried: 0,
          start: Float64Array.from(firstBars, b => b[1]),
          end: Float64Array.from(firstBars, b => b[2]),
          barId: i => firstBars[i]![0],
        };
        const chunk3: TimelineChunk = {
          key: 'c3', from: origin + 2.0 * span, to: origin + 3.0 * span, carried: carriedBars.length,
          start: Float64Array.from(carriedBars, b => b[1]),
          end: Float64Array.from(carriedBars, b => b[2]),
          barId: i => carriedBars[i]![0],
        };
        const chunks = carriedBars.length ? [chunk1, chunk3] : [chunk1];
        const placements = new Map<string, { row: Uint32Array }>([['c1', { row: new Uint32Array(firstBars.length) }]]);
        const colorOf = new Map<string, Uint8Array>([['c1', new Uint8Array(firstBars.length)]]);
        if (carriedBars.length) {
          placements.set('c3', { row: new Uint32Array(carriedBars.length) });
          colorOf.set('c3', new Uint8Array(carriedBars.length).fill(1));
        }
        const layout = layoutTimeline(
          { revision: 'r', domain: [chunk1.from, chunk3.to], chunks },
          { rows: [{ id: 'a', label: 'A' }], placements },
        );
        const paint: TimelinePaint = { palette: [], colorOf };
        // Use an unsplit row height so each bar is drawn on the same single line alone and together.
        const at = makeFrame({ view, width, dpr, rowHeight: 7, height: 14 });
        const strip = drawStrip(layout, paint, at);
        // Determine the exact entries the painter visited (from firstAt(viewFrom) until first start > viewTo).
        const row = rowBars(layout, 0);
        const visited: Bar[] = [];
        for (let i = firstAt(row, view[0], 0); i < row.count; i++) {
          const s = itemAt(row.start, i);
          if (s > view[1]) break;
          const e = itemAt(row.end, i);
          const ch = itemAt(layout.chunks, itemAt(row.chunk, i)).chunk;
          visited.push([ch.barId(itemAt(row.bar, i)), s, e, 0, 0]);
        }
        const y = 3;
        const sampleColumns = [0, 1, Math.floor(at.columns / 3), Math.floor(at.columns / 2), at.columns - 2, at.columns - 1]
          .filter(px => px >= 0 && px < at.columns);
        for (const px of sampleColumns) {
          const winner = barAtColumn(strip, px, y), top = winner && winner.chunk.barId(winner.bar);
          const actual = barsAtColumn(strip, px, y).map(place => place.chunk.barId(place.bar));
          if (top === null) {
            expect(actual).toEqual([]);
            continue;
          }
          const seen = new Set<string>();
          const expected = visited
            .filter(([id, s, e]) => {
              if (seen.has(id)) return false;
              const single = makeTimeline([id, s, e, 0, 0]);
              const ok = id === top || barAtColumn(drawStrip(single.layout, single.paint, at), px, y) !== null;
              if (ok) seen.add(id);
              return ok;
            })
            .sort((a, b) => a[1] - b[1] || a[2] - b[2] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
            .map(b => b[0]);
          expect(actual).toEqual(expected);
        }
      },
    ), { numRuns: 200 });
  });

  it('finds the bars of one column in 24 hours of dense data (360,000 bars)', () => {
    const count = 360_000;
    const dayMs = 24 * 60 * 60 * 1000;
    const step = dayMs / count; // 240 ms per bar
    const start = new Float64Array(count), end = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      start[i] = i * step;
      end[i] = i * step + step * 0.8;
    }
    const chunk: TimelineChunk = { key: 'day', from: 0, to: dayMs, carried: 0, start, end, barId: i => `m${i}` };
    const layout = layoutTimeline(
      { revision: 'day', domain: [0, dayMs], chunks: [chunk] },
      { rows: [{ id: 'r0', label: 'VTM1 Get' }], placements: new Map([['day', { row: new Uint32Array(count) }]]) },
    );
    const paint: TimelinePaint = { palette: [], colorOf: new Map([['day', new Uint8Array(count)]]) };
    const at = makeFrame({ view: [0, dayMs], width: 1000, dpr: 1, rowHeight: 24, height: 48 });
    const strip = drawStrip(layout, paint, at);
    const mid = barsAtColumn(strip, 500, 12);
    expect(mid.length).toBeGreaterThan(300);
    expect(itemAt(mid, 0).chunk.barId(itemAt(mid, 0).bar)).toMatch(/^m\d+$/);
  });
});
