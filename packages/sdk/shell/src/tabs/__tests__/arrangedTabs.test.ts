import type { PaneScreen } from '@ap/kernel/host';
import { memoryStorage } from '@ap/kernel/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupsOf } from '../../board/boardDockTree';
import type { Board, LayoutNode, Sheet } from '../../board/boardModel';
import { resetBoardSessionsForTests } from '../../board/boardSession';
import { dockSheetOf, projectionOf, sameProjection, screensOf, shareOf, sheetFromLayout, showTab, sideIdsOf, startTabs, withLink, withShare, withTree, type LiveTabs } from '../liveTabs';
import { resetLiveTabsForTests } from '../liveTabsSession';
import { changeLayouts, layoutOfTab } from '../savedLayouts';

/** The arrangement of a tab over its life (#4523): what the dock draws, what a side screen that goes and comes back finds, and what a save keeps. */
const screen = (menuId: string): PaneScreen => ({ menuId, params: {}, query: '' });
const hasMenu = ({ menuId }: PaneScreen) => menuId !== 'lost';
const group = (...panes: string[]): LayoutNode => ({ type: 'group', panes, active: panes[0] });
const branch = (dir: 'row' | 'column', sizes: number[], ...children: LayoutNode[]): LayoutNode => ({ type: 'branch', dir, sizes, children });
const sheet = (menus: (string | null)[], tree: LayoutNode): Sheet => ({ id: 'x', name: 'Saved', panes: menus.map((id, i) => ({ id: `p${i}`, screen: id === null ? null : screen(id), previous: null })), selectedPaneId: 'p0', tree });
const KEY = 'platform:board:v2:u1';
const boardOf = (saved: Sheet): Board => ({ v: 2, activeSheetId: 'x', sheets: [saved] });
/** The tab `t` opened from the layout, which is stored. */
function opened(saved: Sheet): LiveTabs {
  localStorage.setItem(KEY, JSON.stringify(boardOf(saved)));
  const tab = sheetFromLayout(saved, 't', hasMenu)!;
  return withLink({ board: { v: 2, activeSheetId: 't', sheets: [tab] }, closed: [] }, 't', { sheet: 'x', seen: projectionOf(saved) });
}
const tabOf = (tabs: LiveTabs) => tabs.board.sheets.find(({ id }) => id === 't')!;
const show = (tabs: LiveTabs, ...sides: [id: string, menu: string][]) => showTab(tabs, { tab: 't', screens: [screen('a'), ...sides.map(([, menu]) => screen(menu))], sideIds: sides.map(([id]) => id) });
const save = (tabs: LiveTabs) => {
  const tab = tabOf(tabs);
  const shown = { tab: 't', screens: screensOf(tab), sideIds: sideIdsOf(tab) };
  const done = changeLayouts({ userId: 'u1', prefix: 'Sheet', hasMenu }, { tabs, shown, last: shown }, { do: 'save' });
  return { answer: done.answer, tabs: done.list(tabs)!, stored: (JSON.parse(localStorage.getItem(KEY)!) as Board).sheets[0] };
};
const changed = (tabs: LiveTabs, saved: Sheet) => layoutOfTab(tabs, 't', boardOf(saved))?.changed;

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); });
afterEach(() => { resetBoardSessionsForTests(); resetLiveTabsForTests(); vi.unstubAllGlobals(); });

describe('two screens that are no plain pair', () => {
  const kinds: [string, LayoutNode][] = [
    ['over each other', branch('column', [30, 70], group('p0'), group('p1'))],
    ['in one group', group('p0', 'p1')],
    ['with the first screen on the right', branch('row', [30, 70], group('p1'), group('p0'))],
  ];
  it.each(kinds)('%s: open as they are saved, drawn by the dock, and not changed', (_name, tree) => {
    const saved = sheet(['a', 'b'], tree);
    const tabs = opened(saved);
    expect([dockSheetOf(tabOf(tabs))?.tree, changed(tabs, saved)]).toEqual([tree, false]);
  });
  it.each(kinds)('%s: is not the same arrangement as side by side', (_name, tree) => {
    expect(sameProjection(projectionOf(sheet(['a', 'b'], tree)), projectionOf(sheet(['a', 'b'], branch('row', [50, 50], group('p0'), group('p1')))))).toBe(false);
  });
  it('is changed by a resize, and the save puts the new size into the layout', () => {
    const saved = sheet(['a', 'b'], kinds[0][1]);
    const tabs = withTree(opened(saved), 't', branch('column', [60, 40], group('p0'), group('p1')));
    expect(changed(tabs, saved)).toBe(true);
    const after = save(tabs);
    expect([after.answer, after.stored.tree, changed(after.tabs, after.stored)]).toEqual(['saved', branch('column', [60, 40], group('p0'), group('p1')), false]);
  });
});

