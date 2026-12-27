import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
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

export type PreferencePatch =
  | {
    kind: 'patch';
    sizing?: Readonly<Record<string, number | null>>;
    visibility?: Readonly<Record<string, boolean | null>>;
    pinning?: { readonly add: readonly string[]; readonly remove: readonly string[] };
    order?: readonly string[];
    groups?: StoredColumnGroups | null;
  }
  | {
    kind: 'reset';
    keepGroups: boolean;
    fallback: Preferences;
  };

export function diffPreferences(before: Preferences, after: Preferences): PreferencePatch | null {
  const sizing: Record<string, number | null> = {};
  let hasSizing = false;
  for (const [id, width] of Object.entries(after.sizing)) {
    if (before.sizing[id] !== width) { sizing[id] = width; hasSizing = true; }
  }
  for (const id of Object.keys(before.sizing)) {
    if (!(id in after.sizing)) { sizing[id] = null; hasSizing = true; }
  }
  const visibility: Record<string, boolean | null> = {};
  let hasVisibility = false;
  for (const [id, visible] of Object.entries(after.visibility)) {
    if (before.visibility[id] !== visible) { visibility[id] = visible; hasVisibility = true; }
  }
  for (const id of Object.keys(before.visibility)) {
    if (!(id in after.visibility)) { visibility[id] = null; hasVisibility = true; }
  }
  const beforeLeft = before.pinning.left ?? [];
  const afterLeft = after.pinning.left ?? [];
  const beforeSet = new Set(beforeLeft);
  const afterSet = new Set(afterLeft);
  const add = afterLeft.filter(id => !beforeSet.has(id));
  const remove = beforeLeft.filter(id => !afterSet.has(id));
  const hasPinning = add.length > 0 || remove.length > 0;
  const hasOrder = before.order.length !== after.order.length || before.order.some((id, i) => id !== after.order[i]);
  const hasGroups = JSON.stringify(before.groups ?? null) !== JSON.stringify(after.groups ?? null);
  if (!hasSizing && !hasVisibility && !hasPinning && !hasOrder && !hasGroups) return null;
  return {
    kind: 'patch',
    ...(hasSizing && { sizing }),
    ...(hasVisibility && { visibility }),
    ...(hasPinning && { pinning: { add, remove } }),
    ...(hasOrder && { order: [...after.order] }),
    ...(hasGroups && { groups: after.groups ?? null }),
  };
}

export function applyEdit(value: Preferences, patch: PreferencePatch): Preferences {
  if (patch.kind === 'reset') {
    return patch.keepGroups && value.groups !== undefined
      ? { ...patch.fallback, groups: value.groups }
      : { ...patch.fallback };
  }
  let sizing = value.sizing;
  if (patch.sizing) {
    sizing = { ...value.sizing };
    for (const [id, width] of Object.entries(patch.sizing)) {
      if (width === null) delete sizing[id];
      else sizing[id] = width;
    }
  }
  let visibility = value.visibility;
  if (patch.visibility) {
    visibility = { ...value.visibility };
    for (const [id, visible] of Object.entries(patch.visibility)) {
      if (visible === null) delete visibility[id];
      else visibility[id] = visible;
    }
  }
  let pinning = value.pinning;
  if (patch.pinning) {
    const removeSet = new Set(patch.pinning.remove);
    const kept = (value.pinning.left ?? []).filter(id => !removeSet.has(id));
    const keptSet = new Set(kept);
    const added = patch.pinning.add.filter(id => !keptSet.has(id));
    pinning = { left: [...kept, ...added], right: [] };
  }
  const order = patch.order ? [...patch.order] : value.order;
  const groups = 'groups' in patch ? (patch.groups ?? undefined) : value.groups;
  return {
    sizing,
    visibility,
    pinning,
    order,
    ...(groups !== undefined && { groups }),
  };
}

/** What a gesture does: a new value from the one on the screen, or a reset. */
type PreferenceEdit = ((previous: Preferences) => Preferences) | Extract<PreferencePatch, { kind: 'reset' }>;

