import type { Text } from '../i18n';
import type { UnsavedPanels } from './useSavedViewPanels';

// Inline NODE_ENV comparison so production builds drop the warning (#3028); typed locally as in context/drillValueLabel.ts.
declare const process: { env: { NODE_ENV?: string } };
type SaveBlock = string | Text;
const NO_SAVE_BLOCKS: readonly SaveBlock[] = [];
type Slot = { value: unknown; heldBy?: string | null; staysInTab?: boolean; resumed?: boolean; ready?: boolean | undefined; edit?: object | undefined; unsaved?: UnsavedPanels | null | undefined; lifetime?: object; blocked?: SaveBlock | undefined; apply: (value: never, viewId: string) => void; onViewIdChange?: (viewId: string | null, stored?: unknown, created?: boolean) => boolean | void; accepts?: (value: never) => boolean; project?: (value: never) => unknown };
export type ViewSlots = ReturnType<typeof createScreenSlots>;
export const saveBlockKey = (reason: SaveBlock): string =>
  JSON.stringify(typeof reason === 'string' ? [reason, reason] : [reason.ko, reason.en]);

export function collectSaveBlocks(...screens: (ViewSlots | undefined)[]): readonly SaveBlock[] {
  const reasons = new Map<string, SaveBlock>();
  for (const screen of screens) for (const reason of screen?.saveBlocks() ?? []) {
    const key = saveBlockKey(reason);
    if (!reasons.has(key)) reasons.set(key, reason);
  }
  return reasons.size === 0 ? NO_SAVE_BLOCKS : [...reasons.values()];
}

function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object' || Array.isArray(left) !== Array.isArray(right)) return false;
  const a = Object.entries(left); const b = Object.entries(right);
  return a.length === b.length && a.every(([key, value]) => Object.hasOwn(right, key) && sameValue(value, (right as Record<string, unknown>)[key]));
}

/** What the view holds for a slot, as the slot would show it. */
const projected = (entry: Slot, saved: unknown) => entry.project ? entry.project(saved as never) : saved;
/** Whether the slot brought back values of its own that the view does not hold. The view takes nothing from them; what equals it just opens. */
const keeps = (entry: Slot, saved: unknown): boolean => entry.resumed === true && !sameValue(entry.value, projected(entry, saved));

