import { useLayoutEffect, useReducer, type Dispatch } from 'react';
import { axisQueryStateOn, membershipEquipment, nextTargetTracks, pendingTargetTracks, targetStateOn, type TargetAxis, type TargetInput, type TargetSource, type TargetTracks } from './target-state';

/**
 * The page's target tracks, and the unit list its page keys are checked against: the list the axis's own query answered
 * under this Context. A unit list stands under every request, so it is read without one; the page needs it before it can
 * build the requests (it bounds the value filters a request carries).
 */
export function useTargetTracks(contextKey: string, axis: TargetAxis) {
  const [tracks, dispatch] = useReducer(nextTargetTracks, contextKey, pendingTargetTracks);
  return { tracks, dispatch, memberEquipment: membershipEquipment(axisQueryStateOn(tracks, contextKey, axis), axis) };
}

/**
 * `state` is the axis's target state (trends, matrix, display). `axisState` is the state of the axis's own query, the
 * evidence for a link's page keys. Both are read per axis, per Context and per request at render: no consumer sees a state
 * from a source that is off or from another Context, or a refusal that answered another request of its source.
 */
export function useTargetState(
  { tracks, dispatch }: { tracks: TargetTracks; dispatch: Dispatch<TargetInput> },
  contextKey: string, axis: TargetAxis, request: Readonly<Record<TargetSource, string>>,
) {
  const { tree, pivot } = request;
  // The matrix dispatches its answers, but it is not mounted while a page key is rejected. An input without answers still
  // moves the tracks to the current Context, axis and requests, so a pivot state ends when the pivot goes off even then, and
  // a refusal ends when its source is asked another request. The matrix's layout effect runs first; after its dispatch this
  // one changes nothing.
  useLayoutEffect(() => {
    dispatch({ contextKey, axis, tree: null, pivot: null, request: { tree, pivot } });
  }, [dispatch, contextKey, axis, tree, pivot]);
  return {
    state: targetStateOn(tracks, contextKey, axis, request),
    axisState: axisQueryStateOn(tracks, contextKey, axis, request),
  };
}
