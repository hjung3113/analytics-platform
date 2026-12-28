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
/** The record named by a side screen, or its own place. */
export function resolvePlace(tab: string, side: string | null, screen?: Pick<PaneScreen, 'home'>): { tab: string; place: Place } {
  const home = screen?.home;
  const id = home ? home.side : side;
  return { tab: home?.tab ?? tab, place: id === null ? 'main' : sidePlace(id) };
}
/** One side screen in memory, with its tab-local id. The flat optional `id` exists only in the history entry. */
export type SideScreen = { id: string; screen: PaneScreen };
/** One side screen that changed between two entries. */
export type SideChange = { id: string; from: PaneScreen | null; to: PaneScreen | null; opens?: boolean };
/** A side screen passed to tab commands: a bare screen or one that already names its id. */
export type SideScreenInput = PaneScreen | { id?: string; screen: PaneScreen };
/** One change to the list of side screens, carried as data and applied at each write preparation. */
export type SideEdit =
  | { do: 'edit'; id: string; screen: PaneScreen }
  | { do: 'close'; id: string }
  | { do: 'open'; id: string; over: string | null; screen: PaneScreen };

/** `step` names the first screen's step the entry shows: entries with the same one differ only beside it. Absent, the entry is a step of its own. */
export type TabStamp = { owner: string; tab: string; side: readonly SideScreen[]; step?: string };

/** The first screen's step an entry shows; `stamp` is what it means now (`seenTab`) and says it in a host with tabs, `over` in one without. Undefined for an entry without a step or a position. */
export const stepOf = ({ seg, idx, stamp, over }: { seg: string | null; idx: number | null; stamp?: TabStamp; over?: ScreenOver }): string | undefined =>
  (stamp ? stamp.step : over?.step) ?? (idx === null ? undefined : originPosition(seg, idx));
/** Never equal to a position's name, which holds a `:`. */
export const newStep = () => `e${Math.random().toString(36).slice(2, 10)}`;
/** Random non-empty id for a side screen opened beside another. */
export const newSideId = () => `s${Math.random().toString(36).slice(2, 10)}`;

function freeSideId(taken: ReadonlySet<string>): string {
  if (!taken.has('side')) return 'side';
  for (let i = 2; ; i++) {
    const name = `side-${i}`;
    if (!taken.has(name)) return name;
  }
}

function takeSideId(raw: unknown, taken: Set<string>): string {
  const id = typeof raw === 'string' && raw !== '' && !taken.has(raw) ? raw : freeSideId(taken);
  taken.add(id);
  return id;
}

/** Gives every item in a whole side-screen list a unique non-empty id. */
export function normalizeSides(items: readonly SideScreenInput[]): SideScreen[] {
  const taken = new Set<string>();
  return items.map(item => {
    const rawId = 'screen' in item ? item.id : undefined;
    const screen = 'screen' in item ? item.screen : item;
    return { id: takeSideId(rawId, taken), screen };
  });
}

const isSideScreen = (value: unknown): value is PaneScreen => isRecord(value) && typeof value.menuId === 'string'
  && typeof value.query === 'string' && (value.query === '' || value.query.startsWith('?'))
  && isRecord(value.params) && Object.values(value.params).every(param => typeof param === 'string');

/** A malformed optional field is discarded without losing the screen. */
function readScreen({ carried, home, ...stored }: PaneScreen, keepHome: boolean): PaneScreen {
  const screen: PaneScreen = { ...stored, query: enterPane(stored.query) };
  const before = isRecord(carried) && isRecord(carried.before) ? carried.before : null;
  const isEnd = (end: unknown): end is string | null => end === null || typeof end === 'string';
  if (isRecord(carried) && typeof carried.menuId === 'string' && before && isEnd(before.from) && isEnd(before.to)) {
    screen.carried = { menuId: carried.menuId, before: { from: before.from, to: before.to } };
  }
  if (keepHome && isRecord(home) && typeof home.tab === 'string' && home.tab !== ''
    && (home.side === null || (typeof home.side === 'string' && home.side !== ''))) {
    screen.home = { tab: home.tab, side: home.side };
  }
  return screen;
}

/** A stored screen without a live tab's record address. */
export const readPaneScreen = (value: unknown): PaneScreen | undefined => (isSideScreen(value) ? readScreen(value, false) : undefined);

/** A side screen from the window's own live tab list. */
export const readLiveSideScreen = (value: unknown): PaneScreen | undefined => (isSideScreen(value) ? readScreen(value, true) : undefined);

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
  const taken = new Set<string>();
  const normalized: SideScreen[] = side.map(item => {
    const { id: rawId, ...rawScreen } = item as PaneScreen & { id?: unknown };
    return { id: takeSideId(rawId, taken), screen: readScreen(rawScreen, true) };
  });
  return { owner: field.owner, tab: field.tab, side: normalized, ...(typeof field.step === 'string' && field.step !== '' && { step: field.step }) };
}

/** `state` with the stamp set; without a stamp, `state` as given. */
export function withTabStamp(state: unknown, stamp: TabStamp | undefined): unknown {
  if (!stamp) return state;
  const encoded = stamp.side.map(({ id, screen }, index) => (index === 0 && id === 'side' ? screen : { ...screen, id }));
  return { ...(isRecord(state) ? state : {}), [TAB_STATE_KEY]: { v: TAB_STATE_VERSION, ...stamp, side: encoded } };
}

const withEnteredQuery = (screen: PaneScreen): PaneScreen => ({ ...screen, query: enterPane(screen.query) });

/** Applies one side-screen edit to the live list. Refuses `edit` and `close` when the named id is gone; `open` over a gone id appends at the end. */
export function applySideEdit(sides: readonly SideScreen[], edit: SideEdit): SideScreen[] | 'refused' {
  switch (edit.do) {
    case 'edit': {
      const index = sides.findIndex(item => item.id === edit.id);
      const shown = sides[index]?.screen;
      if (!shown) return 'refused';
      const next = [...sides];
      const { home: _home, ...screen } = edit.screen;
      const edited = withEnteredQuery(screen);
      next[index] = { id: edit.id, screen: shown.home && routeKey(edited) === routeKey(shown) ? { ...edited, home: shown.home } : edited };
      return next;
    }
    case 'close': {
      const index = sides.findIndex(item => item.id === edit.id);
      if (index === -1) return 'refused';
      return sides.filter((_, i) => i !== index);
    }
    case 'open': {
      const { home: _home, ...opened } = edit.screen;
      const screen = withEnteredQuery(opened);
      if (edit.over !== null) {
        const index = sides.findIndex(item => item.id === edit.over);
        if (index !== -1) {
          const next = [...sides];
          next[index] = { id: edit.over, screen };
          return next;
        }
      }
      const taken = new Set(sides.map(item => item.id));
      const id = edit.id !== '' && !taken.has(edit.id) ? edit.id : freeSideId(taken);
      return [...sides, { id, screen }];
    }
  }
}

/** Which menu at which path values, whatever its conditions. */
export const routeKey = ({ menuId, params }: PaneScreen) => JSON.stringify([menuId, Object.entries(params).sort(([a], [b]) => a.localeCompare(b))]);
const itemKey = ({ id, screen }: SideScreen) => JSON.stringify([id, routeKey(screen), screen.query, screen.carried, screen.home && [screen.home.tab, screen.home.side]]);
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
