import { createStore } from './externalStore';
import { applyWorkspaceCommands, filterScopedPreferredSeen } from './scope';
import {
  browserStorage,
  legacyScopeValue,
  parseScopeIndex,
  readRawBase,
  readRawScopeIndexInfo,
  RECENT_SCOPE_LIMIT,
  serializePreference,
  WORKSPACE_WRITE_DELAY_MS,
  type PanelWorkspaceStorage,
  type WorkspaceKeys,
} from './storage';
import type { Layout } from '../../dock/engine/tree';
import type { RowCaps } from './rows';
import { restoreWorkspace } from './read';
import type { Command, Ctx, WorkspaceState } from './types';

export type WorkspaceSlot = Readonly<{
  state: WorkspaceState;
  edited: boolean;
  hasStoredState: boolean;
  openingState: WorkspaceState;
  seen?: Layout;
}>;

export type StoreEntry =
  | Readonly<{ kind: 'empty' }>
  | Readonly<{ kind: 'raw'; serialized: string | null }>
  | Readonly<{ kind: 'slot'; slot: WorkspaceSlot; serialized: string | null }>;

export const EMPTY_STORE_ENTRY: StoreEntry = { kind: 'empty' };

export type DispatchOptions = {
  declaredIds?: readonly string[];
  persist?: boolean;
  persistMaximize?: boolean;
  expected?: StoreEntry;
  seed?: WorkspaceSlot;
  caps?: RowCaps | null;
  onCaps?: (caps: RowCaps | null) => void;
};

export type CommitOptions = {
  declaredIds?: readonly string[];
  persist?: boolean;
  persistMaximize?: boolean;
};

export interface WorkspaceStore {
  readonly persistent: boolean;
  read(scope: string | null): StoreEntry;
  subscribe(scope: string | null, listener: () => void): () => void;
  dispatch(
    scope: string | null,
    commands: readonly Command[],
    ctx: Ctx,
    base: WorkspaceState,
    options?: DispatchOptions,
  ): boolean;
  commit(scope: string | null, expected: StoreEntry, slot: WorkspaceSlot, options?: CommitOptions): boolean;
  flush(): void;
  handleStorageEvent(key: string | null, newValue: string | null): void;
  readonly dirty: boolean;
  readonly scopeIds: readonly string[];
}

export function parseStoreEntry(entry: StoreEntry): unknown {
  if (entry.kind === 'empty') return null;
  if (entry.kind === 'slot') return entry.slot.state;
  if (entry.serialized === null) return null;
  try {
    return JSON.parse(entry.serialized) as unknown;
  } catch {
    return null;
  }
}

function serializeForScope(
  state: WorkspaceState,
  scope: string | null,
  declaredIds: readonly string[],
  persistMaximize: boolean,
): string {
  const value = scope !== null ? filterScopedPreferredSeen(state, declaredIds) : state;
  return serializePreference(value, persistMaximize);
}

function rawEntry(serialized: string | null): StoreEntry {
  return serialized === null ? EMPTY_STORE_ENTRY : { kind: 'raw', serialized };
}

function withPromotedScope(
  scopes: Map<string, StoreEntry>,
  scope: string,
  entry: StoreEntry,
): { next: Map<string, StoreEntry>; evicted: [string, StoreEntry] | null } {
  const next = new Map<string, StoreEntry>([[scope, entry]]);
  let evicted: [string, StoreEntry] | null = null;
  for (const [id, existing] of scopes) {
    if (id === scope) continue;
    if (next.size === RECENT_SCOPE_LIMIT) {
      evicted = [id, existing];
      break;
    }
    next.set(id, existing);
  }
  return { next, evicted };
}

