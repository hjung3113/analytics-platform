import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { contextCapabilities, groupId, menuPermission, type ApiResponse, type MenuMeta } from '@ap/contracts';
import { EQUIPMENT, createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { HW_TIME_CONTEXT, HW_TIME_TARGET_KEYS, HW_TIME_UNIT, hwTime, hwTimeOverview } from '../endpoints';
import type { HwTimeBoundHistoryEvent, HwTimeDistribution, HwTimeLevelData, HwTimeMatrix, HwTimeModuleType, HwTimeMotionDays, HwTimeMotionStats, HwTimeRuns, HwTimeTableData, HwTimeTrendData, HwTimeRow } from '../endpoints';
import { hwTimeMock } from './index';

const context = {
  scopeId: 'MEM', from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00',
  roomNames: ['PHOTO', 'ETCH', 'CVD'], lineNames: null, prcGroups: null, condition: null, membershipBasis: null, selection: null,
};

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

const adapter = createMockAdapter({ endpoints: hwTimeMock, registry: { menus: [menu] } });
const previousRole = getRole();
beforeEach(() => { setRole('engineer'); });
afterEach(() => { setRole(previousRole); });

async function query<T>(endpoint: string, params: Record<string, unknown>, applied: Record<string, unknown> = {}): Promise<ApiResponse<T>> {
  return adapter.menuQuery({ endpoint, context: { ...context, ...applied }, params }) as Promise<ApiResponse<T>>;
}

async function data<T>(endpoint: string, params: Record<string, unknown>, applied: Record<string, unknown> = {}): Promise<T> {
  const response = await query<T>(endpoint, params, applied);
  expect(response.outcome).toBe('ok');
  return response.data as T;
}

it('returns exact in-period events for each matching bound key and retains their identities after Selection narrows', async () => {
  const photo = EQUIPMENT.filter(item => item.site === 'MEM' && item.room === 'PHOTO' && item.validTo === null);
  const first = photo.find(item => photo.some(other => item !== other && item.model === other.model))!;
  const duplicate = photo.find(item => item !== first && item.model === first.model)!;
  const second = photo.find(item => item.model !== first.model)!;
  const params = { moduleType: 'LK', drillModule: 'LK1', drillMotion: 'Vent' };
  const period = { from: '2026-09-22T09:00:00', to: '2026-09-29T09:00:01' };
  const selection = [first.equipmentId, duplicate.equipmentId, second.equipmentId, 'CVD0150'];
  const events = await data<HwTimeBoundHistoryEvent[]>(hwTimeOverview.boundHistory.id, params, { ...period, selection });
  const distribution = await data<HwTimeDistribution>(hwTimeOverview.distribution.id, params, { ...period, selection });
  expect(distribution.equipment).toBe(3);
  expect(events).toHaveLength(4);
  expect(new Set(events.map(event => event.id)).size).toBe(events.length);
  for (const { equipmentId, maker, model } of [first, second]) {
    const keyEvents = events.filter(event => event.htm?.maker === maker && event.htm.model === model)
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    expect.soft(keyEvents.map(({ at }) => at)).toEqual(['2026-09-22T00:00:00Z', '2026-09-29T00:00:00Z']);
    const key = { maker, model, module: 'LK1', motion: 'Vent' };
    expect.soft(keyEvents.map(({ htm }) => htm)).toEqual([key, key]);
    expect.soft(keyEvents.at(-1)?.changes).toMatchObject({
      lower: [expect.any(String), String(distribution.bounds.lower)], upper: [expect.any(String), String(distribution.bounds.upper)],
    });
    const narrowed = await data<HwTimeBoundHistoryEvent[]>(hwTimeOverview.boundHistory.id, params, { ...period, selection: [equipmentId] });
    expect.soft(narrowed).toEqual(expect.arrayContaining(keyEvents));
    expect.soft(narrowed).toHaveLength(keyEvents.length);
  }
});

describe('HW Time mock endpoint registration', () => {
  it('registers the level, trend, table, export and overview endpoints', () => {
    expect(() => createMockAdapter({ endpoints: hwTimeMock, registry: { menus: [menu] } })).not.toThrow();
    expect(hwTimeMock.map(({ spec }) => spec.id)).toEqual([
      'hwTime.levelRows', 'hwTime.trend', 'hwTime.tableRows', 'hwTime.exportRows', 'hwTime.hierarchy', 'hwTime.matrix', 'hwTime.motionStats', 'hwTime.runs', 'hwTime.distribution',
      'hwTime.motionDays', 'hwTime.runRows', 'hwTime.equipmentDays', 'hwTime.boundHistory',
    ]);
  });

  it('reports an empty hierarchy for an empty applied equipment selection', async () => {
    const response = await query<HwTimeModuleType[]>(hwTimeOverview.hierarchy.id, {}, { selection: [] });
    expect(response.outcome).toBe('empty');
  });

  it('returns hierarchy membership for the same PHOTO window the matrix refuses to aggregate', async () => {
    const applied = { roomNames: ['PHOTO'], from: '2026-09-19T09:00:00' };
    const types = await query<HwTimeModuleType[]>(hwTimeOverview.hierarchy.id, {}, applied);
    expect(types.outcome).toBe('ok');
    expect(types.data?.map(({ id }) => id)).toEqual(['PM', 'TR', 'LK']);
    expect(types.data?.[0]).toEqual({ id: 'PM', modules: ['PM1', 'PM2', 'PM3', 'PM4'],
      motions: ['Chuck', 'Dechuck', 'Pump', 'Vent', 'Transfer'],
      modulesByMotion: {
        Chuck: ['PM1', 'PM2', 'PM3', 'PM4'],
        Dechuck: ['PM1', 'PM2', 'PM3', 'PM4'],
        Pump: ['PM1', 'PM2', 'PM3', 'PM4'],
        Vent: ['PM1', 'PM2', 'PM3'],
        Transfer: ['PM1', 'PM2', 'PM3', 'PM4'],
      },
    });
    const matrix = await query(hwTimeOverview.matrix.id, { moduleType: 'PM' }, applied);
    expect(matrix).toMatchObject({ outcome: 'error', message: 'time_domain_unverified',
      recovery: { affectedEquipmentIds: ['PHOTO0103', 'PHOTO0105'] } });
  });
});

describe('HW Time synthetic fixture coverage', () => {
  const equipmentId = EQUIPMENT[0]!.equipmentId;
  const selection = [equipmentId];
  const period = (from: string, to: string) => ({ from, to, selection });
  const future = period('2027-01-03T00:00:00', '2027-01-04T00:00:00');
  const past = period('2025-12-30T00:00:00', '2025-12-31T00:00:00');
  const run = { moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Pump' };

  it.each([
    [hwTime.levelRows.id, {}, { rows: [] }],
    [hwTime.trend.id, { rowIds: [equipmentId] }, { rows: [] }],
    [hwTime.tableRows.id, { page: 0, pageSize: 20, sorting: [] }, { rows: [], total: 0 }],
    [hwTime.exportRows.id, { ids: null, sorting: [] }, []],
    [hwTimeOverview.motionStats.id, { moduleType: 'PM', drillModule: 'PM1' }, { rows: [] }],
    [hwTimeOverview.runs.id, { ...run, equipmentIds: selection }, { points: [], daily: [], total: 0 }],
    [hwTimeOverview.distribution.id, run, { bins: [], total: 0 }],
    [hwTimeOverview.motionDays.id, run, { days: [], bins: [] }],
    [hwTimeOverview.runRows.id, { ...run, page: 0, pageSize: 20, sorting: [] }, { rows: [], total: 0 }],
    [hwTimeOverview.equipmentDays.id, run, { rows: [] }],
    [hwTimeOverview.boundHistory.id, run, []],
  ] as const)('returns the existing empty result for a wholly future %s request', async (endpoint, params, empty) => {
    expect(await query(endpoint, params, future)).toMatchObject({ outcome: 'empty', data: empty });
  });

  it.each([future, past])('returns empty bound history for a disjoint judged period starting at $from', async applied => {
    const params = { moduleType: 'LK', drillModule: 'LK1', drillMotion: 'Vent' };
    expect(await query(hwTimeOverview.boundHistory.id, params, applied)).toMatchObject({ outcome: 'empty', data: [] });
  });

  it.each([
    ['lower', period('2025-12-30T00:00:00', '2025-12-31T12:00:00'), period('2025-12-31T00:00:00', '2025-12-31T12:00:00'),
      ['2025-12-30T15:00:00Z', '2025-12-31T02:59:59Z']],
    ['upper', period('2027-01-02T12:00:00', '2027-01-04T00:00:00'), period('2027-01-02T12:00:00', '2027-01-03T00:00:00'),
      ['2027-01-02T03:00:00Z', '2027-01-02T14:59:59Z']],
  ] as const)('uses the %s overlap for keyed bound history and retains the applied limits', async (_, partial, overlap, instants) => {
    const params = { moduleType: 'LK', drillModule: 'LK1', drillMotion: 'Vent' };
    const { maker, model } = EQUIPMENT[0]!;
    const { bounds } = await data<HwTimeDistribution>(hwTimeOverview.distribution.id, params, partial);
    const events = await data<HwTimeBoundHistoryEvent[]>(hwTimeOverview.boundHistory.id, params, partial);
    const ordered = [...events].sort((a, b) => a.at.localeCompare(b.at));
    expect.soft(ordered.map(({ at }) => at)).toEqual(instants);
    const key = { maker, model, module: 'LK1', motion: 'Vent' };
    expect(ordered.map(({ htm }) => htm)).toEqual([key, key]);
    expect(ordered.at(-1)?.changes).toMatchObject({
      lower: [expect.any(String), String(bounds.lower)], upper: [expect.any(String), String(bounds.upper)],
    });
    expect(events).toEqual(await data(hwTimeOverview.boundHistory.id, params, overlap));
  });

  it('rejects an oversized wholly future row-trend request before returning empty', async () => {
    expect(await query(hwTime.trend.id, { rowIds: selection }, { ...future, to: '2028-01-05T00:00:00' })).toMatchObject({
      outcome: 'too_large', message: 'hw_time_trend_days_limit: 367/366', data: null,
    });
  });

  it('returns an empty matrix with unchanged membership and axes for a wholly future request', async () => {
    const params = { moduleType: 'PM' };
    const inRange = await data<HwTimeMatrix>(hwTimeOverview.matrix.id, params, { selection });
    expect(await query(hwTimeOverview.matrix.id, params, future)).toMatchObject({
      outcome: 'empty', data: { ...inRange, equipment: selection, cells: [] },
    });
  });

  it('excludes a past period ending exactly at fixture start', async () => {
    expect(await query(hwTimeOverview.runs.id, run, past)).toMatchObject({ outcome: 'empty', data: { points: [], daily: [], total: 0 } });
  });

  it.each([
    ['lower', period('2025-12-30T00:00:00', '2025-12-31T12:00:00'), period('2025-12-31T00:00:00', '2025-12-31T12:00:00')],
    ['upper', period('2027-01-02T12:00:00', '2027-01-04T00:00:00'), period('2027-01-02T12:00:00', '2027-01-03T00:00:00')],
  ] as const)('uses only the %s overlap for synthetic observations and aggregates', async (_, partial, overlap) => {
    const runs = await data<HwTimeRuns>(hwTimeOverview.runs.id, run, overlap);
    expect(runs.points).toHaveLength(24);
    expect(runs.points.every(({ at }) => at >= overlap.from && at < overlap.to)).toBe(true);
    expect(await data(hwTimeOverview.runs.id, run, partial)).toEqual(runs);

    for (const [endpoint, params] of [
      [hwTime.trend.id, { rowIds: selection }],
      [hwTimeOverview.distribution.id, run],
      [hwTimeOverview.motionDays.id, run],
      [hwTimeOverview.equipmentDays.id, run],
      [hwTimeOverview.boundHistory.id, run],
    ] as const) {
      expect(await data(endpoint, params, partial)).toEqual(await data(endpoint, params, overlap));
    }
  });

  it('answers an in-range request and keeps membership available outside fixture coverage', async () => {
    const runs = await data<HwTimeRuns>(hwTimeOverview.runs.id, run, { selection });
    expect(runs).toMatchObject({ total: 24, shown: 24 });
    expect(await query(hwTimeOverview.hierarchy.id, {}, future)).toMatchObject({ outcome: 'ok', data: expect.arrayContaining([expect.objectContaining({ id: 'PM' })]) });
  });

  it('still validates date filters against the requested period, not its overlap', async () => {
    const partial = period('2027-01-02T12:00:00', '2027-01-04T00:00:00');
    expect(await query(hwTimeOverview.runs.id, { ...run, date: '2027-01-03' }, partial)).toMatchObject({ outcome: 'empty' });
    expect(await query(hwTimeOverview.runs.id, { ...run, date: '2027-01-04' }, partial)).toMatchObject({ outcome: 'error', message: 'Invalid date' });
  });

  it('does not bypass validation or the time-domain guard for a disjoint request', async () => {
    expect(await query(hwTimeOverview.runs.id, { ...run, drillMotion: 'Invalid' }, future)).toMatchObject({
      outcome: 'error', message: 'drillMotion must belong to moduleType',
    });
    expect(await query(hwTimeOverview.matrix.id, { moduleType: 'PM' }, { ...past, selection: null, roomNames: ['PHOTO'] })).toMatchObject({
      outcome: 'error', message: 'time_domain_unverified', data: null,
    });
  });
});

describe('distribution Context filtering', () => {
  it.each([
    [{ roomNames: ['PHOTO'] }, 10],
    [{ selection: EQUIPMENT.filter(e => e.site === 'MEM' && e.room === 'PHOTO').slice(0, 2).map(e => e.equipmentId) }, 2],
    [{ condition: { maker: ['EBR'] } }, 0],
  ] as const)('uses the same resolved population as runs for %j', async (applied, equipment) => {
    const params = { moduleType: 'LK', drillModule: 'LK1', drillMotion: 'Pump' };
    const result = await query<HwTimeDistribution>('hwTime.distribution', params, applied);
    const runs = await query<{ total: number; bounds: unknown[] }>('hwTime.runs', params, applied);
    expect(result.outcome).toBe(runs.outcome);
    expect(result.data).not.toBeNull();
    expect(result.data!.total).toBe(runs.data!.total);
    expect(result.data!.equipment).toBe(runs.data!.bounds.length);
    expect(result.data!.equipment).toBe(equipment);
    expect(result.data!.total).toBe(equipment * 24);
    expect(result.data!.bins.reduce((sum, bin) => sum + bin.count, 0)).toBe(result.data!.total);
  });
});

describe('Motion range population', () => {
  it.each([
    {}, { verdict: 'over' }, { date: '2026-09-25' }, { verdict: 'over', date: '2026-09-25' },
  ])('matches distribution bins and total under the active links %j', async links => {
    const input = { moduleType: 'LK', drillModule: 'LK1', drillMotion: 'Pump', ...links };
    const applied = { roomNames: ['PHOTO'] };
    const expected = await data<HwTimeDistribution>('hwTime.distribution', input, applied);
    const result = await data<HwTimeMotionDays>('hwTime.motionDays', input, applied);
    expect(result.bins).toEqual(expected.bins);
    expect(result.days.flatMap(day => day.equipment).reduce((sum, row) => sum + row.count, 0)).toBe(expected.total);
    expect(result.days.flatMap(day => day.equipment).every(row => row.equipmentId.startsWith('PHOTO'))).toBe(true);
    expect(result.days.every(day => day.equipment.length <= 10 && day.binCounts.length === expected.bins.length)).toBe(true);
  });

  it('returns the same coverage refusal as distribution and carries no aggregate', async () => {
    const input = { moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Pump' };
    const applied = { roomNames: ['PHOTO'], from: '2026-09-19T09:00:00' };
    const result = await query('hwTime.motionDays', input, applied);
    const expected = await query('hwTime.distribution', input, applied);
    expect(result).toMatchObject({ outcome: 'error', message: expected.message, data: null });
    expect(result.message).toBe('time_domain_unverified');
  });
});

describe('HW Time level rows', () => {
  it('returns 24 equipment rows and Module series at L1', async () => {
    const result = await data<HwTimeLevelData>(hwTime.levelRows.id, {});
    expect(result.level).toBe(0);
    expect(result.series.map(({ id }) => id)).toEqual(['PM1', 'PM2', 'PM3', 'PM4']);
    expect(result.rows).toHaveLength(24);
    expect(result.limits.maxRows).toBe(120);
    expect(result.rows.map(({ id }) => id)).toEqual(EQUIPMENT.slice(0, 24).map(e => e.equipmentId));
    expect(result.rows.every(row => row.equipmentId === row.id)).toBe(true);
  });

  it('returns 96 sub-item rows and one auxiliary MEG row per equipment at L2, excluding MEG from totals', async () => {
    const result = await data<HwTimeLevelData>(hwTime.levelRows.id, { drillModule: 'PM1' });
    const auxiliary = result.rows.filter(row => row.auxiliary?.kind === 'MEG');
    const detailRows = result.rows.filter(row => !row.auxiliary);
    expect(result.level).toBe(1);
    expect(result.series.map(({ id }) => id)).toEqual(['Chuck', 'Dechuck', 'Pump', 'Vent', 'Transfer']);
    expect(result.rows).toHaveLength(120);
    expect(detailRows).toHaveLength(96);
    expect(auxiliary).toHaveLength(24);
    expect(auxiliary.every(row => row.id.endsWith('.MEG') && row.total === null)).toBe(true);
    expect(detailRows.map(({ id }) => id)).toEqual(EQUIPMENT.slice(0, 24).flatMap(e =>
      ['H1', 'H2', 'H3', 'H4'].map(item => `${e.equipmentId}.${item}`)));
    const expectedChuckTotal = detailRows.reduce((sum, row) => sum + (row.values.Chuck ?? 0), 0);
    expect(result.totals.values.Chuck).toBe(expectedChuckTotal);
    const firstChuck = detailRows[0]?.values.Chuck ?? 0;
    expect(firstChuck * 100).not.toBe(Math.round(firstChuck * 100));
  });

  it('returns context and selected Motion detail in the same L3 response with identical row order', async () => {
    const result = await data<HwTimeLevelData>(hwTime.levelRows.id, { drillModule: 'PM1', drillMotion: 'Pump' });
    expect(result.level).toBe(2);
    expect(result.context?.series.map(({ id }) => id)).toEqual(['Chuck', 'Dechuck', 'Pump', 'Vent', 'Transfer']);
    expect(result.detail?.series.map(({ id }) => id)).toEqual(['Pump']);
    expect(result.context?.rows.map(({ id }) => id)).toEqual(result.detail?.rows.map(({ id }) => id));
    expect(result.context?.rows).toHaveLength(96);
    expect(result.detail?.rows).toHaveLength(96);
  });

  it('keeps missing PM3 values null at L1 and L2', async () => {
    const l1 = await data<HwTimeLevelData>(hwTime.levelRows.id, {});
    const l2 = await data<HwTimeLevelData>(hwTime.levelRows.id, { drillModule: 'PM3' });
    expect(l1.rows.some(row => row.values.PM3 === null)).toBe(true);
    expect(l2.rows.some(row => Object.values(row.values).includes(null))).toBe(true);
    expect(l2.rows.some(row => row.total === null && Object.values(row.values).includes(null))).toBe(true);
  });

  it('keeps PM4 Vent detail empty while its Module context remains available', async () => {
    const result = await data<HwTimeLevelData>(hwTime.levelRows.id, { drillModule: 'PM4', drillMotion: 'Vent' });
    expect(result.context?.rows).toHaveLength(96);
    expect(result.detail?.rows).toEqual([]);
  });

  it('carries no Vent value on any PM4 row at L2 and L3, and none in a PM4 row or Module total (#690i UX-8)', async () => {
    const l1 = await data<HwTimeLevelData>(hwTime.levelRows.id, {});
    const l2 = await data<HwTimeLevelData>(hwTime.levelRows.id, { drillModule: 'PM4' });
    const l3 = await data<HwTimeLevelData>(hwTime.levelRows.id, { drillModule: 'PM4', drillMotion: 'Transfer' });
    const pm1 = await data<HwTimeLevelData>(hwTime.levelRows.id, { drillModule: 'PM1' });
    const withVent = (rows: HwTimeLevelData['rows']) => rows.filter(row => row.values.Vent !== undefined && row.values.Vent !== null);
    expect(withVent(l2.rows)).toEqual([]);
    expect(withVent(l3.context?.rows ?? [])).toEqual([]);
    expect(withVent(pm1.rows).length).toBeGreaterThan(0);
    const dataRows = l2.rows.filter(row => !row.auxiliary);
    expect(dataRows.every(row => row.total === Object.values(row.values).reduce((sum: number, value) => sum + (value ?? 0), 0))).toBe(true);
    const pm4Total = l1.totals.values.PM4;
    expect(pm4Total).toBeCloseTo(dataRows.reduce((sum, row) => sum + (row.total ?? 0), 0), 6);
  });
});

describe('HW Time trends and table endpoints', () => {
  it('returns every calendar day in a two-week query, excluding the end midnight', async () => {
    const selection = ['ETCH0138'];
    const result = await data<HwTimeTrendData>(hwTime.trend.id, { rowIds: selection }, {
      from: '2026-09-12T00:00:00', to: '2026-09-26T00:00:00', selection,
    });
    expect(result.rows[0]?.points.map(point => point.at)).toEqual(
      Array.from({ length: 14 }, (_, day) => `2026-09-${day + 12}`),
    );
  });

  it('reports a size limit for a syntax-valid period that would generate years of daily points', async () => {
    const selection = ['ETCH0138'];
    const result = await query<HwTimeTrendData>(hwTime.trend.id, { rowIds: selection }, {
      from: '2026-09-12T00:00:00', to: '2030-09-12T00:00:00', selection,
    });
    expect(result).toMatchObject({ outcome: 'too_large', data: null });
  });

  it('applies equipment selection before paging and shares that population with level rows and export', async () => {
    const motionEquipment = ['PHOTO0105', 'PHOTO0111'];
    const page = await data<HwTimeTableData>(hwTime.tableRows.id, { motionEquipment, page: 1, pageSize: 1, sorting: [] });
    expect(page.total).toBe(2);
    expect(page.rows.map(row => row.equipmentId)).toEqual(['PHOTO0111']);
    const level = await data<HwTimeLevelData>(hwTime.levelRows.id, { motionEquipment });
    expect(level.rows.map(row => row.equipmentId)).toEqual(motionEquipment);
    const exported = await data<HwTimeRow[]>(hwTime.exportRows.id, { motionEquipment, ids: null, sorting: [] });
    expect(exported.map(row => row.equipmentId)).toEqual(motionEquipment);
  });

  it('varies earlier synthetic trend points while anchoring the last day to the shared Motion means', async () => {
    const result = await data<HwTimeTrendData>(hwTime.trend.id, { rowIds: ['PHOTO0103.H1', 'PHOTO0103.H2'] });
    expect(result.rows).toHaveLength(2);
    expect(result.limits.maxRows).toBe(8);
    expect(result.rows.map(({ id }) => id)).toEqual(['PHOTO0103.H1', 'PHOTO0103.H2']);
    expect(result.rows[0]?.points).toHaveLength(2);
    expect(result.rows[0]?.points.map(point => point.at)).toEqual([
      '2026-09-25', '2026-09-26',
    ]);
    expect(result.rows[0]?.points[0]?.value).not.toEqual(result.rows[1]?.points[0]?.value);
    expect(result.rows[0]?.points.at(-1)?.value).toEqual(result.rows[1]?.points.at(-1)?.value);
  });

  it('scales a sub-item trend to the table: the latest day is its measured L1 total and earlier days stay within ±15%', async () => {
    const trend = await data<HwTimeTrendData>(hwTime.trend.id, { rowIds: ['PHOTO0105.H3', 'PHOTO0105'] });
    let known = 0;
    for (const drillModule of ['PM1', 'PM2', 'PM3', 'PM4']) {
      const level = await data<HwTimeLevelData>(hwTime.levelRows.id, { drillModule });
      const row = level.rows.find(item => item.id === 'PHOTO0105.H3')!;
      known += Object.values(row.values).reduce<number>((sum, value) => sum + (value ?? 0), 0);
    }
    const values = trend.rows[0]!.points.map(point => point.value as number);
    expect(values.at(-1)).toBeCloseTo(known, 9);
    values.slice(0, -1).forEach(value => expect(Math.abs(value / known - 1)).toBeLessThanOrEqual(0.15));
    expect(new Set(values).size).toBeGreaterThan(1);
  });

  it('gives an equipment total that equals the sum of its four sub-item trends on each day, deterministically', async () => {
    const subs = ['H1', 'H2', 'H3', 'H4'].map(item => `PHOTO0105.${item}`);
    const result = await data<HwTimeTrendData>(hwTime.trend.id, { rowIds: ['PHOTO0105', ...subs] });
    const again = await data<HwTimeTrendData>(hwTime.trend.id, { rowIds: ['PHOTO0105'] });
    const [total, ...items] = result.rows;
    expect(total?.id).toBe('PHOTO0105');
    expect(total?.points).toHaveLength(2);
    total?.points.forEach((point, day) => {
      expect(point.value).toBeCloseTo(items.reduce((sum, item) => sum + (item.points[day]?.value ?? 0), 0), 9);
    });
    expect(again.rows[0]).toEqual(total);
  });

  it('rejects more than eight trend rows and ids outside the static row format', async () => {
    const tooMany = await query(hwTime.trend.id, { rowIds: EQUIPMENT.slice(0, 9).map(e => `${e.equipmentId}.H1`) });
    const malformed = await query(hwTime.trend.id, { rowIds: ['PHOTO0103.H5'] });
    const shortEquipment = await query(hwTime.trend.id, { rowIds: ['mem-photo-0103'] });
    expect(tooMany.outcome).toBe('error');
    expect(malformed.outcome).toBe('error');
    expect(shortEquipment.outcome).toBe('error');
  });

  it('pages L3-style table rows on the server and exports the selected rows', async () => {
    const params = { drillModule: 'PM1', drillMotion: 'Pump', pageSize: 10, sorting: [] };
    const page0 = await data<HwTimeTableData>(hwTime.tableRows.id, { ...params, page: 0 });
    const page1 = await data<HwTimeTableData>(hwTime.tableRows.id, { ...params, page: 1 });
    expect(page0.total).toBe(96);
    expect(page0.rows).toHaveLength(10);
    expect(page1.rows).toHaveLength(10);
    expect(page0.rows.map(({ id }) => id)).not.toEqual(page1.rows.map(({ id }) => id));

    const ids = page0.rows.slice(0, 2).map(({ id }) => id);
    const exported = await data<HwTimeRow[]>(hwTime.exportRows.id, {
      drillModule: 'PM1', drillMotion: 'Pump', ids, sorting: [],
    });
    expect(exported.map(({ id }) => id)).toEqual(ids);
  });

  it.each([
    [{}, 24, 24],
    [{ drillModule: 'PM1' }, 120, 96],
    [{ drillModule: 'PM1', drillMotion: 'Pump' }, 96, 96],
  ])('pages, sorts and exports table rows at every level (%j)', async (drill, total, dataRows) => {
    const page = await data<HwTimeTableData>(hwTime.tableRows.id, { ...drill, page: 0, pageSize: 200, sorting: [] });
    expect(page.total).toBe(total);
    expect(page.rows.filter(row => !row.auxiliary)).toHaveLength(dataRows);
    const exported = await data<HwTimeRow[]>(hwTime.exportRows.id, { ...drill, ids: null, sorting: [] });
    expect(exported).toHaveLength(total);
    if ('drillModule' in drill && !('drillMotion' in drill)) {
      const meg = page.rows.filter(row => row.auxiliary);
      expect(meg).toHaveLength(24);
      expect(meg.every(row => row.auxiliary?.kind === 'MEG' && row.auxiliary.label !== '')).toBe(true);
      expect(exported.filter(row => row.auxiliary)).toHaveLength(24);
    }
  });

  it('sorts by a series id on its flat field, nulls last, ties by id', async () => {
    for (const desc of [false, true]) {
      const page = await data<HwTimeTableData>(hwTime.tableRows.id, { drillModule: 'PM3', page: 0, pageSize: 200, sorting: [{ id: 'Chuck', desc }] });
      const values = page.rows.map(row => row['Chuck'] as number | null | undefined ?? null);
      const known = values.filter((v): v is number => v !== null);
      expect(known).toEqual([...known].sort((a, b) => desc ? b - a : a - b));
      expect(values.indexOf(null)).toBeGreaterThan(known.length - 1);
      expect(values.slice(known.length).every(v => v === null)).toBe(true);
    }
    const l1 = await data<HwTimeTableData>(hwTime.tableRows.id, { page: 0, pageSize: 10, sorting: [{ id: 'PM1', desc: false }] });
    expect(l1.rows[0]?.['PM1']).toBe(l1.rows[0]?.values['PM1']);
  });

  it('rejects a Motion without a Module on the table endpoints', async () => {
    expect((await query(hwTime.tableRows.id, { drillMotion: 'Pump', page: 0, pageSize: 10, sorting: [] })).outcome).toBe('error');
    expect((await query(hwTime.exportRows.id, { drillModule: 'PM9', ids: null, sorting: [] })).outcome).toBe('error');
  });

  it('declares response row caps', () => {
    expect(HW_TIME_UNIT).toEqual({ ko: '초', en: 's' });
    expect(hwTime.levelRows.limits?.maxRows).toBeUndefined();
    expect(hwTime.trend.limits?.maxRows).toBeUndefined();
    expect(hwTime.tableRows.limits?.maxRows).toBeUndefined();
    expect(hwTime.exportRows.limits?.maxRows).toBe(120);
  });
});

describe('HW Time population follows the applied Scope and Condition', () => {
  const photo = EQUIPMENT.filter(e => e.site === 'MEM' && e.room === 'PHOTO').map(e => e.equipmentId);
  const narrowed = { selection: photo.slice(0, 2) };
  const noMatch = { condition: { maker: ['EBR'] } };
  const tableParams = { drillModule: 'PM1', drillMotion: 'Pump', page: 0, pageSize: 200, sorting: [] };
  const exportParams = { drillModule: 'PM1', drillMotion: 'Pump', ids: null, sorting: [] };

  it('gives fewer rows when a Selection narrows the resolved equipment, keeping the values of the rows that remain', async () => {
    const full = await data<HwTimeLevelData>(hwTime.levelRows.id, {});
    const l1 = await data<HwTimeLevelData>(hwTime.levelRows.id, {}, narrowed);
    expect(l1.rows.map(({ id }) => id)).toEqual(full.rows.slice(0, 2).map(({ id }) => id));
    expect(l1.rows).toEqual(full.rows.slice(0, 2));
    const l2 = await data<HwTimeLevelData>(hwTime.levelRows.id, { drillModule: 'PM1' }, narrowed);
    expect(l2.rows).toHaveLength(10);
    const l3 = await data<HwTimeLevelData>(hwTime.levelRows.id, { drillModule: 'PM1', drillMotion: 'Pump' }, narrowed);
    expect(l3.context?.rows).toHaveLength(8);
    expect(l3.detail?.rows).toHaveLength(8);
    const table = await data<HwTimeTableData>(hwTime.tableRows.id, tableParams, narrowed);
    expect(table.total).toBe(8);
    const exported = await data<HwTimeRow[]>(hwTime.exportRows.id, exportParams, narrowed);
    expect(exported).toHaveLength(8);
  });

  it('drops trend rows outside the narrowed population', async () => {
    const result = await data<HwTimeTrendData>(hwTime.trend.id, { rowIds: ['PHOTO0103.H1', 'ETCH0138.H1'] }, narrowed);
    expect(result.rows.map(({ id }) => id)).toEqual(['PHOTO0103.H1']);
  });

  it('narrows to the equipment of the chosen Lines, and an empty Line set to none (kernel.md §6.4, #3346)', async () => {
    const inRooms = EQUIPMENT.filter(e => e.site === 'MEM' && context.roomNames.includes(e.room));
    const line = inRooms[0].line;
    const selection = inRooms.filter(e => e.line === line).map(e => e.equipmentId);
    const full = await data<HwTimeLevelData>(hwTime.levelRows.id, {});
    const lined = await data<HwTimeLevelData>(hwTime.levelRows.id, {}, { lineNames: [line] });
    const fixed = await data<HwTimeLevelData>(hwTime.levelRows.id, {}, { selection });
    expect(lined.rows.length).toBeGreaterThan(0);
    expect(lined.rows.length).toBeLessThan(full.rows.length);
    expect(lined.rows).toEqual(fixed.rows);
    const none = await query<HwTimeLevelData>(hwTime.levelRows.id, {}, { lineNames: [] });
    expect(none.outcome === 'ok' ? none.data!.rows : []).toEqual([]);
  });

  it('resolves PRC groups through the same population as fixed equipment IDs', async () => {
    const photoEquipment = EQUIPMENT.filter(e => e.site === 'MEM' && e.room === 'PHOTO');
    const prcGroup = photoEquipment[0].prcGroup;
    const selection = photoEquipment.filter(e => e.prcGroup === prcGroup).map(e => e.equipmentId);
    const full = await data<HwTimeLevelData>(hwTime.levelRows.id, {});
    const grouped = await data<HwTimeLevelData>(hwTime.levelRows.id, {}, { prcGroups: [prcGroup] });
    const fixed = await data<HwTimeLevelData>(hwTime.levelRows.id, {}, { selection });
    expect(grouped.rows.length).toBeGreaterThan(0);
    expect(grouped.rows.length).toBeLessThan(full.rows.length);
    expect(grouped.rows).toEqual(fixed.rows);
  });

  it.each([
    ['MEM · PHOTO', 'engineer', { roomNames: ['PHOTO'] }],
    ['MEM · ETCH', 'engineer', { roomNames: ['ETCH'] }],
    ['MEM · PRC', 'engineer', { roomNames: null, prcGroups: ['PRC-CVD-1'] }],
    ['FDRY', 'engineer', { scopeId: 'FDRY', roomNames: ['PHOTO'] }],
  ] as const)('accepts a shown bar as the equipment condition in %s and keeps that row and its values (#2868)', async (_, role, applied) => {
    setRole(role);
    const matrix = await data<HwTimeMatrix>(hwTimeOverview.matrix.id, { moduleType: 'PM' }, applied);
    const shown = matrix.equipment[1]!;
    const all = await data<HwTimeLevelData>(hwTime.levelRows.id, {}, applied);
    expect(all.rows.map(row => row.equipmentId)).toEqual(matrix.equipment);
    const narrowed = await data<HwTimeLevelData>(hwTime.levelRows.id, {}, { ...applied, selection: [shown] });
    expect(narrowed.rows.map(row => row.equipmentId)).toEqual([shown]);
    expect(narrowed.rows[0]!.values).toEqual(all.rows.find(row => row.equipmentId === shown)!.values);
  });

  it('refuses a fixed selection over 24 equipment instead of answering for part of it (#2868)', async () => {
    const granted = EQUIPMENT.filter(e => e.site === 'MEM' && ['PHOTO', 'ETCH', 'CVD'].includes(e.room)).map(e => e.equipmentId);
    expect((await query(hwTime.levelRows.id, {}, { selection: granted.slice(0, 24) })).outcome).toBe('ok');
    const over = await query(hwTime.levelRows.id, {}, { selection: granted.slice(0, 25) });
    expect(over).toMatchObject({
      outcome: 'too_large',
      message: 'fixed_equipment_limit: 25/24',
      data: null,
    });
  });

  it('keeps every fixed ID of a mixed selection as its own row (#2868)', async () => {
    const fixed = [photo[0]!, EQUIPMENT.find(e => e.site === 'MEM' && e.room === 'CVD')!.equipmentId];
    const result = await data<HwTimeLevelData>(hwTime.levelRows.id, {}, { selection: fixed });
    expect(result.rows.map(row => row.equipmentId)).toEqual(fixed);
  });

  it('answers empty for every endpoint when the Condition matches no equipment', async () => {
    const responses = await Promise.all([
      query<HwTimeLevelData>(hwTime.levelRows.id, {}, noMatch),
      query<HwTimeLevelData>(hwTime.levelRows.id, { drillModule: 'PM1', drillMotion: 'Pump' }, noMatch),
      query<HwTimeTrendData>(hwTime.trend.id, { rowIds: ['PHOTO0103.H1'] }, noMatch),
      query<HwTimeTableData>(hwTime.tableRows.id, tableParams, noMatch),
      query<HwTimeRow[]>(hwTime.exportRows.id, exportParams, noMatch),
    ]);
    expect(responses.map(response => response.outcome)).toEqual(['empty', 'empty', 'empty', 'empty', 'empty']);
  });
});

describe('HW Time time-domain recovery (#3064)', () => {
  const from = '2026-09-05T09:00:00';

  it('explains why exclusion is unavailable when it would leave 36 fixed equipment', async () => {
    const response = await query(hwTimeOverview.matrix.id, { moduleType: 'LK' }, { from });
    expect(response).toMatchObject({ outcome: 'error', message: 'time_domain_unverified · fixed_equipment_limit: 36/24' });
    expect(response.recovery).toEqual({ maxHours: 24 });
  });

  it('offers exclusion when it leaves exactly 24 equipment and the fixed selection can be queried', async () => {
    const applied = { from, roomNames: ['PHOTO', 'CVD'] };
    const params = { moduleType: 'LK' };
    const response = await query(hwTimeOverview.matrix.id, params, applied);
    expect(response).toMatchObject({ outcome: 'error', message: 'time_domain_unverified' });
    const { affectedEquipmentIds, authorizedEquipmentIds } = response.recovery ?? {};
    expect(affectedEquipmentIds).toEqual(['PHOTO0103', 'PHOTO0105']);
    const selection = authorizedEquipmentIds?.filter(id => !affectedEquipmentIds?.includes(id));
    expect(selection).toHaveLength(24);
    expect((await query(hwTimeOverview.matrix.id, params, { ...applied, selection })).outcome).toBe('ok');
  });
});


it('MEN-51 keeps daily trend dates in the applied half-open period', async () => {
  const result = await data<HwTimeTrendData>(hwTime.trend.id, { rowIds: ['PHOTO0103.H1'] });
  expect(result.rows[0]!.points.map(p => p.at)).toEqual(['2026-09-25', '2026-09-26']);
  const midnight = await data<HwTimeTrendData>(hwTime.trend.id, { rowIds: ['PHOTO0103.H1'] }, { from: '2026-09-25T00:00:00', to: '2026-09-26T00:00:00' });
  expect(midnight.rows[0]!.points.map(p => p.at)).toEqual(['2026-09-25']);
});

describe('HW Time Module types and server judgements (#2328)', () => {
  it.each([['TR', ['TR1', 'TR2'], 'Pick'], ['LK', ['LK1', 'LK2'], 'Pump']] as const)('serves %s consistently across level, trend, table and export', async (moduleType, modules, motion) => {
    const level = await data<HwTimeLevelData>(hwTime.levelRows.id, { moduleType });
    expect(level.series.map(s => s.id)).toEqual(modules);
    const params = { moduleType, drillModule: modules[0], drillMotion: motion };
    const detail = await data<HwTimeLevelData>(hwTime.levelRows.id, params);
    expect(detail.detail?.series.map(s => s.id)).toEqual([motion]);
    const table = await data<HwTimeTableData>(hwTime.tableRows.id, { ...params, page: 0, pageSize: 10, sorting: [] });
    const exported = await data<HwTimeRow[]>(hwTime.exportRows.id, { ...params, ids: [table.rows[0]!.id], sorting: [] });
    expect(exported[0]).toEqual(table.rows[0]);
    const trend = await data<HwTimeTrendData>(hwTime.trend.id, { moduleType, rowIds: ['PHOTO0103'] });
    const pm = await data<HwTimeTrendData>(hwTime.trend.id, { rowIds: ['PHOTO0103'] });
    expect(trend.rows[0]?.points).not.toEqual(pm.rows[0]?.points);
  });
  it('provides LK over and under Motion judgements and worst-Motion Module roll-ups', async () => {
    const detail = await data<HwTimeLevelData>(hwTime.levelRows.id, { moduleType: 'LK', drillModule: 'LK1' });
    const judgements = detail.rows.flatMap(row => Object.values(row.judgements ?? {}));
    expect(judgements.some(j => j.status === 'over')).toBe(true);
    expect(judgements.some(j => j.status === 'under')).toBe(true);
    expect(judgements.every(j => j.lower !== null && j.upper !== null)).toBe(true);
    const level = await data<HwTimeLevelData>(hwTime.levelRows.id, { moduleType: 'LK' });
    const matrix = await data<HwTimeMatrix>(hwTimeOverview.matrix.id, { moduleType: 'LK' });
    const heatmap = new Map(matrix.cells.filter(cell => cell.moduleId === 'LK1').map(cell => [cell.equipmentId, cell.module.status]));
    expect(level.rows.map(row => row.judgements?.LK1?.status)).toEqual(level.rows.map(row => heatmap.get(row.equipmentId)));
  });
  it.each(['PM', 'TR'])('keeps %s unjudgeable with the shared reason', async moduleType => {
    const result = await data<HwTimeLevelData>(hwTime.levelRows.id, { moduleType });
    expect(result.rows.every(row => Object.values(row.judgements ?? {}).length > 0)).toBe(true);
    expect(result.rows.flatMap(row => Object.values(row.judgements ?? {})).every(j => j.status === 'unjudgeable' && j.reason === 'recipe-unsplit' && j.lower === null && j.upper === null)).toBe(true);
  });
  it('keeps absent and explicit PM numerically identical and rejects unknown types or drills', async () => {
    expect(await data(hwTime.levelRows.id, {})).toEqual(await data(hwTime.levelRows.id, { moduleType: 'PM' }));
    for (const params of [{ moduleType: 'unknown' }, { moduleType: 'TR', drillModule: 'PM1' }, { moduleType: 'LK', drillModule: 'LK1', drillMotion: 'Pick' }]) {
      expect((await query(hwTime.levelRows.id, params)).outcome).toBe('error');
    }
  });
});

describe('HW Time single-equipment run query', () => {
  const selected = EQUIPMENT.find(item => item.site === 'MEM' && item.room === 'PHOTO')!.equipmentId;
  const params = { moduleType: 'LK', drillModule: 'LK1', drillMotion: 'Pump', equipmentId: selected };
  const applied = { selection: [selected], from: '2026-09-25T00:00:00', to: '2026-09-28T00:00:00' };

  it('returns daily HTM bounds for the one equipment resolved by Scope and Selection', async () => {
    const runs = await data<HwTimeRuns>('hwTime.runs', params, applied);
    expect(runs.daily.length).toBeGreaterThan(1);
    expect([...new Set(runs.daily.map(point => point.equipmentId))]).toEqual([selected]);
    expect(runs.bounds).toEqual([{ equipmentId: selected, moduleId: 'LK1', motion: 'Pump', lower: 2.4, upper: 4 }]);
  });

  it('rejects an equipment parameter that does not match the selected equipment', async () => {
    const response = await query('hwTime.runs', { ...params, equipmentId: 'other-equipment' }, applied);
    expect(response.outcome).toBe('error');
  });

  it('returns no rows if the selected equipment is outside the scoped room filter', async () => {
    const response = await query('hwTime.runs', params, { ...applied, roomNames: ['ETCH'] });
    expect(response.outcome).toBe('empty');
  });

  it('returns an empty envelope when the applied intersection excludes the selected equipment', async () => {
    const response = await query('hwTime.runs', params, { ...applied, selection: [] });
    expect(response).toMatchObject({ outcome: 'empty', data: null, assessments: [] });
  });

  it('checks permission before returning an empty intersection', async () => {
    setRole('viewer');
    const response = await query('hwTime.runs', params, { ...applied, selection: [] });
    expect(response.outcome).toBe('forbidden');
  });

  it('still rejects an invalid equipment ID with an empty intersection', async () => {
    const response = await query('hwTime.runs', { ...params, equipmentId: ' ' }, { ...applied, selection: [] });
    expect(response).toMatchObject({ outcome: 'error', message: 'Invalid equipmentId' });
  });

  it('uses the endpoint permission from the server declaration', async () => {
    setRole('viewer');
    const response = await query('hwTime.runs', params, applied);
    expect(response.outcome).toBe('forbidden');
  });
});

describe('HW Time exact compared-equipment run query', () => {
  const selection = EQUIPMENT.filter(item => item.site === 'MEM' && item.room === 'PHOTO').slice(0, 2).map(item => item.equipmentId);
  const params = { moduleType: 'LK', drillModule: 'LK1', drillMotion: 'Pump', equipmentIds: selection };
  const applied = { selection, from: '2026-09-25T00:00:00', to: '2026-09-28T00:00:00' };

  it('serves each canonical selected equipment without expanding the population', async () => {
    const runs = await data<HwTimeRuns>('hwTime.runs', params, applied);
    expect([...new Set(runs.daily.map(point => point.equipmentId))]).toEqual(selection);
    expect(runs.bounds.map(bound => bound.equipmentId)).toEqual(selection);
  });

  it('rejects an equipment list that does not match Selection', async () => {
    expect((await query('hwTime.runs', { ...params, equipmentIds: selection.slice(0, 1) }, applied)).outcome).toBe('error');
  });

  const etch = EQUIPMENT.find(item => item.site === 'MEM' && item.room === 'ETCH')!.equipmentId;
  const mixed = [selection[0]!, etch];

  it('rejects a same-count equipment list with different IDs from Selection', async () => {
    expect((await query('hwTime.runs', { ...params, equipmentIds: mixed }, applied)).outcome).toBe('error');
  });

  it('returns only the requested equipment that passes the process filter', async () => {
    const runs = await data<HwTimeRuns>('hwTime.runs', { ...params, equipmentIds: mixed }, { ...applied, selection: mixed, roomNames: ['PHOTO'] });
    expect([...new Set(runs.daily.map(point => point.equipmentId))]).toEqual([selection[0]]);
    expect(runs.bounds.map(bound => bound.equipmentId)).toEqual([selection[0]]);
  });

  it('returns empty when the process filter excludes all requested equipment', async () => {
    const response = await query('hwTime.runs', params, { ...applied, roomNames: ['ETCH'] });
    expect(response).toMatchObject({ outcome: 'empty', data: { daily: [], bounds: [], points: [], total: 0, shown: 0 } });
  });

  it('rejects a requested equipment outside Scope even when Selection matches', async () => {
    const outside = EQUIPMENT.find(item => item.site === 'FDRY')!.equipmentId;
    const requested = [selection[0]!, outside];
    const response = await query('hwTime.runs', { ...params, equipmentIds: requested }, { ...applied, selection: requested });
    expect(response.outcome).toBe('forbidden');
  });
});

it('uses the heatmap Motion values and verdicts for raw table sub-items', async () => {
  const moduleType = 'LK';
  const drillModule = 'LK1';
  const drillMotion = 'Pump';
  const applied = { roomNames: ['PHOTO'] };
  const matrix = await data<HwTimeMatrix>(hwTimeOverview.matrix.id, { moduleType }, applied);
  const { rows } = await data<HwTimeTableData>(hwTime.tableRows.id, { moduleType, drillModule, drillMotion, page: 0, pageSize: 200, sorting: [] }, applied);
  const expected = rows.map(row => matrix.cells.find(cell => cell.equipmentId === row.equipmentId && cell.moduleId === drillModule)!.motions[drillMotion]!);
  expect(new Set(expected.map(judgement => judgement.status))).toEqual(new Set(['normal', 'over', 'under']));
  expect(rows.map(row => row.judgements?.[drillMotion]?.status)).toEqual(expected.map(judgement => judgement.status));
  expect(rows.map(row => row.values[drillMotion])).toEqual(expected.map(judgement => judgement.value));
});

it('keeps PM4 Vent absent in the raw table, heatmap and run aggregations', async () => {
  const applied = { roomNames: ['PHOTO'], selection: ['PHOTO0103'] };
  const params = { moduleType: 'PM', drillModule: 'PM4', drillMotion: 'Vent' };
  const table = await query<HwTimeTableData>(hwTime.tableRows.id, { ...params, page: 0, pageSize: 50, sorting: [] }, applied);
  const matrix = await data<HwTimeMatrix>(hwTimeOverview.matrix.id, { moduleType: params.moduleType }, applied);
  const runs = await query<HwTimeRuns>(hwTimeOverview.runs.id, params, applied);
  const distribution = await query<HwTimeDistribution>(hwTimeOverview.distribution.id, params, applied);
  const days = await query<HwTimeMotionDays>(hwTimeOverview.motionDays.id, params, applied);
  expect(table).toMatchObject({ outcome: 'empty', data: { rows: [], total: 0 } });
  const cell = matrix.cells.find(cell => cell.moduleId === params.drillModule)!;
  expect.soft(cell.motions.Vent?.value ?? null).toBeNull();
  expect(cell.module.value).toBeGreaterThan(0);
  expect.soft(runs).toMatchObject({ outcome: 'empty', data: { points: [], daily: [], total: 0 } });
  expect.soft(distribution).toMatchObject({ outcome: 'empty', data: { total: 0 } });
  expect.soft(days).toMatchObject({ outcome: 'empty', data: { days: [] } });
  const measured = await data<HwTimeRuns>(hwTimeOverview.runs.id, { ...params, drillMotion: 'Pump' }, applied);
  expect(measured.points[0]?.motions.Vent).toBeUndefined();
  expect(measured.points[0]?.module.value).toBeGreaterThan(0);
});

describe('HW Time mock pair-availability invariant and cross-panel value parity', () => {
  it('agrees on every (type, Module, Motion) pair across hierarchy, matrix, motionStats, runs, distribution, motionDays and raw table', async () => {
    // Include PHOTO (PM, TR, LK) and CVD0150 (AL) so every mock Module type is verified.
    const populations = [
      { label: 'default PHOTO', applied: { roomNames: ['PHOTO'] } },
      { label: 'mixed CVD', applied: { roomNames: ['CVD'], selection: ['CVD0150'] } },
    ] as const;

    for (const { applied } of populations) {
      const types = await data<HwTimeModuleType[]>(hwTimeOverview.hierarchy.id, {}, applied);
      expect(types.length).toBeGreaterThan(0);
      for (const type of types) {
        const matrix = await data<HwTimeMatrix>(hwTimeOverview.matrix.id, { moduleType: type.id }, applied);
        const applicableByModule = new Map(type.modules.map(moduleId => [
          moduleId,
          type.motions.filter(motion => (type.modulesByMotion[motion] ?? []).includes(moduleId)),
        ]));

        // Every matrix cell's checked sum over hierarchy-applicable Motions equals cell.module.value unless an applicable Motion is explicit null.
        for (const cell of matrix.cells) {
          const applicable = applicableByModule.get(cell.moduleId) ?? [];
          const hasExplicitNull = applicable.some(motion => cell.motions[motion]?.value === null);
          const missingApplicable = applicable.some(motion => !Object.hasOwn(cell.motions, motion) || cell.motions[motion]?.value === null);
          const sum = missingApplicable ? null : applicable.reduce((acc, motion) => acc + cell.motions[motion]!.value!, 0);
          if (hasExplicitNull) expect(sum).toBeNull();
          else expect(sum).toBeCloseTo(cell.module.value!, 10);
        }

        await Promise.all(type.modules.map(async moduleId => {
          const [stats, l2] = await Promise.all([
            data<HwTimeMotionStats>(hwTimeOverview.motionStats.id, { moduleType: type.id, drillModule: moduleId }, applied),
            data<HwTimeTableData>(hwTime.tableRows.id, { moduleType: type.id, drillModule: moduleId, page: 0, pageSize: 200, sorting: [] }, applied),
          ]);
          const l2DataRows = l2.rows.filter(row => !row.auxiliary);
          expect(l2DataRows.length).toBeGreaterThan(0);

          await Promise.all(type.motions.map(async motion => {
            const applicable = (type.modulesByMotion[motion] ?? []).includes(moduleId);
            // Matrix cells carry the key iff applicable.
            for (const cell of matrix.cells.filter(c => c.moduleId === moduleId)) {
              expect(Object.hasOwn(cell.motions, motion)).toBe(applicable);
            }
            // Motion stats include the row iff applicable (S1).
            expect(stats.rows.some(row => row.motion === motion)).toBe(applicable);
            // Runs, distribution, motionDays are ok/non-empty iff applicable, empty otherwise.
            const runParams = { moduleType: type.id, drillModule: moduleId, drillMotion: motion };
            const [runs, dist, days, l3] = await Promise.all([
              query<HwTimeRuns>(hwTimeOverview.runs.id, runParams, applied),
              query<HwTimeDistribution>(hwTimeOverview.distribution.id, runParams, applied),
              query<HwTimeMotionDays>(hwTimeOverview.motionDays.id, runParams, applied),
              query<HwTimeTableData>(hwTime.tableRows.id, { ...runParams, page: 0, pageSize: 200, sorting: [] }, applied),
            ]);
            expect(runs.outcome).toBe(applicable ? 'ok' : 'empty');
            expect(dist.outcome).toBe(applicable ? 'ok' : 'empty');
            expect(days.outcome).toBe(applicable ? 'ok' : 'empty');
            // Raw table L2 rows carry the column key iff applicable; L3 detail is ok iff applicable.
            expect(l2DataRows.every(row => Object.hasOwn(row.values, motion))).toBe(applicable);
            expect(l3.outcome).toBe(applicable ? 'ok' : 'empty');
          }));
        }));
      }
    }

    // Genuinely unmeasured applicable values remain explicit null (PM3 sub-items).
    const pm3 = await data<HwTimeTableData>(hwTime.tableRows.id, { moduleType: 'PM', drillModule: 'PM3', page: 0, pageSize: 200, sorting: [] }, { roomNames: ['PHOTO'] });
    const pm3Data = pm3.rows.filter(row => !row.auxiliary);
    expect(pm3Data.some(row => Object.values(row.values).includes(null))).toBe(true);
  });

  it.each([
    { moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Pump' },
    { moduleType: 'PM', drillModule: 'PM4', drillMotion: 'Pump' },
    { moduleType: 'LK', drillModule: 'LK1', drillMotion: 'Pump' },
    { moduleType: 'TR', drillModule: 'TR1', drillMotion: 'Pick' },
  ])('ties heatmap, trend, raw table and equipment list to the same value for PHOTO0103 ($moduleType / $drillModule / $drillMotion)', async params => {
    const equipmentId = 'PHOTO0103';
    const applied = { roomNames: ['PHOTO'] };
    const matrix = await data<HwTimeMatrix>(hwTimeOverview.matrix.id, { moduleType: params.moduleType }, applied);
    const runs = await data<HwTimeRuns>(hwTimeOverview.runs.id, { ...params, equipmentId }, { ...applied, selection: [equipmentId] });
    const table = await data<HwTimeTableData>(hwTime.tableRows.id, { ...params, page: 0, pageSize: 200, sorting: [] }, applied);
    const motionDays = await data<HwTimeMotionDays>(hwTimeOverview.motionDays.id, params, applied);

    const heatmapJudgement = matrix.cells.find(c => c.equipmentId === equipmentId && c.moduleId === params.drillModule)!.motions[params.drillMotion]!;
    const expectedValue = heatmapJudgement.value!;
    expect(expectedValue).toBeGreaterThan(0);

    // Trend: mean of run observations and weighted mean of daily points match heatmap.
    const trendPointMean = runs.points.reduce((sum, p) => sum + p.seconds, 0) / runs.points.length;
    expect(trendPointMean).toBeCloseTo(expectedValue, 10);
    expect(runs.daily.length).toBeGreaterThan(0);
    const dayCounts = new Map<string, number>();
    for (const p of runs.points) dayCounts.set(p.at.slice(0, 10), (dayCounts.get(p.at.slice(0, 10)) ?? 0) + 1);
    const trendDailyWeightedMean = runs.daily.reduce((sum, d) => sum + d.seconds * (dayCounts.get(d.at.slice(0, 10)) ?? 0), 0) / runs.points.length;
    expect(trendDailyWeightedMean).toBeCloseTo(expectedValue, 10);

    // Raw table: all H1–H4 sub-item rows for the equipment carry the same value and verdict.
    const eqTableRows = table.rows.filter(r => r.equipmentId === equipmentId);
    expect(eqTableRows).toHaveLength(4);
    for (const row of eqTableRows) {
      expect(row.values[params.drillMotion]).toBeCloseTo(expectedValue, 10);
      expect(row.judgements?.[params.drillMotion]?.status).toBe(heatmapJudgement.status);
    }

    // Equipment list: full-period motionDays aggregation produces the same mean and run count for the equipment.
    const eqDays = motionDays.days.flatMap(day => day.equipment.filter(entry => entry.equipmentId === equipmentId));
    const totalCount = eqDays.reduce((sum, entry) => sum + entry.count, 0);
    const totalSeconds = eqDays.reduce((sum, entry) => sum + entry.sumSeconds, 0);
    expect(totalCount).toBe(runs.total);
    expect(totalSeconds / totalCount).toBeCloseTo(expectedValue, 10);
  });
});
