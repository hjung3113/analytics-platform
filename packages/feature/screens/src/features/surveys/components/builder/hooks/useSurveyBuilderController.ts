import { ApiError } from '../../../../../lib/api/types';
import { mapUnknownError } from '../../../../../lib/api/errorMapper';
import { SURVEY_BUILDER_COPY } from '../../../../../lib/copy/surveys';
import type { ConfirmedQueryValue } from '../../../../../lib/query/useConfirmedQueryValue';
import { useQueryClient } from '@tanstack/react-query';
import * as React from 'react';
import {
  surveyKeys,
  useOpenSurvey,
  useSaveSurveyDraft,
} from '../../../hooks/useSurveys';
import type { SurveyRead } from '../../../policy/resultsReadDenial';
import type { QuestionKind, Survey, SurveyQuestion } from '../../../types';
import {
  type DraftConflict,
  type DraftSnapshot,
  type OutcomeTaskState,
  draftDiffersFromServer,
  draftMatchesSent,
  mergeDraftSnapshot,
  snapshotFromSurvey,
  toDraftSaveBody,
} from '../lib/mergeSurveyDraft';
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

function isFullSurveyResponse(value: unknown): value is Survey {
  return (
    typeof value === 'object' &&
    value !== null &&
    'updated_at' in value &&
    typeof (value as { updated_at?: unknown }).updated_at === 'string' &&
    'questions' in value &&
    Array.isArray((value as { questions?: unknown }).questions)
  );
}

