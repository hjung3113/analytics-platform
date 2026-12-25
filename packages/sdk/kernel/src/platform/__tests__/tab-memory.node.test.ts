import { describe, expect, it } from 'vitest';
import { createTabMemory, type ShownEntry, type TabGeneration, type TabPlace, type TabRecord } from '../tab-memory';

// Who owns what a live tab keeps, and when its records end (#4523).
const NOW: TabGeneration = { owner: 'store:u1', session: 'store:u1:1', renewal: 'r1' };
const AT: ShownEntry = { tab: 'a', main: 'trend', side: null, scopeId: 'MEM' };
const MAIN: TabPlace = { tab: 'a', place: 'main', screen: 'trend' };
const record = (scopeId: string | null = 'MEM'): TabRecord => ({ ended: false, scopeId });

function start(generation = NOW) {
  const memory = createTabMemory();
  memory.enter(generation);
  const seen = memory.of(generation);
  const main = record();
  seen.arrive(AT);
  seen.records.put(MAIN, main);
  /** Whether the record goes on, and whether its place still tells it. */
  const state = () => [main.ended ? 'ended' : 'live', memory.of(generation).records.read(MAIN) === main ? 'kept' : 'gone'];
  return { memory, seen, main, state };
}

describe('the address arrives', () => {
  it.each<[string, ShownEntry | null, string[]]>([
    ['at the same tab', AT, ['live', 'kept']],
    ['at the same screen with a side screen', { ...AT, side: 'log' }, ['live', 'kept']],
    ['at another tab', { ...AT, tab: 'b', main: 'other', scopeId: 'FAB' }, ['live', 'kept']],
    ['at another menu in the same tab', { ...AT, main: 'other' }, ['ended', 'gone']],
    ['at the same screen in another Scope', { ...AT, scopeId: 'FAB' }, ['ended', 'kept']],
    ['at an address that cannot be read yet, or the board', null, ['live', 'kept']],
  ])('%s', (_name, entry, after) => {
    const { seen, state } = start();
    seen.arrive(entry);
    expect(state()).toEqual(after);
  });

  it('ends the record of a side screen that was closed or replaced, and not the one beside it', () => {
    for (const side of [null, 'other']) {
      const { seen, state } = start(), log = record();
      seen.arrive({ ...AT, side: 'log' });
      seen.records.put({ tab: 'a', place: 'side', screen: 'log' }, log);
      seen.arrive({ ...AT, side });
      expect([log.ended, ...state()]).toEqual([true, 'live', 'kept']);
    }
  });

  it('back in the first Scope does not bring its record back to life', () => {
    const { seen, state } = start();
    seen.arrive({ ...AT, scopeId: 'FAB' });
    seen.arrive(AT);
    expect(state()).toEqual(['ended', 'kept']);
  });
});

describe('a place has one record', () => {
  it('and another one ends the last', () => {
    const { seen, state, main } = start(), next = record();
    seen.records.put(MAIN, main);
    expect(state()).toEqual(['live', 'kept']);
    seen.records.put(MAIN, next);
    expect([...state(), seen.records.read(MAIN) === next, next.ended]).toEqual(['ended', 'gone', true, false]);
  });

  it('of its own tab', () => {
    const { seen, state } = start();
    seen.records.put({ ...MAIN, tab: 'b' }, record());
    expect(state()).toEqual(['live', 'kept']);
  });
});

