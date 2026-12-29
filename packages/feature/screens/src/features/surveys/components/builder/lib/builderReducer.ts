import { ApiError } from '../../../../../lib/api/types';
import { SURVEY_BUILDER_COPY as SURVEY_BUILDER_UI_COPY } from '../../../../../lib/copy/survey-builder';
import type { DraftSaveInput, Survey } from '../../../types';
import { denseQuestions } from './questionDraft';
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
  | { kind: 'choosing' | 'asking'; survey: Survey }
  | { kind: 'waiting'; sent: 'save'; thenStart: boolean; survey: Survey }
  | { kind: 'waiting'; sent: 'open'; survey: Survey }
  | { kind: 'leaving'; survey: Survey };

export function drawnSurvey(state: BuilderState, sharedRead: Survey): Survey {
  if (state.step.kind === 'editing') return sharedRead;
  const { survey } = state.step;
  const withdrawn = state.withdrawnTaskLink;
  return withdrawn && withdrawn.id === survey.outcome_task_link?.id
    ? { ...survey, outcome_task_link: withdrawn }
    : survey;
}

export type BuilderAttempt =
  | { kind: 'save'; id: number; body: DraftSaveInput; ifMatch: string }
  | { kind: 'open'; id: number; ifMatch: string }
  | { kind: 'retry'; id: number };

type WriteFailure = { write: 'save' | 'open'; cause: unknown };

export interface BuilderState {
  step: BuilderStep;
  edit: DraftEdit;
  attempt: BuilderAttempt | null;
  nextAttemptId: number;
  confirmationFailures: number;
  writeFailure: WriteFailure | null;
  startNotice: string | null;
  savedAt: string | null;
  withdrawnTaskLink: Extract<NonNullable<Survey['outcome_task_link']>, { visibility_state: 'hidden' }> | null;
}

export type BuilderEvent =
  | { type: 'remove_question'; survey: Survey; confirmed: boolean; id: string }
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
  | { type: 'save_mine_from_comparison'; sendLocked: boolean; valid: boolean }
  | { type: 'show_stored'; survey: Survey }
  | { type: 'back' }
  | { type: 'retry_confirmation' }
  | {
      type: 'attempt_settled';
      id: number;
      write: WriteOutcome;
      read: { kind: 'ok'; survey: Survey } | { kind: 'failed' };
    }
  | { type: 'stored_changed'; survey: Survey };

export type WriteOutcome =
  | { kind: 'ok' }
  | { kind: 'rejected' | 'lost'; cause: unknown }
  | { kind: 'skipped' };

