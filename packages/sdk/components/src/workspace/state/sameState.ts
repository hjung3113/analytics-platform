import { LIMIT, type RowSize } from '../../dock/engine/rowLimit';
import type { WorkspaceState } from './types';

function sameFields(left: unknown, right: unknown, limits: boolean): boolean {
  if (left === right) return true;
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null || Array.isArray(left) !== Array.isArray(right)) return false;
  if (limits && !sameFields((left as RowSize)[LIMIT], (right as RowSize)[LIMIT], limits)) return false;
  const peer = new Map(Object.entries(right));
  const entries = Object.entries(left);
  return entries.length === peer.size && entries.every(([key, value]) => peer.has(key) && sameFields(value, peer.get(key), limits));
}

export const sameValue = (left: unknown, right: unknown): boolean => sameFields(left, right, false);
/** Whether both states are stored alike. They can still draw a row differently, because its limit is not stored. */
export const sameStored = (left: WorkspaceState, right: WorkspaceState): boolean => sameFields(left, right, false);

/**
 * `next`, or `state` itself when every field and every row limit has the same value. The order of record keys is no difference. `settled` is `next` with
 * the heights its waiting rows had at the last known area. When that is stored like `state`, the rows only wait for what they have, so it is the result.
 */
export function keepSameState(state: WorkspaceState, next: WorkspaceState, settled?: WorkspaceState): WorkspaceState {
  const kept = settled && sameStored(state, settled) ? settled : next;
  return sameFields(state, kept, true) ? state : kept;
}
