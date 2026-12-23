import type { PaneScreen } from '@ap/kernel/host';
import { MAX_SHEETS, newSheet, paneCount, removeSheet, setActiveSheet, setLayout, type Board, type RemovedSheet, type Sheet } from '../board/boardModel';

/**
 * The live tabs of a window (ADR-0190), in the board's model: a tab is one sheet, its first pane the first screen and its second the
 * screen beside it. The sheet's id is the tab's id. An empty name stands for the title of the menu shown first.
 * What the shown tab displays belongs to the history entry, so the list only copies it (`showTab`); of the other tabs it is the owner.
 * `closed`: the last tabs closed, newest first.
 */
export type LiveTabs = { board: Board; closed: readonly RemovedSheet[] };
/** The tab the entry shows and its screens, the first one first. Empty at an address of no menu, such as a share link. */
export type ShownTab = { tab: string; screens: readonly PaneScreen[] };

/** The most tabs a person may open. A tab that an entry shows is kept beyond it: it is on screen. */
export const MAX_LIVE_TABS = MAX_SHEETS;
export const MAX_CLOSED = 10;

export const screensOf = (sheet: Sheet): PaneScreen[] => sheet.panes.flatMap(({ screen }) => screen ?? []);
export const onTabs = (tabs: LiveTabs, change: (board: Board) => Board): LiveTabs => {
  const board = change(tabs.board);
  return board === tabs.board ? tabs : { ...tabs, board };
};

const sameScreen = (a: PaneScreen | null, b: PaneScreen | null) => JSON.stringify(a) === JSON.stringify(b);
/** Every change of the board keeps the active sheet one of its sheets. */
const activeTab = (board: Board): Sheet => board.sheets.find(sheet => sheet.id === board.activeSheetId) ?? board.sheets[0];
const blankTab = (id: string): Sheet => ({ ...newSheet('', new Set()), id });

/** The sheet showing `screens`, itself when it does already. A screen that gives way to another menu is the pane's previous one. */
function withScreens(board: Board, id: string, screens: readonly PaneScreen[]): Board {
  if (screens.length === 0) return board;
  const layout = screens.length > 1 ? '1x2' : '1x1';
  const sized = setLayout(board, id, layout);
  const shown = screens.slice(0, paneCount(layout));
  return { ...sized, sheets: sized.sheets.map(sheet => (sheet.id !== id || shown.every((screen, i) => sameScreen(screen, sheet.panes[i].screen)) ? sheet : {
    ...sheet,
    panes: sheet.panes.map((pane, i) => ({ ...pane, screen: shown[i], previous: pane.screen && pane.screen.menuId !== shown[i].menuId ? pane.screen : pane.previous })),
  })) };
}
const sameSheets = (a: Board, b: Board) => a.activeSheetId === b.activeSheetId && a.sheets.length === b.sheets.length && a.sheets.every((sheet, i) => sheet === b.sheets[i]);

/** The list once the entry shows `shown`: its tab is the active one with those screens. A closed tab comes back to its place, an unknown one goes to the end. */
export function showTab(tabs: LiveTabs, { tab, screens }: ShownTab): LiveTabs {
  const { board, closed } = tabs;
  if (board.sheets.some(sheet => sheet.id === tab)) {
    const next = withScreens(setActiveSheet(board, tab), tab, screens);
    return sameSheets(next, board) ? tabs : { ...tabs, board: next };
  }
  if (screens.length === 0) return tabs;
  const back = closed.find(({ sheet }) => sheet.id === tab);
  const at = back ? Math.min(back.index, board.sheets.length) : board.sheets.length;
  const sheets = [...board.sheets.slice(0, at), back?.sheet ?? blankTab(tab), ...board.sheets.slice(at)];
  return { board: withScreens({ ...board, activeSheetId: tab, sheets }, tab, screens), closed: back ? closed.filter(one => one !== back) : closed };
}

/** The list a person with one tab starts from when a second one opens. `held` is what an earlier list left: its other tabs count no more, its closed ones do. */
export function startTabs(held: LiveTabs | null, shown: ShownTab): LiveTabs {
  const sheet = held?.board.sheets.find(({ id }) => id === shown.tab) ?? held?.closed.find(one => one.sheet.id === shown.tab)?.sheet ?? blankTab(shown.tab);
  const closed = held?.closed.filter(one => one.sheet.id !== shown.tab) ?? [];
  return showTab({ board: { v: 2, activeSheetId: sheet.id, sheets: [sheet] }, closed }, shown);
}

/** Closes a tab and gives the one to show after it; null for the last tab, which stays, and for one that is not open. */
export function closeTab(tabs: LiveTabs, id: string): { tabs: LiveTabs; next: Sheet } | null {
  if (tabs.board.sheets.length < 2) return null;
  const result = removeSheet(tabs.board, id, '');
  if (!result) return null;
  const { board, removed } = result;
  return { tabs: { board, closed: [removed, ...tabs.closed].slice(0, MAX_CLOSED) }, next: activeTab(board) };
}

/** `tab`: it is open there, as the first screen or only beside it. `here`: the shown tab has nothing to lose. `full`: no more tabs may be opened. */
export type MenuTarget = { kind: 'tab'; tab: string; place: 'first' | 'side' } | { kind: 'here' | 'new' | 'full' };

/** Where a bare click on a menu goes. The shown tab counts before the others; `startMenuId` is the menu a window starts on. */
export function menuTarget({ board }: LiveTabs, menuId: string, startMenuId: string): MenuTarget {
  const active = activeTab(board);
  const order = [active, ...board.sheets.filter(sheet => sheet !== active)];
  for (const [index, place] of (['first', 'side'] as const).entries()) {
    const open = order.find(sheet => sheet.panes[index]?.screen?.menuId === menuId);
    if (open) return { kind: 'tab', tab: open.id, place };
  }
  const [first, ...beside] = active.panes;
  if (beside.length === 0 && (first.screen === null || (first.screen.menuId === startMenuId && first.previous === null))) return { kind: 'here' };
  return { kind: board.sheets.length < MAX_LIVE_TABS ? 'new' : 'full' };
}
