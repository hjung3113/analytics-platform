import { describe, expect, it } from 'vitest';
import { contextCapabilities, groupId, type MenuMeta } from '@ap/contracts';
import { createMockAdapter, EQUIPMENT as INVENTORY, getRole, setRole, USERS } from '@ap/mock-server';
import {
  configurationDetailEndpoint, configurationExportEndpoint, configurationHistoryEndpoint, configurationLendingEndpoint, configurationPivotEndpoint,
  configurationTreeEndpoint, configurationTreeNavigationEndpoint, DEFAULT_LEVELS, FILTER_OUTSIDE_CONTEXT, MAX_EQUIPMENT, REF_OUTSIDE_CONTEXT, TREE_WINDOW,
  type PivotResult, type TreePage,
} from '../../endpoints';
import { configurationMock } from '../index';

const PERIOD = { from: '2026-11-16T00:00:00', to: '2026-11-18T00:00:00' };
const TREE_PARAMS = {
  mode: 'all' as const, status: 'all' as const, q: 'Auxiliary Chamber', asOf: 'latest' as const,
  levels: DEFAULT_LEVELS, expanded: [] as string[], offset: 0, limit: TREE_WINDOW, filters: [],
};
const PIVOT_PARAMS = {
  mode: 'all' as const, status: 'all' as const, q: 'Auxiliary Chamber', asOf: 'latest' as const,
  levels: DEFAULT_LEVELS, filters: [],
};

function createAdapter() {
  const { menuId, context, permission, requiresScope } = configurationTreeEndpoint;
  const menu: MenuMeta = {
    id: menuId, group: groupId('configuration'), label: { ko: 'Configuration', en: 'Configuration' }, description: { ko: '', en: '' },
    path: '/configuration', permission, requiresScope, context: contextCapabilities(context),
    pageType: 'analysis', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [],
  };
  return createMockAdapter({
    endpoints: configurationMock,
    registry: { menus: [menu] },
    latency: 0,
  });
}

function sortedIds(predicate: (row: typeof INVENTORY[number]) => boolean) {
  return INVENTORY.filter(predicate).map(row => row.equipmentId).sort();
}

