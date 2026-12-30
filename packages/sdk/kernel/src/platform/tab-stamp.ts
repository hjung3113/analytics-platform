import { isRecord } from '@ap/contracts';
import { enterPane } from '../links/detail-expansion';
import type { PaneScreen } from './PaneProviders';
import { originPosition } from './return-origin';
import type { ScreenOver } from './window-stamp';

/**
 * The history-state field naming whose live tab an entry belongs to and the screens beside its first one (ADR-0190). It says whose
 * it is (`historyOwner`); whether that owner counts is asked where it is used (`seenTab`). Other fields stay untouched.
 */
export const TAB_STATE_KEY = 'apTab';
const TAB_STATE_VERSION = 1;

/** One place of a live tab: `'main'` or `'side:<id>'`. Used as the key everywhere. */
export type Place = 'main' | `side:${string}`;
export const sidePlace = (id: string): Place => `side:${id}`;
/** One side screen in memory, with its tab-local id. The flat optional `id` exists only in the history entry. */
export type SideScreen = { id: string; screen: PaneScreen };
/** One side screen that changed between two entries. */
export type SideChange = { id: string; from: PaneScreen | null; to: PaneScreen | null; opens?: boolean };
/** A side screen passed to tab commands: a bare screen or one that already names its id. Pass ids read from `sides`; one of your own has no `~`, which separates its cell (`cellOf`). */
export type SideScreenInput = PaneScreen | { id?: string; screen: PaneScreen };
/** One change to the list of side screens, carried as data and applied at each write preparation. */
/** At most seven side screens beside the first one. */
export const MAX_SIDE_SCREENS = 7;
export type SideEdit =
  | { do: 'append'; sides: readonly SideScreen[] }
  | { do: 'edit'; id: string; screen: PaneScreen }
  | { do: 'close'; id: string }
  | { do: 'open'; id: string; over: string | null; screen: PaneScreen };

/** `step` names the first screen's step the entry shows: entries with the same one differ only beside it. Absent, the entry is a step of its own. */
export type TabStamp = { owner: string; tab: string; side: readonly SideScreen[]; step?: string; first?: string };

/** Resolves a drawn place to the place that owns its records. */
export const recordPlace = (first: string | undefined, drawn: Place = 'main'): Place =>
  drawn === 'main' && first !== undefined ? sidePlace(first) : drawn;

/** Resolves a record against an entry. The first card has the empty drawing ID. */
export function drawnPane(place: Place, first: string | undefined, hasSide: (id: string) => boolean, hasMain = true): string | undefined {
  if (place === recordPlace(first)) return hasMain ? '' : undefined;
  if (place === 'main') return undefined;
  const id = place.slice('side:'.length);
  return hasSide(id) ? id : undefined;
}

export const placeKey = (tab: string, place: Place): string =>
  place === 'main' ? (tab.startsWith('[') ? JSON.stringify([tab]) : tab) : JSON.stringify([tab, place]);
export function readPlaceKey(key: string): [string, Place] {
  if (!key.startsWith('[')) return [key, 'main'];
  try {
    const parts: unknown = JSON.parse(key);
    if (Array.isArray(parts) && parts.length === 1 && typeof parts[0] === 'string') return [parts[0], 'main'];
    if (Array.isArray(parts) && parts.length === 2 && typeof parts[0] === 'string'
      && typeof parts[1] === 'string' && parts[1].startsWith('side:')) return [parts[0], parts[1] as Place];
  } catch { /* A legacy tab key is a bare string. */ }
  return [key, 'main'];
}

/** The first screen's step an entry shows; `stamp` is what it means now (`seenTab`) and says it in a host with tabs, `over` in one without. Undefined for an entry without a step or a position. */
export const stepOf = ({ seg, idx, stamp, over }: { seg: string | null; idx: number | null; stamp?: TabStamp; over?: ScreenOver }): string | undefined =>
  (stamp ? stamp.step : over?.step) ?? (idx === null ? undefined : originPosition(seg, idx));
/** Never equal to a position's name, which holds a `:`. */
export const newStep = () => `e${Math.random().toString(36).slice(2, 10)}`;
/** Random non-empty id for a side screen opened beside another. */
export const newSideId = () => `s${Math.random().toString(36).slice(2, 10)}`;

/**
 * The cell a side screen stands in: the part of its id before the first `~`, or all of an id without one. A screen opened over another gets a new id in the same
 * cell, so its records are its own while its place, focus and size are the ones that were there. A list never holds one cell twice.
 */
export const cellOf = (id: string): string => id.split('~', 1)[0] ?? id;

