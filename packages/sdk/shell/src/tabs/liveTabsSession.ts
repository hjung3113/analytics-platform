import { useCallback, useMemo } from 'react';
import { isRecord } from '@ap/contracts';
import type { Registry } from '@ap/kernel';
import { cellOf, readFirst, readPaneScreen } from '@ap/kernel/host';
import { groupsOf } from '../board/boardDockTree';
import { boardWithSuccessors, successorScreen } from '../board/boardMenus';
import { boardVersionFor, cleanTree, MAX_GROUPS, parseBoard, parseSheet, type Board, type LayoutNode, type Sheet } from '../board/boardModel';
import { createDocumentSessions, type DocumentUpdate } from '../board/boardSession';
import type { KeyValueStore } from '../board/boardStore';
import { parsePane } from '../board/boardTypes';
import { isPlainPair, linkOf, MAX_ARRANGEMENTS, MAX_CLOSED, MAX_SCREENS, pruneEmpty, setKeyOf, withLastPairShare, withLink, type ClosedTab, type LayoutLink, type LiveTabs, type ProjectionTree } from './liveTabs';
import { liveTabsKey } from './liveTabsKey';

export { liveTabsKey };
const VERSION = 1;

/** A window's own storage: no other window writes it, and a duplicated one starts from a copy. Resolved on each call, because touching it can throw. */
const windowStorage: KeyValueStore = { getItem: key => sessionStorage.getItem(key), setItem: (key, value) => { sessionStorage.setItem(key, value); } };

const readPane = (value: unknown) => (value === null ? null : readPaneScreen(value));
/** A tab shows its first screen (a blank tab has one empty pane). Legacy stored sheets with parked empty side panes are accepted here and pruned on read; a two-pane plain pair missing a screen is invalid. */
const isWhole = (sheet: Sheet) => sheet.panes.length === 1 || (sheet.panes[0].screen !== null && (sheet.panes[1].screen !== null || !isPlainPair(sheet)));

/** Valid remembered arrangements have distinct sets of 2..MAX_SCREENS panes and at most MAX_GROUPS groups. Earlier sets can have a different first pane. */
function parseArrangements(raw: readonly unknown[], sheet: Sheet, stablePlaces: boolean): LayoutNode[] | undefined {
  const seenSets = new Set<string>([setKeyOf(sheet.panes.map(pane => pane.id))]);
  const kept: LayoutNode[] = [];
  for (const item of raw) {
    const ids = new Set<string>();
    // A valid tree with at most MAX_GROUPS groups is never deeper than MAX_GROUPS; bound recursion so an overdeep entry costs only itself.
    const tree = cleanTree(item, null, ids, MAX_GROUPS);
    if (!tree || ids.size < 2 || ids.size > MAX_SCREENS || (!stablePlaces && !ids.has(sheet.panes[0].id)) ||
      groupsOf(tree).length > MAX_GROUPS) continue;
    const key = setKeyOf([...ids]);
    if (seenSets.has(key)) continue;
    seenSets.add(key);
    kept.push(tree);
  }
  const limit = sheet.panes.length > 1 ? MAX_ARRANGEMENTS - 1 : MAX_ARRANGEMENTS;
  const trimmed = kept.slice(-limit);
  return trimmed.length > 0 ? trimmed : undefined;
}

/** `sheet` without its empty panes, a plain pair with the share it had before. */
function withoutEmpty(sheet: Sheet): Sheet | null {
  const pruned = pruneEmpty(sheet);
  if (!pruned) return null;
  const tree = withLastPairShare(pruned.tree, pruned.panes[0].id, sheet);
  return tree === pruned.tree ? pruned : { ...pruned, tree };
}

/**
 * Normalizes a stored tab sheet and parses its `arrangements`. A list of an older version keeps closed screens as empty panes of one tree: it gives
 * back what is shown and that whole old tree as one remembered arrangement, and from the first step after that only the rules of `liveTabs.ts` hold.
 */
