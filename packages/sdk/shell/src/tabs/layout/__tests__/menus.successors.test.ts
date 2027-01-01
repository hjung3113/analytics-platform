import { House } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry } from '@ap/kernel';
import { noContext, testSpace } from '@ap/kernel/testing';
import { layoutWithSuccessors } from '../menus';
import { legacyBoard, legacySheet, v2Doc } from '../__fixtures__/legacyBoard';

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

describe('tab layout panes of a retired menu id (#2330)', () => {
  it('layoutWithSuccessors maps pane screens and the previous screen, and returns the same document when nothing is retired', () => {
    const doc = v2Doc(legacyBoard([
      legacySheet('a', { layout: '1x2', panes: [{ menuId: 'hub-compare', params: {}, query: '?v=1' }, { menuId: 'alpha', params: {}, query: '?v=1' }], previous: [null, { menuId: 'hub-table', params: {}, query: '?v=2' }] }),
      legacySheet('b', { panes: [null] }),
    ]));
    const mapped = layoutWithSuccessors(registry, doc);
    expect(mapped.sheets[0]!.panes.map(p => p.screen)).toEqual([{ menuId: 'hub', params: {}, query: '?v=1&view=compare' }, { menuId: 'alpha', params: {}, query: '?v=1' }]);
    expect(mapped.sheets[0]!.panes.map(p => p.previous)).toEqual([null, { menuId: 'hub', params: {}, query: '?v=2' }]);
    expect(mapped.sheets[0]!.panes.map(p => p.id)).toEqual(doc.sheets[0]!.panes.map(p => p.id));
    expect(mapped.sheets[1]).toEqual(doc.sheets[1]);
    expect(layoutWithSuccessors(registry, mapped)).toBe(mapped);
    expect(layoutWithSuccessors(createRegistry(declarations), doc)).toBe(doc);
  });
});
