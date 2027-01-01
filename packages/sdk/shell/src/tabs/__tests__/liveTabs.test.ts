import { cellOf, type PaneScreen } from '@ap/kernel/host';
import { describe, expect, it } from 'vitest';
import { groupsOf } from '../../board/boardDockTree';
import { gridOf } from '../../board/boardGrid';
import { renameSheet, setTree } from '../../board/boardModel';
import { closeTab, MAX_CLOSED, MAX_LIVE_TABS, onTabs, screensOf, sheetFromTab, showTab, startTabs, type LiveTabs } from '../liveTabs';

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
    expect([doc.board.activeSheetId, screensOf(tabOf(doc, 'a')), gridOf(tabOf(doc, 'a')).layout]).toEqual(['a', [screen('a', '?v=1'), carried], '1x2']);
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

it('keeps the carried period in the previous screen and leaves it out of the saved board sheet', () => {
  const tab = 'copy';
  const doc = showTab(tabs(tab), { tab, screens: [screen(tab), carried] });
  const saved = sheetFromTab(tabOf(doc, tab), 'saved-copy', 'Layout');
  expect(saved.panes[1]?.screen).toEqual(screen('trend', '?from=a&to=b'));
  const replaced = tabOf(showTab(doc, { tab, screens: [screen(tab), screen('fresh')] }), tab);
  expect(replaced.panes[1]?.previous).toEqual(carried);
});

it.each([false, true])('keeps the side cell and share on replacement (docked: %s)', docked => {
  const sides = docked ? ['x', 'y'] : ['x'];
  const screens = [screen('a'), ...sides.map(id => screen(id))];
  let doc = showTab(tabs('a'), { tab: 'a', screens, sideIds: sides });
  const { tree } = tabOf(doc, 'a');
  if (tree.type !== 'branch') throw new Error('split screens are a branch');
  const resized = { ...tree, sizes: tree.children.map((_, i) => i === 0 ? 31 : 69 / (tree.children.length - 1)) };
  doc = onTabs(doc, board => setTree(board, 'a', resized));
  const replacement = screen('new');
  const updated = showTab(doc, { tab: 'a', screens: [screens[0]!, replacement, ...screens.slice(2)], sideIds: ['x~new', ...sides.slice(1)] });
  const expected = JSON.parse(JSON.stringify(resized).replaceAll('"x"', '"x~new"'));
  expect(tabOf(updated, 'a').tree).toEqual(expected);
  expect(tabOf(updated, 'a').panes[1]).toMatchObject({ id: 'x~new', screen: replacement });
});

it('keeps the cell and share of a replaced side when the entry and the tree hold the sides in another order', () => {
  const show = (doc: LiveTabs, ids: string[]) => showTab(doc, { tab: 'a', screens: [screen('a'), ...ids.map(id => screen(id))], sideIds: ids });
  let doc = show(tabs('a'), ['x', 'y']);
  doc = show(doc, ['y', 'x']);
  expect(tabOf(doc, 'a').panes.slice(1).map(({ id }) => id)).toEqual(['y', 'x']);
  const { tree } = tabOf(doc, 'a');
  if (tree.type !== 'branch') throw new Error('split screens are a branch');
  const resized = { ...tree, sizes: tree.children.map((_, i) => i === 0 ? 31 : 69 / (tree.children.length - 1)) };
  doc = onTabs(doc, board => setTree(board, 'a', resized));
  const updated = show(doc, ['x~new', 'y']);
  expect(tabOf(updated, 'a').tree).toEqual(JSON.parse(JSON.stringify(resized).replaceAll('"x"', '"x~new"')));
});

// The first screen of a layout can be a side screen that has moved up, as the menu before it is gone.
it.each([[['side~y']], [['side~y', 's2']], [['s2', 'side']]])('shows the side screens %j under the ids of the entry, whatever the id of the first pane is', ids => {
  const held = tabs('a');
  const [sheet] = held.board.sheets;
  const first = { ...sheet!, panes: [{ ...sheet!.panes[0]!, id: 'side~x' }], selectedPaneId: 'side~x', tree: { type: 'group' as const, panes: ['side~x'], active: 'side~x' } };
  const next = tabOf(showTab({ ...held, board: { ...held.board, sheets: [first] } }, { tab: 'a', screens: [screen('a'), ...ids.map(id => screen(id))], sideIds: ids }), 'a');
  expect(next.panes.slice(1).map(({ id }) => id)).toEqual(ids);
  expect(new Set(next.panes.map(({ id }) => cellOf(id))).size).toBe(ids.length + 1);
  expect(groupsOf(next.tree).flatMap(({ panes }) => panes).sort()).toEqual(next.panes.map(({ id }) => id).sort());
});

it('gives the screens back their own cells when a move brings one back and replaces another', () => {
  const show = (doc: LiveTabs, ids: string[]) => showTab(doc, { tab: 'a', screens: [screen('a'), ...ids.map(id => screen(id))], sideIds: ids });
  const whole = show(tabs('a'), ['x', 'y', 'z']);
  const before = JSON.stringify(tabOf(whole, 'a').tree);
  const jumped = show(show(show(whole, ['y', 'z']), ['y~new', 'z']), ['x', 'y', 'z']);
  expect(JSON.stringify(tabOf(jumped, 'a').tree)).toBe(before);
});