export function createWorkspaceStore(
  keys: WorkspaceKeys | null,
  storage: PanelWorkspaceStorage | null,
  options?: { attachWindowListeners?: boolean },
): WorkspaceStore {
  const persistent = keys !== null && storage !== null;
  const attachWindow = options?.attachWindowListeners !== false && typeof window !== 'undefined';
  const version = createStore(0);
  const listeners = new Map<string | null, Set<() => void>>();
  let baseLoaded = !persistent;
  let scopesLoaded = !persistent;
  let scopesFromLegacy = false;
  let baseEntry: StoreEntry = EMPTY_STORE_ENTRY;
  let scopes = new Map<string, StoreEntry>();
  const transient = new Map<string, StoreEntry>();
  let baseDirty = false;
  let scopesDirty = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pagehideAttached = false;
  let storageAttached = false;

  const ensureBaseLoaded = () => {
    if (baseLoaded) return;
    baseLoaded = true;
    if (!keys || !storage) return;
    baseEntry = rawEntry(readRawBase(storage, keys));
  };

  const ensureScopesLoaded = () => {
    if (scopesLoaded) return;
    scopesLoaded = true;
    if (!keys || !storage) return;
    const { index, fromLegacy } = readRawScopeIndexInfo(storage, keys, false);
    scopesFromLegacy = fromLegacy;
    scopes = new Map();
    for (const [id, serialized] of index) {
      scopes.set(id, { kind: 'raw', serialized });
    }
  };

  const hasListeners = (scope: string | null) => (listeners.get(scope)?.size ?? 0) > 0;

  const hasBaseReaders = () => {
    if (hasListeners(null)) return true;
    for (const [scope, set] of listeners) {
      if (scope !== null && set.size > 0 && !scopes.has(scope) && !transient.has(scope)) return true;
    }
    return false;
  };

  const notifyScope = (scope: string | null) => {
    version.set(version.get() + 1);
    const targets = new Set<() => void>();
    const direct = listeners.get(scope);
    if (direct) for (const listener of direct) targets.add(listener);
    if (scope === null) {
      for (const [other, set] of listeners) {
        if (other !== null && !scopes.has(other) && !transient.has(other)) {
          for (const listener of set) targets.add(listener);
        }
      }
    }
    for (const listener of targets) listener();
  };

  const onPagehide = () => {
    flush();
  };

  const syncPagehideListener = () => {
    if (!persistent || !attachWindow) return;
    const needed = baseDirty || scopesDirty;
    if (needed && !pagehideAttached) {
      window.addEventListener('pagehide', onPagehide);
      pagehideAttached = true;
    } else if (!needed && pagehideAttached) {
      window.removeEventListener('pagehide', onPagehide);
      pagehideAttached = false;
    }
  };

  const schedulePersist = () => {
    if (!persistent) return;
    syncPagehideListener();
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      flush();
    }, WORKSPACE_WRITE_DELAY_MS);
  };

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (!persistent || !keys || !storage) return;
    if (baseDirty) {
      const serialized = baseEntry.kind === 'slot' ? baseEntry.serialized
        : baseEntry.kind === 'raw' ? baseEntry.serialized : null;
      if (serialized === null) {
        baseDirty = false;
      } else {
        try {
          storage.setItem(keys.current, serialized);
          baseDirty = false;
        } catch {
          // Refused write stays dirty in memory until the next dispatch or pagehide.
        }
      }
    }
    if (scopesDirty) {
      const entries: [string, string][] = [];
      for (const [id, entry] of scopes) {
        const value = entry.kind === 'slot' ? entry.serialized
          : entry.kind === 'raw' ? entry.serialized : null;
        if (value === null) continue;
        entries.push([id, scopesFromLegacy && entry.kind === 'raw' ? legacyScopeValue(value) : value]);
      }
      try {
        storage.setItem(`${keys.current}:scopes`, JSON.stringify(entries));
        scopesDirty = false;
        scopesFromLegacy = false;
      } catch {
        // Refused write stays dirty in memory until the next dispatch or pagehide.
      }
    }
    syncPagehideListener();
  };

  const handleStorageEvent = (key: string | null, newValue: string | null) => {
    if (!persistent || !keys || key === null) return;
    if (key === keys.current) {
      if (!baseDirty && !hasBaseReaders()) {
        baseLoaded = true;
        baseEntry = rawEntry(newValue);
        for (const id of [...transient.keys()]) {
          if (!hasListeners(id)) transient.delete(id);
        }
      }
      return;
    }
    if (key === `${keys.current}:scopes` && !scopesDirty) {
      const incoming = parseScopeIndex(newValue);
      const next = new Map<string, StoreEntry>();
      for (const [id, entry] of scopes) {
        if (hasListeners(id)) next.set(id, entry);
      }
      for (const [id, serialized] of incoming) {
        if (next.size === RECENT_SCOPE_LIMIT) break;
        if (!next.has(id) && !hasListeners(id)) next.set(id, { kind: 'raw', serialized });
      }
      for (const id of [...transient.keys()]) {
        if (!hasListeners(id)) transient.delete(id);
      }
      scopesLoaded = true;
      scopesFromLegacy = false;
      scopes = next;
    }
  };

  const ensureStorageListener = () => {
    if (!persistent || !attachWindow || storageAttached || !keys || !storage) return;
    if (storage !== browserStorage()) return;
    const listener = (event: StorageEvent) => {
      if (event.storageArea !== null && event.storageArea !== storage) return;
      handleStorageEvent(event.key, event.newValue);
    };
    window.addEventListener('storage', listener);
    storageAttached = true;
  };

  const read = (scope: string | null): StoreEntry => {
    if (scope !== null) {
      ensureScopesLoaded();
      const held = transient.get(scope);
      if (held !== undefined) return held;
      const scoped = scopes.get(scope);
      if (scoped !== undefined) return scoped;
    }
    ensureBaseLoaded();
    return baseEntry;
  };

  const writePersisted = (
    scope: string | null,
    slot: WorkspaceSlot,
    declaredIds: readonly string[],
    persistMaximize: boolean,
  ): boolean => {
    const serialized = serializeForScope(slot.state, scope, declaredIds, persistMaximize);
    if (scope === null) {
      const current = baseEntry;
      const unchanged = !baseDirty && current.kind !== 'empty' && current.serialized === serialized;
      baseEntry = { kind: 'slot', slot, serialized };
      if (!unchanged && persistent) {
        baseDirty = true;
        schedulePersist();
      }
      return !unchanged;
    }
    ensureScopesLoaded();
    const existing = scopes.get(scope);
    const unchanged = existing !== undefined && existing.kind !== 'empty' && existing.serialized === serialized;
    const entry: StoreEntry = { kind: 'slot', slot, serialized };
    transient.delete(scope);
    if (unchanged) {
      scopes.set(scope, entry);
      return false;
    }
    const { next, evicted } = withPromotedScope(scopes, scope, entry);
    if (evicted && hasListeners(evicted[0])) transient.set(evicted[0], evicted[1]);
    scopes = next;
    if (persistent) {
      scopesDirty = true;
      schedulePersist();
    }
    return true;
  };

  const writeMemoryOnly = (scope: string | null, slot: WorkspaceSlot) => {
    if (scope === null) {
      const serialized = baseEntry.kind === 'empty' ? null : baseEntry.serialized;
      baseEntry = { kind: 'slot', slot, serialized };
      return;
    }
    ensureScopesLoaded();
    const existing = scopes.get(scope);
    if (existing !== undefined) {
      const serialized = existing.kind === 'empty' ? null : existing.serialized;
      scopes.set(scope, { kind: 'slot', slot, serialized });
      return;
    }
    transient.set(scope, { kind: 'slot', slot, serialized: null });
  };

  const dispatch: WorkspaceStore['dispatch'] = (scope, commands, ctx, base, options) => {
    const current = read(scope);
    let slot: WorkspaceSlot;
    if (options?.seed && options.expected !== undefined) {
      if (current !== options.expected || options.seed.state !== base) return false;
      slot = options.seed;
    } else if (current.kind === 'slot') {
      if (current.slot.state !== base) return false;
      slot = current.slot;
    } else {
      const opened = restoreWorkspace(parseStoreEntry(current), ctx);
      if (opened.state !== base) return false;
      slot = {
        state: opened.state,
        edited: false,
        hasStoredState: opened.hasStoredState,
        openingState: opened.state,
      };
    }

    const inputCaps = options?.caps ?? null;
    const next = applyWorkspaceCommands({ state: slot.state, caps: inputCaps }, commands, ctx);
    if (next.caps !== inputCaps) options?.onCaps?.(next.caps);
    if (next.state === slot.state) return true;
    const persists = options?.persist !== false;
    const nextSlot: WorkspaceSlot = {
      ...slot,
      state: next.state,
      edited: persists || slot.edited,
      seen: undefined,
    };
    if (persists) {
      writePersisted(scope, nextSlot, options?.declaredIds ?? ctx.spec.panelIds, options?.persistMaximize ?? false);
    } else {
      writeMemoryOnly(scope, nextSlot);
    }
    notifyScope(scope);
    return true;
  };

  const commit: WorkspaceStore['commit'] = (scope, expected, slot, options) => {
    const current = read(scope);
    if (current !== expected) return false;
    if (current.kind === 'slot' && current.slot === slot) return true;
    if (options?.persist) {
      writePersisted(scope, slot, options.declaredIds ?? [], options.persistMaximize ?? false);
    } else {
      writeMemoryOnly(scope, slot);
    }
    notifyScope(scope);
    return true;
  };

  const subscribe = (scope: string | null, listener: () => void) => {
    ensureStorageListener();
    let set = listeners.get(scope);
    if (!set) {
      set = new Set();
      listeners.set(scope, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set?.size === 0) listeners.delete(scope);
    };
  };

  return {
    persistent,
    read,
    subscribe,
    dispatch,
    commit,
    flush,
    handleStorageEvent,
    get dirty() { return baseDirty || scopesDirty; },
    get scopeIds() { return [...scopes.keys()]; },
  };
}

let registry = new WeakMap<PanelWorkspaceStorage, Map<string, WorkspaceStore>>();

/** Clears cached stores between tests that share the global `localStorage` object. */
export function resetWorkspaceStoresForTests(): void {
  registry = new WeakMap();
}

export function getWorkspaceStore(keys: WorkspaceKeys | null, target?: PanelWorkspaceStorage): WorkspaceStore {
  if (!keys) return createWorkspaceStore(null, null);
  const storage = target ?? browserStorage();
  if (!storage) return createWorkspaceStore(null, null);
  let byKey = registry.get(storage);
  if (!byKey) {
    byKey = new Map();
    registry.set(storage, byKey);
  }
  let store = byKey.get(keys.current);
  if (!store) {
    store = createWorkspaceStore(keys, storage);
    byKey.set(keys.current, store);
  }
  return store;
}
