import { parseScopeIndex, type PanelWorkspaceStorage, type WorkspaceKeys } from '../storage';

export type BackedRecord = Readonly<{ raw: string | null; input: unknown }>;

/**
 * Reads a stored record from the backing storage only, for "was written" and reload checks.
 * It never consults the store: no held handle, no pending overlay, no refused-write memory, no clock.
 * A scope missing from the index falls back to the base record, as the stored format does.
 */
export function readBackedRecord(
  storage: PanelWorkspaceStorage | undefined,
  keys: WorkspaceKeys,
  scope: string | null = null,
): BackedRecord {
  let raw: string | null = null;
  if (storage !== undefined) {
    if (scope !== null) {
      raw = parseScopeIndex(storage.getItem(`${keys.current}:scopes`)).get(scope) ?? null;
    }
    raw ??= storage.getItem(keys.current);
  }
  // Unreadable bytes read as absent, as they do for a reload through the store reader.
  let input: unknown = null;
  if (raw !== null) {
    try {
      input = JSON.parse(raw) as unknown;
    } catch {
      input = null;
    }
  }
  return { raw, input };
}
