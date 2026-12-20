import { applyWorkspaceCommands, owedPreference, type LocalEdit } from './scope';
import {
  currentBase,
  currentIndex,
  putScope,
  RECENT_SCOPE_LIMIT,
  serializePreference,
  WORKSPACE_WRITE_DELAY_MS,
  type PanelWorkspaceStorage,
  type RefusedWrites,
  type WorkspaceKeys,
} from './storage';
import type { RowCaps } from './rows';
import type { Command, Ctx, WorkspaceState } from './types';

export type Scope = string | null;

export type LocalState = Readonly<{
  state: WorkspaceState;
  caps: RowCaps | null;
  edit: LocalEdit | null;
}>;

type WorkspaceRecord = Readonly<{
  input: unknown;
  at: number;
}>;

type HandleDispatchOptions = {
  declaredIds: readonly string[];
  mint: boolean;
  writable: boolean;
  keys: WorkspaceKeys | null;
};

export type PendingDeparture = Readonly<{
  scope: Scope;
  state: WorkspaceState;
  declaredIds: readonly string[];
  edit: LocalEdit;
  keys: WorkspaceKeys;
}>;

export interface WorkspaceHandle {
  enter(scope: Scope, at: number, skipStaleCheck?: boolean): boolean;
  show(local: LocalState): void;
  dispatch(
    commands: readonly Command[],
    ctx: Ctx,
    base: LocalState,
    options: HandleDispatchOptions,
  ): LocalState | null;
  commit(current: LocalState, declaredIds: readonly string[], keys: WorkspaceKeys): void;
  flushDeparture(departure: PendingDeparture): void;
  withdraw(): void;
  leave(): void;
  release(recoveredStorage?: PanelWorkspaceStorage): void;
}

type Pending = {
  token: LocalEdit;
  state: WorkspaceState;
  sourceState: WorkspaceState;
  declaredIds: readonly string[];
  keys: WorkspaceKeys;
  timer: ReturnType<typeof setTimeout>;
};

type HandleState = {
  scope: Scope | typeof NOT_ENTERED;
  at: number;
  cursor: WorkspaceState | null;
  localEdit: LocalEdit | null;
  onSiblingEdit: () => void;
};

type Entry = RefusedWrites & {
  holders: number;
  pending: Map<Scope, Pending>;
  editedAt: Map<Scope, number>;
  readers: Map<Scope, Set<HandleState>>;
  onPagehide: () => void;
};

const NOT_ENTERED = Symbol('not entered');

const NO_STORAGE: PanelWorkspaceStorage = {
  getItem: () => null,
  setItem: () => { throw new Error('storage unavailable'); },
};

const registry = new WeakMap<PanelWorkspaceStorage, Map<string, Entry>>();
let clock = 0;

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function addReader(entry: Entry, scope: Scope, reader: HandleState): void {
  let set = entry.readers.get(scope);
  if (!set) {
    set = new Set();
    entry.readers.set(scope, set);
  }
  set.add(reader);
}

function removeReader(entry: Entry, scope: Scope, reader: HandleState): boolean {
  const set = entry.readers.get(scope);
  if (!set) return false;
  set.delete(reader);
  if (set.size === 0) {
    entry.readers.delete(scope);
    return true;
  }
  return false;
}

function notifySiblings(entry: Entry, scope: Scope, author: HandleState): void {
  const set = entry.readers.get(scope);
  if (!set) return;
  for (const reader of [...set]) {
    if (reader !== author) reader.onSiblingEdit();
  }
}

function writeRecord(
  entry: Entry,
  scope: Scope,
  state: WorkspaceState,
  keys: WorkspaceKeys,
  disk: PanelWorkspaceStorage,
): void {
  const serialized = serializePreference(state);
  if (scope !== null) {
    const key = `${keys.current}:scopes`;
    const index = currentIndex(disk, keys, entry, true);
    const next = putScope(index, scope, serialized);
    if (next === index && entry.refusedScopes.size === 0) return;
    try {
      disk.setItem(key, JSON.stringify([...next]));
      entry.refusedScopes.clear();
    } catch {
      if (next !== index) {
        entry.refusedScopes.delete(scope);
        entry.refusedScopes.set(scope, serialized);
        if (entry.refusedScopes.size > RECENT_SCOPE_LIMIT) {
          const oldest = entry.refusedScopes.keys().next();
          if (!oldest.done) entry.refusedScopes.delete(oldest.value);
        }
      }
    }
  } else {
    if (entry.refusedBase === undefined && currentBase(disk, keys, entry) === serialized) return;
    try {
      disk.setItem(keys.current, serialized);
      delete entry.refusedBase;
    } catch {
      entry.refusedBase = serialized;
    }
  }
}

