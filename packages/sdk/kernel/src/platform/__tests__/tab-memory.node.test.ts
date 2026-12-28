import { describe, expect, it } from 'vitest';
import { emptyGlobal } from '@ap/contracts';
import { readTabStamp } from '../tab-stamp';
import type { NavigationGuard } from '../navigationGuard';
import { createTabMemory, screenName, type EntryPlace, type Place, type PlaceDestination, type TabEntry, type TabGeneration, type WorkLoses, type WorkPlace } from '../tab-memory';

// The transitions of what a live tab remembers (#4523). Each row starts from two tabs that both keep work and a «최근 본 화면» row.
const FIRST = screenName('first', {}), SECOND = screenName('second', {}), OTHER = screenName('second', { id: '1' });
const NOW: TabGeneration = { user: 'u1', session: 's1', renewal: 's1:0' };
const DEST_A: PlaceDestination = { global: { ...emptyGlobal, scopeId: 'MEM', from: '2026-09-01T00:00:00', to: '2026-09-02T00:00:00' }, page: [['step', '1']] };
const DEST_COND: PlaceDestination = { global: { ...emptyGlobal, scopeId: 'MEM', from: '2026-09-02T00:00:00', to: '2026-09-03T00:00:00' }, page: [['step', '1']] };
const DEST_PAGE: PlaceDestination = { global: { ...emptyGlobal, scopeId: 'MEM', from: '2026-09-01T00:00:00', to: '2026-09-02T00:00:00' }, page: [['step', '2']] };
const losesOnCond: WorkLoses = dest => dest === null || dest.global.from !== DEST_A.global.from;
const losesOnPage: WorkLoses = dest => dest === null || dest.page[0]?.[1] !== DEST_A.page[0]?.[1];
const entryPlace = (screen: string, scopeId: string | null = 'MEM', destination: PlaceDestination = DEST_A): EntryPlace => ({ screen, scopeId, destination });
const sideMap = (...entries: readonly (readonly [Place, EntryPlace])[]): ReadonlyMap<Place, EntryPlace> => new Map(entries);
const MAIN: WorkPlace = { tab: 'a', place: 'main', screen: FIRST, scopeId: 'MEM' }, SIDE: WorkPlace = { tab: 'a', place: 'side:side', screen: SECOND, scopeId: 'MEM' };
const LEFT_WITH: Extract<TabEntry, { kind: 'menu' }> = { kind: 'menu', tab: 'a', main: entryPlace(FIRST), sides: sideMap(['side:side', entryPlace(SECOND)]) };
const IN_B: Extract<TabEntry, { kind: 'menu' }> = { kind: 'menu', tab: 'b', main: entryPlace(FIRST), sides: sideMap() };
const session = {} as never;
const OWNER = { session, place: 'p' };

/** Tab `a` holds work in both places, with a row each, and `b` is shown. */
function left(unsaved = true, loses: { main?: WorkLoses; side?: WorkLoses } = {}) {
  // Read when it is asked, as the real guard does.
  const asked = new Set<Parameters<NavigationGuard['register']>[0]>();
  const store = createTabMemory({
    register: read => { asked.add(read); return () => { asked.delete(read); }; },
    recheck: () => {},
  });
  store.enter(NOW);
  const detach = store.attach();
  const memory = store.of(NOW), main = {}, side = {};
  memory.arrive(LEFT_WITH);
  const facts = { made: unsaved ? 'costly' as const : null, heldBy: null, graph: null, lifetime: {} };
  memory.work.put(MAIN, main, 'main work', unsaved, true, loses.main, facts);
  memory.work.put(SIDE, side, 'side work', unsaved, true, loses.side, facts);
  for (const place of ['main', 'side:side'] as const) {
    const rows = memory.recents.of(place, 'a');
    rows.own(OWNER);
    rows.leave(OWNER, { id: place, step: '', conditions: '', global: {} as never, page: [] });
  }
  memory.arrive(IN_B);
  memory.work.leave(MAIN, main);
  memory.work.leave(SIDE, side);
  const kept = (of = memory) => ({
    work: [of.work.read(MAIN), of.work.read(SIDE)].map(value => value !== undefined),
    seen: (['main', 'side:side'] as const).map(place => of.recents.of(place, 'a').read(OWNER).length > 0),
  });
  return { store, memory, detach, main, side, kept, asks: () => [...asked].some(read => read().unload !== false), navGuard: () => asked.size > 0 };
}
const ALL = [true, true], NONE = [false, false], MAIN_ONLY = [true, false], SIDE_ONLY = [false, true];

