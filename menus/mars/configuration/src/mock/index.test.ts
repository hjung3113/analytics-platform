import { describe, expect, it } from 'vitest';
import { contextCapabilities, emptyGlobal, groupId, type MenuMeta } from '@ap/contracts';
import { createMockAdapter, EQUIPMENT as INVENTORY, getRole, setRole, USERS } from '@ap/mock-server';
import { configurationLendingEndpoint, DEFAULT_LEVELS, EXPORT_LIMIT, LEVELS, MAX_EQUIPMENT, ROW_COUNT, TREE_WINDOW, type TreeParams } from '../endpoints';
import { configurationMock, compareTree, makeRow, navigateTree } from './index';

const PHOTO_ROWS = INVENTORY.filter(row => row.site === 'MEM' && row.room === 'PHOTO');
const PHOTO_IDS = PHOTO_ROWS.map(row => row.equipmentId).sort();
const TWENTY_ROWS = INVENTORY.filter(row => row.site === 'MEM').slice(0, MAX_EQUIPMENT);
const TWENTY_IDS = TWENTY_ROWS.map(row => row.equipmentId).sort();
const params: TreeParams = { mode: 'all', status: 'all', q: '', asOf: 'latest', levels: DEFAULT_LEVELS, expanded: ['collapsed'], offset: 0, limit: TREE_WINDOW, filters: [] };
function orders(values: string[]): string[][] {
  return values.flatMap((value, at) => [[value], ...orders(values.filter((_, index) => index !== at)).map(rest => [value, ...rest])]);
}

