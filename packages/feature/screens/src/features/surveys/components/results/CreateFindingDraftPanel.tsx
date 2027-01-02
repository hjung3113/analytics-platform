import { mapUnknownError } from '../../../../lib/api/errorMapper';
import { ApiError, ApiParseError } from '../../../../lib/api/types';
import { captureApiSession } from '../../../../lib/api/client';
import { useLayoutEffect, useState } from 'react';
import type { StartSurveyWrite } from '../../hooks/useSurveyWritePending';
import { isSurveyWriteKeyConflict, useSurveyEditorAttempt } from '../../hooks/useSurveyEditorAttempt';
import { SURVEY_RESULTS_COPY } from '../../../../lib/copy/survey-results';
import { FINDING_SEVERITY_LABELS } from '../../../../lib/copy/enum-labels';
import { CREATE_OR_LINK_FINDING_LABEL } from '../../../../lib/copy/glossary';
import {
  type FindingDto,
  type FindingSeverity,
  type SurveyResultDto,
  findingSeveritySchema,
} from '@ap/feature-shared';
import {
  Button,
  Checkbox,
  FieldLabel,
  RadioGroup,
  RadioGroupItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@ap/ui';
import { type followUpFindingMutationKey, useCreateFindingFromSurveyResponse } from '../../hooks/useCreateFindingFromSurveyResponse';

export type ResponseExcerpt = { id: string; text: string; response_id: string };

export function excerptsByResponse(results: SurveyResultDto): ResponseExcerpt[][] {
  const grouped = new Map<string, ResponseExcerpt[]>();
  for (const question of results.questions) {
    if (question.visibility !== 'visible' || question.kind !== 'text') continue;
    for (const excerpt of question.excerpts) {
      if (!excerpt.response_id) continue;
      const group = grouped.get(excerpt.response_id) ?? [];
      group.push({ ...excerpt, response_id: excerpt.response_id });
      grouped.set(excerpt.response_id, group);
    }
  }
  return [...grouped.values()];
}

export function CreateFindingDraftPanel({
  surveyId,
  groups,
  scopedResponseId,
  followUpMutationKey,
  responsePending = false,
  readUnavailable = false,
  errorMessage,
  startWrite,
  onClose,
  onCreated,
  onError,
}: {
  surveyId: string;
  groups: ResponseExcerpt[][];
  scopedResponseId?: string | undefined;
  followUpMutationKey?: ReturnType<typeof followUpFindingMutationKey> | undefined;
  responsePending?: boolean;
  readUnavailable?: boolean;
  errorMessage: string | null;
  startWrite?: StartSurveyWrite | undefined;
  onClose: (reason: 'cancel' | 'unavailable') => void;
  onCreated?: (finding: FindingDto) => void;
  onError: (message: string | null) => void;
}) {
  const [chosenResponseId, setChosenResponseId] = useState<string>();
  const [excerptIds, setExcerptIds] = useState<string[]>([]);
  const [severity, setSeverity] = useState<FindingSeverity>('medium');
  const responseId = scopedResponseId ?? chosenResponseId;
  const selectedGroup = groups.find((group) => group[0]?.response_id === responseId);
  const selectedExcerptIds = excerptIds.filter((id) =>
    selectedGroup?.some((excerpt) => excerpt.id === id),
  );
  const writes = useSurveyEditorAttempt(startWrite);
  const mutation = useCreateFindingFromSurveyResponse(surveyId, followUpMutationKey);
  const ineligible = !writes.pending && !readUnavailable && responseId !== undefined && !selectedGroup;
  // After an error, require a deliberate edit before submitting a selection a read has changed.
  const retrySelectionUnavailable = Boolean(errorMessage) && selectedExcerptIds.length !== excerptIds.length;
  const canSubmit = !readUnavailable && selectedExcerptIds.length > 0 && !retrySelectionUnavailable;
  const { discard } = writes;
  useLayoutEffect(() => {
    if (ineligible) onClose('unavailable');
  }, [ineligible, onClose]);

  function selectResponse(nextResponseId: string) {
    if (writes.pending || readUnavailable) return;
    discard();
    onError(null);
    setChosenResponseId(nextResponseId);
    setExcerptIds([]);
  }

  function setExcerptSelected(id: string, checked: boolean) {
    if (writes.pending || readUnavailable) return;
    setExcerptIds((ids) => {
      const selection = retrySelectionUnavailable ? selectedExcerptIds : ids;
      return checked ? [...selection, id] : selection.filter((excerptId) => excerptId !== id);
    });
  }

  function submit() {
    if (!canSubmit || !selectedGroup) return;
    const first = selectedGroup[0];
    if (!first) return;
    if (followUpMutationKey && mutation.isResponsePending()) return;
    const body = {
      severity,
      approved_excerpt_ids: selectedExcerptIds,
      ...(followUpMutationKey ? { only_if_open: true as const } : {}),
    };
    const write = writes.start(body);
    if (!write) return;
    onError(null);
    mutation.mutate({
      responseId: first.response_id,
      body,
      idempotencyKey: write.key,
      ...(followUpMutationKey ? { isSessionCurrent: captureApiSession() } : {}),
      onCreated: (finding) => write.finish(false, () => onCreated?.(finding)),
      onFailure: (error) => {
        const keyConflict = isSurveyWriteKeyConflict(error);
        write.finish(!followUpMutationKey && !keyConflict, () => {
          onError(followUpMutationKey
            ? followUpFindingError(error)
            : keyConflict ? SURVEY_RESULTS_COPY.writeKeyExpired : mapUnknownError(error).message);
        });
      },
    });
  }

  if (ineligible) return null;

  return (
    <section
      className="mt-3 space-y-3 border-t border-border-subtle pt-3"
      data-testid="survey-create-finding-draft"
    >
      <p className="text-sm font-medium text-text-primary">{CREATE_OR_LINK_FINDING_LABEL}</p>
      {!readUnavailable && (scopedResponseId ? (
        <p className="text-sm text-text-secondary">선택한 응답의 승인된 발췌</p>
      ) : (
        <fieldset className="space-y-2">
          <legend className="text-sm text-text-secondary" id="survey-finding-response-label">
            응답 선택
          </legend>
          <RadioGroup
            aria-labelledby="survey-finding-response-label"
            disabled={writes.pending}
            onValueChange={selectResponse}
            value={responseId ?? ''}
          >
            {groups.map((group, index) => {
              const first = group[0];
              if (!first) return null;
              return (
                <label
                  className="flex items-center gap-2 text-sm text-text-secondary"
                  htmlFor={`survey-finding-response-${first.response_id}`}
                  key={first.response_id}
                >
                  <RadioGroupItem
                    data-testid={`survey-finding-response-${index}`}
                    id={`survey-finding-response-${first.response_id}`}
                    value={first.response_id}
                  />
                  응답 {index + 1}
                </label>
              );
            })}
          </RadioGroup>
        </fieldset>
      ))}
      {!readUnavailable && selectedGroup && (
        <fieldset className="space-y-2">
          <legend className="text-sm text-text-secondary">승인된 발췌</legend>
          {selectedGroup.map((excerpt) => (
            <label
              className="flex gap-2 text-sm text-text-secondary"
              htmlFor={`survey-finding-excerpt-${excerpt.id}`}
              key={excerpt.id}
            >
              <Checkbox
                checked={selectedExcerptIds.includes(excerpt.id)}
                data-testid={`survey-finding-excerpt-${excerpt.id}`}
                disabled={writes.pending}
                id={`survey-finding-excerpt-${excerpt.id}`}
                onCheckedChange={(checked) => setExcerptSelected(excerpt.id, checked === true)}
              />
              <span>{excerpt.text}</span>
            </label>
          ))}
        </fieldset>
      )}
      <FieldLabel
        tone="secondary"
        className={
          // eslint-disable-next-line shadcn/no-restyle -- re-applying text-sm makes cn drop Label's leading-none, so this label keeps the body line height beside its select
          'block text-sm'
        }
        htmlFor="survey-finding-severity"
        id="survey-finding-severity-label"
      >
        심각도
      </FieldLabel>
      <Select
        disabled={writes.pending}
        onValueChange={(value) => { if (!writes.pending) setSeverity(value as FindingSeverity); }}
        value={severity}
      >
        <SelectTrigger
          aria-labelledby="survey-finding-severity-label"
          className="mt-1"
          data-testid="survey-finding-severity"
          id="survey-finding-severity"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {findingSeveritySchema.options.map((value) => (
            <SelectItem key={value} value={value}>
              {FINDING_SEVERITY_LABELS[value]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {errorMessage && <FindingWriteError message={errorMessage} />}
      <div className="flex flex-wrap gap-2">
        <Button
          data-testid="survey-create-finding-submit"
          disabled={!canSubmit || responsePending}
          loading={writes.pending}
          onClick={submit}
          type="button"
        >
          선택한 응답으로 Finding 생성
        </Button>
        <Button onClick={() => onClose('cancel')} type="button" variant="secondary">취소</Button>
      </div>
    </section>
  );
}

function followUpFindingError(error: Error): string {
  if (error instanceof ApiError && error.status === 409 && error.code === 'conflict.stale_write') {
    if (error.detail?.failure_code === 'recovery_item_resolved') return SURVEY_RESULTS_COPY.followUpFindingHandled.ko;
    if (error.detail?.failure_code === 'action_no_longer_available') return SURVEY_RESULTS_COPY.followUpFindingUnavailable.ko;
  }
  if (!(error instanceof ApiError) || error instanceof ApiParseError || error.status >= 500) {
    return SURVEY_RESULTS_COPY.followUpFindingUnknown.ko;
  }
  return isSurveyWriteKeyConflict(error)
    ? SURVEY_RESULTS_COPY.writeKeyExpired
    : mapUnknownError(error).message;
}

export function FindingWriteError({ message }: { message: string }) {
  return <p className="text-sm text-text-danger" role="alert">{message}</p>;
}
