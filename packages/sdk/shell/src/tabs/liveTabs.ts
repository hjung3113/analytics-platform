import { RETURN_TO_KEY } from '@ap/contracts';
import type { PaneScreen } from '@ap/kernel/host';
import { addPane, boardVersionFor, closePane, MAX_SHEETS, MAX_TABS, newSheet, removeSheet, samePane, setActiveSheet, setLayout, setTree, type Board, type LayoutNode, type PaneSlot, type RemovedSheet, type Sheet } from '../board/boardModel';
import { groupsOf, reinsertNear, reinsertPane, treeShape } from '../board/boardDockTree';
import { MAIN_PANE } from '../frame/sideSplit';
import type { PanePlaces } from './menuPick';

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
/** What a saved layout holds of a sheet: its screens, the first one's share in percent of a plain pair (else 50), and `tree` for two or more screens that are no plain pair. */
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

export const sideIdsOf = ({ panes }: Sheet): string[] => panes.slice(1).flatMap(({ id, screen }) => (screen ? [id] : []));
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

/**
 * A plain pair: two panes side by side, the first screen (`panes[0]`) first. A tab draws it as its split; the dock draws any other two or more.
 */
export const isPlainPair = ({ panes, tree }: Sheet): boolean => panes.length === 2 && tree.type === 'branch' && tree.dir === 'row' && tree.children.length === 2
  && tree.children.every((child, i) => child.type === 'group' && child.panes.length === 1 && child.panes[0] === panes[i].id);
/** Two single panes side by side in a row, whichever of them is `panes[0]`. */
const isRowPair = ({ panes, tree }: Sheet): boolean => panes.length === 2 && tree.type === 'branch' && tree.dir === 'row' && tree.children.length === 2
  && tree.children.every(child => child.type === 'group' && child.panes.length === 1);
/** The width set for the two screens of a tab whose sheet keeps more panes: the tree says it no more, so it stays where the board keeps the width of a layout it left. */
const withPairShare = (sheet: Sheet, share: number): Sheet => ({ ...sheet, gridMemory: { ...sheet.gridMemory, '1x2': { columns: [share, 100 - share], rows: [[100], [100]], collapsed: [] } } });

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

