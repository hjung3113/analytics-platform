import { describe, expect, it } from 'vitest';
import { barsIn, barsInRow, colorAt, layoutTimeline, nearestBarEdge, placedRows, placesOf } from '../timelineLayout';
import { TIMELINE_NO_ROW, type TimelineChunk, type TimelineData, type TimelinePlacement, type TimelineRows } from '../../timelineTypes';

type Bar = [id: string, start: number, end: number];
/** A chunk of 100 units; bars that start before it are the carried ones. */
function chunk(from: number, bars: Bar[]): TimelineChunk {
  const sorted = [...bars.filter(bar => bar[1] < from), ...bars.filter(bar => bar[1] >= from)];
  return { key: `k${from}`, from, to: from + 100, carried: bars.filter(bar => bar[1] < from).length,
    start: Float64Array.from(sorted, bar => bar[1]), end: Float64Array.from(sorted, bar => bar[2]), barId: i => sorted[i]![0] };
}
const data = (...chunks: TimelineChunk[]): TimelineData => ({ revision: 'r', domain: [0, 400], chunks });
const rows = (placements: Record<string, TimelinePlacement>, count = 3): TimelineRows => ({ rows: Array.from({ length: count }, (_, i) => ({ id: `row${i}`, label: `Row ${i}` })), placements: new Map(Object.entries(placements)) });
const on = (...row: number[]): TimelinePlacement => ({ row: Uint32Array.from(row) });
const list = (...pairs: [bar: number, row: number][]): TimelinePlacement => ({ bar: Uint32Array.from(pairs, p => p[0]), row: Uint32Array.from(pairs, p => p[1]) });
const inRow = (layout: ReturnType<typeof layoutTimeline>, row: number, from = 0, to = 400) => {
  const found: string[] = []; barsInRow(layout, row, from, to, (part, bar) => { found.push(part.barId(bar)); }); return found;
};

describe('a bar on several rows', () => {
  const two = layoutTimeline(data(chunk(0, [['both', 10, 30], ['one', 40, 50], ['none', 60, 70]])), rows({ k0: list([0, 0], [0, 2], [1, 2]) }));
  it('is found in each of its rows', () => {
    expect([inRow(two, 0), inRow(two, 1), inRow(two, 2)]).toEqual([['both'], [], ['both', 'one']]);
  });
  it('gives every place for its id, so a choice outlines all of them', () => {
    expect(placesOf(two, 'both')?.rows).toEqual([0, 2]);
    expect(placesOf(two, 'none')?.rows).toEqual([]);
    expect(placesOf(two, 'unknown')).toBeUndefined();
  });
  it('counts once and adds its time once; a bar on no row is not shown', () => {
    const shown = barsIn(two, 0, 400);
    expect(shown.map(({ chunk: part, bar }) => part.barId(bar))).toEqual(['both', 'one']);
    expect(shown.reduce((sum, { chunk: part, bar }) => sum + part.end[bar]! - part.start[bar]!, 0)).toBe(30);
  });
  it('takes the short form when each bar has one row', () => {
    const short = layoutTimeline(data(chunk(0, [['a', 0, 10], ['b', 20, 30], ['c', 40, 50]])), rows({ k0: on(1, TIMELINE_NO_ROW, 1) }));
    expect([inRow(short, 0), inRow(short, 1)]).toEqual([[], ['a', 'c']]);
  });
});

describe('chunks that arrive in any order', () => {
  const late = chunk(200, [['late', 210, 220]]), early = chunk(0, [['early', 10, 20]]);
  const placements = { k200: on(2) }, colorOf = new Map([['k200', Uint8Array.of(5)]]);
  it('keep their own rows and colours when an earlier chunk comes in front', () => {
    const layout = layoutTimeline(data(early, late), rows({ ...placements, k0: on(0) }));
    expect([inRow(layout, 0), inRow(layout, 2)]).toEqual([['early'], ['late']]);
    expect(colorAt({ palette: [], colorOf }, late, 0)).toBe(5);
  });
  it('are still loading until their rows are known, and use colour 0 until their colours are', () => {
    const layout = layoutTimeline(data(early, late), rows(placements));
    expect([inRow(layout, 0), inRow(layout, 2)]).toEqual([[], ['late']]);
    expect(layout.loading).toEqual([[0, 200], [300, 400]]);
    expect(colorAt({ palette: [], colorOf }, early, 0)).toBe(0);
  });
});

