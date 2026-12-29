import { ApiError } from '../../../../../lib/api/types';
import { mapUnknownError } from '../../../../../lib/api/errorMapper';
import { SURVEY_BUILDER_COPY } from '../../../../../lib/copy/surveys';
import type { ConfirmedQueryValue } from '../../../../../lib/query/useConfirmedQueryValue';
import type { RereadFailure } from '../../../../../components/RereadFailedNotice';
import * as React from 'react';
import { useSelectedOutcomeTask } from '../../../hooks/useSelectedOutcomeTask';
import { useOpenSurvey, useSaveSurveyDraft } from '../../../hooks/useSurveys';
import type { QuestionKind, Survey, SurveyQuestion } from '../../../types';
import {
  type Draft,
  type DraftEdit,
  type StoredTaskProjection,
  draftFromSurvey,
  isChoiceOwed,
  reconcileDraft,
  storedLinkIdFromSurvey,
  storedTaskFromSurvey,
  toDraftSaveBody,
} from '../lib/draftState';
import { hasInvalidChoiceOptions } from '../lib/optionValidation';
import { denseQuestions, newQuestion } from '../lib/questionDraft';
import { hasInvalidRatingRange } from '../lib/questionValidation';

type Step =
  | { kind: 'editing' }
  | { kind: 'waiting'; thenStart: boolean; target: 'save' | 'open'; version?: string }
  | { kind: 'choosing'; version: string }
  | { kind: 'starting'; version: string };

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
  sendLocked: boolean;
  checking: boolean;
  saveFailed: boolean;
  saveError: string | null;
  startMovedNotice: boolean;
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
  launchPending: boolean;
  launchError: ApiError | null;
  confirmLaunch: () => void;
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

  const [edit, setEdit] = React.useState<DraftEdit>(null);
  const [step, setStep] = React.useState<Step>({ kind: 'editing' });
  const [selectedId, setSelectedId] = React.useState<string | null>(
    () => storedSurvey.questions?.[0]?.id ?? null,
  );
  const [savedAt, setSavedAt] = React.useState<Date | null>(null);
  const [preview, setPreview] = React.useState(false);
  const [pendingRemoval, setPendingRemoval] = React.useState<{
    id: string;
    childCount: number;
  } | null>(null);
  const [startMovedNotice, setStartMovedNotice] = React.useState(false);

  const saveDraft = useSaveSurveyDraft(survey.id);
  const openSurvey = useOpenSurvey(survey.id);

  const savePending = saveDraft.isPending;
  const openPending = openSurvey.isPending;
  const writeRunning =
    step.kind === 'waiting' && (step.target === 'save' ? savePending : openPending);

  // Rule 1: pure reconciliation on every confirmed read once any running write ends.
  const canReconcile = confirmedSurvey.state === 'known' && !writeRunning;
  const reconciledEdit = canReconcile ? reconcileDraft(edit, confirmedSurvey.value) : edit;
  if (reconciledEdit !== edit) {
    setEdit(reconciledEdit);
  }
  const activeEdit = reconciledEdit;
  const choiceOwed = isChoiceOwed(activeEdit, storedSurvey);

  let activeStep: Step = step;
  const openConfirmed =
    step.kind === 'waiting' &&
    step.target === 'open' &&
    !openPending &&
    confirmedSurvey.state === 'known' &&
    confirmedSurvey.value.status === 'open';

  if (step.kind === 'waiting' && !writeRunning && confirmedSurvey.state === 'known') {
    if (step.target === 'save') {
      if (activeEdit === null && confirmedSurvey.value.status === 'draft') {
        setSavedAt(new Date(confirmedSurvey.value.updated_at));
        activeStep = step.thenStart
          ? { kind: 'starting', version: confirmedSurvey.value.updated_at }
          : { kind: 'editing' };
      } else {
        activeStep = { kind: 'editing' };
      }
      setStep(activeStep);
    } else if (!openConfirmed) {
      if (confirmedSurvey.value.status !== 'draft') {
        activeStep = { kind: 'editing' };
      } else if (step.version && confirmedSurvey.value.updated_at !== step.version) {
        activeStep = { kind: 'editing' };
        setStartMovedNotice(true);
      } else if (step.version) {
        activeStep = { kind: 'starting', version: step.version };
      } else {
        activeStep = { kind: 'editing' };
      }
      setStep(activeStep);
    }
  } else if (step.kind === 'starting') {
    if (activeEdit !== null) {
      activeStep = { kind: 'editing' };
      setStep(activeStep);
    } else if (confirmedSurvey.state === 'known') {
      if (confirmedSurvey.value.status !== 'draft') {
        activeStep = { kind: 'editing' };
        setStep(activeStep);
      } else if (confirmedSurvey.value.updated_at !== step.version) {
        activeStep = { kind: 'editing' };
        setStep(activeStep);
        setStartMovedNotice(true);
      }
    }
  } else if (step.kind === 'choosing') {
    if (
      !choiceOwed ||
      (confirmedSurvey.state === 'known' && confirmedSurvey.value.updated_at !== step.version)
    ) {
      activeStep = { kind: 'editing' };
      setStep(activeStep);
    }
  }

  const onBackRef = React.useRef(onBack);
  React.useEffect(() => {
    onBackRef.current = onBack;
  });
  React.useEffect(() => {
    if (!openConfirmed) return;
    setStep({ kind: 'editing' });
    onBackRef.current();
  }, [openConfirmed]);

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
  const isSaving = activeStep.kind === 'waiting' && activeStep.target === 'save' && savePending;
  const waitingSaveConfirm =
    activeStep.kind === 'waiting' && activeStep.target === 'save' && !savePending;
  const sendLocked =
    confirmedSurvey.state !== 'known' ||
    activeStep.kind === 'waiting' ||
    savePending ||
    openPending ||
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
    if (activeStep.kind !== 'editing') return;
    setStartMovedNotice(false);
    saveDraft.reset();
    setEdit((current) => {
      const base = current ?? {
        basedOn: storedSurvey.updated_at,
        baseLinkId: storedLinkIdFromSurvey(storedSurvey),
        draft: draftFromSurvey(storedSurvey),
        saveMayLand: false,
      };
      return {
        ...base,
        draft: updater(base.draft),
      };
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

  const sendSave = (targetEdit: NonNullable<DraftEdit>, thenStart: boolean) => {
    const body = toDraftSaveBody(targetEdit.draft);
    setStartMovedNotice(false);
    saveDraft.reset();
    setStep({ kind: 'waiting', thenStart, target: 'save' });

    saveDraft.mutate(
      { body, ifMatch: targetEdit.basedOn },
      {
        onError: (cause) => {
          const isClientRejection =
            cause instanceof ApiError &&
            cause.status >= 400 &&
            cause.status < 500 &&
            cause.status !== 408;
          if (!isClientRejection) {
            setEdit((current) => (current ? { ...current, saveMayLand: true } : current));
          }
        },
      },
    );
  };

  const save = () => {
    if (sendLocked || activeEdit === null) return;
    if (choiceOwed) {
      setStep({ kind: 'choosing', version: storedSurvey.updated_at });
      return;
    }
    if (!validateCurrentDraft()) return;
    sendSave(activeEdit, false);
  };

  const requestStart = () => {
    if (sendLocked || questions.length === 0) return;
    if (choiceOwed) {
      setStep({ kind: 'choosing', version: storedSurvey.updated_at });
      return;
    }
    if (!validateCurrentDraft()) return;
    setStartMovedNotice(false);
    openSurvey.reset();
    if (activeEdit === null) {
      setStep({ kind: 'starting', version: storedSurvey.updated_at });
    } else {
      sendSave(activeEdit, true);
    }
  };

  const confirmLaunch = () => {
    if (sendLocked || activeStep.kind !== 'starting' || activeEdit !== null) return;
    const version = activeStep.version;
    setStep({ kind: 'waiting', thenStart: false, target: 'open', version });
    openSurvey.mutate({ ifMatch: version });
  };

  const closeLaunch = () => {
    if (openPending) return;
    setStep({ kind: 'editing' });
  };

  const openComparison = () => {
    if (choiceOwed && activeStep.kind === 'editing') {
      setStep({ kind: 'choosing', version: storedSurvey.updated_at });
    }
  };

  const closeComparison = () => {
    if (activeStep.kind === 'choosing') setStep({ kind: 'editing' });
  };

  const useStoredDraft = () => {
    if (sendLocked || activeStep.kind !== 'choosing') return;
    setEdit(null);
    setStep({ kind: 'editing' });
    saveDraft.reset();
  };

  const saveMineFromComparison = () => {
    if (
      sendLocked ||
      activeStep.kind !== 'choosing' ||
      activeEdit === null ||
      confirmedSurvey.state !== 'known'
    ) {
      return;
    }
    if (!validateCurrentDraft()) {
      setStep({ kind: 'editing' });
      return;
    }
    const rebased: NonNullable<DraftEdit> = {
      basedOn: confirmedSurvey.value.updated_at,
      baseLinkId: storedLinkIdFromSurvey(confirmedSurvey.value),
      draft: activeEdit.draft,
      saveMayLand: false,
    };
    setEdit(rebased);
    sendSave(rebased, false);
  };

  const discardLeftoverEdit = () => {
    setEdit(null);
    saveDraft.reset();
  };

  const saveError =
    activeEdit !== null && !choiceOwed && activeStep.kind === 'editing'
      ? formatSaveError(saveDraft.error)
      : null;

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
    sendLocked,
    checking,
    saveFailed: saveError !== null,
    saveError,
    startMovedNotice,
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
    launchOpen:
      activeStep.kind === 'starting' ||
      (activeStep.kind === 'waiting' && activeStep.target === 'open'),
    closeLaunch,
    requestStart,
    launchPending: openPending,
    launchError: openSurvey.error,
    confirmLaunch,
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
