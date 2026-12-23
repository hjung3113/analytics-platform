import type { PaneScreen } from '@ap/kernel/host';
import { MAX_SHEETS, newSheet, removeSheet, setActiveSheet, setLayout, setTree, type Board, type RemovedSheet, type Sheet } from '../board/boardModel';

/**
 * The live tabs of a window (ADR-0190), in the board's model: a tab is one sheet, its first pane the first screen and its second the
 * screen beside it. The sheet's id is the tab's id. An empty name stands for the title of the menu shown first.
 * What the shown tab displays belongs to the history entry, so the list only copies it (`showTab`); of the other tabs it is the owner.
 * A pane's `previous` is the last screen of another menu that gave way to it. A side screen that closes is kept there for the first pane,
 * when that has none.
 */
export type LiveTabs = { board: Board; closed: readonly ClosedTab[] };
/** The last tabs closed, newest first, each with the place it had. */
export type ClosedTab = Pick<RemovedSheet, 'sheet' | 'index'>;
/** The tab the entry shows and its screens, the first one first. Empty at an address of no menu, such as a share link. */
export type ShownTab = { tab: string; screens: readonly PaneScreen[] };

/** The most tabs a person may open. A tab that an entry shows is kept beyond it: it is on screen. */
export const MAX_LIVE_TABS = MAX_SHEETS;
export const MAX_CLOSED = 10;
/** The first screen and the one beside it. */
export const MAX_SCREENS = 2;

export const screensOf = (sheet: Sheet): PaneScreen[] => sheet.panes.flatMap(({ screen }) => screen ?? []);
export const onTabs = (tabs: LiveTabs, change: (board: Board) => Board): LiveTabs => {
  const board = change(tabs.board);
  return board === tabs.board ? tabs : { ...tabs, board };
};

const sameScreen = (a: PaneScreen | null, b: PaneScreen | null) => JSON.stringify(a) === JSON.stringify(b);
const blankTab = (id: string): Sheet => ({ ...newSheet('', new Set()), id });

/** The sheet showing `screens`, itself when it does already. */
function withScreens(board: Board, id: string, screens: readonly PaneScreen[]): Board {
  const shown = screens.slice(0, MAX_SCREENS);
  const beside = shown.length === 1 ? board.sheets.find(sheet => sheet.id === id)?.panes[1]?.screen ?? null : null;
  const sized = setLayout(board, id, shown.length > 1 ? '1x2' : '1x1');
  return { ...sized, sheets: sized.sheets.map(sheet => (sheet.id !== id || (!beside && shown.every((screen, i) => sameScreen(screen, sheet.panes[i].screen))) ? sheet : {
    ...sheet,
    panes: sheet.panes.map((pane, i) => ({ ...pane, screen: shown[i], previous: pane.screen && pane.screen.menuId !== shown[i].menuId ? pane.screen : pane.previous ?? beside })),
  })) };
}
const sameSheets = (a: Board, b: Board) => a.activeSheetId === b.activeSheetId && a.sheets.length === b.sheets.length && a.sheets.every((sheet, i) => sheet === b.sheets[i]);

/**
 * The list once the entry shows `shown`: its tab is the active one with those screens. A closed tab comes back to its place, an unknown one
 * goes to the end. An address of no menu changes nothing: which tab is shown there is the entry's to say, not the list's.
 */
export function showTab(tabs: LiveTabs, { tab, screens }: ShownTab): LiveTabs {
  if (screens.length === 0) return tabs;
  const { board } = tabs;
  if (board.sheets.some(sheet => sheet.id === tab)) {
    const next = withScreens(setActiveSheet(board, tab), tab, screens);
    return sameSheets(next, board) ? tabs : { ...tabs, board: next };
  }
  const back = returnTab(tabs, tab);
  const { sheets } = back.board;
  const open = back === tabs ? [...sheets, blankTab(tab)] : sheets;
  return { ...back, board: withScreens({ ...board, activeSheetId: tab, sheets: open }, tab, screens) };
}

