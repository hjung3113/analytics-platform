import { House } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry } from '@ap/kernel';
import { noContext, testSpace } from '@ap/kernel/testing';
import { admitPaneScreen, boardWithSuccessors, successorScreen } from '../boardMenus';
import { legacyBoard, legacySheet, v2Board } from '../__fixtures__/legacyBoard';

// #2330: a saved pane of a retired menu id opens its successor, with the retired id's page preset.
const features = { export: false, savedView: false, annotate: false, compare: false, board: true };
const entry = (id: string, path: string, over: Record<string, unknown> = {}) => ({
  id, group: groupId('equipment'), label: { ko: id, en: id }, description: { ko: '', en: '' }, path, icon: House, permission: 'platform:view' as const,
  requiresScope: false, context: noContext, pageType: 'analysis' as const, query: { mode: 'live' as const }, features, pageKeys: ['view', 'tab'], ...over,
});
const declarations = {
  spaces: [testSpace({ homeMenuId: 'hub' })],
  groups: [{ id: groupId('equipment'), label: { ko: '그룹', en: 'Group' }, icon: House, space: spaceId('mars') }],
  menus: [{ ...entry('hub', '/hub'), primary: true }, entry('alpha', '/alpha'), entry('detail', '/detail/:id')],
};
const registry = createRegistry({ ...declarations, retiredMenus: [
  { id: 'hub-compare', successor: 'hub', page: { view: 'compare' } }, { id: 'hub-table', successor: 'hub' },
  { id: 'old-detail', successor: 'detail', paths: ['/old/:oldId'] },
] });

describe('board panes of a retired menu id (#2330)', () => {
  it('successorScreen moves the screen to the successor, adds the preset where the query lacks it, and is null otherwise', () => {
    expect(successorScreen(registry, { menuId: 'hub-compare', params: {}, query: '?v=1&tab=a' })).toEqual({ menuId: 'hub', params: {}, query: '?v=1&tab=a&view=compare' });
    expect(successorScreen(registry, { menuId: 'hub-compare', params: {}, query: '?v=1&view=table' })).toEqual({ menuId: 'hub', params: {}, query: '?v=1&view=table' });
    expect(successorScreen(registry, { menuId: 'hub-table', params: {}, query: '?v=1' })).toEqual({ menuId: 'hub', params: {}, query: '?v=1' });
    expect(successorScreen(registry, { menuId: 'alpha', params: {}, query: '?v=1' })).toBeNull();
    expect(successorScreen(registry, { menuId: 'ghost', params: {}, query: '' })).toBeNull();
  });

  it('successorScreen renames stored route params through the old address that names them, as a visit to it would', () => {
    const moved = successorScreen(registry, { menuId: 'old-detail', params: { oldId: 'EQ 1' }, query: '?v=1' });
    expect(moved).toEqual({ menuId: 'detail', params: { id: 'EQ 1' }, query: '?v=1' });
    expect(admitPaneScreen(registry, moved!)).toBe(true);
    expect(successorScreen(registry, { menuId: 'old-detail', params: { id: 'EQ2' }, query: '' })?.params).toEqual({ id: 'EQ2' });
    // No old address names these keys: kept as stored, and the pane is not admitted (removed-menu state).
    const unknown = successorScreen(registry, { menuId: 'old-detail', params: { other: 'x' }, query: '' })!;
    expect(unknown.params).toEqual({ other: 'x' });
    expect(admitPaneScreen(registry, unknown)).toBe(false);
    // A value no address can carry: no throw, kept as stored, not admitted; the rest of the board still moves.
    const lone = successorScreen(registry, { menuId: 'old-detail', params: { oldId: '\uD800' }, query: '' })!;
    expect(lone).toEqual({ menuId: 'detail', params: { oldId: '\uD800' }, query: '' });
    expect(admitPaneScreen(registry, lone)).toBe(false);
  });

  it('boardWithSuccessors maps pane screens and the previous screen, and returns the same board when nothing is retired', () => {
    const board = v2Board(legacyBoard([
      legacySheet('a', { layout: '1x2', panes: [{ menuId: 'hub-compare', params: {}, query: '?v=1' }, { menuId: 'alpha', params: {}, query: '?v=1' }], previous: [null, { menuId: 'hub-table', params: {}, query: '?v=2' }] }),
      legacySheet('b', { panes: [null] }),
    ]));
    const mapped = boardWithSuccessors(registry, board);
    expect(mapped.sheets[0]!.panes.map(p => p.screen)).toEqual([{ menuId: 'hub', params: {}, query: '?v=1&view=compare' }, { menuId: 'alpha', params: {}, query: '?v=1' }]);
    expect(mapped.sheets[0]!.panes.map(p => p.previous)).toEqual([null, { menuId: 'hub', params: {}, query: '?v=2' }]);
    expect(mapped.sheets[0]!.panes.map(p => p.id)).toEqual(board.sheets[0]!.panes.map(p => p.id));
    expect(mapped.sheets[1]).toEqual(board.sheets[1]);
    expect(boardWithSuccessors(registry, mapped)).toBe(mapped);
    expect(boardWithSuccessors(createRegistry(declarations), board)).toBe(board);
  });
});

