import { RETURN_TO_KEY } from '@ap/contracts';
import type { PaneScreen } from '@ap/kernel/host';
import { groupsOf } from '../board/boardDockTree';
import { addPane, boardVersionFor, closePane, MAX_SHEETS, MAX_TABS, newSheet, removeSheet, samePane, setActiveSheet, setLayout, setTree, type Board, type LayoutNode, type PaneSlot, type RemovedSheet, type Sheet } from '../board/boardModel';

/**
 * The live tabs of a window (ADR-0190), in the board's model: a tab is one sheet, its first pane (`panes[0]`) the first screen and the rest
 * the side screens keyed by their history side id. The sheet's id is the tab's id. An empty name stands for the title of the menu shown first.
 * What the shown tab displays belongs to the history entry, so the list only copies it (`showTab`); of the other tabs it is the owner.
 * A pane's `previous` is the last screen of another menu that gave way to it. A side screen that closes is kept there for the first pane,
 * when that has none.
 * `links` name the saved layouts of open and closed tabs. They stand beside the sheets, which only follow the entry.
 */
export type LiveTabs = { board: Board; closed: readonly ClosedTab[]; links?: readonly LayoutLink[] };
/** The last tabs closed, newest first, each with the place it had. */
export type ClosedTab = Pick<RemovedSheet, 'sheet' | 'index'>;
/** A sheet's layout tree as a saved layout compares it: shown pane indices in tree order, sizes rounded to 0.1%, no empty panes or active tabs. */
export type ProjectionTree =
  | { type: 'group'; panes: readonly number[] }
  | { type: 'branch'; dir: 'row' | 'column'; sizes: readonly number[]; children: readonly ProjectionTree[] };
/** What a saved layout holds of a sheet: its screens, the first one's share in percent of two side by side (else 50), and `tree` for three or more screens. */
export type Projection = { screens: readonly PaneScreen[]; share: number; tree?: ProjectionTree };
/** The tab was opened from the saved sheet `sheet`, or saved as it; `seen` is what that sheet held then. At most one open tab is linked to a sheet. */
export type LayoutLink = { tab: string; sheet: string; seen: Projection };
/** The tab the entry shows and its screens, the first one first, with optional ids of the side screens. Empty at an address of no menu, such as a share link. */
export type ShownTab = { tab: string; screens: readonly PaneScreen[]; sideIds?: readonly string[] };

/** The most tabs a person may open. A tab that an entry shows is kept beyond it: it is on screen. */
export const MAX_LIVE_TABS = MAX_SHEETS;
export const MAX_CLOSED = 10;
/** The most screens a tab may hold (one first screen plus up to seven side screens). */
export const MAX_SCREENS = MAX_TABS;
/** Round A temporary switch: layouts with more than this many screens still open on the board until round B draws them. */
export const DRAWN_SCREENS = 2;

export const screensOf = (sheet: Sheet): PaneScreen[] => sheet.panes.flatMap(({ screen }) => screen ?? []);
const stamped = (board: Board): Board => {
  const v = boardVersionFor(board.sheets);
  return board.v === v ? board : { ...board, v };
};
export const onTabs = (tabs: LiveTabs, change: (board: Board) => Board): LiveTabs => {
  const board = stamped(change(tabs.board));
  return board === tabs.board ? tabs : { ...tabs, board };
};

const sameScreen = (a: PaneScreen | null, b: PaneScreen | null) => JSON.stringify(a) === JSON.stringify(b);
const blankTab = (id: string): Sheet => ({ ...newSheet('', new Set()), id });
const roundTenth = (n: number) => Math.round(n * 10) / 10;
const copyTree = (node: LayoutNode): LayoutNode => (node.type === 'group'
  ? { type: 'group', panes: [...node.panes], active: node.active }
  : { type: 'branch', dir: node.dir, sizes: [...node.sizes], children: node.children.map(copyTree) });
const renameInTree = (node: LayoutNode, from: string, to: string): LayoutNode => (node.type === 'group'
  ? { type: 'group', panes: node.panes.map(id => (id === from ? to : id)), active: node.active === from ? to : node.active }
  : { ...node, children: node.children.map(child => renameInTree(child, from, to)) });

