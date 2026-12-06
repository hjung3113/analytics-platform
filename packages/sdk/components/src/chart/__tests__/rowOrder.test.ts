import { describe, expect, it } from 'vitest';
import { orderRows, type OrderableRow } from '../rowOrder';

// Two equipments × two modules; EQB's group total (3+9=12) beats EQA's (5+4=9).
const row = (eq: string, mod: string, total: number | null): OrderableRow => ({ category: `${eq}.${mod}`, levels: [eq, mod], total });
const ROWS = [row('EQA', 'PM1', 5), row('EQA', 'PM2', 4), row('EQB', 'PM1', 3), row('EQB', 'PM2', 9)];
const cats = (rows: readonly OrderableRow[]) => rows.map(r => r.category);

describe('orderRows (#2394)', () => {
  it('keeps the input order by default and does not change the input', () => {
    const input = [...ROWS];
    expect(cats(orderRows(input).rows)).toEqual(cats(ROWS));
    expect(input).toEqual(ROWS);
    expect(orderRows(ROWS).groups).toBeUndefined();
  });

  it('keeps non-adjacent rows of one group where they are under original (no swap)', () => {
    const split = [row('EQA', 'PM1', 1), row('EQB', 'PM1', 2), row('EQA', 'PM2', 3)];
    expect(cats(orderRows(split).rows)).toEqual(['EQA.PM1', 'EQB.PM1', 'EQA.PM2']);
    expect(cats(orderRows(split, { levelLabels: ['설비', 'Module'] }).rows)).toEqual(['EQA.PM1', 'EQB.PM1', 'EQA.PM2']);
  });

  it('orders groups by their summed total and rows inside each group, groups staying contiguous', () => {
    expect(cats(orderRows(ROWS, { sort: 'total-desc' }).rows)).toEqual(['EQB.PM2', 'EQB.PM1', 'EQA.PM1', 'EQA.PM2']);
    expect(cats(orderRows(ROWS, { sort: 'total-asc' }).rows)).toEqual(['EQA.PM2', 'EQA.PM1', 'EQB.PM1', 'EQB.PM2']);
  });

  it('keeps the input order inside a group when asked', () => {
    expect(cats(orderRows(ROWS, { sort: 'total-desc', sortWithinGroups: false }).rows)).toEqual(['EQB.PM1', 'EQB.PM2', 'EQA.PM1', 'EQA.PM2']);
  });

  it('swaps the levels: the inner key groups the rows, in first-appearance order under original', () => {
    const { rows, groups } = orderRows(ROWS, { swap: true, levelLabels: ['설비', 'Module'] });
    expect(cats(rows)).toEqual(['EQA.PM1', 'EQB.PM1', 'EQA.PM2', 'EQB.PM2']);
    expect(groups!.header).toBe('Module');
    expect(groups!.byCategory.get('EQB.PM1')).toEqual({ group: 'PM1', label: 'EQB' });
  });

  it('swaps and sorts together (PM2 group 13 > PM1 group 8)', () => {
    expect(cats(orderRows(ROWS, { swap: true, sort: 'total-desc' }).rows)).toEqual(['EQB.PM2', 'EQA.PM2', 'EQA.PM1', 'EQB.PM1']);
  });

  it('gives Frame row groups for the declared levels', () => {
    const { groups } = orderRows(ROWS, { levelLabels: ['설비', 'Module'] });
    expect(groups!.header).toBe('설비');
    expect(groups!.byCategory.get('EQA.PM2')).toEqual({ group: 'EQA', label: 'PM2' });
  });

  it('puts unmeasured rows and all-unmeasured groups last in both directions, ties stable', () => {
    const rows = [row('EQN', 'PM1', null), row('EQT', 'PM1', 2), row('EQT', 'PM2', null), row('EQU', 'PM1', 2)];
    for (const sort of ['total-desc', 'total-asc'] as const)
      expect(cats(orderRows(rows, { sort }).rows)).toEqual(['EQT.PM1', 'EQT.PM2', 'EQU.PM1', 'EQN.PM1']);
  });

  it('ignores a non-finite total in the group sum', () => {
    const rows = [row('EQA', 'PM1', Number.NaN), row('EQA', 'PM2', 1), row('EQB', 'PM1', 2)];
    expect(cats(orderRows(rows, { sort: 'total-desc', sortWithinGroups: false }).rows)).toEqual(['EQB.PM1', 'EQA.PM1', 'EQA.PM2']);
    // Inside a group a non-finite total sorts like an unmeasured one: last.
    expect(cats(orderRows(rows, { sort: 'total-desc' }).rows)).toEqual(['EQB.PM1', 'EQA.PM2', 'EQA.PM1']);
  });
});
