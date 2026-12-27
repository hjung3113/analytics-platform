import { useCallback, useSyncExternalStore } from 'react';
import type { Board } from './boardModel';
import { boardStorageKey, browserStorage, loadBoard, saveBoardOutcome, type KeyValueStore, type StorageNotice } from './boardStore';

/**
 * Sessions of a stored document (docs/16 §7): one module-level store per kind of document, the only path that reads or writes its stored
 * value, so a document held in memory is never overwritten by a stale copy. It holds the document only; what is on screen is not part of
 * it. A person's session lives while someone subscribes to it (plus the tick after the last one leaves) or for one call of `update`; a
 * failed write retains its unsaved document until a later successful save. A document only this window writes stays with the page.
 * Two kinds exist: the saved boards here, and a window's live tabs (`tabs/liveTabsSession.ts`).
 */
type Loaded<D> = { board: D; notice: StorageNotice | null; readOnly: boolean; unavailable?: boolean };
/** `prefix` names a new sheet. `enter` is how a document is taken in; absent, as on a first entry. */
export type StoredDocument<D> = {
  storage: KeyValueStore;
  key: (userId: string) => string;
  load: (storage: KeyValueStore, userId: string, prefix: string, enter?: (board: D) => D) => Loaded<D>;
  save: (storage: KeyValueStore, userId: string, board: D) => 'saved' | 'newer' | 'failed';
  /**
   * The stored document with what the live one shows, for a value that other windows write too. Absent, the session alone writes it: what it
   * holds is the newest, so it stays as long as the page, also when storage can no longer be read.
   */
  keepingLive?: (stored: D, live: D) => D;
  /**
   * What is written for `next`, which a change made of `before`: this window shows a selection of its own, and the stored one may be another window's, so
   * it is replaced only by a selection the change made. `yields`: not even by that one where another window has selected since.
   */
  keepingStored?: (next: D, before: D, stored: D, yields: boolean) => D;
};
export type DocumentUpdate<D> = (change: (board: D) => D, options?: { save?: boolean }) => void;
export type BoardUpdate = DocumentUpdate<Board>;

