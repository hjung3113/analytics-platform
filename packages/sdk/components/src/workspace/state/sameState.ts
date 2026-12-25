import type { WorkspaceState } from './types';

function sameJson(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null || Array.isArray(left) !== Array.isArray(right)) return false;
  const peer = new Map(Object.entries(right));
  const entries = Object.entries(left);
  return entries.length === peer.size && entries.every(([key, value]) => peer.has(key) && sameJson(value, peer.get(key)));
}

/** `next`, or `state` itself when every field has the same value. The order of record keys is no difference. */
export function keepSameState(state: WorkspaceState, next: WorkspaceState): WorkspaceState {
  return sameJson(state, next) ? state : next;
}
