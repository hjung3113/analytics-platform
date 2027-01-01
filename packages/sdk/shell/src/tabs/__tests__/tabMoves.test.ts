import type { PaneScreen } from '@ap/kernel/host';
import { describe, expect, it } from 'vitest';
import { gridOf } from '../../board/boardGrid';
import { moveSheet, setTree } from '../../board/boardModel';
import { closeTab, MAX_LIVE_TABS, onTabs, screensOf, shareOf, showTab, startTabs, withShare, withTree, type LiveTabs, type ShownTab } from '../liveTabs';
import { landMove, planMove, stopOf, type MenuFacts, type TabAction, type TabMove, type TabsState } from '../tabMoves';
import { nameOf, STATES, TABLE, type Action, type Focus, type State, type Write } from './tabTable';

const screen = (menuId: string, query = ''): PaneScreen => ({ menuId, params: {}, query });
const addressOf = ({ menuId, query }: PaneScreen) => `/${menuId}${query}`;
const facts: MenuFacts = { startMenuId: 'start', rowOf: id => (id.endsWith('-detail') ? id.replace('-detail', '') : undefined), addressOf, canMount: () => true };

it.each(['grouped', 'resized'])('duplicates the %s drawing of a promoted tab', arrangement => {
  const tab = 'a';
  const pair = { tab, first: 'b', screens: [screen('b'), screen('c')], sideIds: ['c'] };
  const before = startTabs(null, { tab, screens: [screen('a'), ...pair.screens], sideIds: ['b', 'c'] });
  const promoted = showTab(before, pair);
  const tabs = arrangement === 'grouped'
    ? withTree(promoted, tab, { type: 'group', panes: ['b', 'c'], active: 'c' })
    : withShare(promoted, tab, 61);
  const original = tabs.board.sheets[0];
  const move = planMove({ tabs, shown: pair, last: null }, { do: 'duplicate', id: tab, newId: 'copy' }, facts);
  const sheets = landMove(move, tabs, 'copy', false).tabs!.board.sheets;
  expect(sheets[0]).toEqual(original);
  expect(sheets[1].panes.map(({ id }) => id)).toEqual(['b', 'c']);
  expect(sheets[1].tree).toEqual(original.tree);
  expect(sheets[1].first).toBeUndefined();
  expect(sheets[1].originalPane).toBeUndefined();
});

/** What the entry shows after `move`, as Kernel writes it: a new tab or the shown one arrives at `menu`. */
function carryOut(state: TabsState, move: TabMove, menu: string, { callerGone = false, newId = 'new' } = {}) {
  const { write } = move;
  const shown: ShownTab = write.do === 'show' ? { tab: write.sheet.id, screens: screensOf(write.sheet) }
    : write.do === 'open' ? { tab: newId, screens: [screen(menu)] } : write.do === 'here' ? { tab: state.shown.tab, screens: [screen(menu)] } : state.shown;
  const { tabs, focus } = move.full ? { tabs: state.tabs, focus: null } : landMove(move, state.tabs, shown.tab, callerGone);
  // The list then follows the entry.
  return { tabs: tabs && showTab(tabs, shown), shown, last: shown.screens.length > 0 ? shown : state.last, focus };
}

