import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { contextCapabilities, groupId, menuPermission, type ApiResponse, type MenuMeta } from '@ap/contracts';
import { EQUIPMENT, createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { HW_TIME_CONTEXT, HW_TIME_TARGET_KEYS, type HwTimeMatrix, type HwTimeMotionDays, type HwTimeRunRow } from '../../endpoints';
import { hwTimeMock } from '../index';

const menu: MenuMeta = {
  id: 'hw-time',
  group: groupId('hwTime'),
  label: { ko: 'HW Time', en: 'HW Time' },
  description: { ko: '', en: '' },
  path: '/hw-time',
  permission: menuPermission('analytics:view'),
  requiresScope: true,
  context: contextCapabilities({ ...HW_TIME_CONTEXT, ppid: 'unsupported', recipe: 'unsupported' }),
  pageType: 'analysis',
  query: { mode: 'apply', required: { anyContext: HW_TIME_TARGET_KEYS } },
  features: { export: false, savedView: false, annotate: false, compare: false },
  pageKeys: [],
};

const adapter = createMockAdapter({ endpoints: hwTimeMock, registry: { menus: [menu] }, latency: 0 });
const baseContext = {
  scopeId: 'MEM', from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00', roomNames: ['PHOTO'],
  lineNames: null, prcGroups: null, condition: null, membershipBasis: null, selection: null,
};

async function query<T>(endpoint: string, params: Record<string, unknown>, applied: Record<string, unknown> = {}): Promise<ApiResponse<T>> {
  return adapter.menuQuery({ endpoint, context: { ...baseContext, ...applied }, params }) as Promise<ApiResponse<T>>;
}

describe('hwTime.matrix runCounts (#4391)', () => {
  const previousRole = getRole();
  beforeEach(() => { setRole('engineer'); });
  afterEach(() => { setRole(previousRole); });

  it('omits runCounts on every cell when runCounts is not requested', async () => {
    const response = await query<HwTimeMatrix>('hwTime.matrix', { moduleType: 'LK' });
    expect(response.outcome, response.message).toBe('ok');
    expect(response.data!.cells.length).toBeGreaterThan(0);
    for (const cell of response.data!.cells) {
      expect('runCounts' in cell).toBe(false);
    }
  });

  it.each([false, 'true', 1, 0, null, {}])('refuses malformed runCounts=%j', async (badValue) => {
    const response = await query<HwTimeMatrix>('hwTime.matrix', { moduleType: 'LK', runCounts: badValue });
    expect(response).toMatchObject({ outcome: 'error', data: null });
  });

  it('matches motionDays count and sumSeconds and runRows.total across equipment, Modules and Motions', async () => {
    for (const [moduleType, pairs] of [
      ['LK', [['LK1', 'Pump'], ['LK1', 'Vent'], ['LK2', 'DoorOpen']]],
      ['PM', [['PM1', 'Chuck'], ['PM4', 'Chuck']]],
      ['TR', [['TR1', 'Pick']]],
    ] as const) {
      const matrixRes = await query<HwTimeMatrix>('hwTime.matrix', { moduleType, runCounts: true });
      expect(matrixRes.outcome, matrixRes.message).toBe('ok');
      const matrix = matrixRes.data!;
      const sampleEquipment = matrix.equipment.slice(0, 3);
      expect(sampleEquipment.length).toBeGreaterThanOrEqual(3);

      for (const [drillModule, drillMotion] of pairs) {
        const daysRes = await query<HwTimeMotionDays>('hwTime.motionDays', {
          moduleType, drillModule, drillMotion, motionEquipment: sampleEquipment,
        });
        expect(daysRes.outcome, daysRes.message).toBe('ok');

        for (const equipmentId of sampleEquipment) {
          const cell = matrix.cells.find(c => c.equipmentId === equipmentId && c.moduleId === drillModule)!;
          const counts = cell.runCounts?.[drillMotion];
          expect(counts).toBeDefined();

          const eqDays = daysRes.data!.days.flatMap(day => day.equipment).filter(row => row.equipmentId === equipmentId);
          const expectedTotal = eqDays.reduce((sum, row) => sum + row.count, 0);
          const expectedSumSeconds = eqDays.reduce((sum, row) => sum + row.sumSeconds, 0);

          const rowsRes = await query<{ rows: HwTimeRunRow[]; total: number }>('hwTime.runRows', {
            moduleType, drillModule, drillMotion, motionEquipment: [equipmentId], page: 0, pageSize: 5, sorting: [],
          });
          expect(rowsRes.outcome, rowsRes.message).toBe('ok');

          expect(counts!.total).toBe(expectedTotal);
          expect(counts!.total).toBe(rowsRes.data!.total);
          expect(counts!.sumSeconds).toBeCloseTo(expectedSumSeconds, 6);
        }
      }
    }
  });

  it('counts every unsampled cycle across a large population (exceeding the 400-point scatter sample)', async () => {
    const photoAndEtch = EQUIPMENT.filter(e => e.site === 'MEM' && (e.room === 'PHOTO' || e.room === 'ETCH'));
    expect(photoAndEtch.length).toBeGreaterThanOrEqual(20);
    const week = { from: '2026-09-25T09:00:00', to: '2026-10-02T09:00:00' };
    const matrixRes = await query<HwTimeMatrix>('hwTime.matrix', { moduleType: 'LK', runCounts: true }, { ...week, roomNames: ['PHOTO', 'ETCH'] });
    expect(matrixRes.outcome, matrixRes.message).toBe('ok');
    const lk1Cells = matrixRes.data!.cells.filter(c => c.moduleId === 'LK1');
    const sumTotal = lk1Cells.reduce((sum, c) => sum + c.runCounts!.Pump!.total, 0);
    expect(sumTotal).toBe(photoAndEtch.length * 24);
    expect(sumTotal).toBeGreaterThan(400);
  });

  it('carries total and sumSeconds only (no over/under keys) for unjudgeable Motions', async () => {
    for (const moduleType of ['PM', 'TR'] as const) {
      const response = await query<HwTimeMatrix>('hwTime.matrix', { moduleType, runCounts: true });
      expect(response.outcome, response.message).toBe('ok');
      for (const cell of response.data!.cells) {
        expect(cell.runCounts).toBeDefined();
        for (const [motion, counts] of Object.entries(cell.runCounts!)) {
          expect(cell.motions[motion]?.status).toBe('unjudgeable');
          expect(Object.keys(counts).sort()).toEqual(['sumSeconds', 'total']);
          expect('over' in counts).toBe(false);
          expect('under' in counts).toBe(false);
          expect(counts.total).toBeGreaterThan(0);
          expect(counts.sumSeconds).toBeGreaterThan(0);
        }
      }
    }
  });

  it('counts over and under per single cycle for judged Motions, including normal-average cells with over > 0', async () => {
    const week = { from: '2026-09-25T09:00:00', to: '2026-10-02T09:00:00' };
    const response = await query<HwTimeMatrix>('hwTime.matrix', { moduleType: 'LK', runCounts: true }, week);
    expect(response.outcome, response.message).toBe('ok');
    const cells = response.data!.cells;

    for (const cell of cells) {
      for (const [motion, counts] of Object.entries(cell.runCounts!)) {
        expect(typeof counts.over).toBe('number');
        expect(typeof counts.under).toBe('number');
        expect(counts.over! + counts.under!).toBeLessThanOrEqual(counts.total);

        const overRows = await query<{ rows: HwTimeRunRow[]; total: number }>('hwTime.runRows', {
          moduleType: 'LK', drillModule: cell.moduleId, drillMotion: motion,
          motionEquipment: [cell.equipmentId], verdict: 'over', page: 0, pageSize: 1, sorting: [],
        }, week);
        const underRows = await query<{ rows: HwTimeRunRow[]; total: number }>('hwTime.runRows', {
          moduleType: 'LK', drillModule: cell.moduleId, drillMotion: motion,
          motionEquipment: [cell.equipmentId], verdict: 'under', page: 0, pageSize: 1, sorting: [],
        }, week);
        expect(counts.over).toBe(overRows.data!.total);
        expect(counts.under).toBe(underRows.data!.total);
      }
    }

    // Named cell whose Motion average is normal yet has single-cycle over > 0 (equipmentNumber 2 = PHOTO0105, phase 0 is upper + 0.5).
    const normalWithOver = cells.find(c => c.equipmentId === 'PHOTO0105' && c.moduleId === 'LK1')!;
    expect(normalWithOver.motions.Pump!.status).toBe('normal');
    expect(normalWithOver.runCounts!.Pump!.over).toBeGreaterThan(0);
  });
});
