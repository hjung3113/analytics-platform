import { serializePreference, type PanelWorkspaceStorage, type WorkspaceKeys } from '../storage';
import type { WorkspaceState } from '../types';

/** Writes a raw base record in the exact v2 stored format (no store rules). */
export function writeRawBaseRecord(
  storage: PanelWorkspaceStorage,
  keys: WorkspaceKeys,
  state: WorkspaceState,
  persistMaximize = false,
): void {
  storage.setItem(keys.current, serializePreference(state, persistMaximize));
}

/** Writes a raw scope index array in the exact v2 stored format (no recency, limit, or migration). */
export function writeRawScopeIndex(
  storage: PanelWorkspaceStorage,
  keys: WorkspaceKeys,
  entries: readonly (readonly [string, WorkspaceState | string])[],
): void {
  const encoded = entries.map(([id, value]) => [id, typeof value === 'string' ? value : serializePreference(value)] as const);
  storage.setItem(`${keys.current}:scopes`, JSON.stringify(encoded));
}

/** Reads a raw JSON record directly from storage for test assertions (no legacy fallback or limit). */
export function readRawRecord(
  storage: PanelWorkspaceStorage,
  keys: WorkspaceKeys,
  scope?: string,
): unknown {
  if (scope !== undefined) {
    const rawIndex = storage.getItem(`${keys.current}:scopes`);
    if (rawIndex !== null) {
      try {
        const parsed: unknown = JSON.parse(rawIndex);
        if (Array.isArray(parsed)) {
          const hit = parsed.find((entry): entry is [string, string] =>
            Array.isArray(entry) && entry.length === 2 && entry[0] === scope && typeof entry[1] === 'string');
          if (hit) return JSON.parse(hit[1]) as unknown;
        }
      } catch {
        // Fall through to base record on malformed index.
      }
    }
  }
  const rawBase = storage.getItem(keys.current);
  if (rawBase === null) return null;
  try {
    return JSON.parse(rawBase) as unknown;
  } catch {
    return null;
  }
}