// #3510: a stored param named after an Object.prototype member survives the move to the successor.
const ownKeyRegistry = createRegistry({
  ...declarations,
  menus: [...declarations.menus, entry('thing', '/thing/:__proto__'), entry('kind', '/kind/:constructor'), entry('named', '/named/:id')],
  retiredMenus: [
    { id: 'old-thing', successor: 'thing', paths: ['/old-thing/:__proto__'] }, { id: 'old-kind', successor: 'kind', paths: ['/old-kind/:constructor'] },
    { id: 'old-named', successor: 'named', paths: ['/old-named/:__proto__'] }, { id: 'old-renamed', successor: 'thing', paths: ['/old-renamed/:id'] },
  ],
});

describe('board panes whose route param is named after an Object.prototype member (#3510)', () => {
  it.each([
    ['old-thing', 'thing', '/old-thing/:__proto__', '__proto__', 'abc'],
    ['old-kind', 'kind', '/old-kind/:constructor', 'constructor', 'abc'],
  ] as const)('successorScreen keeps the own %s value through %s', (menuId, successor, template, key, value) => {
    const stored = JSON.parse(`{"${key}":"${value}"}`) as Record<string, string>;
    const moved = successorScreen(ownKeyRegistry, { menuId, params: stored, query: '' })!;
    expect(moved.menuId).toBe(successor);
    expect(Object.getOwnPropertyDescriptor(moved.params, key)?.value).toBe(value);
    expect(admitPaneScreen(ownKeyRegistry, moved)).toBe(true);
    expect(template).toMatch(/^\/old-/);
    // A successor screen already named by the stored keys needs no old address.
    const direct = successorScreen(ownKeyRegistry, { menuId, params: Object.fromEntries([[key, value]]) as Record<string, string>, query: '' });
    expect(Object.getOwnPropertyDescriptor(direct!.params, key)?.value).toBe(value);
  });

  it.each([
    ['old-named', '__proto__', 'named', 'id'],
    ['old-renamed', 'id', 'thing', '__proto__'],
  ] as const)('successorScreen renames the own %s key %s through the old address', (menuId, from, successor, to) => {
    const moved = successorScreen(ownKeyRegistry, { menuId, params: JSON.parse(`{"${from}":"abc"}`) as Record<string, string>, query: '' })!;
    expect(moved.menuId).toBe(successor);
    expect(Object.keys(moved.params)).toEqual([to]);
    expect(Object.getOwnPropertyDescriptor(moved.params, to)?.value).toBe('abc');
    expect(admitPaneScreen(ownKeyRegistry, moved)).toBe(true);
  });
});
