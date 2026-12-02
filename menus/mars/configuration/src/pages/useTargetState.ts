import { useLayoutEffect, useReducer } from 'react';
import { axisQueryStateOn, nextTargetTracks, pendingTargetTracks, targetStateOn, type TargetAxis } from './target-state';

/**
 * `state` is the axis's target state (trends, matrix, display). `axisState` is the state of the axis's own query, the
 * evidence for a link's page keys. Both are read per axis, per Context and per request at render: no consumer sees a state
 * from a source that is off or from another Context, or a refusal that answered another request.
 */
export function useTargetState(contextKey: string, axis: TargetAxis, request: string) {
  const [tracks, dispatch] = useReducer(nextTargetTracks, contextKey, pendingTargetTracks);
  // The matrix dispatches its answers, but it is not mounted while a page key is rejected. An input without answers still
  // moves the tracks to the current Context, axis and request, so a pivot state ends when the pivot goes off even then, and
  // a refusal ends when another request is asked. The matrix's layout effect runs first; after its dispatch this one
  // changes nothing.
  useLayoutEffect(() => {
    dispatch({ contextKey, axis, tree: null, pivot: null, request });
  }, [contextKey, axis, request]);
  return {
    state: targetStateOn(tracks, contextKey, axis, request),
    axisState: axisQueryStateOn(tracks, contextKey, axis, request),
    dispatch,
  };
}
