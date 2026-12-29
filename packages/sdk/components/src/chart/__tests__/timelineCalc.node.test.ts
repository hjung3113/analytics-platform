import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import {
  paintTimelineBars,
  placeTimelineBars,
  sumTimelineRange,
  type TimelineColumns,
  type TimelineRowBasis,
} from '../timelineCalc';
import { barsInRow, layoutTimeline } from '../timeline/timelineLayout';
import { TIMELINE_NO_ROW, type TimelineChunk } from '../timelineTypes';
import { itemAt } from '../../itemAt';

type FlatBar = {
  id: string;
  start: number;
  end: number;
  kind: number;
  members: readonly number[];
};

function makeChunk(
  key: string,
  from: number,
  to: number,
  bars: readonly FlatBar[],
  carried: number,
  onBarId?: (index: number) => void,
): { chunk: TimelineChunk; columns: TimelineColumns } {
  const n = bars.length;
  const start = new Float64Array(n);
  const end = new Float64Array(n);
  const kind = new Uint16Array(n);
  const at = new Uint32Array(n + 1);
  const memberList: number[] = [];

  for (let i = 0; i < n; i++) {
    const b = itemAt(bars, i);
    start[i] = b.start;
    end[i] = b.end;
    kind[i] = b.kind;
    at[i] = memberList.length;
    for (const m of b.members) memberList.push(m);
  }
  at[n] = memberList.length;

  const chunk: TimelineChunk = {
    key,
    from,
    to,
    start,
    end,
    carried,
    barId: (index: number) => {
      onBarId?.(index);
      return bars[index]?.id ?? `missing-${index}`;
    },
  };
  const columns: TimelineColumns = {
    kind,
    members: { at, id: Uint32Array.from(memberList) },
  };
  return { chunk, columns };
}

function cutIntoChunks(
  bars: readonly FlatBar[],
  chunkCount: number,
  chunkWidth: number,
): { chunk: TimelineChunk; columns: TimelineColumns; containedIds: Set<string> }[] {
  const result: { chunk: TimelineChunk; columns: TimelineColumns; containedIds: Set<string> }[] = [];
  for (let c = 0; c < chunkCount; c++) {
    const cFrom = c * chunkWidth;
    const cTo = cFrom + chunkWidth;
    const carriedBars = bars
      .filter(b => b.start < cFrom && b.end >= cFrom)
      .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
    const startedBars = bars
      .filter(b => b.start >= cFrom && b.start < cTo)
      .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
    const combined = [...carriedBars, ...startedBars];
    const { chunk, columns } = makeChunk(`c${c}`, cFrom, cTo, combined, carriedBars.length);
    result.push({
      chunk,
      columns,
      containedIds: new Set(combined.map(b => b.id)),
    });
  }
  return result;
}

function naiveSumReference(
  bars: readonly FlatBar[],
  basis: TimelineRowBasis,
  range: readonly [number, number],
): { started: number[]; carriedIn: number[]; ms: number[] } {
  const [from, to] = range;
  const started = Array<number>(basis.rowCount).fill(0);
  const carriedIn = Array<number>(basis.rowCount).fill(0);
  const ms = Array<number>(basis.rowCount).fill(0);
  if (!(from < to)) return { started, carriedIn, ms };

  for (const bar of bars) {
    const rows = new Set<number>();
    if (basis.by === 'kind') {
      if (bar.kind < basis.rowOf.length) {
        const r = basis.rowOf[bar.kind] ?? TIMELINE_NO_ROW;
        if (r < basis.rowCount && r < TIMELINE_NO_ROW) rows.add(r);
      }
    } else {
      for (const m of bar.members) {
        if (m < basis.rowOf.length) {
          const r = basis.rowOf[m] ?? TIMELINE_NO_ROW;
          if (r < basis.rowCount && r < TIMELINE_NO_ROW) rows.add(r);
        }
      }
    }
    if (rows.size === 0) continue;

    const isStarted = bar.start >= from && bar.start < to;
    const isCarriedIn = bar.start < from && bar.end > from;
    const overlap = Math.max(0, Math.min(bar.end, to) - Math.max(bar.start, from));
    for (const r of rows) {
      if (isStarted) started[r] = (started[r] ?? 0) + 1;
      if (isCarriedIn) carriedIn[r] = (carriedIn[r] ?? 0) + 1;
      ms[r] = (ms[r] ?? 0) + overlap;
    }
  }
  return { started, carriedIn, ms };
}

const fcSettings = {
  seed: Number(process.env.FC_SEED ?? 4934),
  numRuns: Number(process.env.FC_NUM_RUNS ?? 300),
};