describe('an entry of a tab that is not shown', () => {
  it.each<[string, TabEntry, work: boolean[], seen: boolean[], loses: boolean]>([
    ['the same screens', LEFT_WITH, ALL, ALL, false],
    ['no side screen', { ...LEFT_WITH, sides: sideMap() }, MAIN_ONLY, MAIN_ONLY, true],
    ['another side screen', { ...LEFT_WITH, sides: sideMap(['side:side', entryPlace(FIRST)]) }, MAIN_ONLY, ALL, true],
    ['the side menu at other route params', { ...LEFT_WITH, sides: sideMap(['side:side', entryPlace(OTHER)]) }, MAIN_ONLY, ALL, true],
    ['another main screen', { ...LEFT_WITH, main: entryPlace(SECOND) }, SIDE_ONLY, ALL, true],
    ['another main Scope only (asks and ends main work only)', { ...LEFT_WITH, main: entryPlace(FIRST, 'MEM2') }, SIDE_ONLY, ALL, true],
    ['another side Scope only (asks and ends side work only)', { ...LEFT_WITH, sides: sideMap(['side:side', entryPlace(SECOND, 'MEM2')]) }, MAIN_ONLY, ALL, true],
    ['another Scope on both places (asks and ends both)', { ...LEFT_WITH, main: entryPlace(FIRST, 'MEM2'), sides: sideMap(['side:side', entryPlace(SECOND, 'MEM2')]) }, NONE, ALL, true],
    ['unread short address without side (asks, ends nothing yet)', { kind: 'short', tab: 'a', main: FIRST, sides: sideMap() }, ALL, ALL, true],
    ['unread share link (asks for all, ends nothing yet)', { kind: 'share', tab: 'a' }, ALL, ALL, true],
    ['board (asks nothing, ends nothing)', { kind: 'none', tab: 'a' }, ALL, ALL, false],
    ['a third tab', { kind: 'menu', tab: 'c', main: entryPlace(SECOND), sides: sideMap() }, ALL, ALL, false],
  ])('%s', (_name, entry, work, seen, loses) => {
    const { memory, kept } = left();
    expect(memory.loses(entry)).toBe(loses);
    // Asking changes nothing: a refused move ends here.
    expect(kept()).toEqual({ work: ALL, seen: ALL });
    memory.arrive(entry);
    expect(kept()).toEqual({ work, seen });
  });

  it.each<[string, TabEntry, { main?: WorkLoses; side?: WorkLoses }, boolean]>([
    ['other main conditions when loses returns true', { ...LEFT_WITH, main: entryPlace(FIRST, 'MEM', DEST_COND) }, { main: losesOnCond }, true],
    ['other main conditions when loses only checks page', { ...LEFT_WITH, main: entryPlace(FIRST, 'MEM', DEST_COND) }, { main: losesOnPage }, false],
    ['other main page when loses checks page', { ...LEFT_WITH, main: entryPlace(FIRST, 'MEM', DEST_PAGE) }, { main: losesOnPage }, true],
    ['other side conditions when loses checks conditions', { ...LEFT_WITH, sides: sideMap(['side:side', entryPlace(SECOND, 'MEM', DEST_COND)]) }, { side: losesOnCond }, true],
    ['other side page when loses checks page', { ...LEFT_WITH, sides: sideMap(['side:side', entryPlace(SECOND, 'MEM', DEST_PAGE)]) }, { side: losesOnPage }, true],
    ['unread short address of same main screen when loses(null) is true', { kind: 'short', tab: 'a', main: FIRST, sides: sideMap(['side:side', entryPlace(SECOND)]) }, { main: losesOnCond }, true],
    ['unread short address of same main screen without loses function', { kind: 'short', tab: 'a', main: FIRST, sides: sideMap(['side:side', entryPlace(SECOND)]) }, {}, false],
  ])('address-only difference (%s): asks=%s and keeps work in memory on arrival', (_name, entry, loses, asks) => {
    const { memory, kept } = left(true, loses);
    expect(memory.loses(entry)).toBe(asks);
    if (asks) {
      memory.giveUp(entry);
      expect(memory.loses(entry)).toBe(false);
    }
    memory.arrive(entry);
    // Surviving panels must come back: same screen & Scope stays in memory.
    expect(kept().work).toEqual(ALL);
  });

  it('a Scope change on the shown screen never asks, and each place keeps its own Scope', () => {
    const { memory, kept } = left();
    memory.arrive(LEFT_WITH);
    const mainMount = {}, sideMount = {};
    memory.work.put(MAIN, mainMount, 'main work', true, true);
    memory.work.put(SIDE, sideMount, 'side work', true, true);
    // Drawn work never asks on a Scope change.
    const mainChanged: TabEntry = { ...LEFT_WITH, main: entryPlace(FIRST, 'MEM2') };
    expect(memory.loses(mainChanged)).toBe(false);
    memory.arrive(mainChanged);
    expect(kept().work).toEqual(SIDE_ONLY);
  });

  it('asks about work that a reload would lose, and asks on losing history of a closed tab while keeping unload and latest address prompt-free', () => {
    expect(left(false).memory.loses({ ...LEFT_WITH, sides: sideMap() })).toBe(false);
    const { memory, asks, navGuard } = left(true, { main: losesOnPage });
    memory.hold({ open: new Set(['b']), closed: new Set(['a']) });
    // Unload does not ask for a closed tab, while navigation guard stays registered for losing history entries.
    expect([asks(), navGuard()]).toEqual([false, true]);
    expect(memory.loses(LEFT_WITH)).toBe(false);
    expect(memory.loses({ ...LEFT_WITH, sides: sideMap() })).toBe(true);
    expect(memory.loses({ ...LEFT_WITH, main: entryPlace(FIRST, 'MEM', DEST_PAGE) })).toBe(true);
    expect(memory.loses({ kind: 'short', tab: 'a', main: FIRST, sides: sideMap(['side:side', entryPlace(SECOND)]) })).toBe(true);
  });

  it('closing a tab whose work was already given up (G) keeps it given up until reopened', () => {
    const { memory, asks, navGuard } = left(true, { main: losesOnPage });
    const losing: TabEntry = { ...LEFT_WITH, main: entryPlace(FIRST, 'MEM', DEST_PAGE) };
    memory.giveUp(losing);
    expect(memory.loses(losing)).toBe(false);
    memory.hold({ open: new Set(['b']), closed: new Set(['a']) });
    expect([asks(), memory.loses(losing)]).toEqual([false, false]);
    // Reopening at the latest address clears the givenUp mark.
    memory.arrive(LEFT_WITH);
    memory.hold({ open: new Set(['a', 'b']), closed: new Set() });
    memory.arrive(IN_B);
    expect([navGuard(), memory.loses(losing)]).toEqual([true, true]);
  });
});

it('a closed tab keeps its work and loses what was seen; the work goes with its row of the closed list', () => {
  const { memory, kept, asks } = left();
  expect(asks()).toBe(true);
  memory.close('a');
  memory.hold({ open: new Set(['b']), closed: new Set(['a']) });
  expect([kept(), asks()]).toEqual([{ work: ALL, seen: NONE }, false]);
  memory.hold({ open: new Set(['a', 'b']), closed: new Set() });
  expect([kept(), asks()]).toEqual([{ work: ALL, seen: NONE }, true]);
  memory.hold({ open: new Set(['b']), closed: new Set() });
  expect([kept(), asks()]).toEqual([{ work: NONE, seen: NONE }, false]);
});

it('a host that is taken down asks about nothing, also when a screen leaves after it', () => {
  const { memory, detach, main, asks } = left();
  detach();
  memory.work.leave(MAIN, main);
  expect(asks()).toBe(false);
});

it.each<[string, TabGeneration, work: boolean[], seen: boolean[]]>([
  ['the same session renewed (permission revision)', { user: 'u1', session: 's1', renewal: 's1:1' }, ALL, ALL],
  ['the same person on a new session snapshot', { user: 'u1', session: 's2', renewal: 's2:0' }, ALL, NONE],
  ['another adapter or person', { user: 'u2', session: 's2', renewal: 's2:0' }, NONE, NONE],
])('%s: reads and writes follow the three lifetimes', (_name, next, work, seen) => {
  const { store, memory, kept, main, asks } = left();
  const drafts = memory.drafts.of('a');
  const later = store.of(next);
  expect(kept(later)).toEqual({ work, seen });
  expect(later.drafts.of('a') === drafts).toBe(seen === ALL);
  store.enter(next);
  store.attach();
  expect(asks()).toBe(work === ALL);
  // A drawn write from the old generation is always refused; a late non-drawn write of the same user/adapter still reaches the work it left.
  expect(memory.work.put(MAIN, {}, 'late-drawn', true, true)).toBe(false);
  expect(memory.work.put(MAIN, main, 'late', true, false)).toBe(work === ALL);
  expect([kept().work, kept(later).work, asks()]).toEqual([work, work, work === ALL]);
});

it('enter on a renewal marks drawn work as not drawn so the next mount takes it and old leave does not drop it', () => {
  const { store, memory, asks } = left();
  const m1 = {};
  memory.arrive(LEFT_WITH);
  memory.work.put(MAIN, m1, 'mine', true, true);
  const renewed: TabGeneration = { user: 'u1', session: 's1', renewal: 's1:1' };
  const next = store.of(renewed);
  // Before enter: same user already reads the kept work on first render.
  expect(next.work.read(MAIN)).toBe('mine');
  store.enter(renewed);
  // Old mount's cleanup leave runs after enter: must not drop kept work.
  memory.work.leave(MAIN, m1);
  expect(next.work.read(MAIN)).toBe('mine');
  // Because it is marked not drawn, it asks via the guard until the new mount draws it.
  expect(asks()).toBe(true);
});

