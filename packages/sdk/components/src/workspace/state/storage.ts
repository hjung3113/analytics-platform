import { isRecord } from '@ap/contracts';
import type { Registry } from '@ap/kernel';
import { legacyMenuPreferenceOwner } from '../../legacyMenuPreference';
import { WORKSPACE_ID } from '../../dock/workspaceGeometry';
import { hasDeletedPanelEntries } from './commands';
import { parseStoredWorkspace } from './read';
import type { Ctx, WorkspaceState } from './types';

export type PanelWorkspaceStorage = { getItem(key: string): string | null; setItem(key: string, value: string): void };

export const WORKSPACE_WRITE_DELAY_MS = 300;
export const RECENT_SCOPE_LIMIT = 8;

type LegacyRegistry = Pick<Registry, 'has' | 'successorOf'> & Partial<Pick<Registry, 'menus' | 'retiredMenuIds'>>;
type LegacyWorkspace = { userId: string; menuId: string; persistKey: string; registry?: LegacyRegistry };
export type WorkspaceKeys = { current: string; legacy?: LegacyWorkspace };

function hasUniqueLegacyOwner(owner: string, { userId, menuId, registry }: LegacyWorkspace): boolean {
  if (!registry) return legacyMenuPreferenceOwner(userId, menuId) !== null;
  const firstBoundary = owner.indexOf(':');
  if (firstBoundary === userId.length && owner.indexOf(':', firstBoundary + 1) === -1) return true;

  const { menus, retiredMenuIds } = registry;
  if (menus && retiredMenuIds) {
    const isAlternate = (id: string) => {
      const suffixBoundary = owner.length - id.length - 1;
      // A suffix can move the user boundary. An inner menu can leave a colon-bearing
      // persistKey that an older workspace could write past the static-key diagnostic.
      // The old inner-menu check also considered a delimiter at offset zero.
      return (suffixBoundary > 0 && suffixBoundary !== userId.length && owner.endsWith(`:${id}`))
        || owner.includes(`:${id}:`);
    };
    return !menus.some(menu => isAlternate(menu.id)) && !retiredMenuIds.some(isAlternate);
  }

  // Older Registry implementations can only answer membership queries.
  for (let start = firstBoundary; start >= 0 && start < owner.length - 1; start = owner.indexOf(':', start + 1)) {
    for (let end = owner.indexOf(':', start + 1); end >= 0; end = owner.indexOf(':', end + 1)) {
      const candidate = owner.slice(start + 1, end);
      if (registry.has(candidate) || registry.successorOf(candidate)) return false;
    }
    if (start === 0 || start === userId.length) continue;
    const candidate = owner.slice(start + 1);
    if (registry.has(candidate) || registry.successorOf(candidate)) return false;
  }
  return true;
}

export function workspaceStorageKeys(
  userId: string, menuId: string, persistKey: string, registry?: LegacyRegistry,
): WorkspaceKeys {
  return {
    current: `platform:workspace:preference:v2:${JSON.stringify([userId, menuId, persistKey])}`,
    legacy: { userId, menuId, persistKey, registry },
  };
}

export function standaloneWorkspaceKeys(key: string): WorkspaceKeys {
  return { current: `${key}:v2` };
}

export function legacyScopeValue(value: string): string {
  try {
    const raw: unknown = JSON.parse(value);
    if (isRecord(raw) && raw.version === 2 && isRecord(raw.layout)
      && (raw.layout.mode === 'fit' || raw.layout.mode === 'stack')) return value;
  } catch {
    // A selected unreadable scope still uses the declared default until its entry is evicted.
  }
  return 'null';
}

export function parseScopeIndex(value: string | null, migrating = false): Map<string, string> {
  const index = new Map<string, string>();
  if (value === null) return index;
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string'
          && typeof entry[1] === 'string' && !index.has(entry[0])) {
          index.set(entry[0], migrating ? legacyScopeValue(entry[1]) : entry[1]);
          if (index.size === RECENT_SCOPE_LIMIT) break;
        }
      }
    }
  } catch {
    // An unreadable index has no valid scopes.
  }
  return index;
}

export function browserStorage(): PanelWorkspaceStorage | undefined {
  try {
    return localStorage;
  } catch {
    // Some environments deny access to the storage object itself.
    return undefined;
  }
}

function readLegacy(storage: PanelWorkspaceStorage, legacy: LegacyWorkspace | undefined, scoped: boolean): string | null {
  if (!legacy || !WORKSPACE_ID.test(legacy.persistKey)) return null;
  // Only the base can also be a standalone workspace's `<key>:v2` record.
  if (!scoped && legacy.persistKey === 'v2') return null;
  const owner = `${legacy.userId}:${legacy.menuId}`;
  const value = storage.getItem(`platform:workspace:v2:${owner}:${legacy.persistKey}${scoped ? ':scopes' : ''}`);
  return value !== null && hasUniqueLegacyOwner(owner, legacy) ? value : null;
}

export function serializePreference(state: WorkspaceState, persistMaximize = false): string {
  const { maximized, ...preference } = state;
  return JSON.stringify(persistMaximize && maximized ? state : preference);
}

export function readRawScopeIndexInfo(
  storage: PanelWorkspaceStorage,
  keys: WorkspaceKeys,
  migrating = false,
): { index: Map<string, string>; fromLegacy: boolean } {
  try {
    // The JSON tuple ends in ], so the suffix cannot equal any platform workspace's base key.
    const current = storage.getItem(`${keys.current}:scopes`);
    if (current !== null) return { index: parseScopeIndex(current), fromLegacy: false };
    const index = parseScopeIndex(readLegacy(storage, keys.legacy, true), migrating);
    return { index, fromLegacy: index.size > 0 };
  } catch {
    return { index: new Map(), fromLegacy: false };
  }
}

export function readRawBase(storage: PanelWorkspaceStorage, keys: WorkspaceKeys): string | null {
  try {
    return storage.getItem(keys.current) ?? readLegacy(storage, keys.legacy, false);
  } catch {
    // An unavailable persisted value falls back to the declared default.
    return null;
  }
}

/** True when a stored v2 preference record still holds layout, intent, or memory entries for any non-primary deleted ID. */
export function storedWorkspaceDeletesPanels(input: unknown, ids: readonly string[], ctx: Ctx): boolean {
  if (!ids.length) return false;
  const saved = parseStoredWorkspace(input, ctx);
  return saved !== null && hasDeletedPanelEntries(saved, ids, ctx.spec.primaryId);
}
