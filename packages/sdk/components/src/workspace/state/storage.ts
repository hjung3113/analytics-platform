import { isRecord } from '@ap/contracts';
import { legacyMenuPreferenceOwner } from '../../legacyMenuPreference';
import { WORKSPACE_ID } from '../../dock/workspaceGeometry';
import { hasDeletedPanelEntries } from './commands';
import { parseStoredWorkspace } from './read';
import type { Ctx, WorkspaceState } from './types';

export type PanelWorkspaceStorage = { getItem(key: string): string | null; setItem(key: string, value: string): void };

export const WORKSPACE_WRITE_DELAY_MS = 300;
const recentScopeLimit = 8;

type WorkspaceKeys = { current: string; legacy?: string };
const scopeTarget = Symbol('workspace scope');
type ScopedWorkspaceTarget = { [scopeTarget]: string; storage?: PanelWorkspaceStorage };
export type WorkspaceStorageTarget = PanelWorkspaceStorage | ScopedWorkspaceTarget | undefined;
export type PreferenceWrite = { scope: string | undefined; state: WorkspaceState };

function legacyWorkspaceOwner(
  userId: string, menuId: string, registry: Parameters<typeof legacyMenuPreferenceOwner>[2],
): string | null {
  const owner = legacyMenuPreferenceOwner(userId, menuId, registry);
  if (owner === null || registry === undefined) return owner;
  // Older workspaces could write past the static-key diagnostic. A shorter menu and a
  // colon-bearing persistKey may have produced the same bytes as this static persistKey.
  const parts = owner.split(':');
  for (let end = parts.length - 1; end > 1; end--) {
    for (let start = 1; start < end; start++) {
      const candidate = parts.slice(start, end).join(':');
      if (registry.has(candidate) || registry.successorOf(candidate)) return null;
    }
  }
  return owner;
}

export function workspaceStorageKeys(
  userId: string, menuId: string, persistKey: string, registry?: Parameters<typeof legacyMenuPreferenceOwner>[2],
): WorkspaceKeys {
  const owner = WORKSPACE_ID.test(persistKey) ? legacyWorkspaceOwner(userId, menuId, registry) : null;
  return {
    current: `platform:workspace:preference:v2:${JSON.stringify([userId, menuId, persistKey])}`,
    ...(owner === null ? {} : { legacy: `platform:workspace:v2:${owner}:${persistKey}` }),
  };
}

export function standaloneWorkspaceKeys(key: string): WorkspaceKeys {
  return { current: `${key}:v2` };
}

export function scopedWorkspaceStorage(scope: string, storage?: PanelWorkspaceStorage): ScopedWorkspaceTarget {
  return { [scopeTarget]: scope, storage };
}

function legacyScopeValue(value: string): string {
  try {
    const raw: unknown = JSON.parse(value);
    if (isRecord(raw) && raw.version === 2 && isRecord(raw.layout)
      && (raw.layout.mode === 'fit' || raw.layout.mode === 'stack')) return value;
  } catch {
    // A selected unreadable scope still uses the declared default until its entry is evicted.
  }
  return 'null';
}

function parseScopeIndex(value: string | null, migrating = false): Map<string, string> {
  const index = new Map<string, string>();
  if (value === null) return index;
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string'
          && typeof entry[1] === 'string' && !index.has(entry[0])) {
          index.set(entry[0], migrating ? legacyScopeValue(entry[1]) : entry[1]);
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

function stored(storage: PanelWorkspaceStorage, key: string, legacy?: string): string | null {
  try {
    return storage.getItem(key) ?? (legacy === undefined ? null : storage.getItem(legacy));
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

function scopeIndex(storage: PanelWorkspaceStorage, keys: WorkspaceKeys, migrating: boolean): Map<string, string> {
  try {
    // The JSON tuple ends in ], so the suffix cannot equal any platform workspace's base key.
    const current = storage.getItem(`${keys.current}:scopes`);
    return current === null && keys.legacy !== undefined
      ? parseScopeIndex(storage.getItem(`${keys.legacy}:scopes`), migrating)
      : parseScopeIndex(current);
  } catch {
    return new Map();
  }
}

function currentIndex(storage: PanelWorkspaceStorage, keys: WorkspaceKeys, entry: Held | undefined, migrating = false): Map<string, string> {
  let index = scopeIndex(storage, keys, migrating);
  if (entry) {
    // Each retained put changed the effective index. A matching stale entry cannot restore its old recency.
    for (const scope of entry.scopes.keys()) index.delete(scope);
    for (const [scope, value] of entry.scopes) index = putScope(index, scope, value);
  }
  return index;
}

function currentBase(storage: PanelWorkspaceStorage, keys: WorkspaceKeys, entry: Held | undefined): string | null {
  return entry?.base ?? stored(storage, keys.current, keys.legacy);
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
      const index = currentIndex(storage, keys, entry);
      const projected = after && after.scope !== undefined ? putScope(index, after.scope, serializePreference(after.state)) : index;
      scopedValue = projected.get(scope);
    }
    const value = scopedValue ?? (after && after.scope === undefined ? serializePreference(after.state) : currentBase(storage, keys, entry));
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
    const index = currentIndex(storage, keys, entry, true);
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
    if (entry?.base === undefined && currentBase(storage, keys, entry) === serialized) return;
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