function readTabSheet(raw: unknown, sheet: Sheet): Sheet | null {
  if (!isWhole(sheet)) return null;
  const parked = sheet.panes.some(pane => pane.screen === null);
  const next = sheet.panes.length > 1 && parked ? withoutEmpty(sheet) : sheet;
  if (!next) return null;
  const stored = isRecord(raw) && Array.isArray(raw.arrangements) ? raw.arrangements : [];
  const candidate = isRecord(raw) ? readFirst(raw.first, next.panes.slice(1).map(({ id }) => id)) : undefined;
  const original = isRecord(raw) ? raw.originalPane : undefined;
  const originalPane = typeof original === 'string' && original !== '' &&
    (isRecord(raw) && raw.first !== undefined
      ? candidate === next.panes[0].id && next.panes.every(({ id }) => cellOf(id) !== cellOf(original))
      : original === next.panes[0].id) ? original : undefined;
  const first = originalPane === undefined ? undefined : candidate;
  const arrangements = parseArrangements(next === sheet ? stored : [...stored, sheet.tree], next, originalPane !== undefined);
  return first === undefined && !arrangements && originalPane === undefined ? next
    : { ...next, ...(arrangements && { arrangements }), ...(first !== undefined && { first }), ...(originalPane !== undefined && { originalPane }) };
}

function parseProjectionTree(node: unknown, count: number, seen: Set<number>, depth = 0): ProjectionTree | null {
  // Every branch splits into at least two children, so a valid tree of `count` screens is never deeper than `count`.
  if (depth > count || !isRecord(node)) return null;
  if (node.type === 'group') {
    if (!Array.isArray(node.panes) || node.panes.length === 0) return null;
    const panes: number[] = [];
    for (const index of node.panes) {
      if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= count || seen.has(index)) return null;
      seen.add(index);
      panes.push(index);
    }
    return { type: 'group', panes };
  }
  if (node.type !== 'branch' || (node.dir !== 'row' && node.dir !== 'column') || !Array.isArray(node.children) || node.children.length < 2
    || !Array.isArray(node.sizes) || node.sizes.length !== node.children.length) return null;
  const sizes: number[] = [];
  let sum = 0;
  for (const size of node.sizes) {
    if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0 || size >= 100) return null;
    sizes.push(size);
    sum += size;
  }
  if (Math.abs(sum - 100) > sizes.length * 0.1) return null;
  const children: ProjectionTree[] = [];
  for (const child of node.children) {
    const parsed = parseProjectionTree(child, count, seen, depth + 1);
    if (!parsed) return null;
    children.push(parsed);
  }
  return { type: 'branch', dir: node.dir, sizes, children };
}

function parseClosedTab(value: unknown): ClosedTab | null {
  if (!isRecord(value) || typeof value.index !== 'number' || !Number.isInteger(value.index) || value.index < 0) return null;
  const parsed = parseSheet(value.sheet, MAX_SCREENS, readPane);
  const sheet = parsed && readTabSheet(value.sheet, parsed);
  return sheet ? { sheet, index: value.index } : null;
}
/** The closed tabs that can be read, the newest of each id; an id is open or closed, never both. */
function parseClosed(value: unknown, open: readonly { id: string }[]): ClosedTab[] {
  const ids = new Set(open.map(({ id }) => id));
  const closed = (Array.isArray(value) ? value : []).flatMap(one => parseClosedTab(one) ?? []);
  return closed.filter(({ sheet: { id } }) => !ids.has(id) && ids.add(id)).slice(0, MAX_CLOSED);
}
function parseLink(value: unknown): LayoutLink | null {
  if (!isRecord(value) || typeof value.tab !== 'string' || typeof value.sheet !== 'string' || value.sheet === '' || !isRecord(value.seen)) return null;
  const { screens: stored, share, tree: storedTree } = value.seen;
  if (!Array.isArray(stored) || stored.length < 1 || stored.length > MAX_SCREENS || typeof share !== 'number' || !(share > 0 && share < 100)) return null;
  const screens = stored.flatMap(screen => parsePane(screen) ?? []);
  if (screens.length !== stored.length) return null;
  // Three or more screens always have one; two without are a plain pair.
  if (storedTree === undefined) return screens.length > 2 ? null : { tab: value.tab, sheet: value.sheet, seen: { screens, share } };
  if (screens.length === 1) return null;
  const seen = new Set<number>();
  const tree = parseProjectionTree(storedTree, screens.length, seen);
  return tree && seen.size === screens.length ? { tab: value.tab, sheet: value.sheet, seen: { screens, share, tree } } : null;
}
/** The list with the links to saved layouts that can be read, the first of each tab. One that cannot be read costs that link only. */
const withLinks = (tabs: LiveTabs, links: unknown): LiveTabs => (Array.isArray(links) ? links : []).reduce<LiveTabs>((list, value) => {
  const link = parseLink(value);
  return link && !linkOf(list, link.tab) ? withLink(list, link.tab, link) : list;
}, tabs);
/** Null for anything that is not a list this version wrote: the window then goes on with the shown tab. What it lets in, `liveTabs.ts` takes as it is. */
function parseLiveTabs(raw: string | null): LiveTabs | null {
  if (raw === null) return null;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!isRecord(value) || value.v !== VERSION) return null;
  const board = parseBoard(value.board, { maxSheets: Infinity, maxPanes: MAX_SCREENS, readPane });
  if (!board) return null;
  const rawSheets = isRecord(value.board) && Array.isArray(value.board.sheets) ? value.board.sheets : [];
  const sheets: Sheet[] = [];
  for (let i = 0; i < board.sheets.length; i += 1) {
    const sheet = readTabSheet(rawSheets[i], board.sheets[i]);
    if (!sheet) return null;
    sheets.push(sheet);
  }
  return withLinks({ board: { ...board, v: boardVersionFor(sheets), sheets }, closed: parseClosed(value.closed, sheets) }, value.links);
}

