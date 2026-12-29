import { useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../../../../../lib/api/types';
import { mapUnknownError } from '../../../../../lib/api/errorMapper';
import { SURVEY_BUILDER_COPY } from '../../../../../lib/copy/surveys';
import type { RereadFailure } from '../../../../../components/RereadFailedNotice';
import * as React from 'react';
import { useSelectedOutcomeTask } from '../../../hooks/useSelectedOutcomeTask';
import { confirmSurveyWrite, surveyKeys, useOpenSurvey, useSaveSurveyDraft } from '../../../hooks/useSurveys';
import type { QuestionKind, Survey, SurveyQuestion } from '../../../types';
import { messageFor as surveyStatusErrorMessage } from '../../SurveyStatusConfirmationDialog';
import {
  type BuilderAttempt,
  type BuilderEvent,
  type WriteOutcome,
  builderReducer,
  canOpenComparison,
  createInitialBuilderState,
  drawnSurvey,
  isDefiniteClientRejection,
  isDisplayableRejection,
} from '../lib/builderReducer';
import {
  type Draft,
  type StoredTaskProjection,
  draftFromSurvey,
  storedTaskFromSurvey,
} from '../lib/draftState';
import { hasInvalidChoiceOptions } from '../lib/optionValidation';
import { denseQuestions, newQuestion } from '../lib/questionDraft';
import { hasInvalidRatingRange } from '../lib/questionValidation';

function hasInvalidQuestion(question: SurveyQuestion): boolean {
  return (
    question.prompt.trim().length === 0 ||
    hasInvalidChoiceOptions(question) ||
    hasInvalidRatingRange(question)
  );
}

function formatSaveError(cause: unknown): string | null {
  if (!cause) return null;
  if (cause instanceof ApiError && cause.code === 'conflict.stale_write') return null;
  const fields =
    cause instanceof ApiError && Array.isArray(cause.detail?.fields) ? cause.detail.fields : [];
  const reloadReason = fields.find((field: { path?: unknown; code?: unknown }) => {
    if (!field || typeof field !== 'object') return false;
    return (
      field.code === 'not_draft' ||
      (Array.isArray(field.path) && field.path[0] === 'question_ids' && field.code === 'invalid')
    );
  });
  if (reloadReason?.code === 'not_draft') return SURVEY_BUILDER_COPY.notDraft;
  if (reloadReason) return SURVEY_BUILDER_COPY.questionsChanged;
  return cause instanceof ApiError ? mapUnknownError(cause).message : SURVEY_BUILDER_COPY.saveFailed;
}

export type BuilderSharedRead =
  | { state: 'known'; value: Survey }
  | { state: 'unknown'; value: Survey; pending: boolean };

export function useSurveyBuilderController(args: {
  sharedRead: BuilderSharedRead;
  writeInFlight?: boolean | undefined;
  canManage: boolean;
  gateState?: 'loading' | 'error' | 'absent' | undefined;
  onBack: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}): {
  storedSurvey: Survey;
  storedTask: StoredTaskProjection;
  title: string;
  onTitleChange: (value: string) => void;
  description: string;
  onDescriptionChange: (value: string) => void;
  questions: SurveyQuestion[];
  selected: SurveyQuestion | null;
  selectedId: string | null;
  select: (id: string) => void;
  editable: boolean;
  inputLocked: boolean;
  dirty: boolean;
  hasLeftoverEditOnNonDraft: boolean;
  discardLeftoverEdit: () => void;
  choiceOwed: boolean;
  comparing: boolean;
  openComparison: () => void;
  closeComparison: () => void;
  useStoredDraft: () => void;
  saveMineFromComparison: () => void;
  savedAt: Date | null;
  isSaving: boolean;
  waitingSaveConfirm: boolean;
  isOpening: boolean;
  waitingOpenConfirm: boolean;
  sendLocked: boolean;
  checking: boolean;
  confirmationFailure: RereadFailure | undefined;
  saveFailed: boolean;
  saveError: string | null;
  startError: string | null;
  startNotice: string | null;
  mineTaskUntouched: boolean;
  outcomeTaskId: string | null;
  outcomeTask: { display_id: string; title: string } | null;
  hasOutcomeTask: boolean;
  outcomeTaskLoading: boolean;
  outcomeTaskError: string | undefined;
  outcomeTaskRetry: RereadFailure | undefined;
  setOutcomeTask: (taskId: string) => void;
  clearOutcomeTask: () => void;
  preview: boolean;
  setPreview: (open: boolean) => void;
  launchOpen: boolean;
  closeLaunch: () => void;
  requestStart: () => void;
  confirmLaunch: () => void;
  requestBack: () => void;
  patch: (next: SurveyQuestion) => void;
  add: (kind?: QuestionKind) => void;
  remove: (id: string) => void;
  pendingRemoval: { id: string; childCount: number } | null;
  confirmRemoval: () => void;
  cancelRemoval: () => void;
  reorder: (fromId: string, toId: string) => void;
  save: () => void;
} {
  const {
    sharedRead,
    writeInFlight = false,
    canManage,
    gateState,
    onBack,
    onDirtyChange,
  } = args;

  const [state, dispatch] = React.useReducer(builderReducer, undefined, createInitialBuilderState);
  const storedSurvey = drawnSurvey(state, sharedRead.value);
  const surveyId = storedSurvey.id;
  const [selectedId, setSelectedId] = React.useState<string | null>(
    () => storedSurvey.questions?.[0]?.id ?? null,
  );
  const [preview, setPreview] = React.useState(false);
  const [pendingRemoval, setPendingRemoval] = React.useState<{
    id: string;
    childCount: number;
  } | null>(null);

  const client = useQueryClient();
  const { mutateAsync: saveDraft, isPending: savePending } = useSaveSurveyDraft(surveyId);
  const { mutateAsync: openSurvey, isPending: openPending } = useOpenSurvey(surveyId);

  const { step: activeStep, edit: activeEdit, attempt, startNotice } = state;
  const attemptRunning = attempt !== null;
  const choiceOwed = canOpenComparison(state, storedSurvey);
  const editing = activeStep.kind === 'editing';
  // A shared read can dismiss a stale dialog or withdraw a linked Task. While
  // waiting, its version is reconciled only when the attempt returns to editing.
  const waiting = activeStep.kind === 'waiting';
  const [seenShared, setSeenShared] = React.useState<{ value: Survey | null; waiting: boolean }>({
    value: null,
    waiting,
  });
  const confirmedValue = sharedRead.state === 'known' ? sharedRead.value : null;
  if (waiting !== seenShared.waiting || (confirmedValue && confirmedValue !== seenShared.value)) {
    setSeenShared({ value: confirmedValue, waiting });
    if (confirmedValue && (confirmedValue !== seenShared.value || editing)) {
      dispatch({ type: 'stored_changed', survey: confirmedValue });
    }
  }

  const attemptRef = React.useRef<{ id: number; owner: AbortController } | null>(null);
  React.useLayoutEffect(() => () => attemptRef.current?.owner.abort(), []);

  React.useEffect(() => {
    if (attempt === null || attemptRef.current?.id === attempt.id) return;
    const { id } = attempt;
    const owner = new AbortController();
    attemptRef.current = { id, owner };
    const isCurrent = () => attemptRef.current?.owner === owner && !owner.signal.aborted;

    async function runAttempt(command: BuilderAttempt) {
      let write: WriteOutcome = { kind: 'skipped' };
      try {
        if (command.kind === 'save') {
          await saveDraft({ body: command.body, ifMatch: command.ifMatch });
          write = { kind: 'ok' };
        } else if (command.kind === 'open') {
          await openSurvey({ ifMatch: command.ifMatch });
          write = { kind: 'ok' };
        }
      } catch (cause) {
        write = { kind: isDefiniteClientRejection(cause) ? 'rejected' : 'lost', cause };
      }
      if (!isCurrent()) {
        // A write can still land after Back. A newly mounted observer needs a read of its own.
        const detail = { queryKey: surveyKeys.detail(surveyId), exact: true };
        void client.cancelQueries(detail);
        void client.invalidateQueries(detail);
        return;
      }

      let read: Extract<BuilderEvent, { type: 'attempt_settled' }>['read'];
      try {
        read = { kind: 'ok', survey: await confirmSurveyWrite(client, surveyId, owner.signal) };
      } catch {
        read = { kind: 'failed' };
      }
      if (isCurrent()) dispatch({ type: 'attempt_settled', id, write, read });
    }

    void runAttempt(attempt);
  }, [client, openSurvey, saveDraft, attempt, surveyId]);

  const onBackRef = React.useRef(onBack);
  React.useEffect(() => {
    onBackRef.current = onBack;
  });
  const leftRef = React.useRef(false);
  React.useEffect(() => {
    if (activeStep.kind !== 'leaving' || preview || leftRef.current) return;
    leftRef.current = true;
    onBackRef.current();
  }, [activeStep.kind, preview]);

  const dirty = activeEdit !== null;
  React.useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const editable = canManage && storedSurvey.status === 'draft' && !gateState;
  const inputLocked = !editing;
  const displayedDraft = activeEdit ? activeEdit.draft : draftFromSurvey(storedSurvey);
  const { title, description, questions } = displayedDraft;

  const effectiveSelectedId =
    selectedId && questions.some((question) => question.id === selectedId)
      ? selectedId
      : (questions[0]?.id ?? null);
  const selected = questions.find((question) => question.id === effectiveSelectedId) ?? null;
  if (selectedId !== effectiveSelectedId) {
    setSelectedId(effectiveSelectedId);
  }

  const isSaving = attempt?.kind === 'save' && savePending;
  const waitingSaveConfirm = activeStep.kind === 'waiting' && activeStep.sent === 'save' && !isSaving;
  const isOpening = attempt?.kind === 'open' && openPending;
  const waitingOpenConfirm = activeStep.kind === 'waiting' && activeStep.sent === 'open' && !isOpening;
  const checking = activeStep.kind === 'waiting'
    ? attemptRunning
    : editing && sharedRead.state === 'unknown' && sharedRead.pending;
  const confirmationFailure = activeStep.kind === 'waiting' && state.confirmationFailures > 0
    ? {
        count: state.confirmationFailures,
        retrying: attemptRunning,
        onRetry: () => dispatch({ type: 'retry_confirmation' }),
      }
    : undefined;
  const sendLocked =
    sharedRead.state !== 'known' ||
    activeStep.kind === 'waiting' ||
    activeStep.kind === 'leaving' ||
    attemptRunning ||
    writeInFlight;

  // Rule 4: Task label always comes from a current read, never from the draft.
  const storedTask = storedTaskFromSurvey(storedSurvey);
  const pickedTaskId =
    activeEdit !== null && typeof activeEdit.draft.taskId === 'string'
      ? activeEdit.draft.taskId
      : null;
  const selectedOutcomeTask = useSelectedOutcomeTask(pickedTaskId, {
    enabled: storedSurvey.type === 'outcome' && pickedTaskId !== null,
    systemId: storedSurvey.primary_managed_system_id,
  });

  let outcomeTaskId: string | null = null;
  let outcomeTask: { display_id: string; title: string } | null = null;
  let hasOutcomeTask = false;
  let outcomeTaskLoading = false;
  let outcomeTaskError: string | undefined;
  let outcomeTaskRetry: RereadFailure | undefined;

  if (activeEdit === null || activeEdit.draft.taskId === undefined) {
    outcomeTaskId = storedTask.kind === 'allowed' ? storedTask.id : null;
    outcomeTask =
      storedTask.kind === 'allowed'
        ? { display_id: storedTask.display_id, title: storedTask.title }
        : null;
    hasOutcomeTask = storedTask.kind !== 'none';
  } else if (activeEdit.draft.taskId !== null) {
    outcomeTaskId = activeEdit.draft.taskId;
    outcomeTask = selectedOutcomeTask.task
      ? {
          display_id: selectedOutcomeTask.task.display_id,
          title: selectedOutcomeTask.task.title,
        }
      : null;
    hasOutcomeTask = true;
    outcomeTaskLoading = selectedOutcomeTask.isFetching;
    outcomeTaskError = selectedOutcomeTask.errorMessage;
    outcomeTaskRetry = selectedOutcomeTask.retryFailure;
  }

  const mutateDraft = (updater: (current: Draft) => Draft) => {
    dispatch({
      type: 'edit_draft',
      survey: storedSurvey,
      confirmed: sharedRead.state === 'known',
      update: updater,
    });
  };

  const onTitleChange = (value: string) => {
    mutateDraft((current) => ({ ...current, title: value }));
  };

  const onDescriptionChange = (value: string) => {
    mutateDraft((current) => ({ ...current, description: value }));
  };

  const setOutcomeTask = (taskId: string) => {
    mutateDraft((current) => ({ ...current, taskId }));
  };

  const clearOutcomeTask = () => {
    mutateDraft((current) => ({ ...current, taskId: null }));
  };

  const patch = (next: SurveyQuestion) => {
    mutateDraft((current) => {
      const existing = current.questions.find((question) => question.id === next.id);
      if (!existing) return current;
      const nextKeys = new Set(next.options?.map((option) => option.key) ?? []);
      const removedKeys = new Set(
        (existing.options ?? []).map((option) => option.key).filter((key) => !nextKeys.has(key)),
      );
      const firstRemainingKey = next.options?.[0]?.key ?? null;
      return {
        ...current,
        questions: current.questions.map((question) => {
          if (question.id === next.id) return next;
          if (
            question.branch_parent_question_id !== next.id ||
            !question.branch_trigger_option_key ||
            !removedKeys.has(question.branch_trigger_option_key)
          )
            return question;
          return firstRemainingKey
            ? { ...question, branch_trigger_option_key: firstRemainingKey }
            : {
                ...question,
                branch_depth: 0,
                branch_parent_question_id: null,
                branch_trigger_option_key: null,
              };
        }),
      };
    });
  };

  const add = (kind: QuestionKind = 'single_choice') => {
    if (inputLocked) return;
    const existingIds = new Set(questions.map((question) => question.id));
    const question = newQuestion(surveyId, questions.length, kind, existingIds);
    mutateDraft((current) => ({
      ...current,
      questions: denseQuestions([...current.questions, question]),
    }));
    setSelectedId(question.id);
  };

  const removeQuestion = (id: string) => {
    if (!editable || !questions.some((question) => question.id === id)) return;
    dispatch({
      type: 'remove_question',
      id,
      survey: storedSurvey,
      confirmed: sharedRead.state === 'known',
    });
  };

  const remove = (id: string) => {
    if (inputLocked) return;
    const childCount = questions.filter(
      (question) => question.branch_parent_question_id === id,
    ).length;
    if (childCount > 0) {
      setPendingRemoval({ id, childCount });
      return;
    }
    removeQuestion(id);
  };

  const confirmRemoval = () => {
    if (!pendingRemoval || inputLocked) return;
    const { id } = pendingRemoval;
    setPendingRemoval(null);
    removeQuestion(id);
  };

  const cancelRemoval = () => setPendingRemoval(null);

  const reorder = (fromId: string, toId: string) => {
    if (inputLocked || fromId === toId) return;
    mutateDraft((current) => {
      const fromIndex = current.questions.findIndex((question) => question.id === fromId);
      const toIndex = current.questions.findIndex((question) => question.id === toId);
      if (fromIndex < 0 || toIndex < 0) return current;
      const next = [...current.questions];
      const [moved] = next.splice(fromIndex, 1);
      if (!moved) return current;
      next.splice(toIndex, 0, moved);
      return { ...current, questions: denseQuestions(next) };
    });
  };

  const validateCurrentDraft = (): boolean => {
    if (!title.trim()) return false;
    const invalidQuestion = questions.find(hasInvalidQuestion);
    if (invalidQuestion) {
      setSelectedId(invalidQuestion.id);
      return false;
    }
    return true;
  };

  const save = () => {
    const valid = choiceOwed || validateCurrentDraft();
    dispatch({ type: 'press_save', survey: storedSurvey, sendLocked, valid });
  };

  const requestStart = () => {
    const valid = choiceOwed || validateCurrentDraft();
    dispatch({
      type: 'press_start',
      survey: storedSurvey,
      sendLocked,
      hasQuestions: questions.length > 0,
      valid,
    });
  };

  const confirmLaunch = () => {
    dispatch({ type: 'confirm_start', sendLocked });
  };

  const closeLaunch = () => {
    dispatch({ type: 'cancel_start' });
  };

  const requestBack = () => {
    dispatch({ type: 'back' });
    if (!dirty) {
      leftRef.current = true;
      attemptRef.current?.owner.abort();
    }
    onBack();
  };

  const openComparison = () => {
    dispatch({ type: 'open_comparison', survey: storedSurvey });
  };

  const closeComparison = () => {
    dispatch({ type: 'close_comparison' });
  };

  const useStoredDraft = () => {
    dispatch({ type: 'use_stored_draft', sendLocked });
  };

  const saveMineFromComparison = () => {
    const valid = validateCurrentDraft();
    dispatch({
      type: 'save_mine_from_comparison',
      sendLocked,
      valid,
    });
  };

  const discardLeftoverEdit = () => {
    dispatch({ type: 'show_stored', survey: storedSurvey });
  };

  const saveFailure =
    state.writeFailure?.write === 'save' ? state.writeFailure.cause : null;
  const startFailure =
    state.writeFailure?.write === 'open' ? state.writeFailure.cause : null;

  const saveError =
    activeEdit !== null && !inputLocked && saveFailure
      ? choiceOwed
        ? isDisplayableRejection(saveFailure)
          ? formatSaveError(saveFailure)
          : null
        : formatSaveError(saveFailure)
      : null;

  const startError =
    !inputLocked && startFailure
      ? choiceOwed
        ? isDisplayableRejection(startFailure)
          ? surveyStatusErrorMessage(startFailure, 'open')
          : null
        : startFailure instanceof ApiError && startFailure.code === 'conflict.stale_write'
          ? null
          : surveyStatusErrorMessage(startFailure, 'open')
      : null;

  const savedAt = state.savedAt ? new Date(state.savedAt) : null;

  return {
    storedSurvey,
    storedTask,
    title,
    onTitleChange,
    description,
    onDescriptionChange,
    questions,
    selected,
    selectedId: effectiveSelectedId,
    select: setSelectedId,
    editable,
    inputLocked,
    dirty,
    hasLeftoverEditOnNonDraft: storedSurvey.status !== 'draft' && activeEdit !== null,
    discardLeftoverEdit,
    choiceOwed,
    comparing: activeStep.kind === 'choosing',
    openComparison,
    closeComparison,
    useStoredDraft,
    saveMineFromComparison,
    savedAt,
    isSaving,
    waitingSaveConfirm,
    isOpening,
    waitingOpenConfirm,
    sendLocked,
    checking,
    confirmationFailure,
    saveFailed: saveError !== null,
    saveError,
    startError,
    startNotice,
    mineTaskUntouched: activeEdit !== null && activeEdit.draft.taskId === undefined,
    outcomeTaskId,
    outcomeTask,
    hasOutcomeTask,
    outcomeTaskLoading,
    outcomeTaskError,
    outcomeTaskRetry,
    setOutcomeTask,
    clearOutcomeTask,
    preview,
    setPreview,
    launchOpen: activeStep.kind === 'asking',
    closeLaunch,
    requestStart,
    confirmLaunch,
    requestBack,
    patch,
    add,
    remove,
    pendingRemoval,
    confirmRemoval,
    cancelRemoval,
    reorder,
    save,
  };
}
