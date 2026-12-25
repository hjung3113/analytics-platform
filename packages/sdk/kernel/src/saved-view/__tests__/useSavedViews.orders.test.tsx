import { useState } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId, type MenuViewPanels, type SavedViewSupport, type TableViewState } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useSavedViewPanels, useSavedViewSupport } from '../../index';
import { useHostPlatform, useMainTab, useSavedViews, useSavedViewTableState, useTabKey, type SavedViews } from '../../host';
import { createFakeSavedViewStore, memoryStorage, noContext, testAdapter, testSavedView, testSession, testSpace } from '../../testing';

// What a live tab saves over (#4523), in generated orders of what the person, a colleague, the server and the host do. Three things hold in each:
// (i) nobody else's value is replaced unless this screen showed it or the person was told; (ii) nobody conflicts with oneself, but for `excused`;
// (iii) a chart this person saved is not dropped by their own later save.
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
let shown: { panels: MenuViewPanels | null; make: (panels: MenuViewPanels | null) => void };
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
  shown = { panels, make };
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

type Part = 'q' | 'p' | 't';
const stored = (store: Store): Record<Part, string> => {
  const row = store.rows.get('chart')!;
  if (row.kind !== 'menu-view') throw new Error('no menu view');
  return { q: new URLSearchParams(row.page as [string, string][]).get('q') ?? '', p: JSON.stringify(row.panels?.instances.map(({ id }) => id) ?? []), t: JSON.stringify(row.tables ?? {}) };
};
const madeIn = (panels: string) => (JSON.parse(panels) as string[]).filter(id => id.startsWith('made'));