/** The state that a line of the table writes; the id of a tab is `t` and its place. */
function given({ tabs: text, closed, closedAt, outside, noList }: State): TabsState {
  const read = text.split('|').map((one, at) => ({ id: `t${at + 1}`, at: one.startsWith('*'), entry: one.startsWith('~'), screens: one.replace(/[*~]/, '').split('+').map(menu => screen(menu)) }));
  const [first, ...rest] = read;
  let list = rest.reduce((doc, { id, screens }) => showTab(doc, { tab: id, screens }), startTabs(null, { tab: first.id, screens: first.screens }));
  if (closed) list = { ...list, closed: closed.split(',').map((one, at) => { const [menu, index] = one.split('@'); return { sheet: startTabs(null, { tab: `closed${at + 1}`, screens: [screen(menu)] }).board.sheets[0], index: Number(index) }; }) };
  const on = read.find(one => one.at || one.entry);
  const last = on ? { tab: on.id, screens: on.screens } : null;
  const shown = on?.at ? last! : { tab: closedAt ? 'closed1' : outside ? 'outside' : on!.id, screens: [] };
  return { tabs: noList ? null : showTab(list, shown), shown, last };
}
function asked(action: Action): TabAction {
  switch (action.do) {
    case 'pick': return { do: 'pick', menuId: action.menu, row: action.row };
    case 'resume': return { do: 'resume', address: addressOf(screen(action.menu)) };
    case 'new': return { do: 'new' };
    case 'show': case 'close': return { do: action.do, id: `t${action.tab}` };
    case 'duplicate': return { do: 'duplicate', id: `t${action.tab}`, newId: 'new' };
    case 'reopen': return { do: 'reopen', id: 'closed1', show: action.undo !== 'hidden' };
  }
}
const written = ({ write }: TabMove): Write => (write.do === 'show' && write.replace ? 'swap' : write.do);
const cardsOf = ({ tabs, shown }: { tabs: LiveTabs | null; shown: ShownTab }) => (tabs?.board.sheets.map(sheet => ({ id: sheet.id, screens: screensOf(sheet) })) ?? [{ id: shown.tab, screens: shown.screens }])
  .map(({ id, screens }) => (id !== shown.tab ? '' : shown.screens.length > 0 ? '*' : '~') + screens.map(({ menuId }) => menuId).join('+')).join('|');
function focusOf({ tabs, focus }: ReturnType<typeof carryOut>): Focus {
  if (focus === null) return 'caller';
  if (typeof focus === 'string') return focus;
  return 'side' in focus ? 'side' : `card ${tabs!.board.sheets.findIndex(({ id }) => id === focus.card) + 1}`;
}

describe('where each action leads from each state (#4523)', () => {
  it.each(TABLE.map(row => ({ name: nameOf(row), row })))('$name', ({ row: [name, action, write, after, focus] }) => {
    const state = given(STATES[name]);
    const move = planMove(state, asked(action), facts);
    const menu = 'menu' in action ? action.menu : '';
    const end = carryOut(state, move, menu);
    expect([written(move), cardsOf(end)]).toEqual([write, after]);
    // At these two Kernel gives focus itself: to the title of another page, and to nobody on the same one.
    expect(focusOf(end)).toBe(write === 'here' || write === 'open' ? 'caller' : focus);
    // A question takes focus from who asked, so nobody is left to keep it.
    if (write === 'show' || write === 'swap') expect(focusOf(carryOut(state, move, menu, { callerGone: true }))).toBe(focus === 'caller' ? `card ${after.split('|').findIndex(tab => tab.startsWith('*')) + 1}` : focus);
  });
});

it.each(['full', 'noMenu', 'removed', 'denied', 'shown'] as const)('plans a refused put for %s', condition => {
  const base = given(STATES['two tabs']);
  const shown = condition === 'full' ? { ...base.shown, screens: Array.from({ length: 8 }, () => screen('b')) }
    : condition === 'noMenu' ? { ...base.shown, screens: [] } : base.shown;
  const sourceMenu = screen('a').menuId;
  const move = planMove({ ...base, shown }, { do: 'put', id: condition === 'shown' ? shown.tab : 't1' }, {
    ...facts,
    addressOf: pane => condition === 'removed' && pane.menuId === sourceMenu ? null : addressOf(pane),
    canMount: pane => pane.menuId !== sourceMenu || (condition !== 'removed' && condition !== 'denied'),
  });
  expect(move.write.do).toBe('none');
  expect(move.putBlocked).toBe(condition === 'removed' || condition === 'denied' ? 'unavailable' : condition === 'shown' ? undefined : condition);
  expect(landMove(move, base.tabs, shown.tab, false)).toEqual({ tabs: base.tabs, focus: null });
});

