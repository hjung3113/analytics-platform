import { SURVEY_QUESTION_KIND_LABELS } from '../../../lib/copy/enum-labels';
import { SURVEY_BUILDER_COPY, SURVEY_START_COPY } from '../../../lib/copy/survey-builder';
import type { SurveyCopySourceQuestion, SurveyTemplateQuestion } from '@ap/feature-shared';
import type { SurveyQuestion } from '../types';

type PreviewQuestion = SurveyQuestion | SurveyTemplateQuestion | SurveyCopySourceQuestion;

function formatRatingBound(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '–';
}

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
        const prompt =
          question.prompt === '' ? SURVEY_BUILDER_COPY.questionTitleMissing : question.prompt;
        const parentIndex =
          'branch_parent_question_id' in question && question.branch_parent_question_id
            ? questions.findIndex(
                (candidate) =>
                  'id' in candidate && candidate.id === question.branch_parent_question_id,
              )
            : -1;
        const parentQuestion = parentIndex >= 0 ? questions[parentIndex] : undefined;
        const parentOptions =
          parentQuestion && 'options' in parentQuestion && parentQuestion.options
            ? parentQuestion.options
            : [];
        const parentOptionIndex =
          'branch_trigger_option_key' in question && question.branch_trigger_option_key
            ? parentOptions.findIndex(
                (option) => option.key === question.branch_trigger_option_key,
              )
            : -1;
        const parentOption = parentOptionIndex >= 0 ? parentOptions[parentOptionIndex] : undefined;
        const branchParentText = parentQuestion
          ? SURVEY_BUILDER_COPY.branchParentLabel(parentIndex + 1, parentQuestion.prompt)
          : '';
        const branchOptionText = parentOption
          ? `${SURVEY_BUILDER_COPY.optionLabel(parentOptionIndex + 1)}${parentOption.label ? ` · ${parentOption.label}` : ''}`
          : '';

        return (
          <li key={'key' in question ? question.key : question.id}>
            <p className="whitespace-pre-wrap">
              {index + 1}. {prompt} · {SURVEY_QUESTION_KIND_LABELS[question.kind]} ·{' '}
              {question.is_required ? SURVEY_START_COPY.required : SURVEY_START_COPY.optional}
            </p>
            {'options' in question && question.options && question.options.length > 0 && (
              <ol className="mt-1 space-y-0.5 text-xs text-text-muted">
                {question.options.map((option, optionIndex) => (
                  <li key={option.key} className="whitespace-pre-wrap">
                    {SURVEY_BUILDER_COPY.optionLabel(optionIndex + 1)}: {option.label}
                  </li>
                ))}
              </ol>
            )}
            {question.kind === 'rating' && (
              <div className="mt-1 space-y-0.5 text-xs text-text-muted">
                <p className="whitespace-pre-wrap">
                  {SURVEY_BUILDER_COPY.ratingMin} {formatRatingBound(question.rating_min)}
                  {question.rating_low_label ? ` · ${question.rating_low_label}` : ''}
                </p>
                <p className="whitespace-pre-wrap">
                  {SURVEY_BUILDER_COPY.ratingMax} {formatRatingBound(question.rating_max)}
                  {question.rating_high_label ? ` · ${question.rating_high_label}` : ''}
                </p>
              </div>
            )}
            {'branch_parent_question_id' in question && question.branch_parent_question_id && (
              <p className="text-xs text-text-muted whitespace-pre-wrap">
                {SURVEY_START_COPY.branch(branchParentText, branchOptionText)}
              </p>
            )}
          </li>
        );
      })}
    </ol>
  );
}