/** Removes every empty pane from `sheet` using `closePane`. Null when no pane holds a screen. */
function pruneEmpty(sheet: Sheet): Sheet | null {
  if (sheet.panes.every(({ screen }) => screen === null)) return null;
  if (sheet.panes.every(({ screen }) => screen !== null)) return sheet;
  let board: Board = { v: boardVersionFor([sheet]), activeSheetId: sheet.id, sheets: [sheet] };
  for (;;) {
    const empty = board.sheets[0].panes.findIndex(({ screen }) => screen === null);
    if (empty === -1) return board.sheets[0];
    const closed = closePane(board, sheet.id, empty);
    if (!closed) return board.sheets[0];
    board = closed.board;
  }
}

/** Deterministic unique ids for side screens when an entry omits them (`side`, `side-2`, …). */
function resolveSideIds(count: number, raw: readonly string[] | undefined, taken: Set<string>): string[] {
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const given = raw?.[i];
    let next = typeof given === 'string' && given !== '' && !taken.has(given) ? given : '';
    if (next === '') {
      if (!taken.has('side')) next = 'side';
      else for (let n = 2; ; n += 1) { const candidate = `side-${n}`; if (!taken.has(candidate)) { next = candidate; break; } }
    }
    taken.add(next);
    ids.push(next);
  }
  return ids;
}

/** The sheet showing `screens`, itself when it does already. */
function withScreens(board: Board, id: string, screens: readonly PaneScreen[], rawSideIds?: readonly string[]): Board {
  const shown = screens.slice(0, MAX_SCREENS);
  const current = board.sheets.find(sheet => sheet.id === id);
  if (!current) return board;
  const sideIds = resolveSideIds(shown.length - 1, rawSideIds, new Set([current.panes[0].id]));

  // One or two screens on a sheet of at most two panes stay as step 4: closing the side shrinks to 1x1.
  if (current.panes.length <= 2 && shown.length <= 2) {
    const beside = shown.length === 1 ? current.panes[1]?.screen ?? null : null;
    const sameTwo = !beside && current.panes.length === shown.length
      && (shown.length === 1 || current.panes[1].id === sideIds[0])
      && shown.every((screen, i) => sameScreen(screen, current.panes[i].screen));
    if (sameTwo) return board;
    const sized = setLayout(board, id, shown.length > 1 ? '1x2' : '1x1');
    return stamped({ ...sized, sheets: sized.sheets.map(sheet => {
      if (sheet.id !== id) return sheet;
      const renameId = shown.length === 2 && sheet.panes[1].id !== sideIds[0] ? sheet.panes[1].id : null;
      const panes = sheet.panes.map((pane, i) => ({
        id: i === 1 && renameId ? sideIds[0] : pane.id,
        screen: shown[i],
        previous: pane.screen && pane.screen.menuId !== shown[i].menuId ? pane.screen : pane.previous ?? beside,
      }));
      return {
        ...sheet,
        panes,
        selectedPaneId: renameId && sheet.selectedPaneId === renameId ? sideIds[0] : sheet.selectedPaneId,
        tree: renameId ? renameInTree(sheet.tree, renameId, sideIds[0]) : sheet.tree,
      };
    }) });
  }

  // Three or more panes: match side screens by id, keep closed ones as empty panes in place, and add unknown ids via `addPane`.
  const wanted = new Map(sideIds.map((sideId, i) => [sideId, shown[i + 1]]));
  const knownSides = new Set(current.panes.slice(1).map(p => p.id));
  const unchanged = sameScreen(shown[0], current.panes[0].screen)
    && current.panes.slice(1).every(p => sameScreen(wanted.get(p.id) ?? null, p.screen))
    && sideIds.every(sideId => knownSides.has(sideId));
  if (unchanged) return board;

  const firstPane = current.panes[0];
  const updatedFirst: PaneSlot = {
    ...firstPane,
    screen: shown[0],
    previous: firstPane.screen && firstPane.screen.menuId !== shown[0].menuId ? firstPane.screen : firstPane.previous,
  };
  const kept: PaneSlot[] = [];
  const newlyEmpty: PaneSlot[] = [];
  for (const pane of current.panes.slice(1)) {
    const next = wanted.get(pane.id);
    if (next !== undefined) {
      kept.push({ ...pane, screen: next, previous: pane.screen && pane.screen.menuId !== next.menuId ? pane.screen : pane.previous });
    } else if (pane.screen !== null) {
      // Newly emptied panes move to the end so empty panes stand in oldest-to-newest order for eviction at `MAX_TABS`.
      newlyEmpty.push({ ...pane, screen: null, previous: null });
    } else {
      kept.push(pane);
    }
  }
  let nextBoard: Board = { ...board, sheets: board.sheets.map(sheet => (sheet.id === id ? { ...sheet, panes: [updatedFirst, ...kept, ...newlyEmpty] } : sheet)) };
  for (const sideId of sideIds) {
    if (knownSides.has(sideId)) continue;
    const sheet = nextBoard.sheets.find(s => s.id === id);
    const nextScreen = wanted.get(sideId);
    if (!sheet || !nextScreen) continue;
    if (sheet.panes.length >= MAX_TABS) {
      const oldestEmpty = sheet.panes.findIndex((p, i) => i > 0 && p.screen === null);
      if (oldestEmpty !== -1) nextBoard = closePane(nextBoard, id, oldestEmpty)?.board ?? nextBoard;
    }
    nextBoard = addPane(nextBoard, id, false, { id: sideId, screen: nextScreen, inLargest: true });
  }
  return stamped(nextBoard);
}

