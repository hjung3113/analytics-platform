import { mintIdempotencyKey } from '../../../../../lib/api/idempotency';
import { ApiError } from '../../../../../lib/api/types';
import type { QuestionInput, SurveyPatchInput, SurveyQuestion } from '../../../types';
import {
  denseQuestions,
  isLocalQuestionId,
  questionSignature,
  toInput,
  toUpdateInput,
} from './questionDraft';

export type PendingDraftWrite =
  | { kind: 'updateSurvey'; body: SurveyPatchInput }
  | { kind: 'remove'; id: string }
  | { kind: 'create'; localId: string; question: SurveyQuestion; body: QuestionInput }
  | { kind: 'update'; question: SurveyQuestion; body: QuestionInput }
  | { kind: 'reorder'; questionIds: string[] };

export type HeldDraftWrite = {
  write: PendingDraftWrite;
  key: string;
};

export type SendDraftWrite = (
  write: PendingDraftWrite,
  idempotencyKey: string,
) => Promise<unknown>;

function isKeyReuseConflict(cause: unknown): cause is ApiError {
  return (
    cause instanceof ApiError &&
    cause.status === 409 &&
    cause.code === 'conflict.idempotency_key_reuse'
  );
}

function provesNothingStored(cause: unknown): boolean {
  return (
    cause instanceof ApiError &&
    (cause.status === 400 ||
      cause.status === 404 ||
      cause.status === 422 ||
      (cause.status === 409 && cause.code !== 'conflict.idempotency_key_reuse'))
  );
}

