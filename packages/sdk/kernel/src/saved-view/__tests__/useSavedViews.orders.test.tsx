import { useState } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId, type MenuViewPanels, type SavedViewSupport, type TableViewState } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useSavedViewPanels, useSavedViewSupport } from '../../index';
import { useHostPlatform, useMainTab, useSavedViews, useSavedViewTableState, useTabKey, type SavedViews } from '../../host';
import { createFakeSavedViewStore, memoryStorage, noContext, testAdapter, testSavedView, testSession, testSpace } from '../../testing';

// What a live tab saves over (#4523), in generated orders of what the person, a colleague, the server and the host do. Three things hold in each:
// (i) nobody else's value is replaced unless this screen showed it or the person was told; (ii) nobody conflicts with oneself, but for a press on a record that is `behind`;
// (iii) a chart this person saved is not dropped by their own later save. And every press is answered. A save is two events: the store has it, then it is answered.
type Store = ReturnType<typeof createFakeSavedViewStore>;
const MENU = 'plain';
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: MENU })],
  groups: [{ id: groupId('g'), label: { ko: 'G', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: MENU, path: `/mars/${MENU}`, pageKeys: ['q'], group: groupId('g'), primary: true, label: { ko: MENU, en: MENU }, description: { ko: '', en: '' }, icon: House,
    permission: 'platform:view' as const, requiresScope: false, context: { ...noContext, time: 'apply' as const }, savedViews: 'screen' as const,
    query: { mode: 'apply' as const }, pageType: 'analysis' as const,
    features: { export: false, savedView: true, annotate: false, compare: false, board: true },
  }],
});
const SUPPORT: SavedViewSupport = { menuId: MENU, menuSchemaVersion: 1, contextKeys: [], pageKeys: ['q'] };
const session = testSession(['platform:view']);
const groups = (label: string): TableViewState => ({ groups: { basis: 'b', items: [{ id: 'u:1', label, members: ['m'] }] } });
const charts = (...ids: string[]): MenuViewPanels => ({ version: 1, instances: ids.map(id => ({ id, source: { kind: 'declared', panel: 'trend' }, inputs: [], outputs: [] })) });
const viewOf = (name: string, q: string) => testSavedView<'menu-view'>({
  id: 'chart', name: 'chart', kind: 'menu-view', menuId: MENU, menuSchemaVersion: 1, context: {}, page: [['q', q]], chartOptions: {}, layout: null, panels: charts(name), tables: { rows: groups(name) },
});

let views: SavedViews, tabs: ReturnType<typeof useMainTab>, platform: ReturnType<typeof useHostPlatform>;
let shown: { panels: MenuViewPanels | null; make: (panels: MenuViewPanels | null) => void; regroup: (value: TableViewState) => void };
/** The person's own table settings outlive the screen, as the preferences do. */
let tableKept: TableViewState = {};
let outlet = true, redraw = () => {};
const listeners = new Set<() => void>();
const adapter = testAdapter({ session: () => session, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } });

function Page() {
  const [panels, make] = useState<MenuViewPanels | null>(null);
  const [table, setTable] = useState(tableKept);
  useSavedViewPanels({ value: panels, onOpen: outcome => { if (outcome !== 'unreadable') make(outcome); } });
  useSavedViewTableState('rows', { value: table, ready: true, apply: value => { tableKept = value; setTable(value); } });
  shown = { panels, make, regroup: value => { tableKept = value; setTable(value); } };
  return null;
}
function Frame() {
  platform = useHostPlatform();
  views = useSavedViews();
  tabs = useMainTab();
  const tab = useTabKey();
  useSavedViewSupport(SUPPORT);
  const [, again] = useState(0);
  redraw = () => again(n => n + 1);
  return outlet ? <Page key={tab} /> : null;
}
const tree = (store: Store) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={store} mainTabs><Frame /></PlatformProvider></I18nProvider>;
const quiet = () => act(async () => { for (let i = 0; i < 6; i++) await new Promise(done => setImmediate(done)); });
const move = async (go: () => void) => { act(go); await quiet(); };

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

