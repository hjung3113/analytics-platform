import { useHostPlatformSelectorOptional } from '@ap/kernel/host';
/**
 * Table size (06 §15, node 1217d): 작게 / 보통 / 크게 as a step RELATIVE to the table's context baseline (P10), one per-user setting for
 * every table. Internal module: not exported from `index.ts`.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { readLocalStorage, writeLocalStorage } from '@ap/ui';
import { usePreferenceController, usePreferenceState, type PreferenceController } from '@ap/kernel';

export type TableSize = 'small' | 'normal' | 'large';
export const TABLE_SIZES: readonly TableSize[] = ['small', 'normal', 'large'];

/** The one preference key. Browser: `localStorage[tableSizeLocalKey(userId)]` = `platform:table-size:<userId>` (absent = 보통). Server seam: written with `setTable(TABLE_SIZE_KEY, size)`, i.e. under the hashed `columns:h1_…` key every table preference already uses (no new server key shape). */
export const TABLE_SIZE_KEY = 'platform:table-size';

/** Row height of 보통 in every context today (the `min-h-8` of header and body cells, also the virtualizer's estimate). A context with another baseline changes this one number; the steps below stay relative to it. */
export const BASE_ROW_HEIGHT = 32;
/** Baseline of a table with `rowSize="dense"`: the 작게 step then stops at 24px, the smallest desktop target. */
export const DENSE_ROW_HEIGHT = 28;
type Step = { /** px added to the baseline row height. */ rowDelta: number; /** Scale for default column widths. User-resized widths are preserved. */ widthScale: number };
export const TABLE_SIZE_STEPS: Record<TableSize, Step> = {
  small: { rowDelta: -4, widthScale: 1 },
  normal: { rowDelta: 0, widthScale: 1 },
  large: { rowDelta: 8, widthScale: 15 / 13 },
};

export function parseTableSize(raw: unknown): TableSize | null {
  return raw === 'small' || raw === 'normal' || raw === 'large' ? raw : null;
}

/** The browser record is per account: two people on one browser never see each other's choice. No session (a table outside the platform) = the unscoped key. */
export const tableSizeLocalKey = (userId: string | undefined): string => (userId ? `${TABLE_SIZE_KEY}:${userId}` : TABLE_SIZE_KEY);

// Choices storage refused to keep (blocked site data, quota): they stay here so the control still works for this page. A successful write drops the entry, so storage stays the source of truth.
const memoryOnly = new Map<string, TableSize>();
const localListeners = new Map<string, Set<() => void>>();
const notifyLocal = (key: string) => { for (const listener of localListeners.get(key) ?? []) listener(); };
const readLocal = (key: string): TableSize => memoryOnly.get(key) ?? readLocalStorage(key, raw => parseTableSize(raw) ?? 'normal', 'normal');
function writeLocal(key: string, next: TableSize) {
  if (writeLocalStorage(key, next === 'normal' ? null : next)) memoryOnly.delete(key);
  else memoryOnly.set(key, next);
  notifyLocal(key);
}
function subscribeLocal(key: string, listener: () => void) {
  let set = localListeners.get(key);
  if (!set) localListeners.set(key, set = new Set());
  set.add(listener);
  const onStorage = (event: StorageEvent) => { if (event.key === null || event.key === key) { memoryOnly.delete(key); listener(); } };
  window.addEventListener('storage', onStorage);
  return () => { set.delete(listener); window.removeEventListener('storage', onStorage); };
}

/**
 * The per-user table size, shared by every table on the page (they re-render together). With the Kernel's server preference seam
 * (ADR-0098) it lives on the server and is shown from the server only; without it, in this browser.
 */
export function useTableSize(): [TableSize, (next: TableSize) => void] {
  const controller = usePreferenceController();
  const localKey = tableSizeLocalKey(useHostPlatformSelectorOptional(platform => platform.session.user.id) ?? undefined);
  const subscribe = useCallback((listener: () => void) => subscribeLocal(localKey, listener), [localKey]);
  const local = useSyncExternalStore(subscribe, () => readLocal(localKey), () => 'normal' as TableSize);
  const [derived, setDerived] = useState<{ controller: PreferenceController; key: string | null } | null>(null);
  const [chosen, setChosen] = useState<{ controller: PreferenceController; size: TableSize } | null>(null);
  const watchedKey = derived?.controller === controller ? derived.key : null;
  usePreferenceState(controller, watchedKey === null ? [] : [watchedKey]);
  useEffect(() => {
    if (!controller) return;
    let live = true;
    void controller.tableKey(TABLE_SIZE_KEY).then(key => { if (live) setDerived({ controller, key }); });
    return () => { live = false; };
  }, [controller]);
  if (!controller) return [local, next => writeLocal(localKey, next)];
  const served = derived?.controller === controller && derived.key !== null ? parseTableSize(controller.get(derived.key)) : null;
  return [served ?? (chosen?.controller === controller ? chosen.size : 'normal'), next => { setChosen({ controller, size: next }); controller.setTable(TABLE_SIZE_KEY, next); }];
}
