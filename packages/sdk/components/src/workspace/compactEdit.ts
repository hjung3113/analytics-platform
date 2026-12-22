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