describe('Configuration synthetic matrix', () => {
  it('K2 groups by Module/Category by default and retains item leaves with filename notes', () => {
    expect(DEFAULT_LEVELS).toEqual(['module', 'category']);
    expect(LEVELS.map(level => level.id)).toEqual(['module', 'category', 'item', 'filename']);
    const result = compareTree({ ...params, expanded: [] }, PHOTO_IDS);
    const leaf = result.nodes.find(node => node.kind === 'leaf')!;
    expect(leaf.level).toBe(2); expect(leaf.label).toBe(leaf.item!.item);
    expect(leaf.item!.filename).toBeTruthy();
    expect(result.nodes.filter(node => node.kind === 'group').every(node => ['module', 'category'].includes(node.axis!))).toBe(true);
  });
  it('C6 materializes only enough rows for the server to detect an oversized export and permits a narrowed result', () => {
    const endpoint = configurationMock.find(endpoint => endpoint.spec.id === 'configuration.export')!;
    const read = (query: TreeParams) => endpoint.handle({ params: query, context: emptyGlobal, equipment: PHOTO_ROWS, actor: 'engineer' });
    expect(read(params)).toHaveLength(EXPORT_LIMIT + 1);
    const rows = read({ ...params, q: 'Auxiliary Chamber' }) as unknown[];
    expect(rows.length).toBeGreaterThan(0); expect(rows.length).toBeLessThan(EXPORT_LIMIT);
  });
  it('is deterministic, bounded to 80 rows, and counts all 90k items', () => {
    const result = compareTree(params, PHOTO_IDS);
    expect(result).toEqual(compareTree(params, PHOTO_IDS));
    expect(result.totalItems).toBe(ROW_COUNT);
    expect(result.counts.all).toBe(ROW_COUNT);
    expect(result.nodes.length).toBeLessThanOrEqual(TREE_WINDOW);
    expect(result.equipment).toEqual(PHOTO_IDS);
    expect(result.nodes.reduce((sum, node) => sum + node.count!, 0)).toBe(ROW_COUNT);
    expect(makeRow(24, params, PHOTO_IDS).values[PHOTO_IDS[0]].value).toBe(0);
    expect(makeRow(25, { ...params, mode: 'reference', ref: PHOTO_IDS[0] }, PHOTO_IDS).notComparable).toBe(true);
    expect(makeRow(15, params, PHOTO_IDS)).toMatchObject({ diff: false, violation: true });
  });
  it.each(orders(LEVELS.map(level => level.id)))('regroups and recounts the hierarchy for %j', (...levels) => {
    const regroup = { ...params, q: 'Auxiliary Chamber', filters: [{ id: 'module', op: 'equals' as const, value: 'LL-B' }] };
    const root = compareTree({ ...regroup, levels }, PHOTO_IDS);
    expect(root.nodes.every(node => node.axis === levels[0])).toBe(true);
    const parent = root.nodes[0];
    const expanded = compareTree({ ...regroup, levels, expanded: [parent.id] }, PHOTO_IDS);
    const children = expanded.nodes.filter(node => node.parentId === parent.id);
    expect(children.length).toBeGreaterThan(0);
    expect(children.reduce((sum, node) => sum + node.count!, 0)).toBe(parent.count);
    expect(children.reduce((sum, node) => sum + node.differences, 0)).toBe(parent.differences);
  });
  it('filters the full result, including rows outside the loaded window, with server counts', () => {
    const filtered = compareTree({ ...params, filters: [{ id: 'module', op: 'equals', value: 'LL-B' }] }, PHOTO_IDS);
    expect(filtered.counts.all).toBe(15_000);
    expect(filtered.totalItems).toBe(15_000);
    expect(filtered.nodes[0].label).toBe('LL-B');
    const target = PHOTO_IDS[1]; // PHOTO0105 deviates on both numeric and text anomaly slots
    const numeric = compareTree({ ...params, filters: [{ id: `value.${target}.number`, op: 'gt', value: 130 }] }, PHOTO_IDS);
    expect(numeric.counts.all).toBeGreaterThan(TREE_WINDOW);
    expect(numeric.counts.all).toBeLessThan(ROW_COUNT);
    const text = compareTree({ ...params, filters: [{ id: `value.${target}.text`, op: 'equals', value: 'MANUAL' }] }, PHOTO_IDS);
    expect(text.counts.all).toBeGreaterThan(0);
    expect(text.counts.all).toBeLessThan(numeric.counts.all);
  });
  it('finds unchanged equipment over the full filtered result and always retains the reference', () => {
    const narrow = { ...params, mode: 'reference' as const, ref: PHOTO_IDS[0], q: '', filters: [{ id: 'item', op: 'equals' as const, value: 'Valve Mode' }] };
    const result = compareTree(narrow, PHOTO_IDS);
    expect(result.sameColumns.length).toBeGreaterThan(0);
    expect(result.sameColumns).not.toContain(PHOTO_IDS[0]);
    const all = compareTree(params, TWENTY_IDS);
    const expanded = compareTree({ ...params, expanded: [all.nodes[0].id] }, TWENTY_IDS);
    expect(expanded.sameColumns).toEqual(all.sameColumns);
    expect(compareTree({ ...params, q: 'no-synthetic-item' }, PHOTO_IDS).sameColumns).toEqual([]);
  });
  // The stable-text cohort (one ID in three by hash) is what makes hide-same observable; a small population has an unchanged
  // peer only when it holds such a peer next to the reference.
  it.each([
    { units: ['PHOTO0103', 'PHOTO0106'], unchanged: ['PHOTO0106'] },
    { units: ['PHOTO0103', 'PHOTO0105', 'PHOTO0107'], unchanged: [] },
  ] as const)('pins the Valve Mode cohort for the small population $units', ({ units, unchanged }) => {
    const narrow = { ...params, mode: 'reference' as const, ref: units[0], filters: [{ id: 'item', op: 'equals' as const, value: 'Valve Mode' }] };
    const result = compareTree(narrow, [...units]);
    expect(result.sameColumns).toEqual([...unchanged]);
    expect(result.counts.diff > 0).toBe(unchanged.length === 0);
  });
  it('returns a next/previous difference offset that reveals the leaf in the requested hierarchy', () => {
    const request = { ...params, status: 'review' as const, levels: ['filename', 'module'] };
    const target = navigateTree({ ...request, focus: null, direction: 'next' }, PHOTO_IDS);
    expect(target).not.toBeNull();
    const result = compareTree({ ...request, expanded: target!.expanded, offset: target!.offset }, PHOTO_IDS);
    expect(result.nodes.find(node => node.id === target!.focus)?.item?.diff).toBe(true);
    const next = navigateTree({ ...request, focus: target!.focus, expanded: target!.expanded, direction: 'next' }, PHOTO_IDS);
    expect(next!.ordinal).toBe(2);
    expect(navigateTree({ ...request, focus: next!.focus, direction: 'previous' }, PHOTO_IDS)?.focus).toBe(target!.focus);
    expect(navigateTree({ ...request, focus: target!.focus, direction: 'previous' }, PHOTO_IDS)).toBeNull();
  });

  it('steps back to the original difference in the default hierarchy and expansion', () => {
    const request = { ...params, status: 'review' as const, expanded: [] };
    const first = navigateTree({ ...request, focus: null, direction: 'next' }, PHOTO_IDS)!;
    const second = navigateTree({ ...request, ...first, direction: 'next' }, PHOTO_IDS)!;
    const previous = navigateTree({ ...request, ...second, direction: 'previous' }, PHOTO_IDS)!;
    expect(second.ordinal).toBe(2);
    expect(previous).toMatchObject({ focus: first.focus, ordinal: 1 });
    expect(compareTree({ ...request, ...previous }, PHOTO_IDS).nodes.some(node => node.id === first.focus)).toBe(true);
  });
});