/** The sheet showing `screens`, itself when it does already. Without ids the side screens are the ones shown before, in their order. */
function withScreens(board: Board, id: string, screens: readonly PaneScreen[], rawSideIds?: readonly string[]): Board {
  const shown = screens.slice(0, MAX_SCREENS);
  const found = board.sheets.find(sheet => sheet.id === id);
  if (!found) return board;
  let current = found;
  const sideIds = resolveSideIds(shown.length - 1, rawSideIds ?? sideIdsOf(current), new Set([current.panes[0].id]));

  // One screen or a plain pair, and no pane to keep a place for: closing the side leaves a sheet of one pane.
  if (shown.length <= 2 && (current.panes.length === 1 || isPlainPair(current))) {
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

  // A replacement changes the place id but reuses its dock cell. Match the remaining screens by id.
  const activeSides = sideIdsOf(current);
  const removed = activeSides.filter(sideId => !sideIds.includes(sideId));
  const inserted = sideIds.filter(sideId => !current.panes.some(pane => pane.id === sideId));
  if (activeSides.length === sideIds.length && removed.length === 1 && inserted.length === 1
    && activeSides.indexOf(removed[0]) === sideIds.indexOf(inserted[0])) {
    const [from] = removed, [to] = inserted;
    current = {
      ...current,
      panes: current.panes.map(pane => pane.id === from ? { ...pane, id: to } : pane),
      selectedPaneId: current.selectedPaneId === from ? to : current.selectedPaneId,
      tree: renameInTree(current.tree, from, to),
    };
    board = { ...board, sheets: board.sheets.map(sheet => sheet.id === id ? current : sheet) };
  }

  // Anything else: match side screens by id, keep closed ones as empty panes in place, and add unknown ids via `addPane`.
  const wanted = new Map(sideIds.map((sideId, i) => [sideId, shown[i + 1]]));
  const knownSides = new Set(current.panes.slice(1).map(p => p.id));
  const unchanged = sameScreen(shown[0], current.panes[0].screen)
    && current.panes.slice(1).every(p => sameScreen(wanted.get(p.id) ?? null, p.screen))
    && sideIds.every(sideId => knownSides.has(sideId));
  if (unchanged) return current === found ? board : stamped(board);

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
  let nextBoard: Board = { ...board, sheets: board.sheets.map(sheet => (sheet.id === id ? { ...(isPlainPair(sheet) ? withPairShare(sheet, shareOf(sheet)) : sheet), panes: [updatedFirst, ...kept, ...newlyEmpty] } : sheet)) };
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

/**
 * What a sheet holds. The period a side screen was opened over (`carried`) is left out of the saved Board. The period itself
 * is in the query. The share is the one its tree gives; `tabProjection` is the reading of a tab.
 */
export function projectionOf(sheet: Sheet): Projection {
  const pruned = pruneEmpty(sheet);
  if (!pruned) return { screens: [], share: 50 };
  const byId = new Map(pruned.panes.flatMap(p => (p.screen ? [[p.id, cleanScreen(p.screen)] as const] : [])));
  if (byId.size === 1) return { screens: [...byId.values()], share: 50 };
  if (isRowPair(pruned) && pruned.tree.type === 'branch') {
    const screens = pruned.tree.children.flatMap(child => (child.type === 'group' ? byId.get(child.panes[0]) ?? [] : []));
    return { screens, share: roundTenth(pruned.tree.sizes[0]) };
  }
  const screens: PaneScreen[] = [];
  const walk = (node: LayoutNode): ProjectionTree => (node.type === 'group'
    ? { type: 'group', panes: node.panes.flatMap(id => { const s = byId.get(id); if (!s) return []; const idx = screens.length; screens.push(s); return [idx]; }) }
    : { type: 'branch', dir: node.dir, sizes: node.sizes.map(roundTenth), children: node.children.map(walk) });
  return { screens, share: 50, tree: walk(pruned.tree) };
}
/** What a tab shows, with the width its two screens are drawn at (`shareOf`). */
export const tabProjection = (sheet: Sheet): Projection => {
  const projection = projectionOf(sheet);
  const pruned = pruneEmpty(sheet);
  return pruned && pruned !== sheet && isPlainPair(pruned) ? { ...projection, share: roundTenth(shareOf(sheet)) } : projection;
};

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

/** `sheet` under another id and name, with its panes in the order of `panes` and nothing of what only the board or a visit knows. */
function copySheet(sheet: Sheet, panes: readonly PaneSlot[], id: string, name: string): Sheet {
  const selectedPaneId = panes.some(p => p.id === sheet.selectedPaneId) ? sheet.selectedPaneId : panes[0].id;
  return { id, name, panes: panes.map(p => ({ id: p.id, screen: p.screen && cleanScreen(p.screen), previous: null })), selectedPaneId, tree: copyTree(sheet.tree) };
}

/**
 * A new tab for a saved layout: its panes with a screen, in their places. The first one whose menu still has an address is the first screen
 * (`panes[0]`), without moving in the tree; the ones of removed menus come along. Null when no pane can open.
 */
export function sheetFromLayout(saved: Sheet, id: string, hasMenu: (screen: PaneScreen) => boolean): Sheet | null {
  const pruned = pruneEmpty(saved);
  const first = pruned?.panes.find(p => p.screen !== null && hasMenu(p.screen));
  return pruned && first ? copySheet(pruned, [first, ...pruned.panes.filter(p => p !== first)], id, '') : null;
}

/** A new Board sheet holding what a live tab shows, without its empty panes. */
export function sheetFromTab(shown: Sheet, id: string, name: string): Sheet {
  const pruned = pruneEmpty(shown) ?? shown;
  const { tree } = pruned;
  const share = shareOf(shown);
  return copySheet(isPlainPair(pruned) && tree.type === 'branch' ? { ...pruned, tree: { ...tree, sizes: [share, 100 - share] } } : pruned, pruned.panes, id, name);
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

const pairShare = (sheet: Sheet): number => (isPlainPair(sheet) && sheet.tree.type === 'branch' ? sheet.tree.sizes[0] : 50);
/** The width of a tab's first screen in percent of a plain pair, else 50; `withShare` gives the same tab with another one. */
export function shareOf(sheet: Sheet): number {
  const pruned = pruneEmpty(sheet) ?? sheet;
  return (pruned !== sheet && isPlainPair(pruned) ? sheet.gridMemory?.['1x2']?.columns[0] : undefined) ?? pairShare(pruned);
}
export const withShare = (tabs: LiveTabs, id: string, share: number): LiveTabs => onTabs(tabs, board => {
  const sheet = board.sheets.find(one => one.id === id);
  const pruned = sheet && pruneEmpty(sheet);
  if (!pruned || !isPlainPair(pruned)) return board;
  if (pruned === sheet) return sheet.tree.type === 'branch' ? setTree(board, id, { ...sheet.tree, sizes: [share, 100 - share] }) : board;
  return { ...board, sheets: board.sheets.map(one => (one === sheet ? withPairShare(sheet, share) : one)) };
});

/** The sheet as the dock draws it, its panes with a screen only; null for one screen or a plain pair, which need no dock. */
export function dockSheetOf(sheet: Sheet): Sheet | null {
  const pruned = pruneEmpty(sheet);
  return pruned && pruned.panes.length > 1 && !isPlainPair(pruned) ? pruned : null;
}

/** Where the tree of `sheet`, as the dock draws it, puts each pane: known before the dock is there. */
export function placesOf(sheet: Sheet): PanePlaces {
  const first = sheet.panes[0]?.id;
  return Object.fromEntries(groupsOf(sheet.tree).flatMap(({ panes, active }) => {
    const front = panes.includes(sheet.selectedPaneId) ? sheet.selectedPaneId : active;
    return panes.map(id => [id === first ? MAIN_PANE : id, { visible: id === front, lone: panes.length === 1 }]);
  }));
}

/**
 * The tab with the arrangement `tree` of the panes that `dockSheetOf` draws. Empty panes keep their exact places while only sizes and the tabs in front
 * change; across a change of shape each empty pane stays anchored near its former group or neighbour while one still exists, and is dropped only when no
 * such anchor remains (so a screen that comes back then gets a place as a new screen does).
 */
export const withTree = (tabs: LiveTabs, id: string, tree: LayoutNode): LiveTabs => onTabs(tabs, board => {
  const sheet = board.sheets.find(one => one.id === id);
  const pruned = sheet && pruneEmpty(sheet);
  if (!pruned || groupsOf(tree).flatMap(({ panes }) => panes).some(pane => !pruned.panes.some(one => one.id === pane))) return board;
  if (pruned === sheet) return setTree(board, id, tree);
  // The empty panes go one by one, and come back into the new arrangement in the opposite order.
  const steps: { pane: string; before: LayoutNode }[] = [];
  let rest: Board = { ...board, sheets: [sheet] };
  for (const { id: pane } of sheet.panes.filter(({ screen }) => screen === null)) {
    const [now] = rest.sheets;
    const closed = closePane(rest, id, now.panes.findIndex(one => one.id === pane));
    if (!closed) return board;
    steps.push({ pane, before: now.tree });
    rest = closed.board;
  }
  if (JSON.stringify(treeShape(tree)) === JSON.stringify(treeShape(pruned.tree))) {
    return setTree(board, id, steps.reduceRight((now, { pane, before }) => reinsertPane(before, now, pane), tree));
  }
  let nextTree = tree;
  const dropped = new Set<string>();
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const { pane, before } = steps[i];
    const placed = reinsertNear(before, nextTree, pane);
    if (placed) nextTree = placed;
    else dropped.add(pane);
  }
  const keptSheet = dropped.size === 0 ? sheet : { ...sheet, panes: sheet.panes.filter(({ id: paneId }) => !dropped.has(paneId)) };
  return setTree({ ...board, sheets: board.sheets.map(one => (one === sheet ? keptSheet : one)) }, id, nextTree);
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