describe('Context-driven Configuration mock handlers (#3485)', () => {
  it('resolves selection units sorted into tree and pivot with no EQ0k keys anywhere', async () => {
    const adapter = createAdapter();
    const context = {
      scopeId: 'MEM', ...PERIOD,
      roomNames: null, lineNames: null, prcGroups: null, condition: null, membershipBasis: null,
      selection: ['PHOTO0105', 'PHOTO0103'],
    };
    const tree = await adapter.menuQuery({ endpoint: configurationTreeEndpoint.id, context, params: TREE_PARAMS });
    expect(tree.outcome, tree.message).toBe('ok');
    const treeData = tree.data as TreePage & { equipment?: string[] };
    expect(treeData.equipment).toEqual(['PHOTO0103', 'PHOTO0105']);
    const leaf = treeData.nodes.find(node => node.kind === 'leaf')!;
    expect(Object.keys(leaf.item!.values)).toEqual(['PHOTO0103', 'PHOTO0105']);
    expect(JSON.stringify(treeData)).not.toMatch(/EQ\d\d/);

    const pivot = await adapter.menuQuery({ endpoint: configurationPivotEndpoint.id, context, params: PIVOT_PARAMS });
    expect(pivot.outcome, pivot.message).toBe('ok');
    const pivotData = pivot.data as PivotResult & { equipment?: string[] };
    expect(pivotData.over).toBe(false);
    if (!pivotData.over) {
      expect(pivotData.equipment).toEqual(['PHOTO0103', 'PHOTO0105']);
      expect(pivotData.rows.map(row => row.id)).toEqual(['PHOTO0103', 'PHOTO0105']);
    }
    expect(JSON.stringify(pivotData)).not.toMatch(/EQ\d\d/);
  });

  it('resolves room and line Context targets to their sorted granted units', async () => {
    const adapter = createAdapter();
    const photoIds = sortedIds(row => row.site === 'MEM' && row.room === 'PHOTO');
    const roomRes = await adapter.menuQuery({
      endpoint: configurationTreeEndpoint.id,
      context: { scopeId: 'MEM', ...PERIOD, roomNames: ['PHOTO'], lineNames: null, prcGroups: null, condition: null, membershipBasis: null, selection: null },
      params: TREE_PARAMS,
    });
    expect(roomRes.outcome, roomRes.message).toBe('ok');
    expect((roomRes.data as TreePage & { equipment?: string[] }).equipment).toEqual(photoIds);

    const grantedRooms = USERS.engineer.grants.MEM;
    const lineIds = sortedIds(row => row.site === 'MEM' && grantedRooms.includes(row.room) && row.line === 'L1');
    const lineRes = await adapter.menuQuery({
      endpoint: configurationTreeEndpoint.id,
      context: { scopeId: 'MEM', ...PERIOD, roomNames: null, lineNames: ['L1'], prcGroups: null, condition: null, membershipBasis: null, selection: null },
      params: TREE_PARAMS,
    });
    expect(lineRes.outcome, lineRes.message).toBe('ok');
    expect((lineRes.data as TreePage & { equipment?: string[] }).equipment).toEqual(lineIds);
  });

  it('rejects ref outside the Context-resolved set and accepts a valid ref inside it', async () => {
    const adapter = createAdapter();
    const context = {
      scopeId: 'MEM', ...PERIOD,
      roomNames: ['PHOTO'], lineNames: null, prcGroups: null, condition: null, membershipBasis: null, selection: null,
    };
    const bad = await adapter.menuQuery({
      endpoint: configurationTreeEndpoint.id,
      context,
      params: { ...TREE_PARAMS, mode: 'reference', ref: 'ETCH0125' },
    });
    expect(bad.outcome).toBe('error');
    expect(bad.message).toBe(REF_OUTSIDE_CONTEXT);

    const good = await adapter.menuQuery({
      endpoint: configurationTreeEndpoint.id,
      context,
      params: { ...TREE_PARAMS, mode: 'reference', ref: 'PHOTO0105' },
    });
    expect(good.outcome, good.message).toBe('ok');
  });

  it('rejects configuration.history when any equipment ID is outside the Context-resolved set', async () => {
    const adapter = createAdapter();
    const context = {
      scopeId: 'MEM', ...PERIOD,
      roomNames: null, lineNames: null, prcGroups: null, condition: null, membershipBasis: null,
      selection: ['PHOTO0103', 'PHOTO0105'],
    };
    const bad = await adapter.menuQuery({
      endpoint: configurationHistoryEndpoint.id,
      context,
      params: { itemId: 'cfg-000000', equipment: ['PHOTO0103', 'PHOTO0108'] },
    });
    expect(bad.outcome).toBe('error');

    const ok = await adapter.menuQuery({
      endpoint: configurationHistoryEndpoint.id,
      context,
      params: { itemId: 'cfg-000000', equipment: ['PHOTO0103', 'PHOTO0105'] },
    });
    expect(ok.outcome, ok.message).toBe('ok');
  });

  it('returns linkedMotion only from configuration.lending with no equipmentColumns', async () => {
    const adapter = createAdapter();
    const previousRole = getRole();
    try {
      setRole('engineer');
      const res = await adapter.menuQuery({
        endpoint: configurationLendingEndpoint.id,
        context: { scopeId: 'MEM', ...PERIOD, roomNames: ['PHOTO'], lineNames: null, prcGroups: null, condition: null, membershipBasis: null, selection: null },
        params: { itemId: 'cfg-000000' },
      });
      expect(res.outcome, res.message).toBe('ok');
      expect(res.data).toEqual({ linkedMotion: { moduleType: 'LK', module: 'LK1', motion: 'Pump' } });
      expect(res.data).not.toHaveProperty('equipmentColumns');
    } finally {
      setRole(previousRole);
    }
  });

  const ONE_UNIT = { scopeId: 'MEM', ...PERIOD, roomNames: null, lineNames: null, prcGroups: null, condition: null, membershipBasis: null, selection: ['PHOTO0103'] };
  const MANY_UNITS = { scopeId: 'MEM', ...PERIOD, roomNames: ['PHOTO', 'ETCH'], lineNames: null, prcGroups: null, condition: null, membershipBasis: null, selection: null };
  const MANY_COUNT = sortedIds(row => row.site === 'MEM' && ['PHOTO', 'ETCH'].includes(row.room)).length;
  /** Each population with an ID inside the granted Site but outside that population. */
  const populations = [
    { context: ONE_UNIT, outside: 'PHOTO0105', outcome: 'error', message: null },
    { context: MANY_UNITS, outside: sortedIds(row => row.site === 'MEM' && !['PHOTO', 'ETCH'].includes(row.room))[0], outcome: 'too_large', message: `fixed_equipment_limit: ${MANY_COUNT}/${MAX_EQUIPMENT}` },
  ];
  const WINDOW = { expanded: ['collapsed'], offset: 0, limit: TREE_WINDOW };
  const keyed: [string, string, Record<string, unknown>][] = [
    ['tree', configurationTreeEndpoint.id, WINDOW],
    ['pivot', configurationPivotEndpoint.id, {}],
    ['tree-navigation', configurationTreeNavigationEndpoint.id, { ...WINDOW, focus: null, direction: 'next' }],
    ['detail', configurationDetailEndpoint.id, { ...WINDOW, focus: 'cfg-000000' }],
    ['export', configurationExportEndpoint.id, WINDOW],
  ];
  const request = (endpoint: string, context: typeof ONE_UNIT | typeof MANY_UNITS, extra: Record<string, unknown>, conditions: Record<string, unknown>) =>
    ({ endpoint, context, params: { ...PIVOT_PARAMS, ...extra, ...conditions } });

  it('returns empty for 1 resolved unit and names the 20-unit limit for more than 20 resolved units', async () => {
    const adapter = createAdapter();
    const one = await adapter.menuQuery({ endpoint: configurationTreeEndpoint.id, context: ONE_UNIT, params: TREE_PARAMS });
    expect(one.outcome).toBe('empty');
    expect(one.data).toMatchObject({ equipment: ['PHOTO0103'] });

    const many = await adapter.menuQuery({ endpoint: configurationTreeEndpoint.id, context: MANY_UNITS, params: TREE_PARAMS });
    expect(many.outcome).toBe('too_large');
    // The shared fixed-equipment limit message: the client prints the limit from it instead of guessing.
    expect(many.message).toBe(`fixed_equipment_limit: ${MANY_COUNT}/${MAX_EQUIPMENT}`);
  });

  // Refusal order: the declared equipment limit, then page keys, then the fewer-than-two exit (#4057).
  it.each(keyed)('reports an out-of-set ref before the empty exit, after the equipment limit, on %s', async (_name, endpoint, extra) => {
    const adapter = createAdapter();
    for (const { context, outside, outcome, message } of populations) {
      const res = await adapter.menuQuery(request(endpoint, context, extra, { mode: 'reference', ref: outside }));
      expect(res.outcome, `${endpoint} selection=${JSON.stringify(context.selection)} ${res.message}`).toBe(outcome);
      expect(res.message).toBe(message ?? REF_OUTSIDE_CONTEXT);
    }
  });

  it.each(keyed)('reports an out-of-set value filter before the empty exit, after the equipment limit, on %s', async (_name, endpoint, extra) => {
    const adapter = createAdapter();
    for (const { context, outside, outcome, message } of populations) {
      const res = await adapter.menuQuery(request(endpoint, context, extra, { filters: [{ id: `value.${outside}.number`, op: 'gt', value: 0 }] }));
      expect(res.outcome, `${endpoint} selection=${JSON.stringify(context.selection)} ${res.message}`).toBe(outcome);
      expect(res.message).toBe(message ?? FILTER_OUTSIDE_CONTEXT);
    }
  });

  it.each(keyed)('keeps the population exit when the page keys are inside the set on %s', async (_name, endpoint, extra) => {
    const adapter = createAdapter();
    const one = await adapter.menuQuery(request(endpoint, ONE_UNIT, extra, {}));
    const many = await adapter.menuQuery(request(endpoint, MANY_UNITS, extra, {}));
    expect(many.outcome, many.message).toBe('too_large');
  });

  // #4057: above the limit the count is named first; the wrong page key is reported once the condition is narrowed.
  it.each(keyed)('refuses the width before a wrong ref or filter and names the key after narrowing, on %s', async (_name, endpoint, extra) => {
    const adapter = createAdapter();
    const outside = sortedIds(row => row.site === 'MEM' && !['PHOTO', 'ETCH'].includes(row.room))[0];
    const narrowed = { ...MANY_UNITS, selection: ['PHOTO0103', 'PHOTO0105'] };
    for (const [conditions, recovery] of [
      [{ mode: 'reference', ref: outside }, REF_OUTSIDE_CONTEXT],
      [{ filters: [{ id: `value.${outside}.number`, op: 'gt', value: 0 }] }, FILTER_OUTSIDE_CONTEXT],
    ] as const) {
      const wide = await adapter.menuQuery(request(endpoint, MANY_UNITS, extra, conditions));
      expect(wide, wide.message).toMatchObject({ outcome: 'too_large', data: null, message: `fixed_equipment_limit: ${MANY_COUNT}/${MAX_EQUIPMENT}` });
      const after = await adapter.menuQuery(request(endpoint, narrowed, extra, conditions));
      expect(after, after.message).toMatchObject({ outcome: 'error', data: null, message: recovery });
    }
  });

  it('applies the same population gate to configuration.lending', async () => {
    const adapter = createAdapter();
    const previousRole = getRole();
    try {
      setRole('engineer');
      const one = await adapter.menuQuery({ endpoint: configurationLendingEndpoint.id, context: ONE_UNIT, params: { itemId: 'cfg-000000' } });
      expect(one.outcome, one.message).toBe('empty');
      expect(one.data).toBeNull();
      const many = await adapter.menuQuery({ endpoint: configurationLendingEndpoint.id, context: MANY_UNITS, params: { itemId: 'cfg-000000' } });
      expect(many.outcome, many.message).toBe('too_large');
    } finally {
      setRole(previousRole);
    }
  });

  it('applies the same population gate to configuration.history, even for in-set IDs', async () => {
    const adapter = createAdapter();
    const previousRole = getRole();
    try {
      setRole('engineer');
      const many = await adapter.menuQuery({ endpoint: configurationHistoryEndpoint.id, context: MANY_UNITS, params: { itemId: 'cfg-000000', equipment: ['PHOTO0103', 'PHOTO0105'] } });
      expect(many.outcome, many.message).toBe('too_large');
      expect(many.data ?? null).toBeNull();
    } finally {
      setRole(previousRole);
    }
  });
});
