import { useLayoutEffect, useReducer, type Dispatch } from 'react';
import { axisQueryStateOn, membershipEquipment, nextTargetTracks, pendingTargetTracks, targetStateOn, type MatrixAnswer, type TargetAxis, type TargetInput, type TargetSource, type TargetTracks } from './target-state';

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
export function targetStates(tracks: TargetTracks, contextKey: string, axis: TargetAxis, request: Readonly<Record<TargetSource, string>>) {
  return {
    state: targetStateOn(tracks, contextKey, axis, request),
    axisState: axisQueryStateOn(tracks, contextKey, axis, request),
  };
}

/**
 * Gives the tracks what the page's two matrix queries answer now (`useMatrixQueries`), before paint. It is the one
 * dispatch: an input whose answers are null (a query that is off, loading, or not asked while a page-key warning shows)
 * still moves the tracks to the current Context, axis and requests, so a pivot state ends when the pivot goes off, and a
 * refusal ends when its source is asked another request.
 */
export function useTargetAnswers(
  dispatch: Dispatch<TargetInput>, contextKey: string, axis: TargetAxis,
  request: Readonly<Record<TargetSource, string>>, answers: Readonly<Record<TargetSource, MatrixAnswer>>,
) {
  const { tree, pivot } = request;
  const { tree: treeAnswer, pivot: pivotAnswer } = answers;
  useLayoutEffect(() => {
    dispatch({ contextKey, axis, tree: treeAnswer, pivot: pivotAnswer, request: { tree, pivot } });
  }, [dispatch, contextKey, axis, treeAnswer, pivotAnswer, tree, pivot]);
}
