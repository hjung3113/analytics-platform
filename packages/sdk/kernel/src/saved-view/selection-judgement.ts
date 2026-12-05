import type { MenuView, SavedView, SavedViewSupport } from '@ap/contracts';
import type { SavedViewTraversal } from '../platform/contexts';
import { captureApplied, viewState, type Applied } from './capture';
import { comparableApplied, savedStateOf } from './restore';

type Traversal =
  | { kind: 'none' }
  | { kind: 'pending'; arrival: SavedViewTraversal; binding: object }
  | { kind: 'consumed'; arrival: SavedViewTraversal };

export type SelectionState = { entry: object | null; scope: string | null; traversal: Traversal };
export type SelectionArrival = {
  state: SelectionState;
  entry: object;
  scope: string | null;
  traversal: SavedViewTraversal | null;
  list: 'ready' | 'unavailable';
  sidebar: 'arrival' | 'none';
  drillPath: ReadonlySet<string>;
  anchor: string | null;
};
type Selected = { id: string | null; view: SavedView | null; binding: object };
type SelectionJudgement =
  | { kind: 'wait'; state: SelectionState }
  | { kind: 'clear'; state: SelectionState; delivery: 'none' | 'consider-default' }
  | { kind: 'keep'; state: SelectionState; delivery: 'none' | 'consider-default' }
  | { kind: 'keep'; state: SelectionState; delivery: 'restore'; view: MenuView };

function bindTraversal(previous: Traversal, arrival: SelectionArrival['traversal'], binding: object): Traversal {
  if (arrival === null) return { kind: 'none' };
  if (previous.kind === 'none' || previous.arrival !== arrival) return { kind: 'pending', arrival, binding };
  // A new pick or clear ends the exception even when the ID stayed the same.
  if (previous.kind === 'pending' && previous.binding !== binding) return { kind: 'consumed', arrival };
  return previous;
}

export function judgeSelection(selected: Selected, applied: Applied, support: SavedViewSupport | undefined, arrival: SelectionArrival): SelectionJudgement {
  const { view } = selected;
  const traversal = bindTraversal(arrival.state.traversal, arrival.traversal, selected.binding);
  const state = { ...arrival.state, traversal };
  const arriving = state.entry !== arrival.entry;
  const ready = arrival.list === 'ready';
  if (!support || (!ready && (traversal.kind !== 'pending' || view === null))) return { kind: 'wait', state };

  const handingOff = ready && arriving && arrival.sidebar === 'arrival';
  let mismatch = false;
  if (!handingOff && view !== null && (arriving || traversal.kind === 'pending')) {
    const excludeDrill = traversal.kind === 'pending' && view.kind === 'menu-view'
      && traversal.arrival.departureMenuId === support.menuId && traversal.arrival.departureScopeId === arrival.scope;
    const comparison = excludeDrill ? { ...support, pageKeys: support.pageKeys.filter(key => !arrival.drillPath.has(key)) } : support;
    mismatch = viewState({
      applied: comparableApplied(view, captureApplied(applied, comparison)),
      saved: savedStateOf(view, comparison, arrival.anchor, arrival.scope),
      draftDirty: [],
    }).modified;
  }
  // A match before first entry keeps its traversal comparison until the ready list can finish entry.
  if (traversal.kind === 'pending' && (ready || !arriving || mismatch)) {
    state.traversal = { kind: 'consumed', arrival: traversal.arrival };
  }
  if (!ready) return mismatch ? { kind: 'clear', state, delivery: 'none' } : { kind: 'wait', state };

  const scopeChanged = state.scope !== arrival.scope;
  state.entry = arrival.entry;
  state.scope = arrival.scope;
  if (handingOff) return { kind: 'keep', state, delivery: 'none' };
  if (selected.id !== null && (view === null || mismatch)) {
    return { kind: 'clear', state, delivery: arriving ? 'consider-default' : 'none' };
  }
  if ((arriving || scopeChanged) && view?.kind === 'menu-view' && view.menuSchemaVersion === support.menuSchemaVersion) {
    return { kind: 'keep', state, delivery: 'restore', view };
  }
  return { kind: 'keep', state, delivery: arriving && view === null ? 'consider-default' : 'none' };
}
