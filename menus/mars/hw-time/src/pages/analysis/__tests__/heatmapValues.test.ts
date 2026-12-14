import { describe, expect, it } from 'vitest';
import type { HwTimeMatrix } from '../../../endpoints';
import { heatmapValues } from '../newPanelData';

describe('HW Time checked Motion heatmap values', () => {
  const missing = { value: null, lower: 1, upper: 4, status: 'unjudgeable', reason: 'not-measured' } as const;
  const noCriteriaValue = { value: 3, lower: null, upper: null, status: 'unjudgeable', reason: 'no-criteria' } as const;
  const normal = { value: 3, lower: 1, upper: 4, status: 'normal' } as const;
  const over = { value: 9, lower: 1, upper: 4, status: 'over' } as const;
  const under = { value: 0.5, lower: 1, upper: 4, status: 'under' } as const;
  const checks = { modules: ['M1'], motions: ['Pump', 'Vent'], motionsByModule: new Map([['M1', ['Pump', 'Vent']]]) };
  const matrix: HwTimeMatrix = {
    equipment: ['SYNTH001'], modules: ['M1'], motions: [], limits: { maxRows: 1 },
    cells: [{ equipmentId: 'SYNTH001', moduleId: 'M1', module: normal, motions: { Pump: missing, Vent: missing, Other: normal } }],
  };

  it('shows all checked values as unjudgeable even when the unfiltered Module is normal', () => {
    expect(heatmapValues(matrix, checks, null, null, 'ko')[0]).toMatchObject({
      value: null, category: 'unjudgeable', status: undefined,
    });
    expect(heatmapValues(matrix, checks, null, 'unjudgeable', 'ko')[0]?.status?.label).toBe('미측정 — 판정 불가');
  });

  it('marks a partly measured cell as unjudgeable (never normal) and labels it partly not measured', () => {
    const data: HwTimeMatrix = { ...matrix, cells: matrix.cells.map(cell => ({ ...cell, motions: { ...cell.motions, Vent: normal } })) };
    expect(heatmapValues(data, checks, null, null, 'ko')[0]).toMatchObject({
      value: null, category: 'unjudgeable', status: undefined,
    });
    expect(heatmapValues(data, checks, null, 'unjudgeable', 'ko')[0]?.status?.label).toBe('일부 미측정 — 판정 불가');
  });

  it('lets checked over and under win over missing values and keeps valued no-criteria behaviour', () => {
    const withOver: HwTimeMatrix = { ...matrix, cells: matrix.cells.map(cell => ({ ...cell, motions: { ...cell.motions, Vent: over } })) };
    const withUnder: HwTimeMatrix = { ...matrix, cells: matrix.cells.map(cell => ({ ...cell, motions: { ...cell.motions, Vent: under } })) };
    const withNoCriteria: HwTimeMatrix = { ...matrix, cells: matrix.cells.map(cell => ({ ...cell, motions: { Pump: noCriteriaValue, Vent: normal } })) };
    expect(heatmapValues(withOver, checks, null, null, 'ko')[0]?.category).toBe('over');
    expect(heatmapValues(withUnder, checks, null, null, 'ko')[0]?.category).toBe('under');
    expect(heatmapValues(withNoCriteria, checks, null, null, 'ko')[0]).toMatchObject({ value: 6, category: 'normal' });
  });

  it('does not leak an unchecked over Motion from cell.module into the checked verdict', () => {
    const uncheckedOver: HwTimeMatrix = {
      ...matrix,
      cells: [{ equipmentId: 'SYNTH001', moduleId: 'M1', module: over, motions: { Pump: normal, Vent: normal, Other: over } }],
    };
    expect(heatmapValues(uncheckedOver, checks, null, null, 'ko')[0]).toMatchObject({
      value: 6, category: 'normal', status: undefined,
    });
    const partialUncheckedOver: HwTimeMatrix = {
      ...matrix,
      cells: [{ equipmentId: 'SYNTH001', moduleId: 'M1', module: over, motions: { Pump: missing, Vent: normal, Other: over } }],
    };
    expect(heatmapValues(partialUncheckedOver, checks, null, null, 'ko')[0]).toMatchObject({
      value: null, category: 'unjudgeable', status: undefined,
    });
  });

  it('treats an absent Object.prototype-named Motion as unjudgeable with and without drill', () => {
    const protoChecks = { modules: ['M1'], motions: ['Pump', 'toString'], motionsByModule: new Map([['M1', ['Pump', 'toString']]]) };
    const data: HwTimeMatrix = {
      ...matrix,
      cells: [{ equipmentId: 'SYNTH001', moduleId: 'M1', module: normal, motions: { Pump: normal } }],
    };
    expect(heatmapValues(data, protoChecks, null, null, 'ko')[0]).toMatchObject({
      value: null, category: 'unjudgeable', status: undefined,
    });
    expect(heatmapValues(data, protoChecks, null, 'unjudgeable', 'ko')[0]?.status?.label).toBe('일부 미측정 — 판정 불가');
    expect(heatmapValues(data, protoChecks, 'toString', null, 'ko')[0]).toMatchObject({
      value: null, category: 'unjudgeable', status: undefined,
    });
    expect(heatmapValues(data, protoChecks, 'toString', 'unjudgeable', 'ko')[0]?.status?.label).toBe('미측정 — 판정 불가');
  });
});
