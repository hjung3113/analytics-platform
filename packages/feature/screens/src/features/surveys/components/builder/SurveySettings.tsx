import type { Survey } from '../../types';
import { ReadAgainButton, type RereadFailure } from '../../../../components/RereadFailedNotice';
import { SurveyManagedSystemPill } from '../SurveyManagedSystemPill';
import { SURVEY_OUTCOME_LINK_COPY as OUTCOME_LINK_COPY } from '../../../../lib/copy/survey-builder';
import { listTasks } from '../../../../lib/api/tasks';
import { Button, Combobox } from '@ap/ui';
import { useQuery } from '@tanstack/react-query';
import { useRef } from 'react';
import { useOutcomeTaskSearch } from '../../hooks/useOutcomeTaskSearch';

export function SurveySettings({
  survey,
  managedSystemName,
  managedSystemResolved,
  editable,
  outcomeTaskId,
  outcomeTask,
  hasOutcomeTask,
  hasPendingOutcomeTaskChange = false,
  canClearSavedOutcomeTask,
  excludedOutcomeTaskIds,
  isSaving = false,
  outcomeTaskLoading,
  outcomeTaskLoadError,
  outcomeTaskLoadFailure,
  outcomeTaskError,
  onOutcomeTaskChange,
  onOutcomeTaskCancel,
  onOutcomeTaskClear,
}: {
  survey: Survey;
  managedSystemName?: string | undefined;
  managedSystemResolved?: boolean | undefined;
  editable: boolean;
  outcomeTaskId: string | null;
  outcomeTask: { display_id: string; title: string } | null;
  hasOutcomeTask: boolean;
  hasPendingOutcomeTaskChange?: boolean | undefined;
  canClearSavedOutcomeTask?: boolean | undefined;
  excludedOutcomeTaskIds?: readonly string[] | undefined;
  isSaving?: boolean | undefined;
  outcomeTaskLoading: boolean;
  outcomeTaskLoadError: boolean;
  outcomeTaskLoadFailure?: RereadFailure | undefined;
  outcomeTaskError?: string | undefined;
  onOutcomeTaskChange: (taskId: string) => void;
  onOutcomeTaskCancel?: (() => void) | undefined;
  onOutcomeTaskClear: () => void;
}) {
  const [taskSearch, setTaskSearch] = useOutcomeTaskSearch(`${survey.id}:${survey.primary_managed_system_id}`);
  const retryLinkButtonRef = useRef<HTMLButtonElement>(null);
  const tasks = useQuery({
    queryKey: ['tasks', 'survey-outcome-picker', survey.primary_managed_system_id, taskSearch],
    queryFn: ({ signal }) =>
      listTasks({
        managed_system_id: survey.primary_managed_system_id,
        ...(taskSearch.trim() ? { q: taskSearch.trim() } : {}),
        limit: 20,
        signal,
      }),
    enabled: survey.type === 'outcome' && editable && !outcomeTaskLoadError,
    retry: false,
  });
  const excludedIds = new Set(excludedOutcomeTaskIds ?? (outcomeTaskId ? [outcomeTaskId] : []));
  const listTaskItems = !tasks.isError && !tasks.isPending ? (tasks.data?.items ?? []) : [];
  const taskOptions = [
    ...(outcomeTaskId && outcomeTask
      ? [{ value: outcomeTaskId, label: `${outcomeTask.display_id} · ${outcomeTask.title}` }]
      : []),
    ...listTaskItems
      .filter(
        (task) =>
          task.primary_managed_system_id === survey.primary_managed_system_id &&
          !excludedIds.has(task.id),
      )
      .map((task) => ({ value: task.id, label: `${task.display_id} · ${task.title}` })),
  ];
  const showCancelButton = hasPendingOutcomeTaskChange && Boolean(onOutcomeTaskCancel);
  const showClearButton = canClearSavedOutcomeTask ?? hasOutcomeTask;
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
      {survey.type === 'outcome' ? (
        <div className="mt-5 flex flex-col gap-2">
          {editable ? (
            <label htmlFor="survey-builder-outcome-task" className="text-sm font-medium">
              {OUTCOME_LINK_COPY.taskHeading}
            </label>
          ) : (
            <p className="text-sm font-medium">{OUTCOME_LINK_COPY.taskHeading}</p>
          )}
          {outcomeTaskLoadError ? (
            <div className="flex flex-col items-start gap-2">
              <p role="alert" className="text-xs text-text-danger">
                {OUTCOME_LINK_COPY.taskLoadError}
              </p>
              {outcomeTaskLoadFailure ? (
                <ReadAgainButton ref={retryLinkButtonRef} failure={outcomeTaskLoadFailure} />
              ) : null}
            </div>
          ) : outcomeTaskLoading ? (
            <output className="text-xs text-text-muted">{OUTCOME_LINK_COPY.taskLoading}</output>
          ) : hasOutcomeTask && outcomeTaskId === null ? (
            <p className="text-xs text-text-muted">
              {OUTCOME_LINK_COPY.taskHidden}
            </p>
          ) : hasOutcomeTask && outcomeTask ? (
            <p className="text-sm text-text-secondary">
              {outcomeTask.display_id} · {outcomeTask.title}
            </p>
          ) : (
            <p className="text-xs text-text-muted">{OUTCOME_LINK_COPY.taskUnlinked}</p>
          )}
          {editable ? (
            <>
              <Combobox
                id="survey-builder-outcome-task"
                value={outcomeTaskId}
                onChange={(id) => {
                  onOutcomeTaskChange(id);
                }}
                onSearchChange={setTaskSearch}
                filterOptions={false}
                options={taskOptions}
                disabled={!editable || outcomeTaskLoadError}
                loading={tasks.isLoading || tasks.isFetching || outcomeTaskLoading}
                placeholder={OUTCOME_LINK_COPY.taskPickerPlaceholder}
                searchPlaceholder={OUTCOME_LINK_COPY.taskSearchPlaceholder}
                listboxLabel={OUTCOME_LINK_COPY.taskPickerLabel}
                emptyText={tasks.isError ? OUTCOME_LINK_COPY.taskLoadError : OUTCOME_LINK_COPY.taskUnlinked}
              />
              {outcomeTaskError ? (
                <p role="alert" className="text-xs text-text-danger">
                  {outcomeTaskError}
                </p>
              ) : null}
              {showCancelButton || showClearButton ? (
                <div className="flex flex-wrap gap-2">
                  {showCancelButton ? (
                    <Button
                      type="button"
                      variant="subtle"
                      size="sm"
                      disabled={isSaving}
                      onClick={() => {
                        onOutcomeTaskCancel?.();
                        if (!outcomeTaskLoadError && editable) {
                          document.getElementById('survey-builder-outcome-task')?.focus();
                        } else {
                          retryLinkButtonRef.current?.focus();
                        }
                      }}
                    >
                      {OUTCOME_LINK_COPY.cancelTaskChange}
                    </Button>
                  ) : null}
                  {showClearButton ? (
                    <Button
                      type="button"
                      variant="subtle"
                      size="sm"
                      disabled={outcomeTaskLoadError || isSaving}
                      onClick={() => {
                        onOutcomeTaskClear();
                        document.getElementById('survey-builder-outcome-task')?.focus();
                      }}
                    >
                      {OUTCOME_LINK_COPY.clearTask}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </aside>
  );
}
