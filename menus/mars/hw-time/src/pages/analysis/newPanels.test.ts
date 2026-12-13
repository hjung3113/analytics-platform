import { describe, expect, it } from 'vitest';
import type { HwTimeMatrix } from '../../endpoints';
import { validPanelDate, verdictCodec, dateCodec } from '../../endpoints';
import { checkedMotionsByModule } from '../../shared/hierarchy';
import { chartRows } from './stepped';
import { heatmapValues, paretoItems, verdictCounts } from './newPanelData';

const matrix: HwTimeMatrix = {
  equipment: ['PHOTO0103'], modules: ['PM1'], motions: [{ id: 'Pump', color: 'chart-series-1' }, { id: 'Vent', color: 'chart-series-2' }],
  cells: [{ equipmentId: 'PHOTO0103', moduleId: 'PM1', module: { value: 9, lower: null, upper: null, status: 'over' }, motions: {
    Pump: { value: 6, lower: 1, upper: 5, status: 'over' }, Vent: { value: 3, lower: 1, upper: 5, status: 'normal' },
  } }], limits: { maxRows: 96 },
};
const checks = { modules: ['PM1'], motions: ['Pump', 'Vent'], motionsByModule: new Map([['PM1', ['Pump', 'Vent']]]) };
describe('new HW Time panels', () => {
  it.each(['normal', 'over', 'under', 'unjudgeable'] as const)('keeps the server %s category even when another verdict is emphasized', status => {
    const data = structuredClone(matrix);
    data.cells[0]!.motions.Pump!.status = status;
    expect(heatmapValues(data, checks, 'Pump', 'over', 'ko')[0]).toMatchObject({ value: 6, category: status });
  });
  it.each(['normal', 'over', 'under', 'unjudgeable'])('accepts verdict %s and rejects malformed values', value => {
    expect(verdictCodec.decode(value)).toBe(value);
    expect(verdictCodec.decode(`${value}!`)).toBeNull();
  });
  it('validates calendar days and the half-open applied wall-clock range', () => {
    expect(dateCodec.decode('2026-02-30')).toBeNull();
    expect(dateCodec.decode('2026-9-19')).toBeNull();
    expect(validPanelDate('2026-09-19', '2026-09-19T09:00:00', '2026-09-26T00:00:00')).toBe(true);
    expect(validPanelDate('2026-09-26', '2026-09-19T09:00:00', '2026-09-26T00:00:00')).toBe(false);
  });
  it('counts all selected matrix judgements including normal and unjudgeable', () => {
    expect(verdictCounts({ PM: matrix }, () => checks)).toEqual({ normal: 1, over: 1, under: 0, unjudgeable: 0 });
  });
  it('orders Motion/Module exceedance counts descending; SDK Pareto owns the cumulative line', () => {
    expect(paretoItems({ PM: matrix }, () => checks)).toEqual([{ id: 'PM1/Pump', label: 'PM1 · Pump', value: 1 }, { id: 'PM1/Vent', label: 'PM1 · Vent', value: 0 }]);
  });
  it.each([2, 3, 4] as const)('heatmap follows step %s without rejudging values', step => {
    const cells = heatmapValues(matrix, checks, step > 2 ? 'Pump' : null, null, 'ko');
    expect(cells[0]!.value).toBe(step === 2 ? 9 : 6);
    expect(cells[0]!.status?.tone).toBe('danger');
  });
  it('verdict emphasis leaves the heatmap values and population intact', () => {
    const all = heatmapValues(matrix, checks, 'Vent', null, 'ko');
    const selected = heatmapValues(matrix, checks, 'Vent', 'normal', 'ko');
    expect(selected.map(cell => cell.value)).toEqual(all.map(cell => cell.value));
    expect(selected[0]!.status?.label).toContain('정상');
  });
  it('projects an omitted applicable heatmap cell as unmeasured without a judgement', () => {
    const equipmentId = 'PHOTO0105';
    const data = { ...matrix, equipment: [...matrix.equipment, equipmentId] };
    const cells = heatmapValues(data, checks, 'Pump', 'unjudgeable', 'ko');
    expect(cells[0]).toMatchObject({ value: 6, category: 'over' });
    expect(cells[1]).toEqual({ x: 'PM1', y: equipmentId, value: null, actionable: false, markSelectable: false });
  });
});

describe('sparse Motion–Module membership', () => {
  const sparse: HwTimeMatrix = {
    ...matrix, modules: ['M1', 'M2'], cells: ['M1', 'M2'].map((moduleId, index) => {
      const cell = matrix.cells[0]!;
      const motion = index === 0 ? 'Pump' : 'Vent';
      return { ...cell, moduleId, motions: { [motion]: cell.motions[motion]! } };
    }),
  };
  const type = { id: 'PM', modules: sparse.modules, motions: ['Pump', 'Vent'], modulesByMotion: { Pump: ['M1'], Vent: ['M2'] } };
  const selected = { ...type, motionsByModule: checkedMotionsByModule(type, type) };
  const selection = () => selected;
  const args = { matrices: { PM: sparse }, typeId: 'PM', motionId: null, moduleId: null, selection };

  it('uses only real pairs in the overview mean and preserves a missing reading for a real pair', () => {
    expect(chartRows({ ...args, depth: 1 }).series[0]?.points[0]?.[1]).toBe(4.5);
    const missing = { ...sparse, cells: [sparse.cells[0]!, { ...sparse.cells[1]!, motions: {} }] };
    expect(chartRows({ ...args, matrices: { PM: missing }, depth: 1 }).series[0]?.points[0]?.[1]).toBeNull();
  });

  it('limits a Motion bar to its Module branch', () => {
    expect(chartRows({ ...args, depth: 3, motionId: 'Pump' }).series[0]?.points).toEqual([['PHOTO0103 · M1', 6]]);
  });

  it('counts only actual pairs in Donut and Pareto', () => {
    expect(verdictCounts(args.matrices, selection)).toEqual({ normal: 1, over: 1, under: 0, unjudgeable: 0 });
    expect(paretoItems(args.matrices, selection).map(item => item.id)).toEqual(['M1/Pump', 'M2/Vent']);
    const missing = { ...sparse, cells: [sparse.cells[0]!, { ...sparse.cells[1]!, motions: {} }] };
    expect(verdictCounts({ PM: missing }, selection)).toEqual({ normal: 0, over: 1, under: 0, unjudgeable: 1 });
  });

  it('sums real pairs for each Module in the heatmap and narrows to the chosen branch', () => {
    expect(heatmapValues(sparse, selected, null, null, 'en').map(cell => cell.value)).toEqual([6, 3]);
    expect(heatmapValues(sparse, selected, 'Pump', null, 'en').map(cell => cell.x)).toEqual(['M1']);
  });
});
