import { expect, it, onTestFinished } from 'vitest';
import { emptyGlobal } from '@ap/contracts';
import { createNavigationGuard } from '../navigationGuard';
import { createTabMemory, screenName, type EntryPlace, type TabEntry, type WorkPlace } from '../tab-memory';

const STORE = {};
const place = (menu: string): EntryPlace => ({ screen: screenName(menu, {}), scopeId: 'MEM', destination: { global: emptyGlobal, page: [] } });
const entry = (tab: string, menu = 'first'): TabEntry => ({ kind: 'menu', tab, main: place(menu), sides: new Map() });

/** Hidden tabs `a`, whose work the view `v` holds, and `b`, whose work no view holds. `c` is shown. */
function hidden() {
  const guard = createNavigationGuard(), tabs = createTabMemory(guard), generation = { user: 'u1', session: 's', renewal: 's:0' }, memory = tabs.of(generation);
  tabs.enter(generation);
  tabs.serve(STORE);
  onTestFinished(tabs.attach());
  for (const [tab, unsaved] of [['a', false], ['b', true]] as const) {
    const at: WorkPlace = { tab, place: 'main', screen: place('first').screen, scopeId: 'MEM' }, mount = {};
    memory.arrive(entry(tab));
    const alone = { made: 'costly' as const, heldBy: null, graph: null, lifetime: {} };
    const facts = unsaved ? alone : { ...alone, made: null, heldBy: 'v', alone: { value: 'work', unsaved: true, facts: alone } };
    memory.work.put(at, mount, 'work', unsaved, true, undefined, facts);
    memory.arrive(entry('c'));
    memory.work.leave(at, mount);
  }
  /** A move to another menu in `tab`, which ends the work there. */
  const ask = (tab: string) => guard.request({ change: { from: '/x', to: '/y', loses: () => memory.loses(entry(tab, 'second')) }, destination: null, via: 'history', proceed: () => {} });
  const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  return { guard, tabs, memory, ask, reloadAsks };
}

it('an open question goes once the deleted view it asked about is back, though other work still asks (#4854)', () => {
  const { guard, memory, ask, reloadAsks } = hidden();
  memory.work.startDelete(STORE, 'v')({ ok: true, value: { version: 3 } });
  expect(ask('a')).not.toBeNull();
  memory.work.viewRead(STORE, 'unrelated', 9);
  expect(guard.pending()).toBe(true);
  memory.work.viewRead(STORE, 'v', 4);
  expect([guard.pending(), reloadAsks()]).toEqual([false, true]);
  expect(ask('a')).toBeNull();
  expect(ask('b')).not.toBeNull();
});

it('an open question about other work stays when a deleted view is back, and when a tab closes (#4854)', () => {
  const { guard, memory, ask, reloadAsks } = hidden();
  memory.work.startDelete(STORE, 'v')({ ok: true, value: { version: 3 } });
  const question = ask('b');
  expect(question).not.toBeNull();
  memory.work.viewRead(STORE, 'v', 4);
  expect([guard.getRequest(), reloadAsks()]).toEqual([question, true]);
  // The closed tab can still come back by history, so the question stays, but a reload no longer asks about it.
  memory.hold({ open: new Set(['a', 'c']), closed: new Set(['b']) });
  expect([guard.getRequest(), reloadAsks()]).toEqual([question, false]);
  // Nothing of it is left once the tab is forgotten.
  memory.hold({ open: new Set(['a', 'c']), closed: new Set() });
  expect(guard.getRequest()).toBeNull();
});

it('another store forgets the deletes at once, and the open question follows only when the host reconciles (#4854)', () => {
  const { guard, tabs, memory, ask } = hidden();
  memory.work.startDelete(STORE, 'v')({ ok: true, value: { version: 3 } });
  expect(ask('a')).not.toBeNull();
  // The host serves a store from an insertion effect, where the question's subscribers may not draw.
  tabs.serve({});
  expect([memory.work.isDeleted('v'), guard.pending()]).toEqual([false, true]);
  tabs.reconcile();
  expect(guard.pending()).toBe(false);
});
