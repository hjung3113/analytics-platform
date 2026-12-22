import { isRecord } from '@ap/contracts';
import type { PaneScreen } from './PaneProviders';

/**
 * The history-state field naming whose live tab an entry belongs to and the screens beside its first one (ADR-0190). Only its owner
 * (`historyOwner`) reads it; for anyone else the entry is unstamped. Other fields stay untouched.
 */
export const TAB_STATE_KEY = 'apTab';
const TAB_STATE_VERSION = 1;

export type TabStamp = { owner: string; tab: string; side: readonly PaneScreen[] };

/** The shape the board's `parsePane` accepts, restated so the start-up chunk carries no board code. */
const isSideScreen = (value: unknown): value is PaneScreen => isRecord(value) && typeof value.menuId === 'string'
  && typeof value.query === 'string' && (value.query === '' || value.query.startsWith('?'))
  && isRecord(value.params) && Object.values(value.params).every(param => typeof param === 'string');

/** `owner`'s stamp on the entry; undefined for another owner's, and for anything that is not a versioned tab id with a list of screens. */
export function readTabStamp(state: unknown, owner: string): TabStamp | undefined {
  if (!isRecord(state)) return;
  const field = state[TAB_STATE_KEY];
  if (!isRecord(field) || field.v !== TAB_STATE_VERSION || field.owner !== owner || typeof field.tab !== 'string' || field.tab === '') return;
  if (!Array.isArray(field.side) || !field.side.every(isSideScreen)) return;
  return { owner, tab: field.tab, side: field.side };
}

/** `state` with the stamp set; without a stamp, `state` as given. */
export function withTabStamp(state: unknown, stamp: TabStamp | undefined): unknown {
  if (!stamp) return state;
  return { ...(isRecord(state) ? state : {}), [TAB_STATE_KEY]: { v: TAB_STATE_VERSION, ...stamp } };
}

const sideKey = (side: readonly PaneScreen[]) => JSON.stringify(side.map(screen =>
  [screen.menuId, Object.entries(screen.params).sort(([a], [b]) => a.localeCompare(b)), screen.query]));
export const sameSide = (a: readonly PaneScreen[], b: readonly PaneScreen[]) => sideKey(a) === sideKey(b);