const sessions = createDocumentSessions<LiveTabs | null>({
  storage: windowStorage,
  key: liveTabsKey,
  load(storage, owner) {
    try { return { board: parseLiveTabs(storage.getItem(liveTabsKey(owner))), notice: null, readOnly: false }; } catch { return { board: null, notice: null, readOnly: false, unavailable: true }; }
  },
  save(storage, owner, tabs) {
    if (!tabs) return 'saved';
    const board = { ...tabs.board, v: boardVersionFor(tabs.board.sheets) };
    try { storage.setItem(liveTabsKey(owner), JSON.stringify({ v: VERSION, ...tabs, board })); return 'saved'; } catch {
      // An older list would bring back tabs that were closed since. Without one the next document goes on with the shown tab.
      try { sessionStorage.removeItem(liveTabsKey(owner)); } catch { /* storage is blocked: nothing is read from it either */ }
      return 'failed';
    }
  },
});

/** Open tabs, closed tabs, and layout links with every retired menu id moved to its successor; the same object when none is. */
function liveTabsWithSuccessors(registry: Registry, tabs: LiveTabs | null): LiveTabs | null {
  if (!tabs) return null;
  const board = boardWithSuccessors(registry, tabs.board);
  let closed = tabs.closed;
  if (tabs.closed.length > 0) {
    const closedBoard: Board = { v: 2, activeSheetId: '', sheets: tabs.closed.map(({ sheet }) => sheet) };
    const movedClosed = boardWithSuccessors(registry, closedBoard);
    if (movedClosed !== closedBoard) closed = tabs.closed.map((one, i) => ({ ...one, sheet: movedClosed.sheets[i] }));
  }
  let linksChanged = false;
  const links = tabs.links?.map(link => {
    let seenChanged = false;
    const screens = link.seen.screens.map(screen => {
      const moved = successorScreen(registry, screen);
      if (!moved) return screen;
      seenChanged = true;
      return moved;
    });
    if (!seenChanged) return link;
    linksChanged = true;
    return { ...link, seen: { ...link.seen, screens } };
  });
  if (board === tabs.board && closed === tabs.closed && !linksChanged) return tabs;
  return { ...tabs, board, closed, ...(links !== undefined && { links }) };
}

/** The live tabs of `owner` in this window; null until they first have a second one, set the width of two screens, or save a layout. */
export function useLiveTabs(owner: string, registry?: Registry): { tabs: LiveTabs | null; update: DocumentUpdate<LiveTabs | null> } {
  const { board, update: write } = sessions.useSession(owner, '');
  const tabs = useMemo(() => (registry ? liveTabsWithSuccessors(registry, board) : board), [registry, board]);
  const update = useCallback<DocumentUpdate<LiveTabs | null>>((change, options) => {
    write(held => {
      const current = registry ? liveTabsWithSuccessors(registry, held) : held;
      const next = change(current);
      return next === current ? held : next;
    }, options);
  }, [write, registry]);
  return { tabs, update };
}
export const resetLiveTabsForTests = sessions.reset;