describe('a bar that started before the first chunk that arrived', () => {
  const long: Bar = ['long', 50, 350];
  const last = chunk(300, [long, ['new', 360, 370]]), middle = chunk(200, [long]), first = chunk(0, [long, ['old', 60, 70]]);
  it('is there from the chunk it runs in', () => {
    const layout = layoutTimeline(data(last), rows({ k300: on(1, 1) }));
    expect(inRow(layout, 1, 300, 320)).toEqual(['long']);
    expect(barsIn(layout, 0, 400)).toHaveLength(2);
  });
  it('is one bar when several chunks carry it, and the chunk it started in takes over', () => {
    const carried = layoutTimeline(data(middle, last), rows({ k200: on(1), k300: on(1, 1) }));
    expect(inRow(carried, 1)).toEqual(['long', 'new']);
    const owned = layoutTimeline(data(first, middle, last), rows({ k0: on(1, 1), k200: on(1), k300: on(1, 1) }));
    expect(inRow(owned, 1)).toEqual(['long', 'old', 'new']);
    expect(placesOf(owned, 'long')).toMatchObject({ chunk: first, bar: 0, rows: [1] });
  });
  it('stays while the rows of the chunk it started in are not known yet', () => {
    const layout = layoutTimeline(data(first, last), rows({ k300: on(1, 1) }));
    expect(inRow(layout, 1)).toEqual(['long', 'new']);
  });
  it('is found from a time long after its chunk ended, behind many shorter bars', () => {
    const short = Array.from({ length: 500 }, (_, i): Bar => [`s${i}`, 51 + i * 0.05, 51.02 + i * 0.05]);
    const layout = layoutTimeline(data(chunk(0, [long, ...short])), rows({ k0: { row: new Uint32Array(501).fill(1) } }));
    expect(inRow(layout, 1, 340, 345)).toEqual(['long']);
    expect(inRow(layout, 1, 351, 360)).toEqual([]);
  });
  it('is not mixed up with another bar that started at the same time', () => {
    const other: Bar = ['other', 50, 350];
    const layout = layoutTimeline(data(chunk(0, [other, long]), chunk(300, [other, long, ['new', 360, 370]])), rows({ k0: on(0, 1), k300: on(0, 1, 1) }));
    expect([inRow(layout, 0), inRow(layout, 1)]).toEqual([['other'], ['long', 'new']]);
  });
});

describe('a time that could not be read', () => {
  const early = chunk(0, [['early', 10, 20]]), late = chunk(300, [['late', 310, 320]]), places = { k0: on(0), k300: on(1) };
  const missing = (failed: TimelineData['failed'], ...chunks: TimelineChunk[]) => { const { loading, failed: lost } = layoutTimeline({ ...data(...chunks), failed }, rows(places)); return { loading, failed: lost }; };
  it('is told apart from the time that is still loading', () => {
    expect(missing([{ from: 100, to: 200 }], early, late)).toEqual({ loading: [[200, 300]], failed: [[100, 200]] });
    expect(missing(undefined, early, late)).toEqual({ loading: [[100, 300]], failed: [] });
  });
  it('is one stretch when chunks that failed touch or overlap, in any order', () => {
    expect(missing([{ from: 250, to: 300 }, { from: 100, to: 200 }, { from: 150, to: 250 }], early, late)).toEqual({ loading: [], failed: [[100, 300]] });
  });
  it('gives way to a chunk that arrived after all, and stays inside the domain', () => {
    expect(missing([{ from: -50, to: 150 }, { from: 350, to: 900 }], early)).toEqual({ loading: [[150, 350]], failed: [[100, 150], [350, 400]] });
  });
});

describe('placedRows', () => {
  it('finds all valid rows of a bar in sorted order from list form via binary search', () => {
    const p = list([0, 2], [0, 0], [2, 1], [2, TIMELINE_NO_ROW], [2, 0], [5, 2]);
    expect(placedRows(p, 0, 3)).toEqual([0, 2]);
    expect(placedRows(p, 1, 3)).toEqual([]);
    expect(placedRows(p, 2, 3)).toEqual([0, 1]);
    expect(placedRows(p, 5, 3)).toEqual([2]);
    expect(placedRows(p, 6, 3)).toEqual([]);
  });
});

