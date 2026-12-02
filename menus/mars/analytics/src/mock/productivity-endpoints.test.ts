import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMockAdapter, EQUIPMENT, getRole, jobsInPeriod, setRole, setScenario, type AnyMockEndpoint } from '@ap/mock-server';
import { analyticsMock } from './index';
import { LOGIC_CUTOVER, sourceLogicVersionsFor } from './productivity';
import { cycleKpiEndpoint, cycleSlowPageEndpoint } from '../endpoints';
import {
  METRIC_VERSIONS, attentionEndpoint, breakdownEndpoint, drillEndpoint, kpisEndpoint, trendEndpoint,
  type AttentionRow, type BreakdownRow, type DrillData, type KpisData, type TrendData,
} from '../endpoints';
import { shift, groupId, menuPermission, type ApiResponse, type Capability, type ContextKey, type MenuMeta } from '@ap/contracts';

/**
 * Minimal inline MenuMeta mirroring the `productivity-overview` manifest in `src/index.ts`
 * (context, permission, requiresScope). Importing `../index` from `src/mock/**` is lint-banned,
 * so the test restates the registration-relevant fields the adapter validates against.
 * manifest(`menus/mars/analytics/src/index.ts`)를 바꾸면 여기도 같이 바꾼다.
 */
const none: Record<ContextKey, Capability> = {
  time: 'unsupported', roomNames: 'unsupported', line: 'unsupported', prcGroup: 'unsupported', condition: 'unsupported', selection: 'unsupported',
  lot: 'unsupported', ppid: 'unsupported', recipe: 'unsupported', metric: 'unsupported',
};
const productivityMenu: MenuMeta = {
  id: 'productivity-overview',
  group: groupId('analytics'),
  label: { ko: '생산성 개요', en: 'Productivity overview' },
  description: { ko: '', en: '' },
  path: '/analytics/productivity',
  permission: menuPermission('analytics:view'),
  requiresScope: true,
  context: { ...none, time: 'apply', roomNames: 'apply', condition: 'apply', selection: 'apply', ppid: 'apply', recipe: 'apply', metric: 'reference' },
  pageType: 'overview',
  features: { export: true, savedView: false, annotate: false, compare: false },
  pageKeys: ['granularity', 'kpi', 'axis', 'sort', 'drillRoom', 'drillStgroup', 'drillEquipment'],
  contextResetKeys: ['drillRoom', 'drillStgroup', 'drillEquipment'],
  drill: { levels: [
    { key: 'drillRoom', label: { ko: '공정', en: 'Process' } },
    { key: 'drillStgroup', label: { ko: 'StGroup', en: 'StGroup' } },
    { key: 'drillEquipment', label: { ko: '설비', en: 'Equipment' } },
  ] },
};

/** Inline mirror for the second endpoint owner registered by analyticsMock (#115). */
const executionMenu: MenuMeta = {
  id: 'execution-detail',
  group: groupId('analytics'),
  label: { ko: '실행 상세', en: 'Execution detail' },
  description: { ko: '', en: '' },
  path: '/analytics/executions/:equipmentId',
  permission: menuPermission('analytics:view'),
  requiresScope: true,
  context: {
    ...none,
    time: 'reference', roomNames: 'reference', line: 'unsupported', prcGroup: 'unsupported', condition: 'reference', selection: 'reference',
    lot: 'reference', ppid: 'reference', recipe: 'reference', metric: 'reference',
  },
  pageType: 'analysis',
  features: { export: false, savedView: false, annotate: false, compare: false },
  pageKeys: ['entityType', 'anchor', 'returnTo'],
};

/** Inline mirror for the third endpoint owner registered by analyticsMock (#127). */
const cycleMenu: MenuMeta = {
  query: { mode: 'apply', required: { context: ['time', 'roomNames'] } },
  id: 'cycle-time',
  group: groupId('analytics'),
  label: { ko: '사이클타임 상세', en: 'Cycle time detail' },
  description: { ko: '', en: '' },
  path: '/analytics/cycle-time',
  permission: menuPermission('analytics:view'),
  requiresScope: true,
  context: { ...none, time: 'apply', roomNames: 'apply', line: 'apply', prcGroup: 'apply', condition: 'apply', selection: 'apply', lot: 'apply', ppid: 'apply', recipe: 'apply', metric: 'apply' },
  pageType: 'analysis',
  features: { export: true, savedView: false, annotate: true, compare: true },
  pageKeys: ['granularity', 'percentile', 'sort', 'page', 'bucket', 'bin'],
};

