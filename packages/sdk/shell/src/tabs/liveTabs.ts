import { RETURN_TO_KEY } from '@ap/contracts';
import type { PaneScreen } from '@ap/kernel/host';
import { groupsOf } from '../board/boardDockTree';
import { MAX_SHEETS, newSheet, removeSheet, samePane, setActiveSheet, setLayout, setTree, type Board, type RemovedSheet, type Sheet } from '../board/boardModel';

/**
 * The live tabs of a window (ADR-0190), in the board's model: a tab is one sheet, its first pane the first screen and its second the
 * screen beside it. The sheet's id is the tab's id. An empty name stands for the title of the menu shown first.
 * What the shown tab displays belongs to the history entry, so the list only copies it (`showTab`); of the other tabs it is the owner.
 * A pane's `previous` is the last screen of another menu that gave way to it. A side screen that closes is kept there for the first pane,
 * when that has none.
 * `links` name the saved layouts of open and closed tabs. They stand beside the sheets, which only follow the entry.
 */
export type LiveTabs = { board: Board; closed: readonly ClosedTab[]; links?: readonly LayoutLink[] };
/** The last tabs closed, newest first, each with the place it had. */
export type ClosedTab = Pick<RemovedSheet, 'sheet' | 'index'>;
/** What a saved layout holds of a sheet: its screens in pane order, and the first one's share in percent of two that stand side by side, else 50. */
export type Projection = { screens: readonly PaneScreen[]; share: number };
/** The tab was opened from the saved sheet `sheet`, or saved as it; `seen` is what that sheet held then. At most one open tab is linked to a sheet. */
export type LayoutLink = { tab: string; sheet: string; seen: Projection };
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

/** `query` without the way back, which belongs to a visit. The other pairs keep their letters, so two of them compare as they are written. */
function withoutReturn(query: string): string {
  const kept = query.replace(/^\?/, '').split('&').filter(pair => pair !== '' && pair.split('=')[0] !== RETURN_TO_KEY);
  return kept.length > 0 ? `?${kept.join('&')}` : '';
}
/** The period a side screen was opened over (`carried`) is left out: the saved Board does not keep it, and the period itself is in the query. */
export function projectionOf({ panes, tree }: Sheet): Projection {
  const screens = panes.flatMap(({ screen }) => (screen ? [{ menuId: screen.menuId, params: screen.params, query: withoutReturn(screen.query) }] : []));
  if (panes.length !== 2 || screens.length !== 2 || tree.type !== 'branch' || tree.dir !== 'row') return { screens, share: 50 };
  return { screens, share: tree.sizes[groupsOf(tree).findIndex(group => group.panes.includes(panes[0].id))] };
}
export const sameProjection = (a: Projection, b: Projection) => a.share === b.share && a.screens.length === b.screens.length && a.screens.every((screen, i) => samePane(screen, b.screens[i]));
/** A new sheet of one or two screens that shows `projection`. */
export function sheetOf({ screens, share }: Projection, id: string, name = ''): Sheet {
  const board = withScreens({ v: 2, activeSheetId: id, sheets: [{ ...blankTab(id), name }] }, id, screens);
  return withShare({ board, closed: [] }, id, share).board.sheets[0];
}

export const linkOf = ({ links }: LiveTabs, tab: string): LayoutLink | undefined => links?.find(link => link.tab === tab);
/** The link of the open tab that has the layout `sheet`. */
export const openLinkTo = ({ board, links }: LiveTabs, sheet: string): LayoutLink | undefined => links?.find(link => link.sheet === sheet && board.sheets.some(({ id }) => id === link.tab));
/** The list with the links of the tabs it holds, open or closed. */
function keepLinks({ board, closed }: LiveTabs, links: readonly LayoutLink[] = []): LiveTabs {
  const kept = links.filter(({ tab }) => board.sheets.some(({ id }) => id === tab) || closed.some(({ sheet }) => sheet.id === tab));
  return kept.length > 0 ? { board, closed, links: kept } : { board, closed };
}
/** The list with this link of `tab`, or without one: also when it is open and another open tab has that layout. */
export function withLink(tabs: LiveTabs, tab: string, link: Omit<LayoutLink, 'tab'> | null): LiveTabs {
  const others = keepLinks(tabs, tabs.links?.filter(one => one.tab !== tab));
  const taken = link && tabs.board.sheets.some(({ id }) => id === tab) && openLinkTo(others, link.sheet);
  return link && !taken ? keepLinks(others, [...others.links ?? [], { ...link, tab }]) : others;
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

/** A closed tab put back in its place without showing it; the same list for an id that is not closed. It has no layout any more that another open tab has by now. */
export function returnTab(tabs: LiveTabs, id: string): LiveTabs {
  const back = tabs.closed.find(({ sheet }) => sheet.id === id);
  if (!back) return tabs;
  const at = Math.min(back.index, tabs.board.sheets.length);
  const open = { board: { ...tabs.board, sheets: [...tabs.board.sheets.slice(0, at), back.sheet, ...tabs.board.sheets.slice(at)] }, closed: tabs.closed.filter(one => one !== back) };
  return withLink(keepLinks(open, tabs.links), id, linkOf(tabs, id) ?? null);
}

/** The width of a tab's first screen in percent of the two, and the same tab with another one. */
export const shareOf = ({ tree }: Sheet): number => (tree.type === 'branch' && tree.sizes.length === 2 ? tree.sizes[0] : 50);
export const withShare = (tabs: LiveTabs, id: string, share: number): LiveTabs => onTabs(tabs, board => {
  const tree = board.sheets.find(sheet => sheet.id === id)?.tree;
  return tree?.type === 'branch' ? setTree(board, id, { ...tree, sizes: [share, 100 - share] }) : board;
});

/** The list a person with one tab starts from when a second one opens, they set the width of two screens, or they save a layout. `held` is what an earlier list left: its other tabs count no more, its closed ones do. */
export function startTabs(held: LiveTabs | null, shown: ShownTab): LiveTabs {
  const sheet = held?.board.sheets.find(({ id }) => id === shown.tab) ?? held?.closed.find(one => one.sheet.id === shown.tab)?.sheet ?? blankTab(shown.tab);
  const closed = held?.closed.filter(one => one.sheet.id !== shown.tab) ?? [];
  return showTab(keepLinks({ board: { v: 2, activeSheetId: sheet.id, sheets: [sheet] }, closed }, held?.links), shown);
}

/** Closes a tab and gives its neighbour, the one to show if the entry shows the closed one; null for the last tab, which stays, and for one that is not open. */
export function closeTab(tabs: LiveTabs, id: string): { tabs: LiveTabs; next: Sheet } | null {
  if (tabs.board.sheets.length < 2) return null;
  const result = removeSheet(tabs.board, id, '');
  if (!result) return null;
  const { board, removed: { sheet, index } } = result;
  return { tabs: keepLinks({ board, closed: [{ sheet, index }, ...tabs.closed].slice(0, MAX_CLOSED) }, tabs.links), next: board.sheets[Math.min(index, board.sheets.length - 1)] };
}
