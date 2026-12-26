// useComposerDraft — per-(vocId, surface) draft state with reducer.
//
// C5.1 (slice3 #21)
// REV-1 #7: stores TipTapDoc | null per surface so drafts survive tab switches.
// REV-2 #7: vocId is part of the reducer state. When the consumer passes a new
//   vocId, the hook returns a synchronous fresh state for THIS render — so
//   children consuming `state` directly see empty drafts immediately, not the
//   prior VOC's stale drafts. The stored reducer state catches up via a
//   self-dispatched RESET in the same pass.
// Spec: PLAN-21-SUBCHUNKS.md C5.1
// Prototype ref: docs/design/history/feedbackops-prototype/screen-voc.jsx:400-470

import type { TipTapDoc } from '@ap/ui';
import { useCallback, useReducer } from 'react';
import { areDraftDocsEqual } from '../../cross-system/progress-notes/useDraftSendRevision';

export type ComposerSurface = 'public' | 'reply' | 'internal';

// REV-1 #7: draft values are TipTapDoc | null (not string) so rich content is preserved.
interface DraftState {
  vocId: string;
  generation: number;
  public: TipTapDoc | null;
  reply: TipTapDoc | null;
  internal: TipTapDoc | null;
}

type DraftAction =
  | { type: 'SET'; surface: ComposerSurface; value: TipTapDoc | null }
  | { type: 'CLEAR'; surface: ComposerSurface }
  | {
      type: 'CLEAR_IF_MATCHES';
      surface: ComposerSurface;
      sentDoc: TipTapDoc;
      expectedVocId: string;
      expectedGeneration: number;
    }
  | { type: 'CLEAR_ALL' }
  | { type: 'RESET_FOR_VOC'; vocId: string };

function makeInitial(vocId: string, generation = 0): DraftState {
  return { vocId, generation, public: null, reply: null, internal: null };
}

function draftReducer(state: DraftState, action: DraftAction): DraftState {
  switch (action.type) {
    case 'SET':
      return { ...state, [action.surface]: action.value };
    case 'CLEAR':
      return { ...state, [action.surface]: null };
    case 'CLEAR_IF_MATCHES':
      return state.vocId === action.expectedVocId &&
        state.generation === action.expectedGeneration &&
        areDraftDocsEqual(state[action.surface], action.sentDoc)
        ? { ...state, [action.surface]: null }
        : state;
    case 'CLEAR_ALL':
      return {
        ...state,
        generation: state.generation + 1,
        public: null,
        reply: null,
        internal: null,
      };
    case 'RESET_FOR_VOC':
      // Idempotent — if the reducer has already absorbed the new vocId, no-op.
      if (state.vocId === action.vocId) return state;
      return makeInitial(action.vocId, state.generation + 1);
    default:
      return state;
  }
}

// Public surface for the hook — the same shape the original implementation
// returned (with `state` flattened to the three surfaces consumers expect).
export interface ComposerDraftHandle {
  getDraft: (surface: ComposerSurface) => TipTapDoc | null;
  setDraft: (surface: ComposerSurface, value: TipTapDoc | null) => void;
  clearDraft: (surface: ComposerSurface, sentDoc?: TipTapDoc | null) => void;
  clearAll: () => void;
  state: { public: TipTapDoc | null; reply: TipTapDoc | null; internal: TipTapDoc | null };
}

/**
 * Keyed by vocId. When vocId changes the state seen by the current render is
 * reset synchronously — children consuming `state` directly observe empty
 * drafts on the same render, not on the next one (REV-2 #7).
 */
export function useComposerDraft(vocId: string): ComposerDraftHandle {
  const [stored, dispatch] = useReducer(draftReducer, vocId, (id) => makeInitial(id));

  // Synchronously derive the state visible to consumers on THIS render. If the
  // stored reducer state still references the prior vocId (CLEAR_ALL hasn't
  // landed yet), expose fresh empty drafts so children never see stale data
  // on the first render with a new vocId.
  const effective: DraftState =
    stored.vocId === vocId ? stored : makeInitial(vocId, stored.generation + 1);
  if (stored.vocId !== vocId) {
    // Schedule the reducer catch-up. React de-duplicates by reference so this
    // doesn't loop — the next render reads stored.vocId === vocId and skips.
    dispatch({ type: 'RESET_FOR_VOC', vocId });
  }

  const getDraft = useCallback(
    (surface: ComposerSurface): TipTapDoc | null => effective[surface],
    [effective],
  );

  const setDraft = useCallback((surface: ComposerSurface, value: TipTapDoc | null) => {
    dispatch({ type: 'SET', surface, value });
  }, []);

  const expectedGeneration = effective.generation;
  const clearDraft = useCallback(
    (surface: ComposerSurface, sentDoc?: TipTapDoc | null) => {
      if (sentDoc) {
        dispatch({
          type: 'CLEAR_IF_MATCHES',
          surface,
          sentDoc,
          expectedVocId: vocId,
          expectedGeneration,
        });
      } else {
        dispatch({ type: 'CLEAR', surface });
      }
    },
    [vocId, expectedGeneration],
  );

  const clearAll = useCallback(() => {
    dispatch({ type: 'CLEAR_ALL' });
  }, []);

  return {
    getDraft,
    setDraft,
    clearDraft,
    clearAll,
    state: { public: effective.public, reply: effective.reply, internal: effective.internal },
  };
}