describe('sumTimelineRange property test (#4934)', () => {
  it('matches a naive per-bar reference over random chunks, ranges, subsets, and arrival orders', () => {
    const scenarioArb = fc
      .record({
        chunkCount: fc.integer({ min: 1, max: 6 }),
        chunkWidth: fc.integer({ min: 4, max: 20 }),
        rowCount: fc.integer({ min: 1, max: 6 }),
        by: fc.constantFrom<'kind' | 'member'>('kind', 'member'),
      })
      .chain(({ chunkCount, chunkWidth, rowCount, by }) => {
        const horizon = chunkCount * chunkWidth;
        const barArb = fc.record({
          start: fc.integer({ min: -chunkWidth, max: horizon - 1 }),
          duration: fc.oneof(
            fc.constant(0),
            fc.integer({ min: 1, max: chunkWidth }),
            fc.integer({ min: chunkWidth + 1, max: horizon + chunkWidth }),
          ),
          kind: fc.integer({ min: 0, max: 8 }),
          members: fc.array(fc.integer({ min: 0, max: 8 }), { minLength: 0, maxLength: 4 }),
        });
        const rowOfArb = fc.array(
          fc.oneof(fc.integer({ min: 0, max: rowCount - 1 }), fc.constant(TIMELINE_NO_ROW)),
          { minLength: 1, maxLength: 7 },
        );
        const keepMaskArb = fc.array(fc.boolean(), { minLength: chunkCount, maxLength: chunkCount });
        const orderKeysArb = fc.array(fc.integer({ min: 0, max: 1000 }), {
          minLength: chunkCount,
          maxLength: chunkCount,
        });
        const rangeArb = fc.tuple(
          fc.integer({ min: -chunkWidth, max: horizon + chunkWidth }),
          fc.integer({ min: -chunkWidth, max: horizon + chunkWidth }),
        );
        return fc.record({
          chunkCount: fc.constant(chunkCount),
          chunkWidth: fc.constant(chunkWidth),
          rowCount: fc.constant(rowCount),
          by: fc.constant(by),
          rawBars: fc.array(barArb, { minLength: 0, maxLength: 35 }),
          rowOf: rowOfArb,
          keepMask: keepMaskArb,
          orderKeys: orderKeysArb,
          range: rangeArb,
        });
      });

    fc.assert(
      fc.property(scenarioArb, s => {
        const bars: FlatBar[] = s.rawBars.map((b, idx) => ({
          id: `b${idx}`,
          start: b.start,
          end: b.start + b.duration,
          kind: b.kind,
          members: b.members,
        }));
        const allChunks = cutIntoChunks(bars, s.chunkCount, s.chunkWidth);
        const kept = allChunks
          .map((item, idx) => ({ item, keep: s.keepMask[idx] ?? false, order: s.orderKeys[idx] ?? idx }))
          .filter(x => x.keep)
          .sort((a, b) => a.order - b.order)
          .map(x => x.item);

        const presentIds = new Set<string>();
        for (const item of kept) {
          for (const id of item.containedIds) presentIds.add(id);
        }
        const presentBars = bars.filter(b => presentIds.has(b.id));

        const basis: TimelineRowBasis = {
          by: s.by,
          rowOf: Uint32Array.from(s.rowOf),
          rowCount: s.rowCount,
        };
        const columnsByKey = new Map<string, TimelineColumns>(kept.map(x => [x.chunk.key, x.columns]));
        const got = sumTimelineRange(
          kept.map(x => x.chunk),
          columnsByKey,
          basis,
          s.range,
        );
        const expected = naiveSumReference(presentBars, basis, s.range);

        expect(got.range).toEqual(s.range);
        expect([...got.started]).toEqual(expected.started);
        expect([...got.carriedIn]).toEqual(expected.carriedIn);
        expect([...got.ms]).toEqual(expected.ms);
      }),
      fcSettings,
    );
  });

  it('matches the naive reference across a stateful session with late chunks, basis switches, and chunk replacement', () => {
    const sessionArb = fc
      .record({
        chunkCount: fc.integer({ min: 2, max: 5 }),
        chunkWidth: fc.integer({ min: 4, max: 20 }),
        rowCount1: fc.integer({ min: 1, max: 5 }),
        rowCount2: fc.integer({ min: 1, max: 5 }),
        by1: fc.constantFrom<'kind' | 'member'>('kind', 'member'),
        by2: fc.constantFrom<'kind' | 'member'>('kind', 'member'),
      })
      .chain(({ chunkCount, chunkWidth, rowCount1, rowCount2, by1, by2 }) => {
        const horizon = chunkCount * chunkWidth;
        const barArb = fc.record({
          start: fc.integer({ min: -chunkWidth, max: horizon - 1 }),
          duration: fc.oneof(
            fc.constant(0),
            fc.integer({ min: 1, max: chunkWidth }),
            fc.integer({ min: chunkWidth + 1, max: horizon + chunkWidth }),
          ),
          kind: fc.integer({ min: 0, max: 8 }),
          members: fc.array(fc.integer({ min: 0, max: 8 }), { minLength: 0, maxLength: 4 }),
        });
        const rowOfArb = (rc: number) =>
          fc.array(
            fc.oneof(fc.integer({ min: 0, max: rc - 1 }), fc.constant(TIMELINE_NO_ROW)),
            { minLength: 1, maxLength: 7 },
          );
        const rangeArb = fc.tuple(
          fc.integer({ min: -chunkWidth, max: horizon + chunkWidth }),
          fc.integer({ min: -chunkWidth, max: horizon + chunkWidth }),
        );
        return fc.record({
          chunkCount: fc.constant(chunkCount),
          chunkWidth: fc.constant(chunkWidth),
          rowCount1: fc.constant(rowCount1),
          rowCount2: fc.constant(rowCount2),
          by1: fc.constant(by1),
          by2: fc.constant(by2),
          rawBars: fc.array(barArb, { minLength: 0, maxLength: 30 }),
          rowOf1: rowOfArb(rowCount1),
          rowOf2: rowOfArb(rowCount2),
          orderKeys: fc.array(fc.integer({ min: 0, max: 1000 }), {
            minLength: chunkCount,
            maxLength: chunkCount,
          }),
          ranges: fc.array(rangeArb, { minLength: 2, maxLength: 4 }),
          replaceIndex: fc.integer({ min: 0, max: chunkCount - 1 }),
          replacementOffsets: fc.array(
            fc.record({
              offset: fc.integer({ min: 0, max: chunkWidth - 1 }),
              duration: fc.integer({ min: 0, max: chunkWidth }),
              kind: fc.integer({ min: 0, max: 8 }),
              members: fc.array(fc.integer({ min: 0, max: 8 }), { minLength: 0, maxLength: 4 }),
            }),
            { minLength: 1, maxLength: 6 },
          ),
        });
      });

    fc.assert(
      fc.property(sessionArb, s => {
        const horizon = s.chunkCount * s.chunkWidth;
        const bars: FlatBar[] = s.rawBars.map((b, idx) => ({
          id: `b${idx}`,
          start: b.start,
          end: b.start + b.duration,
          kind: b.kind,
          members: b.members,
        }));
        const allChunks = cutIntoChunks(bars, s.chunkCount, s.chunkWidth);
        const arrivalOrder = allChunks
          .map((item, idx) => ({ item, order: s.orderKeys[idx] ?? idx }))
          .sort((a, b) => a.order - b.order)
          .map(x => x.item);

        const basis1: TimelineRowBasis = {
          by: s.by1,
          rowOf: Uint32Array.from(s.rowOf1),
          rowCount: s.rowCount1,
        };
        const basis2: TimelineRowBasis = {
          by: s.by2,
          rowOf: Uint32Array.from(s.rowOf2),
          rowCount: s.rowCount2,
        };

        const active: { chunk: TimelineChunk; columns: TimelineColumns; containedIds: Set<string> }[] = [];
        const columnsByKey = new Map<string, TimelineColumns>();
        let allBarsById = new Map<string, FlatBar>(bars.map(b => [b.id, b]));

        const assertRange = (basis: TimelineRowBasis, range: readonly [number, number]) => {
          const presentIds = new Set<string>();
          for (const entry of active) {
            for (const id of entry.containedIds) presentIds.add(id);
          }
          const presentBars: FlatBar[] = [];
          for (const id of presentIds) {
            const bar = allBarsById.get(id);
            if (bar) presentBars.push(bar);
          }
          const got = sumTimelineRange(
            active.map(x => x.chunk),
            columnsByKey,
            basis,
            range,
          );
          const expected = naiveSumReference(presentBars, basis, range);
          expect(got.range).toEqual(range);
          expect([...got.started]).toEqual(expected.started);
          expect([...got.carriedIn]).toEqual(expected.carriedIn);
          expect([...got.ms]).toEqual(expected.ms);
        };

        // 1. Add chunks one by one in random order (earlier chunks may arrive later), querying whole & random ranges.
        for (const entry of arrivalOrder) {
          active.push(entry);
          columnsByKey.set(entry.chunk.key, entry.columns);
          assertRange(basis1, [0, horizon]);
          for (const range of s.ranges) {
            assertRange(basis1, range);
          }
        }

        // 2. Switch to a second basis, then back to the first.
        assertRange(basis2, [0, horizon]);
        for (const range of s.ranges) {
          assertRange(basis2, range);
        }
        assertRange(basis1, [0, horizon]);
        for (const range of s.ranges) {
          assertRange(basis1, range);
        }

        // 3a. Replace one chunk with a new chunk object keeping the same key and the same columns object (changed times).
        const target = itemAt(active, s.replaceIndex);
        const origKey = target.chunk.key;
        const origFrom = target.chunk.from;
        const origTo = target.chunk.to;
        const origBarCount = target.chunk.start.length;
        const origCarried = target.chunk.carried;
        if (origBarCount > origCarried) {
          const shiftedStart = Float64Array.from(target.chunk.start);
          const shiftedEnd = Float64Array.from(target.chunk.end);
          const updatedBars = new Map(allBarsById);
          for (let i = origCarried; i < origBarCount; i++) {
            const id = target.chunk.barId(i);
            const cur = updatedBars.get(id);
            if (!cur || cur.end >= origTo) continue;
            const newEnd = Math.min(origTo - 1, cur.start + ((cur.end - cur.start + 1) % (s.chunkWidth + 1)));
            shiftedEnd[i] = newEnd;
            updatedBars.set(id, { ...cur, end: newEnd });
          }
          const sameColsChunk: TimelineChunk = {
            ...target.chunk,
            start: shiftedStart,
            end: shiftedEnd,
          };
          active[s.replaceIndex] = { ...target, chunk: sameColsChunk };
          allBarsById = updatedBars;
          assertRange(basis1, [0, horizon]);
          for (const range of s.ranges) {
            assertRange(basis1, range);
          }
        }

        // 3b. Replace the same chunk with a new chunk and new columns carrying different own bars (a new revision).
        const curTarget = itemAt(active, s.replaceIndex);
        const carriedBars: FlatBar[] = [];
        for (let i = 0; i < curTarget.chunk.carried; i++) {
          const b = allBarsById.get(curTarget.chunk.barId(i));
          if (b) carriedBars.push(b);
        }
        const spanningOwnBars: FlatBar[] = [];
        for (let i = curTarget.chunk.carried; i < curTarget.chunk.start.length; i++) {
          const b = allBarsById.get(curTarget.chunk.barId(i));
          if (b && b.end >= origTo) spanningOwnBars.push(b);
        }
        const replacementOwnBars: FlatBar[] = s.replacementOffsets.map((r, idx) => {
          const st = origFrom + r.offset;
          const en = Math.min(origTo - 1, st + r.duration);
          return { id: `rep-${idx}`, start: st, end: en, kind: r.kind, members: r.members };
        });
        const ownCombined = [...spanningOwnBars, ...replacementOwnBars].sort(
          (a, b) => a.start - b.start || a.id.localeCompare(b.id),
        );
        const combined = [...carriedBars, ...ownCombined];
        const rebuilt = makeChunk(origKey, origFrom, origTo, combined, carriedBars.length);
        for (const b of replacementOwnBars) allBarsById.set(b.id, b);
        active[s.replaceIndex] = {
          chunk: rebuilt.chunk,
          columns: rebuilt.columns,
          containedIds: new Set(combined.map(b => b.id)),
        };
        columnsByKey.set(origKey, rebuilt.columns);
        assertRange(basis1, [0, horizon]);
        assertRange(basis2, [0, horizon]);
        for (const range of s.ranges) {
          assertRange(basis1, range);
        }
      }),
      fcSettings,
    );
  }, 30_000);
});