it('a late send of an earlier person or adapter never reaches the next person\'s work at the same place', () => {
  const { store, memory } = left();
  const nextGen: TabGeneration = { user: 'u2', session: 's2', renewal: 's2:0' };
  store.enter(nextGen);
  const next = store.of(nextGen);
  let received = 0;
  next.arrive(LEFT_WITH);
  next.work.put(MAIN, {}, 'u2 work', true, true);
  next.work.attach(MAIN, () => { received += 1; return true; });
  expect(memory.work.send(MAIN, 'late-from-u1')).toBe(false);
  expect(received).toBe(0);
});

describe('the work of one mount', () => {
  it('a late answer changes the work it left, and nothing once the work is gone or another mount has it', () => {
    const { memory, main, side, asks } = left();
    memory.work.put(MAIN, main, 'saved', false, false);
    memory.work.put(SIDE, side, 'saved', false, false);
    expect([memory.work.read(MAIN), asks()]).toEqual(['saved', false]);
    memory.arrive({ ...LEFT_WITH, sides: sideMap() });
    memory.work.put(SIDE, side, 'late', true, false);
    expect(memory.work.read(SIDE)).toBeUndefined();
    memory.work.put(MAIN, {}, 'theirs', true, true);
    memory.work.put(MAIN, main, 'late', false, false);
    expect(memory.work.read(MAIN)).toBe('theirs');
  });

  it('a screen taken down and up in one tick keeps its work, and one the address already left does not bring it back', () => {
    const { memory } = left(), again = {};
    memory.arrive(LEFT_WITH);
    memory.work.put(MAIN, again, 'main work', true, true);
    memory.work.leave(MAIN, again);
    memory.work.put(MAIN, again, 'main work', true, true);
    expect(memory.work.read(MAIN)).toBe('main work');
    memory.arrive({ ...LEFT_WITH, main: entryPlace(SECOND) });
    memory.work.put(MAIN, again, 'main work', true, true);
    expect(memory.work.read(MAIN)).toBeUndefined();
  });
});

