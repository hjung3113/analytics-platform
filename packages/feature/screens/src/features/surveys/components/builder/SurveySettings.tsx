import type { Survey } from '../../types';
import { ReadAgainButton, type RereadFailure } from '../../../../components/RereadFailedNotice';
import { SurveyManagedSystemPill } from '../SurveyManagedSystemPill';
import { SurveyOutcomeTaskSection } from '../detail/SurveyOutcomeTaskSection';
import { SURVEY_OUTCOME_LINK_COPY as OUTCOME_LINK_COPY } from '../../../../lib/copy/survey-builder';
import { Button, Combobox } from '@ap/ui';
import { useOutcomeTaskSearch } from '../../hooks/useOutcomeTaskSearch';
import { useOutcomeTaskPickerList } from '../../hooks/useSelectedOutcomeTask';
import { buildOutcomeTaskPickerOptions } from './lib/outcomeTaskPickerOptions';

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
  outcomeTaskRetry,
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
  outcomeTaskRetry?: RereadFailure | undefined;
  onOutcomeTaskChange: (taskId: string) => void;
  onOutcomeTaskClear: () => void;
}) {
  const [taskSearch, setTaskSearch] = useOutcomeTaskSearch(`${survey.id}:${survey.primary_managed_system_id}`);
  const tasks = useOutcomeTaskPickerList({
    systemId: survey.primary_managed_system_id,
    search: taskSearch,
    enabled: survey.type === 'outcome' && editable && !outcomeTaskLoadError,
  });
  const confirmedTask =
    outcomeTaskId && outcomeTask ? { id: outcomeTaskId, ...outcomeTask } : null;
  const taskOptions = buildOutcomeTaskPickerOptions({
    confirmedTask,
    pendingTaskId: outcomeTaskId,
    systemId: survey.primary_managed_system_id,
    listItems: tasks.items,
    listUnavailable: tasks.listUnavailable,
  });
  const unavailableTaskLabel = outcomeTaskUnread ? OUTCOME_LINK_COPY.taskLinked : OUTCOME_LINK_COPY.taskHidden;
  const outcomeTaskLabel = outcomeTask ? `${outcomeTask.display_id} · ${outcomeTask.title}` : null;
  const pickerPlaceholder = outcomeTaskLoading
    ? OUTCOME_LINK_COPY.taskLoading
    : outcomeTaskError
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
            <label htmlFor="survey-builder-outcome-task" className="text-sm font-medium">
              {OUTCOME_LINK_COPY.taskHeading}
            </label>
          ) : (
            <p className="text-sm font-medium">{OUTCOME_LINK_COPY.taskHeading}</p>
          )}
          {outcomeTaskLoadError ? (
            <p role="alert" className="text-xs text-text-danger">
              {OUTCOME_LINK_COPY.taskLoadError} 다시 열어 확인해 주세요.
            </p>
          ) : outcomeTaskError ? (
            <div className="flex flex-col gap-1">
              <p role="alert" className="text-xs text-text-danger">
                {outcomeTaskError}
              </p>
              {outcomeTaskRetry ? <ReadAgainButton failure={outcomeTaskRetry} /> : null}
            </div>
          ) : outcomeTaskLoading ? (
            <output className="text-xs text-text-muted">{OUTCOME_LINK_COPY.taskLoading}</output>
          ) : hasOutcomeTask && outcomeTaskId === null ? (
            <p className="truncate text-xs leading-5 text-text-muted" title={unavailableTaskLabel}>
              {unavailableTaskLabel}
            </p>
          ) : hasOutcomeTask && outcomeTaskLabel ? (
            <p className="truncate text-sm leading-5 text-text-secondary" title={outcomeTaskLabel}>
              {outcomeTaskLabel}
            </p>
          ) : (
            <p className="text-xs text-text-muted">{OUTCOME_LINK_COPY.taskUnlinked}</p>
          )}
          {editable ? (
            <>
              <Combobox
                id="survey-builder-outcome-task"
                value={confirmedTask ? confirmedTask.id : null}
                onChange={(id) => {
                  if (id) onOutcomeTaskChange(id);
                }}
                onSearchChange={setTaskSearch}
                filterOptions={false}
                options={taskOptions}
                disabled={!editable || locked || outcomeTaskLoadError}
                loading={tasks.isLoading || tasks.isFetching || outcomeTaskLoading}
                placeholder={pickerPlaceholder}
                searchPlaceholder={OUTCOME_LINK_COPY.taskSearchPlaceholder}
                listboxLabel={OUTCOME_LINK_COPY.taskPickerLabel}
                emptyText={tasks.isError ? OUTCOME_LINK_COPY.taskLoadError : OUTCOME_LINK_COPY.taskUnlinked}
              />
              {hasOutcomeTask ? (
                <Button
                  type="button"
                  variant="subtle"
                  size="sm"
                  className="self-start"
                  disabled={locked || outcomeTaskLoadError}
                  onClick={onOutcomeTaskClear}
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
