import { LIMIT, type RowSize } from '../../dock/engine/rowLimit';
import type { Layout, WorkspaceState } from './types';

function sameFields(left: unknown, right: unknown, limits: boolean): boolean {
  if (left === right) return true;
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null || Array.isArray(left) !== Array.isArray(right)) return false;
  if (limits && !sameFields((left as RowSize)[LIMIT], (right as RowSize)[LIMIT], limits)) return false;
  const peer = new Map(Object.entries(right));
  const entries = Object.entries(left);
  return entries.length === peer.size && entries.every(([key, value]) => peer.has(key) && sameFields(value, peer.get(key), limits));
}

function fillWaitingPx(before: Layout, after: Layout): Layout {
  if (before.mode !== 'stack' || after.mode !== 'stack' || before.rows.length !== after.rows.length) return after;
  const rows = after.rows.map((row, index) => row.px === undefined && before.rows[index]?.px !== undefined ? { ...row, px: before.rows[index].px } : row);
  return rows.every((row, index) => row === after.rows[index]) ? after : { mode: 'stack', rows };
}

/** Whether both states are stored alike. They can still draw a row differently, because its limit is not stored. */
export const sameStored = (left: WorkspaceState, right: WorkspaceState): boolean => sameFields(left, right, false);

/** Whether `after` differs from `before` only in rows whose `px` still waits for the first valid observation. */
export function sameStoredIgnoringWaiting(before: WorkspaceState, after: WorkspaceState): boolean {
  const layout = fillWaitingPx(before.layout, after.layout);
  const wholeLayout = before.wholeLayout && after.wholeLayout ? fillWaitingPx(before.wholeLayout, after.wholeLayout) : after.wholeLayout;
  return sameStored(before, { ...after, layout, ...(wholeLayout ? { wholeLayout } : {}) });
}

/**
 * `next`, or `state` itself when every field and every row limit has the same value. The order of record keys is no difference. `settled` is `next` with
 * the heights its waiting rows had at the last known area. When that is stored like `state`, the rows only wait for what they have, so it is the result.
 */
export function keepSameState(state: WorkspaceState, next: WorkspaceState, settled?: WorkspaceState): WorkspaceState {
  const kept = settled && sameStored(state, settled) ? settled : next;
  return sameFields(state, kept, true) ? state : kept;
}
