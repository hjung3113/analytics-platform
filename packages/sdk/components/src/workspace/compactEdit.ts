import { activate } from '../dock/engine/edit';
import { normalizeTree } from '../dock/engine/normalize';
import { groups, panelOrder } from '../dock/engine/tree';
import { dockRoot } from '../dock/workspaceGeometry';
import { sameArrangement } from './state/arrangement';
import type { WorkspacePreset, WorkspaceState } from './state/types';

/** The compact arrangement as declared; `key` tells an unchanged declaration without comparing trees. */
export type CompactArrangement = { key: string; declared: WorkspacePreset };
/** The user's edit of the compact arrangement, with the declaration it belongs to. */
export type CompactEdit = { arrangement: CompactArrangement; state: WorkspaceState };

/** The edited compact state while `arrangement` is still the one the user edited, panels that came or went aside. */
export function compactStateOf(edit: CompactEdit | null, arrangement: CompactArrangement | null): WorkspaceState | null {
  if (!edit || !arrangement) return null;
  return edit.arrangement.key === arrangement.key || sameArrangement(edit.arrangement.declared, arrangement.declared) ? edit.state : null;
}

/**
 * The newly declared arrangement with the front tabs of `edit`, and nothing else of it. Among several former front panels in one new group, one the
 * user brought to the front (differing from its old declaration's active tab) wins; ties follow the new group's declared order.
 */
export function carryCompactFronts(edit: CompactEdit, declared: WorkspaceState): WorkspaceState {
  const oldRoot = dockRoot(edit.state.layout);
  const oldFronts = new Set(groups(oldRoot).map(group => group.active));
  const oldDeclaredRoot = normalizeTree(edit.arrangement.declared.layout, new Set(panelOrder(oldRoot)));
  const oldDeclaredFronts = new Set(oldDeclaredRoot ? groups(oldDeclaredRoot).map(group => group.active) : []);
  const chosenFronts = new Set([...oldFronts].filter(id => !oldDeclaredFronts.has(id)));

  let layout = declared.layout;
  for (const group of groups(dockRoot(declared.layout))) {
    const winner = group.panels.find(id => chosenFronts.has(id))
      ?? group.panels.find(id => oldFronts.has(id));
    if (winner !== undefined && winner !== group.active) {
      layout = activate(layout, winner);
    }
  }
  return layout === declared.layout ? declared : { ...declared, layout };
}
