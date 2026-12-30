import { describe, expect, it } from 'vitest';
import { buildWaferRows, firstWaferInSight, waferAway, type PicturedWaferChunk } from '../waferRows';

const visits = ['first', 'middle', 'last', 'later'].map((visitId, enteredAt) => ({
  visitId, waferName: visitId, lotId: 'L', enteredAt, enteredState: 'known' as const,
  leftAt: 50, leftState: 'known' as const,
}));
const model = buildWaferRows({ visits, indexOf: new Map(visits.map(({ visitId }, i) => [visitId, i])) }, 'ko');
const time = [10, 20] as const;
const ids = (...indices: number[]) => indices.map(index => model.rows[index]!.id);

function painted(rows: readonly number[], from = 0, to = 30, start = 12, end = 15): PicturedWaferChunk {
  return {
    chunk: { key: String(from), from, to, carried: 0, start: Float64Array.of(start), end: Float64Array.of(end), barId: () => 'motion' },
    placement: { row: Uint32Array.from(rows), bar: Uint32Array.from(rows, () => 0) },
  };
}

describe('wafer rows outside the viewport', () => {
  it.each([0, 4, 5])('hides the message when row %i has a visible bar', row => {
    expect(waferAway(model, [painted([row])], time, ids(row), [], 30)).toBeNull();
  });

  it('counts a visible bar that starts exactly at the right edge', () => {
    expect(waferAway(model, [painted([], 0, 20), painted([1], 20, 30, 20, 23)], time, ids(1), [], 30)).toBeNull();
  });

  it('waits for the right-edge placement while allowing the query to end there', () => {
    const ready = [painted([], 0, 20)];
    expect(waferAway(model, ready, time, ids(1), [], 30)).toBeNull();
    expect(waferAway(model, ready, time, ids(1), [], 20)).toEqual({ kind: 'empty' });
    expect(waferAway(model, [...ready, painted([], 20, 30)], time, ids(1), [], 30)).toEqual({ kind: 'empty' });
  });

  it('keeps the missing-data picture for a gap starting at the right edge', () => {
    const chunks = [painted([], 0, 20), painted([], 20, 30)];
    expect(waferAway(model, chunks, time, ids(1), [{ from: 20, to: 25 }], 30)).toBeNull();
    expect(waferAway(model, chunks, time, ids(1), [{ from: 21, to: 25 }], 30)).toEqual({ kind: 'empty' });
    expect(waferAway(model, chunks, time, ids(1), [{ from: 6, to: 10 }], 30)).toEqual({ kind: 'empty' });
  });

  it('counts partially visible rows at both plot edges', () => {
    expect(waferAway(model, [painted([0])], time, ids(0, 1), [], 30)).toBeNull();
    expect(waferAway(model, [painted([1])], time, ids(0, 1), [], 30)).toBeNull();
  });

  it.each([
    [[0], 'above', 0], [[2], 'below', 2], [[2, 0], 'above', 0],
    [[4], 'none', 4], [[5], 'unknown', 5], [[5, 4], 'none', 4],
  ] as const)('names the offscreen destination for occupied rows %j', (rows, kind, target) => {
    expect(waferAway(model, [painted(rows)], time, ids(1), [], 30)).toEqual({ kind, rowId: model.rows[target]?.id });
  });

  it('reports no Motion only when the complete visible time has no bars', () => {
    expect(waferAway(model, [painted([0], 0, 15, 2, 4), painted([], 15)], time, ids(1), [], 30))
      .toEqual({ kind: 'empty' });
  });

  it('uses the wafer start when that row would bring the first Motion into sight', () => {
    const chunks = [painted([1])];
    expect(waferAway(model, chunks, time, ids(2, 3, 4, 5), [], 30))
      .toEqual({ kind: 'above', rowId: firstWaferInSight(model, chunks, time) });
  });

  it.each([
    { name: 'all', chunks: [] },
    { name: 'end', chunks: [painted([], 0, 19)] },
    { name: 'start', chunks: [painted([], 11)] },
    { name: 'middle', chunks: [painted([], 0, 13), painted([0], 14)] },
  ])('keeps the existing picture when $name of the displayed time is unavailable', ({ chunks }) => {
    expect(waferAway(model, chunks, time, ids(1), [], 30)).toBeNull();
  });

  it('keeps the missing-data picture when a ready chunk has a gap in the visible time', () => {
    expect(waferAway(model, [painted([0])], time, ids(1), [{ from: 12, to: 13 }], 30)).toBeNull();
  });

  it('takes a row with a bar when only two rows touch the plot', () => {
    expect(waferAway(model, [painted([1])], time, ids(2, 3), [], 30))
      .toEqual({ kind: 'above', rowId: model.rows[1]?.id });
  });
});