type Part = 'q' | 'p' | 't' | 'c';
const stored = (store: Store): Record<Part, string> => {
  const row = store.rows.get('chart')!;
  if (row.kind !== 'menu-view') throw new Error('no menu view');
  return { q: new URLSearchParams(row.page as [string, string][]).get('q') ?? '', p: JSON.stringify(row.panels?.instances.map(({ id }) => id) ?? []), t: JSON.stringify(row.tables ?? {}), c: row.savedScopeId?.startsWith('ELSEWHERE') ? row.savedScopeId : '' };
};
const madeIn = (panels: string) => (JSON.parse(panels) as string[]).filter(id => id.startsWith('made'));

const ACTS = {
  shown: ['edit', 'editToStored', 'editBack', 'regroup', 'make', 'save', 'leave', 'pick', 'renew', 'read', 'rename', 'scope'],
  hidden: ['return', 'returnFirst', 'close'],
  always: ['stored', 'answer', 'page', 'theirCondition', 'theirSameCondition', 'theirPanels', 'theirGroups', 'theirNoGroups', 'theirOldGroups', 'theirElsewhere', 'store'],
} as const;
type Act = (typeof ACTS)[keyof typeof ACTS][number];
const EVERY: readonly Act[] = Object.values(ACTS).flat();

/** Plays one order and gives what went against the three. An act that cannot happen at its place is left out. */
async function play(order: readonly Act[]): Promise<string[]> {
  cleanup();
  listeners.clear();
  localStorage.clear();
  sessionStorage.clear();
  sessionStorage.setItem(`platform:tab:${session.user.id}`, 'a');
  tableKept = {};
  outlet = true;
  const wrong: string[] = [];
  /**
   * What each of the two stores holds that somebody else saved and this screen has not shown: single values, and a copy as a whole. `theirs` counts their saves:
   * `own` as of the last own one that went through, `known` as of the last pick or conflict the person saw. `cameWith`: the column groups the screen came with or
   * saved last. To have those back is no news to it. `asOpen`: the store took the
   * place of the other, and its view counts as the open one, as before #4523. Until a pick there only what crosses from one store to the other is judged.
   */
  const sideOf = (store: Store) => ({ store, write: store.update.bind(store), theirs: 0, own: 0, known: 0, cameWith: stored(store).t, unseen: [] as { part: Part; value: string }[], unshown: null as { groups: boolean } | null, told: false, asOpen: false });
  const sides = [sideOf(createFakeSavedViewStore([viewOf('one', '1')])), sideOf(createFakeSavedViewStore([viewOf('two', '5')]))] as const;
  let side: ReturnType<typeof sideOf> = sides[0];
  /** What a store was sent and has not answered, and each save that was pressed and has no answer yet, one that waits for another included. */
  type Sent = { of: typeof side; store: () => Promise<void>; stored: boolean; done: () => void };
  const waiting: Sent[] = [];
  type Press = { panels: string; known: number; record: number; visit: number; allowed: boolean };
  const pressed: Press[] = [];
  for (const of of sides) {
    of.store.update = (...args) => new Promise(done => {
      if (of !== side) wrong.push('sent to a store that was replaced');
      const [, patch] = args;
      let result: Awaited<ReturnType<Store['update']>>;
      const sent: Sent = { of, stored: false, done: () => { done(result); }, store: async () => {
        sent.stored = true;
        const before = stored(of.store);
        result = await of.write(...args);
        // A new name leaves the content alone.
        if (!result.ok || !('context' in patch)) return;
        const after = stored(of.store);
        if (!of.asOpen) {
          for (const { part, value } of of.unseen) if (before[part] === value && after[part] !== value) wrong.push(`(i) replaced unseen: ${part}`);
          if (of.unshown && 'panels' in patch && JSON.stringify(before) !== JSON.stringify(after)) wrong.push('(i) replaced a copy that was never shown as a whole');
          if (!of.told && madeIn(before.p).some(id => !madeIn(after.p).includes(id))) wrong.push('(iii) dropped an own saved chart');
        }
        Object.assign(of, { unseen: of.unseen.filter(({ part }) => before[part] === after[part]), unshown: null, told: false, own: of.theirs, cameWith: after.t });
      } };
      waiting.push(sent);
    });
  }

  let address = `/mars/${MENU}?v=1&q=1`, hidden = false, closed = false, count = 0, scope = false;
  /**
   * A save was on its way when the view was handed out anew and its record could not go on. That record knows only its version, so its first conflict with
   * oneself is allowed. It ends with a press on that record that goes through or that the person sees refused, once nothing from before it is on its way, or with a pick.
   */
  let behind = false, record = 0, visit = 0;
  const begins = () => { record += 1; if (waiting.length > 0) behind = true; };
  const conditions = ['1'];
  const q = () => new URLSearchParams((hidden ? address : window.location.search).split('?')[1]).get('q') ?? '';
  const edit = (value: string) => { conditions.push(value); return move(() => { platform.setPage({ q: value }); }); };
  const theirs = async (patch: Parameters<Store['update']>[1], part: Part) => {
    const was = stored(side.store)[part];
    await side.write('chart', patch, { expectedVersion: side.store.rows.get('chart')!.version });
    side.theirs += 1;
    const value = stored(side.store)[part];
    if (value === was) return;
    side.unshown = { groups: side.unshown?.groups === true || part === 't' };
    side.unseen = [...side.unseen.filter(other => other.part !== part), { part, value }];
  };
  const tell = (of: typeof side) => { Object.assign(of, { unseen: [], unshown: null, told: true, known: of.theirs, cameWith: stored(of.store).t }); };
  const land = async () => { const sent = waiting.shift()!; await act(async () => { if (!sent.stored) await sent.store(); sent.done(); }); await quiet(); };
  const comesBack = async (withPage: boolean) => {
    // The view hands out what is stored, which is not what a save on its way took, or the tab was closed and has no record.
    if (waiting.length > 0 && (closed || pressed.some(({ panels }) => panels !== stored(side.store).p))) begins();
    outlet = withPage;
    visit += 1;
    await move(() => { tabs.activate('a', address); });
    hidden = false;
    closed = false;
  };
  const acts: Record<Act, () => unknown> = {
    edit: () => edit(`e${count}`),
    editToStored: () => edit(stored(side.store).q),
    editBack: () => edit(conditions.at(-2) ?? '1'),
    make: () => move(() => { shown.make(charts(...(shown.panels?.instances.map(({ id }) => id) ?? []), `made${count}`)); }),
    regroup: () => move(() => { shown.regroup(groups(`g${count}`)); }),
    save: () => {
      const of = side, mine: Press = { panels: JSON.stringify(shown.panels?.instances.map(({ id }) => id) ?? []), known: of.known, record, visit, allowed: behind || of.asOpen };
      pressed.push(mine);
      return move(() => {
        const over = views.startSave().overwrite();
        // The shell asks about the values of another Scope first, and the person agrees.
        of.unseen = of.unseen.filter(({ value }) => value !== over.loss?.crossScope?.savedScopeId);
        void over.save().then(result => {
          pressed.splice(pressed.indexOf(mine), 1);
          const refused = !result.ok && result.reason === 'conflict';
          if (refused && !mine.allowed && of.theirs === Math.max(mine.known, of.own)) wrong.push('(ii) conflicted with oneself');
          if (mine.record === record && (result.ok || (refused && !hidden))) behind = pressed.some(other => other.record !== record);
          if (refused && !hidden && of === side) {
            const { known } = of;
            tell(of);
            // The list is read again only where the answer finds the screen of the press; elsewhere the same copy of theirs is a conflict once more.
            if (mine.record !== record || mine.visit !== visit) of.known = known;
          }
        });
      });
    },
    stored: async () => { const next = waiting.find(sent => !sent.stored); if (next) await next.store(); },
    answer: () => (waiting.length > 0 ? land() : undefined),
    leave: async () => { address = window.location.pathname + window.location.search; await move(() => { tabs.open('b', `/mars/${MENU}?v=1&q=zz`); }); hidden = true; },
    close: () => { act(() => { tabs.forget('a'); }); closed = true; },
    return: () => comesBack(true),
    returnFirst: () => comesBack(false),
    page: () => { if (outlet) return undefined; outlet = true; return move(() => { redraw(); }); },
    pick: async () => { if (waiting.length > 0) return; await move(() => { void views.select('chart'); }); tell(side); begins(); side.asOpen = false; behind = false; },
    renew: () => { begins(); return move(() => { listeners.forEach(listener => listener()); }); },
    scope: () => { begins(); scope = !scope; return move(() => { platform.setGlobal({ scopeId: scope ? 'MEM2' : 'MEM' }); }); },
    read: () => move(() => { views.refresh(); }),
    rename: async () => {
      act(() => { void views.update('chart', { name: `n${count}` }, { expectedVersion: side.store.rows.get('chart')!.version }); });
      await quiet();
      while (waiting.length > 0) await land();
    },
    theirCondition: () => theirs({ page: [['q', `c${count}`]] }, 'q'),
    theirSameCondition: () => theirs({ page: [['q', q()]] }, 'q'),
    theirPanels: () => theirs({ panels: charts(`c${count}`) }, 'p'),
    theirGroups: () => theirs({ tables: { rows: groups(`c${count}`) } }, 't'),
    theirNoGroups: () => theirs({ tables: {} }, 't'),
    theirOldGroups: () => theirs({ tables: { rows: groups('one') } }, 't'),
    theirElsewhere: () => theirs({ savedScopeId: `ELSEWHERE${count}`, context: { lineNames: ['L1'] } }, 'c'),
    store: async () => { side = side === sides[0] ? sides[1] : sides[0]; side.asOpen = true; await move(() => { drawn.rerender(tree(side.store)); }); },
  };
  /** Takes what the screen shows now off what it has not shown. */
  const look = () => {
    side.unseen = side.unseen.filter(({ part, value }) => part !== 't' || value !== side.cameWith);
    if (hidden) return;
    const now: Record<Part, string | null> = { q: q(), p: outlet ? JSON.stringify(shown.panels?.instances.map(({ id }) => id) ?? []) : null, t: JSON.stringify({ rows: tableKept }), c: null }, held = stored(side.store);
    side.unseen = side.unseen.filter(({ part, value }) => now[part] !== value);
    if (side.unshown && now.q === held.q && now.p === held.p && (!side.unshown.groups || now.t === held.t || side.cameWith === held.t)) side.unshown = null;
  };
  const run = async (next: Act) => {
    if (hidden ? (ACTS.shown as readonly Act[]).includes(next) : (ACTS.hidden as readonly Act[]).includes(next)) return;
    if (!outlet && (next === 'make' || next === 'regroup' || next === 'save' || next === 'pick')) return;
    count += 1;
    await acts[next]();
    look();
  };

  window.history.replaceState(null, '', address);
  const drawn = render(tree(side.store));
  await quiet();
  expect(views.status).toBe('ready');
  act(() => { tabs.setSeveral(true); });
  await run('pick');
  expect(views.selected?.view.id).toBe('chart');
  for (const next of order) await run(next);
  // The person comes back, everything is answered, and one more changed condition is saved.
  await run('return');
  await run('page');
  while (waiting.length > 0) await run('answer');
  await run('edit');
  await run('save');
  while (waiting.length > 0) await run('answer');
  if (pressed.length > 0) wrong.push('a press was never answered');
  return [...new Set(wrong)];
}
async function playAll(orders: Iterable<readonly Act[]>) {
  const failed: string[] = [];
  let played = 0;
  for (const order of orders) {
    const wrong = await play(order);
    played += 1;
    if (wrong.length > 0) failed.push(`${order.join(', ')}: ${wrong.join('; ')}`);
  }
  return { played, failed: failed.join('\n') };
}

