import type { Text } from '../i18n';
import type { PanelAnswer } from './panel-receipt';
import type { UnsavedPanels } from './useSavedViewPanels';

// Inline NODE_ENV comparison so production builds drop the warning (#3028); typed locally as in context/drillValueLabel.ts.
declare const process: { env: { NODE_ENV?: string } };
type SaveBlock = string | Text;
const NO_SAVE_BLOCKS: readonly SaveBlock[] = [];
type Slot = { value: unknown; heldBy?: string | null; staysInTab?: boolean; ready?: boolean | undefined; edit?: object | undefined; modified?: boolean | undefined; unsaved?: UnsavedPanels | null | undefined; lifetime?: object; blocked?: SaveBlock | undefined; apply?: (value: never, viewId: string) => void; onViewIdChange?: (viewId: string | null, stored?: unknown, created?: boolean) => unknown; takeSave?: (answer: PanelAnswer) => boolean; accepts?: (value: never) => boolean; project?: (value: never) => unknown };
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
/** Whether the slot holds unsaved work or another view's panels, distinct from what the view holds. An automatic view leaves them; what equals it just opens. */
const keeps = (entry: Slot, saved: unknown, viewId: string): boolean => {
  if (sameValue(entry.value, projected(entry, saved))) return false;
  return Boolean(entry.unsaved) || (entry.heldBy != null && entry.heldBy !== viewId);
};