const ACTS = {
  shown: ['edit', 'editToStored', 'editBack', 'make', 'save', 'leave', 'pick', 'renew', 'read', 'rename', 'scope'],
  hidden: ['return', 'returnFirst', 'close'],
  always: ['answer', 'page', 'theirCondition', 'theirSameCondition', 'theirPanels', 'theirGroups', 'theirNoGroups', 'store'],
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
  /** What each of the two stores holds that somebody else saved and this screen has not shown: single values, and a copy as a whole. */
  const sideOf = (store: Store) => ({ store, write: store.update.bind(store), colleague: false, unseen: [] as { part: Part; value: string }[], unshown: null as { groups: boolean } | null, told: false });
  const sides = [sideOf(createFakeSavedViewStore([viewOf('one', '1')])), sideOf(createFakeSavedViewStore([viewOf('two', '5')]))] as const;
  sides[1].unseen = Object.entries(stored(sides[1].store)).map(([part, value]) => ({ part: part as Part, value }));
  sides[1].unshown = { groups: true };
  let side: ReturnType<typeof sideOf> = sides[0];
  /** What the store was sent and has not answered, and the panels of each save that was pressed and has no answer yet, one that waits for another included. */
  const waiting: (() => Promise<void>)[] = [];
  const pressed: { panels: string }[] = [];
  for (const of of sides) {
    of.store.update = (...args) => new Promise(done => {
      if (of !== side) wrong.push('sent to a store that was replaced');
      const [, patch] = args;
      waiting.push(async () => {
        const before = stored(of.store), result = await of.write(...args), after = stored(of.store);
        if (result.ok) {
          for (const { part, value } of of.unseen) if (before[part] === value && after[part] !== value) wrong.push(`(i) replaced unseen: ${part}`);
          if (of.unshown && 'panels' in patch && JSON.stringify(before) !== JSON.stringify(after)) wrong.push('(i) replaced a copy that was never shown as a whole');
          if (!of.told && madeIn(before.p).some(id => !madeIn(after.p).includes(id))) wrong.push('(iii) dropped an own saved chart');
          Object.assign(of, { unseen: of.unseen.filter(({ part }) => before[part] === after[part]), unshown: null, told: false });
        }
        done(result);
      });
    });
  }

  let address = `/mars/${MENU}?v=1&q=1`, hidden = false, closed = false, count = 0, scope = false;
  /** Where a conflict with oneself is allowed: a save was on its way when the view was handed out anew and its record could not go on. */
  let excused = false;
  const conditions = ['1'];
  const q = () => new URLSearchParams((hidden ? address : window.location.search).split('?')[1]).get('q') ?? '';
  const edit = (value: string) => { conditions.push(value); return move(() => { platform.setPage({ q: value }); }); };
  const theirs = async (patch: Parameters<Store['update']>[1], part: Part) => {
    const was = stored(side.store)[part];
    await side.write('chart', patch, { expectedVersion: side.store.rows.get('chart')!.version });
    side.colleague = true;
    const value = stored(side.store)[part];
    if (value === was) return;
    side.unshown = { groups: side.unshown?.groups === true || part === 't' };
    side.unseen = [...side.unseen.filter(other => other.part !== part), { part, value }];
  };
  const tell = (of: typeof side) => { Object.assign(of, { unseen: [], unshown: null, told: true }); };
  const land = async () => { await act(async () => { await waiting.shift()!(); }); await quiet(); };
  const comesBack = async (withPage: boolean) => {
    // The view hands out what is stored, which is not what a save on its way took, or the tab was closed and has no record.
    if (waiting.length > 0 && (closed || pressed.some(({ panels }) => panels !== stored(side.store).p))) excused = true;
    outlet = withPage;
    await move(() => { tabs.activate('a', address); });
    hidden = false;
    closed = false;
  };
  const acts: Record<Act, () => unknown> = {
    edit: () => edit(`e${count}`),
    editToStored: () => edit(stored(side.store).q),
    editBack: () => edit(conditions.at(-2) ?? '1'),
    make: () => move(() => { shown.make(charts(...(shown.panels?.instances.map(({ id }) => id) ?? []), `made${count}`)); }),
    save: () => {
      const of = side, mine = { panels: JSON.stringify(shown.panels?.instances.map(({ id }) => id) ?? []) };
      pressed.push(mine);
      return move(() => {
        void views.saveToSelected().then(result => {
          pressed.splice(pressed.indexOf(mine), 1);
          if (result.ok || result.reason !== 'conflict') return;
          if (!of.colleague && !excused) wrong.push('(ii) conflicted with oneself');
          if (!hidden) tell(of);
        });
      });
    },
    answer: () => (waiting.length > 0 ? land() : undefined),
    leave: async () => { address = window.location.pathname + window.location.search; await move(() => { tabs.open('b', `/mars/${MENU}?v=1&q=zz`); }); hidden = true; },
    close: () => { act(() => { tabs.forget('a'); }); closed = true; },
    return: () => comesBack(true),
    returnFirst: () => comesBack(false),
    page: () => { if (outlet) return undefined; outlet = true; return move(() => { redraw(); }); },
    pick: async () => { if (waiting.length > 0) return; await move(() => { void views.select('chart'); }); tell(side); },
    renew: () => { if (waiting.length > 0) excused = true; return move(() => { listeners.forEach(listener => listener()); }); },
    scope: () => { if (waiting.length > 0) excused = true; scope = !scope; return move(() => { platform.setGlobal({ scopeId: scope ? 'MEM2' : 'MEM' }); }); },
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
    store: async () => { side = side === sides[0] ? sides[1] : sides[0]; await move(() => { drawn.rerender(tree(side.store)); }); },
  };
  /** Takes what the screen shows now off what it has not shown. */
  const look = () => {
    if (hidden) return;
    const now: Record<Part, string | null> = { q: q(), p: outlet ? JSON.stringify(shown.panels?.instances.map(({ id }) => id) ?? []) : null, t: JSON.stringify({ rows: tableKept }) }, held = stored(side.store);
    side.unseen = side.unseen.filter(({ part, value }) => now[part] !== value);
    if (side.unshown && now.q === held.q && now.p === held.p && (!side.unshown.groups || now.t === held.t)) side.unshown = null;
  };
  const run = async (next: Act) => {
    if (hidden ? (ACTS.shown as readonly Act[]).includes(next) : (ACTS.hidden as readonly Act[]).includes(next)) return;
    if (!outlet && (next === 'make' || next === 'save' || next === 'pick')) return;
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

describe('an overwrite in generated orders (#4523)', () => {
  it('goes against none of the three in every order of make, save, answer, leave and return up to six steps', { timeout: 60_000 }, async () => {
    const { played, failed } = await playAll(smallOrders(6));
    expect(failed).toBe('');
    expect(played).toBe(507);
  });

  it.each([1000, 2000, 3000])('goes against none of the three in the orders drawn from %d', { timeout: 60_000 }, async seed => {
    expect(await playAll(drawnOrders(seed, 200))).toEqual({ played: 200, failed: '' });
  });
});
