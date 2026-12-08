import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, expectTypeOf, it, vi } from 'vitest';
import { groupId, type GroupMember, type PeopleSearch, type SavedViewStore } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, usePlatform, type MenuPlatform } from '../../index';
import { createFakeSavedViewStore, testAdapter, testMenu, testSpace } from '../../testing';

const space = testSpace();
const menu = testMenu();
const registry = createRegistry({ spaces: [space], groups: [{ id: groupId('overview'), space: space.id, label: menu.label, icon: menu.icon }], menus: [menu] });

const seen: (PeopleSearch | undefined)[] = [];
const revisions: number[] = [];
function Probe() {
  const { searchPeople, revision } = usePlatform();
  seen.push(searchPeople);
  revisions.push(revision);
  return null;
}
function mount(savedViews?: SavedViewStore) {
  let notify = () => {};
  const adapter = testAdapter({ subscribe: listener => { notify = listener; return () => {}; } });
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} savedViews={savedViews}><Probe /></PlatformProvider></I18nProvider>);
  return { notify: () => act(() => notify()) };
}

afterEach(() => { cleanup(); seen.length = 0; revisions.length = 0; });

it('offers menus the host store\'s people search, with one identity across platform changes', async () => {
  expectTypeOf<MenuPlatform['searchPeople']>().toEqualTypeOf<PeopleSearch | undefined>();
  const found: readonly GroupMember[] = [{ userId: 'u1', displayName: 'Kim', affiliation: 'Ops' }];
  const store = createFakeSavedViewStore();
  const searchPeople = vi.spyOn(store, 'searchPeople').mockResolvedValue(found);
  const { notify } = mount(store);
  notify();

  expect(new Set(revisions).size).toBeGreaterThan(1);
  const [first] = seen;
  expect(first).toBeTypeOf('function');
  expect(seen.every(search => search === first)).toBe(true);
  const { signal } = new AbortController();
  await expect(first?.('kim', signal)).resolves.toBe(found);
  expect(searchPeople).toHaveBeenCalledWith('kim', signal);
});

it('offers no people search without a saved-view store', () => {
  mount();

  expect(seen.length).toBeGreaterThan(0);
  expect(seen.every(search => search === undefined)).toBe(true);
});
