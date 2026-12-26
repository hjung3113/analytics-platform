import { describe, expect, it } from 'vitest';
import { createTabMemory, screenName, type TabEntry, type TabGeneration, type WorkPlace } from '../tab-memory';

// The transitions of what a live tab remembers (#4523). Each row starts from two tabs that both keep work and a «최근 본 화면» row.
const FIRST = screenName('first', {}), SECOND = screenName('second', {}), OTHER = screenName('second', { id: '1' });
const NOW: TabGeneration = { session: 's1', renewal: 's1:0' };
const MAIN: WorkPlace = { tab: 'a', place: 'main', screen: FIRST, scopeId: 'MEM' }, SIDE: WorkPlace = { tab: 'a', place: 'side', screen: SECOND, scopeId: 'MEM' };
const LEFT_WITH: Extract<TabEntry, { kind: 'menu' }> = { kind: 'menu', tab: 'a', main: FIRST, side: SECOND, scopeId: 'MEM' };
const IN_B: Extract<TabEntry, { kind: 'menu' }> = { kind: 'menu', tab: 'b', main: FIRST, side: null, scopeId: 'MEM' };
const session = {} as never;
const OWNER = { session, place: 'p' };

/** Tab `a` holds work in both places, with a row each, and `b` is shown. */
function left(unsaved = true) {
  let asks = 0;
  const store = createTabMemory({ register: () => { asks += 1; return () => { asks -= 1; }; } });
  store.enter(NOW);
  const detach = store.attach();
  const memory = store.of(NOW), main = {}, side = {};
  memory.arrive(LEFT_WITH);
  memory.work.put(MAIN, main, 'main work', unsaved, true);
  memory.work.put(SIDE, side, 'side work', unsaved, true);
  for (const place of ['main', 'side'] as const) {
    const rows = memory.recents.of(place, 'a');
    rows.own(OWNER);
    rows.leave(OWNER, { id: place, step: '', conditions: '', global: {} as never, page: [] });
  }
  memory.arrive(IN_B);
  memory.work.leave(MAIN, main);
  memory.work.leave(SIDE, side);
  const kept = (of = memory) => ({
    work: [of.work.read(MAIN), of.work.read(SIDE)].map(value => value !== undefined),
    seen: (['main', 'side'] as const).map(place => of.recents.of(place, 'a').read(OWNER).length > 0),
  });
  return { store, memory, detach, main, side, kept, asks: () => asks > 0 };
}
const ALL = [true, true], NONE = [false, false], MAIN_ONLY = [true, false], SIDE_ONLY = [false, true];

describe('an entry of a tab that is not shown', () => {
  it.each<[string, TabEntry, work: boolean[], seen: boolean[], loses: boolean]>([
    ['the same screens', LEFT_WITH, ALL, ALL, false],
    ['no side screen', { ...LEFT_WITH, side: null }, MAIN_ONLY, MAIN_ONLY, true],
    ['another side screen', { ...LEFT_WITH, side: FIRST }, MAIN_ONLY, ALL, true],
    ['the side menu at other route params', { ...LEFT_WITH, side: OTHER }, MAIN_ONLY, ALL, true],
    ['another main screen', { ...LEFT_WITH, main: SECOND }, SIDE_ONLY, ALL, true],
    ['another Scope (ends without asking)', { ...LEFT_WITH, scopeId: 'MEM2' }, NONE, ALL, false],
    ['unread short address without side (asks, ends nothing yet)', { kind: 'short', tab: 'a', main: FIRST, side: null }, ALL, ALL, true],
    ['unread share link (asks for all, ends nothing yet)', { kind: 'share', tab: 'a' }, ALL, ALL, true],
    ['board (asks nothing, ends nothing)', { kind: 'none', tab: 'a' }, ALL, ALL, false],
    ['a third tab', { kind: 'menu', tab: 'c', main: SECOND, side: null, scopeId: 'MEM' }, ALL, ALL, false],
  ])('%s', (_name, entry, work, seen, loses) => {
    const { memory, kept } = left();
    expect(memory.loses(entry)).toBe(loses);
    // Asking changes nothing: a refused move ends here.
    expect(kept()).toEqual({ work: ALL, seen: ALL });
    memory.arrive(entry);
    expect(kept()).toEqual({ work, seen });
  });

  it('asks about work that a reload would lose only, and not about a closed tab', () => {
    expect(left(false).memory.loses({ ...LEFT_WITH, side: null })).toBe(false);
    const { memory } = left();
    memory.hold({ open: new Set(['b']), closed: new Set(['a']) });
    expect(memory.loses({ ...LEFT_WITH, side: null })).toBe(false);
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

it.each<[string, TabGeneration, seen: boolean[]]>([
  ['the same session renewed', { session: 's1', renewal: 's1:1' }, ALL],
  ['another adapter, person or session snapshot', { session: 's2', renewal: 's2:0' }, NONE],
])('%s: a read of the new generation finds nothing before it is committed', (_name, next, seen) => {
  const { store, memory, kept, main, asks } = left();
  const drafts = memory.drafts.of('a');
  const later = store.of(next);
  expect(kept(later)).toEqual({ work: NONE, seen });
  expect(later.drafts.of('a') === drafts).toBe(seen === ALL);
  store.enter(next);
  store.attach();
  expect(asks()).toBe(false);
  // What belonged to the one before writes nothing any more.
  memory.work.put(MAIN, main, 'late', true, false);
  memory.work.put(MAIN, {}, 'late', true, true);
  expect([kept().work, kept(later).work, asks()]).toEqual([NONE, NONE, false]);
});

describe('the work of one mount', () => {
  it('a late answer changes the work it left, and nothing once the work is gone or another mount has it', () => {
    const { memory, main, side, asks } = left();
    memory.work.put(MAIN, main, 'saved', false, false);
    memory.work.put(SIDE, side, 'saved', false, false);
    expect([memory.work.read(MAIN), asks()]).toEqual(['saved', false]);
    memory.arrive({ ...LEFT_WITH, side: null });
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
    memory.arrive({ ...LEFT_WITH, main: SECOND });
    memory.work.put(MAIN, again, 'main work', true, true);
    expect(memory.work.read(MAIN)).toBeUndefined();
  });
});
