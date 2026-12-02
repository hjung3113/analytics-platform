import { useLayoutEffect, useReducer } from 'react';
import { nextTargetTracks, pendingTargetTracks, targetStateOn, type TargetAxis } from './target-state';

export function useTargetState(contextKey: string, axis: TargetAxis) {
  const [tracks, dispatch] = useReducer(nextTargetTracks, contextKey, pendingTargetTracks);
  // The matrix dispatches its answers, but it is not mounted while a page key is rejected. An input without answers still
  // moves the tracks to the current Context and axis, so a pivot state ends when the pivot goes off even then, and does
  // not come back when the axis returns. The matrix's layout effect runs first; after its dispatch this one changes nothing.
  useLayoutEffect(() => {
    dispatch({ contextKey, axis, tree: null, pivot: null });
  }, [contextKey, axis]);
  // Read per axis and per Context at render: no consumer sees a state from a source that is off, or from another Context.
  return { state: targetStateOn(tracks, contextKey, axis), dispatch };
}
