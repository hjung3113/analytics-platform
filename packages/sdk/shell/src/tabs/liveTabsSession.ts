import { isRecord } from '@ap/contracts';
import { readPaneScreen } from '@ap/kernel/host';
import { parseBoard, parseSheet, type Sheet } from '../board/boardModel';
import { createDocumentSessions, type DocumentUpdate } from '../board/boardSession';
import type { KeyValueStore } from '../board/boardStore';
import { parsePane } from '../board/boardTypes';
import { linkOf, MAX_CLOSED, MAX_SCREENS, withLink, type ClosedTab, type LayoutLink, type LiveTabs } from './liveTabs';

/** `owner` names a person in one deployment: two deployments of one origin share the window's storage, not their menus. */
export const liveTabsKey = (owner: string) => `platform:tabs:${owner}`;
const VERSION = 1;

/** A window's own storage: no other window writes it, and a duplicated one starts from a copy. Resolved on each call, because touching it can throw. */
const windowStorage: KeyValueStore = { getItem: key => sessionStorage.getItem(key), setItem: (key, value) => { sessionStorage.setItem(key, value); } };

const readPane = (value: unknown) => (value === null ? null : readPaneScreen(value));
/** A saved board may leave a pane empty; of a tab's two screens neither can be missing. */
const isWhole = ({ panes }: Sheet) => panes.length === 1 || panes.every(({ screen }) => screen !== null);
function parseClosedTab(value: unknown): ClosedTab | null {
  if (!isRecord(value) || typeof value.index !== 'number' || !Number.isInteger(value.index) || value.index < 0) return null;
  const sheet = parseSheet(value.sheet, MAX_SCREENS, readPane);
  return sheet && isWhole(sheet) ? { sheet, index: value.index } : null;
}
/** The closed tabs that can be read, the newest of each id; an id is open or closed, never both. */
function parseClosed(value: unknown, open: readonly { id: string }[]): ClosedTab[] {
  const ids = new Set(open.map(({ id }) => id));
  const closed = (Array.isArray(value) ? value : []).flatMap(one => parseClosedTab(one) ?? []);
  return closed.filter(({ sheet: { id } }) => !ids.has(id) && ids.add(id)).slice(0, MAX_CLOSED);
}
function parseLink(value: unknown): LayoutLink | null {
  if (!isRecord(value) || typeof value.tab !== 'string' || typeof value.sheet !== 'string' || value.sheet === '' || !isRecord(value.seen)) return null;
  const { screens: stored, share } = value.seen;
  if (!Array.isArray(stored) || stored.length < 1 || stored.length > MAX_SCREENS || typeof share !== 'number' || !(share > 0 && share < 100)) return null;
  const screens = stored.flatMap(screen => parsePane(screen) ?? []);
  return screens.length === stored.length ? { tab: value.tab, sheet: value.sheet, seen: { screens, share } } : null;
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
  return board?.sheets.every(isWhole) ? withLinks({ board, closed: parseClosed(value.closed, board.sheets) }, value.links) : null;
}

const sessions = createDocumentSessions<LiveTabs | null>({
  storage: windowStorage,
  key: liveTabsKey,
  load(storage, owner) {
    try { return { board: parseLiveTabs(storage.getItem(liveTabsKey(owner))), notice: null, readOnly: false }; } catch { return { board: null, notice: null, readOnly: false, unavailable: true }; }
  },
  save(storage, owner, tabs) {
    if (!tabs) return 'saved';
    try { storage.setItem(liveTabsKey(owner), JSON.stringify({ v: VERSION, ...tabs })); return 'saved'; } catch {
      // An older list would bring back tabs that were closed since. Without one the next document goes on with the shown tab.
      try { sessionStorage.removeItem(liveTabsKey(owner)); } catch { /* storage is blocked: nothing is read from it either */ }
      return 'failed';
    }
  },
});

/** The live tabs of `owner` in this window; null until they first have a second one, set the width of two screens, or save a layout. */
export function useLiveTabs(owner: string): { tabs: LiveTabs | null; update: DocumentUpdate<LiveTabs | null> } {
  const { board, update } = sessions.useSession(owner, '');
  return { tabs: board, update };
}
export const resetLiveTabsForTests = sessions.reset;
