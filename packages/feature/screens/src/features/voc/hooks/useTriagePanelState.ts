// useTriagePanelState.ts — per-VOC dirty tracking reducer.
//
// Keeps only the fields a person changed, keyed by voc.id, and derives
// `panelState` and `dirty` during render against the latest voc baseline.
// Owned by VocTriageScreen so kept values outlive TriagePanel unmounts.

import type { VocListItem } from '@ap/feature-shared';
import { useCallback, useReducer } from 'react';

// ── State shape ───────────────────────────────────────────────────────────────

export interface TriagePanelLocalState {
  severity: string | null;
  ownerUserId: string | null;
  ownerTeamId: string | null;
  analyticsAreaId: string | null;
}

type TriagePanelDraft = Partial<TriagePanelLocalState>;
type DraftsByVocId = Readonly<Record<string, TriagePanelDraft>>;

// ── Actions ───────────────────────────────────────────────────────────────────

export type TriagePanelAction =
  | { type: 'set_severity'; severity: string | null }
  | { type: 'set_owner'; ownerUserId: string | null; ownerTeamId: string | null }
  | { type: 'set_analytics_area'; analyticsAreaId: string | null };

type DraftsAction =
  | { type: 'pick'; vocId: string; baseline: TriagePanelLocalState; picked: TriagePanelDraft }
  | { type: 'clear'; vocId: string };

// ── Reducer ───────────────────────────────────────────────────────────────────

function draftsReducer(drafts: DraftsByVocId, action: DraftsAction): DraftsByVocId {
  if (action.type === 'clear') {
    if (!(action.vocId in drafts)) return drafts;
    const { [action.vocId]: _cleared, ...rest } = drafts;
    return rest;
  }
  const { vocId, baseline, picked } = action;
  const draft: TriagePanelDraft = { ...drafts[vocId], ...picked };
  // Set back to the saved value: no longer a change, so it follows the saved value again. The owner's two fields go together.
  const keys = Object.keys(picked) as (keyof TriagePanelLocalState)[];
  if (keys.every((key) => picked[key] === baseline[key])) {
    for (const key of keys) delete draft[key];
  }
  return { ...drafts, [vocId]: draft };
}

function vocToBaseline(voc: VocListItem): TriagePanelLocalState {
  return {
    severity: voc.severity ?? null,
    ownerUserId: voc.owner_user_id ?? null,
    ownerTeamId: voc.owner_team_id ?? null,
    analyticsAreaId: voc.analytics_area_id ?? null,
  };
}

// ── Hook ──────────────────────────────────────────────────────────────────────

export interface UseTriagePanelStateResult {
  panelState: TriagePanelLocalState;
  baseline: TriagePanelLocalState;
  dispatch: (action: TriagePanelAction) => void;
  clearVoc: (vocId: string) => void;
  keptVocIds: readonly string[];
  dirty: boolean;
}

export interface UseTriagePanelStateNullableResult {
  panelState: TriagePanelLocalState | null;
  baseline: TriagePanelLocalState | null;
  dispatch: (action: TriagePanelAction) => void;
  clearVoc: (vocId: string) => void;
  keptVocIds: readonly string[];
  dirty: boolean;
}

export function useTriagePanelState(voc: VocListItem): UseTriagePanelStateResult;
export function useTriagePanelState(voc: VocListItem | null): UseTriagePanelStateNullableResult;
export function useTriagePanelState(
  voc: VocListItem | null,
): UseTriagePanelStateResult | UseTriagePanelStateNullableResult {
  const [drafts, updateDrafts] = useReducer(draftsReducer, {});

  const dispatch = useCallback(
    (action: TriagePanelAction) => {
      if (voc === null) return;
      const { type: _type, ...picked } = action;
      updateDrafts({ type: 'pick', vocId: voc.id, baseline: vocToBaseline(voc), picked });
    },
    [voc],
  );

  const clearVoc = useCallback((vocId: string) => {
    updateDrafts({ type: 'clear', vocId });
  }, []);

  const keptVocIds = Object.keys(drafts);

  if (voc === null) {
    return { panelState: null, baseline: null, dispatch, clearVoc, keptVocIds, dirty: false };
  }

  const baseline = vocToBaseline(voc);
  const panelState = { ...baseline, ...drafts[voc.id] };
  const dirty =
    panelState.severity !== baseline.severity ||
    panelState.ownerUserId !== baseline.ownerUserId ||
    panelState.ownerTeamId !== baseline.ownerTeamId ||
    panelState.analyticsAreaId !== baseline.analyticsAreaId;

  return { panelState, baseline, dispatch, clearVoc, keptVocIds, dirty };
}