function applyEdits(value: Preferences, patches: readonly PreferencePatch[]): Preferences {
  return patches.reduce(applyEdit, value);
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
  /** Patches made before the first server read arrived, replayed in order onto the stored value when it hydrates (C3). */
  preReadPatches?: readonly PreferencePatch[];
  /** The user's last change or reset of the column groups in this slot, a new object each time; gone with the slot (#4592). */
  groupsEdit?: object;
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
  if (slot.baseline === null && slot.preReadPatches?.length) {
    const { preReadPatches, ...rest } = slot;
    return { ...rest, baseline, value: applyEdits(sanitized, preReadPatches) };
  }
  return { ...slot, baseline };
}

/**
 * The edit runs once, on the value the person sees. Before the first server read it is kept as a patch, which gives the same
 * result when applied to a stored value that already holds it.
 */
export function editSlot(slot: PreferenceSlot, edit: PreferenceEdit, editsGroups = false): PreferenceSlot {
  const next = typeof edit === 'function' ? edit(slot.value) : applyEdit(slot.value, edit);
  if (next === slot.value) return slot;
  const edited = { ...slot, touched: true, value: next, ...(editsGroups && { groupsEdit: {} }) };
  if (slot.owner.controller === null || slot.baseline !== null) return edited;
  const patch = typeof edit === 'function' ? diffPreferences(slot.value, next) : edit;
  if (patch === null) return slot;
  return { ...edited, value: applyEdit(slot.value, patch), preReadPatches: [...(slot.preReadPatches ?? []), patch] };
}

type ColumnStore = {
  readonly owner: SlotOwner;
  snapshot: () => PreferenceSlot;
  subscribe: (listener: () => void) => () => void;
  edit: (edit: PreferenceEdit, mode: 'now' | 'later', editsGroups?: boolean) => void;
  /** The defaults the table declares now; stored settings without pins take theirs from here. */
  declare: (fallback: Preferences) => void;
  arrive: (stored: JsonValue | undefined) => void;
  flush: () => void;
  flushNow: () => void;
};

/**
 * One store per owner (controller, localKey, preview) holds the current slot, pending write and timer.
 * Handlers close over the store rather than a rendered value, so old-render drags always apply to the
 * latest value of their own owner.
 */
