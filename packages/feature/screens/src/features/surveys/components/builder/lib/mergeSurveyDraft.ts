import type { DraftQuestionInput, DraftSaveInput, Survey, SurveyQuestion } from '../../../types';
import { denseQuestions, questionContentSignature } from './questionDraft';

export type OutcomeTaskState =
  | { kind: 'none' }
  | { kind: 'hidden' }
  | { kind: 'allowed'; id: string; display_id: string; title: string };

export interface DraftSnapshot {
  version: string;
  title: string;
  description: string;
  questions: SurveyQuestion[];
  outcomeTask: OutcomeTaskState;
}

export type DraftConflict =
  | { kind: 'title'; serverValue: string }
  | { kind: 'description'; serverValue: string }
  | { kind: 'outcomeTask'; serverValue: OutcomeTaskState }
  | { kind: 'questionChanged'; questionId: string; serverPrompt: string }
  | { kind: 'questionDeleted'; questionId: string; localPrompt: string }
  | { kind: 'order' };

export function outcomeTaskFromSurvey(survey: Survey): OutcomeTaskState {
  const link = survey.outcome_task_link;
  if (!link || link.status !== 'active') return { kind: 'none' };
  if (link.visibility_state === 'allowed' && link.target_summary?.type === 'task') {
    return {
      kind: 'allowed',
      id: link.target_summary.id,
      display_id: link.target_summary.display_id,
      title: link.target_summary.title,
    };
  }
  return { kind: 'hidden' };
}

export function snapshotFromSurvey(survey: Survey): DraftSnapshot {
  return {
    version: survey.updated_at,
    title: survey.title,
    description: survey.description ?? '',
    questions: denseQuestions(survey.questions ?? []),
    outcomeTask: outcomeTaskFromSurvey(survey),
  };
}

export function sameOutcomeTask(a: OutcomeTaskState, b: OutcomeTaskState): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'allowed' && b.kind === 'allowed') return a.id === b.id;
  return true;
}

function sameQuestionContent(
  a: SurveyQuestion | undefined,
  b: SurveyQuestion | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  return questionContentSignature(a) === questionContentSignature(b);
}

function sameIdList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function mergeItem<T>(
  base: T,
  mine: T,
  server: T,
  sent: T | undefined,
  equals: (a: T, b: T) => boolean,
): { value: T; conflict: boolean } {
  const ref = sent !== undefined && equals(server, sent) ? sent : base;
  if (equals(mine, ref)) return { value: server, conflict: false };
  if (equals(server, ref)) return { value: mine, conflict: false };
  if (equals(mine, server)) return { value: server, conflict: false };
  return { value: mine, conflict: true };
}

function relativeOrderChanged(current: readonly string[], reference: readonly string[]): boolean {
  const refSet = new Set(reference);
  const curSet = new Set(current);
  const curCommon = current.filter((id) => refSet.has(id));
  const refCommon = reference.filter((id) => curSet.has(id));
  return !sameIdList(curCommon, refCommon);
}

function insertAddedFromServer(
  baseIds: readonly string[],
  serverOrder: readonly string[],
  survivingIds: ReadonlySet<string>,
): string[] {
  const result = [...baseIds];
  const present = new Set(result);
  for (let i = 0; i < serverOrder.length; i += 1) {
    const id = serverOrder[i];
    if (!id || !survivingIds.has(id) || present.has(id)) continue;
    let insertAt = 0;
    for (let prev = i - 1; prev >= 0; prev -= 1) {
      const prevId = serverOrder[prev];
      const prevIndex = prevId !== undefined ? result.indexOf(prevId) : -1;
      if (prevIndex >= 0) {
        insertAt = prevIndex + 1;
        break;
      }
    }
    result.splice(insertAt, 0, id);
    present.add(id);
  }
  return result;
}

function clearBrokenBranches(questions: SurveyQuestion[]): SurveyQuestion[] {
  const byId = new Map(questions.map((question) => [question.id, question]));
  return questions.map((question) => {
    const parentId = question.branch_parent_question_id;
    const triggerKey = question.branch_trigger_option_key;
    if (!parentId && !triggerKey) return question;
    const parent = parentId ? byId.get(parentId) : undefined;
    const validParent =
      parent !== undefined &&
      !parent.branch_parent_question_id &&
      parent.kind === 'single_choice' &&
      triggerKey !== null &&
      (parent.options?.some((option) => option.key === triggerKey) ?? false);
    if (validParent) return question;
    return {
      ...question,
      branch_depth: 0,
      branch_parent_question_id: null,
      branch_trigger_option_key: null,
    };
  });
}

/**
 * 3-way merge of a confirmed server snapshot into the editor's draft (W-4989-ADVISOR10 §4).
 * One rule applies to title, description, outcomeTask, each question by ID (with absent as a value),
 * and the question order.
 */
