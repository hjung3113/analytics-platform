import type { PaneScreen } from '@ap/kernel/host';
import { describe, expect, it } from 'vitest';
import { layoutOf, moveSheet, renameSheet, setTree } from '../../board/boardModel';
import { closeTab, MAX_CLOSED, MAX_LIVE_TABS, menuTarget, onTabs, screensOf, showTab, startTabs, type LiveTabs } from '../liveTabs';

const screen = (menuId: string, query = ''): PaneScreen => ({ menuId, params: {}, query });
const carried: PaneScreen = { ...screen('trend', '?from=a&to=b'), carried: { menuId: 'htm', before: { from: 'x', to: 'y' } } };
/** Tabs `a`, `b`, … each showing the menu of that name, the last one shown. */
const tabs = (...ids: string[]): LiveTabs => ids.slice(1).reduce((doc, tab) => showTab(doc, { tab, screens: [screen(tab)] }), startTabs(null, { tab: ids[0], screens: [screen(ids[0])] }));
const idsOf = (doc: LiveTabs) => doc.board.sheets.map(sheet => sheet.id);
const tabOf = (doc: LiveTabs, id: string) => doc.board.sheets.find(sheet => sheet.id === id)!;
const closedOf = (doc: LiveTabs) => doc.closed.map(({ sheet }) => sheet.id);

describe('the list follows the history entry (#4523)', () => {
  it('starts with the shown tab under its own id, and puts a new one at the end', () => {
    const doc = tabs('a', 'b', 'c');
    expect([idsOf(doc), doc.board.activeSheetId, screensOf(tabOf(doc, 'a')), tabOf(doc, 'a').name]).toEqual([['a', 'b', 'c'], 'c', [screen('a')], '']);
  });

  it('takes what the entry shows into its tab and leaves the others alone', () => {
    const before = tabs('a', 'b');
    const doc = showTab(before, { tab: 'a', screens: [screen('a', '?v=1'), carried] });
    expect([doc.board.activeSheetId, screensOf(tabOf(doc, 'a')), layoutOf(tabOf(doc, 'a'))]).toEqual(['a', [screen('a', '?v=1'), carried], '1x2']);
    expect(tabOf(doc, 'b')).toBe(tabOf(before, 'b'));
  });

  it('is the same list when the entry says nothing new', () => {
    const doc = showTab(tabs('a', 'b'), { tab: 'b', screens: [screen('b'), carried] });
    expect(showTab(doc, { tab: 'b', screens: [screen('b'), { ...carried }] })).toBe(doc);
  });

  it('sees a change of the carried period alone', () => {
    const doc = showTab(tabs('a'), { tab: 'a', screens: [screen('a'), carried] });
    const { carried: _gone, ...plain } = carried;
    expect(screensOf(tabOf(showTab(doc, { tab: 'a', screens: [screen('a'), plain] }), 'a'))).toEqual([screen('a'), plain]);
  });

  it('keeps the split width of a tab while its side screen is closed and opened again', () => {
    let doc = showTab(tabs('a'), { tab: 'a', screens: [screen('a'), screen('x')] });
    const { tree } = tabOf(doc, 'a');
    if (tree.type !== 'branch') throw new Error('two screens are a branch');
    doc = onTabs(doc, board => setTree(board, 'a', { ...tree, sizes: [30, 70] }));
    doc = showTab(doc, { tab: 'a', screens: [screen('a')] });
    expect(screensOf(tabOf(doc, 'a'))).toEqual([screen('a')]);
    expect(tabOf(showTab(doc, { tab: 'a', screens: [screen('a'), screen('y')] }), 'a').tree).toMatchObject({ sizes: [30, 70] });
  });

  it.each([['the shown tab', 'b'], ['another tab', 'a'], ['a tab not in the list', 'z']])('is the same list while %s is at an address of no menu', (_name, tab) => {
    const doc = tabs('a', 'b');
    expect(showTab(doc, { tab, screens: [] })).toBe(doc);
  });

  it('reopens a closed tab at its place and with its name, when Back shows it', () => {
    const named = onTabs(tabs('a', 'b', 'c'), board => renameSheet(board, 'b', '비교'));
    const { tabs: doc } = closeTab(named, 'b')!;
    const back = showTab(doc, { tab: 'b', screens: [screen('b', '?v=2')] });
    expect([idsOf(back), back.board.activeSheetId, closedOf(back), tabOf(back, 'b').name, screensOf(tabOf(back, 'b'))]).toEqual([['a', 'b', 'c'], 'b', [], '비교', [screen('b', '?v=2')]]);
  });

  it('never loses the shown tab, also past the limit', () => {
    const full = tabs(...Array.from({ length: MAX_LIVE_TABS }, (_, i) => `t${i}`));
    const doc = showTab(full, { tab: 'pasted', screens: [screen('pasted')] });
    expect([doc.board.sheets.length, doc.board.activeSheetId]).toEqual([MAX_LIVE_TABS + 1, 'pasted']);
  });
});

describe('starting the list with the second tab', () => {
  const shown = { tab: 'a', screens: [screen('a', '?now')] };
  it('drops the tabs of a list that no longer counts, and keeps the closed ones and the name and width of the shown one', () => {
    const { tabs: old } = closeTab(onTabs(tabs('a', 'b', 'c'), board => renameSheet(board, 'a', '내 탭')), 'c')!;
    const doc = startTabs(old, shown);
    expect([idsOf(doc), doc.board.activeSheetId, tabOf(doc, 'a').name, screensOf(tabOf(doc, 'a')), closedOf(doc)]).toEqual([['a'], 'a', '내 탭', shown.screens, ['c']]);
  });
  it('takes the shown tab out of the closed ones', () => {
    const { tabs: old } = closeTab(tabs('b', 'a'), 'a')!;
    expect([idsOf(startTabs(old, shown)), closedOf(startTabs(old, shown))]).toEqual([['a'], []]);
  });
});