describe('Equipment-axis endpoint', () => {
  it.each([199, 200, 201])('counts all %i filtered items before materializing a result', count => {
    const endpoint = configurationMock.find(endpoint => endpoint.spec.id === 'configuration.pivot')!;
    const ref = TWENTY_IDS[2];
    const query = { ...params, mode: 'reference' as const, ref, q: `synthetic-item-count:${count}` };
    const answer = endpoint.handle({ params: query, context: emptyGlobal, equipment: TWENTY_ROWS, actor: 'engineer' });
    if (count === 201) {
      expect(answer).toEqual({ over: true, count });
    } else {
      expect(answer).toMatchObject({ over: false, count, equipment: TWENTY_IDS });
      expect(answer).toHaveProperty('columns.length', count);
      expect(answer).toHaveProperty('rows.length', MAX_EQUIPMENT);
      expect(answer).toHaveProperty('rows.0.id', ref);
    }
  });
});

it('C1 enforces room grants and returns linkedMotion only from configuration.lending', async () => {
  const { id, menuId, context, permission, requiresScope } = configurationLendingEndpoint;
  const menu: MenuMeta = {
    id: menuId, group: groupId('configuration'), label: { ko: '설정', en: 'Configuration' }, description: { ko: '', en: '' },
    path: '/configuration', permission, requiresScope, context: contextCapabilities(context),
    pageType: 'analysis', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [],
  };
  const adapter = createMockAdapter({
    endpoints: configurationMock.filter(endpoint => endpoint.spec.id === id), registry: { menus: [menu] }, latency: 0,
  });
  const previousRole = getRole();
  const previousRooms = USERS.engineer.grants.MEM;
  try {
    setRole('engineer');
    USERS.engineer.grants.MEM = ['PHOTO', 'CVD'];
    const baseContext = { scopeId: 'MEM', from: '2026-11-16T00:00:00', to: '2026-11-18T00:00:00', lineNames: null, prcGroups: null, condition: null, membershipBasis: null, selection: null };
    const allowed = await adapter.menuQuery({
      endpoint: id, context: { ...baseContext, roomNames: ['PHOTO'] },
      params: { itemId: 'cfg-000000' },
    });
    expect(allowed.outcome, allowed.message).toBe('ok');
    expect(allowed.data).toEqual({ linkedMotion: { moduleType: 'LK', module: 'LK1', motion: 'Pump' } });
    const denied = await adapter.menuQuery({
      endpoint: id, context: { ...baseContext, roomNames: ['ETCH'] },
      params: { itemId: 'cfg-000000' },
    });
    expect(denied.outcome).toBe('forbidden');
  } finally {
    USERS.engineer.grants.MEM = previousRooms;
    setRole(previousRole);
  }
});
