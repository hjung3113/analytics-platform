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
/** Only the front panel IDs of a compact edit: each group's active panel and the subset the user brought to the front. */
export type CompactFronts = { readonly fronts: readonly string[]; readonly chosen: readonly string[] };

/** The edited compact state while `arrangement` is still the one the user edited, panels that came or went aside. */
export function compactStateOf(edit: CompactEdit | null, arrangement: CompactArrangement | null): WorkspaceState | null {
  if (!edit || !arrangement) return null;
  return edit.arrangement.key === arrangement.key || sameArrangement(edit.arrangement.declared, arrangement.declared) ? edit.state : null;
}

/** Front panel IDs of `edit`, and which of them differ from `edit.arrangement`'s declared active tabs. */
export function compactFrontsOf(edit: CompactEdit): CompactFronts {
  const oldRoot = dockRoot(edit.state.layout);
  const fronts = groups(oldRoot).map(group => group.active);
  const oldDeclaredRoot = normalizeTree(edit.arrangement.declared.layout, new Set(panelOrder(oldRoot)));
  const oldDeclaredFronts = new Set(oldDeclaredRoot ? groups(oldDeclaredRoot).map(group => group.active) : []);
  const chosen = fronts.filter(id => !oldDeclaredFronts.has(id));
  return { fronts, chosen };
}

/**
 * `declared` with the front tabs of `kept`, and nothing else of the previous arrangement. Among several former front panels in one group, one the
 * user brought to the front (`chosen`) wins; ties follow the new group's declared order.
 */
export function applyCompactFronts(kept: CompactFronts, declared: WorkspaceState): WorkspaceState {
  const oldFronts = new Set(kept.fronts);
  const chosenFronts = new Set(kept.chosen);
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

/**
 * The newly declared arrangement with the front tabs of `edit`, and nothing else of it. Among several former front panels in one new group, one the
 * user brought to the front (differing from its old declaration's active tab) wins; ties follow the new group's declared order.
 */
export function carryCompactFronts(edit: CompactEdit, declared: WorkspaceState): WorkspaceState {
  return applyCompactFronts(compactFrontsOf(edit), declared);
}
