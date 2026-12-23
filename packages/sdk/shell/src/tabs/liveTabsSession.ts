import { isRecord } from '@ap/contracts';
import { readPaneScreen } from '@ap/kernel/host';
import { MAX_PANES, parseBoard, parseSheet, type RemovedSheet } from '../board/boardModel';
import { createDocumentSessions, type DocumentUpdate } from '../board/boardSession';
import type { KeyValueStore } from '../board/boardStore';
import type { LiveTabs } from './liveTabs';

/** `owner` names a person in one deployment: two deployments of one origin share the window's storage, not their menus. */
export const liveTabsKey = (owner: string) => `platform:tabs:${owner}`;
const VERSION = 1;

/** A window's own storage: no other window writes it, and a duplicated one starts from a copy. Resolved on each call, because touching it can throw. */
const windowStorage: KeyValueStore = { getItem: key => sessionStorage.getItem(key), setItem: (key, value) => { sessionStorage.setItem(key, value); } };

const readPane = (value: unknown) => (value === null ? null : readPaneScreen(value));
function parseClosed(value: unknown): RemovedSheet | null {
  if (!isRecord(value) || typeof value.index !== 'number' || !Number.isInteger(value.index) || value.index < 0) return null;
  const sheet = parseSheet(value.sheet, MAX_PANES, readPane);
  return sheet && { sheet, index: value.index, wasActive: value.wasActive === true, replacement: null };
}
/** Null for anything that is not a list this version wrote: the window then goes on with the shown tab. */
function parseLiveTabs(raw: string | null): LiveTabs | null {
  if (raw === null) return null;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!isRecord(value) || value.v !== VERSION) return null;
  const board = parseBoard(value.board, { maxSheets: Infinity, readPane });
  return board && { board, closed: (Array.isArray(value.closed) ? value.closed : []).flatMap(one => parseClosed(one) ?? []) };
}

const sessions = createDocumentSessions<LiveTabs | null>({
  storage: windowStorage,
  key: liveTabsKey,
  load(storage, owner) {
    try { return { board: parseLiveTabs(storage.getItem(liveTabsKey(owner))), notice: null, readOnly: false }; } catch { return { board: null, notice: null, readOnly: false, unavailable: true }; }
  },
  save(storage, owner, tabs) {
    if (!tabs) return 'saved';
    try { storage.setItem(liveTabsKey(owner), JSON.stringify({ v: VERSION, ...tabs })); return 'saved'; } catch { return 'failed'; }
  },
});

/** The live tabs of `owner` in this window; null while they have never had a second one. */
export function useLiveTabs(owner: string): { tabs: LiveTabs | null; update: DocumentUpdate<LiveTabs | null> } {
  const { board, update } = sessions.useSession(owner, '');
  return { tabs: board, update };
}
export const resetLiveTabsForTests = sessions.reset;
