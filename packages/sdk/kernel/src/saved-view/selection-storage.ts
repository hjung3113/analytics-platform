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

/** The version `OpenView` sends, kept beside the selection of a main screen for when it comes back. An earlier version of the platform does not read it. */
export const openVersionKey = (selection: string) => `platform:saved-view:open-version:v1:${selection}`;
export function readOpenVersion(key: string, id: string): number | null {
  let kept = memory.get(key) ?? null;
  try { kept ??= window.sessionStorage.getItem(key); } catch { /* What this runtime keeps is all there is. */ }
  const at = kept?.indexOf(':') ?? -1;
  const version = kept === null || kept.slice(at + 1) !== id ? NaN : Number(kept.slice(0, at));
  return Number.isInteger(version) ? version : null;
}
export const keepOpenVersion = (key: string | null, id: string, version: number) => { if (key !== null) writeSelected(key, null, `${version}:${id}`); };

/** Every selection and version kept in this window goes: they are of a store that was replaced. */
export function forgetOpenViews() {
  memory.clear();
  try {
    const { sessionStorage } = window;
    const keys = Array.from({ length: sessionStorage.length }, (_, at) => sessionStorage.key(at) ?? '');
    for (const key of keys) if (key.startsWith('platform:saved-view:')) sessionStorage.removeItem(key);
  } catch { /* A storage that refuses keeps nothing. */ }
}
