import type { MainUsageVia, Text } from '@ap/contracts';
import { stripDetailExpansion } from '../links/detail-expansion';
import type { PaneScreen } from './PaneProviders';
import type { Place, SideChange } from './tab-stamp';

/** What a menu declares with `useUnsavedGuard` (ADR-0115). */
export type UnsavedGuardOptions = {
  /** Use the shared write-surface question when the host holds navigation. */
  kind?: 'form';
  /** Runs when navigation takes ownership of an exit confirmation. */
  onRequest?: () => void;
  /** Detail line the shell shows next to the fixed consequence sentence; it never replaces it. */
  message?: string | Text;
  /**
   * `'path'` (default): only leaving the menu (the pathname changes) asks. `'address'`: any push to another pathname or query asks.
   * `{ pageKeys }`: leaving the menu asks, and so does a push that changes the value of one of these page keys (a key given more than once compares its
   * whole list, in order); a change to any other key never asks. Only keys that stay in the address count: a hidden page key travels in the entry state,
   * so naming one has no effect. An empty list behaves like `'path'`. `replace` and same-pathname writes under `'path'` never ask.
   */
  leaves?: 'path' | 'address' | { pageKeys: readonly string[] };
  /** Runs once, synchronously, only after the person confirmed leaving, before the destination is written. */
  onDiscard?: () => void;
};

/** `staysInTab`: the edits come back with their live tab (`useTabWork`), so a move to another tab loses nothing. `unload`: false for a closed tab that asks on history loss but not on page unload. Asked at each move. */
export type GuardOptions = UnsavedGuardOptions & { readonly staysInTab?: boolean; readonly unload?: boolean };

/** A navigation waiting for the person's answer. Exposed to the shell by `useLeaveRequest()` (`@ap/kernel/host`). */
export type LeaveRequest = {
  kind?: 'form';
  /** Label of the menu being opened, when the destination matches one. */
  destination: Text | null;
  /** The innermost dirty registrant's `message`, or null (the shell shows its default sentence; the consequence sentence is always shown). */
  message: string | Text | null;
  /** How the move started; `'history'` is the browser Back/Forward. */
  via: MainUsageVia | 'history' | null;
  /** A hint for focus: the held write changes what the shown screens show (never set for Back/Forward). When nothing has focus after `confirm`, restore it to the starting control when possible, otherwise use the host’s focus recovery. */
  amends?: true;
  /** Leave: runs every blocking registrant's `onDiscard`, then replays the move once. No-op when this request is no longer the pending one. */
  confirm: () => void;
  /** Stay: drops the request; nothing else changed (a Back/Forward was already restored). No-op when no longer pending. */
  cancel: () => void;
};

/** The screen an edit is in: the main one, a side screen (`side:<id>`), a board pane, or one `away` in a tab that is not shown. Only a document unload asks about a pane; about the last one so does a move that `loses` it. */
export type GuardedScreen = Place | 'pane' | 'away';
type Entry = { read: () => GuardOptions; seq: number; screen: GuardedScreen };
const isSidePlace = (screen: GuardedScreen): screen is `side:${string}` => screen.startsWith('side:');
const sideIdOf = (screen: `side:${string}`): string => screen.slice('side:'.length);
/** `hiddenKeys`: page keys the destination menu keeps out of its address; a Back/Forward address can still carry one from an older entry, so a `{ pageKeys }` comparison skips them. */
/** `tabChanged`: the move shows another live tab, whose screen is another instance even at an equal address, so every registrant is left, but for work that stays in its tab. */
/** `loses`: whether the entry it shows of that tab lacks a screen whose unsaved work the tab keeps, so that work ends with the move. Asked again while the question is open (`recheck`). */
/** `sides`: the side screens that change by id. Without an entry for its id, that side screen stays, whatever else moves. `opens`: a screen is opened there, so the one there is left also for the same menu at another address. */
/** `keepsTabWork`: the destination keeps tab work (`'all'` for a route without a menu, `'main'` for an unread short address of the same menu). */
export type AddressChange = {
  from: string; to: string; hiddenKeys?: readonly string[]; tabChanged?: boolean; loses?: (place?: Place) => boolean; keepsTabWork?: 'all' | 'main'; sides?: readonly SideChange[];
  firstMove?: ReadonlyMap<Place, Place | null>;
};

