import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ColumnPinningState, ColumnSizingState, OnChangeFn, VisibilityState } from '@tanstack/react-table';
import { writeLocalStorage } from '@ap/ui';
import type { JsonValue } from '@ap/contracts';
import { usePreferenceController, usePreferenceState, type PreferenceController } from '@ap/kernel';
import { useHostPlatformSelectorOptional } from '@ap/kernel/host';

import { browserPreferenceKey, readBrowserPreference } from '../preferences/browserPreference';
import { usePanelPreview } from '../workspace/panelPreview';
import { sanitizeColumnGroups, type StoredColumnGroups } from './columnGroups';

export type Preferences = { sizing: ColumnSizingState; visibility: VisibilityState; pinning: ColumnPinningState; /** Column ids in display order; `[]` = declaration order (#556a). */ order: string[]; groups?: StoredColumnGroups };
const defaults: Preferences = { sizing: {}, visibility: {}, pinning: { left: [], right: [] }, order: [] };
const noInitialPins: readonly string[] = [];
function uniqueLeftPins(ids: readonly unknown[]): string[] {
  return [...new Set(ids.filter((id): id is string => typeof id === 'string'))];
}
function sanitize(p: { sizing?: object; visibility?: object; pinning?: { left?: unknown }; order?: unknown; groups?: unknown } | null, fallback = defaults): Preferences {
  if (!p || typeof p !== 'object') return fallback;
  const groups = sanitizeColumnGroups(p.groups);
  return {
    sizing: Object.fromEntries(Object.entries(p.sizing || {}).filter(([, v]) => typeof v === 'number' && v >= 60 && v <= 600)) as ColumnSizingState,
    visibility: Object.fromEntries(Object.entries(p.visibility || {}).filter(([, v]) => typeof v === 'boolean')) as VisibilityState,
    pinning: Array.isArray(p.pinning?.left)
      ? { left: uniqueLeftPins(p.pinning.left), right: [] }
      : fallback.pinning,
    order: Array.isArray(p.order) ? p.order.filter((v: unknown): v is string => typeof v === 'string') : [],
    ...(groups !== undefined && { groups }),
  };
}
function readPreferences(key: string, legacyKey: string | undefined, fallback: Preferences): Preferences {
  return readBrowserPreference(key, { ...(legacyKey !== undefined && { legacyKey }), decode: raw => {
    const value: unknown = JSON.parse(raw);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? sanitize(value, fallback) : null;
  }, fallback });
}

type SlotOwner = {
  controller: PreferenceController | null;
  localKey: string;
  preview?: boolean;
};

type PreferenceSlot = {
  owner: SlotOwner;
  baseline: string | null;
  touched: boolean;
  /** Edits made before the first server read arrived, replayed in order onto the stored value when it hydrates (C3). */
  preReadEdits?: readonly ((previous: Preferences) => Preferences)[];
  /** The user's last change or reset of the column groups in this slot, a new object each time; gone with the slot (#4592). */
  groupsEdit?: object;
  /** True once a group edit, apply, or reset replaced groups in this slot; keeps pre-read server groups from reappearing. */
  groupsTouched?: boolean;
  value: Preferences;
};

export function openSlot(owner: SlotOwner, value: Preferences): PreferenceSlot {
  return { owner, baseline: null, touched: false, value };
}

export function adoptStored(slot: PreferenceSlot, stored: JsonValue | undefined, fallback: Preferences): PreferenceSlot {
  const baseline = JSON.stringify(stored ?? null);
  if (slot.baseline === baseline) return slot;
  const sanitized = sanitize(stored as Parameters<typeof sanitize>[0] ?? null, fallback);
  if (!slot.touched) return { ...slot, baseline, value: sanitized };
  if (slot.baseline === null && slot.preReadEdits?.length) {
    const { preReadEdits, ...rest } = slot;
    const value = preReadEdits.reduce((acc, edit) => edit(acc), sanitized);
    return { ...rest, baseline, value };
  }
  return { ...slot, baseline };
}

