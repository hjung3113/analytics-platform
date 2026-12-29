// useTriageQueue.ts — local reducer for the triage screen queue.
//
// State lives inside the route (component-local) because the queue is
// route-scoped. No global store needed.
//
// Exported symbols:
//   - TriageQueueState, TriageQueueAction — types for the reducer
//   - triageQueueReducer — pure reducer (export for unit-tests)
//   - initialTriageQueueState — stable initial value
//   - useTriageQueue — hook wiring useReducer + derived liveQueue

import type { VocListItem } from '@ap/feature-shared';
import { useMemo, useReducer, useState } from 'react';

// ── State shape ───────────────────────────────────────────────────────────────

export interface TriageQueueState {
  /** VOC ids that have been optimistically removed from the live queue. */
  optimisticallyRemoved: Set<string>;
}

export const initialTriageQueueState: TriageQueueState = {
  optimisticallyRemoved: new Set(),
};

// ── Actions ───────────────────────────────────────────────────────────────────

export type TriageQueueAction =
  | {
      type: 'optimistic_remove';
      vocId: string;
    }
  | {
      type: 'optimistic_restore';
      vocId: string;
    }
  | {
      type: 'expire_exclusions';
      vocIds: string[];
    };

// ── Reducer ───────────────────────────────────────────────────────────────────

export function triageQueueReducer(
  state: TriageQueueState,
  action: TriageQueueAction,
): TriageQueueState {
  switch (action.type) {
    case 'optimistic_remove': {
      const next = new Set(state.optimisticallyRemoved);
      next.add(action.vocId);
      return {
        optimisticallyRemoved: next,
      };
    }

    case 'optimistic_restore': {
      const next = new Set(state.optimisticallyRemoved);
      next.delete(action.vocId);
      return {
        optimisticallyRemoved: next,
      };
    }

    case 'expire_exclusions': {
      const next = new Set(state.optimisticallyRemoved);
      for (const vocId of action.vocIds) next.delete(vocId);
      return { ...state, optimisticallyRemoved: next };
    }

    default:
      return state;
  }
}

// ── Hook ──────────────────────────────────────────────────────────────────────

export interface UseTriageQueueResult {
  state: TriageQueueState;
  dispatch: React.Dispatch<TriageQueueAction>;
  /** Server items filtered by optimisticallyRemoved. */
  liveQueue: VocListItem[];
  /** Optimistically remove a VOC from this queue context. */
  optimisticRemove: (vocId: string) => void;
  /** Restore a previously removed VOC (undo and rollback). */
  optimisticRestore: (vocId: string) => void;
}

export function useTriageQueue(
  serverItems: VocListItem[],
  contextKey = '',
  serverSettled = false,
): UseTriageQueueResult {
  const [state, dispatch] = useReducer(triageQueueReducer, initialTriageQueueState);

  const [exclusionContext, setExclusionContext] = useState(contextKey);
  // Adjust before committing children so old exclusions never hide a new context's rows.
  // Expiring exclusions preserves the original-id undo/error path.
  if (exclusionContext !== contextKey) {
    setExclusionContext(contextKey);
    dispatch({ type: 'expire_exclusions', vocIds: [...state.optimisticallyRemoved] });
  } else if (serverSettled) {
    const serverIds = new Set(serverItems.map((voc) => voc.id));
    const absentIds = [...state.optimisticallyRemoved].filter((id) => !serverIds.has(id));
    if (absentIds.length > 0) dispatch({ type: 'expire_exclusions', vocIds: absentIds });
  }

  const liveQueue = useMemo(
    () => serverItems.filter((v) => !state.optimisticallyRemoved.has(v.id)),
    [serverItems, state.optimisticallyRemoved],
  );

  return {
    state,
    dispatch,
    liveQueue,
    optimisticRemove: (vocId) => dispatch({ type: 'optimistic_remove', vocId }),
    optimisticRestore: (vocId) => dispatch({ type: 'optimistic_restore', vocId }),
  };
}
