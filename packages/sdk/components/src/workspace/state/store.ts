import { applyWorkspaceCommands, openScope, owedPreference, type LocalEdit } from './scope';
import {
  browserWorkspaceStorage,
  currentBase,
  currentIndex,
  putScope,
  RECENT_SCOPE_LIMIT,
  serializePreference,
  storedWorkspaceDeletesPanels,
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

export interface WorkspaceHandle {
  enter(scope: Scope, at: number, keys?: WorkspaceKeys | null): boolean;
  show(local: LocalState): void;
  dispatch(
    commands: readonly Command[],
    ctx: Ctx,
    base: LocalState,
    options: HandleDispatchOptions,
  ): LocalState | null;
  purge(
    id: string,
    ctx: Ctx,
    options: Pick<HandleDispatchOptions, 'declaredIds' | 'writable' | 'keys'>,
  ): void;
  commit(current: LocalState, declaredIds: readonly string[], keys: WorkspaceKeys): void;
  retarget(storage: PanelWorkspaceStorage | undefined): void;
  release(): void;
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
  onSiblingEdit: () => void;
};

type Entry = RefusedWrites & {
  target: PanelWorkspaceStorage;
  holders: number;
  pending: Map<Scope, Pending>;
  editedAt: Map<Scope, number>;
  readers: Map<Scope, Set<HandleState>>;
  onPagehide: () => void;
};

const NOT_ENTERED = Symbol('not entered');

const registry = new Map<string, Entry>();
let clock = 0;

function resolveTarget(storage: PanelWorkspaceStorage | undefined): PanelWorkspaceStorage {
  return storage ?? browserWorkspaceStorage;
}

function setTarget(entry: Entry, storage: PanelWorkspaceStorage | undefined): void {
  const next = resolveTarget(storage);
  if (next === entry.target) return;
  entry.target = next;
  delete entry.refusedBase;
  entry.refusedScopes.clear();
}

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
): void {
  const serialized = serializePreference(state);
  const disk = entry.target;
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

function flushPending(entry: Entry, scope: Scope, keysOverride?: WorkspaceKeys | null): void {
  const pending = entry.pending.get(scope);
  if (!pending) return;
  entry.pending.delete(scope);
  clearTimeout(pending.timer);
  pending.token.consumed = true;
  writeRecord(entry, scope, pending.state, keysOverride ?? pending.keys);
}

function schedulePending(
  entry: Entry,
  scope: Scope,
  token: LocalEdit,
  sourceState: WorkspaceState,
  declaredIds: readonly string[],
  keys: WorkspaceKeys,
): void {
  const state = owedPreference(sourceState, scope, declaredIds);
  const timer = setTimeout(() => {
    flushPending(entry, scope);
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
  author: HandleState,
): void {
  const previous = entry.pending.get(scope);
  if (previous) {
    previous.token.consumed = true;
    clearTimeout(previous.timer);
  }
  schedulePending(entry, scope, token, sourceState, declaredIds, keys);
  const stamp = ++clock;
  entry.editedAt.set(scope, stamp);
  author.at = stamp;
  notifySiblings(entry, scope, author);
}

/** Pure read of live storage with owed bytes (pending edits and target-matching refused puts) laid over it. */
export function readWorkspaceRecord(
  keys: WorkspaceKeys | null,
  storage: PanelWorkspaceStorage | undefined,
  scope: Scope,
): WorkspaceRecord {
  const at = clock;
  if (!keys) return { input: null, at };
  const target = resolveTarget(storage);
  const entry = registry.get(keys.current);
  const refused = entry?.target === target ? entry : undefined;
  try {
    let scopedValue: string | undefined;
    if (scope !== null) {
      let index = currentIndex(target, keys, refused);
      if (entry) {
        for (const [pendingScope, pending] of entry.pending) {
          if (pendingScope !== null) {
            index = putScope(index, pendingScope, serializePreference(pending.state));
          }
        }
      }
      scopedValue = index.get(scope);
    }
    const basePending = entry?.pending.get(null);
    const value = scopedValue
      ?? (basePending ? serializePreference(basePending.state) : currentBase(target, keys, refused));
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
    purge: () => {},
    retarget: () => {},
    release: () => {},
  };
}

export function holdWorkspace(
  keys: WorkspaceKeys | null,
  storage: PanelWorkspaceStorage | undefined,
  onSiblingEdit: () => void,
): WorkspaceHandle {
  if (!keys) return createMemoryHandle();
  const key = keys.current;
  let entry = registry.get(key);
  if (!entry) {
    const created: Entry = {
      target: resolveTarget(storage),
      holders: 0,
      refusedScopes: new Map(),
      pending: new Map(),
      editedAt: new Map(),
      readers: new Map(),
      onPagehide: () => {
        for (const pendingScope of [...created.pending.keys()]) {
          flushPending(created, pendingScope);
        }
      },
    };
    entry = created;
    registry.set(key, entry);
  } else {
    setTarget(entry, storage);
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
    onSiblingEdit,
  };

  return {
    enter(scope, at, currentKeys) {
      const sameScope = state.scope === scope;
      if (!sameScope && state.scope !== NOT_ENTERED) {
        if (removeReader(heldEntry, state.scope, state)) {
          flushPending(heldEntry, state.scope, currentKeys);
        }
      }
      const nextAt = sameScope ? Math.max(state.at, at) : at;
      const stale = (heldEntry.editedAt.get(scope) ?? 0) > nextAt;
      state.scope = scope;
      state.at = nextAt;
      addReader(heldEntry, scope, state);
      return !stale;
    },
    show(local) {
      state.cursor = local.state;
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
      if (minted && writable && currentKeys && state.scope !== NOT_ENTERED) {
        announce(heldEntry, state.scope, minted, result.state, declaredIds, currentKeys, state);
      }
      return result;
    },
    purge(id, ctx, { declaredIds, writable, keys: currentKeys }) {
      if (!writable || !currentKeys || state.scope === NOT_ENTERED) return;
      const scope = state.scope;
      const deleteCommand: Command = { type: 'delete', panelId: id, panelIds: [] };
      const pending = heldEntry.pending.get(scope);
      if (pending) {
        const next = applyWorkspaceCommands({ state: pending.sourceState, caps: null }, [deleteCommand], ctx);
        if (next.state === pending.sourceState) return;
        const nextDeclaredIds = pending.declaredIds.filter(panelId => panelId !== id);
        announce(heldEntry, scope, { consumed: false }, next.state, nextDeclaredIds, currentKeys, state);
        return;
      }
      const record = readWorkspaceRecord(currentKeys, heldEntry.target, scope);
      const opened = openScope(ctx, record.input);
      const next = applyWorkspaceCommands({ state: opened.state, caps: null }, [deleteCommand], ctx);
      const memoryDeleteWrite = next.state !== opened.state && opened.hasStoredState;
      const storedDeleteWrite = !memoryDeleteWrite && storedWorkspaceDeletesPanels(record.input, [id], ctx);
      if (!memoryDeleteWrite && !storedDeleteWrite) return;
      announce(heldEntry, scope, { consumed: false }, next.state, declaredIds, currentKeys, state);
    },
    commit(current, declaredIds, currentKeys) {
      if (state.scope === NOT_ENTERED || !current.edit || current.edit.consumed) return;
      const scope = state.scope;
      const existing = heldEntry.pending.get(scope);
      if (existing && existing.token === current.edit) {
        existing.keys = currentKeys;
        if (existing.sourceState !== current.state || !sameIds(existing.declaredIds, declaredIds)) {
          clearTimeout(existing.timer);
          schedulePending(heldEntry, scope, current.edit, current.state, declaredIds, currentKeys);
          const stamp = ++clock;
          heldEntry.editedAt.set(scope, stamp);
          state.at = stamp;
          notifySiblings(heldEntry, scope, state);
        }
        return;
      }
      announce(heldEntry, scope, current.edit, current.state, declaredIds, currentKeys, state);
    },
    retarget(nextStorage) {
      setTarget(heldEntry, nextStorage);
    },
    release() {
      if (state.scope !== NOT_ENTERED) {
        const departingScope = state.scope;
        state.scope = NOT_ENTERED;
        if (removeReader(heldEntry, departingScope, state)) {
          flushPending(heldEntry, departingScope);
        }
      }
      heldEntry.holders--;
      if (heldEntry.holders === 0) {
        if (typeof window !== 'undefined') {
          window.removeEventListener('pagehide', heldEntry.onPagehide);
        }
        registry.delete(key);
      }
    },
  };
}