/** A closed tab put back in its place without showing it; the same list for an id that is not closed. */
export function returnTab(tabs: LiveTabs, id: string): LiveTabs {
  const back = tabs.closed.find(({ sheet }) => sheet.id === id);
  if (!back) return tabs;
  const at = Math.min(back.index, tabs.board.sheets.length);
  return { board: { ...tabs.board, sheets: [...tabs.board.sheets.slice(0, at), back.sheet, ...tabs.board.sheets.slice(at)] }, closed: tabs.closed.filter(one => one !== back) };
}

/** The width of a tab's first screen in percent of the two, and the same tab with another one. */
export const shareOf = ({ tree }: Sheet): number => (tree.type === 'branch' && tree.sizes.length === 2 ? tree.sizes[0] : 50);
export const withShare = (tabs: LiveTabs, id: string, share: number): LiveTabs => onTabs(tabs, board => {
  const tree = board.sheets.find(sheet => sheet.id === id)?.tree;
  return tree?.type === 'branch' ? setTree(board, id, { ...tree, sizes: [share, 100 - share] }) : board;
});

/** The list a person with one tab starts from when a second one opens. `held` is what an earlier list left: its other tabs count no more, its closed ones do. */
export function startTabs(held: LiveTabs | null, shown: ShownTab): LiveTabs {
  const sheet = held?.board.sheets.find(({ id }) => id === shown.tab) ?? held?.closed.find(one => one.sheet.id === shown.tab)?.sheet ?? blankTab(shown.tab);
  const closed = held?.closed.filter(one => one.sheet.id !== shown.tab) ?? [];
  return showTab({ board: { v: 2, activeSheetId: sheet.id, sheets: [sheet] }, closed }, shown);
}

/** Closes a tab and gives its neighbour, the one to show if the entry shows the closed one; null for the last tab, which stays, and for one that is not open. */
export function closeTab(tabs: LiveTabs, id: string): { tabs: LiveTabs; next: Sheet } | null {
  if (tabs.board.sheets.length < 2) return null;
  const result = removeSheet(tabs.board, id, '');
  if (!result) return null;
  const { board, removed: { sheet, index } } = result;
  return { tabs: { board, closed: [{ sheet, index }, ...tabs.closed].slice(0, MAX_CLOSED) }, next: board.sheets[Math.min(index, board.sheets.length - 1)] };
}

/** `tab`: it is open there, as the first screen or only beside it. `here`: the shown tab has nothing to lose. `full`: no more tabs may be opened. */
export type MenuTarget = { kind: 'tab'; tab: string; place: 'first' | 'side' } | { kind: 'here' | 'new' | 'full' };

/**
 * Where a bare click on a menu goes from `tab`, the one the entry shows, which counts before the others. `shows` says which screens count as
 * that menu's, the best match first: any screen of the first kind, also one beside another, counts before those of the next. The click takes the shown tab over while the list's record of it, open
 * or closed, holds no menu but `startMenuId`, the one a window starts on. A visit to the board or a share address leaves no record, so it does
 * not count: the list has no address to lose there, and Back still returns to it.
 */
export function menuTarget({ board, closed }: LiveTabs, tab: string, shows: readonly ((screen: PaneScreen) => boolean)[], startMenuId: string | undefined): MenuTarget {
  const active = board.sheets.find(sheet => sheet.id === tab);
  const order = [...(active ? [active] : []), ...board.sheets.filter(sheet => sheet !== active)];
  for (const matches of shows) for (const [index, place] of (['first', 'side'] as const).entries()) {
    const open = order.find(({ panes }) => { const screen = panes[index]?.screen; return screen && matches(screen); });
    if (open) return { kind: 'tab', tab: open.id, place };
  }
  const record = active ?? closed.find(({ sheet }) => sheet.id === tab)?.sheet;
  const used = record?.panes.some(pane => [pane.screen, pane.previous].some(screen => screen && screen.menuId !== startMenuId));
  if (active && !used) return { kind: 'here' };
  if (board.sheets.length >= MAX_LIVE_TABS) return { kind: 'full' };
  return { kind: used ? 'new' : 'here' };
}