describe('sumTimelineRange named cases (#4934)', () => {
  const kindBasis: TimelineRowBasis = {
    by: 'kind',
    rowOf: Uint32Array.from([0, 1]),
    rowCount: 2,
  };

  it('skips carried copies when the start chunk is present, including when the start chunk has no columns', () => {
    const bar: FlatBar = { id: 'long-1', start: 50, end: 250, kind: 0, members: [0] };
    const chunks = cutIntoChunks([bar], 3, 100);
    const c0 = itemAt(chunks, 0);
    const c1 = itemAt(chunks, 1);
    const c2 = itemAt(chunks, 2);

    // All three chunks with columns: counted once
    const allCols = new Map([
      [c0.chunk.key, c0.columns],
      [c1.chunk.key, c1.columns],
      [c2.chunk.key, c2.columns],
    ]);
    const allRes = sumTimelineRange([c0.chunk, c1.chunk, c2.chunk], allCols, kindBasis, [0, 300]);
    expect([...allRes.started]).toEqual([1, 0]);
    expect([...allRes.carriedIn]).toEqual([0, 0]);
    expect([...allRes.ms]).toEqual([200, 0]);

    // Start chunk present but missing columns: carried copies in c1 and c2 are still skipped
    const missingStartCols = new Map([
      [c1.chunk.key, c1.columns],
      [c2.chunk.key, c2.columns],
    ]);
    const missingRes = sumTimelineRange([c0.chunk, c1.chunk, c2.chunk], missingStartCols, kindBasis, [0, 300]);
    expect([...missingRes.started]).toEqual([0, 0]);
    expect([...missingRes.carriedIn]).toEqual([0, 0]);
    expect([...missingRes.ms]).toEqual([0, 0]);
  });

  it('counts the bars the timeline draws, when it is given the chunks that have rows', () => {
    const parts = cutIntoChunks([{ id: 'long', start: 50, end: 250, kind: 0, members: [0] }], 3, 100);
    const chunks = parts.map(part => part.chunk);
    for (let ready = 0; ready < 2 ** parts.length; ready++) {
      const columns = new Map(parts.filter((_, i) => ready & (1 << i)).map(part => [part.chunk.key, part.columns]));
      const placements = new Map([...columns].map(([key, value]) => [key, placeTimelineBars(value, kindBasis).placement]));
      const layout = layoutTimeline({ revision: 'r', domain: [0, 300], chunks }, { rows: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], placements });
      const drawn: string[] = [];
      barsInRow(layout, 0, 100, 300, (chunk, bar) => { drawn.push(chunk.barId(bar)); });
      const sums = sumTimelineRange(chunks.filter(({ key }) => placements.has(key)), columns, kindBasis, [100, 300]);
      expect(drawn, `ready ${ready.toString(2)}`).toEqual(ready ? ['long'] : []);
      expect([sums.carriedIn[0], sums.ms[0]], `ready ${ready.toString(2)}`).toEqual(ready ? [1, 150] : [0, 0]);
    }
  });

  it('counts a carried bar once across multiple chunks when its start chunk is absent, regardless of chunk order', () => {
    const bar: FlatBar = { id: 'span-3', start: 20, end: 280, kind: 1, members: [1] };
    const chunks = cutIntoChunks([bar], 3, 100);
    const c1 = itemAt(chunks, 1);
    const c2 = itemAt(chunks, 2);
    const cols = new Map([
      [c1.chunk.key, c1.columns],
      [c2.chunk.key, c2.columns],
    ]);

    const forward = sumTimelineRange([c1.chunk, c2.chunk], cols, kindBasis, [100, 250]);
    const reversed = sumTimelineRange([c2.chunk, c1.chunk], cols, kindBasis, [100, 250]);

    expect([...forward.started]).toEqual([0, 0]);
    expect([...forward.carriedIn]).toEqual([0, 1]);
    expect([...forward.ms]).toEqual([0, 150]);
    expect([...reversed.started]).toEqual([...forward.started]);
    expect([...reversed.carriedIn]).toEqual([...forward.carriedIn]);
    expect([...reversed.ms]).toEqual([...forward.ms]);
  });

  it('produces the same totals when the start chunk arrives later in the chunks array', () => {
    const bars: FlatBar[] = [
      { id: 'b0', start: 40, end: 180, kind: 0, members: [0] },
      { id: 'b1', start: 120, end: 160, kind: 1, members: [1] },
    ];
    const chunks = cutIntoChunks(bars, 2, 100);
    const c0 = itemAt(chunks, 0);
    const c1 = itemAt(chunks, 1);
    const cols = new Map([
      [c0.chunk.key, c0.columns],
      [c1.chunk.key, c1.columns],
    ]);

    const inOrder = sumTimelineRange([c0.chunk, c1.chunk], cols, kindBasis, [80, 150]);
    const lateStart = sumTimelineRange([c1.chunk, c0.chunk], cols, kindBasis, [80, 150]);

    expect([...inOrder.started]).toEqual([0, 1]);
    expect([...inOrder.carriedIn]).toEqual([1, 0]);
    expect([...inOrder.ms]).toEqual([70, 30]);
    expect([...lateStart.started]).toEqual([...inOrder.started]);
    expect([...lateStart.carriedIn]).toEqual([...inOrder.carriedIn]);
    expect([...lateStart.ms]).toEqual([...inOrder.ms]);
  });

  it('gives a carried bar to the first chunk that carries it, in either arrival order', () => {
    const bar: FlatBar = { id: 'span-3', start: 50, end: 250, kind: 0, members: [0] };
    const first = makeChunk('c1', 100, 200, [bar], 1);
    const next = makeChunk('c2', 200, 300, [{ ...bar, kind: 1, members: [1] }], 1);
    for (const by of ['kind', 'member'] as const) {
      const basis: TimelineRowBasis = { ...kindBasis, by };
      for (const pair of [[first, next], [next, first]]) {
        const sums = (columns: typeof pair) => sumTimelineRange(pair.map(x => x.chunk), new Map(columns.map(x => [x.chunk.key, x.columns])), basis, [100, 240]);
        expect([...sums(pair).carriedIn]).toEqual([1, 0]);
        expect([...sums(pair).ms]).toEqual([140, 0]);
        // The first chunk owns the bar before its columns are there, so the total does not move to another row and back.
        expect([...sums([next]).carriedIn]).toEqual([0, 0]);
        expect([...sums([next]).ms]).toEqual([0, 0]);
      }
    }
  });

  it('guards against carried copies that disagree on their end, which the type forbids, by keeping the first copy as owner', () => {
    const first = makeChunk('c1', 100, 200, [{ id: 'x', start: 50, end: 210, kind: 0, members: [0] }], 1);
    const next = makeChunk('c2', 200, 300, [{ id: 'x', start: 50, end: 250, kind: 1, members: [1] }], 1);
    const cols = new Map([['c1', first.columns], ['c2', next.columns]]);
    for (const by of ['kind', 'member'] as const) {
      expect([...sumTimelineRange([next.chunk, first.chunk], cols, { ...kindBasis, by }, [200, 240]).ms]).toEqual([10, 0]);
      expect([...sumTimelineRange([next.chunk, first.chunk], cols, { ...kindBasis, by }, [220, 240]).ms]).toEqual([0, 0]);
    }
  });

  it('refuses chunks whose windows overlap', () => {
    const a = makeChunk('a', 0, 100, [], 0), b = makeChunk('b', 90, 200, [], 0);
    expect(() => sumTimelineRange([b.chunk, a.chunk], new Map(), kindBasis, [0, 200])).toThrow(RangeError);
    expect(() => sumTimelineRange([b.chunk, a.chunk], new Map(), { ...kindBasis, rowCount: 0 }, [0, 200])).toThrow(RangeError);
    // An empty range is answered before the chunks are looked at.
    expect([...sumTimelineRange([b.chunk, a.chunk], new Map(), kindBasis, [50, 50]).ms]).toEqual([0, 0]);
  });

  it('refuses a chunk whose window is empty', () => {
    const a = makeChunk('a', 0, 100, [], 0), b = makeChunk('b', 50, 50, [], 0);
    expect(() => sumTimelineRange([a.chunk, b.chunk], new Map(), kindBasis, [0, 100])).toThrow(RangeError);
  });

  it.each([100, 150])('asks no barId for a carried bar that starts at %i, not before the range end 100', start => {
    const barId = vi.fn();
    const { chunk } = makeChunk('c1', 200, 300, [{ id: 'late', start, end: 250, kind: 0, members: [0] }], 1, barId);
    sumTimelineRange([chunk], new Map(), kindBasis, [0, 100]);
    // Nothing is counted without rows, so no owner is looked up either.
    sumTimelineRange([chunk], new Map(), { ...kindBasis, rowCount: 0 }, [0, 300]);
    expect(barId).not.toHaveBeenCalled();
  });

  it('handles zero-length bars at from and at to', () => {
    const bars: FlatBar[] = [
      { id: 'at-from', start: 100, end: 100, kind: 0, members: [0] },
      { id: 'at-to', start: 200, end: 200, kind: 0, members: [0] },
    ];
    const { chunk, columns } = makeChunk('c0', 0, 300, bars, 0);
    const res = sumTimelineRange([chunk], new Map([['c0', columns]]), kindBasis, [100, 200]);

    expect([...res.started]).toEqual([1, 0]);
    expect([...res.carriedIn]).toEqual([0, 0]);
    expect([...res.ms]).toEqual([0, 0]);
  });

  it('handles zero-length bars on from and on to at a chunk border after kept totals are built', () => {
    const c0 = makeChunk('c0', 0, 200, [{ id: 'z-100', start: 100, end: 100, kind: 0, members: [0] }], 0);
    const c1 = makeChunk('c1', 200, 400, [{ id: 'z-200', start: 200, end: 200, kind: 1, members: [1] }], 0);
    const chunks = [c0.chunk, c1.chunk];
    const cols = new Map([
      ['c0', c0.columns],
      ['c1', c1.columns],
    ]);

    for (const by of ['kind', 'member'] as const) {
      const basis: TimelineRowBasis = { ...kindBasis, by };
      // Warm kept totals for both chunks over the full span.
      const warm = sumTimelineRange(chunks, cols, basis, [0, 400]);
      expect([...warm.started]).toEqual([1, 1]);
      expect([...warm.carriedIn]).toEqual([0, 0]);
      expect([...warm.ms]).toEqual([0, 0]);

      // z-100 sits exactly on `to = 100` while c0.to = 200 > 100 and c0.lastEnd = 100 <= 100.
      const endsAt100 = sumTimelineRange(chunks, cols, basis, [0, 100]);
      expect([...endsAt100.started]).toEqual([0, 0]);
      expect([...endsAt100.carriedIn]).toEqual([0, 0]);
      expect([...endsAt100.ms]).toEqual([0, 0]);

      // z-100 sits exactly on `from = 100` while c0.to = 200 > 100 and c0.lastEnd = 100 <= 100.
      const startsAt100 = sumTimelineRange(chunks, cols, basis, [100, 200]);
      expect([...startsAt100.started]).toEqual([1, 0]);
      expect([...startsAt100.carriedIn]).toEqual([0, 0]);
      expect([...startsAt100.ms]).toEqual([0, 0]);

      // Chunk border at 200: z-200 is excluded when to = 200 and included when from = 200.
      const beforeBorder = sumTimelineRange(chunks, cols, basis, [0, 200]);
      expect([...beforeBorder.started]).toEqual([1, 0]);
      const afterBorder = sumTimelineRange(chunks, cols, basis, [200, 400]);
      expect([...afterBorder.started]).toEqual([0, 1]);
    }
  });

  it('sums again when only the columns are a new object', () => {
    const { chunk, columns } = makeChunk('c0', 0, 100, [{ id: 'a', start: 10, end: 40, kind: 0, members: [0] }], 0);
    const sum = (cols: TimelineColumns) => [...sumTimelineRange([chunk], new Map([['c0', cols]]), kindBasis, [0, 100]).ms];
    expect(sum(columns)).toEqual([30, 0]);
    expect(sum({ ...columns, kind: Uint16Array.from([1]) })).toEqual([0, 30]);
  });

  it('uses kept totals on a second call without reading start of a chunk wholly inside', () => {
    const c0 = makeChunk(
      'c0',
      0,
      100,
      [
        { id: 'a', start: 10, end: 40, kind: 0, members: [0] },
        { id: 'b', start: 50, end: 90, kind: 1, members: [1] },
      ],
      0,
    );
    const c1 = makeChunk('c1', 100, 200, [{ id: 'c', start: 110, end: 150, kind: 0, members: [0] }], 0);
    const rawStart0 = c0.chunk.start;
    const rawStart1 = c1.chunk.start;
    let reads0 = 0;
    let reads1 = 0;
    Object.defineProperty(c0.chunk, 'start', {
      get() {
        reads0++;
        return rawStart0;
      },
    });
    Object.defineProperty(c1.chunk, 'start', {
      get() {
        reads1++;
        return rawStart1;
      },
    });
    const cols = new Map([
      ['c0', c0.columns],
      ['c1', c1.columns],
    ]);

    // First call over [0, 100]: builds kept totals for c0, does not build totals for c1 (c1.from >= to).
    const first = sumTimelineRange([c0.chunk, c1.chunk], cols, kindBasis, [0, 100]);
    expect([...first.started]).toEqual([1, 1]);
    expect([...first.ms]).toEqual([30, 40]);
    expect(reads0).toBeGreaterThan(0);
    expect(reads1).toBe(0);

    // Second call over the whole period [0, 200]: c0 uses kept totals without reading start; c1 builds once.
    reads0 = 0;
    const second = sumTimelineRange([c0.chunk, c1.chunk], cols, kindBasis, [0, 200]);
    expect([...second.started]).toEqual([2, 1]);
    expect([...second.ms]).toEqual([70, 40]);
    expect(reads0).toBe(0);
    expect(reads1).toBeGreaterThan(0);

    // Third call over [0, 200]: neither chunk reads start.
    reads0 = 0;
    reads1 = 0;
    const third = sumTimelineRange([c0.chunk, c1.chunk], cols, kindBasis, [0, 200]);
    expect([...third.started]).toEqual([2, 1]);
    expect([...third.ms]).toEqual([70, 40]);
    expect(reads0).toBe(0);
    expect(reads1).toBe(0);
  });

  it('returns zeros for empty and reversed ranges', () => {
    const bars: FlatBar[] = [{ id: 'b0', start: 50, end: 150, kind: 0, members: [0] }];
    const { chunk, columns } = makeChunk('c0', 0, 200, bars, 0);
    const cols = new Map([['c0', columns]]);

    const empty = sumTimelineRange([chunk], cols, kindBasis, [100, 100]);
    expect(empty.range).toEqual([100, 100]);
    expect([...empty.started]).toEqual([0, 0]);
    expect([...empty.carriedIn]).toEqual([0, 0]);
    expect([...empty.ms]).toEqual([0, 0]);

    const reversed = sumTimelineRange([chunk], cols, kindBasis, [150, 50]);
    expect(reversed.range).toEqual([150, 50]);
    expect([...reversed.started]).toEqual([0, 0]);
    expect([...reversed.carriedIn]).toEqual([0, 0]);
    expect([...reversed.ms]).toEqual([0, 0]);
  });

  it('calls barId only for carried bars and never for non-carried bars', () => {
    const carriedBar: FlatBar = { id: 'carried-0', start: 20, end: 160, kind: 0, members: [0] };
    const ownBarA: FlatBar = { id: 'own-1', start: 110, end: 140, kind: 0, members: [0] };
    const ownBarB: FlatBar = { id: 'own-2', start: 150, end: 190, kind: 1, members: [1] };

    const barIdSpy = vi.fn();
    const { chunk, columns } = makeChunk('c1', 100, 200, [carriedBar, ownBarA, ownBarB], 1, barIdSpy);
    const res = sumTimelineRange([chunk], new Map([['c1', columns]]), kindBasis, [100, 200]);

    expect([...res.started]).toEqual([1, 1]);
    expect([...res.carriedIn]).toEqual([1, 0]);
    expect([...res.ms]).toEqual([90, 40]);
    expect(barIdSpy).toHaveBeenCalledTimes(1);
    expect(barIdSpy).toHaveBeenCalledWith(0);
  });
});