export async function saveSurveyDraft(deps: {
  heldWriteRef: { current: HeldDraftWrite | null };
  onHeldWriteChange?: (held: HeldDraftWrite | null) => void;
  questionsRef: { current: SurveyQuestion[] };
  titleRef: { current: string };
  savedTitleRef: { current: string };
  descriptionRef: { current: string };
  savedDescriptionRef: { current: string };
  outcomeTaskId?: string | null | undefined;
  onOutcomeTaskSaved: (savedOutcomeTaskId: string | null) => void;
  onOutcomeTaskWriteSettled?: () => void;
  savedQuestionsRef: { current: SurveyQuestion[] };
  replaceLocalId: (localId: string, serverId: string) => void;
  updateQuestions: (update: (current: SurveyQuestion[]) => SurveyQuestion[]) => void;
  sendWrite: SendDraftWrite;
}): Promise<Date> {
  const {
    heldWriteRef,
    onHeldWriteChange,
    questionsRef,
    titleRef,
    savedTitleRef,
    descriptionRef,
    savedDescriptionRef,
    outcomeTaskId,
    onOutcomeTaskSaved,
    onOutcomeTaskWriteSettled,
    savedQuestionsRef,
    replaceLocalId,
    updateQuestions,
    sendWrite,
  } = deps;

  const setHeldWrite = (next: HeldDraftWrite | null) => {
    heldWriteRef.current = next;
    onHeldWriteChange?.(next);
  };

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

  const markStored = (write: PendingDraftWrite, result: unknown) => {
    switch (write.kind) {
      case 'updateSurvey':
        if (write.body.title !== undefined) savedTitleRef.current = write.body.title;
        if (write.body.description !== undefined)
          savedDescriptionRef.current = write.body.description;
        if (write.body.outcome_task_id !== undefined) {
          onOutcomeTaskSaved(write.body.outcome_task_id);
          onOutcomeTaskWriteSettled?.();
        }
        return;
      case 'remove':
        savedQuestionsRef.current = savedQuestionsRef.current.filter(
          (saved) => saved.id !== write.id,
        );
        return;
      case 'create': {
        const createdId = (result as { id: string }).id;
        rememberSavedQuestion({ ...write.question, id: createdId });
        replaceLocalId(write.localId, createdId);
        return;
      }
      case 'update':
        rememberSavedQuestion(write.question);
        return;
      case 'reorder': {
        const savedById = new Map(
          savedQuestionsRef.current.map((question) => [question.id, question]),
        );
        savedQuestionsRef.current = write.questionIds.flatMap((id, sortOrder) => {
          const question = savedById.get(id);
          return question ? [{ ...question, sort_order: sortOrder }] : [];
        });
        return;
      }
    }
  };

  const send = async (write: PendingDraftWrite, existingKey?: string): Promise<unknown> => {
    const key = existingKey ?? mintIdempotencyKey();
    setHeldWrite({ write, key });
    try {
      const result = await sendWrite(write, key);
      markStored(write, result);
      setHeldWrite(null);
      return result;
    } catch (cause) {
      if (isKeyReuseConflict(cause) && write.kind !== 'create') {
        markStored(write, undefined);
        setHeldWrite(null);
        return undefined;
      }
      if (provesNothingStored(cause)) {
        setHeldWrite(null);
      }
      throw cause;
    }
  };

  // Finish any write whose earlier result is unknown before diffing the draft.
  const held = heldWriteRef.current;
  if (held) {
    if (
      held.write.kind === 'updateSurvey' &&
      held.write.body.outcome_task_id !== undefined &&
      outcomeTaskId !== held.write.body.outcome_task_id
    ) {
      // The Task was taken back or is no longer confirmed: replay the same key without the Task.
      const { outcome_task_id: _omitted, ...rest } = held.write.body;
      const retryBody: SurveyPatchInput =
        Object.keys(rest).length > 0 ? rest : { title: savedTitleRef.current };
      try {
        await sendWrite({ kind: 'updateSurvey', body: retryBody }, held.key);
      } catch (cause) {
        if (isKeyReuseConflict(cause)) {
          setHeldWrite(null);
          if (held.write.body.title !== undefined) savedTitleRef.current = held.write.body.title;
          if (held.write.body.description !== undefined)
            savedDescriptionRef.current = held.write.body.description;
          onOutcomeTaskWriteSettled?.();
          throw cause;
        }
        if (provesNothingStored(cause)) {
          setHeldWrite(null);
        }
        throw cause;
      }
      setHeldWrite(null);
      if (retryBody.title !== undefined) savedTitleRef.current = retryBody.title;
      if (retryBody.description !== undefined) savedDescriptionRef.current = retryBody.description;
      onOutcomeTaskWriteSettled?.();
    } else {
      await send(held.write, held.key);
    }
  }

  const sentTitle = titleRef.current;
  const sentDescription = descriptionRef.current;
  const hasOutcomeTaskPatch = outcomeTaskId !== undefined;
  const surveyPatch: SurveyPatchInput = {};
  if (sentTitle !== savedTitleRef.current) surveyPatch.title = sentTitle;
  if (sentDescription !== savedDescriptionRef.current) surveyPatch.description = sentDescription;
  if (hasOutcomeTaskPatch) surveyPatch.outcome_task_id = outcomeTaskId;
  if (
    surveyPatch.title !== undefined ||
    surveyPatch.description !== undefined ||
    hasOutcomeTaskPatch
  ) {
    await send({ kind: 'updateSurvey', body: surveyPatch });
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
  const removedWithoutSurvivingChildren = removedPersisted
    .filter((question) => !removedParentsWithSurvivingChildren.has(question.id))
    .sort((a, b) => (a.branch_parent_question_id ? 0 : 1) - (b.branch_parent_question_id ? 0 : 1));
  for (const question of removedWithoutSurvivingChildren) {
    await send({ kind: 'remove', id: question.id });
  }

  const deferredBranchIds = new Set<string>();
  const deferredBranchSignatures = new Map<string, string>();
  const preUpdatedChildIds = new Set<string>();

  const clearBranch = (question: SurveyQuestion): SurveyQuestion => ({
    ...question,
    branch_depth: 0,
    branch_parent_question_id: null,
    branch_trigger_option_key: null,
  });
  const hasSavedTrigger = (question: SurveyQuestion): boolean => {
    const parentId = question.branch_parent_question_id;
    const triggerKey = question.branch_trigger_option_key;
    if (!parentId || !triggerKey) return false;
    const savedParent = savedQuestionsRef.current.find((saved) => saved.id === parentId);
    return Boolean(savedParent?.options?.some((option) => option.key === triggerKey));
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
    const createQuestion = deferBranch ? clearBranch(current) : current;
    let sentSignature = questionSignature(createQuestion);
    const created = (await send({
      kind: 'create',
      localId: local.id,
      question: createQuestion,
      body: toInput(createQuestion),
    })) as { id: string };
    if (deferBranch) deferredBranchIds.add(created.id);
    let latest = questionsRef.current.find((question) => question.id === created.id);
    while (latest) {
      const updateQuestion = deferBranch ? clearBranch(latest) : latest;
      const nextSignature = questionSignature(updateQuestion);
      if (nextSignature === sentSignature) break;
      sentSignature = nextSignature;
      await send({
        kind: 'update',
        question: updateQuestion,
        body: toUpdateInput(updateQuestion, { ...createQuestion, id: created.id }),
      });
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
    await send({
      kind: 'update',
      question: detached,
      body: toUpdateInput(detached, persistedChild),
    });
    preUpdatedChildIds.add(childId);
    current = questionsRef.current.find((question) => question.id === childId);
    while (current) {
      detached = clearBranch(current);
      const nextSignature = questionSignature(detached);
      if (nextSignature === sentSignature) break;
      sentSignature = nextSignature;
      await send({
        kind: 'update',
        question: detached,
        body: toUpdateInput(detached, persistedChild),
      });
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
      await send({
        kind: 'update',
        question: updateQuestion,
        body: toUpdateInput(updateQuestion, persistedQuestion),
      });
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
      await send({
        kind: 'update',
        question: current,
        body: toInput(current),
      });
      current = questionsRef.current.find((question) => question.id === childId);
    }
  }

  for (const question of removedPersisted.filter((removed) =>
    removedParentsWithSurvivingChildren.has(removed.id),
  )) {
    await send({ kind: 'remove', id: question.id });
  }

  const nextQuestions = denseQuestions(questionsRef.current);
  const previousIds = persisted.map((question) => question.id);
  const nextIds = nextQuestions.map((question) => question.id);
  const orderChanged =
    previousIds.length !== nextIds.length || previousIds.some((id, index) => id !== nextIds[index]);
  if (orderChanged) {
    await send({ kind: 'reorder', questionIds: nextIds });
  }
  updateQuestions((current) => denseQuestions(current));
  return new Date();
}
