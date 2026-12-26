import { describe, expect, it } from 'vitest';
import type { HtmJudgement, HwTimeMatrixCell } from '../../../endpoints';
import { sumMotionRunCounts } from '../runCountsData';

const normal: HtmJudgement = { value: 3.1, lower: 2.4, upper: 4.0, status: 'normal' };

type CellInput = Pick<HwTimeMatrixCell, 'motions' | 'runCounts'>;

describe('sumMotionRunCounts', () => {
  it('sums total and sumSeconds for cells that have the Motion', () => {
    const cells: CellInput[] = [
      { motions: { Pump: normal, Vent: normal }, runCounts: { Pump: { total: 24, sumSeconds: 74.4, over: 1, under: 0 } } },
      { motions: { Pump: normal, Vent: normal }, runCounts: { Pump: { total: 12, sumSeconds: 36.6, over: 0, under: 2 } } },
    ];
    const result = sumMotionRunCounts(cells, 'Pump');
    expect(result).not.toBeNull();
    expect(result!.total).toBe(36);
    expect(result!.sumSeconds).toBeCloseTo(111.0, 6);
  });

  it('ignores cells where the Motion is not applicable (absent from motions)', () => {
    const cells: CellInput[] = [
      { motions: { Chuck: normal, Vent: normal }, runCounts: { Chuck: { total: 24, sumSeconds: 70 }, Vent: { total: 24, sumSeconds: 80 } } },
      { motions: { Chuck: normal }, runCounts: { Chuck: { total: 24, sumSeconds: 72 } } },
    ];
    expect(sumMotionRunCounts(cells, 'Vent')).toEqual({ total: 24, sumSeconds: 80 });
  });

  it('returns null when any cell that should have the Motion lacks runCounts', () => {
    const cells: CellInput[] = [
      { motions: { Pump: normal }, runCounts: { Pump: { total: 24, sumSeconds: 74.4, over: 1, under: 0 } } },
      { motions: { Pump: normal } },
    ];
    expect(sumMotionRunCounts(cells, 'Pump')).toBeNull();
  });

  it('returns null when any cell that should have the Motion lacks that Motion entry in runCounts', () => {
    const cells: CellInput[] = [
      { motions: { Pump: normal, Vent: normal }, runCounts: { Pump: { total: 24, sumSeconds: 74.4 } } },
    ];
    expect(sumMotionRunCounts(cells, 'Vent')).toBeNull();
  });

  it('returns null when no cell has the Motion, because nothing was counted', () => {
    expect(sumMotionRunCounts([], 'Pump')).toBeNull();
    expect(sumMotionRunCounts([{ motions: { Vent: normal }, runCounts: { Vent: { total: 24, sumSeconds: 80 } } }], 'Pump')).toBeNull();
  });

  it('keeps a counted 0 as 0 rather than null', () => {
    const cells: CellInput[] = [
      { motions: { Pump: normal }, runCounts: { Pump: { total: 0, sumSeconds: 0, over: 0, under: 0 } } },
      { motions: { Pump: normal }, runCounts: { Pump: { total: 0, sumSeconds: 0, over: 0, under: 0 } } },
    ];
    expect(sumMotionRunCounts(cells, 'Pump')).toEqual({ total: 0, sumSeconds: 0 });
  });
});
