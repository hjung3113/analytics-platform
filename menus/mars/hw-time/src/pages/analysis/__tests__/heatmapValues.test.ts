import { describe, expect, it } from 'vitest';
import type { HwTimeMatrix } from '../../../endpoints';
import { heatmapValues } from '../newPanelData';

describe('HW Time checked Motion heatmap values', () => {
  const missing = { value: null, lower: 1, upper: 4, status: 'unjudgeable', reason: 'no-criteria' } as const;
  const normal = { value: 3, lower: 1, upper: 4, status: 'normal' } as const;
  const checks = { modules: ['M1'], motions: ['Pump', 'Vent'], motionsByModule: new Map([['M1', ['Pump', 'Vent']]]) };
  const matrix: HwTimeMatrix = {
    equipment: ['SYNTH001'], modules: ['M1'], motions: [], limits: { maxRows: 1 },
    cells: [{ equipmentId: 'SYNTH001', moduleId: 'M1', module: normal, motions: { Pump: missing, Vent: missing, Other: normal } }],
  };

  it('shows all checked values as unjudgeable even when the unfiltered Module is normal', () => {
    expect(heatmapValues(matrix, checks, null, null, 'ko')[0]).toMatchObject({
      value: null, category: 'unjudgeable', status: undefined,
    });
  });

  it('preserves a missing total and the normal category when some checked values are present and within limits', () => {
    const data: HwTimeMatrix = { ...matrix, cells: matrix.cells.map(cell => ({ ...cell, motions: { ...cell.motions, Vent: normal } })) };
    expect(heatmapValues(data, checks, null, null, 'ko')[0]).toMatchObject({
      value: null, category: 'normal', status: undefined,
    });
  });
});
