import { useLayoutEffect, useReducer } from 'react';
import { nextTargetState, PENDING_TARGET, type TargetAxis } from './target-state';

export function useTargetState(contextKey: string, axis: TargetAxis) {
  const [target, dispatch] = useReducer(nextTargetState, { contextKey, state: PENDING_TARGET });
  // The matrix dispatches its answers, but it is not mounted while a page key is rejected, and the page-key check itself
  // reads this state. An input without answers still drops a state whose source the current axis turned off, so the page
  // cannot stay on it. The matrix's layout effect runs first; after its dispatch this one changes nothing.
  useLayoutEffect(() => {
    dispatch({ contextKey, axis, tree: null, pivot: null });
  }, [contextKey, axis]);
  // Consumers render before the matrix can dispatch an answer for the new Context.
  const state = target.contextKey === contextKey ? target.state : PENDING_TARGET;
  return { state, dispatch };
}
