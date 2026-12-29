import { useId, useRef } from 'react';
import type { Survey } from '../../types';
import { ReadAgainButton } from '../../../../components/RereadFailedNotice';
import { SurveyManagedSystemPill } from '../SurveyManagedSystemPill';
import { SurveyOutcomeTaskSection } from '../detail/SurveyOutcomeTaskSection';
import { SURVEY_OUTCOME_LINK_COPY as OUTCOME_LINK_COPY } from '../../../../lib/copy/survey-builder';
import { Button, Combobox } from '@ap/ui';
import { useOutcomeTaskPicker } from '../../hooks/useOutcomeTaskPicker';
import { useSelectedOutcomeTask } from '../../hooks/useSelectedOutcomeTask';
import { OutcomeTaskSummaryLine } from './OutcomeTaskSummaryLine';

export function SurveySettings({
  survey,
  managedSystemName,
  managedSystemResolved,
  editable,
  locked = false,
  outcomeTaskId,
  outcomeTask,
  hasOutcomeTask,
  outcomeTaskUnread = false,
  outcomeTaskLoading = false,
  outcomeTaskLoadError = false,
  outcomeTaskError,
  outcomeTaskSelection,
  onOutcomeTaskChange,
  onOutcomeTaskClear,
}: {
  survey: Survey;
  managedSystemName?: string | undefined;
  managedSystemResolved?: boolean | undefined;
  editable: boolean;
  locked?: boolean;
  outcomeTaskId: string | null;
  outcomeTask: { display_id: string; title: string } | null;
  hasOutcomeTask: boolean;
  outcomeTaskUnread?: boolean;
  outcomeTaskLoading?: boolean;
  outcomeTaskLoadError?: boolean;
  outcomeTaskError?: string | undefined;
  outcomeTaskSelection?: ReturnType<typeof useSelectedOutcomeTask> | undefined;
  onOutcomeTaskChange: (taskId: string) => void;
  onOutcomeTaskClear: () => void;
}) {
  const systemId = survey.primary_managed_system_id;
  const scope = `${survey.id}:${systemId}`;
  const enabled = survey.type === 'outcome' && editable && !outcomeTaskLoadError;
  const taskPickerId = useId();
  const taskPickerLabelRef = useRef<HTMLLabelElement>(null);
  const storedSelection = useSelectedOutcomeTask(outcomeTaskSelection ? null : outcomeTaskId, {
    enabled,
    systemId,
  });
  const selected = outcomeTaskSelection ?? storedSelection;
  const taskPicker = useOutcomeTaskPicker({
    enabled: enabled && !locked,
    scope,
    systemId,
    taskId: outcomeTaskId,
  });
  const taskOptions = taskPicker.candidates.map((task) => ({
    value: task.id,
    label: `${task.display_id} · ${task.title}`,
  }));
  const unavailableTaskLabel = outcomeTaskUnread ? OUTCOME_LINK_COPY.taskLinked : OUTCOME_LINK_COPY.taskHidden;
  const summaryTask = outcomeTask ?? selected.task;
  const outcomeTaskLabel = summaryTask ? `${summaryTask.display_id} · ${summaryTask.title}` : null;
  const summaryError = outcomeTaskError ?? (!summaryTask ? selected.errorMessage : undefined);
  const pickerPlaceholder = selected.isFetching
    ? OUTCOME_LINK_COPY.taskLoading
    : selected.errorMessage
      ? OUTCOME_LINK_COPY.taskLoadError
      : hasOutcomeTask && outcomeTaskId === null
        ? unavailableTaskLabel
        : OUTCOME_LINK_COPY.taskPickerPlaceholder;
  return (
    <aside className="border-l border-border-subtle p-4">
      <p className="text-xs uppercase text-text-muted">설문 설정</p>
      <p className="mt-3 text-sm">시스템</p>
      <SurveyManagedSystemPill name={managedSystemName} resolved={managedSystemResolved} />
      <p className="mt-5 text-sm">응답 익명성</p>
      <p className="text-xs text-text-muted">
        {survey.responses_identity_protected
          ? '응답은 익명으로 처리되며 개인을 식별할 수 없습니다.'
          : '응답에 개인 식별자가 포함될 수 있으니 관련 정책을 확인하세요.'}
      </p>
      <p className="mt-5 text-xs text-text-muted">설문 응답 → VOC 생성은 금지됩니다.</p>
      {survey.type === 'outcome' && (survey.status === 'open' || survey.status === 'closed') ? (
        <SurveyOutcomeTaskSection
          surveyId={survey.id}
          managedSystemId={survey.primary_managed_system_id}
          className="mt-5"
        />
      ) : survey.type === 'outcome' ? (
        <div className="mt-5 flex flex-col gap-2">
          {editable ? (
            <label ref={taskPickerLabelRef} htmlFor={taskPickerId} className="text-sm font-medium">
              {OUTCOME_LINK_COPY.taskHeading}
            </label>
          ) : (
            <p className="text-sm font-medium">{OUTCOME_LINK_COPY.taskHeading}</p>
          )}
          {outcomeTaskLoadError ? (
            <p role="alert" className="text-xs text-text-danger">
              {OUTCOME_LINK_COPY.taskLoadError} 다시 열어 확인해 주세요.
            </p>
          ) : summaryError ? (
            <div className="flex flex-col gap-1">
              <p role="alert" className="text-xs text-text-danger">
                {summaryError}
              </p>
              {selected.retryFailure ? <ReadAgainButton failure={selected.retryFailure} /> : null}
            </div>
          ) : outcomeTaskLoading || (!summaryTask && selected.isFetching) ? (
            <output className="text-xs text-text-muted">{OUTCOME_LINK_COPY.taskLoading}</output>
          ) : hasOutcomeTask && outcomeTaskId === null ? (
            <OutcomeTaskSummaryLine label={unavailableTaskLabel} muted />
          ) : hasOutcomeTask && outcomeTaskLabel ? (
            <OutcomeTaskSummaryLine label={outcomeTaskLabel} />
          ) : (
            <p className="text-xs text-text-muted">{OUTCOME_LINK_COPY.taskUnlinked}</p>
          )}
          {editable ? (
            <>
              <Combobox
                key={scope}
                id={taskPickerId}
                value={selected.task?.id ?? null}
                getLabel={() => selected.task ? `${selected.task.display_id} · ${selected.task.title}` : undefined}
                onChange={(id) => {
                  if (taskPicker.candidates.some((task) => task.id === id)) {
                    onOutcomeTaskChange(id);
                  }
                }}
                onSearchChange={taskPicker.onSearchChange}
                filterOptions={false}
                options={taskOptions}
                disabled={locked || outcomeTaskLoadError}
                loading={taskPicker.loading}
                placeholder={pickerPlaceholder}
                searchPlaceholder={OUTCOME_LINK_COPY.taskSearchPlaceholder}
                listboxLabel={OUTCOME_LINK_COPY.taskPickerLabel}
                emptyContent={taskPicker.emptyContent}
              />
              {hasOutcomeTask ? (
                <Button
                  type="button"
                  variant="subtle"
                  size="sm"
                  className="self-start"
                  disabled={locked || outcomeTaskLoadError}
                  onClick={() => {
                    taskPickerLabelRef.current?.control?.focus();
                    onOutcomeTaskClear();
                  }}
                >
                  {OUTCOME_LINK_COPY.clearTask}
                </Button>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </aside>
  );
}