/** The same numbers in each run. */
function numbers(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state + 0x6D2B79F5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296) * below);
  };
}
function* drawnOrders(seed: number, count: number): Generator<readonly Act[]> {
  const below = numbers(seed);
  for (let i = 0; i < count; i++) yield Array.from({ length: 3 + below(6) }, () => EVERY[below(EVERY.length)]!);
}

type Small = 'make' | 'save' | 'answer' | 'leave' | 'return';
/**
 * Every order of the small set up to `steps`. Left out: what cannot happen (an answer without a save on its way, an act of a tab that is not shown), orders
 * without a save, two charts made in a row, and an order that `play` ends like a shorter one, since it lets the tab return and every save be answered.
 */
function smallOrders(steps: number): readonly (readonly Small[])[] {
  const found: (readonly Small[])[] = [];
  const grow = (order: readonly Small[], hidden: boolean, waiting: number) => {
    const last = order.at(-1);
    if (order.includes('save') && last !== 'return' && !(last === 'answer' && !hidden)) found.push(order);
    if (order.length === steps) return;
    if (waiting > 0) grow([...order, 'answer'], hidden, waiting - 1);
    if (hidden) { grow([...order, 'return'], false, waiting); return; }
    if (last !== 'make') grow([...order, 'make'], false, waiting);
    grow([...order, 'save'], false, waiting + 1);
    grow([...order, 'leave'], true, waiting);
  };
  grow([], false, 0);
  return found;
}

