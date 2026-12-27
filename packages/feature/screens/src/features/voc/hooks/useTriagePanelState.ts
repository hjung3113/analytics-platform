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
  vocId: string;
  draft: TriagePanelDraft;
}

interface DraftsState {
  drafts: DraftsByVocId;
  taken: ReadonlyMap<object, TakenDraft>;
}

const EMPTY_STATE: DraftsState = { drafts: {}, taken: new Map() };

// ── Actions ───────────────────────────────────────────────────────────────────

export type TriagePanelAction =
  | { type: 'set_severity'; severity: string | null }
  | { type: 'set_owner'; ownerUserId: string | null; ownerTeamId: string | null }
  | { type: 'set_analytics_area'; analyticsAreaId: string | null };

type DraftsAction =
  | { type: 'pick'; vocId: string; baseline: TriagePanelLocalState; picked: TriagePanelDraft }
  | { type: 'take'; vocId: string; token: object }
  | { type: 'restore'; token: object }
  | { type: 'discard'; token: object }
  | { type: 'drop_voc'; vocId: string }
  | { type: 'drop_all' };

// ── Reducer ───────────────────────────────────────────────────────────────────

function draftsReducer(state: DraftsState, action: DraftsAction): DraftsState {
  switch (action.type) {
    case 'drop_all': {
      if (Object.keys(state.drafts).length === 0 && state.taken.size === 0) return state;
      return EMPTY_STATE;
    }
    case 'drop_voc': {
      const hasDraft = action.vocId in state.drafts;
      let hasTaken = false;
      for (const entry of state.taken.values()) {
        if (entry.vocId === action.vocId) {
          hasTaken = true;
          break;
        }
      }
      if (!hasDraft && !hasTaken) return state;
      let drafts = state.drafts;
      if (hasDraft) {
        const { [action.vocId]: _dropped, ...rest } = state.drafts;
        drafts = rest;
      }
      let taken = state.taken;
      if (hasTaken) {
        const nextTaken = new Map(state.taken);
        for (const [token, entry] of nextTaken) {
          if (entry.vocId === action.vocId) nextTaken.delete(token);
        }
        taken = nextTaken;
      }
      return { drafts, taken };
    }
    case 'take': {
      const draft = state.drafts[action.vocId];
      const hasDraft = draft !== undefined && Object.keys(draft).length > 0;
      let hasOlderTaken = false;
      for (const entry of state.taken.values()) {
        if (entry.vocId === action.vocId) {
          hasOlderTaken = true;
          break;
        }
      }
      if (!hasDraft && !hasOlderTaken) return state;
      let drafts = state.drafts;
      if (hasDraft) {
        const { [action.vocId]: _taken, ...rest } = state.drafts;
        drafts = rest;
      }
      const nextTaken = new Map(state.taken);
      if (hasOlderTaken) {
        for (const [token, entry] of nextTaken) {
          if (entry.vocId === action.vocId) nextTaken.delete(token);
        }
      }
      if (hasDraft) {
        nextTaken.set(action.token, { vocId: action.vocId, draft });
      }
      return { drafts, taken: nextTaken };
    }
    case 'discard': {
      if (!state.taken.has(action.token)) return state;
      const nextTaken = new Map(state.taken);
      nextTaken.delete(action.token);
      return { drafts: state.drafts, taken: nextTaken };
    }
    case 'restore': {
      const entry = state.taken.get(action.token);
      if (!entry) return state;
      const nextTaken = new Map(state.taken);
      nextTaken.delete(action.token);
      if (Object.keys(entry.draft).length === 0) {
        return { drafts: state.drafts, taken: nextTaken };
      }
      const merged: TriagePanelDraft = { ...entry.draft, ...state.drafts[entry.vocId] };
      return {
        drafts: { ...state.drafts, [entry.vocId]: merged },
        taken: nextTaken,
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
      let drafts: DraftsByVocId;
      if (Object.keys(draft).length === 0) {
        if (vocId in state.drafts) {
          const { [vocId]: _empty, ...rest } = state.drafts;
          drafts = rest;
        } else {
          drafts = state.drafts;
        }
      } else {
        drafts = { ...state.drafts, [vocId]: draft };
      }

      // A later pick supersedes those keys in any in-flight taken draft for the same VOC.
      let taken = state.taken;
      let nextTaken: Map<object, TakenDraft> | null = null;
      for (const [token, entry] of state.taken) {
        if (entry.vocId !== vocId) continue;
        if (keys.some((key) => key in entry.draft)) {
          nextTaken ??= new Map(state.taken);
          const nextEntryDraft: TriagePanelDraft = { ...entry.draft };
          for (const key of keys) delete nextEntryDraft[key];
          if (Object.keys(nextEntryDraft).length === 0) nextTaken.delete(token);
          else nextTaken.set(token, { vocId, draft: nextEntryDraft });
        }
      }
      if (nextTaken !== null) taken = nextTaken;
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
  trackedVocIds: readonly string[];
  pick: (vocId: string, baseline: TriagePanelLocalState, action: TriagePanelAction) => void;
  take: (vocId: string, token: object) => void;
  restore: (token: object) => void;
  discard: (token: object) => void;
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
  const restore = useCallback((token: object) => {
    update({ type: 'restore', token });
  }, []);
  const discard = useCallback((token: object) => {
    update({ type: 'discard', token });
  }, []);
  const dropVoc = useCallback((vocId: string) => {
    update({ type: 'drop_voc', vocId });
  }, []);
  const dropAll = useCallback(() => {
    update({ type: 'drop_all' });
  }, []);

  return useMemo(() => {
    const tracked = new Set(Object.keys(state.drafts));
    for (const entry of state.taken.values()) tracked.add(entry.vocId);
    return {
      drafts: state.drafts,
      trackedVocIds: [...tracked],
      pick,
      take,
      restore,
      discard,
      dropVoc,
      dropAll,
    };
  }, [state, pick, take, restore, discard, dropVoc, dropAll]);
}

export interface UseTriagePanelStateResult {
  panelState: TriagePanelLocalState;
  baseline: TriagePanelLocalState;
  dispatch: (action: TriagePanelAction) => void;
  take: (token: object) => void;
  restore: (token: object) => void;
  discard: (token: object) => void;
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