export function createInitialBuilderState(): BuilderState {
  return {
    step: { kind: 'editing' },
    edit: null,
    attempt: null,
    nextAttemptId: 1,
    confirmationFailures: 0,
    writeFailure: null,
    startNotice: null,
    savedAt: null,
    withdrawnTaskLink: null,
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
  survey: Survey,
  targetEdit: NonNullable<DraftEdit>,
  thenStart: boolean,
): BuilderState {
  const id = state.nextAttemptId;
  return {
    ...state,
    step: { kind: 'waiting', sent: 'save', thenStart, survey },
    withdrawnTaskLink: state.step.kind === 'editing' ? null : state.withdrawnTaskLink,
    edit: targetEdit,
    attempt: {
      kind: 'save',
      id,
      body: toDraftSaveBody(targetEdit.draft),
      ifMatch: targetEdit.basedOn,
    },
    nextAttemptId: id + 1,
    writeFailure: null,
    startNotice: null,
  };
}

function startOpenWrite(state: BuilderState, survey: Survey, savedAt?: string): BuilderState {
  const id = state.nextAttemptId;
  return {
    ...state,
    step: { kind: 'waiting', sent: 'open', survey },
    edit: null,
    attempt: {
      kind: 'open',
      id,
      ifMatch: survey.updated_at,
    },
    nextAttemptId: id + 1,
    writeFailure: null,
    startNotice: null,
    ...(savedAt !== undefined ? { savedAt } : {}),
  };
}

/**
 * Owns the builder step, local edit, and numbered attempt.
 * Every state transition enters through an explicit event.
 */
export function canOpenComparison(state: BuilderState, survey: Survey): boolean {
  return state.step.kind === 'editing' && isChoiceOwed(state.edit, survey);
}

function removeQuestion(draft: Draft, id: string): Draft {
  if (!draft.questions.some((question) => question.id === id)) return draft;
  const questions = draft.questions
    .filter((question) => question.id !== id)
    .map((question) =>
      question.branch_parent_question_id === id
        ? {
            ...question,
            branch_depth: 0,
            branch_parent_question_id: null,
            branch_trigger_option_key: null,
          }
        : question,
    );
  return { ...draft, questions: denseQuestions(questions) };
}

export function builderReducer(state: BuilderState, event: BuilderEvent): BuilderState {
  if (state.step.kind === 'leaving' && event.type !== 'stored_changed') {
    return state;
  }

  switch (event.type) {
    case 'remove_question':
    case 'edit_draft': {
      if (state.step.kind !== 'editing' || event.survey.status !== 'draft') return state;
      const base: NonNullable<DraftEdit> = state.edit ?? {
        basedOn: event.survey.updated_at,
        baseLinkId: storedLinkIdFromSurvey(event.survey),
        draft: draftFromSurvey(event.survey),
        saveMayLand: false,
      };
      const draft = event.type === 'remove_question'
        ? removeQuestion(base.draft, event.id)
        : event.update(base.draft);
      if (draft === base.draft) return state;
      const updated = { ...base, draft };
      const nextEdit = event.confirmed ? reconcileDraft(updated, event.survey) : updated;
      return {
        ...state,
        edit: nextEdit,
        writeFailure: null,
        startNotice: null,
      };
    }

    case 'press_save': {
      if (
        state.step.kind !== 'editing' ||
        event.survey.status !== 'draft' ||
        event.sendLocked ||
        state.edit === null
      ) return state;
      if (canOpenComparison(state, event.survey)) {
        return {
          ...state,
          step: { kind: 'choosing', survey: event.survey },
          withdrawnTaskLink: null,
        };
      }
      if (!event.valid) return state;
      return startSaveWrite(state, event.survey, state.edit, false);
    }

    case 'press_start': {
      if (
        state.step.kind !== 'editing' ||
        event.survey.status !== 'draft' ||
        event.sendLocked ||
        !event.hasQuestions
      ) return state;
      if (canOpenComparison(state, event.survey)) {
        return {
          ...state,
          step: { kind: 'choosing', survey: event.survey },
          withdrawnTaskLink: null,
        };
      }
      if (!event.valid) return state;
      return {
        ...state,
        step: { kind: 'asking', survey: event.survey },
        withdrawnTaskLink: null,
        writeFailure: state.writeFailure?.write === 'open' ? null : state.writeFailure,
        startNotice: null,
      };
    }

    case 'confirm_start': {
      if (state.step.kind !== 'asking' || event.sendLocked) return state;
      if (state.edit === null) {
        return startOpenWrite(state, state.step.survey);
      }
      return startSaveWrite(state, state.step.survey, state.edit, true);
    }

    case 'cancel_start': {
      if (state.step.kind !== 'asking') return state;
      return { ...state, step: { kind: 'editing' } };
    }

    case 'open_comparison': {
      if (!canOpenComparison(state, event.survey)) return state;
      return {
        ...state,
        step: { kind: 'choosing', survey: event.survey },
        withdrawnTaskLink: null,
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
        writeFailure: null,
        startNotice: null,
      };
    }

    case 'save_mine_from_comparison': {
      if (
        state.step.kind !== 'choosing' ||
        event.sendLocked ||
        state.edit === null
      ) {
        return state;
      }
      if (!event.valid) {
        return { ...state, step: { kind: 'editing' } };
      }
      const { survey } = state.step;
      const rebased: NonNullable<DraftEdit> = {
        basedOn: survey.updated_at,
        baseLinkId: storedLinkIdFromSurvey(survey),
        draft: state.edit.draft,
        saveMayLand: false,
      };
      return startSaveWrite(state, survey, rebased, false);
    }

    case 'show_stored': {
      if (state.step.kind !== 'editing' || state.edit === null || event.survey.status === 'draft') return state;
      return {
        ...state,
        edit: null,
        writeFailure: null,
        startNotice: null,
      };
    }

    case 'back': {
      if (state.step.kind === 'waiting' && state.step.sent === 'save' && state.step.thenStart) {
        return {
          ...state,
          step: { ...state.step, thenStart: false },
          startNotice: SURVEY_BUILDER_UI_COPY.startCancelledByBackNotice,
        };
      }
      return state;
    }

    case 'stored_changed': {
      const { step } = state;
      const { survey } = event;
      if (step.kind === 'waiting' || step.kind === 'leaving') {
        return withdrawLinkedTask(state, step, survey);
      }
      const edit = reconcileDraft(state.edit, survey);
      if (step.kind === 'editing') {
        return edit === state.edit ? state : { ...state, edit };
      }
      const choiceOwed = isChoiceOwed(edit, survey);
      if (
        survey.status === 'draft' &&
        survey.updated_at === step.survey.updated_at &&
        (step.kind === 'asking' || choiceOwed)
      ) return withdrawLinkedTask(state, step, survey);
      return {
        ...state,
        step: { kind: 'editing' },
        edit,
        startNotice:
          step.kind === 'asking' &&
          survey.status === 'draft' &&
          !choiceOwed
            ? SURVEY_BUILDER_UI_COPY.startMovedNotice
            : state.startNotice,
      };
    }

    case 'retry_confirmation': {
      if (
        state.step.kind !== 'waiting' ||
        state.attempt !== null ||
        state.confirmationFailures === 0
      ) return state;
      const id = state.nextAttemptId;
      return {
        ...state,
        attempt: { kind: 'retry', id },
        nextAttemptId: id + 1,
      };
    }

    case 'attempt_settled': {
      if (
        state.step.kind !== 'waiting' ||
        state.attempt === null ||
        state.attempt.id !== event.id
      ) return state;

      const { step, attempt } = state;
      const writeFailure = attempt.kind !== 'retry' &&
        (event.write.kind === 'rejected' || event.write.kind === 'lost')
        ? { write: attempt.kind, cause: event.write.cause }
        : state.writeFailure;
      const edit = attempt.kind === 'save' && event.write.kind === 'lost' && state.edit !== null
        ? { ...state.edit, saveMayLand: true }
        : state.edit;
      const settled: BuilderState = { ...state, attempt: null, writeFailure, edit };
      if (event.read.kind === 'failed') {
        const failed = { ...settled, confirmationFailures: state.confirmationFailures + 1 };
        if (step.sent !== 'save' || !step.thenStart) return failed;
        return {
          ...failed,
          step: { ...step, thenStart: false },
          startNotice: SURVEY_BUILDER_UI_COPY.startDroppedByReadErrorNotice,
        };
      }
      return settleConfirmation({ ...settled, step, confirmationFailures: 0 }, event.read.survey);
    }
  }
}

// A Survey read can explicitly withdraw the linked Task without withdrawing
// the Survey itself. Retain the snapshot and remove that Task's disclosure.
function withdrawLinkedTask(
  state: BuilderState,
  step: Exclude<BuilderStep, { kind: 'editing' }>,
  read: Survey,
): BuilderState {
  const link = step.survey.outcome_task_link;
  const withdrawn = read.outcome_task_link;
  if (
    withdrawn?.visibility_state !== 'hidden' ||
    link?.id !== withdrawn.id ||
    state.withdrawnTaskLink?.id === withdrawn.id
  ) {
    return state;
  }
  return { ...state, withdrawnTaskLink: withdrawn };
}

function settleConfirmation(
  state: BuilderState & { step: Extract<BuilderStep, { kind: 'waiting' }> },
  survey: Survey,
): BuilderState {
  const nextEdit = reconcileDraft(state.edit, survey);
  const choiceOwed = isChoiceOwed(nextEdit, survey);
  if (state.step.sent === 'save') {
    if (nextEdit === null && survey.status === 'draft') {
      if (state.step.thenStart) {
        return startOpenWrite(state, survey, survey.updated_at);
      }
      return {
        ...state,
        step: { kind: 'editing' },
        edit: null,
        writeFailure: null,
        savedAt: survey.updated_at,
      };
    }

    let nextNotice = state.startNotice;
    if (state.step.thenStart) {
      if (survey.status === 'closed') {
        nextNotice = SURVEY_BUILDER_UI_COPY.startDroppedByClosedNotice;
      } else if (survey.status === 'draft') {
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
  if (survey.status === 'open') {
    return {
      ...state,
      step: { kind: 'leaving', survey },
      edit: nextEdit,
      writeFailure: null,
      startNotice: null,
    };
  }
  return {
    ...state,
    step: { kind: 'editing' },
    edit: nextEdit,
    startNotice:
      survey.status === 'draft' && survey.updated_at !== state.step.survey.updated_at
        ? SURVEY_BUILDER_UI_COPY.startMovedNotice
        : state.startNotice,
  };
}