describe('kept work whose view was deleted (#4854)', () => {
  const STORE = {}, NEXT = {};
  const factsOf = (heldBy: string | null, losesAlone = true) => {
    const alone = { made: losesAlone ? 'costly' as const : null, heldBy: null, graph: null, lifetime: {} };
    return { ...alone, made: null, heldBy, alone: { value: 'main work', unsaved: losesAlone, facts: alone } };
  };
  function held(by: string | null = 'v', losesAlone = true) {
    const tabs = left(false);
    tabs.store.serve(STORE);
    tabs.memory.work.put(MAIN, tabs.main, 'main work', false, true, undefined, factsOf(by, losesAlone));
    tabs.memory.work.leave(MAIN, tabs.main);
    return { ...tabs, work: tabs.memory.work };
  }
  it('asks until an answer newer than the delete has the view, and again once that one is deleted', () => {
    const { work, asks } = held();
    expect(asks()).toBe(false);
    work.startDelete(STORE, 'v')({ ok: true, value: { version: 3 } });
    expect(asks()).toBe(true);
    work.viewRead(STORE, 'v', 3);
    expect(asks()).toBe(true);
    work.viewRead(STORE, 'v', 4);
    expect(asks()).toBe(false);
    work.startDelete(STORE, 'v')({ ok: true, value: { version: 5 } });
    expect(asks()).toBe(true);
  });
  it('an older delete that is answered late changes nothing', () => {
    const { work, asks } = held();
    work.viewRead(STORE, 'v', 3);
    work.startDelete(STORE, 'v')({ ok: true, value: { version: 2 } });
    expect(asks()).toBe(false);
    work.startDelete(STORE, 'v')({ ok: true, value: { version: 4 } });
    work.startDelete(STORE, 'v')({ ok: true, value: { version: 2 } });
    work.viewRead(STORE, 'v', 3);
    expect(asks()).toBe(true);
  });
  it('asks no more once a late save moved the work to another view', () => {
    const { memory, asks, main } = held();
    memory.work.attach(MAIN, () => memory.work.put(MAIN, main, 'main work', false, false, undefined, factsOf('w')));
    memory.work.startDelete(STORE, 'v')({ ok: true, value: { version: 3 } });
    expect(asks()).toBe(true);
    memory.work.send(MAIN, 'saved');
    expect(asks()).toBe(false);
  });
  it.each<[string, string | null, boolean]>([['another view holds it', 'w', true], ['no view holds it', null, true], ['nothing costly goes with the view', 'v', false]])('asks nothing where %s', (_name, by, losesAlone) => {
    const { work, asks } = held(by, losesAlone);
    work.startDelete(STORE, 'v')({ ok: true, value: { version: 3 } });
    expect(asks()).toBe(false);
  });
  it('a delete in a store the host no longer reads from says nothing, and a new store starts without deletes', () => {
    const { work, asks, store } = held();
    work.startDelete(STORE, 'v')({ ok: true, value: { version: 3 } });
    store.serve(NEXT);
    store.reconcile();
    expect(asks()).toBe(false);
    work.startDelete(STORE, 'v')({ ok: true, value: { version: 3 } });
    expect(asks()).toBe(false);
  });
  it('a renewed session starts without deletes', () => {
    const { work, asks, store } = held();
    work.startDelete(STORE, 'v')({ ok: true, value: { version: 3 } });
    const renewed = { ...NOW, renewal: 's1:1' };
    store.enter(renewed);
    const next = store.of(renewed), mount = {};
    next.arrive(LEFT_WITH);
    next.work.put(MAIN, mount, 'again', false, true, undefined, factsOf('v'));
    next.arrive(IN_B);
    next.work.leave(MAIN, mount);
    expect(asks()).toBe(false);
  });
  it('hidden work whose view this window deleted keeps the leave warning and its value across a renewal, while untouched work does not (#4746)', () => {
    const { work, asks, store } = held();
    work.startDelete(STORE, 'v')({ ok: true, value: { version: 3 } });
    expect(asks()).toBe(true);
    const renewed: TabGeneration = { ...NOW, renewal: 's1:1' };
    const next = store.of(renewed);
    // Even before enter commits, the renewed generation reads the lost-holder work and drops untouched SIDE.
    expect(next.work.read(MAIN)).toBe('main work');
    const sideBeforeCommit = next.work.read(SIDE);
    store.enter(renewed);
    store.reconcile();
    expect(asks()).toBe(true);
    expect(sideBeforeCommit).toBeUndefined();
    expect(next.work.read(MAIN)).toBe('main work');
    expect(next.work.read(SIDE)).toBeUndefined();
    expect(next.work.isDeleted('v')).toBe(false);
    // Earlier generation messages cannot undo the warning.
    work.viewRead(STORE, 'v', 4);
    expect(asks()).toBe(true);
    // Another renewal still keeps it. Another owner clears it.
    const renewed2: TabGeneration = { ...NOW, renewal: 's1:2' };
    store.enter(renewed2);
    store.reconcile();
    expect(asks()).toBe(true);
    expect(store.of(renewed2).work.read(MAIN)).toBe('main work');
    const otherPerson: TabGeneration = { user: 'u2', session: 's2', renewal: 's2:0' };
    store.enter(otherPerson);
    store.reconcile();
    expect(asks()).toBe(false);
    expect(store.of(otherPerson).work.read(MAIN)).toBeUndefined();
  });
  it.each(['restore', 'store replacement'])('settled work stays Mine after: %s', end => {
    const { work, asks, store } = held();
    work.startDelete(STORE, 'v')({ ok: true, value: { version: 3 } });
    const renewed = { ...NOW, renewal: 's1:1' };
    store.enter(renewed);
    store.reconcile();
    expect(asks()).toBe(true);
    const next = store.of(renewed);
    next.work.viewRead(STORE, 'v', 3);
    expect(asks()).toBe(true);
    if (end === 'restore') next.work.viewRead(STORE, 'v', 4);
    else {
      store.serve(NEXT);
      store.reconcile();
    }
    expect(asks()).toBe(true);
    expect(next.work.read(MAIN)).toBe('main work');
    store.enter({ ...renewed, renewal: 's1:2' });
    expect(store.of({ ...renewed, renewal: 's1:2' }).work.read(MAIN)).toBe('main work');
  });

  it('clears an unanswered delete only on a read started after the delete ended', () => {
    const { work, asks, store } = held();
    work.viewRead(STORE, 'v', 1);
    const end = work.startDelete(STORE, 'v');
    const renewed = { ...NOW, renewal: 's1:1' };
    store.enter(renewed);
    store.reconcile();
    const next = store.of(renewed).work;
    const early = next.readStarted(STORE);
    expect(end({ ok: false, reason: 'unavailable' })).toBe(true);
    next.viewRead(STORE, 'v', 1, early);
    expect(asks()).toBe(true);
    next.viewRead(STORE, 'v', 1, next.readStarted(STORE));
    expect(asks()).toBe(false);
  });

  function overlapping() {
    const { work, store, asks } = held();
    work.viewRead(STORE, 'v', 1);
    const first = work.startDelete(STORE, 'v');
    const generation = { ...NOW, renewal: 's1:1' };
    store.enter(generation);
    store.reconcile();
    const next = store.of(generation).work;
    const second = next.startDelete(STORE, 'v');
    return { first, second, next, asks };
  }
  const refused = { ok: false, reason: 'forbidden' } as const;
  const lost = { ok: false, reason: 'unavailable' } as const;
  const succeeded = { ok: true, value: { version: 3 } } as const;

  it.each(['success', 'refusal'] as const)('the second delete can answer %s before the first one', outcome => {
    const { first, second, next, asks } = overlapping();
    second(outcome === 'success' ? succeeded : refused);
    expect(asks()).toBe(true);
    expect(next.isDeleted('v')).toBe(outcome === 'success');
    first(outcome === 'success' ? refused : succeeded);
    expect(next.isDeleted('v')).toBe(true);
    expect(asks()).toBe(true);
  });

  it('a read started between a lost first reply and a refused second reply cannot clear the warning', () => {
    const { first, second, next, asks } = overlapping();
    first(lost);
    const early = next.readStarted(STORE);
    next.viewRead(STORE, 'v', 2, early);
    expect.soft(asks()).toBe(true);
    second(refused);
    next.viewRead(STORE, 'v', 2, early);
    expect.soft(asks()).toBe(true);
    next.viewRead(STORE, 'v', 2, next.readStarted(STORE));
    expect(asks()).toBe(false);
  });

  it('a newer rename counts only if the readable list started after the unanswered delete ended', () => {
    const { work, store, asks } = held();
    work.viewRead(STORE, 'v', 1);
    const end = work.startDelete(STORE, 'v');
    const generation = { ...NOW, renewal: 's1:1' };
    store.enter(generation);
    store.reconcile();
    const next = store.of(generation).work;
    const early = next.readStarted(STORE);
    next.viewRead(STORE, 'v', 2, early);
    expect.soft(asks()).toBe(true);
    end(lost);
    next.viewRead(STORE, 'v', 3, early);
    expect.soft(asks()).toBe(true);
    next.viewRead(STORE, 'v', 3, next.readStarted(STORE));
    expect(asks()).toBe(false);
  });

  it.each([
    ['older than the restored view', { ok: true, value: { version: 3 } }, false],
    ['without a version', { ok: true, value: null }, false],
    ['newer than the restored view', { ok: true, value: { version: 5 } }, true],
  ] as const)('after the undo of one delete, the other request’s success %s', (_, answer, deleted) => {
    const { first, second, next, asks } = overlapping();
    first(succeeded);
    expect.soft(next.isDeleted('v')).toBe(true);
    next.viewRead(STORE, 'v', 4);
    expect.soft(asks()).toBe(false);
    const third = next.startDelete(STORE, 'v');
    second(answer);
    expect(next.isDeleted('v')).toBe(deleted);
    third(refused);
    expect(next.isDeleted('v')).toBe(deleted);
    expect(asks()).toBe(deleted);
  });

  it('late deletes cannot affect another person’s or another store’s arrangements', () => {
    const { work, asks, store } = held();
    const end = work.startDelete(STORE, 'v');
    store.serve(NEXT);
    expect(end({ ok: true, value: { version: 2 } })).toBeNull();
    const endNext = work.startDelete(NEXT, 'v');
    const firstUserAgain = { ...NOW, session: 's3', renewal: 's3:0' };
    store.enter({ user: 'u2', session: 's2', renewal: 's2:0' });
    store.enter(firstUserAgain);
    expect(endNext({ ok: true, value: { version: 2 } })).toBeNull();
    const next = store.of(firstUserAgain).work;
    expect(next.isDeleted('v')).toBe(false);
    expect(next.read(MAIN)).toBeUndefined();
    expect(asks()).toBe(false);
  });

  it('an undone delete before a renewal leaves the work held by the view', () => {
    const { work, asks, store } = held();
    work.startDelete(STORE, 'v')({ ok: true, value: { version: 3 } });
    work.viewRead(STORE, 'v', 4);
    expect(asks()).toBe(false);
    const renewed = { ...NOW, renewal: 's1:1' };
    store.enter(renewed);
    expect(store.of(renewed).work.read(MAIN)).toBeUndefined();
  });
});