/**
 * Every order up to `steps` of a save whose storing and answer lie apart, with one other window's save in between: that one puts the first column groups back,
 * or changes only what another Scope has. The person can group the columns once, save twice, and leave the tab and come back once; the session or the Scope
 * can change once. Left out: orders without the other window's save after a stored one, or without a return after it, which take no copy.
 */
function splitOrders(steps: number): readonly (readonly Act[])[] {
  const found: (readonly Act[])[] = [];
  const grow = (order: readonly Act[]) => {
    const count = (...acts: readonly Act[]) => order.filter(act => acts.includes(act)).length;
    const their = order.findIndex(act => act === 'theirOldGroups' || act === 'theirElsewhere'), hidden = count('leave') > count('return');
    if (their > 0 && order.indexOf('return') > their) found.push(order);
    if (order.length === steps) return;
    const next: Act[] = [];
    if (!hidden) {
      if (count('regroup') === 0) next.push('regroup');
      if (count('save') < 2) next.push('save');
      if (count('leave') === 0 && count('save') > 0) next.push('leave');
      if (count('renew', 'scope') === 0 && count('save') > 0) next.push('renew', 'scope');
    } else next.push('return');
    if (count('stored', 'answer') < count('save')) { if (order.at(-1) !== 'stored') next.push('stored'); next.push('answer'); }
    if (their < 0 && count('stored', 'answer') > 0) next.push('theirOldGroups', 'theirElsewhere');
    for (const act of next) grow([...order, act]);
  };
  grow([]);
  return found;
}

describe('an overwrite in generated orders (#4523)', () => {
  it('goes against none of the three in every order of make, save, answer, leave and return up to six steps', { timeout: 60_000 }, async () => {
    const { played, failed } = await playAll(smallOrders(6));
    expect(failed).toBe('');
    expect(played).toBe(507);
  });

  it('goes against none of the three in every order of a save that is stored before it is answered, up to seven steps', { timeout: 60_000 }, async () => {
    const { played, failed } = await playAll(splitOrders(7));
    expect(failed).toBe('');
    expect(played).toBe(1230);
  });

  it.each([1000, 2000, 3000])('goes against none of the three in the orders drawn from %d', { timeout: 60_000 }, async seed => {
    expect(await playAll(drawnOrders(seed, 200))).toEqual({ played: 200, failed: '' });
  });
});
