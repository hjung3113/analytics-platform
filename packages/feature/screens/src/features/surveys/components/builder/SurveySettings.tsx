import { useId, useRef } from 'react';
import type { Survey } from '../../types';
import { SurveyManagedSystemPill } from '../SurveyManagedSystemPill';
import { SURVEY_OUTCOME_LINK_COPY as OUTCOME_LINK_COPY } from '../../../../lib/copy/survey-builder';
import { Button, Combobox } from '@ap/ui';
import { useOutcomeTaskPicker } from '../../hooks/useOutcomeTaskPicker';
import { useSelectedOutcomeTask } from '../../hooks/useSelectedOutcomeTask';

export function SurveySettings({
  survey,
  managedSystemName,
  managedSystemResolved,
  editable,
  outcomeTaskId,
  outcomeTask,
  hasOutcomeTask,
  outcomeTaskLoading,
  outcomeTaskLoadError,
  onOutcomeTaskChange,
  onOutcomeTaskClear,
}: {
  survey: Survey;
  managedSystemName?: string | undefined;
  managedSystemResolved?: boolean | undefined;
  editable: boolean;
  outcomeTaskId: string | null;
  outcomeTask: { display_id: string; title: string } | null;
  hasOutcomeTask: boolean;
  outcomeTaskLoading: boolean;
  outcomeTaskLoadError: boolean;
  onOutcomeTaskChange: (id: string) => void;
  onOutcomeTaskClear: () => void;
}) {
  const systemId = survey.primary_managed_system_id;
  const scope = `${survey.id}:${systemId}`;
  const enabled = survey.type === 'outcome' && editable && !outcomeTaskLoadError;
  const taskPickerId = useId();
  const taskPickerLabelRef = useRef<HTMLLabelElement>(null);
  const selected = useSelectedOutcomeTask(outcomeTaskId, { enabled, systemId });
  const taskPicker = useOutcomeTaskPicker({
    enabled,
    scope,
    systemId,
    taskId: outcomeTaskId,
  });
  const displayedTask = editable ? selected.task : outcomeTask;
  const taskOptions = taskPicker.candidates.map((task) => ({
    value: task.id,
    label: `${task.display_id} · ${task.title}`,
  }));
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
          ) : selected.errorMessage ? (
            <p role="alert" className="text-xs text-text-danger">{selected.errorMessage}</p>
          ) : outcomeTaskLoading || selected.isFetching ? (
            <output className="text-xs text-text-muted">{OUTCOME_LINK_COPY.taskLoading}</output>
          ) : hasOutcomeTask && outcomeTaskId === null ? (
            <p className="text-xs text-text-muted">
              {OUTCOME_LINK_COPY.taskHidden}
            </p>
          ) : hasOutcomeTask && displayedTask ? (
            <p className="text-sm text-text-secondary">
              {displayedTask.display_id} · {displayedTask.title}
            </p>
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
                disabled={!editable || outcomeTaskLoadError}
                loading={taskPicker.loading}
                placeholder={OUTCOME_LINK_COPY.taskPickerPlaceholder}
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
                  disabled={outcomeTaskLoadError}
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
