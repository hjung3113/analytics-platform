import type { FreeNode, Layout } from '../../dock/engine/tree';
import { intentOf } from './layoutPanels';
import type { WorkspaceSpec, WorkspaceState } from './types';

function sameItems<T>(left: readonly T[], right: readonly T[], equal: (a: T, b: T) => boolean): boolean {
  return left === right || (left.length === right.length && left.every((item, index) => {
    const peer = right[index];
    return peer !== undefined && equal(item, peer);
  }));
}

function sameValue<T>(left: T, right: T): boolean {
  return left === right;
}

function sameNode(left: FreeNode, right: FreeNode): boolean {
  if (left === right) return true;
  if (left.type === 'group') return right.type === 'group' && sameItems(left.panels, right.panels, sameValue);
  return right.type === 'branch' && left.dir === right.dir
    && sameItems(left.sizes, right.sizes, sameValue) && sameItems(left.children, right.children, sameNode);
}

/** Tab selection and measured row heights can change independently of placement. */
export function sameHiddenLayout(left: Layout, right: Layout): boolean {
  if (left === right) return true;
  if (left.mode === 'fit') return right.mode === 'fit' && sameNode(left.root, right.root);
  return right.mode === 'stack' && sameItems(left.rows, right.rows, (a, b) => sameNode(a.node, b.node));
}

export function discardHiddenLayout(state: WorkspaceState): WorkspaceState {
  if (!state.hiddenLayout) return state;
  const { hiddenLayout: _record, ...rest } = state;
  return rest;
}

export function stillHidden(state: WorkspaceState, ids: readonly string[], spec: WorkspaceSpec): boolean {
  return ids.every(id => id !== spec.primaryId && spec.panelIds.includes(id) && intentOf(state, id)?.place.at === 'hidden');
}

/** A different placement ends the undo sequence immediately, even if a later edit moves it back. */
export function keepUnchangedHiddenLayout(before: Layout, state: WorkspaceState, spec: WorkspaceSpec): WorkspaceState {
  const record = state.hiddenLayout;
  if (!record || (sameHiddenLayout(before, state.layout) && stillHidden(state, record.hidden, spec))) return state;
  return discardHiddenLayout(state);
}
