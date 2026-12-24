import { isRecord } from '@ap/contracts';
import { readPaneScreen } from '@ap/kernel/host';
import { parseBoard, parseSheet, type Sheet } from '../board/boardModel';
import { createDocumentSessions, type DocumentUpdate } from '../board/boardSession';
import type { KeyValueStore } from '../board/boardStore';
import { MAX_CLOSED, MAX_SCREENS, type ClosedTab, type LiveTabs } from './liveTabs';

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
/** Null for anything that is not a list this version wrote: the window then goes on with the shown tab. What it lets in, `liveTabs.ts` takes as it is. */
function parseLiveTabs(raw: string | null): LiveTabs | null {
  if (raw === null) return null;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!isRecord(value) || value.v !== VERSION) return null;
  const board = parseBoard(value.board, { maxSheets: Infinity, maxPanes: MAX_SCREENS, readPane });
  return board?.sheets.every(isWhole) ? { board, closed: parseClosed(value.closed, board.sheets) } : null;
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

/** The live tabs of `owner` in this window; null while they have never had a second one. */
export function useLiveTabs(owner: string): { tabs: LiveTabs | null; update: DocumentUpdate<LiveTabs | null> } {
  const { board, update } = sessions.useSession(owner, '');
  return { tabs: board, update };
}
export const resetLiveTabsForTests = sessions.reset;
