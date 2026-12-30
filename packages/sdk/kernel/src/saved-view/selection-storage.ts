import type { Place } from '../platform/tab-stamp';

/**
 * Where a main screen or a pane keeps its selected view, and the version of its open copy, for when it comes back (06 §21.3): the window's
 * sessionStorage, or this runtime where that refuses.
 */
export const memory = new Map<string, string>();

export function writeSelected(key: string, paneId: string | null, id: string | null) {
  if (paneId === null) {
    // A clear shadows the legacy selection even across a remount. A refused write shadows it in this runtime.
    const value = id ?? '';
    try {
      window.sessionStorage.setItem(key, value);
      memory.delete(key);
    } catch {
      memory.set(key, value);
    }
    return;
  }
  try { if (id === null) window.sessionStorage.removeItem(key); else window.sessionStorage.setItem(key, id); } catch { if (id === null) memory.delete(key); else memory.set(key, id); }
}

/** What was written under the key, '' for a clear, or null where nothing was. Throws where the storage refuses and this runtime keeps nothing. */
export const readKept = (key: string) => memory.get(key) ?? window.sessionStorage.getItem(key);

const MAIN_SELECTED = 'platform:saved-view:main-selected:v2:', OPEN_VERSION = 'platform:saved-view:open-version:v1:';
/** Where the main screen of a menu keeps its selection. `tab`: the live tab, empty in a host without them. */
export const mainSelectionKey = (userId: string, menuId: string, tab: string, place: Place = 'main') =>
  `${MAIN_SELECTED}${JSON.stringify([userId, menuId, ...(place !== 'main' ? [tab, place] : tab ? [tab] : [])])}`;
/** The version `OpenView` sends, kept beside the selection of a main screen for when it comes back. An earlier version of the platform does not read it. */
export const openVersionKey = (selection: string) => `${OPEN_VERSION}${selection}`;
/** The person and live tab a selection, or the version beside it, belongs to; null for any other key, also one of no tab. */
function tabOfKey(key: string): { userId: unknown; tab: unknown; place: Place } | null {
  const selection = key.startsWith(OPEN_VERSION) ? key.slice(OPEN_VERSION.length) : key;
  if (!selection.startsWith(MAIN_SELECTED)) return null;
  try {
    const parts: unknown = JSON.parse(selection.slice(MAIN_SELECTED.length));
    if (!Array.isArray(parts)) return null;
    if (parts.length === 3) return { userId: parts[0], tab: parts[2], place: 'main' };
    return parts.length === 4 && typeof parts[3] === 'string' && parts[3].startsWith('side:')
      ? { userId: parts[0], tab: parts[2], place: parts[3] as Place }
      : null;
  } catch { return null; }
}
/** Drops what these tabs of a person kept: nothing opens them again. The caller names them, since another deployment on this origin keeps its tabs here too. */
export function dropStoredSelections(userId: string, ends: (tab: string, place: Place) => boolean) {
  const isOver = (key: string) => { const of = tabOfKey(key); return of !== null && of.userId === userId && typeof of.tab === 'string' && ends(of.tab, of.place); };
  for (const key of [...memory.keys()].filter(isOver)) memory.delete(key);
  try {
    const { sessionStorage } = window;
    const stored = Array.from({ length: sessionStorage.length }, (_, at) => sessionStorage.key(at) ?? '');
    for (const key of stored.filter(isOver)) sessionStorage.removeItem(key);
  } catch { /* The storage refuses: what it holds goes with the window. */ }
}
export function readOpenVersion(key: string, id: string): number | null {
  let kept = memory.get(key) ?? null;
  try { kept ??= window.sessionStorage.getItem(key); } catch { /* What this runtime keeps is all there is. */ }
  const at = kept?.indexOf(':') ?? -1;
  const version = kept === null || kept.slice(at + 1) !== id ? NaN : Number(kept.slice(0, at));
  return Number.isInteger(version) ? version : null;
}
export const keepOpenVersion = (key: string | null, id: string, version: number) => { if (key !== null) writeSelected(key, null, `${version}:${id}`); };