export function editSlot(slot: PreferenceSlot, update: (previous: Preferences) => Preferences, editsGroups = false, preserveGroups = !editsGroups): PreferenceSlot {
  const value = update(slot.value);
  if (value === slot.value) return slot;
  const preReadEdits = slot.owner.controller !== null && slot.baseline === null
    ? [...(slot.preReadEdits ?? []), update]
    : slot.preReadEdits;
  return {
    ...slot,
    touched: true,
    value,
    ...(preReadEdits && { preReadEdits }),
    ...(editsGroups && { groupsEdit: {} }),
    ...(!preserveGroups && { groupsTouched: true }),
  };
}

/**
 * Column visibility, width and left-pin preferences per `preferenceKey` (§15, ADR-0024): in the browser, or — when the Kernel
 * carries the server preference seam (ADR-0098) — on the server under a hashed table key, shown from the server only.
 */
export function useColumnPreferences(preferenceKey: string, initialLeft: readonly string[] = noInitialPins) {
  const preview = usePanelPreview();
  const fallback = useMemo(() => initialLeft.length ? { ...defaults, pinning: { left: uniqueLeftPins(initialLeft), right: [] } } : defaults, [initialLeft]);
  const localKey = browserPreferenceKey('columns', useHostPlatformSelectorOptional(platform => platform.session.user.id) ?? undefined, preferenceKey);
  const controller = usePreferenceController();
  const readSlot = () => openSlot(
    { controller, localKey, preview },
    controller ? fallback : readPreferences(localKey, preview ? undefined : preferenceKey, fallback),
  );
  // Render and edits replace the slot, and the hash effect replaces the hash record. Neither uses functional updates.
  const [slot, setSlot] = useState(readSlot);
  const [tableKey, setTableKey] = useState<{ controller: PreferenceController; rawKey: string; hash: string | null } | null>(null);
  const watchedKey = tableKey?.controller === controller && tableKey?.rawKey === preferenceKey ? tableKey.hash : null;
  const controllerState = usePreferenceState(controller, watchedKey === null ? [] : [watchedKey]);
  // The controller and local key own the slot. The raw key identifies the server hash record.
  if (slot.owner.controller !== controller || slot.owner.localKey !== localKey || slot.owner.preview !== preview) {
    setSlot(readSlot());
  } else if (controller && controllerState.status === 'ready' && tableKey?.controller === controller && tableKey.rawKey === preferenceKey && tableKey.hash !== null) {
    const adopted = adoptStored(slot, controller.get(tableKey.hash), fallback);
    if (adopted !== slot) setSlot(adopted);
  }
  const preferences = slot.value;
  // The hash is computed outside render; WebCrypto answers asynchronously.
  useEffect(() => {
    if (!controller) return;
    let live = true;
    void controller.tableKey(preferenceKey).then(hash => {
      if (live) setTableKey({ controller, rawKey: preferenceKey, hash });
    });
    return () => { live = false; };
  }, [controller, preferenceKey]);
  // Writes follow user changes only (#823): nothing on mount; a column width drag reports every move and is written
  // 300 ms after its last change, or on pagehide/unmount; visibility, pin and reset are written at once. Memory-only when storage refuses.
  // The pending write remembers the controller (account generation) it was made under; a later generation never receives it.
  const pending = useRef<{
    key: string;
    value: Preferences;
    controller: PreferenceController | null;
    mode: 'now' | 'later';
    fromBaseline: string | null;
    slot: PreferenceSlot;
    merge?: (current: JsonValue | undefined) => JsonValue;
  } | null>(null);
  const flush = useCallback(() => {
    const next = pending.current;
    pending.current = null;
    if (!next) return;
    if (next.controller) {
      if (next.merge && next.controller.updateTable) next.controller.updateTable(next.key, next.merge);
      else next.controller.setTable(next.key, next.value as unknown as JsonValue);
    } else writeLocalStorage(next.key, JSON.stringify(next.value));
  }, []);
  useEffect(() => {
    const intent = pending.current;
    if (!intent) return;
    // Flush the captured original intent at a boundary; reset state never becomes a new owner's write.
    if (intent.key !== (controller ? preferenceKey : localKey) || intent.controller !== controller || intent.mode === 'now') {
      flush();
      return;
    }
    const timer = setTimeout(flush, 300);
    return () => clearTimeout(timer);
  }, [preferences, preferenceKey, localKey, controller, flush]);
  useEffect(() => {
    window.addEventListener('pagehide', flush);
    return () => { window.removeEventListener('pagehide', flush); flush(); };
  }, [flush]);
  // A saved-view intent stays in the slot until both the controller read and this table's hash/baseline are ready.
  const groupsReady = !controller || (controllerState.status === 'ready' && slot.baseline !== null);
  return useMemo(() => {
    // Capture owner and value together in the event, before a batched identity change can reset state.
    const updatePreferences = (update: (previous: Preferences) => Preferences, mode: 'now' | 'later', editsGroups = false, preserveGroups = !editsGroups) => {
      if (preview) return;
      const key = controller ? preferenceKey : localKey;
      const previous = pending.current;
      const sameOwner = previous?.key === key && previous.controller === controller;
      if (previous && !sameOwner) flush();
      // A still-pending pre-read write must not bring back the partial value once the first stored value has arrived (C3).
      const chainPrevious = sameOwner && previous.fromBaseline === slot.baseline;
      const base = chainPrevious ? previous.slot : slot;
      const edited = editSlot(base, update, editsGroups, preserveGroups);
      if (edited === base) return;
      const prevMerge = chainPrevious ? previous.merge : undefined;
      const shouldMerge = controller !== null && (!groupsReady || prevMerge !== undefined);
      const merge = shouldMerge
        ? (current: JsonValue | undefined): JsonValue => {
          const basePrefs = prevMerge
            ? (prevMerge(current) as unknown as Preferences)
            : sanitize(current as Parameters<typeof sanitize>[0] ?? null, fallback);
          return update(basePrefs) as unknown as JsonValue;
        }
        : undefined;
      pending.current = { key, value: edited.value, controller, mode, fromBaseline: slot.baseline, slot: edited, ...(merge && { merge }) };
      setSlot(edited);
    };
    const onColumnSizingChange: OnChangeFn<ColumnSizingState> = u => updatePreferences(pr => ({ ...pr, sizing: typeof u === 'function' ? u(pr.sizing) : u }), 'later');
    const onColumnVisibilityChange: OnChangeFn<VisibilityState> = u => updatePreferences(pr => ({ ...pr, visibility: typeof u === 'function' ? u(pr.visibility) : u }), 'now');
    // Only the user's left pins are stored: the merged state carries the derived right pin of `_action`.
    const onColumnPinningChange = (actionPinned: boolean): OnChangeFn<ColumnPinningState> => u => updatePreferences(pr => {
      const next = typeof u === 'function' ? u({ left: pr.pinning.left ?? [], right: actionPinned ? ['_action'] : [] }) : u;
      return { ...pr, pinning: { left: uniqueLeftPins((next.left ?? []).filter(id => id !== '_action')), right: [] } };
    }, 'now');
    const onColumnOrderChange = (order: string[]) => updatePreferences(pr => ({ ...pr, order }), 'now');
    /** Membership and its gathered order are one intent; width uses the same delayed write as column widths. */
    const onColumnGroupsChange = (update: (previous: Preferences) => { groups: StoredColumnGroups; order?: string[] } | null, mode: 'now' | 'later') => {
      let computed: { groups: StoredColumnGroups; order?: string[] } | null | undefined;
      updatePreferences(pr => {
        if (computed === undefined) computed = update(pr);
        return computed === null ? pr : { ...pr, ...computed };
      }, mode, true);
    };
    /** Visibility, width, pin and order back to the column defaults; sort, page and selection stay. When `keepGroups` is true (open view), personal groups are kept. */
    const resetPreferences = (options?: { keepGroups?: boolean }) =>
      options?.keepGroups
        ? updatePreferences(pr => (pr.groups === undefined ? { ...fallback } : { ...fallback, groups: pr.groups }), 'now', false, true)
        : updatePreferences(() => ({ ...fallback }), 'now', true);
    return { preferences, groupsReady, groupsEdit: slot.groupsEdit, onColumnSizingChange, onColumnVisibilityChange, onColumnPinningChange, onColumnOrderChange, onColumnGroupsChange, resetPreferences };
  }, [controller, fallback, flush, groupsReady, localKey, preferenceKey, preferences, preview, slot]);
}
