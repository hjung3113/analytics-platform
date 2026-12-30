import { SURVEY_BUILDER_COPY } from '../../../../lib/copy/survey-builder';
import { Button, Input, useRowRemoval } from '@ap/ui';
import { Plus, Trash2 } from 'lucide-react';
import { useRef } from 'react';
import type { SurveyQuestion } from '../../types';
import { createClientId } from './lib/createClientId';
import { MAX, MIN } from './lib/optionValidation';

export function OptionsEditor({
  question,
  editable,
  showsText,
  locked = false,
  showValidationErrors,
  branchTriggerOptionKeys,
  onChange,
}: {
  question: SurveyQuestion;
  editable: boolean;
  showsText?: boolean;
  locked?: boolean;
  showValidationErrors: boolean;
  branchTriggerOptionKeys: string[];
  onChange: (patch: Partial<SurveyQuestion>) => void;
}) {
  const textEditable = showsText ?? editable;
  const textLocked = locked || !editable;
  const options = question.options ?? [];
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const removal = useRowRemoval(addButtonRef, question.id);
  const branchTriggerKeys = new Set(branchTriggerOptionKeys);
  const branchNoticeId = `survey-branch-option-reset-${question.id}`;

  const addOption = () => {
    if (!editable || locked || options.length >= MAX) return;
    const key = createClientId('option-');
    onChange({ options: [...options, { key, label: '' }] });
  };

  const removeOption = (optionKey: string) => {
    if (!editable || locked || options.length <= MIN) return;
    onChange({ options: options.filter((option) => option.key !== optionKey) });
  };

  return (
    <div className="space-y-2">
      <p className="text-sm">선택지</p>
      {branchTriggerKeys.size > 0 && (
        <p id={branchNoticeId} className="text-xs text-text-muted">
          {SURVEY_BUILDER_COPY.branchOptionResetNotice}
        </p>
      )}
      {options.map((option, index) => {
        const hasEmptyLabel = showValidationErrors && option.label.trim().length === 0;
        const errorId = `survey-option-error-${question.id}-${index}`;
        const isBranchTrigger = branchTriggerKeys.has(option.key);
        return (
          <div key={option.key} className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <Input
                aria-label={SURVEY_BUILDER_COPY.optionLabel(index + 1)}
                aria-invalid={hasEmptyLabel}
                {...(hasEmptyLabel ? { 'aria-describedby': errorId } : {})}
                placeholder={SURVEY_BUILDER_COPY.optionLabel(index + 1)}
                value={option.label}
                disabled={!textEditable}
                readOnly={textLocked}
                onChange={(event) =>
                  onChange({
                    options: options.map((item, current) =>
                      current === index ? { ...item, label: event.target.value } : item,
                    ),
                  })
                }
              />
              {hasEmptyLabel && (
                <p id={errorId} role="alert" className="mt-1 text-xs text-text-danger-label">
                  {SURVEY_BUILDER_COPY.emptyOptionLabel}
                </p>
              )}
            </div>
            <div className="flex h-10 items-center">
              <Button
                ref={removal.control(option.key)}
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={SURVEY_BUILDER_COPY.optionDeleteLabel(index + 1)}
                {...(isBranchTrigger ? { 'aria-describedby': branchNoticeId } : {})}
                disabled={!editable || locked || options.length <= MIN}
                onClick={() => removeOption(option.key)}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          </div>
        );
      })}
      <Button
        ref={addButtonRef}
        type="button"
        variant="outline"
        size="sm"
        disabled={!editable || locked || options.length >= MAX}
        onClick={addOption}
      >
        <Plus className="h-4 w-4" aria-hidden="true" />
        {SURVEY_BUILDER_COPY.addOption}
      </Button>
    </div>
  );
}