export function mergeDraftSnapshot(args: {
  base: DraftSnapshot;
  mine: DraftSnapshot;
  server: DraftSnapshot;
  sent: DraftSnapshot | null;
}): { merged: DraftSnapshot; conflicts: DraftConflict[] } {
  const { base, mine, server, sent } = args;
  const conflicts: DraftConflict[] = [];

  const titleMerge = mergeItem(base.title, mine.title, server.title, sent?.title, (a, b) => a === b);
  if (titleMerge.conflict) conflicts.push({ kind: 'title', serverValue: server.title });

  const descMerge = mergeItem(
    base.description,
    mine.description,
    server.description,
    sent?.description,
    (a, b) => a === b,
  );
  if (descMerge.conflict) conflicts.push({ kind: 'description', serverValue: server.description });

  const taskMerge = mergeItem(
    base.outcomeTask,
    mine.outcomeTask,
    server.outcomeTask,
    sent?.outcomeTask,
    sameOutcomeTask,
  );
  if (taskMerge.conflict) conflicts.push({ kind: 'outcomeTask', serverValue: server.outcomeTask });

  const baseById = new Map(base.questions.map((q) => [q.id, q]));
  const mineById = new Map(mine.questions.map((q) => [q.id, q]));
  const serverById = new Map(server.questions.map((q) => [q.id, q]));
  const sentById = sent ? new Map(sent.questions.map((q) => [q.id, q])) : undefined;

  const allIds = new Set<string>([
    ...baseById.keys(),
    ...mineById.keys(),
    ...serverById.keys(),
    ...(sentById ? sentById.keys() : []),
  ]);

  const mergedById = new Map<string, SurveyQuestion>();
  for (const id of allIds) {
    const baseQ = baseById.get(id);
    const mineQ = mineById.get(id);
    const serverQ = serverById.get(id);
    const sentQ = sentById ? sentById.get(id) : undefined;
    const result = mergeItem(
      baseQ,
      mineQ,
      serverQ,
      sentById ? sentQ : undefined,
      sameQuestionContent,
    );
    if (result.value !== undefined) {
      mergedById.set(id, result.value);
    }
    if (result.conflict) {
      if (serverQ === undefined) {
        conflicts.push({
          kind: 'questionDeleted',
          questionId: id,
          localPrompt: mineQ?.prompt ?? '',
        });
      } else {
        conflicts.push({
          kind: 'questionChanged',
          questionId: id,
          serverPrompt: serverQ.prompt,
        });
      }
    }
  }

  const survivingIds = new Set(mergedById.keys());
  const baseOrder = base.questions.map((q) => q.id);
  const mineOrder = mine.questions.map((q) => q.id);
  const serverOrder = server.questions.map((q) => q.id);
  const sentOrder = sent?.questions.map((q) => q.id);
  const refOrder =
    sentOrder !== undefined && sameIdList(serverOrder, sentOrder) ? sentOrder : baseOrder;

  const mineMoved = relativeOrderChanged(mineOrder, refOrder);
  const serverMoved = relativeOrderChanged(serverOrder, refOrder);

  let orderedIds: string[];
  if (!mineMoved) {
    // Follow server order for surviving server questions, keeping any mine-only surviving questions
    // (newly added locally, or kept after server delete) in their relative local positions.
    const serverSurviving = serverOrder.filter((id) => survivingIds.has(id));
    orderedIds = insertAddedFromServer(serverSurviving, mineOrder, survivingIds);
  } else {
    const mineSurviving = mineOrder.filter((id) => survivingIds.has(id));
    orderedIds = insertAddedFromServer(mineSurviving, serverOrder, survivingIds);
    if (serverMoved) {
      const mineCommon = mineOrder.filter((id) => serverById.has(id) && survivingIds.has(id));
      const serverCommon = serverOrder.filter((id) => mineById.has(id) && survivingIds.has(id));
      if (!sameIdList(mineCommon, serverCommon)) {
        conflicts.push({ kind: 'order' });
      }
    }
  }

  const mergedQuestions = denseQuestions(
    clearBrokenBranches(
      orderedIds.flatMap((id) => {
        const question = mergedById.get(id);
        return question ? [question] : [];
      }),
    ),
  );

  return {
    merged: {
      version: server.version,
      title: titleMerge.value,
      description: descMerge.value,
      questions: mergedQuestions,
      outcomeTask: taskMerge.value,
    },
    conflicts,
  };
}

export function draftDiffersFromServer(mine: DraftSnapshot, server: DraftSnapshot): boolean {
  if (mine.title !== server.title) return true;
  if (mine.description !== server.description) return true;
  if (!sameOutcomeTask(mine.outcomeTask, server.outcomeTask)) return true;
  if (mine.questions.length !== server.questions.length) return true;
  return mine.questions.some((question, index) => {
    const other = server.questions[index];
    return !other || other.id !== question.id || !sameQuestionContent(question, other);
  });
}

export function draftMatchesSent(server: DraftSnapshot, sent: DraftSnapshot): boolean {
  return !draftDiffersFromServer(server, sent);
}

function toDraftQuestionInput(question: SurveyQuestion): DraftQuestionInput {
  const input: DraftQuestionInput = {
    id: question.id,
    kind: question.kind,
    prompt: question.prompt,
    is_required: question.is_required,
  };
  if (question.options !== null) input.options = question.options;
  if (question.rating_min !== null) input.rating_min = question.rating_min;
  if (question.rating_max !== null) input.rating_max = question.rating_max;
  if (question.rating_low_label !== null) input.rating_low_label = question.rating_low_label;
  if (question.rating_high_label !== null) input.rating_high_label = question.rating_high_label;
  if (question.branch_parent_question_id !== null) {
    input.branch_parent_question_id = question.branch_parent_question_id;
  }
  if (question.branch_trigger_option_key !== null) {
    input.branch_trigger_option_key = question.branch_trigger_option_key;
  }
  return input;
}

export function toDraftSaveBody(args: {
  mine: DraftSnapshot;
  base: DraftSnapshot;
}): DraftSaveInput {
  const { mine, base } = args;
  const body: DraftSaveInput = {
    title: mine.title,
    description: mine.description === '' ? null : mine.description,
    questions: mine.questions.map(toDraftQuestionInput),
  };
  if (!sameOutcomeTask(mine.outcomeTask, base.outcomeTask)) {
    body.outcome_task_id = mine.outcomeTask.kind === 'allowed' ? mine.outcomeTask.id : null;
  }
  return body;
}
