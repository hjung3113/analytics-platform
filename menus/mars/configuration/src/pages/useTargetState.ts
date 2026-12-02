import { useReducer } from 'react';
import { nextTargetState, PENDING_TARGET } from './target-state';

export function useTargetState(contextKey: string) {
  const [target, dispatch] = useReducer(nextTargetState, { contextKey, state: PENDING_TARGET });
  // Consumers render before the matrix can dispatch an answer for the new Context.
  const state = target.contextKey === contextKey ? target.state : PENDING_TARGET;
  return { state, dispatch };
}