const chartCatalogMenu: MenuMeta = {
  id: 'chart-catalog', group: groupId('analytics'), label: { ko: '차트 카탈로그', en: 'Chart catalog' },
  description: { ko: '차트 종류별 동작과 지원 조건을 확인합니다.', en: 'Explore chart interactions and support conditions.' },
  path: '/analytics/chart-catalog', permission: menuPermission('analytics:view'), requiresScope: true, pageType: 'analysis',
  context: { ...none, time: 'apply' }, features: { export: true, savedView: false, annotate: true, compare: true }, pageKeys: ['kind'],
};
const registry = { menus: [productivityMenu, executionMenu, cycleMenu, chartCatalogMenu] };
const adapter = createMockAdapter({ endpoints: analyticsMock, registry });

const FROM = '2026-09-25T09:00:00';
const TO = '2026-09-26T09:00:00';
/** All applied keys, like projectContext sends: scope, period, and the current filters. */
const context = {
  scopeId: 'MEM', from: FROM, to: TO, roomNames: ['PHOTO'],
  condition: null, membershipBasis: null, selection: null, ppid: null, recipeIds: null,
};

const previousRole = getRole();
beforeEach(() => { setRole('engineer'); });
afterEach(() => { setRole(previousRole); });

describe('productivity-overview endpoint registration', () => {
  it('registers the analytics endpoint list without error', () => {
    expect(() => createMockAdapter({ endpoints: analyticsMock, registry })).not.toThrow();
    expect(analyticsMock.map((endpoint: AnyMockEndpoint) => endpoint.spec.id)).toEqual([
      'analytics.productivity.kpis',
      'analytics.productivity.trend',
      'analytics.productivity.breakdown',
      'analytics.productivity.drill',
      'analytics.productivity.attention',
      'analytics.execution.occurrence',
      'analytics.cycle.kpi',
      'analytics.cycle.trend',
      'analytics.cycle.dist',
      'analytics.cycle.slow',
      'analytics.cycle.export',
      'analytics.chartCatalog',
    ]);
  });
});