it('refuses to put an addressable, permitted screen that cannot be shown beside another', () => {
  const state = given(STATES['two tabs']);
  const source = state.tabs!.board.sheets[0];
  const [mainOnly] = screensOf(source);
  const admission = { ...facts, canMount: (pane: PaneScreen) => pane.menuId !== mainOnly.menuId };
  const move = planMove(state, { do: 'put', id: source.id }, admission);
  expect(move.write.do).toBe('none');
  expect(move.putBlocked).toBe('unavailable');
  expect(landMove(move, state.tabs, state.shown.tab, false)).toEqual({ tabs: state.tabs, focus: null });
});

describe('the record of a tab, the limit and a list that changed', () => {
  const tabs = (...ids: string[]): LiveTabs => ids.slice(1).reduce((doc, tab) => showTab(doc, { tab, screens: [screen(tab)] }), startTabs(null, { tab: ids[0], screens: [screen(ids[0])] }));
  const split = showTab(showTab(tabs('start', 'b', 'c'), { tab: 'b', screens: [screen('b'), screen('x')] }), { tab: 'c', screens: [screen('c'), screen('y')] });
  /** The list once the entry shows `screens` in `tab`; none stands for an address of no menu, such as the board. */
  const at = (doc: LiveTabs, tab: string, ...screens: PaneScreen[]): TabsState => ({ tabs: showTab(doc, { tab, screens }), shown: { tab, screens }, last: null });
  const full = tabs(...Array.from({ length: MAX_LIVE_TABS }, (_, i) => `t${i}`));
  const start = at(split, 'start', screen('start'));
  const fullAtStart = at(full, 't0', screen('start'));
  // What a menu's name and «이어서» lead to. «새 탭» always opens one, up to the limit.
  it.each<[string, TabsState, 'here' | 'open' | 'full', 'open' | 'here' | 'full']>([
    ['a start screen', start, 'here', 'open'],
    ['a start screen reached from another menu', at(split, 'b', screen('start')), 'open', 'open'],
    ['a start screen with another beside it', at(split, 'start', screen('start'), screen('z')), 'open', 'open'],
    ['a start screen that had another beside it', at(at(split, 'start', screen('start'), screen('z')).tabs!, 'start', screen('start')), 'open', 'open'],
    ['the board in the tab of the start screen', at(start.tabs!, 'start'), 'here', 'open'],
    ['a start screen after Back from the board', at(at(start.tabs!, 'start').tabs!, 'start', screen('start')), 'here', 'open'],
    ['the board in a tab that showed a menu', at(split, 'b'), 'open', 'open'],
    ['the board in a closed tab that showed a menu', at(closeTab(split, 'b')!.tabs, 'b'), 'open', 'open'],
    ['the board in a closed tab of the start screen', at(closeTab(split, 'start')!.tabs, 'start'), 'here', 'open'],
    ['the board in the only tab, which showed no menu yet', { tabs: null, shown: { tab: 'one', screens: [] }, last: null }, 'here', 'here'],
    ['the board in a tab the list does not hold', at(split, 'pasted'), 'here', 'here'],
    ['a menu at the limit', at(full, 't0', screen('t0')), 'full', 'full'],
    // `t0` showed another menu before; the start screen is all that tab `s` showed.
    ['a start screen at the limit', at(tabs('start', ...Array.from({ length: MAX_LIVE_TABS - 1 }, (_, i) => `t${i}`)), 'start', screen('start')), 'here', 'full'],
    ['a used tab at its start screen at the limit', fullAtStart, 'full', 'full'],
    ['a tab the list does not hold, at the limit', at(full, 'pasted'), 'full', 'full'],
  ])('a menu that is not open, from %s', (_name, state, pick, resume) => {
    const to = (action: TabAction) => { const move = planMove(state, action, facts); return move.full ? 'full' : move.write.do; };
    expect([to({ do: 'pick', menuId: 'new' }), to({ do: 'resume', address: '/new' }), to({ do: 'new' })]).toEqual([pick, resume, (state.tabs?.board.sheets.length ?? 0) >= MAX_LIVE_TABS ? 'full' : 'open']);
  });

  it('follows a tab that was moved', () => {
    const { write } = planMove(at(onTabs(split, board => moveSheet(board, 'b', 0)), 'c', screen('c'), screen('y')), { do: 'pick', menuId: 'b' }, facts);
    expect(write).toMatchObject({ do: 'show', sheet: { id: 'b' } });
  });

  it('at the limit gives focus back to the list that asked for a closed tab, and to the card where the undo that asked is gone', () => {
    const state: TabsState = { ...at(full, 't0', screen('t0')) };
    const tabsThen = { ...state.tabs!, closed: closeTab(tabs('x', 'y'), 'x')!.tabs.closed };
    const move = planMove({ ...state, tabs: tabsThen }, { do: 'reopen', id: 'x', show: true }, facts);
    expect([move.full, ...[false, true].map(gone => landMove(move, tabsThen, 't0', gone))]).toEqual([true, { tabs: tabsThen, focus: null }, { tabs: tabsThen, focus: { card: 't0' } }]);
  });

  it('keeps the width of the two screens in a copy', () => {
    const state = at(onTabs(split, board => { const tree = board.sheets.find(({ id }) => id === 'c')!.tree; return tree.type === 'branch' ? setTree(board, 'c', { ...tree, sizes: [30, 70] }) : board; }), 'c', screen('c'), screen('y'));
    const copy = carryOut(state, planMove(state, { do: 'duplicate', id: 'c', newId: 'copy' }, facts), '').tabs!.board.sheets.at(-1)!;
    expect([copy.id, gridOf(copy).layout, shareOf(copy)]).toEqual(['copy', '1x2', 30]);
  });

  it('focuses the matching side pane by id for pick and resume across multiple side screens', () => {
    const wide = showTab(startTabs(null, { tab: 't1', screens: [screen('a'), screen('b'), screen('c')], sideIds: ['p1', 'p2'] }), { tab: 't1', screens: [screen('a'), screen('b'), screen('c')], sideIds: ['p1', 'p2'] });
    const state: TabsState = { tabs: wide, shown: { tab: 't1', screens: [screen('a'), screen('b'), screen('c')], sideIds: ['p1', 'p2'] }, last: null };
    expect(planMove(state, { do: 'pick', menuId: 'c' }, facts).focus).toEqual({ side: 'p2' });
    expect(planMove(state, { do: 'resume', address: '/c' }, facts).focus).toEqual({ side: 'p2' });
  });

  it('changes the list there is once a question is answered, not the one it was asked from', () => {
    const state = at(tabs('a', 'b', 'c'), 'c', screen('c'));
    const move = planMove(state, { do: 'show', id: 'a' }, facts);
    const since = closeTab(state.tabs!, 'b')!.tabs;
    expect(landMove(move, since, 'a', true)).toMatchObject({ tabs: { board: { sheets: [{ id: 'a' }, { id: 'c' }] }, closed: [{ sheet: { id: 'b' } }] }, focus: { card: 'a' } });
  });
});

