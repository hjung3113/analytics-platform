import { readLocalStorage, writeLocalStorage } from '@ap/ui';
import { legacyMenuPreferenceOwner } from '../legacyMenuPreference';

/** A section id and a `persistKey` are static identifiers (same rule as `WORKSPACE_ID`). */
export const INSPECTOR_ID = /^[a-z][a-z0-9._-]{0,63}$/;

export function inspectorStorageKeys(
  userId: string, menuId: string, persistKey: string, registry: Parameters<typeof legacyMenuPreferenceOwner>[2],
) {
  const owner = legacyMenuPreferenceOwner(userId, menuId, registry);
  return {
    current: `platform:inspector-expanded:v2:${JSON.stringify([userId, menuId, persistKey])}`,
    legacy: owner === null ? null : `platform:inspector-expanded:v1:${owner}:${persistKey}`,
  };
}

/** `ids` kept in declaration order, unknown and repeated ids dropped. */
export function normalizeExpanded(ids: readonly unknown[], known: readonly string[]): string[] {
  const wanted = new Set(ids);
  return known.filter(id => wanted.has(id));
}

/** The stored expanded set, or null when nothing usable is stored or storage cannot be read. */
export function readExpanded(keys: ReturnType<typeof inspectorStorageKeys>, known: readonly string[]): string[] | null {
  const decode = (raw: string | null): string[] | null => {
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? normalizeExpanded(parsed, known) : null;
  };
  return readLocalStorage(keys.current, raw => raw === null && keys.legacy !== null
    ? readLocalStorage(keys.legacy, decode, null)
    : decode(raw), null);
}

export function writeExpanded(key: string, ids: readonly string[]): void {
  writeLocalStorage(key, JSON.stringify(ids)); // a refusing storage leaves the preference in memory
}
