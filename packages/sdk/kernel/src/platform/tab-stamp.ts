import { isRecord } from '@ap/contracts';
import type { PaneScreen } from './PaneProviders';
import { originPosition } from './return-origin';

/**
 * The history-state field naming whose live tab an entry belongs to and the screens beside its first one (ADR-0190). It says whose
 * it is (`historyOwner`); whether that owner counts is asked where it is used (`seenTab`). Other fields stay untouched.
 */
export const TAB_STATE_KEY = 'apTab';
const TAB_STATE_VERSION = 1;

/** `step` names the first screen's step the entry shows: entries with the same one differ only beside it. Absent, the entry is a step of its own. */
export type TabStamp = { owner: string; tab: string; side: readonly PaneScreen[]; step?: string };

/** The first screen's step an entry shows; `stamp` is what it means now (`seenTab`). Undefined for an entry without a step or a position. */
export const stepOf = ({ seg, idx, stamp }: { seg: string | null; idx: number | null; stamp?: TabStamp }): string | undefined =>
  stamp?.step ?? (idx === null ? undefined : originPosition(seg, idx));
/** Never equal to a position's name, which holds a `:`. */
export const newStep = () => `e${Math.random().toString(36).slice(2, 10)}`;

/** The shape the board's `parsePane` accepts, restated so the start-up chunk carries no board code. */
const isSideScreen = (value: unknown): value is PaneScreen => isRecord(value) && typeof value.menuId === 'string'
  && typeof value.query === 'string' && (value.query === '' || value.query.startsWith('?'))
  && isRecord(value.params) && Object.values(value.params).every(param => typeof param === 'string');

/** What the entry says, whoever its owner is; undefined for anything that is not a versioned tab id with an owner and a list of screens. */
export function readTabStamp(state: unknown): TabStamp | undefined {
  if (!isRecord(state)) return;
  const field = state[TAB_STATE_KEY];
  if (!isRecord(field) || field.v !== TAB_STATE_VERSION || typeof field.owner !== 'string' || typeof field.tab !== 'string' || field.tab === '') return;
  if (!Array.isArray(field.side)) return;
  // The copy turns a hole into undefined, which `every` would skip.
  const side: unknown[] = [...field.side];
  if (!side.every(isSideScreen)) return;
  return { owner: field.owner, tab: field.tab, side, ...(typeof field.step === 'string' && field.step !== '' && { step: field.step }) };
}

/** `state` with the stamp set; without a stamp, `state` as given. */
export function withTabStamp(state: unknown, stamp: TabStamp | undefined): unknown {
  if (!stamp) return state;
  return { ...(isRecord(state) ? state : {}), [TAB_STATE_KEY]: { v: TAB_STATE_VERSION, ...stamp } };
}

/** Which menu at which path values, whatever its conditions. */
export const routeKey = ({ menuId, params }: PaneScreen) => JSON.stringify([menuId, Object.entries(params).sort(([a], [b]) => a.localeCompare(b))]);
const sideKey = (side: readonly PaneScreen[]) => JSON.stringify(side.map(screen => [routeKey(screen), screen.query]));
/** The screen drawn beside the first one. A stamp holds a list; one is drawn (#4523). */
export const besideOf = (stamp: TabStamp | undefined): PaneScreen | null => stamp?.side[0] ?? null;
export const sameSide = (a: readonly PaneScreen[], b: readonly PaneScreen[]) => sideKey(a) === sideKey(b);
/** What a move between two entries does to the screen beside the first one; undefined where it stays. */
export function besideChange(from: TabStamp | undefined, to: TabStamp | undefined): { from: PaneScreen | null; to: PaneScreen | null } | undefined {
  if (from && to && !sameSide(from.side, to.side)) return { from: besideOf(from), to: besideOf(to) };
}