describe('productivity-overview endpoint smoke', () => {
  it.each([
    {
      name: 'kpis',
      spec: kpisEndpoint,
      params: {},
      /** Pinned against the spec AND the response so dropping a kind from the declaration fails here. */
      kinds: ['collection', 'processing_delay', 'coverage', 'time_domain'],
      metricVersion: `occupancy v${METRIC_VERSIONS.occupancy} · dwell v${METRIC_VERSIONS.dwell} · cycleTime v${METRIC_VERSIONS.cycleTime} · throughput v${METRIC_VERSIONS.throughput}`,
      hasData: (result: ApiResponse<unknown>) => {
        const data = result.data as KpisData;
        expect(data.current.equipmentCount).toBeGreaterThan(0);
        expect(data.current.knownBuckets).toBeGreaterThan(0);
        expect(data.previous).not.toBeNull();
      },
    },
    {
      name: 'trend',
      spec: trendEndpoint,
      params: { kpi: 'throughput', granularity: 'hour' },
      kinds: ['collection', 'processing_delay', 'coverage'],
      metricVersion: METRIC_VERSIONS.throughput,
      hasData: (result: ApiResponse<unknown>) => {
        const data = result.data as TrendData;
        expect(data.current.length).toBeGreaterThan(0);
        expect(data.previous.length).toBeGreaterThan(0);
      },
    },
    {
      name: 'breakdown',
      spec: breakdownEndpoint,
      params: { axis: 'room' },
      kinds: ['collection', 'processing_delay', 'coverage'],
      metricVersion: METRIC_VERSIONS.occupancy,
      hasData: (result: ApiResponse<unknown>) => {
        expect((result.data as BreakdownRow[]).length).toBeGreaterThan(0);
      },
    },
    {
      name: 'attention',
      spec: attentionEndpoint,
      params: {},
      kinds: ['collection', 'processing_delay', 'coverage'],
      metricVersion: `dwell v${METRIC_VERSIONS.dwell} · cycleTime v${METRIC_VERSIONS.cycleTime}`,
      hasData: (result: ApiResponse<unknown>) => {
        expect((result.data as AttentionRow[]).length).toBeGreaterThan(0);
      },
    },
  ])('$name returns ok with the pinned kinds and metricVersion', async ({ spec, params, kinds, metricVersion, hasData }) => {
    const result = await adapter.menuQuery({ endpoint: spec.id, context, params });
    expect(result.outcome).toBe('ok');
    expect(result.assessments.map(({ kind }) => kind)).toEqual(kinds);
    expect(spec.kinds).toEqual(kinds);
    expect(result.trust?.metricVersion).toBe(metricVersion);
    expect(result.correlationId).toMatch(/^corr-/);
    hasData(result);
  });

  it('rejects a period wider than the declared maxHours as too_large', async () => {
    // 2026-06-01T00:00:00 → 2026-09-26T09:00:00 is 2817h > 2160h (MAX_QUERY_HOURS in endpoints.ts).
    const wide = { ...context, from: '2026-06-01T00:00:00', to: '2026-09-26T09:00:00' };
    const result = await adapter.menuQuery({ endpoint: kpisEndpoint.id, context: wide, params: {} });
    expect(result.outcome).toBe('too_large');
  });

  it('drills only through equipment already in the filtered list', async () => {
    const rooms = await adapter.menuQuery({ endpoint: drillEndpoint.id, context, params: { level: 'stgroup', room: 'PHOTO', stgroup: '' } });
    expect(rooms.outcome).toBe('ok');
    const roomData = rooms.data as DrillData;
    expect(roomData.roomFound).toBe(true);
    expect(roomData.equipment).toEqual([]);
    expect(roomData.stgroups.length).toBeGreaterThan(0);
    expect(roomData.kpi.equipmentCount).toBeGreaterThan(0);
    const stgroup = roomData.stgroups[0].stgroup;
    const tools = await adapter.menuQuery({ endpoint: drillEndpoint.id, context, params: { level: 'equipment', room: 'PHOTO', stgroup } });
    expect(tools.outcome).toBe('ok');
    const toolData = tools.data as DrillData;
    expect(toolData.stgroupFound).toBe(true);
    expect(toolData.stgroups).toEqual([]);
    expect(toolData.equipment.length).toBeGreaterThan(0);
    // Site membership comes from the inventory, not the ID's shape: PHOTO0199 is in the PHOTO room but belongs to Foundry.
    const inScope = new Set(EQUIPMENT.filter(row => row.site === context.scopeId && row.room === 'PHOTO').map(row => row.equipmentId));
    for (const row of toolData.equipment) expect(inScope.has(row.equipmentId)).toBe(true);
    expect(toolData.equipment.reduce((sum, row) => sum + row.jobs, 0)).toBe(roomData.stgroups[0].jobs);

    const missingRoom = await adapter.menuQuery({ endpoint: drillEndpoint.id, context, params: { level: 'stgroup', room: 'ETCH', stgroup: '' } });
    expect(missingRoom.outcome).toBe('ok');
    const missingRoomData = missingRoom.data as DrillData;
    expect(missingRoomData.roomFound).toBe(false);
    expect(missingRoomData.stgroups).toEqual([]);
    expect(missingRoomData.equipment).toEqual([]);

    const missingGroup = await adapter.menuQuery({ endpoint: drillEndpoint.id, context, params: { level: 'equipment', room: 'PHOTO', stgroup: 'NO-SUCH' } });
    expect(missingGroup.outcome).toBe('ok');
    const missingGroupData = missingGroup.data as DrillData;
    expect(missingGroupData.roomFound).toBe(true);
    expect(missingGroupData.stgroupFound).toBe(false);
    expect(missingGroupData.equipment).toEqual([]);

    const badLevel = await adapter.menuQuery({ endpoint: drillEndpoint.id, context, params: { level: 'room', room: 'PHOTO', stgroup: '' } });
    expect(badLevel.outcome).toBe('error');
  });

  it('resolves the trend metricVersion from the requested kpi', async () => {
    for (const [kpi, version] of [['cycleTime', '4'], ['occupancy', '3']] as const) {
      const result = await adapter.menuQuery({ endpoint: trendEndpoint.id, context, params: { kpi, granularity: 'hour' } });
      expect(result.outcome).toBe('ok');
      expect(result.trust?.metricVersion).toBe(version);
    }
  });
});

