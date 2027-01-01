import type { SavedView, SavedViewSupport } from '@ap/contracts';
import type { SavedViewTraversal } from '../platform/contexts';
import { captureApplied, viewState, type Applied } from './capture';
import { comparableApplied, savedStateOf, setPageKeysOf, type MenuPanels } from './restore';

type Traversal =
  | { kind: 'none' }
  | { kind: 'pending'; arrival: SavedViewTraversal; binding: object }
  | { kind: 'consumed'; arrival: SavedViewTraversal };

/** `resumed`: the entry that began by bringing its tab back, also when the person goes on before the list is read. */
export type SelectionState = { entry: object | null; arrival: object | null; traversal: Traversal; resumed?: object | null };
export type SelectionArrival = {
  state: SelectionState;
  entry: object;
  /** A new object each time the screen's panels start again: another entry, Scope or a renewed session, so the view hands its own out again (#4733, #4868). */
  arrival: object;
  scope: string | null;
  traversal: SavedViewTraversal | null;
  /** A tab brought back shows its own address: a view the person changed there stays open, so a difference does not close it (#4725). */
  resumed: boolean;
  list: 'ready' | 'unavailable';
  sidebar: 'arrival' | 'none';
  /** Whether this accepted address arrived carrying a sidebar pick (the first address comparison is skipped while set, #4880). */
  picked?: boolean;
  drillPath: ReadonlySet<string>;
  anchor: string | null;
  menu: MenuPanels | null;
};
type Selected = { id: string | null; view: SavedView | null; binding: object };
type SelectionJudgement =
  | { kind: 'wait'; state: SelectionState }
  | { kind: 'clear'; state: SelectionState; delivery: 'none' | 'consider-default' }
  | { kind: 'keep'; state: SelectionState; delivery: 'none' | 'consider-default' }
  | { kind: 'keep'; state: SelectionState; delivery: 'restore'; view: Extract<SavedView, { kind: 'menu-view' }> };

/** Whether a ready list has established that the selected ID has no view (#4880). */
export function selectedViewGone(list: SelectionArrival['list'], selected: Pick<Selected, 'id' | 'view'>): boolean {
  return list === 'ready' && selected.id !== null && selected.view === null;
}

/** Whether the applied conditions are other ones than the view holds. */
export function differs(view: SavedView, applied: Applied, support: SavedViewSupport, anchor: string | null, scope: string | null, menu: MenuPanels | null): boolean {
  return viewState({
    applied: comparableApplied(view, captureApplied(applied, support)),
    saved: savedStateOf(view, support, anchor, scope, menu),
    draftDirty: [],
    setKeys: setPageKeysOf(menu),
  }).modified;
}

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
  const arriving = arrival.state.entry !== arrival.entry;
  const state = { ...arrival.state, traversal, resumed: arriving && arrival.resumed ? arrival.entry : arrival.state.resumed };
  const compares = traversal.kind === 'pending' || (arriving && state.resumed !== arrival.entry && !arrival.picked);
  const ready = arrival.list === 'ready';
  if (!support || (!ready && (traversal.kind !== 'pending' || view === null))) return { kind: 'wait', state };

  const emptied = state.arrival !== arrival.arrival;
  const handingOff = ready && (arriving || emptied) && arrival.sidebar === 'arrival';
  let mismatch = false;
  if (!handingOff && view !== null && compares) {
    const excludeDrill = traversal.kind === 'pending' && view.kind === 'menu-view'
      && traversal.arrival.departureMenuId === support.menuId && traversal.arrival.departureScopeId === arrival.scope;
    const comparison = excludeDrill ? { ...support, pageKeys: support.pageKeys.filter(key => !arrival.drillPath.has(key)) } : support;
    mismatch = differs(view, applied, comparison, arrival.anchor, arrival.scope, arrival.menu);
  }
  // A match before first entry keeps its traversal comparison until the ready list can finish entry.
  if (traversal.kind === 'pending' && (ready || !arriving || mismatch)) {
    state.traversal = { kind: 'consumed', arrival: traversal.arrival };
  }
  if (!ready) return mismatch ? { kind: 'clear', state, delivery: 'none' } : { kind: 'wait', state };

  if (handingOff) {
    if (arrival.picked) state.entry = arrival.entry;
    return { kind: 'keep', state, delivery: 'none' };
  }
  state.entry = arrival.entry;
  state.arrival = arrival.arrival;
  if (selectedViewGone(arrival.list, selected) || (selected.id !== null && mismatch)) {
    return { kind: 'clear', state, delivery: arriving && !arrival.picked ? 'consider-default' : 'none' };
  }
  if ((arriving || emptied) && view?.kind === 'menu-view' && view.menuSchemaVersion === support.menuSchemaVersion) {
    return { kind: 'keep', state, delivery: 'restore', view };
  }
  return { kind: 'keep', state, delivery: arriving && !arrival.picked && view === null ? 'consider-default' : 'none' };
}
