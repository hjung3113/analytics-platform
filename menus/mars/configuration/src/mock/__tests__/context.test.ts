import { describe, expect, it } from 'vitest';
import { contextCapabilities, groupId, type MenuMeta } from '@ap/contracts';
import { createMockAdapter, EQUIPMENT as INVENTORY, getRole, setRole, USERS } from '@ap/mock-server';
import {
  configurationHistoryEndpoint, configurationLendingEndpoint, configurationPivotEndpoint,
  configurationTreeEndpoint, DEFAULT_LEVELS, REF_OUTSIDE_CONTEXT, TREE_WINDOW,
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

  it('returns empty for 1 resolved unit and too_large for more than 20 resolved units', async () => {
    const adapter = createAdapter();
    const one = await adapter.menuQuery({
      endpoint: configurationTreeEndpoint.id,
      context: { scopeId: 'MEM', ...PERIOD, roomNames: null, lineNames: null, prcGroups: null, condition: null, membershipBasis: null, selection: ['PHOTO0103'] },
      params: TREE_PARAMS,
    });
    expect(one.outcome).toBe('empty');

    const many = await adapter.menuQuery({
      endpoint: configurationTreeEndpoint.id,
      context: { scopeId: 'MEM', ...PERIOD, roomNames: ['PHOTO', 'ETCH'], lineNames: null, prcGroups: null, condition: null, membershipBasis: null, selection: null },
      params: TREE_PARAMS,
    });
    expect(many.outcome).toBe('too_large');
  });
});
