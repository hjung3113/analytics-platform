import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { ColumnPinningState, ColumnSizingState, OnChangeFn, VisibilityState } from '@tanstack/react-table';
import { readLocalStorage, writeLocalStorage } from '@ap/ui';
import { isStoredColumnGroups, type JsonValue, type StoredColumnGroupItem } from '@ap/contracts';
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
type GroupFields = Partial<Pick<StoredColumnGroupItem, 'label' | 'members' | 'width'>>;
type GroupChanges = {
  basis: string;
  removed: string[];
  added: StoredColumnGroupItem[];
  changed: { item: StoredColumnGroupItem; fields: GroupFields }[];
};

function diffGroups(before: StoredColumnGroups, after: StoredColumnGroups): GroupChanges {
  const previous = new Map(before.items.map(item => [item.id, item]));
  const ids = new Set(after.items.map(item => item.id));
  const removed = before.items.filter(item => !ids.has(item.id)).map(item => item.id);
  const added: StoredColumnGroupItem[] = [];
  const changed: GroupChanges['changed'] = [];
  for (const item of after.items) {
    const old = previous.get(item.id);
    if (!old) { added.push(item); continue; }
    const fields: GroupFields = {};
    if (old.label !== item.label) Object.assign(fields, { label: item.label });
    if (old.width !== item.width) Object.assign(fields, { width: item.width });
    if (JSON.stringify(old.members) !== JSON.stringify(item.members)) fields.members = item.members;
    if (Object.keys(fields).length) changed.push({ item, fields });
  }
  return { basis: before.basis, removed, added, changed };
}

function mergeGroups(current: StoredColumnGroups | undefined, fallback: StoredColumnGroups, change: GroupChanges): StoredColumnGroups {
  if (current?.basis !== change.basis) return fallback;
  const items = new Map(current.items.map(item => [item.id, item]));
  for (const id of change.removed) items.delete(id);
  const owners = new Map<string, string>();
  for (const { item, fields } of change.changed) {
    const { id } = item;
    const old = items.get(id);
    if (old) {
      const { label, width, members } = { ...old, ...fields };
      items.set(id, { id, members, ...(label !== undefined && { label }), ...(width !== undefined && { width }) });
    } else if (fields.members) {
      // An earlier edit can empty this group on replay. Restore it in its post-gesture position.
      const index = fallback.items.indexOf(item);
      const next = fallback.items.slice(index + 1).find(item => items.has(item.id));
      const tail = next ? [...items.values()].slice([...items.keys()].indexOf(next.id)) : [];
      for (const item of tail) items.delete(item.id);
      items.set(id, item);
      for (const item of tail) items.set(item.id, item);
    } else continue;
    for (const member of fields.members ?? []) owners.set(member, id);
  }
  for (const item of change.added) {
    items.set(item.id, item);
    for (const member of item.members) owners.set(member, item.id);
  }
  const result = { basis: current.basis, items: [...items.values()].flatMap(item => {
    const members = item.members.filter(member => (owners.get(member) ?? item.id) === item.id);
    if (members.length === item.members.length) return [item];
    return members.length ? [{ ...item, members }] : [];
  }) };
  return isStoredColumnGroups(result) ? result : fallback;
}

type PinChanges = {
  readonly add: readonly string[];
  readonly remove: readonly string[];
  readonly after: readonly string[];
  readonly reordered: boolean;
};

function mergePins(current: readonly string[], { add, remove, after, reordered }: PinChanges): string[] {
  const removed = new Set(remove);
  const added = new Set(add);
  const left = current.filter(id => !removed.has(id));
  let preceding = -1;
  for (const [index, id] of after.entries()) {
    const existing = left.indexOf(id);
    if (existing >= 0) {
      preceding = existing;
    } else if (added.has(id)) {
      if (preceding >= 0) {
        preceding++;
      } else {
        const following = after.slice(index + 1).find(pin => left.includes(pin));
        preceding = following === undefined ? left.length : left.indexOf(following);
      }
      left.splice(preceding, 0, id);
    }
  }
  if (!reordered) return left;
  // Keep concurrent pins in their slots while redistributing the pins from the gesture.
  const known = new Set(after);
  const ordered = after.filter(id => left.includes(id)).values();
  return left.map(id => known.has(id) ? ordered.next().value ?? id : id);
}

