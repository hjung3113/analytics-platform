import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { contextCapabilities, groupId, menuPermission, type ApiResponse, type MenuMeta } from '@ap/contracts';
import { EQUIPMENT, createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { HW_TIME_CONTEXT, HW_TIME_TARGET_KEYS, type HwTimeMotionDays, type HwTimeRunParams, type HwTimeRunRow } from '../../endpoints';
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
const drill = { moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Chuck' } as const;
const PAGE = { page: 0, pageSize: 7, sorting: [] } as const;

async function query<T>(endpoint: string, params: Record<string, unknown>, applied: Record<string, unknown> = {}): Promise<ApiResponse<T>> {
  return adapter.menuQuery({ endpoint, context: { ...baseContext, ...applied }, params }) as Promise<ApiResponse<T>>;
}

async function rows(params: Record<string, unknown>, applied: Record<string, unknown> = {}) {
  const response = await query<{ rows: HwTimeRunRow[]; total: number }>('hwTime.runRows', { ...PAGE, ...params }, applied);
  expect(['ok', 'empty'], response.message).toContain(response.outcome);
  return response.data!;
}

async function motionDays(params: Record<string, unknown>, applied: Record<string, unknown> = {}) {
  const response = await query<HwTimeMotionDays>('hwTime.motionDays', params, applied);
  expect(response.outcome, response.message).toBe('ok');
  return response.data!;
}

const countOf = (days: HwTimeMotionDays['days']) => days.flatMap(day => day.equipment).reduce((sum, row) => sum + row.count, 0);

/** Reads every page of a population; the caller states the page size so a walk can cross page boundaries. */
async function walk(params: Record<string, unknown>, sorting: { id: string; desc: boolean }[] = [], pageSize = 7) {
  const seen: HwTimeRunRow[] = [];
  for (let page = 0; ; page++) {
    const response = await query<{ rows: HwTimeRunRow[]; total: number }>('hwTime.runRows', { ...params, page, pageSize, sorting });
    expect(response.outcome, response.message).toBe('ok');
    const { rows: batch, total } = response.data!;
    expect(total).toBeGreaterThan(0);
    seen.push(...batch);
    if (batch.length < pageSize) break;
  }
  return seen;
}

describe('hwTime.runRows and the motionDays equipment selection (#4390)', () => {
  const previousRole = getRole();
  beforeEach(() => { setRole('engineer'); });
  afterEach(() => { setRole(previousRole); });

  const photo = EQUIPMENT.filter(item => item.site === 'MEM' && item.room === 'PHOTO').map(item => item.equipmentId);
  const few = photo.slice(0, 3);

  it.each([
    ['no selection', drill],
    ['equipment only', { ...drill, motionEquipment: few }],
    ['range only', { ...drill, fromDate: '2026-09-26', toDate: '2026-09-26' }],
    ['both', { ...drill, motionEquipment: few, fromDate: '2026-09-26', toDate: '2026-09-26' }],
  ] as const)('answers the exact total: the motionDays count equals runRows.total for %s', async (_, params) => {
    const { total, rows: page } = await rows(params);
    const { fromDate, toDate } = { fromDate: undefined, toDate: undefined, ...params } as { fromDate?: string; toDate?: string };
    const equipmentOnly = Object.fromEntries(Object.entries(params).filter(([key]) => key !== 'fromDate' && key !== 'toDate'));
    const days = await motionDays(equipmentOnly);
    // `motionDays` carries no range: the shared rule sums the days inside it.
    const inRange = (date: string) => (fromDate === undefined || date >= fromDate) && (toDate === undefined || date <= toDate);
    expect(total).toBe(countOf(days.days.filter(day => inRange(day.date))));
    expect(total).toBeGreaterThan(0);
    expect(page).toHaveLength(Math.min(7, total));
  });

  it('returns only the seven fields of the selected Motion run', async () => {
    const { rows: page } = await rows(drill);
    expect(page).toHaveLength(PAGE.pageSize);
    for (const row of page) {
      expect(Object.keys(row).sort()).toEqual(['at', 'equipmentId', 'id', 'judgement', 'moduleId', 'motion', 'seconds']);
    }
  });

  it('answers an empty result with total 0 and no rows', async () => {
    const params = { ...drill, motionEquipment: few, fromDate: '2026-09-26', toDate: '2026-09-26' };
    const response = await query<{ rows: HwTimeRunRow[]; total: number }>('hwTime.runRows', { ...PAGE, ...params, verdict: 'over' });
    expect(response).toMatchObject({ outcome: 'empty', data: { rows: [], total: 0 } });
    const unfiltered = await motionDays({ ...drill, motionEquipment: few });
    expect(countOf(unfiltered.days.filter(day => day.date === '2026-09-26'))).toBeGreaterThan(0);
  });

  it('returns each run exactly once across pages under a sort with ties', async () => {
    const params = { ...drill, motionEquipment: few };
    const seen = await walk(params, [{ id: 'equipmentId', desc: false }]);
    expect(seen).toHaveLength(few.length * 3);
    expect(new Set(seen.map(row => row.id)).size).toBe(seen.length);
    // Sorting by equipment leaves the 3 runs of one equipment tied: page 0 ends inside the third equipment's tie group.
    const boundaryTies = seen.filter((row, index) => index % 7 === 6 && seen[index + 1]?.equipmentId === row.equipmentId);
    expect(boundaryTies.length).toBeGreaterThan(0);
    expect(seen.every(row => few.includes(row.equipmentId))).toBe(true);
  });

  it('reads in run time order by default and inside one equipment', async () => {
    const order = (list: HwTimeRunRow[]) => list.map(row => `${row.at} ${row.id}`);
    const unsorted = order(await walk({ ...drill, motionEquipment: few }));
    expect(unsorted).toEqual([...unsorted].sort());
    const byEquipment = await walk({ ...drill, motionEquipment: few }, [{ id: 'equipmentId', desc: true }]);
    expect([...new Set(byEquipment.map(row => row.equipmentId))]).toEqual([...few].sort().reverse());
    for (const id of few) {
      const own = order(byEquipment.filter(row => row.equipmentId === id));
      expect(own).toEqual([...own].sort());
    }
  });

  it('sorts by seconds and keeps runs inside the requested day range', async () => {
    const seen = await walk({ ...drill, fromDate: '2026-09-25', toDate: '2026-09-25' }, [{ id: 'seconds', desc: true }]);
    expect(seen.map(row => row.seconds)).toEqual(seen.map(row => row.seconds).sort((a, b) => b - a));
    expect(seen.every(row => row.at.slice(0, 10) === '2026-09-25')).toBe(true);
    const every = await walk(drill);
    expect(every).toHaveLength(photo.length * 3);
    expect(every.every(row => row.at.slice(0, 10) !== '2026-09-25')).toBe(false);
  });

  it.each([
    ['half-given range (from only)', { fromDate: '2026-09-25' }],
    ['half-given range (to only)', { toDate: '2026-09-25' }],
    ['reversed range', { fromDate: '2026-09-26', toDate: '2026-09-25' }],
    ['malformed bound', { fromDate: '2026-02-30', toDate: '2026-09-26' }],
    ['non-day bound', { fromDate: '2026-09-25T00:00:00', toDate: '2026-09-26' }],
    ['malformed equipment ID', { motionEquipment: ['PHOTO.0103'] }],
    ['non-string equipment', { motionEquipment: [42] }],
    ['non-array equipment set', { motionEquipment: 'PHOTO0103' }],
  ] as const)('refuses a %s on runRows and motionDays', async (_, params) => {
    for (const [endpoint, extra] of [['hwTime.runRows', PAGE], ['hwTime.motionDays', {}]] as const) {
      const response = await query(endpoint, { ...drill, ...params, ...extra });
      expect(response, endpoint).toMatchObject({ outcome: 'error', data: null });
    }
  });

  it('treats a well-formed equipment ID outside the population as an empty intersection', async () => {
    expect(photo).not.toContain('CVD0150');
    const params = { ...drill, motionEquipment: [...few, 'CVD0150'] };
    const { total, rows: page } = await rows(params);
    expect(total).toBe(few.length * 3);
    expect(page.every(row => few.includes(row.equipmentId))).toBe(true);
    const only = await rows({ ...drill, motionEquipment: ['CVD0150'] });
    expect(only).toEqual({ rows: [], total: 0 });
  });

  it('keeps motionDays unchanged when the equipment set is omitted', async () => {
    const params: HwTimeRunParams = { ...drill };
    const omitted = await motionDays(params);
    const distribution = await query<{ total: number; bins: unknown[] }>('hwTime.distribution', params);
    expect(omitted.bins).toEqual(distribution.data!.bins);
    expect(countOf(omitted.days)).toBe(distribution.data!.total);
    expect((await rows(drill)).total).toBe(photo.length * 3);
  });

  it('narrows motionDays to the same equipment as runRows', async () => {
    const days = await motionDays({ ...drill, motionEquipment: few });
    const equipment = new Set(days.days.flatMap(day => day.equipment.map(row => row.equipmentId)));
    expect([...equipment].sort()).toEqual([...few].sort());
  });
});

describe('hwTime.runRows by runId (#4391)', () => {
  const previousRole = getRole();
  beforeEach(() => { setRole('engineer'); });
  afterEach(() => { setRole(previousRole); });

  const photo = EQUIPMENT.filter(item => item.site === 'MEM' && item.room === 'PHOTO').map(item => item.equipmentId);
  const lkDrill = { moduleType: 'LK', drillModule: 'LK1', drillMotion: 'Pump' } as const;

  it('finds a row from page 3 by runId, identical to the listed row, and keeps page rules', async () => {
    const page3 = await rows({ ...lkDrill, page: 2, pageSize: 7 });
    expect(page3.rows.length).toBeGreaterThan(2);
    const target = page3.rows[2]!;

    const found = await query<{ rows: HwTimeRunRow[]; total: number }>('hwTime.runRows', {
      ...lkDrill, ...PAGE, runId: target.id,
    });
    expect(found.outcome, found.message).toBe('ok');
    expect(found.data).toEqual({ rows: [target], total: 1 });

    // Page rules stay: asking for page 1 of a 1-row match yields empty rows with total 1.
    const pastEnd = await query<{ rows: HwTimeRunRow[]; total: number }>('hwTime.runRows', {
      ...lkDrill, ...PAGE, page: 1, runId: target.id,
    });
    expect(pastEnd.data).toEqual({ rows: [], total: 1 });
  });

  it('answers empty for an ID outside the applied room, motionEquipment, day range, verdict or period, same as unknown ID', async () => {
    const unknown = await query<{ rows: HwTimeRunRow[]; total: number }>('hwTime.runRows', {
      ...lkDrill, ...PAGE, runId: 'does-not-exist-run-id',
    });
    expect(unknown).toMatchObject({ outcome: 'empty', data: { rows: [], total: 0 } });

    // Compares the whole answer, except its request ID, with the answer to an unknown ID under the very same conditions.
    const told = ({ correlationId: _correlationId, ...answer }: typeof unknown) => answer;
    const expectSameAsUnknown = async (outside: typeof unknown, params: Record<string, unknown>, applied: Record<string, unknown> = {}) => {
      expect(outside).toMatchObject({ outcome: 'empty', data: { rows: [], total: 0 } });
      const same = await query<{ rows: HwTimeRunRow[]; total: number }>('hwTime.runRows', { ...lkDrill, ...PAGE, ...params, runId: 'does-not-exist-run-id' }, applied);
      expect(told(outside)).toStrictEqual(told(same));
    };

    // 1. Outside applied room (CVD equipment queried under PHOTO room)
    const cvd = await query<{ rows: HwTimeRunRow[]; total: number }>('hwTime.runRows', {
      ...lkDrill, ...PAGE,
    }, { roomNames: ['CVD'] });
    expect(cvd.outcome, cvd.message).toBe('ok');
    const cvdRow = cvd.data!.rows[0]!;
    const outsideRoom = await query<{ rows: HwTimeRunRow[]; total: number }>('hwTime.runRows', {
      ...lkDrill, ...PAGE, runId: cvdRow.id,
    }, { roomNames: ['PHOTO'] });
    await expectSameAsUnknown(outsideRoom, {}, { roomNames: ['PHOTO'] });

    // 2. Outside motionEquipment
    const page0 = await rows(lkDrill);
    const target = page0.rows[0]!;
    const otherPhoto = photo.filter(id => id !== target.equipmentId).slice(0, 2);
    const outsideSelection = await query<{ rows: HwTimeRunRow[]; total: number }>('hwTime.runRows', {
      ...lkDrill, ...PAGE, motionEquipment: otherPhoto, runId: target.id,
    });
    await expectSameAsUnknown(outsideSelection, { motionEquipment: otherPhoto });

    // 3. Outside day range
    const targetDay = target.at.slice(0, 10);
    const otherDay = targetDay === '2026-09-25' ? '2026-09-26' : '2026-09-25';
    const outsideDayRange = await query<{ rows: HwTimeRunRow[]; total: number }>('hwTime.runRows', {
      ...lkDrill, ...PAGE, fromDate: otherDay, toDate: otherDay, runId: target.id,
    });
    await expectSameAsUnknown(outsideDayRange, { fromDate: otherDay, toDate: otherDay });

    const otherDate = await query<{ rows: HwTimeRunRow[]; total: number }>('hwTime.runRows', {
      ...lkDrill, ...PAGE, date: otherDay, runId: target.id,
    });
    await expectSameAsUnknown(otherDate, { date: otherDay });

    // 4. With another verdict
    const otherVerdict = target.judgement.status === 'over' ? 'normal' : 'over';
    const wrongVerdict = await query<{ rows: HwTimeRunRow[]; total: number }>('hwTime.runRows', {
      ...lkDrill, ...PAGE, verdict: otherVerdict, runId: target.id,
    });
    await expectSameAsUnknown(wrongVerdict, { verdict: otherVerdict });

    // 5. Outside applied period (outside synthetic fixture coverage -> empty)
    const outsidePeriod = await query<{ rows: HwTimeRunRow[]; total: number }>('hwTime.runRows', {
      ...lkDrill, ...PAGE, runId: target.id,
    }, { from: '2027-01-03T00:00:00', to: '2027-01-04T00:00:00' });
    await expectSameAsUnknown(outsidePeriod, {}, { from: '2027-01-03T00:00:00', to: '2027-01-04T00:00:00' });

    // 6. Another Module (LK1 runId queried under LK2)
    const otherModule = await query<{ rows: HwTimeRunRow[]; total: number }>('hwTime.runRows', {
      ...lkDrill, drillModule: 'LK2', ...PAGE, runId: target.id,
    });
    await expectSameAsUnknown(otherModule, { drillModule: 'LK2' });
  });

  it.each(['', '   ', 42, null, ['PHOTO0103.LK1.Pump.0'], {}])('refuses malformed runId=%j', async (badRunId) => {
    const response = await query('hwTime.runRows', { ...lkDrill, ...PAGE, runId: badRunId });
    expect(response).toMatchObject({ outcome: 'error', data: null });
  });
});