/** Internal field/key mechanism: a typed host hook owns each field's validation and compatibility. */
function createScreenSlots(endedEdits: WeakSet<object>) {
  const fields = new Map<string, Map<string, Slot[]>>();
  const listeners = new Set<() => void>();
  let revision = 0;
  let applied: {
    token: object; viewId: string; fields: Record<string, Record<string, unknown> | undefined>; consumed: Set<string>;
    reentry: boolean; handed?: ((how: 'applied' | 'kept') => void) | undefined;
    awaiting?: { field: string; key: string; value: unknown; beforeLifetime?: object | undefined; onAck: () => void } | null;
  } | null = null;
  const checkAwaiting = () => {
    const current = applied;
    const waiting = current?.awaiting;
    if (!current || !waiting) return;
    const entry = fields.get(waiting.field)?.get(waiting.key)?.at(-1);
    if (!entry) return;
    const valueMatches = sameValue(entry.value, projected(entry, waiting.value));
    const lifetimeChanged = waiting.beforeLifetime !== undefined && entry.lifetime !== undefined && entry.lifetime !== waiting.beforeLifetime;
    if (!valueMatches && !lifetimeChanged) return;
    current.awaiting = null;
    waiting.onAck();
  };
  const emit = () => { revision += 1; checkAwaiting(); listeners.forEach(listener => listener()); };
  const applyKey = (field: string, key: string) => {
    if (!applied) return;
    const tokenKey = JSON.stringify([field, key]);
    const entries = fields.get(field)?.get(key);
    const values = applied.fields[field];
    if (!entries?.length || !values || !Object.hasOwn(values, key) || applied.consumed.has(tokenKey)) return;
    const accepted = entries.filter(entry => entry.apply !== undefined && (!entry.accepts || entry.accepts(values[key] as never)));
    if (!accepted.length) return;
    applied.consumed.add(tokenKey);
    const { viewId, reentry, handed } = applied;
    const beforeLifetime = accepted.at(-1)?.lifetime;
    let kept = false;
    for (const entry of accepted) {
      if (reentry && keeps(entry, values[key], viewId)) { kept = true; entry.onViewIdChange?.(viewId); }
      else entry.apply?.(values[key] as never, viewId);
    }
    if (!handed) return;
    if (kept) { handed('kept'); return; }
    // A hand-over settles once the screen gives the handed panels back as its registered value or replaces its `lifetime`.
    applied.awaiting = { field, key, value: values[key], beforeLifetime, onAck: () => handed('applied') };
    checkAwaiting();
  };
  /** A view that brings its own values for a field ends the edits made there before: they belong to what was open until now (#4592). */
  const endEdits = (field: string, values: Record<string, unknown> | undefined, reentry: boolean, viewId: string) => {
    for (const [key, entries] of fields.get(field) ?? []) for (const entry of entries) if (entry.edit && !(reentry && keeps(entry, values?.[key], viewId))) endedEdits.add(entry.edit);
  };
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    snapshot: () => revision,
    changed: emit,
    register<T>(field: string, key: string, slot: { value: T; heldBy?: string | null; staysInTab?: boolean; ready?: boolean | undefined; edit?: object | undefined; modified?: boolean | undefined; unsaved?: UnsavedPanels | null | undefined; lifetime?: object; blocked?: SaveBlock | undefined; apply?: (value: T, viewId: string) => void; onViewIdChange?: Slot['onViewIdChange']; takeSave?: Slot['takeSave']; accepts?: (value: T) => boolean; project?: (value: T) => T; single?: boolean }) {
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
        if (rest.length) keys.set(key, rest); else keys.delete(key);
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
      const heldBy = entry?.heldBy ?? null;
      // `vacated`: the screen registered this field before and its page is not mounted now, so there is nothing to read yet.
      return { value: entry?.value as T | undefined, lifetime, heldBy, vacated: entry === undefined && fields.has(field), isCurrent: () => current() === entry && entry?.lifetime === lifetime };
    },
    has: (field: string, key: string): boolean => (fields.get(field)?.get(key)?.length ?? 0) > 0,
    matches(field: string, key: string, saved: unknown): boolean {
      const entry = fields.get(field)?.get(key)?.at(-1);
      return entry !== undefined && sameValue(entry.value, projected(entry, saved));
    },
    keepsSlot(field: string, key: string, saved: unknown, viewId: string): boolean {
      const entry = fields.get(field)?.get(key)?.at(-1);
      return entry !== undefined && keeps(entry, saved, viewId);
    },
    lifetimeOf: (field: string, key: string): object | undefined => fields.get(field)?.get(key)?.at(-1)?.lifetime,
    staysInTab: (field: string): boolean => [...(fields.get(field)?.values() ?? [])].flat().some(entry => entry.staysInTab === true),
    /** What the user's standing edits of a field would lose, as its registration says; an edit a view ended loses nothing. */
    unsaved(field: string): UnsavedPanels | null {
      const levels = [...(fields.get(field)?.values() ?? [])].flat().flatMap(({ edit, unsaved }) => unsaved && edit && !endedEdits.has(edit) ? [unsaved] : []);
      return levels.includes('costly') ? 'costly' : levels[0] ?? null;
    },
    differs(field: string, saved: Record<string, unknown> | undefined): boolean {
      return [...(fields.get(field) ?? [])].some(([key, entries]) => {
        const entry = entries.at(-1);
        if (entry === undefined) return false;
        if (entry.modified === true) return true;
        if (!saved || !Object.hasOwn(saved, key)) return false;
        return (!entry.accepts || entry.accepts(saved[key] as never)) && !sameValue(entry.value, entry.project ? entry.project(saved[key] as never) : saved[key]);
      });
    },
    /** `handed` runs once a registration has given the handed value back as its registered value (or kept its own on re-entry). */
    apply(viewId: string, values: Record<string, Record<string, unknown> | undefined>, handed?: (how: 'applied' | 'kept') => void) {
      for (const [field, value] of Object.entries(values)) endEdits(field, value, false, viewId);
      applied = { token: {}, viewId, fields: values, consumed: new Set(), reentry: false, handed, awaiting: null };
      for (const [field, keys] of fields) for (const key of keys.keys()) applyKey(field, key);
    },
    /**
     * Re-entry and the personal default: deliver a view's values once. For the view already applied, only fields it did not carry yet are
     * added, so a re-entry restore and a default apply of the same view, in either order, reach each slot once. A pick uses `apply`.
     */
    restore(viewId: string, values: Record<string, Record<string, unknown> | undefined>, handed?: (how: 'applied' | 'kept') => void) {
      if (applied?.viewId !== viewId) {
        for (const [field, value] of Object.entries(values)) endEdits(field, value, true, viewId);
        applied = { token: {}, viewId, fields: values, consumed: new Set(), reentry: true, handed, awaiting: null };
        for (const [field, keys] of fields) for (const key of keys.keys()) applyKey(field, key);
        return;
      }
      const current = applied;
      for (const [field, value] of Object.entries(values)) {
        if (Object.hasOwn(current.fields, field)) continue;
        endEdits(field, value, true, viewId);
        current.fields[field] = value;
        current.reentry = true;
        current.handed = handed;
        for (const key of fields.get(field)?.keys() ?? []) applyKey(field, key);
      }
    },
    /** The view that holds what the last registration shows, selected or not. */
    heldBy: (field: string, key: string): string | null => fields.get(field)?.get(key)?.at(-1)?.heldBy ?? null,
    takeSave(field: string, key: string, answer: PanelAnswer): boolean | null {
      const entries = fields.get(field)?.get(key) ?? [];
      let entry: Slot | undefined;
      if (answer.lifetime !== undefined) {
        for (let i = entries.length - 1; i >= 0; i -= 1) {
          const candidate = entries[i];
          if (candidate?.lifetime === answer.lifetime) { entry = candidate; break; }
        }
      } else {
        entry = entries.at(-1);
      }
      if (!entry) return null;
      if (!entry.takeSave) return false;
      return entry.takeSave(answer);
    },
    changeViewId(field: string, key: string, viewId: string | null, stored?: unknown) {
      for (const entry of fields.get(field)?.get(key) ?? []) entry.onViewIdChange?.(viewId, stored);
    },
    select(viewId: string | null) { if (applied?.viewId !== viewId) applied = null; },
    /** Whether a table, a panel or a reader of a screen is still on it. */
    inUse: () => listeners.size > 0 || [...fields.values()].some(keys => keys.size > 0),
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
  },
  /** Drops the slots of screens whose tab (as `useTabKey` says) is not in `tabs`: nothing opens it again. A drawn screen keeps its own. */
  keepTabs(tabs: ReadonlySet<string>) {
    for (const [key, slots] of screens) {
      const { 3: tab = '' } = JSON.parse(key) as readonly (string | null | undefined)[];
      if (!tabs.has(tab ?? '') && !slots.inUse()) screens.delete(key);
    }
  } };
}
