import { isValidDockTree, removePanel } from '@ap/components/dock';
import { RETURN_TO_KEY } from '@ap/contracts';
import type { PaneScreen } from '@ap/kernel/host';
import { addPane, boardVersionFor, cleanTree, closePane, MAX_GROUPS, MAX_SHEETS, MAX_TABS, newSheet, removeSheet, samePane, setActiveSheet, setTree, type Board, type LayoutNode, type PaneSlot, type RemovedSheet, type Sheet } from '../board/boardModel';
import { fromDockTree, groupsOf, reconcileSelection, toDockTree } from '../board/boardDockTree';
import { memoryOf, withGridMemory } from '../board/boardGrid';
import { MAIN_PANE } from '../frame/sideSplit';
import type { PanePlaces } from './menuPick';

/**
 * The live tabs of a window (ADR-0190), in the board's model: a tab is one sheet whose panes are exactly the history entry's screens in the
 * entry's order — its first pane (`panes[0]`) is the first screen (keeping its own id) and the rest are the side screens keyed by their history
 * side id. The sheet's id is the tab's id. An empty name stands for the title of the menu shown first.
 * Each set of pane ids shown together has its own arrangement: the shown set's is `sheet.tree`, and up to `MAX_ARRANGEMENTS` sets in total
 * (including the shown one) are kept in `sheet.arrangements`, latest left last. Nothing is parked as an empty pane.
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
/** The most multi-screen sets whose arrangement a tab remembers, including the shown one. */
export const MAX_ARRANGEMENTS = 10;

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

