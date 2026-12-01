import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NO_FEATURES, contextCapabilities, emptyGlobal, parseDateTime, type MenuMeta, groupId, menuPermission } from '@ap/contracts';
import { createMockAdapter, EQUIPMENT, getRole, setRole } from '@ap/mock-server';
import { clasMock, operationTimeMock } from './index';
import { operationTimeEndpoint, type OperationTimeData } from '../endpoints';

/**
 * Minimal inline MenuMeta mirroring the 'operation-time' manifest in '../index.ts'
 * (permission, requiresScope, context). Importing '../index' from 'src/mock/**' is lint-banned,
 * so this test restates the registration-relevant fields the adapter validates against.
 * manifest('../index.ts')를 바꾸면 여기도 같이 바꾼다.
 */
const none = contextCapabilities();
const menu: MenuMeta = {
  id: 'operation-time', group: groupId('clas'),
  label: { ko: 'CLAS', en: 'CLAS' }, description: { ko: '', en: '' },
  path: '/clas/operation-time', permission: menuPermission('analytics:view'), requiresScope: true,
  context: { ...none, time: 'apply', roomNames: 'apply' }, pageType: 'analysis',
  features: NO_FEATURES, pageKeys: ['eqp'],
};
const adapter = createMockAdapter({ endpoints: [...clasMock], registry: { menus: [menu] } });
const context = { scopeId: 'MEM', from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00', roomNames: ['PHOTO', 'ETCH'] };

const previousRole = getRole();
beforeEach(() => { setRole('engineer'); });
afterEach(() => { setRole(previousRole); });

describe('clas operation time mock', () => {
  it.each(['null period', 'empty Scope', 'zero duration'] as const)('returns empty data for %s', reason => {
    const data = operationTimeMock.handle({
      context: { ...emptyGlobal, ...context, ...(reason === 'null period' ? { from: null, to: null } : reason === 'zero duration' ? { to: context.from } : {}) },
      equipment: reason === 'empty Scope' ? [] : EQUIPMENT.slice(0, 6), params: { eqp: '' }, actor: 'engineer',
    });
    expect(operationTimeMock.isEmpty?.(data)).toBe(true);
    expect(data).toEqual({ ranking: [], equipmentId: null, missingEquipment: null, lanes: [] });
  });

  it('ranks Scope equipment by operation time and shows the top one when none is chosen', async () => {
    const response = await adapter.menuQuery({ endpoint: operationTimeEndpoint.id, params: { eqp: '' }, context });
    expect(response.outcome).toBe('ok');
    const data = response.data as OperationTimeData;
    expect(data.ranking.length).toBeGreaterThan(0);
    expect(data.ranking.length).toBeLessThanOrEqual(30);
    // Site membership comes from the inventory the adapter resolved, not from the ID's shape: PHOTO0199 is Foundry equipment.
    const inScope = new Set(EQUIPMENT.filter(row => row.site === context.scopeId && context.roomNames.includes(row.room)).map(row => row.equipmentId));
    for (const row of data.ranking) expect(inScope.has(row.equipmentId)).toBe(true);
    expect(data.ranking.map(row => row.minutes)).toEqual([...data.ranking.map(row => row.minutes)].sort((a, b) => b - a));
    expect(data.equipmentId).toBe(data.ranking[0].equipmentId);
    expect(data.lanes.map(lane => lane.id)).toEqual(['LL1', 'TM', 'CH1', 'CH2', 'CH3', 'LL2']);
  });

  it('returns the shown equipment\'s own row when it ranks below the 30-row cap, and only then (#2187)', () => {
    const handle = (eqp: string) => operationTimeMock.handle({ context: { ...emptyGlobal, ...context }, equipment: EQUIPMENT, params: { eqp }, actor: 'engineer' });
    const all = handle('');
    expect(EQUIPMENT.length).toBeGreaterThan(30);
    expect(all.equipmentRow).toBeUndefined();
    const ranked = new Set(all.ranking.map(row => row.equipmentId));
    const below = EQUIPMENT.find(row => !ranked.has(row.equipmentId))!;
    const data = handle(below.equipmentId);
    expect(data.equipmentId).toBe(below.equipmentId);
    expect(data.ranking).toEqual(all.ranking);
    expect(data.equipmentRow).toMatchObject({ equipmentId: below.equipmentId, room: below.room });
    expect(data.equipmentRow!.minutes).toBeLessThanOrEqual(all.ranking.at(-1)!.minutes);
    expect(handle(all.ranking[5].equipmentId).equipmentRow).toBeUndefined();
  });

  it('keeps segments inside the requested period', () => {
    const data = operationTimeMock.handle({ context: { ...emptyGlobal, ...context }, equipment: EQUIPMENT.slice(0, 6), params: { eqp: '' }, actor: 'engineer' });
    const from = parseDateTime(context.from, 'from').getTime();
    const to = parseDateTime(context.to, 'to').getTime();
    for (const segment of data.lanes.flatMap(lane => lane.segments)) {
      expect(segment.start).toBeGreaterThanOrEqual(from);
      expect(segment.end).toBeGreaterThan(segment.start);
      expect(segment.end).toBeLessThanOrEqual(to);
    }
  });

  it('narrows rankings and lanes to the received whole-day interval', async () => {
    const applied = { ...context, from: '2026-09-24T00:00:00', to: '2026-09-26T00:00:00' };
    const from = '2026-09-25T00:00:00';
    const to = applied.to;
    const response = await adapter.menuQuery({ endpoint: operationTimeEndpoint.id, params: { eqp: '', days: `${from}/${to}` }, context: applied });
    const oneDay = await adapter.menuQuery({ endpoint: operationTimeEndpoint.id, params: { eqp: '' }, context: { ...applied, from } });
    expect(response.outcome).toBe('ok');
    expect(response.data).toEqual(oneDay.data);
  });

  it.each([
    '2026-09-23T00:00:00/2026-09-26T00:00:00',
    '2026-09-25T00:00:00/2026-09-27T00:00:00',
    '2026-09-31T00:00:00/2026-10-01T00:00:00',
    '2026-09-25T01:00:00/2026-09-26T00:00:00',
  ])('keeps the applied window for an invalid or out-of-period request interval (%s)', async days => {
    const applied = { ...context, from: '2026-09-24T00:00:00', to: '2026-09-26T00:00:00' };
    const response = await adapter.menuQuery({ endpoint: operationTimeEndpoint.id, params: { eqp: '', days }, context: applied });
    const full = await adapter.menuQuery({ endpoint: operationTimeEndpoint.id, params: { eqp: '' }, context: applied });
    expect(response.outcome).toBe('ok');
    expect(response.data).toEqual(full.data);
  });

  it('shows the chosen equipment only when it is in Scope', () => {
    const equipment = EQUIPMENT.slice(0, 6);
    const pick = equipment[3].equipmentId;
    const chosen = operationTimeMock.handle({ context: { ...emptyGlobal, ...context }, equipment, params: { eqp: pick }, actor: 'engineer' });
    expect(chosen.equipmentId).toBe(pick);
    const none = operationTimeMock.handle({ context: { ...emptyGlobal, ...context }, equipment, params: { eqp: '' }, actor: 'engineer' });
    expect(none.equipmentId).toBe(none.ranking[0].equipmentId);
    expect(none.missingEquipment).toBeNull();
    // A requested equipment outside the conditions is reported and never replaced by another one (#2055).
    const outside = operationTimeMock.handle({ context: { ...emptyGlobal, ...context }, equipment, params: { eqp: 'NOT-IN-SCOPE' }, actor: 'engineer' });
    expect(outside.equipmentId).toBeNull();
    expect(outside.missingEquipment).toBe('NOT-IN-SCOPE');
    expect(outside.lanes).toEqual([]);
    expect(outside.ranking.length).toBeGreaterThan(0);
  });
});
