import { hasDeletedPanelEntries } from './commands';
import { parseStoredWorkspace } from './read';
import type { Ctx, WorkspaceState } from './types';

export type PanelWorkspaceStorage = { getItem(key: string): string | null; setItem(key: string, value: string): void };

export const WORKSPACE_WRITE_DELAY_MS = 300;
const recentScopeLimit = 8;

type WorkspaceKeys = { current: string };
const scopeTarget = Symbol('workspace scope');
type ScopedWorkspaceTarget = { [scopeTarget]: string; storage?: PanelWorkspaceStorage };
export type WorkspaceStorageTarget = PanelWorkspaceStorage | ScopedWorkspaceTarget | undefined;
export type PreferenceWrite = { scope: string | undefined; state: WorkspaceState };

export function workspaceStorageKeys(userId: string, menuId: string, persistKey: string): WorkspaceKeys {
  return {
    current: `platform:workspace:v2:${userId}:${menuId}:${persistKey}`,
  };
}

export function standaloneWorkspaceKeys(key: string): WorkspaceKeys {
  return { current: `${key}:v2` };
}

export function scopedWorkspaceStorage(scope: string, storage?: PanelWorkspaceStorage): ScopedWorkspaceTarget {
  return { [scopeTarget]: scope, storage };
}

function parseScopeIndex(value: string | null): Map<string, string> {
  const index = new Map<string, string>();
  if (value === null) return index;
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string'
          && typeof entry[1] === 'string' && !index.has(entry[0])) {
          index.set(entry[0], entry[1]);
          if (index.size === recentScopeLimit) break;
        }
      }
    }
  } catch {
    // An unreadable index has no valid scopes.
  }
  return index;
}

// Refused puts are tab-local and live only while a workspace holds the key.
type Held = { holders: number; base?: string; scopes: Map<string, string> };
const held = new WeakMap<PanelWorkspaceStorage, Map<string, Held>>();

function browserStorage(): PanelWorkspaceStorage | undefined {
  try {
    return localStorage;
  } catch {
    // Some environments deny access to the storage object itself.
    return undefined;
  }
}

/** Retains refused writes until the last workspace releases this storage key. */
export function holdWorkspacePreference(keys: WorkspaceKeys, target?: WorkspaceStorageTarget): () => void {
  const { storage } = resolveWorkspaceStorage(target);
  if (!storage) return () => {};
  const { current } = keys;
  let entries = held.get(storage);
  if (!entries) {
    entries = new Map();
    held.set(storage, entries);
  }
  let entry = entries.get(current);
  if (!entry) {
    entry = { holders: 0, scopes: new Map() };
    entries.set(current, entry);
  }
  entry.holders++;
  return () => {
    entry.holders--;
    if (entry.holders === 0) entries.delete(current);
  };
}

function stored(storage: PanelWorkspaceStorage, key: string): string | null {
  try {
    return storage.getItem(key);
  } catch {
    // An unavailable persisted value falls back to the held value or the default.
    return null;
  }
}

function serializePreference(state: WorkspaceState, persistMaximize = false): string {
  const { maximized, ...preference } = state;
  return JSON.stringify(persistMaximize && maximized ? state : preference);
}

function putScope(index: Map<string, string>, scope: string, serialized: string): Map<string, string> {
  if (index.get(scope) === serialized) return index;
  const updated = new Map([[scope, serialized]]);
  for (const [id, value] of index) {
    if (updated.size === recentScopeLimit) break;
    if (id !== scope) updated.set(id, value);
  }
  return updated;
}

function currentIndex(storage: PanelWorkspaceStorage, key: string, entry: Held | undefined): Map<string, string> {
  let index = parseScopeIndex(stored(storage, key));
  if (entry) {
    // Each retained put changed the effective index. A matching stale entry cannot restore its old recency.
    for (const scope of entry.scopes.keys()) index.delete(scope);
    for (const [scope, value] of entry.scopes) index = putScope(index, scope, value);
  }
  return index;
}

function currentBase(storage: PanelWorkspaceStorage, key: string, entry: Held | undefined): string | null {
  return entry?.base ?? stored(storage, key);
}

export function resolveWorkspaceStorage(target: WorkspaceStorageTarget) {
  if (target && scopeTarget in target) {
    return { scope: target[scopeTarget], storage: target.storage ?? browserStorage() };
  }
  return { scope: undefined, storage: target ?? browserStorage() };
}

/** Reads the selected preference as if the pending write had already landed. */
export function readWorkspacePreference(
  keys: WorkspaceKeys,
  target?: WorkspaceStorageTarget,
  after?: PreferenceWrite | null,
): unknown {
  const { scope, storage } = resolveWorkspaceStorage(target);
  if (!storage) return null;
  const entry = held.get(storage)?.get(keys.current);
  try {
    let scopedValue: string | undefined;
    if (scope !== undefined) {
      const index = currentIndex(storage, `${keys.current}:scopes`, entry);
      const projected = after && after.scope !== undefined ? putScope(index, after.scope, serializePreference(after.state)) : index;
      scopedValue = projected.get(scope);
    }
    const value = scopedValue ?? (after && after.scope === undefined ? serializePreference(after.state) : currentBase(storage, keys.current, entry));
    return value === null ? null : JSON.parse(value) as unknown;
  } catch {
    // An unreadable preference falls back to the declared layout.
    return null;
  }
}

export function writeWorkspacePreference(
  keys: WorkspaceKeys,
  state: WorkspaceState,
  target?: WorkspaceStorageTarget,
  { persistMaximize = false } = {},
): void {
  const { scope, storage } = resolveWorkspaceStorage(target);
  if (!storage) return;
  const entry = held.get(storage)?.get(keys.current);
  const serialized = serializePreference(state, persistMaximize);
  if (scope !== undefined) {
    const key = `${keys.current}:scopes`;
    const index = currentIndex(storage, key, entry);
    const next = putScope(index, scope, serialized);
    if (next === index && !entry?.scopes.size) return;
    try {
      storage.setItem(key, JSON.stringify([...next]));
      entry?.scopes.clear();
    } catch {
      if (entry && next !== index) {
        entry.scopes.delete(scope);
        entry.scopes.set(scope, serialized);
        if (entry.scopes.size > recentScopeLimit) {
          const oldest = entry.scopes.keys().next();
          if (!oldest.done) entry.scopes.delete(oldest.value);
        }
      }
    }
  } else {
    if (entry?.base === undefined && currentBase(storage, keys.current, entry) === serialized) return;
    try {
      storage.setItem(keys.current, serialized);
      if (entry) delete entry.base;
    } catch {
      if (entry) entry.base = serialized;
    }
  }
}

/** True when a stored v2 preference record still holds layout, intent, or memory entries for any non-primary deleted ID. */
export function storedWorkspaceDeletesPanels(input: unknown, ids: readonly string[], ctx: Ctx): boolean {
  if (!ids.length) return false;
  const saved = parseStoredWorkspace(input, ctx);
  return saved !== null && hasDeletedPanelEntries(saved, ids, ctx.spec.primaryId);
}