describe('whether the shown tab has unsaved work in a place', () => {
  const both = ({ memory }: ReturnType<typeof left>) => (['main', 'side:side'] as const).map(place => memory.unsaved.read(place, 'made'));

  it('says it for the screens the address shows, and tells who listens when it changes', () => {
    const one = left(), { memory, main, side } = one;
    let told = 0;
    const stop = memory.unsaved.subscribe(() => { told += 1; });
    const after = (change: () => void) => { const before = told; change(); return [...both(one), told > before]; };
    expect(both(one)).toEqual([false, false]);
    expect(after(() => { memory.arrive(LEFT_WITH); })).toEqual([true, true, true]);
    expect(after(() => { memory.work.put(MAIN, main, 'saved', false, true); })).toEqual([false, true, true]);
    expect(after(() => { memory.work.put(SIDE, side, 'made', true, true); })).toEqual([false, true, true]);
    expect(after(() => { memory.arrive({ kind: 'none', tab: 'a' }); })).toEqual([false, false, true]);
    expect(after(() => { memory.arrive({ ...LEFT_WITH, sides: sideMap(['side:side', entryPlace(OTHER)]) }); })).toEqual([false, false, true]);
    stop();
    expect(after(() => { memory.arrive(IN_B); })[2]).toBe(false);
  });

  it('keeps what a screen tells of itself per place, and tells only a change', () => {
    const { memory } = left();
    let told = 0;
    memory.unsaved.subscribe(() => { told += 1; });
    memory.unsaved.note('side:side', 'unapplied', true);
    memory.unsaved.note('side:side', 'unapplied', true);
    expect([memory.unsaved.read('side:side', 'unapplied'), memory.unsaved.read('main', 'unapplied'), memory.unsaved.read('side:side', 'viewOpen'), told]).toEqual([true, false, false, 1]);
    memory.unsaved.note('side:side', 'unapplied', false);
    expect([memory.unsaved.read('side:side', 'unapplied'), told]).toEqual([false, 2]);
  });

  it('is false for a generation that is over', () => {
    const one = left();
    one.memory.arrive(LEFT_WITH);
    one.store.enter({ user: 'u1', session: 's1', renewal: 's1:1' });
    expect(both(one)).toEqual([false, false]);
  });
});

describe('multiple side screen places by id (2.13)', () => {
  const SIDE_B: WorkPlace = { tab: 'a', place: 'side:b', screen: OTHER, scopeId: 'MEM' };
  const TWO_SIDES: Extract<TabEntry, { kind: 'menu' }> = {
    kind: 'menu', tab: 'a', main: entryPlace(FIRST),
    sides: sideMap(['side:side', entryPlace(SECOND)], ['side:b', entryPlace(OTHER)]),
  };

  function withTwoSides() {
    const store = createTabMemory({ register: () => () => {}, recheck: () => {} });
    store.enter(NOW);
    store.attach();
    const memory = store.of(NOW);
    const mMain = {}, mSide = {}, mB = {};
    memory.arrive(TWO_SIDES);
    memory.work.put(MAIN, mMain, 'main work', true, true);
    memory.work.put(SIDE, mSide, 'side work', true, true);
    memory.work.put(SIDE_B, mB, 'b work', true, true);
    const stores = {
      main: memory.recents.of('main', 'a'),
      side: memory.recents.of('side:side', 'a'),
      b: memory.recents.of('side:b', 'a'),
    };
    for (const [key, recent] of Object.entries(stores)) {
      recent.own(OWNER);
      recent.leave(OWNER, { id: key, step: '', conditions: '', global: {} as never, page: [] });
    }
    return { memory, stores };
  }

  it('ending one side id leaves the other id work and recents, and drops the gone id recents from the map and mounted reader', () => {
    const { memory, stores } = withTwoSides();
    expect([memory.work.read(SIDE), memory.work.read(SIDE_B)]).toEqual(['side work', 'b work']);
    let notified = 0;
    stores.b.subscribe(() => { notified += 1; });

    memory.arrive({ ...TWO_SIDES, sides: sideMap(['side:side', entryPlace(SECOND)]) });
    expect([memory.work.read(SIDE), memory.work.read(SIDE_B)]).toEqual(['side work', undefined]);
    // Mounted reader of the dropped store sees an empty list and was notified.
    expect([stores.b.read(OWNER), notified]).toEqual([[], 1]);
    // The dropped place was removed from the map, so a new lookup gets a fresh store.
    expect(memory.recents.of('side:b', 'a')).not.toBe(stores.b);
    // The surviving side id and main keep their recents and store identity.
    expect(memory.recents.of('side:side', 'a')).toBe(stores.side);
    expect(stores.side.read(OWNER)).toHaveLength(1);
    expect(stores.main.read(OWNER)).toHaveLength(1);

    // Ending the first side id leaves the second id intact.
    const second = withTwoSides();
    second.memory.arrive({ ...TWO_SIDES, sides: sideMap(['side:b', entryPlace(OTHER)]) });
    expect([second.memory.work.read(SIDE), second.memory.work.read(SIDE_B)]).toEqual([undefined, 'b work']);
    expect([second.stores.side.read(OWNER), second.stores.b.read(OWNER).length]).toEqual([[], 1]);
  });

  it('board and share end nothing by gone id and keep both side recents', () => {
    const { memory, stores } = withTwoSides();
    memory.arrive({ kind: 'none', tab: 'a' });
    memory.arrive({ kind: 'share', tab: 'a' });
    expect([memory.work.read(SIDE), memory.work.read(SIDE_B)]).toEqual(['side work', 'b work']);
    expect([stores.side.read(OWNER).length, stores.b.read(OWNER).length]).toEqual([1, 1]);
  });

  it('closing a tab empties and drops the recent screens of all its places', () => {
    const { memory, stores } = withTwoSides();
    memory.close('a');
    expect([stores.main.read(OWNER), stores.side.read(OWNER), stores.b.read(OWNER)]).toEqual([[], [], []]);
    expect(memory.recents.of('main', 'a')).not.toBe(stores.main);
    expect(memory.recents.of('side:side', 'a')).not.toBe(stores.side);
    expect(memory.recents.of('side:b', 'a')).not.toBe(stores.b);
  });
});

