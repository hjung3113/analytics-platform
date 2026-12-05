import { useMemo, useReducer } from 'react';

export type Selection = { from: string; to: string };
export type ClipNotice = 'partial' | 'outside';
/** What `clipToPeriod` decided: the range that survives (null = nothing selected) and the notice to show. */
export type ClipResult = { range: Selection | null; notice: ClipNotice | null };
type Zoom = [number, number];

type RangeState = {
  selection: Selection | null;
  preview: Selection | null;
  zoom: Zoom;
  clipNotice: ClipNotice | null;
  rangeDraft: Selection | null;
  brushMode: boolean;
};

type RangeAction =
  | { type: 'buttonReset' }
  /** A snapped time range (brush or commit). null = the snap failed: only an open confirm is dropped. */
  | { type: 'snapSelect'; result: ClipResult | null }
  /** A category brush. null = invalid bounds: the selection stays. */
  | { type: 'categorySelect'; range: Selection | null }
  | { type: 'clear' }
  /** The data under a kept selection changed: the re-fitted selection and confirm (null = gone). */
  | { type: 'refit'; selection: Selection | null; preview: Selection | null; notice: ClipNotice | null; keepDraft?: boolean }
  | { type: 'preview'; range: Selection | null }
  | { type: 'draft'; range: Selection | null }
  | { type: 'zoom'; range: Zoom }
  | { type: 'zoomIn' }
  | { type: 'zoomOut' }
  | { type: 'pan'; direction: -1 | 1 }
  | { type: 'toggleBrush' }
  /** Compare turned on: re-clip whichever of selection/preview exists. */
  | { type: 'compareClip'; result: ClipResult };

const initialState: RangeState = { selection: null, preview: null, zoom: [0, 100], clipNotice: null, rangeDraft: null, brushMode: false };

function reduce(state: RangeState, action: RangeAction): RangeState {
  switch (action.type) {
    case 'buttonReset':
      return { ...initialState, zoom: [0, 100] };
    case 'snapSelect':
      if (!action.result) return { ...state, preview: null };
      return { ...state, selection: action.result.range, clipNotice: action.result.notice, preview: null, rangeDraft: null };
    case 'categorySelect':
      return { ...state, selection: action.range ?? state.selection, clipNotice: null, rangeDraft: null, preview: null };
    case 'clear':
      return { ...state, selection: null, clipNotice: null, rangeDraft: null };
    case 'refit':
      return { ...state, selection: action.selection, preview: action.preview, clipNotice: action.notice ?? (action.selection ? state.clipNotice : null), rangeDraft: action.keepDraft ? state.rangeDraft : null };
    case 'preview':
      return { ...state, preview: action.range };
    case 'draft':
      return { ...state, rangeDraft: action.range };
    case 'zoom':
      return { ...state, zoom: action.range };
    case 'zoomIn': {
      const [a, b] = state.zoom;
      const q = (b - a) / 4;
      return { ...state, zoom: [a + q, b - q] };
    }
    case 'zoomOut': {
      const [a, b] = state.zoom;
      const width = Math.min(100, (b - a) * 2);
      const start = Math.max(0, Math.min(100 - width, (a + b - width) / 2));
      return { ...state, zoom: [start, start + width] };
    }
    case 'pan': {
      const [a, b] = state.zoom;
      const start = Math.max(0, Math.min(100 - (b - a), a + action.direction * (b - a) / 2));
      return { ...state, zoom: [start, start + (b - a)] };
    }
    case 'toggleBrush':
      return { ...state, brushMode: !state.brushMode };
    case 'compareClip':
      return {
        ...state,
        selection: state.selection ? action.result.range : state.selection,
        preview: state.preview ? action.result.range : state.preview,
        clipNotice: action.result.notice,
        rangeDraft: null,
      };
  }
}

type OwnedRange = { key: string; state: RangeState };
type OwnedAction = { key: string; change: RangeAction } | { reset: OwnedRange };

function reduceOwnedRange(owned: OwnedRange, action: OwnedAction): OwnedRange {
  if ('reset' in action) return action.reset;
  if (action.key !== owned.key) return owned;
  return { key: owned.key, state: reduce(owned.state, action.change) };
}

/**
 * The chart's range state (selection, confirm preview, zoom, clip notice, start/end draft, brush mode).
 * Compound transitions keep the related fields together. Context reset keeps brush mode; the Reset button clears it.
 * Closing the annotation editor and the point menu is the caller's job, in the same handler.
 */
export function useChartRange(key = '') {
  const [owned, dispatchOwned] = useReducer(reduceOwnedRange, { key, state: initialState });
  const current = owned.key === key;
  const state: RangeState = current ? owned.state : { ...initialState, zoom: [0, 100], brushMode: owned.state.brushMode };
  if (!current) dispatchOwned({ reset: { key, state } });
  const actions = useMemo(() => {
    const dispatch = (change: RangeAction) => dispatchOwned({ key, change });
    return {
      buttonReset: () => dispatch({ type: 'buttonReset' }),
      snapSelect: (result: ClipResult | null) => dispatch({ type: 'snapSelect', result }),
      categorySelect: (range: Selection | null) => dispatch({ type: 'categorySelect', range }),
      clear: () => dispatch({ type: 'clear' }),
      // `keepDraft`: a ranked category axis (categoryTopN) re-checks the draft's endpoints itself, so a still-valid draft survives the refit.
      refit: (selection: Selection | null, preview: Selection | null, notice: ClipNotice | null, keepDraft?: boolean) => dispatch({ type: 'refit', selection, preview, notice, keepDraft }),
      setPreview: (range: Selection | null) => dispatch({ type: 'preview', range }),
      setDraft: (range: Selection | null) => dispatch({ type: 'draft', range }),
      setZoom: (range: Zoom) => dispatch({ type: 'zoom', range }),
      zoomIn: () => dispatch({ type: 'zoomIn' }),
      zoomOut: () => dispatch({ type: 'zoomOut' }),
      pan: (direction: -1 | 1) => dispatch({ type: 'pan', direction }),
      toggleBrush: () => dispatch({ type: 'toggleBrush' }),
      compareClip: (result: ClipResult) => dispatch({ type: 'compareClip', result }),
    };
  }, [key]);
  return { state, actions };
}