describe('placeTimelineBars and paintTimelineBars (#4934)', () => {
  it('places bars by kind in short form and counts unplaced for NO_ROW and out-of-table kinds', () => {
    const columns: TimelineColumns = {
      kind: Uint16Array.from([0, 1, 2, 9]),
    };
    const basis: TimelineRowBasis = {
      by: 'kind',
      rowOf: Uint32Array.from([2, TIMELINE_NO_ROW, 0]),
      rowCount: 3,
    };
    const { placement, unplaced } = placeTimelineBars(columns, basis);
    expect('bar' in placement).toBe(false);
    expect([...placement.row]).toEqual([2, TIMELINE_NO_ROW, 0, TIMELINE_NO_ROW]);
    expect(unplaced).toBe(2);
  });

  it('places bars by member in list form: 0, 1, 2 members, duplicate row collapse, NO_ROW, out-of-table', () => {
    // Bar 0: 0 members -> unplaced
    // Bar 1: 1 valid member (m=0 -> row 1)
    // Bar 2: 2 valid members on different rows (m=0 -> row 1, m=2 -> row 0)
    // Bar 3: 2 members mapping to the same row (m=0 -> row 1, m=3 -> row 1) -> single entry
    // Bar 4: only NO_ROW (m=1) and out-of-table (m=9) -> unplaced
    const columns: TimelineColumns = {
      kind: Uint16Array.from([0, 0, 0, 0, 0]),
      members: {
        at: Uint32Array.from([0, 0, 1, 3, 5, 7]),
        id: Uint32Array.from([0, 0, 2, 0, 3, 1, 9]),
      },
    };
    const basis: TimelineRowBasis = {
      by: 'member',
      rowOf: Uint32Array.from([1, TIMELINE_NO_ROW, 0, 1]),
      rowCount: 2,
    };
    const { placement, unplaced } = placeTimelineBars(columns, basis);
    expect('bar' in placement).toBe(true);
    if ('bar' in placement) {
      expect([...placement.bar]).toEqual([1, 2, 2, 3]);
      expect([...placement.row]).toEqual([1, 1, 0, 1]);
    }
    expect(unplaced).toBe(2);
  });

  it('places and sums on rows past 65,535', () => {
    const rowCount = 70_000, last = rowCount - 1;
    const basis: TimelineRowBasis = { by: 'member', rowOf: Uint32Array.from({ length: rowCount }, (_, i) => i), rowCount };
    const { chunk, columns } = makeChunk('c0', 0, 100, [
      { id: 'a', start: 0, end: 10, kind: 0, members: [65_535, last] },
      { id: 'b', start: 5, end: 25, kind: 0, members: [last] },
    ], 0);
    const { placement, unplaced } = placeTimelineBars(columns, basis);
    expect([...placement.row]).toEqual([65_535, last, last]);
    expect(unplaced).toBe(0);
    const sums = sumTimelineRange([chunk], new Map([['c0', columns]]), basis, [0, 100]);
    expect([sums.ms[65_535], sums.ms[last], sums.started[last], sums.ms[last - 65_536]]).toEqual([10, 30, 2, 0]);
  });

  it('treats missing members with by: member as all unplaced', () => {
    const columns: TimelineColumns = { kind: Uint16Array.from([0, 1, 2]) };
    const basis: TimelineRowBasis = {
      by: 'member',
      rowOf: Uint32Array.from([0, 1]),
      rowCount: 2,
    };
    const { placement, unplaced } = placeTimelineBars(columns, basis);
    expect('bar' in placement).toBe(true);
    if ('bar' in placement) {
      expect([...placement.bar]).toEqual([]);
      expect([...placement.row]).toEqual([]);
    }
    expect(unplaced).toBe(3);
  });

  it('paints bars by kind and defaults out-of-table kinds to 0', () => {
    const columns: TimelineColumns = { kind: Uint16Array.from([0, 1, 2, 5]) };
    const colorOfKind = Uint8Array.from([3, 7, 1]);
    expect([...paintTimelineBars(columns, colorOfKind)]).toEqual([3, 7, 1, 0]);
  });

  it('carries a bar ending exactly at chunk from without adding to started, carriedIn, or ms', () => {
    const bars: FlatBar[] = [
      { id: 'boundary', start: 4, end: 10, kind: 0, members: [0] },
      { id: 'inside', start: 12, end: 15, kind: 1, members: [1] },
    ];
    const [c0, c1] = cutIntoChunks(bars, 2, 10);
    expect(c0!.chunk.carried).toBe(0);
    expect(c1!.chunk.carried).toBe(1);
    expect(c1!.chunk.barId(0)).toBe('boundary');

    const basis: TimelineRowBasis = {
      by: 'kind',
      rowOf: Uint32Array.from([0, 1]),
      rowCount: 2,
    };
    const cols = new Map<string, TimelineColumns>([
      [c0!.chunk.key, c0!.columns],
      [c1!.chunk.key, c1!.columns],
    ]);

    const c1Only = sumTimelineRange([c1!.chunk], cols, basis, [10, 20]);
    expect([...c1Only.started]).toEqual([0, 1]);
    expect([...c1Only.carriedIn]).toEqual([0, 0]);
    expect([...c1Only.ms]).toEqual([0, 3]);

    const both = sumTimelineRange([c0!.chunk, c1!.chunk], cols, basis, [10, 20]);
    expect([...both.started]).toEqual([0, 1]);
    expect([...both.carriedIn]).toEqual([0, 0]);
    expect([...both.ms]).toEqual([0, 3]);
  });
});
