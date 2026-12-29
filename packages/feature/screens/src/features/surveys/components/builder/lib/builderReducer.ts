import { ApiError } from '../../../../../lib/api/types';
import { SURVEY_BUILDER_COPY as SURVEY_BUILDER_UI_COPY } from '../../../../../lib/copy/survey-builder';
import type { DraftSaveInput, Survey } from '../../../types';
import {
  type Draft,
  type DraftEdit,
  draftFromSurvey,
  isChoiceOwed,
  reconcileDraft,
  storedLinkIdFromSurvey,
  toDraftSaveBody,
} from './draftState';

export type BuilderStep =
  | { kind: 'editing' }
  | { kind: 'choosing'; version: string }
  | { kind: 'asking'; version: string }
  | { kind: 'waiting'; sent: 'save'; thenStart: boolean }
  | { kind: 'waiting'; sent: 'open'; version: string }
  | { kind: 'leaving' };

export type SentWrite =
  | { kind: 'none' }
  | { kind: 'running'; write: 'save'; id: number; body: DraftSaveInput; ifMatch: string }
  | { kind: 'running'; write: 'open'; id: number; ifMatch: string }
  | { kind: 'failed'; write: 'save' | 'open'; cause: ApiError | undefined };

export interface BuilderState {
  step: BuilderStep;
  edit: DraftEdit;
  sentWrite: SentWrite;
  nextWriteId: number;
  startNotice: string | null;
  savedAt: string | null;
}

export type BuilderEvent =
  | { type: 'edit_draft'; survey: Survey; confirmed: boolean; update: (current: Draft) => Draft }
  | { type: 'press_save'; survey: Survey; sendLocked: boolean; valid: boolean }
  | {
      type: 'press_start';
      survey: Survey;
      sendLocked: boolean;
      hasQuestions: boolean;
      valid: boolean;
    }
  | { type: 'confirm_start'; sendLocked: boolean }
  | { type: 'cancel_start' }
  | { type: 'open_comparison'; survey: Survey }
  | { type: 'close_comparison' }
  | { type: 'use_stored_draft'; sendLocked: boolean }
  | { type: 'save_mine_from_comparison'; survey: Survey | null; sendLocked: boolean; valid: boolean }
  | { type: 'show_stored' }
  | { type: 'back' }
  | {
      type: 'write_ended';
      write: 'save' | 'open';
      id: number;
      outcome: 'ok' | 'rejected' | 'lost';
      cause?: ApiError;
    }
  | { type: 'read_succeeded'; survey: Survey }
  | { type: 'read_failed' };

export function createInitialBuilderState(): BuilderState {
  return {
    step: { kind: 'editing' },
    edit: null,
    sentWrite: { kind: 'none' },
    nextWriteId: 1,
    startNotice: null,
    savedAt: null,
  };
}

export function isDefiniteClientRejection(cause: unknown): boolean {
  return (
    cause instanceof ApiError &&
    cause.status >= 400 &&
    cause.status < 500 &&
    cause.status !== 408
  );
}

export function isDisplayableRejection(cause: unknown): boolean {
  return (
    isDefiniteClientRejection(cause) &&
    !(cause instanceof ApiError && cause.code === 'conflict.stale_write')
  );
}

function startSaveWrite(
  state: BuilderState,
  targetEdit: NonNullable<DraftEdit>,
  thenStart: boolean,
): BuilderState {
  const id = state.nextWriteId;
  return {
    ...state,
    step: { kind: 'waiting', sent: 'save', thenStart },
    edit: targetEdit,
    sentWrite: {
      kind: 'running',
      write: 'save',
      id,
      body: toDraftSaveBody(targetEdit.draft),
      ifMatch: targetEdit.basedOn,
    },
    nextWriteId: id + 1,
    startNotice: null,
  };
}

function startOpenWrite(state: BuilderState, version: string, savedAt?: string): BuilderState {
  const id = state.nextWriteId;
  return {
    ...state,
    step: { kind: 'waiting', sent: 'open', version },
    edit: null,
    sentWrite: {
      kind: 'running',
      write: 'open',
      id,
      ifMatch: version,
    },
    nextWriteId: id + 1,
    startNotice: null,
    ...(savedAt !== undefined ? { savedAt } : {}),
  };
}

