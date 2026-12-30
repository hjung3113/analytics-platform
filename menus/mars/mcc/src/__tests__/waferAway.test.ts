import { describe, expect, it } from 'vitest';
import { buildWaferRows, waferAway, type PicturedWaferChunk } from '../waferRows';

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

const away = (chunks: readonly PicturedWaferChunk[], shownRows: readonly string[]) =>
  waferAway(model, chunks.map(({ chunk }) => chunk),
    new Map(chunks.map(({ chunk, placement }) => [chunk.key, placement])), time, shownRows);

describe('wafer rows outside the viewport', () => {
  it.each([
    [[0], 'above', 0], [[2], 'below', 2], [[2, 0], 'above', 0],
    [[4], 'none', 4], [[5], 'unknown', 5], [[5, 4], 'none', 4],
  ] as const)('names the offscreen destination for occupied rows %j', (rows, kind, target) => {
    expect(away([painted(rows)], ids(1))).toEqual({ kind, rowId: model.rows[target]?.id });
  });

  it('reports no Motion when all bars miss the shown time', () => {
    expect(away([painted([0], 0, 15, 2, 4), painted([], 15)], ids(1))).toEqual({ kind: 'empty' });
  });

  it('names the row with a bar even when an earlier wafer stay would fit', () => {
    expect(away([painted([1])], ids(2, 3, 4, 5))).toEqual({ kind: 'above', rowId: model.rows[1]?.id });
  });

  it('takes a row with a bar when only two rows touch the plot', () => {
    expect(away([painted([1])], ids(2, 3))).toEqual({ kind: 'above', rowId: model.rows[1]?.id });
  });

  it('names a split row at the top and a row with a bar touching the right edge', () => {
    expect(away([painted([1], 20, 30, 20, 23)], ids(1, 2))).toEqual({ kind: 'above', rowId: model.rows[1]?.id });
  });
});
