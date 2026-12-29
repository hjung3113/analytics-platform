import type { SurveyDetailDto } from '@ap/feature-shared';
import type { DraftQuestionInput, DraftSaveInput, Survey, SurveyQuestion } from '../../../types';
import { denseQuestions, questionContentSignature } from './questionDraft';

/**
 * The whole local draft state.
 * `taskId`:
 * - absent (`undefined`) = Task not touched by the person (follows the current read)
 * - `null` = person cleared the Task link
 * - `string` = person selected this Task ID (its label always comes from a current read)
 */
export interface Draft {
  title: string;
  description: string;
  questions: SurveyQuestion[];
  taskId?: string | null;
}

export type DraftEdit = {
  basedOn: string;
  baseLinkId: string | null;
  draft: Draft;
  saveMayLand: boolean;
} | null;

export type StoredTaskProjection =
  | { kind: 'none' }
  | { kind: 'hidden' }
  | { kind: 'unread' }
  | { kind: 'allowed'; id: string; display_id: string; title: string };

/** A Step keeps Survey fields and the active link's ID. Disclosure comes from the shared read. */
export type HeldSurvey = Omit<Survey, 'outcome_task_link'> & {
  outcome_task_link?: never;
  result_availability?: never;
  linkId: string | null;
};

export function holdSurvey(survey: Survey & Pick<SurveyDetailDto, 'result_availability'>): HeldSurvey {
  const { outcome_task_link, result_availability, ...held } = survey;
  return { ...held, linkId: storedLinkIdFromSurvey(survey) };
}

export function storedLinkIdFromSurvey(survey: Survey): string | null {
  const link = survey.outcome_task_link;
  if (!link || link.status !== 'active') return null;
  return link.id;
}

export function storedTaskFromSurvey(survey: Survey): StoredTaskProjection {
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

export function draftFromSurvey(survey: Survey): Draft {
  return {
    title: survey.title,
    description: survey.description ?? '',
    questions: denseQuestions(survey.questions ?? []),
  };
}

function sameQuestionContent(
  a: SurveyQuestion | undefined,
  b: SurveyQuestion | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  return questionContentSignature(a) === questionContentSignature(b);
}

function sameQuestions(a: readonly SurveyQuestion[], b: readonly SurveyQuestion[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((question, index) => {
    const other = b[index];
    return other !== undefined && other.id === question.id && sameQuestionContent(question, other);
  });
}

function draftTaskMatchesSurvey(
  taskId: string | null | undefined,
  baseLinkId: string | null,
  survey: Survey,
): boolean {
  if (taskId === undefined) return storedLinkIdFromSurvey(survey) === baseLinkId;
  if (taskId === null) return storedLinkIdFromSurvey(survey) === null;
  const stored = storedTaskFromSurvey(survey);
  return stored.kind === 'allowed' && stored.id === taskId;
}

export function draftEqualsSurvey(
  draft: Draft,
  baseLinkId: string | null,
  survey: Survey,
): boolean {
  if (draft.title !== survey.title) return false;
  if (draft.description !== (survey.description ?? '')) return false;
  if (!draftTaskMatchesSurvey(draft.taskId, baseLinkId, survey)) return false;
  return sameQuestions(draft.questions, denseQuestions(survey.questions ?? []));
}

/**
 * Reconciles the local edit with a confirmed read inside the builder reducer.
 *
 * For a non-draft survey, any existing edit is kept as-is so the person's text stays readable
 * until they discard it.
 * For a draft survey, in order:
 * 1. Stored draft equals mine, and not (same version and saveMayLand) -> null (clean).
 * 2. Same version -> not stored yet; keep edit (unlocked, still unsaved).
 * 3. Anything else -> keep edit (version differs, so choice is owed).
 */
export function reconcileDraft(edit: DraftEdit, stored: Survey): DraftEdit {
  if (edit === null) return null;
  if (stored.status !== 'draft') return edit;

  const sameVersion = stored.updated_at === edit.basedOn;
  if (draftEqualsSurvey(edit.draft, edit.baseLinkId, stored) && !(sameVersion && edit.saveMayLand)) {
    return null;
  }
  return edit;
}

export function isChoiceOwed(edit: DraftEdit, stored: Survey): boolean {
  return edit !== null && stored.status === 'draft' && edit.basedOn !== stored.updated_at;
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

export function toDraftSaveBody(draft: Draft): DraftSaveInput {
  const body: DraftSaveInput = {
    title: draft.title,
    description: draft.description === '' ? null : draft.description,
    questions: draft.questions.map(toDraftQuestionInput),
  };
  if (draft.taskId !== undefined) {
    body.outcome_task_id = draft.taskId;
  }
  return body;
}
