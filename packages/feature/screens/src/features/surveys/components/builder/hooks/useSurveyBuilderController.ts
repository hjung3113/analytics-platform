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
  storedTaskFromSurvey,
  toDraftSaveBody,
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
  sendLocked: boolean;
  checking: boolean;
  saveFailed: boolean;
  saveError: string | null;
  startMovedNotice: boolean;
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
  const [confirming, setConfirming] = React.useState<string | null>(null);
  const [comparing, setComparing] = React.useState<string | null>(null);
  const [selectedId, setSelectedId] = React.useState<string | null>(
    () => storedSurvey.questions?.[0]?.id ?? null,
  );
  const [savedAt, setSavedAt] = React.useState<Date | null>(null);
  const [preview, setPreview] = React.useState(false);
  const [pendingRemoval, setPendingRemoval] = React.useState<{
    id: string;
    childCount: number;
  } | null>(null);
  const [saveErrorState, setSaveErrorState] = React.useState<{
    draft: Draft;
    message: string;
  } | null>(null);
  const [startMovedNotice, setStartMovedNotice] = React.useState(false);

  const saveDraft = useSaveSurveyDraft(survey.id);
  const openSurvey = useOpenSurvey(survey.id);

  // Rule 1: pure reconciliation on every confirmed read.
  const reconciledEdit =
    confirmedSurvey.state === 'known' ? reconcileDraft(edit, confirmedSurvey.value) : edit;
  if (reconciledEdit !== edit) {
    if (
      edit !== null &&
      edit.unanswered !== null &&
      confirmedSurvey.state === 'known' &&
      confirmedSurvey.value.status === 'draft' &&
      confirmedSurvey.value.updated_at !== edit.basedOn &&
      (reconciledEdit === null || reconciledEdit.basedOn === confirmedSurvey.value.updated_at)
    ) {
      setSavedAt(new Date());
    }
    setEdit(reconciledEdit);
  }
  const activeEdit = reconciledEdit;
  const choiceOwed = isChoiceOwed(activeEdit, storedSurvey);

  // Rule 3: Start belongs to one version. A local edit or a confirmed read with another version or status closes it.
  let activeConfirming = confirming;
  if (activeConfirming !== null) {
    if (activeEdit !== null) {
      activeConfirming = null;
      setConfirming(null);
    } else if (confirmedSurvey.state === 'known') {
      if (confirmedSurvey.value.status !== 'draft') {
        activeConfirming = null;
        setConfirming(null);
      } else if (confirmedSurvey.value.updated_at !== activeConfirming) {
        activeConfirming = null;
        setConfirming(null);
        setStartMovedNotice(true);
      }
    }
  }

  // Comparison dialog belongs to one stored version. If the version moves or choice is no longer owed, close it.
  let activeComparing = comparing;
  if (
    activeComparing !== null &&
    (!choiceOwed ||
      (confirmedSurvey.state === 'known' && confirmedSurvey.value.updated_at !== activeComparing))
  ) {
    activeComparing = null;
    setComparing(null);
  }

  const dirty = activeEdit !== null;
  React.useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const editable = canManage && storedSurvey.status === 'draft' && !gateState;
  const displayedDraft = activeEdit ? activeEdit.draft : draftFromSurvey(storedSurvey);
  const { title, description, questions } = displayedDraft;

  const effectiveSelectedId =
    selectedId && questions.some((question) => question.id === selectedId)
      ? selectedId
      : (questions[0]?.id ?? null);
  const selected = questions.find((question) => question.id === effectiveSelectedId) ?? null;

  const checking = confirmedSurvey.state === 'unknown' && confirmedSurvey.pending;
  const isSaving = saveDraft.isPending;
  const sendLocked =
    confirmedSurvey.state !== 'known' || isSaving || writeInFlight || openSurvey.isPending;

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
    setStartMovedNotice(false);
    setConfirming(null);
    setEdit((current) => {
      const base = current ?? {
        basedOn: storedSurvey.updated_at,
        draft: draftFromSurvey(storedSurvey),
        unanswered: null,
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
    if (!pendingRemoval) return;
    const { id } = pendingRemoval;
    setPendingRemoval(null);
    removeQuestion(id);
  };

  const cancelRemoval = () => setPendingRemoval(null);

  const reorder = (fromId: string, toId: string) => {
    if (fromId === toId) return;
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

  const sendSave = (options?: { ifMatch?: string; openConfirmAfterSave?: boolean }) => {
    if (sendLocked || activeEdit === null) return;
    if (!options?.ifMatch && choiceOwed) {
      setComparing(storedSurvey.updated_at);
      return;
    }
    if (!validateCurrentDraft()) return;

    const ifMatch = options?.ifMatch ?? activeEdit.basedOn;
    const sentDraft = activeEdit.draft;
    const previousUnanswered = activeEdit.unanswered;
    const body = toDraftSaveBody(sentDraft);

    setStartMovedNotice(false);
    setSaveErrorState(null);
    setEdit((current) => (current ? { ...current, unanswered: sentDraft } : current));

    saveDraft.mutate(
      { body, ifMatch },
      {
        onSuccess: (saved) => {
          setEdit((current) => {
            if (current === null || current.draft === sentDraft) return null;
            return {
              basedOn: saved.updated_at,
              draft: current.draft,
              unanswered: null,
            };
          });
          setSavedAt(new Date());
          setComparing(null);
          if (options?.openConfirmAfterSave) {
            setConfirming(saved.updated_at);
          }
        },
        onError: (cause) => {
          const is4xx = cause instanceof ApiError && cause.status >= 400 && cause.status < 500;
          if (is4xx) {
            setEdit((current) =>
              current && current.unanswered === sentDraft
                ? { ...current, unanswered: previousUnanswered }
                : current,
            );
          }
          if (cause instanceof ApiError && cause.code === 'conflict.stale_write') {
            setComparing(null);
            return;
          }
          const fields =
            cause instanceof ApiError && Array.isArray(cause.detail?.fields)
              ? cause.detail.fields
              : [];
          const reloadReason = fields.find((field: { path?: unknown; code?: unknown }) => {
            if (!field || typeof field !== 'object') return false;
            return (
              field.code === 'not_draft' ||
              (Array.isArray(field.path) &&
                field.path[0] === 'question_ids' &&
                field.code === 'invalid')
            );
          });
          let message =
            cause instanceof ApiError
              ? mapUnknownError(cause).message
              : SURVEY_BUILDER_COPY.saveFailed;
          if (reloadReason?.code === 'not_draft') message = SURVEY_BUILDER_COPY.notDraft;
          else if (reloadReason) message = SURVEY_BUILDER_COPY.questionsChanged;
          setSaveErrorState({ draft: sentDraft, message });
        },
      },
    );
  };

  const save = () => {
    sendSave();
  };

  const requestStart = () => {
    if (sendLocked || questions.length === 0) return;
    if (choiceOwed) {
      setComparing(storedSurvey.updated_at);
      return;
    }
    if (!validateCurrentDraft()) return;
    setStartMovedNotice(false);
    openSurvey.reset();
    if (activeEdit === null) {
      setConfirming(storedSurvey.updated_at);
    } else {
      sendSave({ openConfirmAfterSave: true });
    }
  };

  const confirmLaunch = () => {
    if (sendLocked || activeConfirming === null || activeEdit !== null) return;
    const version = activeConfirming;
    openSurvey.mutate(
      { ifMatch: version },
      {
        onSuccess: () => {
          setConfirming(null);
          onBack();
        },
      },
    );
  };

  const closeLaunch = () => {
    setConfirming(null);
  };

  const openComparison = () => {
    if (choiceOwed) setComparing(storedSurvey.updated_at);
  };

  const closeComparison = () => setComparing(null);

  const useStoredDraft = () => {
    setEdit(null);
    setComparing(null);
    setSaveErrorState(null);
  };

  const saveMineFromComparison = () => {
    if (activeComparing) sendSave({ ifMatch: activeComparing });
  };

  const discardLeftoverEdit = () => {
    setEdit(null);
    setSaveErrorState(null);
  };

  const saveError =
    activeEdit !== null &&
    !choiceOwed &&
    saveErrorState !== null &&
    saveErrorState.draft === activeEdit.draft
      ? saveErrorState.message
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
    dirty,
    hasLeftoverEditOnNonDraft: storedSurvey.status !== 'draft' && activeEdit !== null,
    discardLeftoverEdit,
    choiceOwed,
    comparing: activeComparing !== null,
    openComparison,
    closeComparison,
    useStoredDraft,
    saveMineFromComparison,
    savedAt,
    isSaving,
    sendLocked,
    checking,
    saveFailed: saveError !== null,
    saveError,
    startMovedNotice,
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
    launchOpen: activeConfirming !== null,
    closeLaunch,
    requestStart,
    launchPending: openSurvey.isPending,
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
