import { randomUuidV4 } from '../../../../../lib/api/idempotency';
import type { QuestionKind, SurveyQuestion } from '../../../types';

let uniqueQuestionCounter = 0;

function uniqueQuestionUuid(existingIds?: ReadonlySet<string>): string {
  const candidate = randomUuidV4();
  if (!existingIds?.has(candidate)) return candidate;
  uniqueQuestionCounter += 1;
  const suffix = (uniqueQuestionCounter & 0xffffffff).toString(16).padStart(8, '0');
  const next = `${candidate.slice(0, 28)}${suffix}`;
  return existingIds.has(next) ? uniqueQuestionUuid(existingIds) : next;
}

export function newQuestion(
  surveyId: string,
  sortOrder: number,
  kind: QuestionKind = 'single_choice',
  existingIds?: ReadonlySet<string>,
): SurveyQuestion {
  const choice = kind === 'single_choice' || kind === 'multiple_choice';
  return {
    id: uniqueQuestionUuid(existingIds),
    survey_id: surveyId,
    kind,
    prompt: '',
    is_required: false,
    options: choice
      ? [
          { key: 'option-1', label: '' },
          { key: 'option-2', label: '' },
        ]
      : null,
    rating_min: kind === 'rating' ? 1 : null,
    rating_max: kind === 'rating' ? 5 : null,
    rating_low_label: null,
    rating_high_label: null,
    sort_order: sortOrder,
    branch_depth: 0,
    branch_parent_question_id: null,
    branch_trigger_option_key: null,
  };
}

export function questionContentSignature(question: SurveyQuestion): string {
  return JSON.stringify({
    kind: question.kind,
    prompt: question.prompt,
    is_required: question.is_required,
    options: question.options,
    rating_min: question.rating_min,
    rating_max: question.rating_max,
    rating_low_label: question.rating_low_label,
    rating_high_label: question.rating_high_label,
    branch_parent_question_id: question.branch_parent_question_id,
    branch_trigger_option_key: question.branch_trigger_option_key,
  });
}

export function denseQuestions(questions: SurveyQuestion[]): SurveyQuestion[] {
  return questions.map((question, sortOrder) => ({ ...question, sort_order: sortOrder }));
}

export function questionForKind(
  question: SurveyQuestion,
  kind: QuestionKind,
): Partial<SurveyQuestion> {
  const choice = kind === 'single_choice' || kind === 'multiple_choice';
  return {
    kind,
    options: choice
      ? (question.options ?? [
          { key: 'option-1', label: '' },
          { key: 'option-2', label: '' },
        ])
      : null,
    rating_min: kind === 'rating' ? 1 : null,
    rating_max: kind === 'rating' ? 5 : null,
    rating_low_label: kind === 'rating' ? question.rating_low_label : null,
    rating_high_label: kind === 'rating' ? question.rating_high_label : null,
  };
}
