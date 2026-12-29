import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { contextCapabilities, emptyGlobal, groupId, menuPermission, type ApiResponse, type MenuMeta } from '@ap/contracts';
import { EQUIPMENT, createMockAdapter, getRole, setRole } from '@ap/mock-server';
import {
  HW_TIME_CONTEXT, HW_TIME_TARGET_KEYS,
  type HwTimeDistribution, type HwTimeEquipmentDays, type HwTimeMatrix, type HwTimeMotionDays, type HwTimeMotionStats, type HwTimeRunRow, type HwTimeRuns, type HwTimeTableData, type HwTimeTrendData,
} from '../../endpoints';
import { hwTimeMock } from '../index';
import { hwTimeOverviewMock, overviewRuns } from '../overview';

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
const STANDARD_WEEK = { from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00' } as const;
const ETCH = EQUIPMENT.filter(item => item.site === 'MEM' && item.room === 'ETCH').map(item => item.equipmentId);
const SAMPLE_EQ = ETCH.slice(0, 3);
const baseContext = {
  scopeId: 'MEM', ...STANDARD_WEEK, roomNames: ['ETCH'],
  lineNames: null, prcGroups: null, condition: null, membershipBasis: null, selection: null,
};
const PAGE = { page: 0, pageSize: 50, sorting: [] } as const;

async function query<T>(endpoint: string, params: Record<string, unknown>, applied: Record<string, unknown> = {}): Promise<ApiResponse<T>> {
  return adapter.menuQuery({ endpoint, context: { ...baseContext, ...applied }, params }) as Promise<ApiResponse<T>>;
}

describe('HW Time fixed wall-clock cycle grid (#4865)', () => {
  const previousRole = getRole();
  beforeEach(() => { setRole('engineer'); });
  afterEach(() => { setRole(previousRole); });

  describe('1. same cycle ID returns the identical row across containing periods, and matches unknown ID when excluded', () => {
    const lkDrill = { moduleType: 'LK', drillModule: 'LK1', drillMotion: 'Pump' } as const;

    it('keeps id, at, seconds and judgement identical across longer, shorter and hour-shifted periods', async () => {
      const weekRes = await query<{ rows: HwTimeRunRow[]; total: number }>('hwTime.runRows', {
        ...lkDrill, ...PAGE, motionEquipment: [SAMPLE_EQ[0]!],
      });
      expect(weekRes.outcome, weekRes.message).toBe('ok');
      // Pick a cycle in the middle of the standard week (2026-09-21).
      const target = weekRes.data!.rows.find(row => row.at.startsWith('2026-09-21'))!;
      expect(target).toBeDefined();

      const containingPeriods = [
        { label: 'longer (3 weeks)', from: '2026-09-12T09:00:00', to: '2026-10-03T09:00:00' },
        { label: 'shorter (1 day)', from: '2026-09-21T00:00:00', to: '2026-09-22T00:00:00' },
        { label: 'shifted by 2h 17m', from: '2026-09-19T11:17:00', to: '2026-09-26T11:17:00' },
        { label: 'shifted by 5h', from: '2026-09-20T14:00:00', to: '2026-09-24T04:00:00' },
      ];

      for (const { label, from, to } of containingPeriods) {
        const found = await query<{ rows: HwTimeRunRow[]; total: number }>('hwTime.runRows', {
          ...lkDrill, ...PAGE, runId: target.id,
        }, { from, to });
        expect(found.outcome, `${label}: ${found.message}`).toBe('ok');
        expect(found.data, label).toEqual({ rows: [target], total: 1 });
      }

      // Narrowed period inside coverage that leaves target out -> identical to unknown ID (except correlationId).
      const excludedPeriods = [
        { from: '2026-09-22T00:00:00', to: '2026-09-26T09:00:00' },
        { from: '2026-09-19T09:00:00', to: target.at },
      ];
      const told = <T,>({ correlationId: _c, ...rest }: ApiResponse<T>) => rest;
      for (const period of excludedPeriods) {
        const excluded = await query<{ rows: HwTimeRunRow[]; total: number }>('hwTime.runRows', {
          ...lkDrill, ...PAGE, runId: target.id,
        }, period);
        const unknown = await query<{ rows: HwTimeRunRow[]; total: number }>('hwTime.runRows', {
          ...lkDrill, ...PAGE, runId: 'does-not-exist-run-id',
        }, period);
        expect(excluded).toMatchObject({ outcome: 'empty', data: { rows: [], total: 0 } });
        expect(told(excluded)).toStrictEqual(told(unknown));
      }
    });
  });

  describe('2. cross-endpoint parity across periods and Module-Motion pairs', () => {
    const periods = [
      ['standard week', { from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00' }, 24],
      ['one day', { from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00' }, 3],
      ['three weeks', { from: '2026-09-05T09:00:00', to: '2026-09-26T09:00:00' }, 72],
      ['cut by lower coverage edge', { from: '2025-12-30T00:00:00', to: '2026-01-02T00:00:00' }, 7],
      ['cut by upper coverage edge', { from: '2027-01-01T00:00:00', to: '2027-01-05T00:00:00' }, 7],
      ['across a year end', { from: '2025-12-31T00:00:00', to: '2026-01-03T00:00:00' }, 11],
    ] as const;

    const pairs = [
      { moduleType: 'LK', drillModule: 'LK1', drillMotion: 'Pump' },
      { moduleType: 'LK', drillModule: 'LK2', drillMotion: 'DoorOpen' },
      { moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Chuck' },
      { moduleType: 'TR', drillModule: 'TR1', drillMotion: 'Pick' },
    ] as const;

    it.each(periods)('keeps matrix, motionDays, runRows, motionStats, raw table and distribution aligned for %s', async (_, period, expectedPerEq) => {
      const applied = { ...period, selection: SAMPLE_EQ };
      for (const pair of pairs) {
        const [matrixRes, daysRes, distRes, statsRes, tableRes] = await Promise.all([
          query<HwTimeMatrix>('hwTime.matrix', { moduleType: pair.moduleType, runCounts: true }, applied),
          query<HwTimeMotionDays>('hwTime.motionDays', pair, applied),
          query<HwTimeDistribution>('hwTime.distribution', pair, applied),
          query<HwTimeMotionStats>('hwTime.motionStats', { moduleType: pair.moduleType, drillModule: pair.drillModule }, applied),
          query<HwTimeTableData>('hwTime.tableRows', { ...pair, page: 0, pageSize: 200, sorting: [] }, applied),
        ]);
        expect(matrixRes.outcome, matrixRes.message).toBe('ok');
        expect(daysRes.outcome, daysRes.message).toBe('ok');
        expect(distRes.outcome, distRes.message).toBe('ok');
        expect(statsRes.outcome, statsRes.message).toBe('ok');
        expect(tableRes.outcome, tableRes.message).toBe('ok');

        let populationTotal = 0;
        let populationSumSeconds = 0;

        for (const equipmentId of SAMPLE_EQ) {
          const cell = matrixRes.data!.cells.find(c => c.equipmentId === equipmentId && c.moduleId === pair.drillModule)!;
          const counts = cell.runCounts![pair.drillMotion]!;
          const motionMean = cell.motions[pair.drillMotion]!.value!;

          const eqDays = daysRes.data!.days.flatMap(d => d.equipment).filter(e => e.equipmentId === equipmentId);
          const daysTotal = eqDays.reduce((s, e) => s + e.count, 0);
          const daysSumSeconds = eqDays.reduce((s, e) => s + e.sumSeconds, 0);

          const runRowsRes = await query<{ rows: HwTimeRunRow[]; total: number }>('hwTime.runRows', {
            ...pair, motionEquipment: [equipmentId], page: 0, pageSize: 1, sorting: [],
          }, applied);
          expect(runRowsRes.outcome, runRowsRes.message).toBe('ok');

          expect(counts.total).toBe(expectedPerEq);
          expect(counts.total).toBe(daysTotal);
          expect(counts.total).toBe(runRowsRes.data!.total);
          expect(counts.sumSeconds).toBeCloseTo(daysSumSeconds, 9);
          expect(motionMean).toBeCloseTo(counts.sumSeconds / counts.total, 9);

          const rawEqRows = tableRes.data!.rows.filter(r => r.equipmentId === equipmentId);
          expect(rawEqRows).toHaveLength(4);
          for (const rawRow of rawEqRows) {
            expect(rawRow.values[pair.drillMotion]).toBeCloseTo(motionMean, 9);
          }

          populationTotal += counts.total;
          populationSumSeconds += counts.sumSeconds;
        }

        const motionStat = statsRes.data!.rows.find(r => r.motion === pair.drillMotion)!;
        expect(motionStat.judgement.value).toBeCloseTo(populationSumSeconds / populationTotal, 9);
        expect(distRes.data!.total).toBe(populationTotal);
        expect(distRes.data!.bins.reduce((s, b) => s + b.count, 0)).toBe(populationTotal);
      }
    });
  });

  describe('3. half-open period boundaries [from, to)', () => {
    const drill = { moduleType: 'LK', drillModule: 'LK1', drillMotion: 'Pump' } as const;

    it.each([
      ['anchor cycle (n = 0)', '2026-09-19T12:30:00', '2026-09-19T11:30:00', '2026-09-19T13:30:00'],
      ['cycle before anchor (n = -1)', '2026-09-19T05:30:00', '2026-09-19T04:30:00', '2026-09-19T06:30:00'],
    ] as const)('includes a cycle at exactly from and excludes one at exactly to (%s)', async (_, exactAt, oneHourBefore, oneHourAfter) => {
      const eq = [SAMPLE_EQ[0]!];
      const atFrom = await query<{ rows: HwTimeRunRow[]; total: number }>('hwTime.runRows', {
        ...drill, ...PAGE,
      }, { from: exactAt, to: oneHourAfter, selection: eq });
      expect(atFrom.outcome, atFrom.message).toBe('ok');
      expect(atFrom.data!.total).toBe(1);
      expect(atFrom.data!.rows[0]!.at).toBe(exactAt);

      const atTo = await query<{ rows: HwTimeRunRow[]; total: number }>('hwTime.runRows', {
        ...drill, ...PAGE,
      }, { from: oneHourBefore, to: exactAt, selection: eq });
      expect(atTo).toMatchObject({ outcome: 'empty', data: { rows: [], total: 0 } });
    });
  });

  it('gives the cycle before the anchor the values of the last cycle of the week, one pattern later', () => {
    const drill = { moduleType: 'LK', drillModule: 'LK1', drillMotion: 'Pump' } as const;
    const secondsOf = (from: string, to: string) => overviewRuns([SAMPLE_EQ[0]!], drill, { ...emptyGlobal, from, to }, { sample: false }).points.map(p => p.seconds);
    expect(secondsOf('2026-09-12T09:00:00', '2026-09-19T09:00:00')).toEqual(secondsOf(STANDARD_WEEK.from, STANDARD_WEEK.to));
  });

  describe('4. standard week times and values are unchanged from baseline', () => {
    // Recorded on the unchanged mock (base before #4865) for ETCH0122 on 2026-09-19T09:00:00..2026-09-26T09:00:00.
    const BASELINE_AT = [
      '2026-09-19T12:30:00', '2026-09-19T19:30:00', '2026-09-20T02:30:00', '2026-09-20T09:30:00',
      '2026-09-20T16:30:00', '2026-09-20T23:30:00', '2026-09-21T06:30:00', '2026-09-21T13:30:00',
      '2026-09-21T20:30:00', '2026-09-22T03:30:00', '2026-09-22T10:30:00', '2026-09-22T17:30:00',
      '2026-09-23T00:30:00', '2026-09-23T07:30:00', '2026-09-23T14:30:00', '2026-09-23T21:30:00',
      '2026-09-24T04:30:00', '2026-09-24T11:30:00', '2026-09-24T18:30:00', '2026-09-25T01:30:00',
      '2026-09-25T08:30:00', '2026-09-25T15:30:00', '2026-09-25T22:30:00', '2026-09-26T05:30:00',
    ];
    const BASELINE_LK_SECONDS = [
      2.4762703486979007, 2.7851954708993434, 2.925638532102108, 2.464,
      2.8711561128497123, 2.8412371172606945, 3.2211152342557905, 2.79710449886322,
      2.8556406585276126, 2.7020304696559903, 2.780403742223978, 2.464,
      2.9578444730639455, 3.3828192023336885, 2.694335549145937, 3.3180222265422343,
      2.861393708795309, 2.4953807142078874, 2.841948363274336, 3.2902726375460625,
      3.1938180189430714, 2.773806614011526, 2.7645952424407003, 2.6735405132770538,
    ];
    const BASELINE_PM_SECONDS = [
      2.9699999999999998, 3.02, 2.9, 2.9499999999999997,
      3, 2.88, 2.9299999999999997, 2.98,
      3.03, 2.9099999999999997, 2.96, 3.01,
      2.8899999999999997, 2.94, 2.9899999999999998, 3.04,
      2.92, 2.9699999999999998, 3.02, 2.9,
      2.9499999999999997, 3, 2.88, 2.9299999999999997,
    ];

    it('matches the pre-change standard week times and values for LK/LK1/Pump and PM/PM1/Chuck', () => {
      const stdCtx = { ...emptyGlobal, ...STANDARD_WEEK };
      const lk = overviewRuns([SAMPLE_EQ[0]!], { moduleType: 'LK', drillModule: 'LK1', drillMotion: 'Pump' }, stdCtx, { sample: false });
      const pm = overviewRuns([SAMPLE_EQ[0]!], { moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Chuck' }, stdCtx, { sample: false });
      expect(lk.points.map(p => p.at)).toEqual(BASELINE_AT);
      expect(pm.points.map(p => p.at)).toEqual(BASELINE_AT);
      expect(lk.points.map(p => p.seconds)).toEqual(BASELINE_LK_SECONDS);
      expect(pm.points.map(p => p.seconds)).toEqual(BASELINE_PM_SECONDS);
    });
  });

  describe('5. period without any cycle and longest coverage period', () => {
    it('answers null averages, counted 0 runCounts and empty run reads for an in-coverage period without cycles', async () => {
      // Strictly between n=0 (2026-09-19T12:30:00) and n=1 (2026-09-19T19:30:00).
      const applied = { from: '2026-09-19T13:00:00', to: '2026-09-19T19:00:00', selection: SAMPLE_EQ };

      for (const [moduleType, drillModule, drillMotion, judged] of [
        ['LK', 'LK1', 'Pump', true],
        ['PM', 'PM1', 'Chuck', false],
      ] as const) {
        const drill = { moduleType, drillModule, drillMotion };
        const [matrixRes, statsRes, tableRes, runsRes, distRes, daysRes, runRowsRes, eqDaysRes] = await Promise.all([
          query<HwTimeMatrix>('hwTime.matrix', { moduleType, runCounts: true }, applied),
          query<HwTimeMotionStats>('hwTime.motionStats', { moduleType, drillModule }, applied),
          query<HwTimeTableData>('hwTime.tableRows', { ...drill, page: 0, pageSize: 50, sorting: [] }, applied),
          query<HwTimeRuns>('hwTime.runs', drill, applied),
          query<HwTimeDistribution>('hwTime.distribution', drill, applied),
          query<HwTimeMotionDays>('hwTime.motionDays', drill, applied),
          query<{ rows: HwTimeRunRow[]; total: number }>('hwTime.runRows', { ...drill, ...PAGE }, applied),
          query<HwTimeEquipmentDays>('hwTime.equipmentDays', drill, applied),
        ]);

        expect(matrixRes.outcome, matrixRes.message).toBe('ok');
        expect(matrixRes.data!.cells.length).toBeGreaterThan(0);
        for (const cell of matrixRes.data!.cells) {
          expect(cell.module.value).toBeNull();
          for (const [motion, judgement] of Object.entries(cell.motions)) {
            expect(judgement.value).toBeNull();
            expect(judgement.status).toBe('unjudgeable');
            expect(judgement.reason).toBe(judged ? 'not-measured' : 'recipe-unsplit');
            const counts = cell.runCounts![motion]!;
            expect(counts.total).toBe(0);
            expect(counts.sumSeconds).toBe(0);
            if (judged) {
              expect(counts.over).toBe(0);
              expect(counts.under).toBe(0);
            } else {
              expect('over' in counts).toBe(false);
              expect('under' in counts).toBe(false);
            }
          }
        }

        expect(statsRes.outcome, statsRes.message).toBe('ok');
        for (const row of statsRes.data!.rows) {
          expect(row.judgement.value).toBeNull();
          expect(row.judgement.status).toBe('unjudgeable');
          expect(row.judgement.reason).toBe(judged ? 'not-measured' : 'recipe-unsplit');
        }

        expect(tableRes.outcome, tableRes.message).toBe('ok');
        for (const row of tableRes.data!.rows) {
          expect(row.values[drillMotion]).toBeNull();
          expect(row.total).toBeNull();
        }

        const trendIds = [SAMPLE_EQ[0]!, `${SAMPLE_EQ[0]!}.H1`];
        const trendRes = await query<HwTimeTrendData>('hwTime.trend', { rowIds: trendIds, moduleType }, applied);
        expect(trendRes.data!.rows.map(row => row.id)).toEqual(trendIds);
        for (const row of trendRes.data!.rows) expect(row.points).toEqual([{ at: '2026-09-19', value: null }]);

        expect(runsRes).toMatchObject({ outcome: 'empty', data: { points: [], daily: [], shown: 0, total: 0 } });
        expect(distRes).toMatchObject({ outcome: 'empty', data: { bins: [], total: 0 } });
        expect(daysRes).toMatchObject({ outcome: 'empty', data: { days: [], bins: [] } });
        expect(runRowsRes).toMatchObject({ outcome: 'empty', data: { rows: [], total: 0 } });
        expect(eqDaysRes).toMatchObject({ outcome: 'empty', data: { rows: [] } });
      }
    });

    it('does not throw for the longest coverage period even when outliers exceed 400, and keeps every one of them', () => {
      const fullCoverage = { ...emptyGlobal, from: '2025-12-31T00:00:00', to: '2027-01-03T00:00:00' };
      const ids = EQUIPMENT.slice(0, 24).map(e => e.equipmentId);
      const params = { moduleType: 'LK', drillModule: 'LK1', drillMotion: 'Pump' };

      const sampled = overviewRuns(ids, params, fullCoverage, { sample: true });
      const unsampled = overviewRuns(ids, params, fullCoverage, { sample: false });

      expect(unsampled.total).toBeGreaterThan(10_000);
      expect(unsampled.shown).toBe(unsampled.total);
      expect(sampled.total).toBe(unsampled.total);
      // The scatter tells the reader that every out-of-bound point is included.
      const outliers = unsampled.points.filter(p => Object.values(p.motions).some(j => j.status === 'over' || j.status === 'under'));
      expect(outliers.length).toBeGreaterThan(400);
      expect(sampled.shown).toBe(outliers.length);
      expect(sampled.points.map(p => p.id)).toEqual(outliers.map(p => p.id));
    });

    it('answers a 64-equipment full-coverage matrix request with runCounts', () => {
      const fullCoverage = { ...emptyGlobal, from: '2025-12-31T00:00:00', to: '2027-01-03T00:00:00' };
      const equipment64 = EQUIPMENT.filter(e => e.equipmentId !== 'CVD0150').slice(0, 64);
      expect(equipment64).toHaveLength(64);
      const matrixEndpoint = hwTimeOverviewMock.find(e => e.spec.id === 'hwTime.matrix')!;
      const result = matrixEndpoint.handle({
        equipment: equipment64,
        context: fullCoverage,
        params: { moduleType: 'PM', runCounts: true },
        actor: 'engineer',
      }) as HwTimeMatrix;
      expect(result.equipment).toHaveLength(64);
      expect(result.cells).toHaveLength(64 * 4);
      expect(result.cells[0]!.runCounts!.Chuck!.total).toBe(1262);
    });
  });
});