/** Internal field/key mechanism: a typed host hook owns each field's validation and compatibility. */
function createScreenSlots(endedEdits: WeakSet<object>) {
  const fields = new Map<string, Map<string, Slot[]>>();
  /** The registration that left a key last, for an answer that comes while its tab is hidden. */
  const left = new Map<string, Slot>();
  const slotKey = (field: string, key: string) => JSON.stringify([field, key]);
  const listeners = new Set<() => void>();
  let revision = 0;
  let applied: { token: object; viewId: string; fields: Record<string, Record<string, unknown> | undefined>; consumed: Set<string>; onKept: (() => void) | undefined } | null = null;
  const emit = () => { revision += 1; listeners.forEach(listener => listener()); };
  const applyKey = (field: string, key: string) => {
    if (!applied) return;
    const tokenKey = slotKey(field, key);
    const entries = fields.get(field)?.get(key);
    const values = applied.fields[field];
    if (!entries?.length || !values || !Object.hasOwn(values, key) || applied.consumed.has(tokenKey)) return;
    const accepted = entries.filter(entry => !entry.accepts || entry.accepts(values[key] as never));
    if (!accepted.length) return;
    applied.consumed.add(tokenKey);
    const { viewId, onKept } = applied;
    for (const entry of accepted) {
      if (onKept && keeps(entry, values[key])) { onKept(); entry.onViewIdChange?.(viewId); } else entry.apply(values[key] as never, viewId);
    }
  };
  /** A view that brings its own values for a field ends the edits made there before: they belong to what was open until now (#4592). */
  const endEdits = (field: string, values: Record<string, unknown> | undefined, reentry: boolean) => {
    for (const [key, entries] of fields.get(field) ?? []) for (const entry of entries) if (entry.edit && !(reentry && keeps(entry, values?.[key]))) endedEdits.add(entry.edit);
  };
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    snapshot: () => revision,
    changed: emit,
    retry(field: string, key: string) { applyKey(field, key); emit(); },
    register<T>(field: string, key: string, slot: { value: T; heldBy?: string | null; staysInTab?: boolean; resumed?: boolean; ready?: boolean | undefined; edit?: object | undefined; unsaved?: UnsavedPanels | null | undefined; lifetime?: object; blocked?: SaveBlock | undefined; apply: (value: T, viewId: string) => void; onViewIdChange?: Slot['onViewIdChange']; accepts?: (value: T) => boolean; project?: (value: T) => T; single?: boolean }) {
      let keys = fields.get(field);
      if (!keys) { keys = new Map(); fields.set(field, keys); }
      const entry = slot as Slot;
      const previous = keys.get(key) ?? [];
      if (process.env.NODE_ENV !== 'production' && slot.single && previous.length > 0) {
        console.warn(`Saved view slot "${field}" accepts one registration per screen.`);
      }
      keys.set(key, [...previous, entry]);
      emit(); applyKey(field, key);
      return () => {
        const rest = (keys.get(key) ?? []).filter(item => item !== entry);
        if (rest.length) keys.set(key, rest); else { keys.delete(key); left.set(slotKey(field, key), entry); }
        emit();
      };
    },
    *saveBlocks(): Iterable<SaveBlock> {
      for (const keys of fields.values()) for (const entries of keys.values()) for (const entry of entries) {
        const reason = entry.blocked;
        if (reason !== undefined) yield reason;
      }
    },
    /** What a save stores: per key, the last registration that has a value, i.e. is ready or was edited by the user since the view opened. With none, the key is left out and the stored entry stays (#4592). */
    capture<T>(field: string): Record<string, T> {
      return Object.fromEntries([...(fields.get(field) ?? [])].flatMap(([key, entries]) => {
        const entry = entries.filter(({ ready, edit }) => ready !== false || (edit && !endedEdits.has(edit))).at(-1);
        return entry ? [[key, entry.value as T]] : [];
      }));
    },
    captureSlot<T>(field: string, key: string) {
      const current = () => fields.get(field)?.get(key)?.at(-1);
      const entry = current();
      const lifetime = entry?.lifetime;
      // `vacated`: the screen registered this field before and its page is not mounted now, so there is nothing to read yet.
      const heldBy = entry?.heldBy;
      return {
        value: entry?.value as T | undefined, vacated: entry === undefined && fields.has(field), isCurrent: () => current() === entry && entry?.lifetime === lifetime,
        /**
         * For a save that lands after its screen was left (#4523): `viewId` holds what was taken here, and `selected` is the view that is selected there. It is
         * told to the registration that shows the same arrangement, else to the one that showed it last, whose tab may keep it. Whether one took it; one that
         * returns nothing did. Null for a screen that names no arrangement: there is nothing to credit.
         */
        credit(viewId: string, stored: unknown, selected: string | null): boolean | null {
          if (lifetime === undefined) return null;
          const to = current() ?? left.get(slotKey(field, key));
          if (to?.lifetime !== lifetime || to.heldBy !== heldBy || !to.onViewIdChange) return false;
          if (to.onViewIdChange(viewId, stored, false) === false) return false;
          if (selected !== viewId) to.onViewIdChange(selected);
          return true;
        },
      };
    },
    /** What the user's standing edits of a field would lose, as its registration says; an edit a view ended loses nothing. */
    unsaved(field: string): UnsavedPanels | null {
      const levels = [...(fields.get(field)?.values() ?? [])].flat().flatMap(({ edit, unsaved }) => unsaved && edit && !endedEdits.has(edit) ? [unsaved] : []);
      return levels.includes('costly') ? 'costly' : levels[0] ?? null;
    },
    differs(field: string, saved: Record<string, unknown> | undefined): boolean {
      if (!saved) return false;
      return [...(fields.get(field) ?? [])].some(([key, entries]) => {
        const entry = entries.at(-1);
        return entry !== undefined && Object.hasOwn(saved, key) && (!entry.accepts || entry.accepts(saved[key] as never)) && !sameValue(entry.value, projected(entry, saved[key]));
      });
    },
    apply(viewId: string, values: Record<string, Record<string, unknown> | undefined>, onKept?: () => void) {
      for (const [field, value] of Object.entries(values)) endEdits(field, value, onKept !== undefined);
      applied = { token: {}, viewId, fields: values, consumed: new Set(), onKept };
      for (const [field, keys] of fields) for (const key of keys.keys()) applyKey(field, key);
    },
    /**
     * Re-entry and the personal default: deliver a view's values once. For the view already applied, only fields it did not carry yet are
     * added, so a re-entry restore and a default apply of the same view, in either order, reach each slot once. A pick uses `apply`.
     * `onKept`: the screen came back with the view it had. A slot that brought back values of its own (`resumed`) keeps them and is told the view; `onKept` hears of it, also when the slot registers later.
     */
    restore(viewId: string, values: Record<string, Record<string, unknown> | undefined>, onKept?: () => void) {
      if (applied?.viewId !== viewId) { this.apply(viewId, values, onKept); return; }
      const current = applied;
      for (const [field, value] of Object.entries(values)) {
        if (Object.hasOwn(current.fields, field)) continue;
        endEdits(field, value, current.onKept !== undefined);
        current.fields[field] = value;
        for (const key of fields.get(field)?.keys() ?? []) applyKey(field, key);
      }
    },
    /** Whether what the field shows comes back with its live tab. */
    staysInTab: (field: string, key: string): boolean => fields.get(field)?.get(key)?.at(-1)?.staysInTab === true,
    /** The view that holds what the last registration shows, selected or not. */
    heldBy: (field: string, key: string): string | null => fields.get(field)?.get(key)?.at(-1)?.heldBy ?? null,
    changeViewId(field: string, key: string, viewId: string | null, stored?: unknown, created?: boolean) {
      for (const entry of fields.get(field)?.get(key) ?? []) entry.onViewIdChange?.(viewId, stored, created);
    },
    select(viewId: string | null) { if (applied?.viewId !== viewId) applied = null; },
  };
}
/** Whose slots: one main screen of a menu in a Scope. `tab` is what `useTabKey` says: two live tabs of a menu are two screens (ADR-0190). */
export const slotScreenKey = (menuId: string | undefined, scopeId: string | null | undefined, tab: string, field?: string): string =>
  JSON.stringify([menuId, scopeId, ...(field || tab ? [field ?? null] : []), ...(tab ? [tab] : [])]);
export function createViewSlotStore(generation?: string | object) {
  const screens = new Map<string, ViewSlots>();
  const endedEdits = new WeakSet<object>();
  return { generation, screen(key: string) {
    let slots = screens.get(key);
    if (!slots) { slots = createScreenSlots(endedEdits); screens.set(key, slots); }
    return slots;
  } };
}
