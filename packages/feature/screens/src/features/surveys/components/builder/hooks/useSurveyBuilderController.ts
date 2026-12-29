import { ApiError } from '../../../../../lib/api/types';
import { mapUnknownError } from '../../../../../lib/api/errorMapper';
import { SURVEY_BUILDER_COPY } from '../../../../../lib/copy/surveys';
import { fetchEntityLinksBySource } from '../../../../../lib/api/entity-links';
import { useQuery } from '@tanstack/react-query';
import * as React from 'react';
import { useOpenSurvey, useSurveyQuestionMutations } from '../../../hooks/useSurveys';
import { useSelectedOutcomeTask } from '../../../hooks/useSelectedOutcomeTask';
import type { QuestionKind, Survey, SurveyQuestion } from '../../../types';
import { hasInvalidChoiceOptions } from '../lib/optionValidation';
import {
  applyServerQuestionId,
  denseQuestions,
  newQuestion,
  questionSignature,
} from '../lib/questionDraft';
import { hasInvalidRatingRange } from '../lib/questionValidation';
import { type QuestionCreationAttempt, saveSurveyDraft } from '../lib/saveSurveyDraft';

function hasInvalidQuestion(question: SurveyQuestion): boolean {
  return (
    question.prompt.trim().length === 0 ||
    hasInvalidChoiceOptions(question) ||
    hasInvalidRatingRange(question)
  );
}