function createColumnStore(
  owner: SlotOwner,
  writeKey: string,
  initialValue: Preferences,
  declared: Preferences,
): ColumnStore {
  let slot = openSlot(owner, initialValue);
  let pending: 'now' | 'later' | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let fallback = declared;
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const flush = () => {
    const next = pending;
    pending = null;
    clearTimer();
    if (!next) return;
    const { value, preReadPatches } = slot;
    if (owner.controller) {
      if (preReadPatches && owner.controller.updateTable) {
        owner.controller.updateTable(writeKey, current =>
          applyEdits(sanitize(current as Parameters<typeof sanitize>[0] ?? null, fallback), preReadPatches) as unknown as JsonValue);
      } else {
        owner.controller.setTable(writeKey, value as unknown as JsonValue);
      }
    } else {
      writeLocalStorage(writeKey, JSON.stringify(value));
    }
  };

  return {
    owner,
    snapshot: () => slot,
    subscribe: listener => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    edit: (edit, mode, editsGroups = false) => {
      if (owner.preview) return;
      const next = editSlot(slot, edit, editsGroups);
      if (next === slot) return;
      slot = next;
      pending = mode;
      clearTimer();
      // `now` is sent after the commit (`flushNow`); its timer serves a handler whose component no longer renders.
      timer = setTimeout(flush, mode === 'later' ? 300 : 0);
      notify();
    },
    declare: next => { fallback = next; },
    arrive: stored => {
      const adopted = adoptStored(slot, stored, fallback);
      if (adopted === slot) return;
      slot = adopted;
      notify();
    },
    flush,
    flushNow: () => {
      if (pending === 'now') flush();
    },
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
  const makeStore = () => createColumnStore(
    { controller, localKey, preview },
    controller ? preferenceKey : localKey,
    controller ? fallback : readPreferences(localKey, preview ? undefined : preferenceKey, fallback),
    fallback,
  );
  const [store, setStore] = useState(makeStore);
  const [tableKey, setTableKey] = useState<{ controller: PreferenceController; rawKey: string; hash: string | null } | null>(null);
  const watchedKey = tableKey?.controller === controller && tableKey?.rawKey === preferenceKey ? tableKey.hash : null;
  const controllerState = usePreferenceState(controller, watchedKey === null ? [] : [watchedKey]);
  // The controller, local key and preview flag own the store. The raw key identifies the server hash record.
  const ownerMismatch =
    store.owner.controller !== controller ||
    store.owner.localKey !== localKey ||
    store.owner.preview !== preview;
  if (ownerMismatch) setStore(makeStore());
  const snapshot = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const storedReady = !ownerMismatch && controller !== null && controllerState.status === 'ready' && watchedKey !== null;
  const storedValue = storedReady ? controller.get(watchedKey) : undefined;
  const shownSlot = storedReady ? adoptStored(snapshot, storedValue, fallback) : snapshot;
  const preferences = shownSlot.value;

  // The hash is computed outside render; WebCrypto answers asynchronously.
  useEffect(() => {
    if (!controller) return;
    let live = true;
    void controller.tableKey(preferenceKey).then(hash => {
      if (live) setTableKey({ controller, rawKey: preferenceKey, hash });
    });
    return () => { live = false; };
  }, [controller, preferenceKey]);

  // Render only shows the adopted value; the store takes it at the commit, so a dropped render changes nothing.
  useLayoutEffect(() => {
    store.declare(fallback);
    if (storedReady) store.arrive(storedValue);
  }, [store, storedReady, storedValue, fallback]);

  // Writes follow user changes only (#823): nothing on mount; a column width drag reports every move and is written
  // 300 ms after its last change, or on pagehide/unmount; visibility, pin and reset are written at once. Memory-only when storage refuses.
  useEffect(() => {
    store.flushNow();
  }, [store, snapshot]);

  useEffect(() => {
    const onPageHide = () => store.flush();
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      store.flush();
    };
  }, [store]);

  // A saved-view intent stays in the slot until both the controller read and this table's hash/baseline are ready.
  const groupsReady = !controller || (controllerState.status === 'ready' && shownSlot.baseline !== null);

  const handlers = useMemo(() => {
    const onColumnSizingChange: OnChangeFn<ColumnSizingState> = u => store.edit(pr => ({ ...pr, sizing: typeof u === 'function' ? u(pr.sizing) : u }), 'later');
    const onColumnVisibilityChange: OnChangeFn<VisibilityState> = u => store.edit(pr => ({ ...pr, visibility: typeof u === 'function' ? u(pr.visibility) : u }), 'now');
    // Only the user's left pins are stored: the merged state carries the derived right pin of `_action`.
    const onColumnPinningChange = (actionPinned: boolean): OnChangeFn<ColumnPinningState> => u => store.edit(pr => {
      const next = typeof u === 'function' ? u({ left: pr.pinning.left ?? [], right: actionPinned ? ['_action'] : [] }) : u;
      return { ...pr, pinning: { left: uniqueLeftPins((next.left ?? []).filter(id => id !== '_action')), right: [] } };
    }, 'now');
    const onColumnOrderChange = (order: string[]) => store.edit(pr => ({ ...pr, order }), 'now');
    /** Membership and its gathered order are one intent; width uses the same delayed write as column widths. */
    const onColumnGroupsChange = (update: (previous: Preferences) => { groups: StoredColumnGroups; order?: string[] } | null, mode: 'now' | 'later') => {
      store.edit(pr => {
        const next = update(pr);
        return next === null ? pr : { ...pr, ...next };
      }, mode, true);
    };
    /** Visibility, width, pin and order back to the column defaults; sort, page and selection stay. When `keepGroups` is true (open view), personal groups are kept. */
    const resetPreferences = (options?: { keepGroups?: boolean }) => {
      const keepGroups = options?.keepGroups ?? false;
      store.edit({ kind: 'reset', keepGroups, fallback }, 'now', !keepGroups);
    };
    return { onColumnSizingChange, onColumnVisibilityChange, onColumnPinningChange, onColumnOrderChange, onColumnGroupsChange, resetPreferences };
  }, [store, fallback]);

  return useMemo(() => ({
    preferences,
    groupsReady,
    groupsEdit: shownSlot.groupsEdit,
    ...handlers,
  }), [preferences, groupsReady, shownSlot.groupsEdit, handlers]);
}