describe('productivity-overview maintenance-hour equipment denominators', () => {
  const from = '2026-09-25T02:00:00';
  const to = '2026-09-25T03:00:00';
  const equipment = EQUIPMENT.filter(row => row.site === 'MEM' && ['PHOTO', 'ETCH', 'CVD'].includes(row.room));
  const activeIds = new Set(jobsInPeriod(equipment, from, to).map(job => job.equipmentId));
  const idle = equipment.filter(row => !activeIds.has(row.equipmentId));
  // Keep idle members beside an active member to exercise the StGroup drill denominator.
  const active = equipment.find(row => activeIds.has(row.equipmentId) && idle.some(other => other.stgroup === row.stgroup));
  const selections = ['mixed', 'all-idle'] as const;
  const selectedEquipment = (selection: typeof selections[number]) => {
    expect(active).toBeDefined();
    expect(idle.length).toBeGreaterThan(0);
    return selection === 'mixed' ? [active!, ...idle] : idle;
  };

  it.each(selections.flatMap(selection => (['room', 'stgroup'] as const).map(axis => ({ selection, axis }))))(
    '$selection selection keeps $axis groups and KPI equipment-axis denominators', async ({ selection, axis }) => {
      const selected = selectedEquipment(selection);
      const query = { ...context, from, to, roomNames: ['PHOTO', 'ETCH', 'CVD'], selection: selected.map(row => row.equipmentId) };
      const kpis = await adapter.menuQuery({ endpoint: kpisEndpoint.id, context: query, params: {} });
      const breakdown = await adapter.menuQuery({ endpoint: breakdownEndpoint.id, context: query, params: { axis } });
      expect(kpis.outcome).toBe('ok');
      expect(breakdown.outcome).toBe('ok');
      const kpi = (kpis.data as KpisData).current;
      const rows = breakdown.data as BreakdownRow[];
      expect(kpi.equipmentCount).toBe(selected.length);
      expect(kpi.occupancy?.den).toBe(selected.length);
      expect(kpi.throughput.jobs > 0).toBe(selection === 'mixed');
      expect(rows.map(row => row.key)).toEqual([...new Set(selected.map(row => row[axis]))].sort());
      expect(rows.reduce((sum, row) => sum + row.equipmentCount, 0)).toBe(kpi.equipmentCount);
      expect(rows.reduce((sum, row) => sum + row.observableHours, 0)).toBe(kpi.occupancy?.den);
      expect(rows.reduce((sum, row) => sum + row.jobs, 0)).toBe(kpi.throughput.jobs);
      expect(rows.reduce((sum, row) => sum + row.occupiedHours, 0)).toBeCloseTo(kpi.occupancy!.num);
      for (const row of rows) {
        const members = selected.filter(item => item[axis] === row.key);
        expect(row.equipmentCount).toBe(members.length);
        expect(row.observableHours).toBe(members.length);
        if (members.every(item => !activeIds.has(item.equipmentId))) {
          expect(row.jobs).toBe(0);
          expect(row.occupiedHours).toBe(0);
        }
      }
    },
  );

  it.each(selections)('%s selection drill occupancy agrees with the corresponding KPI', async selection => {
    const selected = selectedEquipment(selection);
    const query = { ...context, from, to, roomNames: ['PHOTO', 'ETCH', 'CVD'], selection: selected.map(row => row.equipmentId) };
    for (const room of new Set(selected.map(row => row.room))) {
      const drill = await adapter.menuQuery({ endpoint: drillEndpoint.id, context: query, params: { level: 'stgroup', room, stgroup: '' } });
      expect(drill.outcome).toBe('ok');
      const data = drill.data as DrillData;
      expect(data.roomFound).toBe(true);
      expect(data.stgroups.map(row => row.stgroup)).toEqual([...new Set(selected.filter(row => row.room === room).map(row => row.stgroup))].sort());
      for (const row of data.stgroups) {
        const members = selected.filter(item => item.room === room && item.stgroup === row.stgroup);
        const kpis = await adapter.menuQuery({ endpoint: kpisEndpoint.id, context: { ...query, selection: members.map(item => item.equipmentId) }, params: {} });
        expect(kpis.outcome).toBe('ok');
        const kpi = (kpis.data as KpisData).current;
        expect(row.equipmentCount).toBe(kpi.equipmentCount);
        expect(row.jobs).toBe(kpi.throughput.jobs);
        expect(row.occupancyPct).toBeCloseTo(kpi.occupancy!.pct);
      }
    }
  });
});