/** `query` without the way back, which belongs to a visit. The other pairs keep their letters, so two of them compare as they are written. */
function withoutReturn(query: string): string {
  const kept = query.replace(/^\?/, '').split('&').filter(pair => pair !== '' && pair.split('=')[0] !== RETURN_TO_KEY);
  return kept.length > 0 ? `?${kept.join('&')}` : '';
}
const cleanScreen = ({ menuId, params, query }: PaneScreen): PaneScreen => ({ menuId, params: { ...params }, query: withoutReturn(query) });

/** The period a side screen was opened over (`carried`) is left out: the saved Board does not keep it, and the period itself is in the query. */
export function projectionOf(sheet: Sheet): Projection {
  const pruned = pruneEmpty(sheet);
  if (!pruned) return { screens: [], share: 50 };
  if (pruned.panes.length <= 2) {
    const { panes, tree } = sheet;
    const screens = panes.flatMap(({ screen }) => (screen ? [cleanScreen(screen)] : []));
    if (panes.length !== 2 || screens.length !== 2 || tree.type !== 'branch' || tree.dir !== 'row') return { screens, share: 50 };
    return { screens, share: tree.sizes[groupsOf(tree).findIndex(group => group.panes.includes(panes[0].id))] };
  }
  const byId = new Map(pruned.panes.flatMap(p => (p.screen ? [[p.id, cleanScreen(p.screen)] as const] : [])));
  const screens: PaneScreen[] = [];
  const walk = (node: LayoutNode): ProjectionTree => (node.type === 'group'
    ? { type: 'group', panes: node.panes.flatMap(id => { const s = byId.get(id); if (!s) return []; const idx = screens.length; screens.push(s); return [idx]; }) }
    : { type: 'branch', dir: node.dir, sizes: node.sizes.map(roundTenth), children: node.children.map(walk) });
  return { screens, share: 50, tree: walk(pruned.tree) };
}

export function sameTree(a: ProjectionTree | undefined, b: ProjectionTree | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.type !== b.type) return false;
  if (a.type === 'group') return b.type === 'group' && a.panes.length === b.panes.length && a.panes.every((n, i) => n === b.panes[i]);
  return b.type === 'branch' && a.dir === b.dir && a.sizes.length === b.sizes.length && a.sizes.every((s, i) => s === b.sizes[i])
    && a.children.length === b.children.length && a.children.every((c, i) => sameTree(c, b.children[i]));
}
export const sameProjection = (a: Projection, b: Projection) =>
  a.share === b.share && a.screens.length === b.screens.length && a.screens.every((screen, i) => samePane(screen, b.screens[i])) && sameTree(a.tree, b.tree);

/** A new sheet of one or two screens that shows `projection`. */
export function sheetOf({ screens, share }: Projection, id: string, name = ''): Sheet {
  const board = withScreens({ v: 2, activeSheetId: id, sheets: [{ ...blankTab(id), name }] }, id, screens);
  return withShare({ board, closed: [] }, id, share).board.sheets[0];
}