describe('the list of tabs', () => {
  const hold = (open: string[], closed: string[] = []) => ({ open: new Set(open), closed: new Set(closed) });
  it.each<[string, ReturnType<typeof hold>, string[]]>([
    ['has the tab', hold(['a', 'b']), ['live', 'kept']],
    ['has it among the closed ones, from where it can be opened again', hold(['b'], ['a']), ['live', 'kept']],
    ['has it no more', hold(['b'], ['c']), ['ended', 'gone']],
  ])('%s', (_name, tabs, after) => {
    const { seen, state } = start();
    seen.arrive({ ...AT, tab: 'b' });
    seen.hold(tabs);
    expect(state()).toEqual(after);
  });

  it.each<[string, [ShownEntry | null, string?], string[]]>([
    ['the board is shown', [null], ['ended', 'gone']],
    ['an unread address of another tab is shown', [null, 'b'], ['ended', 'gone']],
    ['an unread address of the tab itself is shown', [null, 'a'], ['live', 'kept']],
  ])('that has the tab no more while %s', (_name, shown, after) => {
    const { seen, state } = start();
    seen.arrive(...shown);
    expect(state()).toEqual(['live', 'kept']);
    seen.hold(hold(['c']));
    expect(state()).toEqual(after);
  });

  it('that is a step behind the address ends nothing of the shown tab', () => {
    const { seen, state } = start();
    seen.hold(hold(['b']));
    expect(state()).toEqual(['live', 'kept']);
  });

  it.each<[string, ReturnType<typeof hold>[], ShownEntry | null, string | undefined, string[]]>([
    ['M2: that has the shown tab no more ends its record when another tab is shown', [hold(['b'])], { ...AT, tab: 'b' }, undefined, ['ended', 'gone']],
    ['M2: also when the board is shown', [hold(['b'])], null, undefined, ['ended', 'gone']],
    ['M3: that is followed by one with the tab ends nothing', [hold(['b']), hold(['a', 'b'])], { ...AT, tab: 'b' }, undefined, ['live', 'kept']],
    ['M4: that has the tab ends nothing on the board', [hold(['a'])], null, undefined, ['live', 'kept']],
    ['M4: nor at an address that is still being read', [hold(['a'])], null, 'b', ['live', 'kept']],
  ])('%s', (_name, lists, entry, tab, after) => {
    const { seen, state } = start();
    for (const list of lists) seen.hold(list);
    expect(state()).toEqual(['live', 'kept']);
    seen.arrive(entry, tab);
    expect(state()).toEqual(after);
  });
});

describe('the generation', () => {
  it.each<[string, TabGeneration, string[]]>([
    ['is the same', NOW, ['live', 'kept']],
    ['is a renewal of the session, whose screen can still ask what it held', { ...NOW, renewal: 'r2' }, ['ended', 'kept']],
    ['is of another person or adapter', { owner: 'store:u2', session: 'store:u2:1', renewal: 'r2' }, ['ended', 'gone']],
  ])('%s', (_name, next, after) => {
    const { memory, main } = start();
    memory.enter(next);
    expect([main.ended ? 'ended' : 'live', memory.of(next).records.read(MAIN) === main ? 'kept' : 'gone']).toEqual(after);
  });

  it('is of another saved view store, which counts as another adapter: its records are over for good, also when the first store comes back', () => {
    const { memory, seen, main } = start(), other = { owner: '1:u1', session: '1:u1:1', renewal: 'r2' }, back = { owner: '2:u1', session: '2:u1:1', renewal: 'r3' };
    memory.enter(other);
    expect([main.ended, memory.of(other).records.read(MAIN), seen.records.read(MAIN)]).toEqual([true, null, null]);
    memory.enter(back);
    expect([memory.of(back).records.read(MAIN), seen.records.read(MAIN)]).toEqual([null, null]);
  });

  it('that is over changes nothing and is told nothing', () => {
    const { memory, seen } = start(), next = { ...NOW, renewal: 'r2' }, now = record();
    memory.enter(next);
    memory.of(next).records.put(MAIN, now);
    seen.arrive({ ...AT, main: 'other' });
    seen.hold({ open: new Set(), closed: new Set() });
    seen.records.put(MAIN, record());
    expect([now.ended, seen.records.read(MAIN), memory.of(next).records.read(MAIN)]).toEqual([false, null, now]);
  });

  it('keeps drafts and seen screens through a renewal, and a new session finds none, also before it is committed', () => {
    const { memory, seen } = start();
    expect([memory.of({ ...NOW, renewal: 'r2' }).drafts === seen.drafts, memory.of({ ...NOW, renewal: 'r2' }).recents === seen.recents]).toEqual([true, true]);
    const other = memory.of({ ...NOW, session: 'store:u1:2', renewal: 'r3' });
    expect([other.drafts === seen.drafts, other.recents === seen.recents]).toEqual([false, false]);
  });
});