export type PreferencePatch =
  | {
    kind: 'patch';
    sizing?: Readonly<Record<string, number | null>>;
    visibility?: Readonly<Record<string, boolean | null>>;
    pinning?: PinChanges;
    order?: readonly string[];
    groups?: StoredColumnGroups | null;
    groupChanges?: GroupChanges;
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
  const retainedBefore = beforeLeft.filter(id => afterSet.has(id));
  const retainedAfter = afterLeft.filter(id => beforeSet.has(id));
  const reordered = retainedBefore.some((id, index) => id !== retainedAfter[index]);
  const hasPinning = add.length > 0 || remove.length > 0 || reordered;
  const hasOrder = before.order.length !== after.order.length || before.order.some((id, i) => id !== after.order[i]);
  const hasGroups = JSON.stringify(before.groups ?? null) !== JSON.stringify(after.groups ?? null);
  if (!hasSizing && !hasVisibility && !hasPinning && !hasOrder && !hasGroups) return null;
  return {
    kind: 'patch',
    ...(hasSizing && { sizing }),
    ...(hasVisibility && { visibility }),
    ...(hasPinning && { pinning: { add, remove, after: [...afterLeft], reordered } }),
    ...(hasOrder && { order: [...after.order] }),
    ...(hasGroups && { groups: after.groups ?? null }),
    ...(hasGroups && before.groups && after.groups && before.groups.basis === after.groups.basis &&
      { groupChanges: diffGroups(before.groups, after.groups) }),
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
  const pinning = patch.pinning
    ? { left: mergePins(value.pinning.left ?? [], patch.pinning), right: [] }
    : value.pinning;
  const order = patch.order ? [...patch.order] : value.order;
  const groups = patch.groupChanges && patch.groups
    ? mergeGroups(value.groups, patch.groups, patch.groupChanges)
    : 'groups' in patch ? (patch.groups ?? undefined) : value.groups;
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
  rawKey?: string;
  preview?: boolean;
};

type PreferenceSlot = {
  owner: SlotOwner;
  baseline: string | null;
  touched: boolean;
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
  return { ...slot, baseline };
}

export function editSlot(slot: PreferenceSlot, edit: (previous: Preferences) => Preferences): PreferenceSlot {
  const next = edit(slot.value);
  return next === slot.value ? slot : { ...slot, touched: true, value: next };
}

function readBrowserSlot(owner: SlotOwner, key: string, fallback: Preferences) {
  const slot = openSlot(owner, fallback);
  const decode = (raw: string) => {
    const value: JsonValue = JSON.parse(raw);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? adoptStored(slot, value, fallback) : null;
  };
  let migrated: Preferences | undefined;
  let persisted = false;
  const browser = readBrowserPreference(key, {
    ...(owner.preview ? {} : { legacyKey: owner.rawKey }),
    decode,
    decodeLegacy: raw => {
      const legacy = decode(raw);
      migrated = legacy?.value;
      return legacy;
    },
    fallback: slot,
    migrate: legacy => {
      persisted = writeLocalStorage(key, JSON.stringify(legacy.value));
      return persisted;
    },
  });
  return { browser, migrationBase: persisted ? undefined : migrated };
}

type HandedBatch = { patches: readonly PreferencePatch[]; legacy?: boolean };
type ColumnSnapshot = {
  unsent: readonly PreferencePatch[];
  handed: readonly HandedBatch[];
  receiptKey: string | null;
  groupsEdit?: object;
  browser?: PreferenceSlot;
};

function fromStored(value: JsonValue | undefined, fallback: Preferences): Preferences {
  return sanitize(value as Parameters<typeof sanitize>[0] ?? null, fallback);
}

function shownValue(snapshot: ColumnSnapshot, base: Preferences): Preferences {
  return snapshot.browser?.value ?? applyEdits(
    applyEdits(base, snapshot.handed.flatMap(batch => batch.patches)), snapshot.unsent,
  );
}

function equalPreferences(a: Preferences, b: Preferences): boolean {
  if (a === b) return true;
  return Object.keys(a.sizing).length === Object.keys(b.sizing).length &&
    Object.entries(a.sizing).every(([id, width]) => b.sizing[id] === width) &&
    Object.keys(a.visibility).length === Object.keys(b.visibility).length &&
    Object.entries(a.visibility).every(([id, visible]) => b.visibility[id] === visible) &&
    JSON.stringify(a.pinning) === JSON.stringify(b.pinning) &&
    JSON.stringify(a.order) === JSON.stringify(b.order) &&
    JSON.stringify(a.groups) === JSON.stringify(b.groups);
}

/** A server owner retains only patches that its controller has yet to acknowledge. */
function createColumnStore(owner: SlotOwner, writeKey: string, declared: Preferences) {
  const controller = owner.controller;
  const initialBrowser = controller ? undefined : readBrowserSlot(owner, writeKey, declared);
  let migrationBase = initialBrowser?.migrationBase;
  let snapshot: ColumnSnapshot = {
    unsent: [], handed: [], receiptKey: null,
    ...(initialBrowser && { browser: initialBrowser.browser }),
  };
  let pending: 'now' | 'later' | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let fallback = declared;
  let watchedKey: string | null = null;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const base = () => fromStored(controller && watchedKey !== null ? controller.get(watchedKey) : undefined, fallback);
  const clearTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  const flush = () => {
    if (!pending) return;
    pending = null;
    clearTimer();
    const patches = snapshot.unsent;
    if (!controller) {
      const stored = readLocalStorage(writeKey, raw => {
        if (raw === null) return migrationBase ?? fallback;
        try { return sanitize(JSON.parse(raw), fallback); } catch { return fallback; }
      }, null);
      if (stored && writeLocalStorage(writeKey, JSON.stringify(applyEdits(stored, patches)))) {
        migrationBase = undefined;
        snapshot = { ...snapshot, unsent: [] };
        notify();
      }
      return;
    }

    const batch: HandedBatch = { patches };
    const apply = (current: JsonValue | undefined) =>
      applyEdits(fromStored(current, fallback), patches) as unknown as JsonValue;
    const acknowledge = (key: string) => {
      watchedKey = key;
      snapshot = { ...snapshot, receiptKey: key, handed: snapshot.handed.filter(entry => entry !== batch) };
      notify();
    };
    if (controller.updateTable) {
      snapshot = { ...snapshot, unsent: [], handed: [...snapshot.handed, batch] };
      const receipt = controller.updateTable(writeKey, apply);
      if (receipt) void receipt.then(acknowledge);
      else batch.legacy = true;
    } else {
      const value = shownValue(snapshot, base());
      batch.legacy = true;
      snapshot = { ...snapshot, unsent: [], handed: [...snapshot.handed, batch] };
      controller.setTable(writeKey, value as unknown as JsonValue);
    }
    notify();
  };

  return {
    owner,
    snapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    edit: (edit: PreferenceEdit, mode: 'now' | 'later', editsGroups = false) => {
      if (owner.preview) return;
      const previous = shownValue(snapshot, base());
      const next = typeof edit === 'function' ? edit(previous) : applyEdit(previous, edit);
      const patch = typeof edit === 'function' ? diffPreferences(previous, next) : edit;
      if (!patch) return;
      snapshot = {
        ...snapshot,
        unsent: [...snapshot.unsent, patch],
        ...(snapshot.browser && { browser: editSlot(snapshot.browser, () => next) }),
        ...(editsGroups && { groupsEdit: {} }),
      };
      pending = mode;
      clearTimer();
      // `now` sends after commit. The timer also serves handlers whose component no longer renders.
      timer = setTimeout(flush, mode === 'later' ? 300 : 0);
      notify();
    },
    declare: (next: Preferences, key: string | null) => {
      fallback = next;
      watchedKey = snapshot.receiptKey ?? key;
      if (!controller || watchedKey === null || !snapshot.handed.some(entry => entry.legacy)) return;
      const stored = base();
      const handed = snapshot.handed.filter(entry =>
        !entry.legacy || !equalPreferences(stored, applyEdits(stored, entry.patches)));
      if (handed.length === snapshot.handed.length) return;
      snapshot = { ...snapshot, handed };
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
 * carries the server preference seam (ADR-0098) — on the server under a hashed table key.
 */
export function useColumnPreferences(preferenceKey: string, initialLeft: readonly string[] = noInitialPins) {
  const preview = usePanelPreview();
  const fallback = useMemo(() => initialLeft.length ? { ...defaults, pinning: { left: uniqueLeftPins(initialLeft), right: [] } } : defaults, [initialLeft]);
  const localKey = browserPreferenceKey('columns', useHostPlatformSelectorOptional(platform => platform.session.user.id) ?? undefined, preferenceKey);
  const controller = usePreferenceController();
  const makeStore = () => createColumnStore({ controller, localKey, preview, rawKey: preferenceKey }, controller ? preferenceKey : localKey, fallback);
  const [store, setStore] = useState(makeStore);
  const [tableKey, setTableKey] = useState<{ controller: PreferenceController; rawKey: string; hash: string | null } | null>(null);
  const snapshot = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const ownerMismatch = store.owner.controller !== controller || store.owner.localKey !== localKey || store.owner.preview !== preview;
  if (ownerMismatch) setStore(makeStore());
  const watchedKey = snapshot.receiptKey ??
    (tableKey?.controller === controller && tableKey?.rawKey === preferenceKey ? tableKey.hash : null);
  const controllerState = usePreferenceState(controller, watchedKey === null ? [] : [watchedKey]);
  const storedValue = controller && watchedKey !== null ? controller.get(watchedKey) : undefined;
  const shown = useMemo(() => shownValue(snapshot, fromStored(storedValue, fallback)), [snapshot, storedValue, fallback]);
  // Keep the last shown object's identity across equal arrivals. It is never a base for an edit.
  const [last, setLast] = useState({ store, shown });
  const sameShown = last.store === store && equalPreferences(last.shown, shown);
  if (!sameShown) setLast({ store, shown });
  const preferences = sameShown ? last.shown : shown;

  useEffect(() => {
    if (!controller) return;
    let live = true;
    void controller.tableKey(preferenceKey).then(hash => {
      if (live) setTableKey({ controller, rawKey: preferenceKey, hash });
    });
    return () => { live = false; };
  }, [controller, preferenceKey]);

  useLayoutEffect(() => { store.declare(fallback, watchedKey); }, [store, storedValue, watchedKey, fallback, snapshot]);
  useEffect(() => { store.flushNow(); }, [store, snapshot]);

  useEffect(() => {
    const onPageHide = () => store.flush();
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      store.flush();
    };
  }, [store]);

  const groupsReady = !controller || (controllerState.status === 'ready' && watchedKey !== null);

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
    groupsEdit: snapshot.groupsEdit,
    ...handlers,
  }), [preferences, groupsReady, snapshot.groupsEdit, handlers]);
}