/** A side screen's own address, for comparison only: a stored menu id need not be registered. `/` where there is none. */
const sideAddress = (screen: PaneScreen | null): string => (screen === null ? '/' : '/' + JSON.stringify([screen.menuId,
  Object.entries(screen.params).sort(([a], [b]) => a.localeCompare(b))]).replace(/[?#%]/g, encodeURIComponent) + screen.query);

export const pathOf = (url: string): string => {
  const [beforeQuery = ''] = url.split('?');
  const [path = ''] = beforeQuery.split('#');
  return path;
};
/** Without the platform's presentation keys: opening or closing a window over a screen leaves none of it. */
const addressOf = (url: string): string => {
  const [address = ''] = stripDetailExpansion(url).split('#');
  return address;
};
/** The ordered decoded values of one query key. The query is everything after the first `?` (a later `?` is part of a value), fragment excluded. */
const valuesOf = (url: string, key: string): string[] => {
  const address = addressOf(url);
  const at = address.indexOf('?');
  return new URLSearchParams(at === -1 ? '' : address.slice(at + 1)).getAll(key);
};
const sameValues = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

export type LeaveReleaseSnapshot = { released: (view: LeaveRequest) => boolean };

/**
 * The Kernel-internal registry of unsaved-edit guards and the one pending leave request. Headless: the shell draws the dialog.
 * Registered entries are the dirty ones; a hook unregisters on `dirty=false` or unmount.
 */
export function createNavigationGuard() {
  const entries = new Set<Entry>();
  let seq = 0;
  let request: { view: LeaveRequest; change: AddressChange; blockers: Entry[]; onDropped?: () => void; onCancelled?: () => void } | null = null;
  const confirming = new Set<LeaveRequest>();
  const listeners = new Set<() => void>();
  const traversals = new Set<() => void>();
  const releases = new WeakMap<LeaveRequest, number>();
  let revision = 0;
  let snapshot: LeaveReleaseSnapshot = { released: () => false };
  const release = (view: LeaveRequest) => { releases.set(view, revision + 1); };
  const notify = () => {
    const at = ++revision;
    snapshot = { released: view => (releases.get(view) ?? Infinity) <= at };
    for (const l of [...listeners]) l();
  };

  let unloadAttached = false;
  const onUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
  const syncUnload = () => {
    if (typeof window === 'undefined') return;
    const guardsUnload = [...entries].some(entry => entry.read().unload !== false);
    if (guardsUnload && !unloadAttached) { window.addEventListener('beforeunload', onUnload); unloadAttached = true; }
    else if (!guardsUnload && unloadAttached) { window.removeEventListener('beforeunload', onUnload); unloadAttached = false; }
  };

  const blocks = (entry: Entry, move: AddressChange): boolean => {
    if (entry.screen === 'away') return move.loses?.() === true;
    if (entry.read().staysInTab === true) {
      if (move.tabChanged || move.keepsTabWork === 'all') return false;
      if (entry.screen === 'main' && move.keepsTabWork === 'main') return false;
    } else if (move.tabChanged) {
      return true;
    }
    const { screen } = entry;
    const remounted = screen === 'pane' ? undefined : move.firstMove?.get(screen);
    if (remounted !== undefined) return remounted === null || entry.read().staysInTab !== true || move.loses?.(remounted) === true;
    const side = isSidePlace(screen) ? move.sides?.find(({ id }) => id === sideIdOf(screen)) : undefined;
    if (isSidePlace(screen) && !side) return false;
    // A side screen keeps every page key in its own query, so no key of it is hidden.
    const change: AddressChange = side ? { from: sideAddress(side.from), to: sideAddress(side.to) } : move;
    const leaves = entry.read().leaves ?? 'path';
    if (leaves === 'address' || side?.opens) return addressOf(change.from) !== addressOf(change.to);
    if (pathOf(change.from) !== pathOf(change.to)) return true;
    return typeof leaves === 'object' && leaves.pageKeys.some(key => !(change.hiddenKeys?.includes(key) ?? false) && !sameValues(valuesOf(change.from, key), valuesOf(change.to, key)));
  };
  const blockersFor = (change: AddressChange): Entry[] => [...entries].filter(e => e.screen !== 'pane' && blocks(e, change)).sort((a, b) => a.seq - b.seq);

  const dropRequest = (stays = false) => {
    if (request === null) return;
    const dropped = request;
    request = null;
    release(dropped.view);
    notify();
    if (stays) dropped.onCancelled?.();
    else dropped.onDropped?.();
  };

  return {
    /** Registers a dirty guard; returns its unregister. */
    register(read: () => GuardOptions, screen: GuardedScreen = 'main'): () => void {
      const entry: Entry = { read, seq: ++seq, screen };
      entries.add(entry);
      syncUnload();
      return () => {
        entries.delete(entry);
        syncUnload();
        // A request whose every blocker is gone has nothing left to protect: dropped, never auto-confirmed.
        if (request !== null && !request.blockers.some(b => entries.has(b))) dropRequest();
      };
    },
    /** What a registration `away` answers has changed: the unload question follows, and an open question goes once its own move loses nothing any more. */
    recheck(): void {
      syncUnload();
      const open = request;
      if (open !== null && !open.blockers.some(b => entries.has(b) && (b.screen !== 'away' || blocks(b, open.change)))) dropRequest();
    },
    hasDirty: () => entries.size > 0,
    /** True when a dirty registrant would be left by `change`. */
    shouldBlock: (change: AddressChange): boolean => entries.size > 0 && blockersFor(change).length > 0,
    /** Only input in side screens is asked about. */
    asksSideOnly: (change: AddressChange): boolean => {
      const blockers = blockersFor(change);
      return blockers.length > 0 && blockers.every(({ screen }) => isSidePlace(screen));
    },
    /** The id of the first blocking side screen, or null when the first blocker is not a side screen. */
    firstSideBlocker: (change: AddressChange): string | null => {
      const first = blockersFor(change)[0];
      return first && isSidePlace(first.screen) ? sideIdOf(first.screen) : null;
    },
    pending: (): boolean => request !== null,
    /** Opens (or replaces) the pending request for `change`; `proceed` replays the move after the person confirmed. Once `isCurrent` says no, an answer discards nothing. Returns null when nobody blocks. */
    request(info: { change: AddressChange; destination: Text | null; via: LeaveRequest['via']; amends?: boolean; isCurrent?: () => boolean; proceed: () => void; onDropped?: () => void; onCancelled?: () => void }): LeaveRequest | null {
      const blockers = blockersFor(info.change);
      if (blockers.length === 0) return null;
      const options = blockers.map(blocker => blocker.read()).reverse();
      const innermost = options.find(option => option.message !== undefined)?.message ?? null;
      const kind = options[0]?.kind;
      const view: LeaveRequest = {
        destination: info.destination, message: innermost, via: info.via,
        ...(kind ? { kind } : {}),
        ...(info.amends ? { amends: true } : {}),
        confirm: () => {
          if (request?.view !== view) return;
          if (info.isCurrent?.() === false) { dropRequest(); return; }
          confirming.add(view);
          request = null;
          try {
            notify();
            // Only registrations still alive are asked to discard; one that unmounted while the dialog was open has nothing left to drop.
            for (const b of [...blockers].reverse()) if (entries.has(b)) b.read().onDiscard?.();
            info.proceed();
          } finally {
            confirming.delete(view);
            release(view);
            notify();
          }
        },
        cancel: () => { if (request?.view === view) dropRequest(true); },
      };
      const dropped = request;
      if (dropped) release(dropped.view);
      request = { view, change: info.change, blockers, onDropped: info.onDropped, onCancelled: info.onCancelled };
      for (const option of options) option.onRequest?.();
      notify();
      dropped?.onDropped?.();
      return view;
    },
    dropRequest,
    subscribe: (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    getRequest: (): LeaveRequest | null => request?.view ?? null,
    getSnapshot: () => snapshot,
    /** Held navigation work stays active until confirmation finishes replaying, even after the dialog closes. */
    isRequestActive: (view: LeaveRequest): boolean => request?.view === view || confirming.has(view),
    /** An address arrival by Back/Forward the Kernel accepted (not a cancelled or compensated one). */
    onTraversal: (listener: () => void): (() => void) => { traversals.add(listener); return () => { traversals.delete(listener); }; },
    traversed: () => { for (const l of [...traversals]) l(); },
  };
}
export type NavigationGuard = ReturnType<typeof createNavigationGuard>;

/** The history-state field holding an entry's position in the Kernel's own writes (ADR-0115). Other fields of `history.state` are never touched. */
export const HISTORY_INDEX_KEY = 'apIdx';
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
/** The entry's stamped position, or null for an entry the Kernel did not write. */
export function readHistoryIdx(state: unknown): number | null {
  if (!isRecord(state)) return null;
  const idx = state[HISTORY_INDEX_KEY];
  return typeof idx === 'number' && Number.isInteger(idx) && idx >= 0 ? idx : null;
}
/**
 * The history-state field naming the numbering segment an `apIdx` belongs to. Positions are comparable only inside one segment: a push from an entry the
 * Kernel did not stamp starts a new segment (once any stamp was seen), so a distance is never computed across it (it fails open instead).
 */
export const HISTORY_SEGMENT_KEY = 'apSeg';
/** The entry's segment, or null for the first (unnamed) one. */
export function readHistorySeg(state: unknown): string | null {
  if (!isRecord(state)) return null;
  const seg = state[HISTORY_SEGMENT_KEY];
  return typeof seg === 'string' && seg !== '' ? seg : null;
}
/** `state` with the position (and, past the first segment, the segment) stamped; foreign fields stay. */
export const withHistoryIdx = (state: unknown, idx: number, seg: string | null = null): Record<string, unknown> => {
  const next: Record<string, unknown> = { ...(isRecord(state) ? state : {}), [HISTORY_INDEX_KEY]: idx };
  if (seg !== null) next[HISTORY_SEGMENT_KEY] = seg; else delete next[HISTORY_SEGMENT_KEY];
  return next;
};
