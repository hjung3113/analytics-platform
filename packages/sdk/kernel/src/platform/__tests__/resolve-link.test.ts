import { carrySetId, emptyGlobal, groupId, type Pair } from '@ap/contracts';
import { expect, it } from 'vitest';
import { createRegistry } from '../../registry/registry';
import { testMenu, testSpace } from '../../testing';
import { resolveLink } from '../resolve-link';

const selection = { dimension: 'equipment', shape: 'set' } as const;
const carrySet = carrySetId('shared');
const source = testMenu({
  id: 'source', path: '/source', carrySet, primary: true, pageKeys: ['tab', 'picked'],
  repeatedPageKeys: ['picked'], contextResetKeys: ['picked'],
  panels: [{ id: 'chart', title: { ko: '차트', en: 'Chart' }, grain: 'daily', queryInputs: {}, displayInputs: {}, endpoints: [],
    outputs: [{ key: 'picked', action: 'brush', selection }] }],
});
const target = testMenu({
  id: 'target', primary: false, path: '/target', carrySet, pageKeys: ['tab', 'received'], repeatedPageKeys: ['received'], contextResetKeys: ['received'],
  analysisSelectionInbound: [{ key: 'received', ...selection }],
  panels: [{ id: 'reader', title: { ko: '수신', en: 'Reader' }, grain: 'daily', endpoints: [], displayInputs: {}, outputs: [],
    queryInputs: { page: [{ key: 'received', selection: 'filter' }] } }],
});
const space = testSpace({ homeMenuId: 'source' });
const registry = createRegistry({
  spaces: [space], groups: [{ id: groupId('overview'), space: space.id, label: source.label, icon: source.icon }],
  menus: [source, target], carrySets: [{ id: carrySet, pageKeys: ['tab'] }],
});
const snapshot = {
  registry, route: registry.matchRoute('/mars/source'), visibleUrl: '/mars/source?v=1&tab=trend&picked=E1',
  global: emptyGlobal, page: [['tab', 'trend'], ['picked', 'E1']] satisfies Pair[],
  canOpen: () => true, location: { href: (href: string) => href },
};

it.each([
  ['none', null, []],
  ['page', 'trend', []],
  ['analysis', 'trend', ['E1']],
] as const)('resolves the %s carry mode', (mode, tab, selection) => {
  const { link } = resolveLink(snapshot, 'target', {}, mode);
  expect(link).toMatchObject({ kind: 'link', allowed: true });
  const query = new URL(link.href ?? '/', 'http://app.invalid').searchParams;
  expect(query.get('tab')).toBe(tab);
  expect(query.getAll('received')).toEqual(selection);
});

it('refuses an unregistered destination without a permission check', () => {
  const canOpen = () => { throw new Error('unregistered menu passed to canOpen'); };
  expect(resolveLink({ ...snapshot, canOpen }, 'missing', {}, 'analysis').link).toEqual({
    kind: 'none', href: null, allowed: false, droppedPageKeys: [],
  });
});