function flushPending(entry: Entry, scope: Scope, disk: PanelWorkspaceStorage): void {
  const pending = entry.pending.get(scope);
  if (!pending) return;
  entry.pending.delete(scope);
  clearTimeout(pending.timer);
  pending.token.consumed = true;
  writeRecord(entry, scope, pending.state, pending.keys, disk);
}

function schedulePending(
  entry: Entry,
  scope: Scope,
  token: LocalEdit,
  sourceState: WorkspaceState,
  declaredIds: readonly string[],
  keys: WorkspaceKeys,
  disk: PanelWorkspaceStorage,
): void {
  const state = owedPreference(sourceState, scope, declaredIds);
  const timer = setTimeout(() => {
    flushPending(entry, scope, disk);
  }, WORKSPACE_WRITE_DELAY_MS);
  entry.pending.delete(scope);
  entry.pending.set(scope, { token, state, sourceState, declaredIds, keys, timer });
}

function announce(
  entry: Entry,
  scope: Scope,
  token: LocalEdit,
  sourceState: WorkspaceState,
  declaredIds: readonly string[],
  keys: WorkspaceKeys,
  disk: PanelWorkspaceStorage,
  author: HandleState,
): void {
  const previous = entry.pending.get(scope);
  if (previous) {
    previous.token.consumed = true;
    clearTimeout(previous.timer);
  }
  schedulePending(entry, scope, token, sourceState, declaredIds, keys, disk);
  const stamp = ++clock;
  entry.editedAt.set(scope, stamp);
  author.at = stamp;
  notifySiblings(entry, scope, author);
}

/** Pure read of live storage with owed bytes (refused puts and pending edits) laid over it. */
export function readWorkspaceRecord(
  keys: WorkspaceKeys | null,
  storage: PanelWorkspaceStorage | undefined,
  scope: Scope,
  after?: PendingDeparture,
): WorkspaceRecord {
  const at = clock;
  if (!keys) return { input: null, at };
  const disk = storage ?? NO_STORAGE;
  const entry = registry.get(disk)?.get(keys.current);
  try {
    let scopedValue: string | undefined;
    if (scope !== null) {
      let index = currentIndex(disk, keys, entry);
      if (entry) {
        for (const [pendingScope, pending] of entry.pending) {
          if (pendingScope !== null) {
            index = putScope(index, pendingScope, serializePreference(pending.state));
          }
        }
      }
      if (after && after.scope !== null) {
        const afterOwed = owedPreference(after.state, after.scope, after.declaredIds);
        index = putScope(index, after.scope, serializePreference(afterOwed));
      }
      scopedValue = index.get(scope);
    }
    const basePending = entry?.pending.get(null);
    const afterBase = after && after.scope === null
      ? serializePreference(owedPreference(after.state, null, after.declaredIds))
      : null;
    const value = scopedValue
      ?? afterBase
      ?? (basePending ? serializePreference(basePending.state) : currentBase(disk, keys, entry));
    return { input: value === null ? null : JSON.parse(value) as unknown, at };
  } catch {
    return { input: null, at };
  }
}

export function createMemoryHandle(): WorkspaceHandle {
  let cursor: WorkspaceState | null = null;
  return {
    enter: () => true,
    show(local) {
      cursor = local.state;
    },
    dispatch(commands, ctx, base, { mint }) {
      if (base.state !== cursor) return null;
      const next = applyWorkspaceCommands({ state: base.state, caps: base.caps }, commands, ctx);
      if (next.state === base.state && next.caps === base.caps) return base;
      const changed = next.state !== base.state;
      const result: LocalState = {
        state: next.state,
        caps: next.caps,
        edit: changed && mint ? { consumed: false } : base.edit,
      };
      cursor = result.state;
      return result;
    },
    commit: () => {},
    flushDeparture: () => {},
    withdraw: () => {},
    leave: () => {},
    release: () => {},
  };
}

