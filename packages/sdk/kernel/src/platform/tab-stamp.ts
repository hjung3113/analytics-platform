import { isRecord } from '@ap/contracts';
import type { PaneScreen } from './PaneProviders';

/** The history-state field naming the live tab an entry belongs to and the screens beside its first one (ADR-0190). Other fields stay untouched. */
export const TAB_STATE_KEY = 'apTab';
const TAB_STATE_VERSION = 1;

export type TabStamp = { tab: string; side: readonly PaneScreen[] };

const isSideScreen = (value: unknown): value is PaneScreen => isRecord(value) && typeof value.menuId === 'string' && typeof value.query === 'string'
  && isRecord(value.params) && Object.values(value.params).every(param => typeof param === 'string');

/** The entry's stamp; undefined for anything that is not a versioned tab id with a list of screens. */
export function readTabStamp(state: unknown): TabStamp | undefined {
  if (!isRecord(state)) return;
  const field = state[TAB_STATE_KEY];
  if (!isRecord(field) || field.v !== TAB_STATE_VERSION || typeof field.tab !== 'string' || field.tab === '') return;
  if (!Array.isArray(field.side) || !field.side.every(isSideScreen)) return;
  return { tab: field.tab, side: field.side };
}

/** `state` with the stamp set; without a stamp, `state` as given. */
export function withTabStamp(state: unknown, stamp: TabStamp | undefined): unknown {
  if (!stamp) return state;
  return { ...(isRecord(state) ? state : {}), [TAB_STATE_KEY]: { v: TAB_STATE_VERSION, tab: stamp.tab, side: stamp.side } };
}

const sideKey = (side: readonly PaneScreen[]) => JSON.stringify(side.map(screen =>
  [screen.menuId, Object.entries(screen.params).sort(([a], [b]) => a.localeCompare(b)), screen.query]));
export const sameSide = (a: readonly PaneScreen[], b: readonly PaneScreen[]) => sideKey(a) === sideKey(b);