/**
 * ONE pure reducer owning Step, the draft (`edit`), and the sent-write mark (`sentWrite`).
 * Every state transition enters through an explicit event.
 */
export function builderReducer(state: BuilderState, event: BuilderEvent): BuilderState {
  if (state.step.kind === 'leaving') {
    return state;
  }

  switch (event.type) {
    case 'edit_draft': {
      if (state.step.kind !== 'editing') return state;
      const base: NonNullable<DraftEdit> = state.edit ?? {
        basedOn: event.survey.updated_at,
        baseLinkId: storedLinkIdFromSurvey(event.survey),
        draft: draftFromSurvey(event.survey),
        saveMayLand: false,
      };
      const updated: NonNullable<DraftEdit> = {
        ...base,
        draft: event.update(base.draft),
      };
      const nextEdit = event.confirmed ? reconcileDraft(updated, event.survey) : updated;
      return {
        ...state,
        edit: nextEdit,
        sentWrite: { kind: 'none' },
        startNotice: null,
      };
    }

    case 'press_save': {
      if (state.step.kind !== 'editing' || event.sendLocked || state.edit === null) return state;
      if (isChoiceOwed(state.edit, event.survey)) {
        return {
          ...state,
          step: { kind: 'choosing', version: event.survey.updated_at },
        };
      }
      if (!event.valid) return state;
      return startSaveWrite(state, state.edit, false);
    }

    case 'press_start': {
      if (state.step.kind !== 'editing' || event.sendLocked || !event.hasQuestions) return state;
      if (isChoiceOwed(state.edit, event.survey)) {
        return {
          ...state,
          step: { kind: 'choosing', version: event.survey.updated_at },
        };
      }
      if (!event.valid) return state;
      return {
        ...state,
        step: { kind: 'asking', version: event.survey.updated_at },
        sentWrite:
          state.sentWrite.kind === 'failed' && state.sentWrite.write === 'open'
            ? { kind: 'none' }
            : state.sentWrite,
        startNotice: null,
      };
    }

    case 'confirm_start': {
      if (state.step.kind !== 'asking' || event.sendLocked) return state;
      if (state.edit === null) {
        return startOpenWrite(state, state.step.version);
      }
      return startSaveWrite(state, state.edit, true);
    }

    case 'cancel_start': {
      if (state.step.kind !== 'asking') return state;
      return { ...state, step: { kind: 'editing' } };
    }

    case 'open_comparison': {
      if (state.step.kind !== 'editing' || !isChoiceOwed(state.edit, event.survey)) return state;
      return {
        ...state,
        step: { kind: 'choosing', version: event.survey.updated_at },
      };
    }

    case 'close_comparison': {
      if (state.step.kind !== 'choosing') return state;
      return { ...state, step: { kind: 'editing' } };
    }

    case 'use_stored_draft': {
      if (state.step.kind !== 'choosing' || event.sendLocked) return state;
      return {
        ...state,
        step: { kind: 'editing' },
        edit: null,
        sentWrite: { kind: 'none' },
        startNotice: null,
      };
    }

    case 'save_mine_from_comparison': {
      if (
        state.step.kind !== 'choosing' ||
        event.sendLocked ||
        state.edit === null ||
        event.survey === null
      ) {
        return state;
      }
      if (!event.valid) {
        return { ...state, step: { kind: 'editing' } };
      }
      const rebased: NonNullable<DraftEdit> = {
        basedOn: event.survey.updated_at,
        baseLinkId: storedLinkIdFromSurvey(event.survey),
        draft: state.edit.draft,
        saveMayLand: false,
      };
      return startSaveWrite(state, rebased, false);
    }

    case 'show_stored': {
      if (state.step.kind !== 'editing' || state.edit === null) return state;
      return {
        ...state,
        edit: null,
        sentWrite: { kind: 'none' },
        startNotice: null,
      };
    }

    case 'back': {
      if (state.step.kind === 'waiting' && state.step.sent === 'save' && state.step.thenStart) {
        return {
          ...state,
          step: { kind: 'waiting', sent: 'save', thenStart: false },
          startNotice: SURVEY_BUILDER_UI_COPY.startCancelledByBackNotice,
        };
      }
      return state;
    }

    case 'write_ended': {
      if (
        state.sentWrite.kind !== 'running' ||
        state.sentWrite.id !== event.id ||
        state.sentWrite.write !== event.write
      ) {
        return state;
      }
      const nextSentWrite: SentWrite =
        event.outcome === 'ok'
          ? { kind: 'none' }
          : { kind: 'failed', write: event.write, cause: event.cause };
      const nextEdit =
        event.write === 'save' && event.outcome === 'lost' && state.edit !== null
          ? { ...state.edit, saveMayLand: true }
          : state.edit;
      return {
        ...state,
        edit: nextEdit,
        sentWrite: nextSentWrite,
      };
    }

    case 'read_failed': {
      if (
        state.step.kind === 'waiting' &&
        state.step.sent === 'save' &&
        state.step.thenStart &&
        state.sentWrite.kind !== 'running'
      ) {
        return {
          ...state,
          step: { kind: 'waiting', sent: 'save', thenStart: false },
          startNotice: SURVEY_BUILDER_UI_COPY.startDroppedByReadErrorNotice,
        };
      }
      return state;
    }

    case 'read_succeeded': {
      if (state.sentWrite.kind === 'running') return state;

      const nextEdit = reconcileDraft(state.edit, event.survey);
      const choiceOwed = isChoiceOwed(nextEdit, event.survey);

      switch (state.step.kind) {
        case 'editing': {
          return nextEdit === state.edit ? state : { ...state, edit: nextEdit };
        }

        case 'choosing': {
          if (!choiceOwed || event.survey.updated_at !== state.step.version) {
            return { ...state, step: { kind: 'editing' }, edit: nextEdit };
          }
          return nextEdit === state.edit ? state : { ...state, edit: nextEdit };
        }

        case 'asking': {
          if (event.survey.status !== 'draft') {
            return { ...state, step: { kind: 'editing' }, edit: nextEdit };
          }
          if (event.survey.updated_at !== state.step.version) {
            return {
              ...state,
              step: { kind: 'editing' },
              edit: nextEdit,
              startNotice: choiceOwed ? state.startNotice : SURVEY_BUILDER_UI_COPY.startMovedNotice,
            };
          }
          return nextEdit === state.edit ? state : { ...state, edit: nextEdit };
        }

        case 'waiting': {
          if (state.step.sent === 'save') {
            if (nextEdit === null && event.survey.status === 'draft') {
              if (state.step.thenStart) {
                return startOpenWrite(state, event.survey.updated_at, event.survey.updated_at);
              }
              return {
                ...state,
                step: { kind: 'editing' },
                edit: null,
                sentWrite: { kind: 'none' },
                savedAt: event.survey.updated_at,
              };
            }

            let nextNotice = state.startNotice;
            if (state.step.thenStart) {
              if (event.survey.status === 'closed') {
                nextNotice = SURVEY_BUILDER_UI_COPY.startDroppedByClosedNotice;
              } else if (event.survey.status === 'draft') {
                nextNotice = choiceOwed
                  ? SURVEY_BUILDER_UI_COPY.startDroppedByDraftChangeNotice
                  : SURVEY_BUILDER_UI_COPY.startDroppedBySaveErrorNotice;
              }
            }
            return {
              ...state,
              step: { kind: 'editing' },
              edit: nextEdit,
              startNotice: nextNotice,
            };
          }

          // waiting open
          if (event.survey.status === 'open') {
            return {
              ...state,
              step: { kind: 'leaving' },
              edit: nextEdit,
              sentWrite: { kind: 'none' },
              startNotice: null,
            };
          }
          return {
            ...state,
            step: { kind: 'editing' },
            edit: nextEdit,
            startNotice:
              event.survey.status === 'draft' && event.survey.updated_at !== state.step.version
                ? SURVEY_BUILDER_UI_COPY.startMovedNotice
                : state.startNotice,
          };
        }
      }
    }
  }
}
