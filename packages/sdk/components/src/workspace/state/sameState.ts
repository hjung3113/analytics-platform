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

/** Whether both states are stored alike. They can still draw a row differently, because its limit is not stored. */
export const sameStored = (left: WorkspaceState, right: WorkspaceState): boolean => sameFields(left, right, false);

/** `next`, or `state` itself when every field and every row limit has the same value. The order of record keys is no difference. */
export function keepSameState(state: WorkspaceState, next: WorkspaceState): WorkspaceState {
  return sameFields(state, next, true) ? state : next;
}