describe('a plain pair', () => {
  const pair = (share: number) => branch('row', [share, 100 - share], group('p0'), group('p1'));
  it('needs no dock, also beside the empty place of a screen that was closed', () => {
    const three = show(opened(sheet(['a', 'b'], pair(30))), ['p1', 'b'], ['new', 'c']);
    const back = show(three, ['p1', 'b']);
    expect([dockSheetOf(tabOf(three)) === null, tabOf(back).panes.length, dockSheetOf(tabOf(back))]).toEqual([false, 3, null]);
  });
  it('keeps its width share over a third screen that comes and goes', () => {
    const two = opened(sheet(['a', 'b'], pair(30)));
    expect(shareOf(tabOf(show(show(two, ['p1', 'b'], ['new', 'c']), ['p1', 'b'])))).toBe(30);
  });
  it('takes a new share while an empty place stands beside it', () => {
    const back = show(show(opened(sheet(['a', 'b'], pair(30))), ['p1', 'b'], ['new', 'c']), ['p1', 'b']);
    expect(shareOf(tabOf(withShare(back, 't', 64)))).toBe(64);
  });
});

describe('the arrangement that the dock gives', () => {
  const tree = branch('row', [40, 60], group('p0'), branch('column', [50, 50], group('p1'), group('p2')));
  const three = () => opened(sheet(['a', 'b', 'c'], tree));
  it('keeps the place of a closed screen while only sizes change, so Back brings it there', () => {
    const closed = show(three(), ['p2', 'c']);
    const resized = withTree(closed, 't', branch('row', [70, 30], group('p0'), group('p2')));
    const back = tabOf(show(resized, ['p1', 'b'], ['p2', 'c']));
    expect(back.tree).toEqual(branch('row', [70, 30], group('p0'), branch('column', [50, 50], group('p1'), group('p2'))));
  });
  it('that names a pane the tab has not is dropped', () => {
    const tabs = three();
    expect(withTree(tabs, 't', branch('row', [50, 50], group('p0'), group('gone')))).toBe(tabs);
  });
  it('is stored by a save after a move, and then the tab is not changed', () => {
    const saved = sheet(['a', 'b', 'c'], tree);
    const moved = withTree(opened(saved), 't', branch('row', [40, 60], group('p0', 'p1'), group('p2')));
    expect(changed(moved, saved)).toBe(true);
    const after = save(moved);
    expect([after.answer, groupsOf(after.stored.tree).map(({ panes }) => panes), changed(after.tabs, after.stored)]).toEqual(['saved', [['p0', 'p1'], ['p2']], false]);
  });
});

it('a tab that still shows the removed screen of its layout is saved over it, and one that closed it is not', () => {
  const saved = sheet(['a', 'lost', 'c'], branch('row', [20, 30, 50], group('p0'), group('p1'), group('p2')));
  const resized = withTree(opened(saved), 't', branch('row', [30, 30, 40], group('p0'), group('p1'), group('p2')));
  expect(save(show(opened(saved), ['p2', 'c'])).answer).toBe('removed');
  const { answer, stored } = save(resized);
  expect([answer, stored.panes.map(pane => pane.screen?.menuId), stored.tree.type === 'branch' && stored.tree.sizes]).toEqual(['saved', ['a', 'lost', 'c'], [30, 30, 40]]);
});

it('starts a list for a person with one tab without a dock', () => {
  expect(dockSheetOf(startTabs(null, { tab: 't', screens: [screen('a'), screen('b')], sideIds: ['side'] }).board.sheets[0])).toBeNull();
});
