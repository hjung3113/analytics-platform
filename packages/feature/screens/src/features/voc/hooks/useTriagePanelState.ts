// useTriagePanelState.ts — per-VOC dirty tracking reducer.
//
// Keeps only the fields a person changed, keyed by voc.id, and derives
// `panelState` and `dirty` during render against the latest voc baseline.
// Owned by TriageScreen so kept values outlive VocTriageScreen loading views
// and TriagePanel unmounts.

import type { VocListItem } from '@ap/feature-shared';
import { useCallback, useMemo, useReducer } from 'react';

// ── State shape ───────────────────────────────────────────────────────────────

export interface TriagePanelLocalState {
  severity: string | null;
  ownerUserId: string | null;
  ownerTeamId: string | null;
  analyticsAreaId: string | null;
}

type TriagePanelDraft = Partial<TriagePanelLocalState>;
type DraftsByVocId = Readonly<Record<string, TriagePanelDraft>>;

interface TakenDraft {
  token: object;
  draft: TriagePanelDraft;
}

type TakenByVocId = Readonly<Record<string, TakenDraft>>;

interface DraftsState {
  drafts: DraftsByVocId;
  taken: TakenByVocId;
}

const EMPTY_STATE: DraftsState = { drafts: {}, taken: {} };

function omitKey<T>(record: Readonly<Record<string, T>>, key: string): Readonly<Record<string, T>> {
  const { [key]: _removed, ...rest } = record;
  return rest;
}

// ── Actions ───────────────────────────────────────────────────────────────────

export type TriagePanelAction =
  | { type: 'set_severity'; severity: string | null }
  | { type: 'set_owner'; ownerUserId: string | null; ownerTeamId: string | null }
  | { type: 'set_analytics_area'; analyticsAreaId: string | null };

type DraftsAction =
  | { type: 'pick'; vocId: string; baseline: TriagePanelLocalState; picked: TriagePanelDraft }
  | { type: 'take'; vocId: string; token: object }
  | { type: 'restore'; vocId: string; token: object }
  | { type: 'discard'; vocId: string; token: object }
  | { type: 'drop_voc'; vocId: string }
  | { type: 'drop_all' };

// ── Reducer ───────────────────────────────────────────────────────────────────

function draftsReducer(state: DraftsState, action: DraftsAction): DraftsState {
  switch (action.type) {
    case 'drop_all': {
      if (Object.keys(state.drafts).length === 0 && Object.keys(state.taken).length === 0) {
        return state;
      }
      return EMPTY_STATE;
    }
    case 'drop_voc': {
      const hasDraft = action.vocId in state.drafts;
      const hasTaken = action.vocId in state.taken;
      if (!hasDraft && !hasTaken) return state;
      return {
        drafts: hasDraft ? omitKey(state.drafts, action.vocId) : state.drafts,
        taken: hasTaken ? omitKey(state.taken, action.vocId) : state.taken,
      };
    }
    case 'take': {
      const draft = state.drafts[action.vocId];
      const hasDraft = draft !== undefined && Object.keys(draft).length > 0;
      const hasTaken = action.vocId in state.taken;
      if (!hasDraft && !hasTaken) return state;
      return {
        drafts: hasDraft ? omitKey(state.drafts, action.vocId) : state.drafts,
        taken: hasDraft
          ? { ...state.taken, [action.vocId]: { token: action.token, draft } }
          : omitKey(state.taken, action.vocId),
      };
    }
    case 'discard': {
      if (state.taken[action.vocId]?.token !== action.token) return state;
      return { drafts: state.drafts, taken: omitKey(state.taken, action.vocId) };
    }
    case 'restore': {
      const entry = state.taken[action.vocId];
      if (entry?.token !== action.token) return state;
      return {
        drafts: {
          ...state.drafts,
          [action.vocId]: { ...entry.draft, ...state.drafts[action.vocId] },
        },
        taken: omitKey(state.taken, action.vocId),
      };
    }
    case 'pick': {
      const { vocId, baseline, picked } = action;
      const draft: TriagePanelDraft = { ...state.drafts[vocId], ...picked };
      // Set back to the saved value: no longer a change, so it follows the saved value again. The owner's two fields go together.
      const keys = Object.keys(picked) as (keyof TriagePanelLocalState)[];
      if (keys.every((key) => picked[key] === baseline[key])) {
        for (const key of keys) delete draft[key];
      }
      const drafts =
        Object.keys(draft).length === 0
          ? vocId in state.drafts
            ? omitKey(state.drafts, vocId)
            : state.drafts
          : { ...state.drafts, [vocId]: draft };

      // A later pick supersedes those keys in any in-flight taken draft for the same VOC.
      let taken = state.taken;
      const entry = state.taken[vocId];
      if (entry && keys.some((key) => key in entry.draft)) {
        const nextEntryDraft: TriagePanelDraft = { ...entry.draft };
        for (const key of keys) delete nextEntryDraft[key];
        taken =
          Object.keys(nextEntryDraft).length === 0
            ? omitKey(state.taken, vocId)
            : { ...state.taken, [vocId]: { token: entry.token, draft: nextEntryDraft } };
      }
      return { drafts, taken };
    }
  }
}