export function createDocumentSessions<D>({ storage, key, load, save, keepingLive, keepingStored }: StoredDocument<D>) {
  /** `raw`: the stored text this session last read or wrote (`undefined` when storage could not be read), so a save can tell that another tab wrote since. */
  type Session = { board: D; notice: StorageNotice | null; readOnly: boolean; unsaved: boolean; raw: string | null | undefined };

  /** The raw stored text (`null`: none); `undefined` when storage cannot be read, so no comparison is made. */
  const readRaw = (userId: string): string | null | undefined => { try { return storage.getItem(key(userId)); } catch { return undefined; } };
  const sessions = new Map<string, Session>();
  const subscribers = new Map<string, Set<() => void>>();
  /** One `storage` listener per user with subscribers: another tab's save is taken into the live session (#2019). */
  const storageListeners = new Map<string, (event: StorageEvent) => void>();

  /** Reads the stored text before the board, so a write in between shows as a difference at the next save rather than being missed. */
  const read = (userId: string, prefix: string, enter?: (board: D) => D): Omit<Session, 'unsaved'> & { unavailable: boolean } => {
    const raw = readRaw(userId);
    // The one read serves both the decoding and the baseline: a second read that fails cannot pass for an empty document.
    const once: KeyValueStore = raw === undefined ? storage : { getItem: name => (name === key(userId) ? raw : storage.getItem(name)), setItem: storage.setItem };
    const { board, notice, readOnly, unavailable } = load(once, userId, prefix, enter);
    return { board, notice, readOnly, raw, unavailable: raw === undefined || unavailable === true };
  };
  const loadSession = (userId: string, prefix: string, enter?: (board: D) => D): Omit<Session, 'unsaved'> => {
    const { unavailable: _unavailable, ...session } = read(userId, prefix, enter);
    return session;
  };
  const open = (userId: string, prefix: string): Session => {
    let session = sessions.get(userId);
    if (!session) { session = { ...loadSession(userId, prefix), unsaved: false }; sessions.set(userId, session); }
    return session;
  };
  /** The one place that writes: `next`, made of `before`, on top of what is stored at this moment. */
  const write = (userId: string, prefix: string, next: D, before: D, yields: boolean): 'saved' | 'newer' | 'failed' => {
    if (!keepingStored) return save(storage, userId, next);
    const { board, raw, notice, readOnly, unavailable } = read(userId, prefix, stored => stored);
    // With nothing stored that can be read, there is no selection to keep.
    return save(storage, userId, unavailable || readOnly || raw === null || notice ? next : keepingStored(next, before, board, yields));
  };
  /** Has another tab written the stored board since this session last read or wrote it? Unknown (storage unreadable) counts as no. */
  const storedChanged = (userId: string, session: Session) => {
    if (!keepingLive || session.raw === undefined) return false;
    const now = readRaw(userId);
    return now !== undefined && now !== session.raw;
  };
  /** The live session with the stored document taken in: selected panes and the active sheet stay as on screen (`keepingLive`). */
  const merged = (userId: string, prefix: string, live: Session): Session => {
    const { unavailable, ...stored } = read(userId, prefix, board => board);
    // Storage cannot be read now: the live board is the newest this tab has, so it stays (only a NEW session falls back to a fresh board).
    if (unavailable) return live;
    return { ...stored, board: stored.readOnly || !keepingLive ? stored.board : keepingLive(stored.board, live.board), unsaved: false };
  };
  const listenToStorage = (userId: string, prefix: string) => {
    if (!keepingLive || typeof window === 'undefined' || storageListeners.has(userId)) return;
    const listener = (event: StorageEvent) => {
      if (event.key !== null && event.key !== key(userId)) return;
      try { if (event.storageArea !== null && event.storageArea !== localStorage) return; } catch { return; }
      reload(userId, prefix);
    };
    storageListeners.set(userId, listener);
    window.addEventListener('storage', listener);
  };
  const stopListening = (userId: string) => {
    const listener = storageListeners.get(userId);
    if (!listener) return;
    storageListeners.delete(userId);
    window.removeEventListener('storage', listener);
  };
  /** Keep unsaved failed writes across readers; otherwise the next lone reader reloads storage. */
  const dropIfAlone = (userId: string) => { if (keepingLive && !subscribers.has(userId) && sessions.get(userId)?.notice !== 'failed') sessions.delete(userId); };
  /** The last subscriber leaving drops a durably saved session one microtask later, so a re-subscribe in the same tick (StrictMode's effect replay, a board swapped within one commit) keeps the unsaved moves and the read-only latch. */
  let generation = 0;
  const dropAfterTick = (userId: string) => {
    const queued = generation;
    queueMicrotask(() => { if (queued === generation) dropIfAlone(userId); });
  };
  const emit = (userId: string) => { for (const listener of Array.from(subscribers.get(userId) ?? [])) listener(); };
  const subscribe = (userId: string, prefix: string, listener: () => void) => {
    let set = subscribers.get(userId);
    if (!set) { set = new Set(); subscribers.set(userId, set); }
    set.add(listener);
    listenToStorage(userId, prefix);
    return () => {
      set.delete(listener);
      if (set.size === 0) { subscribers.delete(userId); stopListening(userId); dropAfterTick(userId); }
    };
  };

  /** The session after `change`. `save: false` changes the board in memory only (the moves of a splitter drag, #823); the next saving update writes the whole board. */
  function apply(userId: string, prefix: string, change: (board: D) => D, saves: boolean): Session {
    let previous = open(userId, prefix);
    // Another tab saved since this session read or wrote (#2019): the change goes on top of the stored document, never a stale copy over it.
    // Unsaved moves and a read-only latch keep the session as it is (the `reloadBoardSession` rules).
    let reloaded = false;
    // A newer build's write latches read-only as before, over the board on screen (nothing is written).
    if (saves && !previous.unsaved && !previous.readOnly && storedChanged(userId, previous)) {
      const fresh = merged(userId, prefix, previous);
      previous = fresh.readOnly ? { ...fresh, board: previous.board } : fresh;
      reloaded = true;
    }
    const next = change(previous.board);
    // A saving update that changes nothing still writes a board held in memory by `save: false`.
    if (next === previous.board && !(saves && previous.unsaved)) {
      if (reloaded) { sessions.set(userId, previous); dropIfAlone(userId); emit(userId); return previous; }
      dropIfAlone(userId); return previous;
    }
    let session: Session;
    if (!saves) session = { ...previous, board: next, unsaved: true };
    // A newer build may have written since the load: that refusal latches this session read-only, with the notice.
    else if (!previous.readOnly) {
      const outcome = write(userId, prefix, next, previous.board, false);
      session = outcome === 'saved'
        ? { ...previous, board: next, notice: previous.notice === 'failed' ? null : previous.notice, unsaved: false, raw: readRaw(userId) }
        : { ...previous, board: next, notice: outcome, readOnly: outcome === 'newer', unsaved: outcome === 'failed' };
    } else session = { ...previous, board: next, unsaved: false };
    sessions.set(userId, session);
    dropIfAlone(userId);
    emit(userId);
    return session;
  }

  /**
   * `change` stored, or not made at all: unlike `apply`, a refused write leaves no trace in memory, so no later save writes it. `change` is given what is
   * stored now, with the moves this session still holds; when another window wrote over those, neither side can be kept, and nothing is written.
   */
  function commit(userId: string, prefix: string, change: (board: D) => D): 'saved' | 'unchanged' | 'newer' | 'failed' {
    const live = open(userId, prefix);
    const outcome = (() => {
      if (live.readOnly) return 'newer';
      const raw = readRaw(userId);
      if (raw === undefined) return 'failed';
      const moved = raw !== live.raw;
      if (moved && live.unsaved) return 'failed';
      const base = moved ? merged(userId, prefix, live) : live;
      if (base.readOnly) return 'newer';
      // Storage went away between the two reads.
      if (moved && base === live) return 'failed';
      const next = change(base.board);
      if (next === base.board) return 'unchanged';
      const written = write(userId, prefix, next, base.board, true);
      if (written === 'saved') sessions.set(userId, { ...base, board: next, notice: base.notice === 'failed' ? null : base.notice, unsaved: false, raw: readRaw(userId) });
      return written;
    })();
    dropIfAlone(userId);
    if (outcome === 'saved') emit(userId);
    return outcome;
  }

  /**
   * The person's document, shared by every caller; a new user is read in the same render the user changes. `storageNotice` says why a stored value was not
   * used. `unreadable`: storage could not be read at all, so an empty document says nothing about what is stored.
   */
  function useSession(userId: string, prefix: string): { board: D; update: DocumentUpdate<D>; storageNotice: StorageNotice | null; unreadable: boolean } {
    const session = useSyncExternalStore(useCallback((listener: () => void) => subscribe(userId, prefix, listener), [userId, prefix]), () => open(userId, prefix));
    const update = useCallback<DocumentUpdate<D>>((change, { save: saves = true } = {}) => { apply(userId, prefix, change, saves); }, [userId, prefix]);
    return { board: session.board, update, storageNotice: session.notice, unreadable: session.raw === undefined };
  }

  /** For code outside a render: the person's document and whether this session may write it. */
  const readSession = (userId: string, prefix: string): { board: D; readOnly: boolean; notice: StorageNotice | null; unsaved: boolean } => {
    const live = sessions.get(userId);
    if (live) return live;
    return { ...loadSession(userId, prefix), unsaved: false };
  };

  /**
   * Takes the stored value into a live session, so a change another tab made is seen before a confirm judges its target (`분석 보드에 열기…`) and
   * whenever another tab saves while this session has subscribers (its `storage` event, #2019). A session holding unsaved moves keeps them, and
   * a read-only one stays as it is (its latch and notice last the session). The selected panes and the active sheet stay as they are on screen;
   * only the stored document is taken in. Nothing is written. With no live session the next read loads from storage anyway.
   */
  function reload(userId: string, prefix: string): void {
    const live = sessions.get(userId);
    if (!live) return;
    if (live.unsaved || live.readOnly) { dropIfAlone(userId); return; }
    const next = merged(userId, prefix, live);
    if (next !== live) { sessions.set(userId, next); emit(userId); }
    dropIfAlone(userId);
  }

  const reset = (): void => {
    generation += 1; sessions.clear(); subscribers.clear();
    for (const userId of Array.from(storageListeners.keys())) stopListening(userId);
  };
  const dropIdle = (): void => { for (const userId of Array.from(sessions.keys())) if (!subscribers.has(userId)) sessions.delete(userId); };

  return { useSession, readSession, apply, commit, reload, reset, dropIdle };
}

