import { describe, expect, it } from 'vitest';
import type { HtmJudgement, HwTimeMatrix, HwTimeMatrixCell } from '../../../endpoints';
import { matrixRows } from '../matrixRows';
import { sumMotionRunCounts } from '../runCountsData';

const normal: HtmJudgement = { value: 3.1, lower: 2.4, upper: 4.0, status: 'normal' };
const cell = (equipmentId: string, runCounts?: HwTimeMatrixCell['runCounts'], motion = 'Pump'): HwTimeMatrixCell =>
  ({ equipmentId, moduleId: 'LK1', motions: { [motion]: normal }, module: normal, ...(runCounts ? { runCounts } : {}) });
const sum = (cells: HwTimeMatrixCell[], motion = 'Pump', equipment = ['SYNTH0001', 'SYNTH0002']) => {
  const matrix: HwTimeMatrix = { equipment, modules: ['LK1', 'LK2'], motions: [], cells, limits: { maxRows: 100 } };
  return sumMotionRunCounts(matrixRows(matrix, new Set(['LK1'])), motion);
};
const first = cell('SYNTH0001', { Pump: { total: 24, sumSeconds: 74.5, over: 1, under: 0 } });

describe('sumMotionRunCounts', () => {
  it('adds total and sumSeconds over every expected row', () => {
    expect(sum([first, cell('SYNTH0002', { Pump: { total: 12, sumSeconds: 36.5, over: 0, under: 2 } })]))
      .toEqual({ total: 36, sumSeconds: 111, uncounted: 0 });
  });

  it('returns null, not 0, when the answer has no counts', () => {
    expect(sum([cell('SYNTH0001'), cell('SYNTH0002')])).toBeNull();
    expect(sum([])).toBeNull();
    expect(sum([], 'Pump', [])).toBeNull();
  });

  it.each([
    ['the cell was omitted', []],
    ['the cell has no counts', [cell('SYNTH0002')]],
    ['the cell has counts without the Motion', [cell('SYNTH0002', {})]],
  ])('says how many rows are missing from the sum when %s', (_name, second) => {
    expect(sum([first, ...second])).toEqual({ total: 24, sumSeconds: 74.5, uncounted: 1 });
  });

  it('keeps a counted 0 as 0', () => {
    const none = { Pump: { total: 0, sumSeconds: 0, over: 0, under: 0 } };
    expect(sum([cell('SYNTH0001', none), cell('SYNTH0002', none)])).toEqual({ total: 0, sumSeconds: 0, uncounted: 0 });
  });

  it('does not read an inherited property for a Motion named like one', () => {
    expect(sum([cell('SYNTH0001', {}, 'constructor')], 'constructor')).toBeNull();
  });
});