/** Gives one side screen of a list after another its id: the given one, or a free one where that is missing or its cell is taken, also by one of `others`. */
export function sideIdsOver(others: readonly string[] = []): (given: unknown) => string {
  const cells = new Set(others.map(cellOf));
  return given => {
    let id = typeof given === 'string' && given !== '' && !cells.has(cellOf(given)) ? given : 'side';
    for (let i = 2; cells.has(cellOf(id)); i += 1) id = `side-${i}`;
    cells.add(cellOf(id));
    return id;
  };
}

/** Gives every item in a whole side-screen list an id in a cell of its own. */
export function normalizeSides(items: readonly SideScreenInput[], first?: string): SideScreen[] {
  const idFor = sideIdsOver(first === undefined ? [] : [first]);
  return items.map(item => ('screen' in item ? { id: idFor(item.id), screen: item.screen } : { id: idFor(undefined), screen: item }));
}

/** An explicit collision, including the first side's legacy shorthand, drops only the optional field. */
export function readFirst(first: unknown, ids: readonly unknown[]): string | undefined {
  return typeof first === 'string' && first !== '' && !ids.some(id => id === first || (typeof id === 'string' && cellOf(id) === cellOf(first)))
    ? first : undefined;
}

const isSideScreen = (value: unknown): value is PaneScreen => isRecord(value) && typeof value.menuId === 'string'
  && typeof value.query === 'string' && (value.query === '' || value.query.startsWith('?'))
  && isRecord(value.params) && Object.values(value.params).every(param => typeof param === 'string');

/** A malformed optional field is discarded without losing the screen. */
function readScreen({ carried, menuId, params, query }: PaneScreen): PaneScreen {
  const screen: PaneScreen = { menuId, params, query: enterPane(query) };
  const before = isRecord(carried) && isRecord(carried.before) ? carried.before : null;
  const isEnd = (end: unknown): end is string | null => end === null || typeof end === 'string';
  if (isRecord(carried) && typeof carried.menuId === 'string' && before && isEnd(before.from) && isEnd(before.to)) {
    screen.carried = { menuId: carried.menuId, before: { from: before.from, to: before.to } };
  }
  return screen;
}

/** A stored screen. Unknown fields are ignored. */
export const readPaneScreen = (value: unknown): PaneScreen | undefined => (isSideScreen(value) ? readScreen(value) : undefined);

const periodOf = (query: string) => { const read = new URLSearchParams(query); return JSON.stringify([read.get('from'), read.get('to')]); };
/** `next` as a write to `shown`: a carried period stays one until a write changes the period. */
export const keepCarried = (next: PaneScreen, shown: PaneScreen | null): PaneScreen =>
  shown?.carried && periodOf(next.query) === periodOf(shown.query) ? { ...next, carried: shown.carried } : next;

/** What the entry says, whoever its owner is; undefined for anything that is not a versioned tab id with an owner and a list of screens. */
export function readTabStamp(state: unknown): TabStamp | undefined {
  if (!isRecord(state)) return;
  const field = state[TAB_STATE_KEY];
  if (!isRecord(field) || field.v !== TAB_STATE_VERSION || typeof field.owner !== 'string' || typeof field.tab !== 'string' || field.tab === '') return;
  if (!Array.isArray(field.side)) return;
  // The copy turns a hole into undefined, which `every` would skip.
  const side: unknown[] = [...field.side];
  if (!side.every(isSideScreen)) return;
  const ids = side.map((item, index) => (item as { id?: unknown }).id ?? (index === 0 ? 'side' : undefined));
  const first = readFirst(field.first, ids);
  const idFor = sideIdsOver(first === undefined ? [] : [first]);
  const normalized: SideScreen[] = side.map((item, index) => ({ id: idFor(ids[index]), screen: readScreen(item) }));
  return { owner: field.owner, tab: field.tab, side: normalized, ...(first !== undefined && { first }), ...(typeof field.step === 'string' && field.step !== '' && { step: field.step }) };
}

/** `state` with the stamp set; without a stamp, `state` as given. */
export function withTabStamp(state: unknown, stamp: TabStamp | undefined): unknown {
  if (!stamp) return state;
  const encoded = stamp.side.map(({ id, screen }, index) => (index === 0 && id === 'side' ? screen : { ...screen, id }));
  return { ...(isRecord(state) ? state : {}), [TAB_STATE_KEY]: { v: TAB_STATE_VERSION, ...stamp, side: encoded } };
}

const withEnteredQuery = (screen: PaneScreen): PaneScreen => ({ ...screen, query: enterPane(screen.query) });