describe('closing a tab', () => {
  it.each([['the shown one, in the middle', 'b', 'b', 'c'], ['the shown one, at the end', 'c', 'c', 'b'], ['another one', 'a', 'c', 'b']])('gives %s its neighbour', (_name, id, active, next) => {
    const doc = showTab(tabs('a', 'b', 'c'), { tab: active, screens: [screen(active)] });
    const closed = closeTab(doc, id)!;
    expect([closed.next.id, closed.tabs.board.activeSheetId, idsOf(closed.tabs).includes(id), closedOf(closed.tabs)]).toEqual([next, id === active ? next : active, false, [id]]);
  });

  it('comes to the same list whether the entry or the close is told first', () => {
    const doc = showTab(tabs('a', 'b', 'c'), { tab: 'b', screens: [screen('b')] });
    const neighbour = { tab: 'c', screens: [screen('c')] };
    expect(closeTab(showTab(doc, neighbour), 'b')!.tabs).toEqual(showTab(closeTab(doc, 'b')!.tabs, neighbour));
  });

  it('refuses the last tab and one that is not there', () => {
    expect([closeTab(tabs('a'), 'a'), closeTab(tabs('a', 'b'), 'z')]).toEqual([null, null]);
  });

  it('remembers the last ones closed, newest first, up to the limit', () => {
    const names = Array.from({ length: MAX_CLOSED + 2 }, (_, i) => `t${i}`);
    const doc = names.reduce((left, id) => closeTab(left, id)!.tabs, tabs(...names, 'last'));
    expect(closedOf(doc)).toEqual(names.slice(2).reverse());
  });
});

describe('where a click on a menu goes', () => {
  const of = (menuId: string) => [(one: { menuId: string }) => one.menuId === menuId];
  const split = showTab(showTab(tabs('home', 'b', 'c'), { tab: 'b', screens: [screen('b'), screen('x')] }), { tab: 'c', screens: [screen('c'), screen('y')] });
  /** The list once the entry shows `screens` in `tab`; none stands for an address of no menu, such as the board. */
  const at = (doc: LiveTabs, tab: string, ...screens: PaneScreen[]) => ({ doc: showTab(doc, { tab, screens }), tab });
  const now = at(split, 'c', screen('c'), screen('y'));
  const home = at(split, 'home', screen('home'));
  const full = tabs(...Array.from({ length: MAX_LIVE_TABS }, (_, i) => `t${i}`));
  const blank = startTabs(null, { tab: 'start', screens: [] });
  it.each([
    ['shown now', now, 'c', { kind: 'tab', tab: 'c', place: 'first' }],
    ['shown beside now', now, 'y', { kind: 'tab', tab: 'c', place: 'side' }],
    ['open in another tab', now, 'b', { kind: 'tab', tab: 'b', place: 'first' }],
    ['open only beside in another tab', now, 'x', { kind: 'tab', tab: 'b', place: 'side' }],
    ['open first in one tab and beside in the shown one', at(split, 'c', screen('c'), screen('b')), 'b', { kind: 'tab', tab: 'b', place: 'first' }],
    ['open in two tabs, one of them shown', at(split, 'c', screen('b')), 'b', { kind: 'tab', tab: 'c', place: 'first' }],
    ['not open', now, 'new', { kind: 'new' }],
    ['not open, from a start screen', home, 'new', { kind: 'here' }],
    ['not open, from a start screen reached from another menu', at(split, 'b', screen('home')), 'new', { kind: 'new' }],
    ['not open, from a start screen with another beside it', at(split, 'home', screen('home'), screen('z')), 'new', { kind: 'new' }],
    ['not open, from a start screen that had another beside it', at(at(split, 'home', screen('home'), screen('z')).doc, 'home', screen('home')), 'new', { kind: 'new' }],
    ['not open, from the board in the tab of the start screen', at(home.doc, 'home'), 'new', { kind: 'here' }],
    ['not open, from a start screen after Back from the board', at(at(home.doc, 'home').doc, 'home', screen('home')), 'new', { kind: 'here' }],
    ['not open, from the board in a tab that showed a menu', at(split, 'b'), 'new', { kind: 'new' }],
    ['not open, from the board in a closed tab that showed a menu', at(closeTab(split, 'b')!.tabs, 'b'), 'new', { kind: 'new' }],
    ['open only in the closed tab that is shown', at(closeTab(split, 'b')!.tabs, 'b'), 'b', { kind: 'new' }],
    ['not open, from the board in a closed tab of the start screen', at(closeTab(split, 'home')!.tabs, 'home'), 'new', { kind: 'here' }],
    ['not open, from an address of no menu in a tab that showed no menu yet', at(blank, 'start'), 'new', { kind: 'here' }],
    ['not open, from an address of no menu in a tab the list does not hold', at(split, 'pasted'), 'new', { kind: 'here' }],
    ['not open, at the limit', at(full, 't0', screen('t0')), 'new', { kind: 'full' }],
    ['not open, at the limit in the tab of the start screen', at(full, 't0', screen('t0')), 'new', { kind: 'here' }, 't0'],
    ['not open, at the limit in a tab the list does not hold', at(full, 'pasted'), 'new', { kind: 'full' }],
  ] as const)('%s', (_name, { doc, tab }, menuId, target, start: string = 'home') => {
    expect(menuTarget(doc, tab, of(menuId), start)).toEqual(target);
  });

  it('follows a tab that was moved', () => {
    expect(menuTarget(onTabs(split, board => moveSheet(board, 'b', 0)), now.tab, of('b'), 'home')).toEqual({ kind: 'tab', tab: 'b', place: 'first' });
  });
});
