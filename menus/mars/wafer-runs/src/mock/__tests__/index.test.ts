import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NO_FEATURES, contextCapabilities, groupId, type ApiResponse, type MenuMeta } from '@ap/contracts';
import { EQUIPMENT, createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { equipmentRows, moduleRows, waferRunsActionsMock, waferRunsMock, waferRunsWriteSamples } from '../index';
import { PERMISSION, WAFER_RUNS_CONTEXT, WAFER_RUNS_MAX_ROWS, type EquipmentRuns, type ModuleRuns } from '../../endpoints';

/**
 * Minimal inline MenuMeta mirroring the 'wafer-run-count' manifest in '../index.ts'
 * (permission, requiresScope, context). Importing '../index' from 'src/mock/**' is lint-banned,
 * so this test restates the registration-relevant fields the adapter validates against.
 * manifest('../index.ts')를 바꾸면 여기도 같이 바꾼다.
 */
const menu: MenuMeta = {
  id: 'wafer-run-count',
  group: groupId('waferRuns'),
  label: { ko: 'Wafer 실행 건수 (견본)', en: 'Wafer run count (sample)' },
  description: { ko: '', en: '' },
  path: '/mars/wafer-run-count',
  permission: PERMISSION,
  requiresScope: true,
  context: contextCapabilities(WAFER_RUNS_CONTEXT),
  pageType: 'analysis',
  query: { mode: 'apply', required: { context: ['time'] } },
  features: NO_FEATURES,
  pageKeys: ['drillEquipment'],
};

/** Exactly the applied keys (WAFER_RUNS_CONTEXT); null = no constraint. */
const APPLIED = { roomNames: null, lineNames: null, prcGroups: null, condition: null, membershipBasis: null, selection: null };
const DAY = { ...APPLIED, scopeId: 'MEM', from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00' };
const TWO_DAYS = { ...APPLIED, scopeId: 'MEM', from: '2026-09-24T09:00:00', to: '2026-09-26T09:00:00' };
const MEM_IDS = EQUIPMENT.filter(item => item.site === 'MEM').map(item => item.equipmentId);

const adapter = createMockAdapter({ endpoints: [...waferRunsMock], registry: { menus: [menu] } });
const previousRole = getRole();
beforeEach(() => { setRole('engineer'); });
afterEach(() => { setRole(previousRole); });

async function query<T>(endpoint: string, params: Record<string, unknown>, context: Record<string, unknown>): Promise<ApiResponse<T>> {
  return adapter.menuQuery({ endpoint, context, params }) as Promise<ApiResponse<T>>;
}
async function data<T>(endpoint: string, params: Record<string, unknown>, context: Record<string, unknown> = DAY): Promise<T> {
  const response = await query<T>(endpoint, params, context);
  expect(response.outcome, JSON.stringify(response).slice(0, 400)).toBe('ok');
  return response.data as T;
}
const equipment = (context: Record<string, unknown> = DAY) => data<EquipmentRuns>('waferRuns.equipment', {}, context);
const modules = (id: string, context: Record<string, unknown> = DAY) => data<ModuleRuns>('waferRuns.modules', { drillEquipment: id }, context);

describe('waferRuns mock', () => {
  it('rows are the resolved master equipment of the applied Scope, once each, in master order (D11)', async () => {
    const ids = (await equipment()).rows.map(row => row.equipmentId);
    expect(ids.length).toBeGreaterThan(20);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(MEM_IDS.filter(id => ids.includes(id)));
  });

  it('keeps an equipment\'s count when the population is narrowed (the hierarchy comes from the response)', async () => {
    const all = await equipment();
    const narrowed = await equipment({ ...DAY, roomNames: ['ETCH'] });
    const etch = EQUIPMENT.filter(item => item.site === 'MEM' && item.room === 'ETCH').map(item => item.equipmentId);
    expect(narrowed.rows.map(row => row.equipmentId)).toEqual(etch);
    // ETCH is not first in master order, so a position-based seed would change these counts.
    for (const row of narrowed.rows) expect(row.runs).toBe(all.rows.find(candidate => candidate.equipmentId === row.equipmentId)!.runs);
  });

  it('is deterministic and scales with the period length', async () => {
    expect(await equipment()).toEqual(await equipment());
    const day = await equipment();
    const twoDays = await equipment(TWO_DAYS);
    const measured = day.rows.find(row => row.runs !== null)!;
    expect(Math.abs(twoDays.rows.find(row => row.equipmentId === measured.equipmentId)!.runs! - measured.runs! * 2)).toBeLessThanOrEqual(6);
  });

  it('stays inside the recorded ranges: 200–1,500 runs a day, about 5% unmeasured as null, never 0 (Q5, D10)', async () => {
    const rows = (await equipment()).rows;
    const measured = rows.filter(row => row.runs !== null);
    for (const row of measured) {
      expect(row.runs!).toBeGreaterThanOrEqual(200);
      expect(row.runs!).toBeLessThanOrEqual(1500 + 3);
    }
    const unmeasured = rows.filter(row => row.runs === null);
    expect(unmeasured.length).toBeGreaterThan(0);
    expect(unmeasured.length).toBeLessThan(rows.length * 0.2);
    expect(rows.some(row => row.runs === 0)).toBe(false);
  });

  it('equipment count is the sum of its Module counts, shares add to 100 and the top Module holds 25–40% (Q5)', async () => {
    const ids = EQUIPMENT.map(item => item.equipmentId);
    const rows = ids.map(id => ({ equipmentId: id, runs: equipmentRows([id], 24)[0]!.runs })).filter(row => row.runs !== null);
    expect(rows.length).toBeGreaterThan(ids.length * 0.8);
    for (const row of rows) {
      const detail = moduleRows(row.equipmentId, 24);
      expect(detail.length).toBeGreaterThanOrEqual(3);
      expect(detail.length).toBeLessThanOrEqual(6);
      expect(detail.reduce((sum, module) => sum + module.runs!, 0)).toBe(row.runs);
      expect(detail.reduce((sum, module) => sum + module.share!, 0)).toBeCloseTo(100, 0);
      const shares = detail.map(module => module.share!);
      expect(shares[0]).toBe(Math.max(...shares));
      expect(shares[0]).toBeGreaterThanOrEqual(25);
      expect(shares[0]).toBeLessThanOrEqual(40.5);
    }
    // The served endpoint answers the same rows as the pure function.
    const served = (await equipment()).rows.find(row => row.runs !== null)!;
    expect((await modules(served.equipmentId)).rows).toEqual(moduleRows(served.equipmentId, 24));
  });

  it('an unmeasured equipment has unmeasured Modules, not zeros (D10)', async () => {
    const unmeasured = (await equipment()).rows.find(row => row.runs === null)!;
    const detail = await modules(unmeasured.equipmentId);
    expect(detail.found).toBe(true);
    expect(detail.rows.length).toBeGreaterThan(0);
    expect(detail.rows.every(module => module.runs === null && module.share === null)).toBe(true);
  });

  it('drills one equipment despite a time-domain gap in the wider PHOTO population', async () => {
    const context = { ...DAY, from: '2026-09-19T09:00:00', roomNames: ['PHOTO'] };
    // The synthetic PHOTO population includes two equipment with late assertions.
    const target = EQUIPMENT.filter(item => item.site === 'MEM' && item.room === 'PHOTO')
      .map(item => item.equipmentId).sort()[2]!;
    expect(await query('waferRuns.equipment', {}, context)).toMatchObject({
      outcome: 'error', message: 'time_domain_unverified',
    });
    expect(await modules(target, context)).toMatchObject({ equipmentId: target, found: true });
  });

  it('reports measured coverage at the returned depth with synthetic provenance', async () => {
    const overview = await query<EquipmentRuns>('waferRuns.equipment', {}, DAY);
    const rows = overview.data!.rows;
    const measured = rows.filter(row => row.runs !== null);
    expect(overview.trust?.coverage).toBe(measured.length / rows.length);
    const unmeasured = rows.find(row => row.runs === null)!;
    const drill = await query<ModuleRuns>('waferRuns.modules', { drillEquipment: unmeasured.equipmentId }, DAY);
    expect(drill.trust).toMatchObject({ coverage: 0, dataThrough: null, provisional: false, source: 'synthetic.wafer_runs' });
    expect(drill.assessments).toEqual([
      { kind: 'collection', state: 'unknown', reason: 'source_unavailable' },
      { kind: 'coverage', state: 'unknown', reason: 'source_unavailable' },
    ]);
    const measuredDrill = await query<ModuleRuns>('waferRuns.modules', { drillEquipment: measured[0]!.equipmentId }, DAY);
    expect(measuredDrill.trust?.coverage).toBe(1);
    const outside = await query<ModuleRuns>('waferRuns.modules', { drillEquipment: 'FIXTURE00' }, DAY);
    expect(outside.trust?.coverage).toBeNull();
  });

  it('preserves one rounded run at both depths over a two-minute period', async () => {
    const id = 'PHOTO0103'; // Synthetic mock world fixture: 670 runs per day.
    const context = { ...DAY, to: '2026-09-25T09:02:00', roomNames: ['PHOTO'] };
    const rollup = await equipment(context);
    expect(rollup.rows.find(row => row.equipmentId === id)?.runs).toBe(1);
    const detail = await modules(id, context);
    expect(detail.rows.map(row => row.runs)).toEqual([1, 0, 0, 0, 0]);
    expect(detail.rows.map(row => row.share)).toEqual([100, 0, 0, 0, 0]);
  });

  it('keeps measured zero counts and leaves shares undefined at a zero total', () => {
    const rows = moduleRows('PHOTO0103', 1 / 60 / 60);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every(row => row.runs === 0 && row.share === null)).toBe(true);
  });

  it('gives the extra run to the earlier Module when quotas have equal remainders', () => {
    // This synthetic ID produces 90 runs over 135 minutes, with PM1 and PM3 tied for the last spare run.
    expect(moduleRows('FIXTURE13', 135 / 60).map(row => row.runs)).toEqual([32, 23, 19, 16]);
  });

  it('answers found: false for an equipment outside the applied population (P2)', async () => {
    const outside = EQUIPMENT.find(item => item.site === 'MEM' && item.room !== 'PHOTO')!.equipmentId;
    expect(await modules(outside, { ...DAY, roomNames: ['PHOTO'] })).toEqual({ equipmentId: outside, found: false, rows: [] });
  });

  it('refuses more than 64 equipment as too_large (D4)', () => {
    const ids = Array.from({ length: WAFER_RUNS_MAX_ROWS.equipment + 1 }, (_, i) => `EQ${i}`);
    expect(() => equipmentRows(ids.slice(0, -1), 24)).not.toThrow();
    expect(() => equipmentRows(ids, 24)).toThrow(expect.objectContaining({ outcome: 'too_large' }));
  });

  it('gives every mock action a write sample keyed by its full id', () => {
    expect(waferRunsActionsMock.filter(action => !(action.spec.id in waferRunsWriteSamples)).map(action => action.spec.id)).toEqual([]);
    expect(Object.keys(waferRunsWriteSamples).filter(id => !waferRunsActionsMock.some(action => action.spec.id === id))).toEqual([]);
  });
});