describe('productivity-overview applies PPID·Recipe to the job population', () => {
  it.each([
    ['recipe', { recipeIds: ['RCP-A'] }],
    ['ppid', { ppid: 'PPID-100' }],
  ])('%s filter narrows KPI job-derived values, not equipment counts', async (_name, applied) => {
    const base = await adapter.menuQuery({ endpoint: kpisEndpoint.id, context, params: {} });
    const filtered = await adapter.menuQuery({ endpoint: kpisEndpoint.id, context: { ...context, ...applied }, params: {} });
    expect(base.outcome).toBe('ok');
    expect(filtered.outcome).toBe('ok');
    const b = (base.data as KpisData).current;
    const f = (filtered.data as KpisData).current;
    expect(f.throughput.jobs).toBeLessThan(b.throughput.jobs);
    expect(f.cycle.jobs).toBeLessThan(b.cycle.jobs);
    expect(f.equipmentCount).toBe(b.equipmentCount);
    expect(f.knownBuckets).toBe(b.knownBuckets);
    // The previous-period comparison is filtered too, like the current period.
    const bp = (base.data as KpisData).previous;
    const fp = (filtered.data as KpisData).previous;
    expect(fp?.throughput.jobs ?? 0).toBeLessThan(bp?.throughput.jobs ?? Number.POSITIVE_INFINITY);
  });

  it('a recipe filter shrinks the trend bucket job counts', async () => {
    const params = { kpi: 'throughput', granularity: 'hour' };
    const base = await adapter.menuQuery({ endpoint: trendEndpoint.id, context, params });
    const filtered = await adapter.menuQuery({ endpoint: trendEndpoint.id, context: { ...context, recipeIds: ['RCP-A'] }, params });
    expect(base.outcome).toBe('ok');
    expect(filtered.outcome).toBe('ok');
    const filteredJobs = (filtered.data as TrendData).current.reduce((total, bucket) => total + (bucket.jobs ?? 0), 0);
    const baseJobs = (base.data as TrendData).current.reduce((total, bucket) => total + (bucket.jobs ?? 0), 0);
    expect(filteredJobs).toBeLessThan(baseJobs);
    expect((filtered.data as TrendData).equipmentCount).toBe((base.data as TrendData).equipmentCount);
  });

  it('keeps the nonempty all-unknown trend data on the real empty response', async () => {
    const response = await adapter.menuQuery({
      endpoint: trendEndpoint.id,
      context: { ...context, from: '2026-09-26T09:00:00', to: '2026-09-26T12:00:00' },
      params: { kpi: 'throughput', granularity: 'hour' },
    });
    expect(response.outcome).toBe('empty');
    const data = response.data as TrendData;
    expect(data.equipmentCount).toBeGreaterThan(0);
    expect(data.current.length).toBeGreaterThan(0);
    expect(data.current.every(bucket => !bucket.known && bucket.jobs === null)).toBe(true);
  });

  it('breakdown and attention rows follow the ppid filter', async () => {
    const applied = { ppid: 'PPID-100' };
    const baseRows = await adapter.menuQuery({ endpoint: breakdownEndpoint.id, context, params: { axis: 'stgroup' } });
    const filteredRows = await adapter.menuQuery({ endpoint: breakdownEndpoint.id, context: { ...context, ...applied }, params: { axis: 'stgroup' } });
    expect(baseRows.outcome).toBe('ok');
    expect(filteredRows.outcome).toBe('ok');
    expect((filteredRows.data as BreakdownRow[]).reduce((total, row) => total + row.jobs, 0))
      .toBeLessThan((baseRows.data as BreakdownRow[]).reduce((total, row) => total + row.jobs, 0));

    const baseAttention = await adapter.menuQuery({ endpoint: attentionEndpoint.id, context, params: {} });
    const filteredAttention = await adapter.menuQuery({ endpoint: attentionEndpoint.id, context: { ...context, ...applied }, params: {} });
    expect(baseAttention.outcome).toBe('ok');
    expect(filteredAttention.outcome).toBe('ok');
    expect((filteredAttention.data as AttentionRow[]).reduce((total, row) => total + row.jobs, 0))
      .toBeLessThan((baseAttention.data as AttentionRow[]).reduce((total, row) => total + row.jobs, 0));
  });

  it('a Lot value never reaches the reads: lot is not an applied key', async () => {
    const response = await adapter.menuQuery({ endpoint: kpisEndpoint.id, context: { ...context, lotIds: ['LOT-20260925-MEM-PHOTO-09-1'] }, params: {} });
    expect(response.outcome).toBe('error');
  });
});