/** Applies one side-screen edit to the live list. Refuses `edit` and `close` when the named id is gone; `open` over a gone id appends at the end. */
export function applySideEdit(sides: readonly SideScreen[], edit: SideEdit, first?: string): SideScreen[] | 'refused' {
  switch (edit.do) {
    case 'append':
      return sides.length + edit.sides.length > MAX_SIDE_SCREENS ? 'refused'
        : [...sides, ...edit.sides.map(({ id, screen }) => ({ id, screen: withEnteredQuery(screen) }))];
    case 'edit': {
      const index = sides.findIndex(item => item.id === edit.id);
      const shown = sides[index]?.screen;
      if (!shown) return 'refused';
      const next = [...sides];
      next[index] = { id: edit.id, screen: withEnteredQuery(edit.screen) };
      return next;
    }
    case 'close': {
      const index = sides.findIndex(item => item.id === edit.id);
      if (index === -1) return 'refused';
      return sides.filter((_, i) => i !== index);
    }
    case 'open': {
      const screen = withEnteredQuery(edit.screen);
      if (edit.over !== null) {
        const index = sides.findIndex(item => item.id === edit.over);
        const before = sides[index];
        if (before) {
          const next = [...sides];
          next[index] = { id: routeKey(before.screen) === routeKey(screen) ? edit.over : `${cellOf(edit.over)}~${edit.id}`, screen };
          return next;
        }
      }
      // The only side screen always stands in one cell, so one that is opened again after a close is where the earlier one was.
      const occupied = [...(first === undefined ? [] : [first]), ...sides.map(item => item.id)];
      const preferred = sides.length === 0 ? `side~${edit.id}` : edit.id;
      const id = sideIdsOver(occupied)(sides.length === 0 && first !== undefined && cellOf(first) === 'side' ? edit.id : preferred);
      return [...sides, { id, screen }];
    }
  }
}

/** Which menu at which path values, whatever its conditions. */
export const routeKey = ({ menuId, params }: PaneScreen) => JSON.stringify([menuId, Object.entries(params).sort(([a], [b]) => a.localeCompare(b))]);
const itemKey = ({ id, screen }: SideScreen) => JSON.stringify([id, routeKey(screen), screen.query, screen.carried]);
const sameSideItem = (a: SideScreen, b: SideScreen) => itemKey(a) === itemKey(b);
const sideKey = (side: readonly SideScreen[]) => JSON.stringify(side.map(itemKey));
/** Reuses held items with the same id and equal content; reuses the array when every item is kept in the same order. */
export function reuseSides(next: readonly SideScreen[], held: readonly SideScreen[]): readonly SideScreen[] {
  if (next.length === 0 && held.length === 0) return held;
  const byId = new Map(held.map(item => [item.id, item]));
  const reused = next.map(item => {
    const prev = byId.get(item.id);
    return prev && sameSideItem(prev, item) ? prev : item;
  });
  return reused.length === held.length && reused.every((item, i) => item === held[i]) ? held : reused;
}
/** The screen drawn beside the first one. A stamp holds a list; one is drawn (#4523). */
export const besideOf = (stamp: TabStamp | undefined): PaneScreen | null => stamp?.side[0]?.screen ?? null;
export const sameSide = (a: readonly SideScreen[], b: readonly SideScreen[]) => sideKey(a) === sideKey(b);
export const sameTabPlaces = (a?: TabStamp, b?: TabStamp) => a?.first === b?.first && sameSide(a?.side ?? [], b?.side ?? []);
/** The drawn screens remounted when the first record place changes, and the ones whose records survive. */
export function firstMove(from?: TabStamp, to?: TabStamp): ReadonlyMap<Place, Place | null> | undefined {
  if (!from || !to || from.tab !== to.tab || from.first === to.first) return;
  const first = recordPlace(from.first);
  const moves = new Map<Place, Place | null>([['main', to.side.some(item => sidePlace(item.id) === first) ? first : null]]);
  if (to.first !== undefined && from.side.some(item => item.id === to.first)) {
    const promoted = sidePlace(to.first);
    moves.set(promoted, promoted);
  }
  return moves;
}
/** Side screens that changed between two entries, by id. A reorder of the same ids produces no change. */
export function sidesChange(from: TabStamp | undefined, to: TabStamp | undefined): SideChange[] | undefined {
  if (!from || !to) return undefined;
  const oldById = new Map(from.side.map(item => [item.id, item]));
  const newById = new Map(to.side.map(item => [item.id, item]));
  const changes: SideChange[] = [];
  for (const item of from.side) {
    const next = newById.get(item.id);
    if (!next) changes.push({ id: item.id, from: item.screen, to: null });
    else if (!sameSideItem(item, next)) changes.push({ id: item.id, from: item.screen, to: next.screen });
  }
  for (const item of to.side) {
    if (!oldById.has(item.id)) changes.push({ id: item.id, from: null, to: item.screen });
  }
  return changes.length > 0 ? changes : undefined;
}