describe('tab display state (#4754)', () => {
  const SIDE_SAME: WorkPlace = { tab: 'a', place: 'side:side', screen: FIRST, scopeId: 'MEM' };
  const SIDE_B_SAME: WorkPlace = { tab: 'a', place: 'side:b', screen: FIRST, scopeId: 'MEM' };
  const TAB_B: WorkPlace = { tab: 'b', place: 'main', screen: FIRST, scopeId: 'MEM' };
  const OTHER_SCREEN: WorkPlace = { tab: 'a', place: 'main', screen: SECOND, scopeId: 'MEM' };
  const OTHER_SCOPE: WorkPlace = { tab: 'a', place: 'main', screen: FIRST, scopeId: 'MEM2' };
  const TWO_SAME_SIDES: Extract<TabEntry, { kind: 'menu' }> = {
    kind: 'menu',
    tab: 'a',
    main: entryPlace(FIRST),
    sides: sideMap(['side:side', entryPlace(FIRST)], ['side:b', entryPlace(FIRST)]),
  };

  function setup() {
    const asked = new Set<Parameters<NavigationGuard['register']>[0]>();
    const store = createTabMemory({
      register: read => { asked.add(read); return () => { asked.delete(read); }; },
      recheck: () => {},
    });
    store.enter(NOW);
    const detach = store.attach();
    const memory = store.of(NOW);
    memory.arrive(TWO_SAME_SIDES);
    return {
      store,
      memory,
      detach,
      asks: () => [...asked].some(read => read().unload !== false),
      navGuard: () => asked.size > 0,
    };
  }

  it('isolates display state by tab, place (including two sides of the same menu), screen, Scope and workspace key', () => {
    const { memory } = setup();
    const m1 = {}, m2 = {}, ms1 = {}, ms2 = {}, mb = {};
    memory.display.enter(MAIN, m1);
    memory.display.enter(MAIN, m2);
    memory.display.enter(SIDE_SAME, ms1);
    memory.display.enter(SIDE_B_SAME, ms2);
    memory.display.enter(TAB_B, mb);
    memory.display.put(MAIN, m1, 'ws-1', { fronts: ['a'], chosen: ['a'] });
    memory.display.put(MAIN, m2, 'ws-2', { fronts: ['b'], chosen: ['b'] });
    memory.display.put(SIDE_SAME, ms1, 'ws-1', { fronts: ['side-1'], chosen: ['side-1'] });
    memory.display.put(SIDE_B_SAME, ms2, 'ws-1', { fronts: ['side-b'], chosen: ['side-b'] });
    memory.display.put(TAB_B, mb, 'ws-1', { fronts: ['tab-b'], chosen: ['tab-b'] });

    expect(memory.display.read(MAIN, 'ws-1')).toEqual({ fronts: ['a'], chosen: ['a'] });
    expect(memory.display.read(MAIN, 'ws-2')).toEqual({ fronts: ['b'], chosen: ['b'] });
    expect(memory.display.read(SIDE_SAME, 'ws-1')).toEqual({ fronts: ['side-1'], chosen: ['side-1'] });
    expect(memory.display.read(SIDE_B_SAME, 'ws-1')).toEqual({ fronts: ['side-b'], chosen: ['side-b'] });
    expect(memory.display.read(TAB_B, 'ws-1')).toEqual({ fronts: ['tab-b'], chosen: ['tab-b'] });
    expect(memory.display.read(OTHER_SCREEN, 'ws-1')).toBeUndefined();
    expect(memory.display.read(OTHER_SCOPE, 'ws-1')).toBeUndefined();

    // Clearing one key leaves the other keys and places intact.
    memory.display.put(MAIN, m1, 'ws-1', undefined);
    expect(memory.display.read(MAIN, 'ws-1')).toBeUndefined();
    expect(memory.display.read(MAIN, 'ws-2')).toEqual({ fronts: ['b'], chosen: ['b'] });
    expect(memory.display.read(SIDE_SAME, 'ws-1')).toEqual({ fronts: ['side-1'], chosen: ['side-1'] });
  });

  it('ends display state when the place shows another screen or Scope, when a side closes, or when the tab closes (not on board or tab switch)', () => {
    const { memory } = setup();
    const mMain = {}, mSide = {}, mSideB = {};
    memory.display.enter(MAIN, mMain);
    memory.display.enter(SIDE_SAME, mSide);
    memory.display.enter(SIDE_B_SAME, mSideB);
    memory.display.put(MAIN, mMain, 'ws-1', 'main-front');
    memory.display.put(SIDE_SAME, mSide, 'ws-1', 'side-front');
    memory.display.put(SIDE_B_SAME, mSideB, 'ws-1', 'side-b-front');

    // Switching to another tab or to the board keeps all places of tab `a`, even after leave.
    memory.arrive(IN_B);
    memory.arrive({ kind: 'none', tab: 'a' });
    expect([
      memory.display.read(MAIN, 'ws-1'),
      memory.display.read(SIDE_SAME, 'ws-1'),
      memory.display.read(SIDE_B_SAME, 'ws-1'),
    ]).toEqual(['main-front', 'side-front', 'side-b-front']);

    // Returning with a different screen on `main` ends only `main` and revokes its write permission.
    memory.arrive({ ...TWO_SAME_SIDES, main: entryPlace(SECOND) });
    expect([
      memory.display.read(MAIN, 'ws-1'),
      memory.display.read(SIDE_SAME, 'ws-1'),
      memory.display.read(SIDE_B_SAME, 'ws-1'),
    ]).toEqual([undefined, 'side-front', 'side-b-front']);
    expect(memory.display.put(MAIN, mMain, 'ws-1', 'after-screen-change')).toBe(false);

    // Changing Scope on `side:side` ends only `side:side` and revokes its write permission.
    memory.arrive({ ...TWO_SAME_SIDES, sides: sideMap(['side:side', entryPlace(FIRST, 'MEM2')], ['side:b', entryPlace(FIRST)]) });
    expect([
      memory.display.read(SIDE_SAME, 'ws-1'),
      memory.display.read(SIDE_B_SAME, 'ws-1'),
    ]).toEqual([undefined, 'side-b-front']);
    expect(memory.display.put(SIDE_SAME, mSide, 'ws-1', 'after-scope-change')).toBe(false);

    // Closing the tab while the owner has not called `leave` yet immediately revokes its write permission (C4).
    memory.arrive(IN_B);
    memory.close('a');
    expect(memory.display.read(SIDE_B_SAME, 'ws-1')).toBeUndefined();
    expect(memory.display.put(SIDE_B_SAME, mSideB, 'ws-1', 'late-before-leave')).toBe(false);
    expect(memory.display.read(SIDE_B_SAME, 'ws-1')).toBeUndefined();

    memory.display.leave(SIDE_B_SAME, mSideB);
    expect(memory.display.put(SIDE_B_SAME, mSideB, 'ws-1', 'late-after-leave')).toBe(false);
    expect(memory.display.read(SIDE_B_SAME, 'ws-1')).toBeUndefined();
    memory.arrive(TWO_SAME_SIDES);
    expect(memory.display.put(SIDE_B_SAME, mSideB, 'ws-1', 'late-after-reopen')).toBe(false);
    expect(memory.display.read(SIDE_B_SAME, 'ws-1')).toBeUndefined();
    const mReopened = {};
    memory.display.enter(SIDE_B_SAME, mReopened);
    expect(memory.display.put(SIDE_B_SAME, mReopened, 'ws-1', 'fresh')).toBe(true);
    expect(memory.display.read(SIDE_B_SAME, 'ws-1')).toBe('fresh');

    // Dropping a hidden tab via `hold` ends both its values and its write permission.
    memory.arrive(IN_B);
    memory.hold({ open: new Set(['b']), closed: new Set() });
    expect(memory.display.read(SIDE_B_SAME, 'ws-1')).toBeUndefined();
    expect(memory.display.put(SIDE_B_SAME, mReopened, 'ws-1', 'after-hold-drop')).toBe(false);
  });

  it('lives for the session (survives renewal, ends on session change)', () => {
    const { store, memory } = setup();
    const mount = {};
    memory.display.enter(MAIN, mount);
    memory.display.put(MAIN, mount, 'ws-1', 'kept');

    const renewed: TabGeneration = { user: 'u1', session: 's1', renewal: 's1:1' };
    const renewedMem = store.of(renewed);
    expect(renewedMem.display.read(MAIN, 'ws-1')).toBe('kept');
    store.enter(renewed);
    expect(renewedMem.display.read(MAIN, 'ws-1')).toBe('kept');

    const otherSession: TabGeneration = { user: 'u1', session: 's2', renewal: 's2:0' };
    const otherMem = store.of(otherSession);
    expect(otherMem.display.read(MAIN, 'ws-1')).toBeUndefined();
    store.enter(otherSession);
    expect(memory.display.read(MAIN, 'ws-1')).toBeUndefined();
    expect(memory.display.put(MAIN, mount, 'ws-1', 'late')).toBe(false);
    expect(otherMem.display.read(MAIN, 'ws-1')).toBeUndefined();
  });

  it('never triggers the navigation guard and never shows in unsaved', () => {
    const { memory, asks, navGuard } = setup();
    const m1 = {}, m2 = {};
    memory.display.enter(MAIN, m1);
    memory.display.enter(SIDE_SAME, m2);
    memory.display.put(MAIN, m1, 'ws-1', 'kept');
    memory.display.put(SIDE_SAME, m2, 'ws-1', 'kept-side');

    expect(asks()).toBe(false);
    expect(navGuard()).toBe(false);
    expect(memory.loses({ ...TWO_SAME_SIDES, main: entryPlace(SECOND), sides: sideMap() })).toBe(false);
    expect(memory.unsaved.read('main', 'made')).toBe(false);
    expect(memory.unsaved.read('side:side', 'made')).toBe(false);
    memory.arrive(IN_B);
    expect(asks()).toBe(false);
    expect(navGuard()).toBe(false);
  });
});