export function holdWorkspace(
  keys: WorkspaceKeys | null,
  storage: PanelWorkspaceStorage | undefined,
  onSiblingEdit: () => void,
): WorkspaceHandle {
  if (!keys) return createMemoryHandle();
  const disk = storage ?? NO_STORAGE;
  const key = keys.current;
  let byKey = registry.get(disk);
  if (!byKey) {
    byKey = new Map();
    registry.set(disk, byKey);
  }
  let entry = byKey.get(key);
  if (!entry) {
    const created: Entry = {
      holders: 0,
      refusedScopes: new Map(),
      pending: new Map(),
      editedAt: new Map(),
      readers: new Map(),
      onPagehide: () => {
        for (const pendingScope of [...created.pending.keys()]) {
          flushPending(created, pendingScope, disk);
        }
      },
    };
    entry = created;
    byKey.set(key, entry);
  }
  const heldEntry = entry;
  heldEntry.holders++;
  if (heldEntry.holders === 1 && typeof window !== 'undefined') {
    window.addEventListener('pagehide', heldEntry.onPagehide);
  }

  const state: HandleState = {
    scope: NOT_ENTERED,
    at: clock,
    cursor: null,
    localEdit: null,
    onSiblingEdit,
  };

  return {
    enter(scope, at, skipStaleCheck = false) {
      const sameScope = state.scope === scope;
      if (!sameScope && state.scope !== NOT_ENTERED) {
        if (removeReader(heldEntry, state.scope, state)) {
          flushPending(heldEntry, state.scope, disk);
        }
      }
      const nextAt = skipStaleCheck ? clock : sameScope ? Math.max(state.at, at) : at;
      const stale = !skipStaleCheck && (heldEntry.editedAt.get(scope) ?? 0) > nextAt;
      state.scope = scope;
      state.at = nextAt;
      addReader(heldEntry, scope, state);
      return !stale;
    },
    show(local) {
      state.cursor = local.state;
      state.localEdit = local.edit;
    },
    dispatch(commands, ctx, base, { declaredIds, mint, writable, keys: currentKeys }) {
      if (base.state !== state.cursor) return null;
      if (state.scope !== NOT_ENTERED && (heldEntry.editedAt.get(state.scope) ?? 0) > state.at) return null;
      const next = applyWorkspaceCommands({ state: base.state, caps: base.caps }, commands, ctx);
      if (next.state === base.state && next.caps === base.caps) return base;
      const changed = next.state !== base.state;
      const minted = changed && mint ? { consumed: false } : null;
      const result: LocalState = { state: next.state, caps: next.caps, edit: minted ?? base.edit };
      state.cursor = result.state;
      state.localEdit = result.edit;
      if (minted && writable && currentKeys && state.scope !== NOT_ENTERED) {
        announce(heldEntry, state.scope, minted, result.state, declaredIds, currentKeys, disk, state);
      }
      return result;
    },
    commit(current, declaredIds, currentKeys) {
      if (state.scope === NOT_ENTERED || !current.edit || current.edit.consumed) return;
      const scope = state.scope;
      const existing = heldEntry.pending.get(scope);
      if (existing && existing.token === current.edit) {
        existing.keys = currentKeys;
        if (existing.sourceState !== current.state || !sameIds(existing.declaredIds, declaredIds)) {
          clearTimeout(existing.timer);
          schedulePending(heldEntry, scope, current.edit, current.state, declaredIds, currentKeys, disk);
          const stamp = ++clock;
          heldEntry.editedAt.set(scope, stamp);
          state.at = stamp;
          notifySiblings(heldEntry, scope, state);
        }
        return;
      }
      announce(heldEntry, scope, current.edit, current.state, declaredIds, currentKeys, disk, state);
    },
    flushDeparture(departure) {
      if (departure.edit.consumed) return;
      departure.edit.consumed = true;
      const owed = owedPreference(departure.state, departure.scope, departure.declaredIds);
      writeRecord(heldEntry, departure.scope, owed, departure.keys, disk);
    },
    withdraw() {
      if (state.scope === NOT_ENTERED || !state.localEdit) return;
      const existing = heldEntry.pending.get(state.scope);
      if (existing && existing.token === state.localEdit) {
        clearTimeout(existing.timer);
        heldEntry.pending.delete(state.scope);
      }
    },
    leave() {
      if (state.scope === NOT_ENTERED) return;
      const departingScope = state.scope;
      state.scope = NOT_ENTERED;
      if (removeReader(heldEntry, departingScope, state)) {
        flushPending(heldEntry, departingScope, disk);
      }
    },
    release(recoveredStorage) {
      const flushTarget = disk === NO_STORAGE && recoveredStorage && recoveredStorage !== NO_STORAGE
        ? recoveredStorage
        : disk;
      if (state.scope !== NOT_ENTERED) {
        const departingScope = state.scope;
        state.scope = NOT_ENTERED;
        if (removeReader(heldEntry, departingScope, state)) {
          flushPending(heldEntry, departingScope, flushTarget);
        }
      }
      heldEntry.holders--;
      if (heldEntry.holders === 0) {
        for (const pendingScope of [...heldEntry.pending.keys()]) {
          flushPending(heldEntry, pendingScope, flushTarget);
        }
        if (typeof window !== 'undefined') {
          window.removeEventListener('pagehide', heldEntry.onPagehide);
        }
        const currentByKey = registry.get(disk);
        currentByKey?.delete(key);
        if (currentByKey && currentByKey.size === 0) registry.delete(disk);
      }
    },
  };
}