function vocToBaseline(voc: VocListItem): TriagePanelLocalState {
  return {
    severity: voc.severity ?? null,
    ownerUserId: voc.owner_user_id ?? null,
    ownerTeamId: voc.owner_team_id ?? null,
    analyticsAreaId: voc.analytics_area_id ?? null,
  };
}

// ── Hooks ─────────────────────────────────────────────────────────────────────

export interface TriagePanelDrafts {
  drafts: DraftsByVocId;
  pick: (vocId: string, baseline: TriagePanelLocalState, action: TriagePanelAction) => void;
  take: (vocId: string, token: object) => void;
  restore: (vocId: string, token: object) => void;
  discard: (vocId: string, token: object) => void;
  dropVoc: (vocId: string) => void;
  dropAll: () => void;
}

export function useTriagePanelDrafts(): TriagePanelDrafts {
  const [state, update] = useReducer(draftsReducer, EMPTY_STATE);

  const pick = useCallback(
    (vocId: string, baseline: TriagePanelLocalState, action: TriagePanelAction) => {
      const { type: _type, ...picked } = action;
      update({ type: 'pick', vocId, baseline, picked });
    },
    [],
  );
  const take = useCallback((vocId: string, token: object) => {
    update({ type: 'take', vocId, token });
  }, []);
  const restore = useCallback((vocId: string, token: object) => {
    update({ type: 'restore', vocId, token });
  }, []);
  const discard = useCallback((vocId: string, token: object) => {
    update({ type: 'discard', vocId, token });
  }, []);
  const dropVoc = useCallback((vocId: string) => {
    update({ type: 'drop_voc', vocId });
  }, []);
  const dropAll = useCallback(() => {
    update({ type: 'drop_all' });
  }, []);

  return useMemo(
    () => ({ drafts: state.drafts, pick, take, restore, discard, dropVoc, dropAll }),
    [state.drafts, pick, take, restore, discard, dropVoc, dropAll],
  );
}

export interface UseTriagePanelStateResult {
  panelState: TriagePanelLocalState;
  baseline: TriagePanelLocalState;
  dispatch: (action: TriagePanelAction) => void;
  take: (token: object) => void;
  restore: (vocId: string, token: object) => void;
  discard: (vocId: string, token: object) => void;
  dirty: boolean;
}

export function useTriagePanelState(
  voc: VocListItem,
  externalDrafts?: TriagePanelDrafts,
): UseTriagePanelStateResult {
  const localDrafts = useTriagePanelDrafts();
  const store = externalDrafts ?? localDrafts;

  const dispatch = useCallback(
    (action: TriagePanelAction) => {
      store.pick(voc.id, vocToBaseline(voc), action);
    },
    [store, voc],
  );
  const take = useCallback(
    (token: object) => {
      store.take(voc.id, token);
    },
    [store, voc.id],
  );

  const baseline = vocToBaseline(voc);
  const panelState = { ...baseline, ...store.drafts[voc.id] };
  const dirty =
    panelState.severity !== baseline.severity ||
    panelState.ownerUserId !== baseline.ownerUserId ||
    panelState.ownerTeamId !== baseline.ownerTeamId ||
    panelState.analyticsAreaId !== baseline.analyticsAreaId;

  return {
    panelState,
    baseline,
    dispatch,
    take,
    restore: store.restore,
    discard: store.discard,
    dirty,
  };
}