describe('records held through a pane home', () => {
  it.each<[string, string, (caseOf: ReturnType<typeof besideCase>) => void]>([
    ['S beside H, H beside J, S evicted, H reopened, back to J', 'chain', (caseOf: ReturnType<typeof besideCase>) => {
      const { memory, source, host, next, at, put, hold, shows } = caseOf;
      put();
      memory.arrive(shows(host));
      hold([host], [source], [host]);
      const pane = { ...at, drawnAt: { tab: host, place: 'side:p' } } satisfies WorkPlace;
      const mount = {};
      memory.display.enter(pane, mount);
      expect(memory.display.put(pane, mount, 'chart', 'front')).toBe(true);
      const recent = memory.recents.of(at.place, at.tab);
      recent.own(OWNER);
      recent.leave(OWNER, { id: 'chart', step: '', conditions: '', global: emptyGlobal, page: [] });
      const kept = () => [memory.work.read(at), memory.display.read(at, 'chart'), recent.read(OWNER).map(row => row.id)];

      const inNext = { ...shows(next), sides: sideMap(['side:p2', shows(host).sides.get('side:p')!]) };
      const hostPane = { tab: host, side: 'p', screen: shows(host).sides.get('side:p')! };
      const nextPane = { ...hostPane, tab: next, side: 'p2' };
      const sourceMain = { tab: source, side: null, screen: shows(source).main };
      memory.arrive(inNext);
      memory.hold({ open: new Set([next]), closed: new Set([host, source]), panes: [hostPane, nextPane, sourceMain] });
      const p2 = { ...at, drawnAt: { tab: next, place: 'side:p2' } } satisfies WorkPlace;
      const m2 = {};
      expect(memory.work.read(p2)).toBe('panels');
      expect(memory.work.put(p2, m2, 'panels', true, true)).toBe(true);
      expect(memory.display.put(pane, mount, 'chart', 'late')).toBe(false);
      const closeP2 = { ...inNext, sides: sideMap() };
      expect(memory.loses(closeP2)).toBe(false);

      memory.hold({ open: new Set([next]), closed: new Set([host]), panes: [hostPane, nextPane] });
      expect(memory.unsaved.read('side:p2', 'made')).toBe(true);
      expect(memory.loses(closeP2)).toBe(false);
      expect(kept()).toEqual(['panels', 'front', ['chart']]);

      memory.arrive(shows(host));
      hold([host, next], [], [host]);
      expect(memory.work.put(p2, m2, 'late', true, true)).toBe(false);
      expect(memory.unsaved.read('side:p', 'made')).toBe(true);
      expect(memory.loses({ ...shows(host), sides: sideMap() })).toBe(true);
      expect(kept()).toEqual(['panels', 'front', ['chart']]);

      memory.arrive(inNext);
      memory.hold({ open: new Set([next, host]), closed: new Set(), panes: [nextPane] });
      expect(memory.unsaved.read('side:p2', 'made')).toBe(true);
      expect(memory.loses(closeP2)).toBe(true);
      expect(kept()).toEqual(['panels', 'front', ['chart']]);
    }],
    ['a closed source without a holder ends', 'unheld', ({ memory, put, at, source, host, hold }) => {
      put(false);
      hold([host], [source], []);
      expect(memory.work.read(at)).toBe('panels');
      hold([host], [], []);
      expect(memory.work.read(at)).toBe('panels');
      memory.arrive({ kind: 'none', tab: host });
      hold([host], [], []);
      expect(memory.work.read(at)).toBeUndefined();
    }],
    ['an in-flight save reaches the receiver at the new drawing', 'save', ({ memory, at, put, host }) => {
      put();
      const pane = { ...at, drawnAt: { tab: host, place: 'side:p' } } satisfies WorkPlace;
      const mount = {};
      expect(memory.work.put(pane, mount, 'panels', true, true)).toBe(true);
      memory.work.attach(pane, answer => memory.work.put(pane, mount, answer, false, true));
      expect(memory.work.send(at, 'saved')).toBe(true);
      expect(memory.work.read(pane)).toBe('saved');
    }],
    ['the drawing asks on reload even with a closed home tab', 'reload', ({ memory, at, put, host, source, hold, asks }) => {
      put();
      hold([host], [source], [host]);
      expect(memory.work.put({ ...at, drawnAt: { tab: host, place: 'side:p' } }, {}, 'panels', true, true)).toBe(true);
      expect(asks()).toBe(true);
    }],
    ['a renewal keeps work and changing people retires all records', 'renewal', ({ store, memory, at, put }) => {
      put();
      memory.display.enter(at, {});
      const renewed = { ...NOW, renewal: 's1:2' };
      store.enter(renewed);
      expect(store.of(renewed).work.read(at)).toBe('panels');
      const another: TabGeneration = { user: 'u2', session: 's2', renewal: 's2:1' };
      store.enter(another);
      expect(store.of(another).work.read(at)).toBeUndefined();
      expect(store.of(another).drafts).not.toBe(memory.drafts);
      expect(store.of(another).recents).not.toBe(memory.recents);
    }],
    ['work of a closed tab stays quiet at a reload after the session of the same person changes', 'closed-renewal', ({ store, memory, at, put, host, source, hold, asks, shows }) => {
      put();
      memory.arrive({ ...shows(host), sides: sideMap() });
      hold([host], [source], []);
      expect(asks()).toBe(false);
      const renewed: TabGeneration = { ...NOW, session: 's2', renewal: 's2:0' };
      store.enter(renewed);
      store.reconcile();
      expect(store.of(renewed).work.read(at)).toBe('panels');
      expect(asks()).toBe(false);
    }],
    ['the shown entry takes priority over the list', 'entry', ({ memory, at, put, host, next, hold, shows }) => {
      put();
      hold([host, next], [], [next]);
      expect(memory.unsaved.read('side:p', 'made')).toBe(true);
      memory.arrive({ ...shows(host), sides: sideMap() });
      hold([host], [], [host]);
      expect(memory.unsaved.read('side:p', 'made')).toBe(false);
    }],
    ['a destination at a different Scope asks before ending hidden work', 'ends', ({ memory, at, put, host }) => {
      put();
      const destination = { kind: 'menu' as const, tab: host, main: entryPlace(OTHER), sides: sideMap(['side:p', { ...entryPlace(FIRST, 'MEM2'), home: { tab: at.tab, side: null } }]) };
      expect(memory.loses(destination)).toBe(true);
      expect(memory.work.read(at)).toBe('panels');
      memory.giveUp(destination);
      memory.arrive(destination);
      expect(memory.work.read(at)).toBeUndefined();
    }],
    ['a destination whose conditions would lose hidden work asks before arrival', 'hurts', ({ memory, at, put, host, shows }) => {
      put(true, losesOnCond);
      const destination = { ...shows(host), sides: sideMap(['side:p', { ...entryPlace(FIRST, 'MEM', DEST_COND), home: { tab: at.tab, side: null } }]) };
      expect(memory.loses(destination)).toBe(true);
      expect(memory.work.read(at)).toBe('panels');
    }],
    ['a former drawing cannot publish over the drawing at its home', 'late', ({ memory, at, put, mount }) => {
      put();
      memory.display.enter(at, mount);
      expect(memory.display.put(at, mount, 'chart', 'late')).toBe(false);
      expect(memory.work.put(at, mount, 'late', true, true)).toBe(false);
      expect(memory.work.read(at)).toBe('panels');
    }],
    ['taking down the drawing while its entry still shows it retires its work', 'leave', ({ memory, at, put, host }) => {
      put();
      const pane = { ...at, drawnAt: { tab: host, place: 'side:p' } } satisfies WorkPlace;
      const mount = {};
      expect(memory.work.put(pane, mount, 'panels', false, true)).toBe(true);
      memory.work.leave(pane, mount);
      expect(memory.work.read(at)).toBeUndefined();
    }],
    ['closing the tab with the drawing clears display and recent screens at its home', 'close', ({ memory, at, put, host, hold }) => {
      put(false);
      const pane = { ...at, drawnAt: { tab: host, place: 'side:p' } } satisfies WorkPlace;
      const mount = {};
      hold([host], [at.tab], [host]);
      memory.display.enter(pane, mount);
      expect(memory.display.put(pane, mount, 'chart', 'kept')).toBe(true);
      const recent = memory.recents.of(at.place, at.tab);
      recent.own(OWNER);
      recent.leave(OWNER, { id: 'chart', step: '', conditions: '', global: emptyGlobal, page: [] });
      memory.close(host);
      expect(memory.display.read(pane, 'chart')).toBeUndefined();
      expect(recent.read(OWNER)).toEqual([]);
      expect(memory.work.read(at)).toBe('panels');
    }],
    ['a malformed pointer cannot claim another screen’s work', 'broken', ({ memory, at, put, host, shows }) => {
      put();
      const stored = { apTab: { v: 1, owner: 'owner', tab: host, side: [{ menuId: 'first', params: {}, query: '', id: 'p', home: { tab: at.tab, side: 0 } }] } };
      const pane = readTabStamp(stored)?.side[0];
      expect(pane?.id).toBe('p');
      memory.arrive({ ...shows(host), sides: sideMap(['side:p', { ...entryPlace(FIRST), home: pane?.screen.home }]) });
      expect(memory.unsaved.read('side:p', 'made')).toBe(false);
    }],
    ['closing a pane leaves its closed holder’s work and drops its recent screens', 'recents', ({ memory, at, put, host, hold, shows }) => {
      put();
      hold([host], [at.tab], [host]);
      const recent = memory.recents.of(at.place, at.tab);
      recent.own(OWNER);
      recent.leave(OWNER, { id: 'chart', step: '', conditions: '', global: emptyGlobal, page: [] });
      memory.arrive({ ...shows(host), sides: sideMap() });
      expect(memory.work.read(at)).toBe('panels');
      expect(recent.read(OWNER)).toEqual([]);
    }],
    ['the two-argument hold keeps closed work and does not ask at reload', 'legacy', ({ memory, put, host, source, at, asks, shows }) => {
      put();
      memory.arrive({ ...shows(host), sides: sideMap() });
      memory.hold({ open: new Set([host]), closed: new Set([source]) });
      expect(memory.work.read(at)).toBe('panels');
      expect(asks()).toBe(false);
    }],
  ])('%s', (_name, id, exercise) => exercise(besideCase(id)));
});