export function useSurveyBuilderController(args: {
  survey: Survey;
  confirmedSurvey?: ConfirmedQueryValue<Survey> | undefined;
  writeInFlight?: boolean | undefined;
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
  sendLocked: boolean;
  checking: boolean;
  saveFailed: boolean;
  saveError: string | null;
  conflicts: DraftConflict[];
  outcomeTaskId: string | null;
  outcomeTask: { display_id: string; title: string } | null;
  hasOutcomeTask: boolean;
  setOutcomeTask: (task: { id: string; display_id: string; title: string } | null) => void;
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
  const { survey, confirmedSurvey, writeInFlight = false, canManage, gateState, onBack, onDirtyChange } = args;
  const queryClient = useQueryClient();
  const isScreenBacked = confirmedSurvey !== undefined;

  const initialSurvey = confirmedSurvey?.state === 'known' ? confirmedSurvey.value : survey;
  const [initialSnapshot] = React.useState<DraftSnapshot>(() => snapshotFromSurvey(initialSurvey));
  const [baseSnapshot, setBaseSnapshot] = React.useState<DraftSnapshot>(initialSnapshot);
  const baseSnapshotRef = React.useRef<DraftSnapshot>(initialSnapshot);

  const [title, setTitle] = React.useState(initialSnapshot.title);
  const titleRef = React.useRef(initialSnapshot.title);
  const [description, setDescription] = React.useState(initialSnapshot.description);
  const descriptionRef = React.useRef(initialSnapshot.description);
  const [questions, setQuestions] = React.useState<SurveyQuestion[]>(initialSnapshot.questions);
  const questionsRef = React.useRef<SurveyQuestion[]>(initialSnapshot.questions);
  const [outcomeTaskState, setOutcomeTaskState] = React.useState<OutcomeTaskState>(
    initialSnapshot.outcomeTask,
  );
  const outcomeTaskRef = React.useRef<OutcomeTaskState>(initialSnapshot.outcomeTask);

  const [selectedId, setSelectedId] = React.useState<string | null>(
    initialSnapshot.questions[0]?.id ?? null,
  );
  const [savedAt, setSavedAt] = React.useState<Date | null>(null);
  const [isSaving, setIsSaving] = React.useState(false);
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const [conflicts, setConflicts] = React.useState<DraftConflict[]>([]);
  const [unansweredVersion, setUnansweredVersion] = React.useState<string | null>(null);
  const [awaitingPostWriteRead, setAwaitingPostWriteRead] = React.useState(false);
  const awaitingPostWriteReadRef = React.useRef(false);
  const lastSentRef = React.useRef<{ version: string; snapshot: DraftSnapshot } | null>(null);
  const lastAppliedConfirmedRef = React.useRef<Survey | null>(
    confirmedSurvey?.state === 'known' ? confirmedSurvey.value : survey,
  );

  const [preview, setPreview] = React.useState(false);
  const [launchOpen, setLaunchOpenState] = React.useState(false);
  const [pendingRemoval, setPendingRemoval] = React.useState<{
    id: string;
    childCount: number;
  } | null>(null);
  const [launchSaveFailed, setLaunchSaveFailed] = React.useState(false);
  const [launchOptionValidationFailed, setLaunchOptionValidationFailed] = React.useState(false);

  const saveDraft = useSaveSurveyDraft(survey.id);
  const openSurvey = useOpenSurvey(survey.id);

  const currentMineSnapshot = React.useCallback(
    (): DraftSnapshot => ({
      version: baseSnapshotRef.current.version,
      title: titleRef.current,
      description: descriptionRef.current,
      questions: questionsRef.current,
      outcomeTask: outcomeTaskRef.current,
    }),
    [],
  );

  const applyServerSnapshot = React.useCallback(
    (incoming: Survey) => {
      if (incoming.status !== 'draft') {
        const hadUnsaved =
          draftDiffersFromServer(currentMineSnapshot(), baseSnapshotRef.current) ||
          awaitingPostWriteReadRef.current;
        if (hadUnsaved) {
          setSaveError(SURVEY_BUILDER_COPY.notDraft);
        }
        awaitingPostWriteReadRef.current = false;
        setAwaitingPostWriteRead(false);
        return;
      }

      const serverSnapshot = snapshotFromSurvey(incoming);
      const sent = lastSentRef.current;
      const { merged, conflicts: nextConflicts } = mergeDraftSnapshot({
        base: baseSnapshotRef.current,
        mine: currentMineSnapshot(),
        server: serverSnapshot,
        sent: sent?.snapshot ?? null,
      });

      baseSnapshotRef.current = serverSnapshot;
      setBaseSnapshot(serverSnapshot);

      titleRef.current = merged.title;
      setTitle(merged.title);
      descriptionRef.current = merged.description;
      setDescription(merged.description);
      questionsRef.current = merged.questions;
      setQuestions(merged.questions);
      outcomeTaskRef.current = merged.outcomeTask;
      setOutcomeTaskState(merged.outcomeTask);
      setSelectedId((current) =>
        current && merged.questions.some((question) => question.id === current)
          ? current
          : (merged.questions[0]?.id ?? null),
      );

      if (nextConflicts.length > 0) {
        setConflicts(nextConflicts);
        setSaveError(null);
      } else if (sent !== null && draftMatchesSent(serverSnapshot, sent.snapshot)) {
        setConflicts([]);
        setSaveError(null);
        setSavedAt(new Date());
      } else if (nextConflicts.length === 0 && !draftDiffersFromServer(merged, serverSnapshot)) {
        setConflicts([]);
      }

      if (sent !== null && serverSnapshot.version !== sent.version) {
        lastSentRef.current = null;
        setUnansweredVersion((current) => (current === sent.version ? null : current));
      } else {
        setUnansweredVersion((current) =>
          current !== null && serverSnapshot.version !== current ? null : current,
        );
      }

      awaitingPostWriteReadRef.current = false;
      setAwaitingPostWriteRead(false);
    },
    [currentMineSnapshot],
  );

  React.useEffect(() => {
    if (!confirmedSurvey || confirmedSurvey.state !== 'known') return;
    if (confirmedSurvey.value === lastAppliedConfirmedRef.current) return;
    lastAppliedConfirmedRef.current = confirmedSurvey.value;
    applyServerSnapshot(confirmedSurvey.value);
  }, [confirmedSurvey, applyServerSnapshot]);

  const currentSnapshot: DraftSnapshot = {
    version: baseSnapshot.version,
    title,
    description,
    questions,
    outcomeTask: outcomeTaskState,
  };
  const hasUnansweredVersion =
    unansweredVersion !== null && baseSnapshot.version === unansweredVersion;
  const dirty =
    draftDiffersFromServer(currentSnapshot, baseSnapshot) ||
    hasUnansweredVersion ||
    awaitingPostWriteRead;

  React.useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const editable = canManage && survey.status === 'draft' && !gateState;
  const selected = questions.find((question) => question.id === selectedId) ?? null;
  const checking =
    confirmedSurvey !== undefined &&
    confirmedSurvey.state === 'unknown' &&
    confirmedSurvey.pending;
  const sendLocked = isScreenBacked
    ? confirmedSurvey.state !== 'known' || isSaving || writeInFlight || openSurvey.isPending
    : isSaving || openSurvey.isPending;

  const outcomeTaskId = outcomeTaskState.kind === 'allowed' ? outcomeTaskState.id : null;
  const outcomeTask =
    outcomeTaskState.kind === 'allowed'
      ? { display_id: outcomeTaskState.display_id, title: outcomeTaskState.title }
      : null;
  const hasOutcomeTask = outcomeTaskState.kind !== 'none';

  const clearSaveError = () => setSaveError(null);

  const setOutcomeTask = (task: { id: string; display_id: string; title: string } | null) => {
    const next: OutcomeTaskState = task
      ? { kind: 'allowed', id: task.id, display_id: task.display_id, title: task.title }
      : { kind: 'none' };
    outcomeTaskRef.current = next;
    setOutcomeTaskState(next);
    clearSaveError();
  };

  const clearOutcomeTask = () => {
    const next: OutcomeTaskState = { kind: 'none' };
    outcomeTaskRef.current = next;
    setOutcomeTaskState(next);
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
    clearSaveError();
  };

  const add = (kind: QuestionKind = 'single_choice') => {
    const existingIds = new Set(questionsRef.current.map((question) => question.id));
    const question = newQuestion(survey.id, questionsRef.current.length, kind, existingIds);
    updateQuestions((all) => [...all, question]);
    setSelectedId(question.id);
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
    clearSaveError();
  };

  const onTitleChange = (value: string) => {
    titleRef.current = value;
    setTitle(value);
    clearSaveError();
  };

  const onDescriptionChange = (value: string) => {
    descriptionRef.current = value;
    setDescription(value);
    clearSaveError();
  };

  const saveDraftNow = async (): Promise<{ ok: boolean; version: string | null }> => {
    if (sendLocked) return { ok: false, version: null };
    if (!titleRef.current.trim()) {
      clearSaveError();
      return { ok: false, version: null };
    }
    const invalidQuestion = questionsRef.current.find(hasInvalidQuestion);
    if (invalidQuestion) {
      setSelectedId(invalidQuestion.id);
      clearSaveError();
      return { ok: false, version: null };
    }

    const sentVersion = baseSnapshotRef.current.version;
    const sentSnapshot = currentMineSnapshot();
    const body = toDraftSaveBody({ mine: sentSnapshot, base: baseSnapshotRef.current });

    lastSentRef.current = { version: sentVersion, snapshot: sentSnapshot };
    awaitingPostWriteReadRef.current = true;
    setAwaitingPostWriteRead(true);
    setIsSaving(true);
    clearSaveError();
    setConflicts([]);

    try {
      const returned = await saveDraft.mutateAsync({ body, ifMatch: sentVersion });
      if (!isScreenBacked) {
        const nextSurvey: Survey = isFullSurveyResponse(returned)
          ? returned
          : {
              ...survey,
              title: sentSnapshot.title,
              description: sentSnapshot.description === '' ? null : sentSnapshot.description,
              questions: denseQuestions(sentSnapshot.questions),
              updated_at: new Date().toISOString(),
            };
        applyServerSnapshot(nextSurvey);
        const clean = !draftDiffersFromServer(currentMineSnapshot(), baseSnapshotRef.current);
        return { ok: clean, version: baseSnapshotRef.current.version };
      }

      await queryClient.refetchQueries(
        { queryKey: surveyKeys.detail(survey.id), exact: true },
        { cancelRefetch: false },
      );
      const queryState = queryClient.getQueryState<SurveyRead<Survey>>(
        surveyKeys.detail(survey.id),
      );
      const fresh =
        queryState?.status === 'success' && !queryState.isInvalidated
          ? queryState.data?.data
          : undefined;
      if (!fresh || fresh.status !== 'draft') {
        return { ok: false, version: null };
      }
      const clean = !draftDiffersFromServer(currentMineSnapshot(), snapshotFromSurvey(fresh));
      return { ok: clean, version: fresh.updated_at };
    } catch (cause) {
      const definitiveClientRejection =
        cause instanceof ApiError && cause.status >= 400 && cause.status < 500;
      if (!definitiveClientRejection) {
        setUnansweredVersion(sentVersion);
      }
      if (!isScreenBacked) {
        awaitingPostWriteReadRef.current = false;
        setAwaitingPostWriteRead(false);
      }
      const fields =
        cause instanceof ApiError && Array.isArray(cause.detail?.fields) ? cause.detail.fields : [];
      const reloadReason = fields.find((field: { path?: unknown; code?: unknown }) => {
        if (!field || typeof field !== 'object') return false;
        return (
          field.code === 'not_draft' ||
          (Array.isArray(field.path) && field.path[0] === 'question_ids' && field.code === 'invalid')
        );
      });
      if (cause instanceof ApiError && cause.code === 'conflict.stale_write') {
        // The post-write re-read merges the newer version and surfaces any conflict notice.
        return { ok: false, version: null };
      }
      let message =
        cause instanceof ApiError ? mapUnknownError(cause).message : SURVEY_BUILDER_COPY.saveFailed;
      if (reloadReason?.code === 'not_draft') message = SURVEY_BUILDER_COPY.notDraft;
      else if (reloadReason) message = SURVEY_BUILDER_COPY.questionsChanged;
      setSaveError(message);
      return { ok: false, version: null };
    } finally {
      setIsSaving(false);
    }
  };

  const save = async (): Promise<boolean> => (await saveDraftNow()).ok;

  const confirmLaunch = () => {
    if (sendLocked) return;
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
      let versionToOpen = baseSnapshotRef.current.version;
      if (dirty) {
        const result = await saveDraftNow();
        if (!result.ok || !result.version) {
          setLaunchSaveFailed(true);
          return;
        }
        versionToOpen = result.version;
      }
      if (!isScreenBacked) {
        openSurvey.mutate(
          { ifMatch: versionToOpen },
          {
            onSuccess: () => {
              setLaunchOpen(false);
              onBack();
            },
          },
        );
        return;
      }
      try {
        await openSurvey.mutateAsync({ ifMatch: versionToOpen });
      } catch {
        // Re-read below decides whether the survey actually opened.
      }
      await queryClient.refetchQueries(
        { queryKey: surveyKeys.detail(survey.id), exact: true },
        { cancelRefetch: false },
      );
      const queryState = queryClient.getQueryState<SurveyRead<Survey>>(
        surveyKeys.detail(survey.id),
      );
      const fresh =
        queryState?.status === 'success' && !queryState.isInvalidated
          ? queryState.data?.data
          : undefined;
      if (fresh?.status === 'open') {
        setLaunchOpen(false);
        onBack();
      }
    })();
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
    sendLocked,
    checking,
    saveFailed: saveError !== null,
    saveError,
    conflicts,
    outcomeTaskId,
    outcomeTask,
    hasOutcomeTask,
    setOutcomeTask,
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