/** The stored board with the live board's selected panes and active sheet kept where their ids are still there; the first-entry reset is for a new session only. */
const keepingLive = (stored: Board, live: Board): Board => {
  const sheets = stored.sheets.map(sheet => {
    const was = live.sheets.find(s => s.id === sheet.id);
    return was && was.selectedPaneId !== sheet.selectedPaneId && sheet.panes.some(p => p.id === was.selectedPaneId) ? { ...sheet, selectedPaneId: was.selectedPaneId } : sheet;
  });
  return { ...stored, activeSheetId: stored.sheets.some(s => s.id === live.activeSheetId) ? live.activeSheetId : stored.activeSheetId, sheets };
};

/** `next` with the selected panes and the active sheet that are stored, except the ones the change from `before` selected itself; one that fell away with its sheet or pane is not selected by it. */
const keepingStored = (next: Board, before: Board, stored: Board, yields: boolean): Board => {
  const pick = (to: string, from: string | undefined, held: string | undefined, has: (id: string) => boolean) =>
    (held !== undefined && has(held) && (to === from || (from !== undefined && !has(from)) || (yields && held !== from)) ? held : to);
  const sheets = next.sheets.map(sheet => {
    const [was, held] = [before, stored].map(board => board.sheets.find(s => s.id === sheet.id)?.selectedPaneId);
    const selectedPaneId = pick(sheet.selectedPaneId, was, held, id => sheet.panes.some(p => p.id === id));
    return selectedPaneId === sheet.selectedPaneId ? sheet : { ...sheet, selectedPaneId };
  });
  return { ...next, activeSheetId: pick(next.activeSheetId, before.activeSheetId, stored.activeSheetId, id => next.sheets.some(s => s.id === id)), sheets };
};

const boards = createDocumentSessions<Board>({ storage: browserStorage, key: boardStorageKey, load: loadBoard, save: saveBoardOutcome, keepingLive, keepingStored });

/** The signed-in user's board, shared by every caller. */
export const useBoardSession = boards.useSession;
/** For code outside the board screen: the user's board and whether this session may write it. */
export const readBoardSession = boards.readSession;
/** Runs `change` against the one session and returns it afterwards (`readOnly` true: nothing was written). */
export const updateBoardSession = (userId: string, prefix: string, change: (board: Board) => Board, { save = true }: { save?: boolean } = {}): { board: Board; readOnly: boolean; notice: StorageNotice | null } =>
  boards.apply(userId, prefix, change, save);
/** Runs `change` on the board as it is stored now, and keeps it only if it could be written. */
export const commitBoardSession = boards.commit;
export const reloadBoardSession = boards.reload;
export const resetBoardSessionsForTests = boards.reset;
/** Drops the sessions nobody subscribes to now, instead of waiting for the tick: a test that cleans up and mounts again in one tick starts from its stored value. */
export const dropIdleBoardSessionsForTests = boards.dropIdle;