describe('Trust.sourceLogicVersions fixture (parser logic cutover)', () => {
  const cutover = LOGIC_CUTOVER;
  const before = shift(cutover, -6);
  const after = shift(cutover, 6);
  /** The cycle menu applies more context keys than the overview; the engine rejects a request that omits them. */
  const cycleContext = { lineNames: null, prcGroups: null, lotIds: null, metricId: null, metricVersion: null };
  const slowPageParams = { tail: 'all', granularity: 'hour', bucket: null, bin: null, page: 0, pageSize: 10, sorting: [] };
  const versionsOf = async (endpoint: string, from: string, to: string) => {
    const extra = endpoint === cycleKpiEndpoint.id || endpoint === cycleSlowPageEndpoint.id ? cycleContext : {};
    const params = endpoint === cycleSlowPageEndpoint.id ? slowPageParams : {};
    const response = await adapter.menuQuery({ endpoint, context: { ...context, ...extra, from, to }, params });
    expect(response.outcome).toBe('ok');
    return response.trust?.sourceLogicVersions;
  };

  it.each([
    ['productivity overview', kpisEndpoint.id],
    ['cycle KPI', cycleKpiEndpoint.id],
    ['cycle slow-execution table', cycleSlowPageEndpoint.id],
  ])('%s: before / after / spanning the cutover, with boundary instants', async (_name, endpoint) => {
    expect(await versionsOf(endpoint, before, after)).toEqual(['v1.2', 'v1.3']);
    expect(await versionsOf(endpoint, shift(cutover, -3), cutover)).toEqual(['v1.2']); // to === cutover: before
    expect(await versionsOf(endpoint, cutover, shift(cutover, 3))).toEqual(['v1.3']); // from === cutover: after
    expect(await versionsOf(endpoint, shift(cutover, -24), shift(cutover, -12))).toEqual(['v1.2']);
    expect(await versionsOf(endpoint, shift(cutover, 12), shift(cutover, 24))).toEqual(['v1.3']);
  });

  it('is undefined without a period', () => {
    expect(sourceLogicVersionsFor({ from: null, to: null })).toBeUndefined();
    expect(sourceLogicVersionsFor({ from: before, to: null })).toBeUndefined();
  });

  it('other endpoints carry no field', async () => {
    const response = await adapter.menuQuery({ endpoint: trendEndpoint.id, context: { ...context, from: before, to: after }, params: { kpi: 'occupancy', granularity: 'hour' } });
    expect(response.outcome).toBe('ok');
    expect(response.trust).not.toBeNull();
    expect(response.trust).not.toHaveProperty('sourceLogicVersions');
  });

  it('an empty slow-execution page carries no field', async () => {
    setScenario('empty');
    try {
      const response = await adapter.menuQuery({ endpoint: cycleSlowPageEndpoint.id, context: { ...context, ...cycleContext, from: before, to: after }, params: slowPageParams });
      expect(response.outcome).toBe('empty');
      expect(response.trust).not.toHaveProperty('sourceLogicVersions');
    } finally {
      setScenario('normal');
    }
  });

  it('an empty (0-row) answer carries no field', async () => {
    setScenario('empty');
    try {
      const response = await adapter.menuQuery({ endpoint: kpisEndpoint.id, context: { ...context, from: before, to: after }, params: {} });
      expect(response.outcome).toBe('empty');
      expect(response.trust).not.toHaveProperty('sourceLogicVersions');
    } finally {
      setScenario('normal');
    }
  });
});
