import { expect, it } from 'vitest';
import { emptyGlobal } from '@ap/contracts';
import { createNavigationGuard } from '../navigationGuard';
import { createTabMemory, screenName, type EntryPlace, type TabEntry, type WorkPlace } from '../tab-memory';

it('an open question goes once the deleted view it asked about is back, though other work still asks (#4854)', () => {
  const guard = createNavigationGuard(), tabs = createTabMemory(guard), generation = { session: 's', renewal: 's:0' }, memory = tabs.of(generation), store = {};
  const main: EntryPlace = { screen: screenName('first', {}), scopeId: 'MEM', destination: { global: emptyGlobal, page: [] } };
  const entry = (tab: string): TabEntry => ({ kind: 'menu', tab, main, side: null });
  tabs.enter(generation);
  tabs.serve(store);
  tabs.attach();
  for (const [tab, unsaved] of [['a', false], ['b', true]] as const) {
    const at: WorkPlace = { tab, place: 'main', screen: main.screen, scopeId: 'MEM' }, mount = {};
    memory.arrive(entry(tab));
    memory.work.put(at, mount, 'work', unsaved, true);
    if (!unsaved) memory.work.attach(at, () => {}, () => ({ viewId: 'v', losesAlone: true }));
    memory.arrive(entry('c'));
    memory.work.leave(at, mount);
  }
  memory.work.viewDeleted(store, 'v', 3);
  const ask = () => guard.request({ change: { from: '/x', to: '/y', loses: true }, destination: null, via: 'history', proceed: () => {} });
  expect(ask()).not.toBeNull();
  memory.work.viewRead(store, 'unrelated', 9);
  expect(guard.pending()).toBe(true);
  memory.work.viewRead(store, 'v', 4);
  expect(guard.pending()).toBe(false);
  expect(ask()).not.toBeNull();
});