function besideCase(id: string) {
  const source = `${id}-s`, host = `${id}-h`, next = `${id}-j`;
  const asked = new Set<Parameters<NavigationGuard['register']>[0]>();
  const store = createTabMemory({ register: read => { asked.add(read); return () => { asked.delete(read); }; }, recheck: () => {} });
  store.enter(NOW);
  store.attach();
  const memory = store.of(NOW);
  const at: WorkPlace = { ...MAIN, tab: source };
  const side = { ...entryPlace(FIRST), home: { tab: source, side: null } };
  const shows = (tab: string): Extract<TabEntry, { kind: 'menu' }> => ({
    kind: 'menu', tab, main: entryPlace(tab === source ? FIRST : OTHER),
    sides: tab === source ? sideMap() : sideMap(['side:p', side]),
  });
  const mount = {};
  const put = (unsaved = true, loses?: WorkLoses) => {
    memory.arrive(shows(source));
    memory.work.put(at, mount, 'panels', unsaved, true, loses);
    memory.arrive(shows(host));
    memory.work.leave(at, mount);
  };
  const hold = (open: string[], closed: string[], holders: string[]) =>
    memory.hold({ open: new Set(open), closed: new Set(closed), panes: holders.map(tab => ({ tab, side: 'p', screen: side })) });
  return { store, memory, source, host, next, at, mount, put, hold, shows, asks: () => [...asked].some(read => read().unload !== false) };
}

it.each(['another screen', 'another Scope', 'no side'] as const)('does not retain a hidden record listed with %s', kind => {
  const { memory, source, host, shows } = besideCase(`inexact-${kind}`);
  const at = { ...MAIN, tab: source, place: 'side:own' } satisfies WorkPlace;
  const mount = {};
  memory.arrive({ ...shows(source), sides: sideMap(['side:own', entryPlace(FIRST)]) });
  expect(memory.work.put(at, mount, 'panels', true, true)).toBe(true);
  memory.arrive({ ...shows(host), sides: sideMap() });
  memory.work.leave(at, mount);
  const screen = kind === 'another screen' ? entryPlace(SECOND) : entryPlace(FIRST, 'MEM2');
  memory.hold({
    open: new Set([host]), closed: new Set([source]),
    panes: [{ tab: source, side: null, screen: entryPlace(FIRST) }, ...(kind === 'no side' ? [] : [{ tab: source, side: 'own', screen }])],
  });
  expect(memory.work.read(at)).toBeUndefined();
});