describe('nearestBarEdge', () => {
  /** Plain reference search over every placed bar in the layout (no index). */
  function referenceNearestEdge(
    layout: ReturnType<typeof layoutTimeline>,
    row: number,
    time: number,
    reachMs: number,
    visible: readonly [number, number],
  ) {
    if (row < 0 || row >= layout.rows.length || reachMs < 0 || visible[0] > visible[1]) return null;
    let best: { chunk: TimelineChunk; bar: number; edge: 'start' | 'end'; time: number; dist: number } | null = null;
    for (const { chunk, placement, elsewhere } of layout.chunks) {
      for (let bar = 0; bar < chunk.start.length; bar++) {
        if (elsewhere.has(bar)) continue;
        if (!placedRows(placement, bar, layout.rows.length).includes(row)) continue;
        for (const edge of ['start', 'end'] as const) {
          const edgeTime = edge === 'start' ? chunk.start[bar]! : chunk.end[bar]!;
          if (edgeTime < visible[0] || edgeTime > visible[1]) continue;
          const dist = Math.abs(edgeTime - time);
          if (dist > reachMs) continue;
          if (!best || dist < best.dist || (dist === best.dist && edgeTime < best.time)) {
            best = { chunk, bar, edge, time: edgeTime, dist };
          }
        }
      }
    }
    return best ? { chunk: best.chunk, bar: best.bar, edge: best.edge, time: best.time } : null;
  }

  it('picks the earlier time when two edges are equally near', () => {
    const layout = layoutTimeline(
      data(chunk(0, [['left', 10, 40], ['right', 60, 90]])),
      rows({ k0: on(0, 0) }, 1),
    );
    const hit = nearestBarEdge(layout, 0, 50, 15, [0, 100]);
    expect(hit).toMatchObject({ bar: 0, edge: 'end', time: 40 });
  });

  it('counts every overlapping lane of the row', () => {
    const layout = layoutTimeline(
      data(chunk(0, [['outer', 10, 90], ['inner', 35, 65]])),
      rows({ k0: on(0, 0) }, 1),
    );
    const hit = nearestBarEdge(layout, 0, 37, 5, [0, 100]);
    expect(hit).toMatchObject({ bar: 1, edge: 'start', time: 35 });
  });

  it('never counts an edge outside the visible time', () => {
    const layout = layoutTimeline(
      data(chunk(0, [['clip', 10, 90]])),
      rows({ k0: on(0) }, 1),
    );
    expect(nearestBarEdge(layout, 0, 12, 5, [20, 80])).toBeNull();
    expect(nearestBarEdge(layout, 0, 88, 5, [20, 80])).toBeNull();
  });

  it('matches a plain search over all bars across generated layouts and queries', () => {
    let seed = 0x51a94922;
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    for (let trial = 0; trial < 40; trial++) {
      const rowCount = 1 + Math.floor(next() * 4);
      const chunkCount = 1 + Math.floor(next() * 4);
      const allBars: { id: string; start: number; end: number; rows: number[] }[] = [];
      for (let i = 0; i < 30; i++) {
        const start = Math.floor(next() * chunkCount * 100 * 10) / 10;
        const duration = next() < 0.15 ? 0 : Math.floor(next() * 140 * 10) / 10;
        const assigned: number[] = [];
        const firstRow = Math.floor(next() * rowCount);
        assigned.push(firstRow);
        if (rowCount > 1 && next() < 0.25) {
          const secondRow = (firstRow + 1) % rowCount;
          assigned.push(secondRow);
        }
        allBars.push({ id: `t${trial}b${i}`, start, end: start + duration, rows: assigned });
      }
      const chunks: TimelineChunk[] = [];
      const placements: Record<string, TimelinePlacement> = {};
      for (let c = 0; c < chunkCount; c++) {
        const from = c * 100;
        const to = from + 100;
        const inChunk = allBars.filter(b => b.start < to && b.end >= from);
        const sorted = [...inChunk.filter(b => b.start < from), ...inChunk.filter(b => b.start >= from)];
        const part: TimelineChunk = {
          key: `k${from}`,
          from,
          to,
          carried: inChunk.filter(b => b.start < from).length,
          start: Float64Array.from(sorted, b => b.start),
          end: Float64Array.from(sorted, b => b.end),
          barId: i => sorted[i]!.id,
        };
        chunks.push(part);
        const pairs: [number, number][] = [];
        sorted.forEach((b, barIndex) => {
          for (const r of b.rows) pairs.push([barIndex, r]);
        });
        placements[part.key] = list(...pairs);
      }
      const layout = layoutTimeline({ revision: `r${trial}`, domain: [0, chunkCount * 100], chunks }, rows(placements, rowCount));
      for (let q = 0; q < 25; q++) {
        const row = Math.floor(next() * (rowCount + 2)) - 1;
        const visA = Math.floor(next() * chunkCount * 100);
        const visB = visA + Math.floor(next() * 160);
        const time = visA - 20 + next() * (visB - visA + 40);
        const reach = next() * 20;
        const got = nearestBarEdge(layout, row, time, reach, [visA, visB]);
        const expected = referenceNearestEdge(layout, row, time, reach, [visA, visB]);
        if (expected === null) {
          expect(got).toBeNull();
        } else {
          expect(got).not.toBeNull();
          expect(got!.time).toBe(expected.time);
          expect(Math.abs(got!.time - time)).toBeCloseTo(Math.abs(expected.time - time), 9);
          expect(got!.edge).toBe(expected.edge);
        }
      }
    }
  });
});