export function useSurveyBuilderController(args: {
  survey: Survey;
  canManage: boolean;
  gateState?: 'loading' | 'error' | 'absent' | undefined;
  onBack: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}): {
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
  savedAt: Date | null;
  isSaving: boolean;
  saveFailed: boolean;
  saveError: string | null;
  outcomeTaskId: string | null;
  outcomeTask: { display_id: string; title: string } | null;
  hasOutcomeTask: boolean;
  hasPendingOutcomeTaskChange: boolean;
  canClearSavedOutcomeTask: boolean;
  excludedOutcomeTaskIds: string[];
  outcomeTaskLoading: boolean;
  outcomeTaskLoadError: boolean;
  outcomeTaskError: string | undefined;
  setOutcomeTask: (taskId: string) => void;
  cancelOutcomeTaskChange: () => void;
  clearOutcomeTask: () => void;
  preview: boolean;
  setPreview: (open: boolean) => void;
  launchOpen: boolean;
  setLaunchOpen: (open: boolean) => void;
  launchPending: boolean;
  launchError: ApiError | null;
  launchSaveFailed: boolean;
  launchOptionValidationFailed: boolean;
  confirmLaunch: () => void;
  patch: (next: SurveyQuestion) => void;
  add: (kind?: QuestionKind) => void;
  remove: (id: string) => void;
  pendingRemoval: { id: string; childCount: number } | null;
  confirmRemoval: () => void;
  cancelRemoval: () => void;
  reorder: (fromIndex: number, toIndex: number) => void;
  save: () => Promise<boolean>;
} {
  const { survey, canManage, gateState, onBack } = args;
  const [questions, setQuestions] = React.useState<SurveyQuestion[]>(survey.questions ?? []);
  const questionsRef = React.useRef(questions);
  const [title, setTitle] = React.useState(survey.title);
  const titleRef = React.useRef(title);
  const savedTitleRef = React.useRef(survey.title);
  const [description, setDescription] = React.useState(survey.description ?? '');
  const descriptionRef = React.useRef(description);
  const savedDescriptionRef = React.useRef(survey.description ?? '');
  type OutcomeTaskChoice =
    | { kind: 'unchanged' }
    | { kind: 'clear' }
    | { kind: 'replace'; taskId: string };
  const outcomeTaskChoiceRef = React.useRef<OutcomeTaskChoice>({ kind: 'unchanged' });
  const [outcomeTaskChoice, setOutcomeTaskChoice] = React.useState<OutcomeTaskChoice>({
    kind: 'unchanged',
  });
  const outcomeLinks = useQuery({
    queryKey: [
      'entity-links',
      'source',
      'survey',
      survey.primary_managed_system_id,
      survey.id,
    ],
    queryFn: ({ signal }) => fetchEntityLinksBySource('survey', survey.id, { signal }),
    enabled: survey.type === 'outcome',
    retry: false,
  });
  const activeOutcomeLink = outcomeLinks.isSuccess
    ? outcomeLinks.data.items.find(
        (link) =>
          link.source_type === 'survey' &&
          link.target_type === 'task' &&
          link.relation_type === 'measures_outcome_of' &&
          link.status === 'active',
      )
    : undefined;
  const savedAllowedTask =
    activeOutcomeLink?.visibility_state === 'allowed' &&
    activeOutcomeLink.target_summary?.type === 'task'
      ? activeOutcomeLink.target_summary
      : null;
  const savedHasOutcomeTask = activeOutcomeLink !== undefined;
  const savedOutcomeTaskId = savedAllowedTask?.id ?? null;
  const savedOutcomeTaskSummary = savedAllowedTask
    ? { display_id: savedAllowedTask.display_id, title: savedAllowedTask.title }
    : null;
  const savedQuestionsRef = React.useRef<SurveyQuestion[]>(survey.questions ?? []);
  const [selectedId, setSelectedId] = React.useState<string | null>(questions[0]?.id ?? null);
  const [dirty, setDirty] = React.useState(false);
  const [savedAt, setSavedAt] = React.useState<Date | null>(null);
  const [isSaving, setIsSaving] = React.useState(false);
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const saveFailed = saveError !== null;
  const clearSaveError = () => setSaveError(null);
  const creationAttempts = React.useRef(new Map<string, QuestionCreationAttempt>());
  const [preview, setPreview] = React.useState(false);
  const [launchOpen, setLaunchOpenState] = React.useState(false);
  const [pendingRemoval, setPendingRemoval] = React.useState<{
    id: string;
    childCount: number;
  } | null>(null);
  const [launchSaveFailed, setLaunchSaveFailed] = React.useState(false);
  const [launchOptionValidationFailed, setLaunchOptionValidationFailed] = React.useState(false);
  const mutations = useSurveyQuestionMutations(survey.id);
  const openSurvey = useOpenSurvey(survey.id);
  const editable = canManage && survey.status === 'draft' && !gateState;
  const replacementTaskId = outcomeTaskChoice.kind === 'replace' ? outcomeTaskChoice.taskId : null;
  const selectedReplacement = useSelectedOutcomeTask(replacementTaskId, {
    enabled: survey.type === 'outcome' && editable && !outcomeLinks.isError,
    systemId: survey.primary_managed_system_id,
  });
  const resolvedReplacement = selectedReplacement.task;
  const outcomeTaskId =
    outcomeTaskChoice.kind === 'clear'
      ? null
      : outcomeTaskChoice.kind === 'replace' && resolvedReplacement
        ? resolvedReplacement.id
        : savedOutcomeTaskId;
  const outcomeTask =
    outcomeTaskChoice.kind === 'clear'
      ? null
      : outcomeTaskChoice.kind === 'replace' && resolvedReplacement
        ? { display_id: resolvedReplacement.display_id, title: resolvedReplacement.title }
        : savedOutcomeTaskSummary;
  const hasOutcomeTask =
    outcomeTaskChoice.kind === 'clear'
      ? false
      : outcomeTaskChoice.kind === 'replace' && resolvedReplacement
        ? true
        : savedHasOutcomeTask;
  const outcomeTaskError =
    outcomeTaskChoice.kind === 'replace' ? selectedReplacement.errorMessage : undefined;
  const hasPendingOutcomeTaskChange = outcomeTaskChoice.kind !== 'unchanged';
  const canClearSavedOutcomeTask = savedHasOutcomeTask && outcomeTaskChoice.kind !== 'clear';
  const excludedOutcomeTaskIds = [savedOutcomeTaskId, replacementTaskId].filter(
    (id): id is string => id !== null,
  );
  const selected = questions.find((question) => question.id === selectedId) ?? null;
  const updateDirty = (next: boolean) => {
    setDirty(next);
    args.onDirtyChange?.(next);
  };
  const isDraftClean = () => {
    const savedQuestions = savedQuestionsRef.current;
    const questionsAreSaved =
      questionsRef.current.length === savedQuestions.length &&
      questionsRef.current.every((question, index) => {
        const savedQuestion = savedQuestions[index];
        return (
          savedQuestion?.id === question.id &&
          questionSignature(savedQuestion) === questionSignature(question)
        );
      });
    return (
      titleRef.current === savedTitleRef.current &&
      descriptionRef.current === savedDescriptionRef.current &&
      outcomeTaskChoiceRef.current.kind === 'unchanged' &&
      questionsAreSaved
    );
  };
  const setOutcomeTask = (taskId: string) => {
    const next: OutcomeTaskChoice = { kind: 'replace', taskId };
    outcomeTaskChoiceRef.current = next;
    setOutcomeTaskChoice(next);
    updateDirty(true);
    clearSaveError();
  };
  const cancelOutcomeTaskChange = () => {
    const next: OutcomeTaskChoice = { kind: 'unchanged' };
    outcomeTaskChoiceRef.current = next;
    setOutcomeTaskChoice(next);
    updateDirty(!isDraftClean());
    clearSaveError();
  };
  const clearOutcomeTask = () => {
    const next: OutcomeTaskChoice = { kind: 'clear' };
    outcomeTaskChoiceRef.current = next;
    setOutcomeTaskChoice(next);
    updateDirty(true);
    clearSaveError();
  };
  const setLaunchOpen = (open: boolean) => {
    setLaunchOpenState(open);
    if (open) {
      setLaunchSaveFailed(false);
      setLaunchOptionValidationFailed(false);
    }
  };
  const updateQuestions = (update: (current: SurveyQuestion[]) => SurveyQuestion[]) => {
    const next = update(questionsRef.current);
    questionsRef.current = next;
    setQuestions(next);
  };

  const patch = (next: SurveyQuestion) => {
    updateQuestions((all) => {
      const current = all.find((question) => question.id === next.id);
      if (!current) return all;
      const nextKeys = new Set(next.options?.map((option) => option.key) ?? []);
      const removedKeys = new Set(
        (current.options ?? []).map((option) => option.key).filter((key) => !nextKeys.has(key)),
      );
      const firstRemainingKey = next.options?.[0]?.key ?? null;
      return all.map((question) => {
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
      });
    });
    updateDirty(true);
    clearSaveError();
  };

  const add = (kind: QuestionKind = 'single_choice') => {
    const localQuestion = newQuestion(survey.id, questionsRef.current.length, kind);
    updateQuestions((all) => [...all, localQuestion]);
    setSelectedId(localQuestion.id);
    updateDirty(true);
    clearSaveError();
  };

  const removeQuestion = (id: string) => {
    updateQuestions((all) => {
      const next = all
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
      if (selectedId === id) setSelectedId(next[0]?.id ?? null);
      return denseQuestions(next);
    });
    updateDirty(true);
    clearSaveError();
  };

  const remove = (id: string) => {
    const childCount = questionsRef.current.filter(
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

  const reorder = (fromIndex: number, toIndex: number) => {
    if (fromIndex === toIndex) return;
    updateQuestions((all) => {
      const next = [...all];
      const [moved] = next.splice(fromIndex, 1);
      if (!moved) return all;
      next.splice(toIndex, 0, moved);
      return denseQuestions(next);
    });
    updateDirty(true);
    clearSaveError();
  };

  const replaceLocalId = (localId: string, serverId: string) => {
    updateQuestions((all) => applyServerQuestionId(all, localId, serverId));
    setSelectedId((current) => (current === localId ? serverId : current));
  };

  const onTitleChange = (value: string) => {
    titleRef.current = value;
    setTitle(value);
    updateDirty(true);
    clearSaveError();
  };

  const onDescriptionChange = (value: string) => {
    descriptionRef.current = value;
    setDescription(value);
    updateDirty(true);
    clearSaveError();
  };

  const confirmLaunch = () => {
    setLaunchSaveFailed(false);
    setLaunchOptionValidationFailed(false);
    void (async () => {
      if (!titleRef.current.trim()) {
        setLaunchOpen(false);
        return;
      }
      const invalidQuestion = questionsRef.current.find(hasInvalidQuestion);
      if (invalidQuestion) {
        setSelectedId(invalidQuestion.id);
        if (invalidQuestion.prompt.trim().length === 0 || hasInvalidRatingRange(invalidQuestion))
          setLaunchOpen(false);
        else setLaunchOptionValidationFailed(true);
        return;
      }
      if (dirty && !(await save())) {
        setLaunchSaveFailed(true);
        return;
      }
      openSurvey.mutate(undefined, {
        onSuccess: () => {
          setLaunchOpen(false);
          onBack();
        },
      });
    })();
  };

  const save = async (): Promise<boolean> => {
    if (!titleRef.current.trim()) {
      clearSaveError();
      return false;
    }
    const invalidQuestion = questionsRef.current.find(hasInvalidQuestion);
    if (invalidQuestion) {
      setSelectedId(invalidQuestion.id);
      clearSaveError();
      return false;
    }
    setIsSaving(true);
    clearSaveError();
    try {
      const currentChoice = outcomeTaskChoiceRef.current;
      const outcomeTaskPatch: string | null | undefined =
        currentChoice.kind === 'clear'
          ? null
          : currentChoice.kind === 'replace' &&
              resolvedReplacement !== null &&
              resolvedReplacement.id === currentChoice.taskId
            ? currentChoice.taskId
            : undefined;
      const savedAt = await saveSurveyDraft({
        creationAttempts: creationAttempts.current,
        questionsRef,
        titleRef,
        savedTitleRef,
        descriptionRef,
        savedDescriptionRef,
        ...(outcomeTaskPatch !== undefined ? { outcomeTaskId: outcomeTaskPatch } : {}),
        onOutcomeTaskSaved: (savedId) => {
          const latestChoice = outcomeTaskChoiceRef.current;
          const matchesSent =
            (savedId === null && latestChoice.kind === 'clear') ||
            (savedId !== null && latestChoice.kind === 'replace' && latestChoice.taskId === savedId);
          if (matchesSent) {
            outcomeTaskChoiceRef.current = { kind: 'unchanged' };
            setOutcomeTaskChoice({ kind: 'unchanged' });
          }
        },
        savedQuestionsRef,
        replaceLocalId,
        updateQuestions,
        mutations: {
          updateSurvey: (body) => mutations.updateSurvey.mutateAsync(body),
          remove: (id) => mutations.remove.mutateAsync(id),
          create: (body, idempotencyKey) => mutations.create.mutateAsync({ body, idempotencyKey }),
          update: (args) => mutations.update.mutateAsync(args),
          reorder: (questionIds) => mutations.reorder.mutateAsync(questionIds),
        },
      });
      setSavedAt(savedAt);
      const isClean = isDraftClean();
      updateDirty(!isClean);
      return isClean;
    } catch (cause) {
      updateDirty(true);
      const fields = cause instanceof ApiError && Array.isArray(cause.detail?.fields) ? cause.detail.fields : [];
      const reloadReason = fields.find((field: { path?: unknown; code?: unknown }) => {
        if (!field || typeof field !== 'object') return false;
        return field.code === 'not_draft' || (Array.isArray(field.path) && field.path[0] === 'question_ids' && field.code === 'invalid');
      });
      let message = cause instanceof ApiError ? mapUnknownError(cause).message : SURVEY_BUILDER_COPY.saveFailed;
      if (reloadReason?.code === 'not_draft') message = SURVEY_BUILDER_COPY.notDraft;
      else if (reloadReason) message = SURVEY_BUILDER_COPY.questionsChanged;
      setSaveError(message);
      return false;
    } finally {
      setIsSaving(false);
    }
  };

  return {
    title,
    onTitleChange,
    description,
    onDescriptionChange,
    questions,
    selected,
    selectedId,
    select: setSelectedId,
    editable,
    dirty,
    savedAt,
    isSaving,
    saveFailed,
    saveError,
    outcomeTaskId,
    outcomeTask,
    hasOutcomeTask,
    hasPendingOutcomeTaskChange,
    canClearSavedOutcomeTask,
    excludedOutcomeTaskIds,
    outcomeTaskLoading: outcomeLinks.isLoading || selectedReplacement.isFetching,
    outcomeTaskLoadError: outcomeLinks.isError,
    outcomeTaskError,
    setOutcomeTask,
    cancelOutcomeTaskChange,
    clearOutcomeTask,
    preview,
    setPreview,
    launchOpen,
    setLaunchOpen,
    launchPending: openSurvey.isPending || isSaving,
    launchError: openSurvey.error,
    launchSaveFailed,
    launchOptionValidationFailed,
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
