import { SURVEY_BUILDER_COPY, SURVEY_START_COPY } from '../../../lib/copy/survey-builder';
import type { SurveyCopySourceQuestion, SurveyTemplateQuestion } from '@ap/feature-shared';
import type { SurveyQuestion } from '../types';

type PreviewQuestion = SurveyQuestion | SurveyTemplateQuestion | SurveyCopySourceQuestion;

export function SurveyQuestionsPreview({
  questions,
  className = 'flex max-h-40 flex-col gap-2 overflow-y-auto text-sm',
}: {
  questions: readonly PreviewQuestion[];
  className?: string;
}) {
  if (questions.length === 0) {
    return <p className="text-sm text-text-muted">질문이 없습니다.</p>;
  }
  return (
    <ol className={className}>
      {questions.map((question, index) => {
        const prompt = question.prompt.trim() || SURVEY_BUILDER_COPY.questionTitleMissing;
        const parentQuestion =
          'branch_parent_question_id' in question && question.branch_parent_question_id
            ? questions.find(
                (candidate) =>
                  'id' in candidate && candidate.id === question.branch_parent_question_id,
              )
            : undefined;
        const parentOptionLabel =
          parentQuestion && 'options' in parentQuestion && parentQuestion.options
            ? parentQuestion.options.find(
                (option) =>
                  'branch_trigger_option_key' in question &&
                  option.key === question.branch_trigger_option_key,
              )?.label ?? ''
            : '';

        return (
          <li key={'key' in question ? question.key : question.id}>
            <p>
              {index + 1}. {prompt} ·{' '}
              {question.is_required ? SURVEY_START_COPY.required : SURVEY_START_COPY.optional}
            </p>
            {'options' in question && question.options && (
              <p className="text-xs text-text-muted">
                {question.options.map((option) => option.label).join(' / ')}
              </p>
            )}
            {question.kind === 'rating' && (
              <p className="text-xs text-text-muted">
                {question.rating_min}–{question.rating_max}
                {(question.rating_low_label || question.rating_high_label) && (
                  <>
                    {' · '}
                    {question.rating_low_label}
                    {question.rating_low_label && question.rating_high_label && ' / '}
                    {question.rating_high_label}
                  </>
                )}
              </p>
            )}
            {'branch_parent_question_id' in question && question.branch_parent_question_id && (
              <p className="text-xs text-text-muted">
                {SURVEY_START_COPY.branch(parentQuestion?.prompt ?? '', parentOptionLabel)}
              </p>
            )}
          </li>
        );
      })}
    </ol>
  );
}