/** Removes every empty pane from `sheet` using `closePane` (for saved layouts, board sheets, and legacy stored tabs). Null when no pane holds a screen. */
export function pruneEmpty(sheet: Sheet): Sheet | null {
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

/** Two single panes side by side in a row with `firstId` on the left. */
const isPlainPairTree = (tree: LayoutNode, firstId: string): tree is Extract<LayoutNode, { type: 'branch' }> =>
  tree.type === 'branch' && tree.dir === 'row' && tree.children.length === 2
  && tree.children[0].type === 'group' && tree.children[0].panes.length === 1 && tree.children[0].panes[0] === firstId
  && tree.children[1].type === 'group' && tree.children[1].panes.length === 1;
/**
 * A plain pair: two panes side by side, the first screen (`panes[0]`) first. A tab draws it as its split; the dock draws any other two or more.
 */
export const isPlainPair = ({ panes, tree }: Sheet): boolean => panes.length === 2 && isPlainPairTree(tree, panes[0].id)
  && tree.children[1].type === 'group' && tree.children[1].panes[0] === panes[1].id;
/** Two single panes side by side in a row, whichever of them is `panes[0]`. */
const isRowPair = ({ panes, tree }: Sheet): boolean => panes.length === 2 && tree.type === 'branch' && tree.dir === 'row' && tree.children.length === 2
  && tree.children.every(child => child.type === 'group' && child.panes.length === 1);
/** What names a set of screens shown together, whatever their order, keeping id boundaries intact. */
export const setKeyOf = (ids: readonly string[]): string => JSON.stringify([...ids].sort());
const treeKeyOf = (tree: LayoutNode): string => setKeyOf(groupsOf(tree).flatMap(group => group.panes));
const rememberPairShare = (sheet: Sheet, share: number): Sheet =>
  withGridMemory(sheet, '1x2', { columns: [share, 100 - share], rows: [[100], [100]], collapsed: [] });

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
  const firstId = found.panes[0].id;
  const sideIds = resolveSideIds(shown.length - 1, rawSideIds ?? sideIdsOf(found), new Set([firstId]));
  const nextIds = [firstId, ...sideIds];
  if (found.panes.length === shown.length
    && found.panes.every((pane, i) => pane.id === nextIds[i] && sameScreen(pane.screen, shown[i]))) return board;

  const oldById = new Map(found.panes.map(pane => [pane.id, pane]));
  const oldKey = setKeyOf(found.panes.map(pane => pane.id));
  const newKey = setKeyOf(nextIds);
  if (oldKey === newKey) {
    const panes: PaneSlot[] = nextIds.map((paneId, i) => {
      const old = oldById.get(paneId);
      const next = shown[i];
      return { id: paneId, screen: next, previous: old?.screen && old.screen.menuId !== next.menuId ? old.screen : old?.previous ?? null };
    });
    return stamped({ ...board, sheets: board.sheets.map(sheet => (sheet.id === id ? { ...sheet, panes } : sheet)) });
  }

  const base = isPlainPair(found) ? rememberPairShare(found, pairShare(found)) : found;
  const arrangements = (base.arrangements ?? []).filter(tree => treeKeyOf(tree) !== oldKey);
  if (found.panes.length >= 2) arrangements.push(copyTree(found.tree));

  const oldSides = found.panes.slice(1).map(pane => pane.id);
  const removed = oldSides.filter(sideId => !sideIds.includes(sideId));
  const added = sideIds.filter(sideId => !oldSides.includes(sideId));
  const replaced = oldSides.length === sideIds.length && removed.length === 1 && added.length === 1
    ? { from: removed[0], to: added[0] }
    : null;

  const hit = arrangements.findIndex(tree => treeKeyOf(tree) === newKey);
  let nextTree: LayoutNode;
  if (hit !== -1) {
    nextTree = copyTree(arrangements[hit]);
    arrangements.splice(hit, 1);
  } else if (shown.length === 1) {
    nextTree = { type: 'group', panes: [firstId], active: firstId };
  } else if (found.panes.length === 1 && shown.length === 2) {
    const share = memoryOf(base, '1x2').columns[0];
    nextTree = {
      type: 'branch', dir: 'row', sizes: [share, 100 - share],
      children: [{ type: 'group', panes: [firstId], active: firstId }, { type: 'group', panes: [sideIds[0]], active: sideIds[0] }],
    };
  } else if (replaced) {
    nextTree = renameInTree(found.tree, replaced.from, replaced.to);
  } else {
    let tree = copyTree(found.tree);
    for (const closedId of removed) tree = fromDockTree(removePanel(toDockTree(tree), closedId));
    const keptPanes = found.panes.filter(pane => !removed.includes(pane.id));
    const keptSelected = keptPanes.some(pane => pane.id === found.selectedPaneId) ? found.selectedPaneId : firstId;
    let tmp: Board = { v: boardVersionFor([found]), activeSheetId: id, sheets: [reconcileSelection({ ...found, panes: keptPanes, selectedPaneId: keptSelected, tree })] };
    for (const sideId of added) {
      const nextScreen = shown[sideIds.indexOf(sideId) + 1];
      tmp = addPane(tmp, id, false, { id: sideId, screen: nextScreen, inLargest: true });
    }
    nextTree = tmp.sheets[0].tree;
  }

  const limit = shown.length > 1 ? MAX_ARRANGEMENTS - 1 : MAX_ARRANGEMENTS;
  const keptArrangements = arrangements.slice(-limit);
  const beside = shown.length === 1 ? found.panes[1]?.screen ?? null : null;
  const panes: PaneSlot[] = nextIds.map((paneId, i) => {
    const old = i === 0 ? found.panes[0] : oldById.get(replaced && paneId === replaced.to ? replaced.from : paneId);
    const next = shown[i];
    const previous = old
      ? (old.screen && old.screen.menuId !== next.menuId ? old.screen : old.previous ?? (i === 0 ? beside : null))
      : null;
    return { id: paneId, screen: next, previous };
  });
  const rawSelected = replaced && found.selectedPaneId === replaced.from ? replaced.to : found.selectedPaneId;
  const selectedPaneId = nextIds.includes(rawSelected) ? rawSelected : firstId;
  const { arrangements: _dropped, ...restBase } = base;
  const nextSheet = reconcileSelection({
    ...restBase,
    panes,
    selectedPaneId,
    tree: nextTree,
    ...(keptArrangements.length > 0 ? { arrangements: keptArrangements } : {}),
  });
  return stamped({ ...board, sheets: board.sheets.map(sheet => (sheet.id === id ? nextSheet : sheet)) });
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
/** What a tab shows: its shown set only, without remembered arrangements. */
export const tabProjection = projectionOf;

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

/** A new Board sheet holding what a live tab shows, without its remembered arrangements. */
export function sheetFromTab(shown: Sheet, id: string, name: string): Sheet {
  return copySheet(shown, shown.panes, id, name);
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

/**
 * Writes `tree` to the arrangement of its own pane set inside tab `id`: the shown tree when that set is shown, otherwise the remembered
 * entry in place, or appended as the latest within `MAX_ARRANGEMENTS`. A plain-pair report for a set that is no longer shown also updates
 * the tab's remembered pair ratio (`gridMemory['1x2']`). Invalid trees, sets without the tab's first pane, and unknown tabs change nothing.
 */
function applyTree(board: Board, id: string, tree: LayoutNode): Board {
  const sheet = board.sheets.find(one => one.id === id);
  if (!sheet) return board;
  const firstId = sheet.panes[0].id;
  const ids = new Set<string>();
  const clean = cleanTree(tree, null, ids, MAX_GROUPS);
  if (!clean || ids.size < 2 || ids.size > MAX_SCREENS || !ids.has(firstId)
    || groupsOf(clean).length > MAX_GROUPS || !isValidDockTree(toDockTree(clean), [...ids])) return board;
  const key = setKeyOf([...ids]);
  const shownKey = setKeyOf(sheet.panes.map(pane => pane.id));
  if (key === shownKey) return setTree(board, id, clean);

  const existing = sheet.arrangements ?? [];
  const at = existing.findIndex(one => treeKeyOf(one) === key);
  const sameEntry = at !== -1 && JSON.stringify(existing[at]) === JSON.stringify(clean);
  const limit = sheet.panes.length > 1 ? MAX_ARRANGEMENTS - 1 : MAX_ARRANGEMENTS;
  const arrangements = sameEntry ? existing
    : at !== -1 ? existing.map((one, i) => (i === at ? clean : one))
    : [...existing, clean].slice(-limit);
  let nextSheet: Sheet = arrangements === existing ? sheet : { ...sheet, arrangements };
  if (isPlainPairTree(clean, firstId) && memoryOf(nextSheet, '1x2').columns[0] !== clean.sizes[0]) {
    nextSheet = rememberPairShare(nextSheet, clean.sizes[0]);
  }
  if (nextSheet === sheet) return board;
  return stamped({ ...board, sheets: board.sheets.map(one => (one.id === id ? nextSheet : one)) });
}

const pairShare = (sheet: Sheet): number => (isPlainPair(sheet) && sheet.tree.type === 'branch' ? sheet.tree.sizes[0] : 50);
/**
 * The width of a tab's first screen in percent of a plain pair, else 50; `withShare` writes it to the addressed `(id, side)` pair
 * (or the shown plain pair when `side` is omitted), without touching the shown tree when another set is on screen.
 */
export const shareOf = (sheet: Sheet): number => pairShare(sheet);
export const withShare = (tabs: LiveTabs, id: string, share: number, side?: string): LiveTabs => onTabs(tabs, board => {
  const sheet = board.sheets.find(one => one.id === id);
  if (!sheet) return board;
  if (side === undefined) {
    return isPlainPair(sheet) && sheet.tree.type === 'branch'
      ? setTree(board, id, { ...sheet.tree, sizes: [share, 100 - share] })
      : board;
  }
  const firstId = sheet.panes[0].id;
  if (side === '' || side === firstId) return board;
  return applyTree(board, id, {
    type: 'branch', dir: 'row', sizes: [share, 100 - share],
    children: [{ type: 'group', panes: [firstId], active: firstId }, { type: 'group', panes: [side], active: side }],
  });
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

/** Writes `tree` to the arrangement of its own pane set in tab `id`, leaving the shown tree untouched when that set is not shown. */
export const withTree = (tabs: LiveTabs, id: string, tree: LayoutNode): LiveTabs => onTabs(tabs, board => applyTree(board, id, tree));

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
