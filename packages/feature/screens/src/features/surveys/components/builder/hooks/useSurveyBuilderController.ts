import { ApiError } from '../../../../../lib/api/types';
import { mapUnknownError } from '../../../../../lib/api/errorMapper';
import { SURVEY_BUILDER_COPY } from '../../../../../lib/copy/surveys';
import type { ConfirmedQueryValue } from '../../../../../lib/query/useConfirmedQueryValue';
import type { RereadFailure } from '../../../../../components/RereadFailedNotice';
import * as React from 'react';
import { useSelectedOutcomeTask } from '../../../hooks/useSelectedOutcomeTask';
import { useOpenSurvey, useSaveSurveyDraft } from '../../../hooks/useSurveys';
import type { QuestionKind, Survey, SurveyQuestion } from '../../../types';
import { messageFor as surveyStatusErrorMessage } from '../../SurveyStatusConfirmationDialog';
import {
  builderReducer,
  createInitialBuilderState,
  isDefiniteClientRejection,
  isDisplayableRejection,
} from '../lib/builderReducer';
import {
  type Draft,
  type StoredTaskProjection,
  draftFromSurvey,
  isChoiceOwed,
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

export function useSurveyBuilderController(args: {
  survey: Survey;
  confirmedSurvey: ConfirmedQueryValue<Survey>;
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
    survey,
    confirmedSurvey,
    writeInFlight = false,
    canManage,
    gateState,
    onBack,
    onDirtyChange,
  } = args;

  const storedSurvey = confirmedSurvey.state === 'known' ? confirmedSurvey.value : survey;

  const [state, dispatch] = React.useReducer(builderReducer, undefined, createInitialBuilderState);
  const [selectedId, setSelectedId] = React.useState<string | null>(
    () => storedSurvey.questions?.[0]?.id ?? null,
  );
  const [preview, setPreview] = React.useState(false);
  const [pendingRemoval, setPendingRemoval] = React.useState<{
    id: string;
    childCount: number;
  } | null>(null);

  const saveDraft = useSaveSurveyDraft(survey.id);
  const openSurvey = useOpenSurvey(survey.id);

  const { step: activeStep, edit: activeEdit, sentWrite, startNotice } = state;
  const writeRunning = sentWrite.kind === 'running';
  const choiceOwed = isChoiceOwed(activeEdit, storedSurvey);

  const confirmedValue = confirmedSurvey.state === 'known' ? confirmedSurvey.value : null;
  const confirmedReadFailed = confirmedSurvey.state === 'unknown' && !confirmedSurvey.pending;

  React.useEffect(() => {
    if (writeRunning) return;
    if (confirmedValue !== null) {
      dispatch({ type: 'read_succeeded', survey: confirmedValue });
    } else if (confirmedReadFailed) {
      dispatch({ type: 'read_failed' });
    }
  }, [confirmedValue, confirmedReadFailed, writeRunning]);

  const saveMutateRef = React.useRef(saveDraft.mutate);
  const openMutateRef = React.useRef(openSurvey.mutate);
  React.useEffect(() => {
    saveMutateRef.current = saveDraft.mutate;
    openMutateRef.current = openSurvey.mutate;
  });

  const lastLaunchedWriteIdRef = React.useRef(0);
  React.useEffect(() => {
    if (sentWrite.kind !== 'running') return;
    if (sentWrite.id === lastLaunchedWriteIdRef.current) return;
    lastLaunchedWriteIdRef.current = sentWrite.id;
    const { id } = sentWrite;
    if (sentWrite.write === 'save') {
      saveMutateRef.current(
        { body: sentWrite.body, ifMatch: sentWrite.ifMatch },
        {
          onSuccess: () => {
            dispatch({ type: 'write_ended', write: 'save', id, outcome: 'ok' });
          },
          onError: (cause) => {
            dispatch({
              type: 'write_ended',
              write: 'save',
              id,
              outcome: isDefiniteClientRejection(cause) ? 'rejected' : 'lost',
              cause,
            });
          },
        },
      );
    } else {
      openMutateRef.current(
        { ifMatch: sentWrite.ifMatch },
        {
          onSuccess: () => {
            dispatch({ type: 'write_ended', write: 'open', id, outcome: 'ok' });
          },
          onError: (cause) => {
            dispatch({
              type: 'write_ended',
              write: 'open',
              id,
              outcome: isDefiniteClientRejection(cause) ? 'rejected' : 'lost',
              cause,
            });
          },
        },
      );
    }
  }, [sentWrite]);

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
  const inputLocked = activeStep.kind !== 'editing';
  const displayedDraft = activeEdit ? activeEdit.draft : draftFromSurvey(storedSurvey);
  const { title, description, questions } = displayedDraft;

  const effectiveSelectedId =
    selectedId && questions.some((question) => question.id === selectedId)
      ? selectedId
      : (questions[0]?.id ?? null);
  const selected = questions.find((question) => question.id === effectiveSelectedId) ?? null;

  const checking = confirmedSurvey.state === 'unknown' && confirmedSurvey.pending;
  const saveRunning = sentWrite.kind === 'running' && sentWrite.write === 'save';
  const openRunning = sentWrite.kind === 'running' && sentWrite.write === 'open';
  const isSaving = activeStep.kind === 'waiting' && activeStep.sent === 'save' && saveRunning;
  const waitingSaveConfirm =
    activeStep.kind === 'waiting' && activeStep.sent === 'save' && !saveRunning;
  const isOpening = activeStep.kind === 'waiting' && activeStep.sent === 'open' && openRunning;
  const waitingOpenConfirm =
    activeStep.kind === 'waiting' && activeStep.sent === 'open' && !openRunning;
  const sendLocked =
    confirmedSurvey.state !== 'known' ||
    activeStep.kind === 'waiting' ||
    activeStep.kind === 'leaving' ||
    writeRunning ||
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
      confirmed: confirmedSurvey.state === 'known',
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
    if (activeStep.kind !== 'editing') return;
    const existingIds = new Set(questions.map((question) => question.id));
    const question = newQuestion(survey.id, questions.length, kind, existingIds);
    mutateDraft((current) => ({
      ...current,
      questions: denseQuestions([...current.questions, question]),
    }));
    setSelectedId(question.id);
  };

  const removeQuestion = (id: string) => {
    mutateDraft((current) => {
      const next = current.questions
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
      if (effectiveSelectedId === id) setSelectedId(next[0]?.id ?? null);
      return { ...current, questions: denseQuestions(next) };
    });
  };

  const remove = (id: string) => {
    if (activeStep.kind !== 'editing') return;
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
    if (!pendingRemoval || activeStep.kind !== 'editing') return;
    const { id } = pendingRemoval;
    setPendingRemoval(null);
    removeQuestion(id);
  };

  const cancelRemoval = () => setPendingRemoval(null);

  const reorder = (fromId: string, toId: string) => {
    if (activeStep.kind !== 'editing' || fromId === toId) return;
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
      survey: confirmedValue,
      sendLocked,
      valid,
    });
  };

  const discardLeftoverEdit = () => {
    dispatch({ type: 'show_stored' });
  };

  const saveFailure =
    sentWrite.kind === 'failed' && sentWrite.write === 'save' ? sentWrite.cause : null;
  const startFailure =
    sentWrite.kind === 'failed' && sentWrite.write === 'open' ? sentWrite.cause : null;

  const saveError =
    activeEdit !== null && activeStep.kind === 'editing' && saveFailure
      ? choiceOwed
        ? isDisplayableRejection(saveFailure)
          ? formatSaveError(saveFailure)
          : null
        : formatSaveError(saveFailure)
      : null;

  const startError =
    activeStep.kind === 'editing' && startFailure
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