/**
 * Copies a saved layout sheet into a new live tab sheet: drops empty panes, puts the first pane whose menu still has an address at `panes[0]`
 * without moving it in the tree, and keeps removed menus as they are. Null when no pane can open. For one or two openable screens, stays as step 4.
 */
export function sheetFromLayout(saved: Sheet, id: string, hasMenu: (screen: PaneScreen) => boolean): Sheet | null {
  const pruned = pruneEmpty(saved);
  if (!pruned) return null;
  const firstIdx = pruned.panes.findIndex(p => p.screen !== null && hasMenu(p.screen));
  if (firstIdx === -1) return null;
  if (pruned.panes.length <= 2 && pruned.panes.every(p => p.screen !== null && hasMenu(p.screen))) return sheetOf(projectionOf(saved), id);
  const ordered = [pruned.panes[firstIdx], ...pruned.panes.filter((_, i) => i !== firstIdx)];
  const panes: PaneSlot[] = ordered.map(p => ({ id: p.id, screen: p.screen ? cleanScreen(p.screen) : null, previous: null }));
  const selectedPaneId = panes.some(p => p.id === pruned.selectedPaneId) ? pruned.selectedPaneId : panes[0].id;
  return { id, name: '', panes, selectedPaneId, tree: copyTree(pruned.tree) };
}

/** A new Board sheet holding what a live tab shows, without empty panes or `previous`, keeping ids and tree for three or more screens. */
export function sheetFromTab(shown: Sheet, id: string, name: string): Sheet {
  const pruned = pruneEmpty(shown);
  if (!pruned || pruned.panes.length <= 2) return sheetOf(projectionOf(shown), id, name);
  const panes: PaneSlot[] = pruned.panes.map(p => ({ id: p.id, screen: p.screen ? cleanScreen(p.screen) : null, previous: null }));
  const selectedPaneId = panes.some(p => p.id === pruned.selectedPaneId) ? pruned.selectedPaneId : panes[0].id;
  return { id, name, panes, selectedPaneId, tree: copyTree(pruned.tree) };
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
export function showTab(tabs: LiveTabs, { tab, screens, sideIds }: ShownTab): LiveTabs {
  if (screens.length === 0) return tabs;
  const { board } = tabs;
  if (board.sheets.some(sheet => sheet.id === tab)) {
    const next = withScreens(setActiveSheet(board, tab), tab, screens, sideIds);
    return sameSheets(next, board) ? tabs : { ...tabs, board: next };
  }
  const back = returnTab(tabs, tab);
  const { sheets } = back.board;
  const open = back === tabs ? [...sheets, blankTab(tab)] : sheets;
  return { ...back, board: withScreens({ ...board, v: boardVersionFor(open), activeSheetId: tab, sheets: open }, tab, screens, sideIds) };
}

/** A closed tab put back in its place without showing it; the same list for an id that is not closed. It has no layout any more that another open tab has by now. */
export function returnTab(tabs: LiveTabs, id: string): LiveTabs {
  const back = tabs.closed.find(({ sheet }) => sheet.id === id);
  if (!back) return tabs;
  const at = Math.min(back.index, tabs.board.sheets.length);
  const sheets = [...tabs.board.sheets.slice(0, at), back.sheet, ...tabs.board.sheets.slice(at)];
  const open = { board: { ...tabs.board, v: boardVersionFor(sheets), sheets }, closed: tabs.closed.filter(one => one !== back) };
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
  return showTab(keepLinks({ board: { v: boardVersionFor([sheet]), activeSheetId: sheet.id, sheets: [sheet] }, closed }, held?.links), shown);
}

/** Closes a tab and gives its neighbour, the one to show if the entry shows the closed one; null for the last tab, which stays, and for one that is not open. */
export function closeTab(tabs: LiveTabs, id: string): { tabs: LiveTabs; next: Sheet } | null {
  if (tabs.board.sheets.length < 2) return null;
  const result = removeSheet(tabs.board, id, '');
  if (!result) return null;
  const { board, removed: { sheet, index } } = result;
  return { tabs: keepLinks({ board: stamped(board), closed: [{ sheet, index }, ...tabs.closed].slice(0, MAX_CLOSED) }, tabs.links), next: board.sheets[Math.min(index, board.sheets.length - 1)] };
}
