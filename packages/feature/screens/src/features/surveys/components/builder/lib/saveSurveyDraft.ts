import { ApiError } from '../../../../../lib/api/types';
import { mintIdempotencyKey } from '../../../../../lib/api/idempotency';
import type { QuestionInput, SurveyQuestion } from '../../../types';
import {
  denseQuestions,
  isLocalQuestionId,
  questionSignature,
  toInput,
  toUpdateInput,
} from './questionDraft';

export type QuestionCreationAttempt = { question: SurveyQuestion; key: string };

export async function saveSurveyDraft(deps: {
  creationAttempts: Map<string, QuestionCreationAttempt>;
  questionsRef: { current: SurveyQuestion[] };
  titleRef: { current: string };
  savedTitleRef: { current: string };
  descriptionRef: { current: string };
  savedDescriptionRef: { current: string };
  outcomeTaskId: string | null;
  outcomeTaskTouched: boolean;
  savedOutcomeTaskIdRef: { current: string | null };
  onOutcomeTaskSaved: (savedOutcomeTaskId: string | null) => void;
  savedQuestionsRef: { current: SurveyQuestion[] };
  replaceLocalId: (localId: string, serverId: string) => void;
  updateQuestions: (update: (current: SurveyQuestion[]) => SurveyQuestion[]) => void;
  mutations: {
    updateSurvey: (body: {
      title?: string;
      description?: string;
      outcome_task_id?: string | null;
    }) => Promise<unknown>;
    remove: (id: string) => Promise<unknown>;
    create: (body: QuestionInput, idempotencyKey: string) => Promise<{ id: string }>;
    update: (args: { id: string; body: QuestionInput }) => Promise<unknown>;
    reorder: (questionIds: string[]) => Promise<unknown>;
  };
}): Promise<Date> {
  const {
    questionsRef,
    titleRef,
    savedTitleRef,
    descriptionRef,
    savedDescriptionRef,
    outcomeTaskId,
    outcomeTaskTouched,
    savedOutcomeTaskIdRef,
    onOutcomeTaskSaved,
    savedQuestionsRef,
    replaceLocalId,
    updateQuestions,
    mutations,
  } = deps;

  const sentTitle = titleRef.current;
  const sentDescription = descriptionRef.current;
  const surveyPatch: { title?: string; description?: string; outcome_task_id?: string | null } = {};
  if (sentTitle !== savedTitleRef.current) surveyPatch.title = sentTitle;
  if (sentDescription !== savedDescriptionRef.current) surveyPatch.description = sentDescription;
  if (outcomeTaskTouched) surveyPatch.outcome_task_id = outcomeTaskId;
  if (
    surveyPatch.title !== undefined ||
    surveyPatch.description !== undefined ||
    outcomeTaskTouched
  ) {
    await mutations.updateSurvey(surveyPatch);
    if (surveyPatch.title !== undefined) savedTitleRef.current = sentTitle;
    if (surveyPatch.description !== undefined) savedDescriptionRef.current = sentDescription;
    if (outcomeTaskTouched) {
      savedOutcomeTaskIdRef.current = outcomeTaskId;
      onOutcomeTaskSaved(outcomeTaskId);
    }
  }

  const persisted = savedQuestionsRef.current;
  const removedPersisted = persisted.filter(
    (question) => !questionsRef.current.some((candidate) => candidate.id === question.id),
  );
  const removedParentsWithSurvivingChildren = new Set(
    removedPersisted
      .filter((removedParent) =>
        persisted.some(
          (savedChild) =>
            savedChild.branch_parent_question_id === removedParent.id &&
            questionsRef.current.some((current) => current.id === savedChild.id),
        ),
      )
      .map((question) => question.id),
  );
  const deletePersistedQuestion = async (question: SurveyQuestion) => {
    await mutations.remove(question.id);
    savedQuestionsRef.current = savedQuestionsRef.current.filter(
      (saved) => saved.id !== question.id,
    );
  };
  const removedWithoutSurvivingChildren = removedPersisted
    .filter((question) => !removedParentsWithSurvivingChildren.has(question.id))
    .sort((a, b) => (a.branch_parent_question_id ? 0 : 1) - (b.branch_parent_question_id ? 0 : 1));
  for (const question of removedWithoutSurvivingChildren) {
    await deletePersistedQuestion(question);
  }

  const savedOptionKeys = new Map(
    persisted.map(
      (question) =>
        [question.id, new Set(question.options?.map((option) => option.key) ?? [])] as const,
    ),
  );
  const deferredBranchIds = new Set<string>();
  const deferredBranchSignatures = new Map<string, string>();
  const preUpdatedChildIds = new Set<string>();
  const rememberSavedQuestion = (question: SurveyQuestion) => {
    const index = savedQuestionsRef.current.findIndex((saved) => saved.id === question.id);
    if (index < 0) {
      savedQuestionsRef.current = [...savedQuestionsRef.current, question];
      return;
    }
    savedQuestionsRef.current = savedQuestionsRef.current.map((saved, savedIndex) =>
      savedIndex === index ? question : saved,
    );
  };
  const rememberSavedOptions = (question: SurveyQuestion) => {
    savedOptionKeys.set(question.id, new Set(question.options?.map((option) => option.key) ?? []));
  };
  const clearBranch = (question: SurveyQuestion): SurveyQuestion => ({
    ...question,
    branch_depth: 0,
    branch_parent_question_id: null,
    branch_trigger_option_key: null,
  });
  const hasSavedTrigger = (question: SurveyQuestion): boolean => {
    const parentId = question.branch_parent_question_id;
    const triggerKey = question.branch_trigger_option_key;
    return Boolean(parentId && triggerKey && savedOptionKeys.get(parentId)?.has(triggerKey));
  };
  const hasSavedTopLevelParent = (question: SurveyQuestion): boolean => {
    const parentId = question.branch_parent_question_id;
    const savedParent = savedQuestionsRef.current.find((saved) => saved.id === parentId);
    return Boolean(savedParent && !savedParent.branch_parent_question_id);
  };
  const hasSavedChildren = (question: SurveyQuestion): boolean =>
    savedQuestionsRef.current.some((saved) => saved.branch_parent_question_id === question.id);
  const shouldDeferBranch = (question: SurveyQuestion): boolean =>
    Boolean(
      question.branch_parent_question_id &&
        question.branch_trigger_option_key &&
        (!hasSavedTrigger(question) ||
          !hasSavedTopLevelParent(question) ||
          hasSavedChildren(question)),
    );

  for (const local of questionsRef.current.filter((question) => isLocalQuestionId(question.id))) {
    const current = questionsRef.current.find((question) => question.id === local.id);
    if (!current) continue;
    const deferBranch = shouldDeferBranch(current);
    let attempt = deps.creationAttempts.get(local.id);
    if (!attempt) {
      attempt = { question: deferBranch ? clearBranch(current) : current, key: mintIdempotencyKey() };
      deps.creationAttempts.set(local.id, attempt);
    }
    // Replay an ambiguous creation verbatim before applying any newer local edits.
    const createQuestion = attempt.question;
    let sentSignature = questionSignature(createQuestion);
    const created = await mutations.create(toInput(createQuestion), attempt.key).catch((cause: unknown) => {
      // A definitive client rejection made no creation; allow a corrected draft to start a new request.
      // A replay conflict (response too large to cache) may hide a committed creation: keep the attempt so a retry never duplicates it.
      if (cause instanceof ApiError && cause.status >= 400 && cause.status < 500 && cause.code !== 'conflict.idempotency_key_reuse') deps.creationAttempts.delete(local.id);
      throw cause;
    });
    deps.creationAttempts.delete(local.id);
    rememberSavedQuestion({ ...createQuestion, id: created.id });
    replaceLocalId(local.id, created.id);
    rememberSavedOptions({ ...createQuestion, id: created.id });
    if (deferBranch) deferredBranchIds.add(created.id);
    let latest = questionsRef.current.find((question) => question.id === created.id);
    while (latest) {
      const updateQuestion = deferBranch ? clearBranch(latest) : latest;
      const nextSignature = questionSignature(updateQuestion);
      if (nextSignature === sentSignature) break;
      sentSignature = nextSignature;
      // The server holds `createQuestion` (a replayed creation keeps its original branch); a cleared branch must cross the wire as null.
      await mutations.update({ id: created.id, body: toUpdateInput(updateQuestion, { ...createQuestion, id: created.id }) });
      rememberSavedQuestion(updateQuestion);
      rememberSavedOptions(updateQuestion);
      latest = questionsRef.current.find((question) => question.id === created.id);
    }
    if (deferBranch) deferredBranchSignatures.set(created.id, sentSignature);
  }

  const childBranchesFirst = new Set<string>();
  const detachChildrenFirst = new Set<string>();
  for (const persistedParent of persisted) {
    const currentParent = questionsRef.current.find(
      (question) => question.id === persistedParent.id,
    );
    if (!currentParent) {
      for (const persistedChild of persisted) {
        if (persistedChild.branch_parent_question_id !== persistedParent.id) continue;
        const currentChild = questionsRef.current.find(
          (question) => question.id === persistedChild.id,
        );
        if (
          currentChild &&
          (!currentChild.branch_parent_question_id ||
            currentChild.branch_parent_question_id === persistedParent.id)
        )
          detachChildrenFirst.add(persistedChild.id);
      }
      continue;
    }
    const remainingKeys = new Set(currentParent.options?.map((option) => option.key) ?? []);
    const removedKeys = new Set(
      (persistedParent.options ?? [])
        .map((option) => option.key)
        .filter((key) => !remainingKeys.has(key)),
    );
    if (removedKeys.size === 0) continue;
    for (const persistedChild of persisted) {
      if (
        persistedChild.branch_parent_question_id === persistedParent.id &&
        persistedChild.branch_trigger_option_key &&
        removedKeys.has(persistedChild.branch_trigger_option_key)
      ) {
        const currentChild = questionsRef.current.find(
          (question) => question.id === persistedChild.id,
        );
        if (!currentChild) continue;
        if (hasSavedTrigger(currentChild)) {
          childBranchesFirst.add(persistedChild.id);
        } else {
          detachChildrenFirst.add(persistedChild.id);
          if (currentChild.branch_parent_question_id) deferredBranchIds.add(persistedChild.id);
        }
      }
    }
  }

  for (const childId of detachChildrenFirst) {
    const persistedChild = persisted.find((question) => question.id === childId);
    let current = questionsRef.current.find((question) => question.id === childId);
    if (!persistedChild || !current) continue;
    let detached = clearBranch(current);
    let sentSignature = questionSignature(detached);
    await mutations.update({ id: childId, body: toUpdateInput(detached, persistedChild) });
    rememberSavedQuestion(detached);
    rememberSavedOptions(detached);
    preUpdatedChildIds.add(childId);
    current = questionsRef.current.find((question) => question.id === childId);
    while (current) {
      detached = clearBranch(current);
      const nextSignature = questionSignature(detached);
      if (nextSignature === sentSignature) break;
      sentSignature = nextSignature;
      await mutations.update({ id: childId, body: toUpdateInput(detached, persistedChild) });
      rememberSavedQuestion(detached);
      rememberSavedOptions(detached);
      current = questionsRef.current.find((question) => question.id === childId);
    }
    if (deferredBranchIds.has(childId)) deferredBranchSignatures.set(childId, sentSignature);
  }

  const persistedUpdateOrder = [
    ...persisted.filter((question) => childBranchesFirst.has(question.id)),
    ...persisted.filter((question) => !childBranchesFirst.has(question.id)),
  ];
  for (const persistedQuestion of persistedUpdateOrder) {
    let current = questionsRef.current.find((question) => question.id === persistedQuestion.id);
    if (
      !current ||
      preUpdatedChildIds.has(persistedQuestion.id) ||
      questionSignature(current) === questionSignature(persistedQuestion)
    )
      continue;
    let sentSignature = questionSignature(persistedQuestion);
    let deferBranch = false;
    while (current) {
      if (shouldDeferBranch(current)) {
        deferBranch = true;
        deferredBranchIds.add(current.id);
      }
      const updateQuestion = deferBranch ? clearBranch(current) : current;
      const nextSignature = questionSignature(updateQuestion);
      if (nextSignature === sentSignature) break;
      sentSignature = nextSignature;
      await mutations.update({
        id: updateQuestion.id,
        body: toUpdateInput(updateQuestion, persistedQuestion),
      });
      rememberSavedQuestion(updateQuestion);
      rememberSavedOptions(updateQuestion);
      current = questionsRef.current.find((question) => question.id === persistedQuestion.id);
    }
    if (deferBranch) {
      preUpdatedChildIds.add(persistedQuestion.id);
      deferredBranchSignatures.set(persistedQuestion.id, sentSignature);
    }
  }

  for (const childId of deferredBranchIds) {
    let current = questionsRef.current.find((question) => question.id === childId);
    let sentSignature =
      deferredBranchSignatures.get(childId) ??
      (current ? questionSignature(clearBranch(current)) : '');
    while (current) {
      const parentId = current.branch_parent_question_id;
      const triggerKey = current.branch_trigger_option_key;
      if (parentId && triggerKey && !hasSavedTopLevelParent(current))
        throw new Error('Branch parent is not saved as a top-level question');
      if (parentId && triggerKey && hasSavedChildren(current))
        throw new Error('Branch parent still has saved children');
      if (parentId && triggerKey && !hasSavedTrigger(current))
        throw new Error('Branch trigger option is not saved on its parent');
      const nextSignature = questionSignature(current);
      if (nextSignature === sentSignature) break;
      sentSignature = nextSignature;
      await mutations.update({ id: childId, body: toInput(current) });
      rememberSavedQuestion(current);
      rememberSavedOptions(current);
      current = questionsRef.current.find((question) => question.id === childId);
    }
  }

  for (const question of removedPersisted.filter((removed) =>
    removedParentsWithSurvivingChildren.has(removed.id),
  )) {
    await deletePersistedQuestion(question);
  }

  const nextQuestions = denseQuestions(questionsRef.current);
  const previousIds = persisted.map((question) => question.id);
  const nextIds = nextQuestions.map((question) => question.id);
  const orderChanged =
    previousIds.length !== nextIds.length || previousIds.some((id, index) => id !== nextIds[index]);
  if (orderChanged) {
    await mutations.reorder(nextIds);
    const savedById = new Map(savedQuestionsRef.current.map((question) => [question.id, question]));
    savedQuestionsRef.current = nextIds.flatMap((id, sortOrder) => {
      const question = savedById.get(id);
      return question ? [{ ...question, sort_order: sortOrder }] : [];
    });
  }
  updateQuestions((current) => denseQuestions(current));
  return new Date();
}
