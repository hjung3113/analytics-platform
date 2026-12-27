import { activate } from '../dock/engine/edit';
import { groups } from '../dock/engine/tree';
import { dockRoot } from '../dock/workspaceGeometry';
import { sameArrangement } from './state/arrangement';
import type { Command, WorkspacePreset, WorkspaceState } from './state/types';

/** The compact arrangement as declared; `key` tells an unchanged declaration without comparing trees. */
export type CompactArrangement = { key: string; declared: WorkspacePreset };
/**
 * The user's edit of the compact arrangement, with the declaration it belongs to, the panels the user brought to the front (`chosen`),
 * and whether its front tabs carry forward (`carryFronts`: false after «기본 배치» when the reset state still differs from `derived`).
 */
export type CompactEdit = {
  arrangement: CompactArrangement;
  state: WorkspaceState;
  chosen: readonly string[];
  carryFronts: boolean;
};
/** Only the front panel IDs of a compact edit: each group's active panel and the subset the user brought to the front. */
export type CompactFronts = { readonly fronts: readonly string[]; readonly chosen: readonly string[] };

/** The edited compact state while `arrangement` is still the one the user edited, panels that came or went aside. */
export function compactStateOf(edit: CompactEdit | null, arrangement: CompactArrangement | null): WorkspaceState | null {
  if (!edit || !arrangement) return null;
  return edit.arrangement.key === arrangement.key || sameArrangement(edit.arrangement.declared, arrangement.declared) ? edit.state : null;
}

const frontsOf = (state: WorkspaceState): readonly string[] => groups(dockRoot(state.layout)).map(group => group.active);

/** Keeps only the `chosen` IDs that are still in front of a group in `state`. */
export function survivingCompactChosen(chosen: readonly string[], state: WorkspaceState): readonly string[] {
  if (chosen.length === 0) return [];
  const chosenSet = new Set(chosen);
  return frontsOf(state).filter(id => chosenSet.has(id));
}

/** Updates `chosen` after applying `commands` to produce `next`. */
export function nextCompactChosen(previous: readonly string[], commands: readonly Command[], next: WorkspaceState): readonly string[] {
  if (commands.some(command => command.type === 'reset')) return [];
  const kept = new Set(previous);
  for (const command of commands) {
    if (command.type === 'activate' || command.type === 'show') kept.add(command.panelId);
    else if (command.type === 'engineEdit' && command.edit.kind === 'activate') kept.add(command.edit.panelId);
  }
  return frontsOf(next).filter(id => kept.has(id));
}

/** Front panel IDs of `edit`, and the surviving subset the user brought to the front. */
export function compactFrontsOf(edit: CompactEdit): CompactFronts {
  const fronts = frontsOf(edit.state);
  const chosenSet = new Set(edit.chosen);
  return { fronts, chosen: fronts.filter(id => chosenSet.has(id)) };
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
 * user brought to the front wins; ties follow the new group's declared order.
 */
export function carryCompactFronts(edit: CompactEdit, declared: WorkspaceState): WorkspaceState {
  return applyCompactFronts(compactFrontsOf(edit), declared);
}