/**
 * Many walks over random actions, also ones on tabs that are gone. The oracle below reads the rules another way: it lists every place that shows what
 * was asked for and takes the best by its marks, and it counts tabs in plain arrays.
 */
describe('generated walks', () => {
  const MENUS = ['a', 'b', 'c', 'b-detail', 'start'];
  const random = (seed: number) => () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
  type Way = 'pick' | 'resume' | 'new' | 'show' | 'close' | 'duplicate' | 'reopen' | 'restore' | 'board' | 'inside' | 'beside' | 'back';

  function walk(seed: number, seen: Set<string>) {
    const next = random(Math.imul(seed, 0x9e3779b1));
    const one = <T,>(from: readonly T[]): T => from[Math.floor(next() * from.length)];
    let count = 0;
    const first: ShownTab = { tab: 'one', screens: next() < 0.2 ? [] : [screen(one(MENUS))] };
    let state: TabsState = { tabs: null, shown: first, last: first.screens.length > 0 ? first : null };
    const past: ShownTab[] = [first];
    // Some start close to the limit.
    if (seed % 4 === 0 && first.screens.length > 0) state = { ...state, tabs: showTab(Array.from({ length: MAX_LIVE_TABS - 2 }, (_, i) => `m${i}`).reduce((doc, tab) => showTab(doc, { tab, screens: [screen('a', `?m=${tab}`)] }), startTabs(null, first)), first) };
    const move = (shown: ShownTab) => { state = { tabs: state.tabs && showTab(state.tabs, shown), shown, last: shown.screens.length > 0 ? shown : state.last }; };
    for (let step = 0; step < 40; step += 1) {
      const { shown } = state;
      const way = one<Way>(['pick', 'pick', 'pick', 'resume', 'new', 'show', 'close', 'close', 'duplicate', 'reopen', 'restore', 'board', 'inside', 'beside', 'back']);
      // Ways of the page itself: the list only follows them.
      if (way === 'board') { move({ tab: shown.tab, screens: [] }); past.push(state.shown); continue; }
      if (way === 'back') { move(one(past)); continue; }
      if (way === 'inside') { move({ tab: shown.tab, screens: [screen(one(MENUS), one(['', '?v=1']))] }); past.push(state.shown); continue; }
      if (way === 'beside') { if (shown.screens.length > 0) { move({ tab: shown.tab, screens: [shown.screens[0], screen(one(MENUS))] }); past.push(state.shown); } continue; }

      const sheets = state.tabs?.board.sheets ?? [];
      const closed = state.tabs?.closed.map(({ sheet }) => sheet.id) ?? [];
      const known = [...sheets.map(({ id }) => id), ...closed, 'gone'];
      const menu = one(MENUS);
      const newId = `n${count += 1}`;
      const action: TabAction = way === 'pick' ? { do: 'pick', menuId: menu, row: next() < 0.5 } : way === 'resume' ? { do: 'resume', address: addressOf(screen(menu, one(['', '?v=1']))) }
        : way === 'new' ? { do: 'new' } : way === 'duplicate' ? { do: 'duplicate', id: one(known), newId } : way === 'reopen' || way === 'restore' ? { do: 'reopen', id: one(known), show: way === 'reopen' } : { do: way, id: one(known) };
      const answer = planMove(state, action, facts);
      const { write } = answer;
      const end = carryOut(state, answer, menu, { newId });
      const say = `seed ${seed} step ${step} ${JSON.stringify(action)} from ${cardsOf(state)}`;
      seen.add(`${action.do} ${answer.full ? 'full' : written(answer)}`);

      // Whoever a menu, an address or a new tab leads to.
      if (action.do === 'pick' || action.do === 'resume' || action.do === 'new') {
        const own = state.tabs ? sheets.map(sheet => ({ id: sheet.id, screens: screensOf(sheet) })) : [{ id: shown.tab, screens: [...(state.last?.tab === shown.tab ? state.last.screens : [])] }];
        const marks = own.flatMap(({ id, screens }) => screens.flatMap((at, place) => {
          const kind = action.do === 'pick' ? (at.menuId === action.menuId ? 0 : action.row && at.menuId === `${action.menuId}-detail` ? 1 : null) : action.do === 'resume' && addressOf(at) === action.address ? 0 : null;
          return kind === null ? [] : [{ id, place, mark: kind * 100 + (id === shown.tab ? 0 : 10) + place }];
        })).sort((a, b) => a.mark - b.mark);
        const best = marks.at(0);
        if (best) {
          const there = best.id === shown.tab && shown.screens.length > 0;
          expect([write.do, answer.full], say).toEqual([!there ? 'show' : best.place === 0 && action.do === 'pick' ? 'here' : 'none', undefined]);
          if (write.do === 'show') expect(write.sheet.id, say).toBe(best.id);
          if (best.place === 1) expect(end.focus, say).toEqual({ side: expect.any(String) });
          else if (best.id !== shown.tab) expect(end.focus, say).toBeNull();
          else if (!there) expect(end.focus, say).toEqual(end.tabs && end.tabs.board.sheets.length > 1 ? { card: best.id } : 'title');
        } else {
          expect(['here', 'open'].includes(write.do) || answer.full, say).toBe(true);
          if (action.do === 'new') expect(write.do, say).not.toBe('here');
          // Only a tab that no menu was ever in gives way, and to «이어서» only one without any screen.
          const was = [...past, ...(state.last ? [state.last] : [])].filter(({ tab }) => tab === shown.tab).flatMap(({ screens }) => screens.map(({ menuId }) => menuId));
          if (write.do === 'here' && was.length > 0) expect(action.do === 'pick' && sheets.concat(state.tabs?.closed.map(one => one.sheet) ?? []).filter(({ id }) => id === shown.tab).every(({ panes }) => panes.every(({ screen: at }) => at?.menuId === facts.startMenuId)), say).toBe(true);
        }
      }
      if (answer.full) expect(sheets.length, say).toBeGreaterThanOrEqual(MAX_LIVE_TABS);

      // Nothing but the asked tab goes, nothing at all is lost, and focus always has a place that exists.
      const left = end.tabs?.board.sheets.map(({ id }) => id) ?? [];
      const closes = action.do === 'close' && sheets.length > 1 && sheets.some(({ id }) => id === action.id);
      for (const { id } of sheets) expect(left.includes(id), `${say} keeps ${id}`).toBe(!(closes && id === action.id));
      if (closes) expect(end.tabs!.closed[0].sheet.id, say).toBe(action.id);
      expect(new Set(left).size, say).toBe(left.length);
      if (write.do === 'open' || write.do === 'here') expect(end.focus, say).toBeNull();
      // A closed hidden tab gives focus to the hidden one after it, else before it, so that one more Delete never closes the shown one (#4748). Any other card is the shown one's.
      if (closes && action.id !== shown.tab) {
        const at = sheets.findIndex(({ id }) => id === action.id);
        const [before, after] = [sheets.slice(0, at), sheets.slice(at + 1)].map(side => side.map(({ id }) => id).filter(id => id !== shown.tab));
        expect(end.focus, say).toEqual(left.length > 1 ? { card: after.at(0) ?? before.at(-1) } : 'title');
      } else if (end.focus !== null && typeof end.focus === 'object' && 'card' in end.focus) expect([left.length > 1, left.includes(end.focus.card), end.focus.card], say).toEqual([true, true, stopOf(end.tabs!.board.sheets, end.shown.tab)]);
      if (['show', 'close', 'duplicate', 'reopen'].includes(action.do) && !answer.full) expect(end.focus, say).not.toBeNull();
      const { focus: _focus, ...then } = end;
      state = then;
      past.push(state.shown);
    }
  }

  it('keeps every rule', () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 600; seed += 1) walk(seed, seen);
    expect([...seen].sort()).toEqual(['close none', 'close swap', 'duplicate full', 'duplicate none', 'duplicate show', 'new full', 'new open', 'pick full', 'pick here', 'pick none', 'pick open', 'pick show',
      'reopen full', 'reopen none', 'reopen show', 'resume full', 'resume here', 'resume none', 'resume open', 'resume show', 'show none', 'show show'].sort());
  });
});
