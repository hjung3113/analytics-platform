import type { TaskDetailDto } from '@ap/feature-shared';
import { useQuery } from '@tanstack/react-query';
import { getTask } from '../../../lib/api/tasks';
import { SURVEY_OUTCOME_LINK_COPY as OUTCOME_LINK_COPY } from '../../../lib/copy/survey-builder';
import { isFinalAnswer, withdrawOnRefusal, withdrawsRecord } from '../../../lib/query/refused-read';

/**
 * Exact read for a user-chosen outcome Task ID (#4989).
 * The Task is shown and sent only from a finished, successful, non-placeholder read of that exact
 * ID (`staleTime: 0`). Absence from a picker list alone never clears it; a refused or failed read
 * means it is neither shown nor sent.
 */
export function useSelectedOutcomeTask(
  taskId: string | null,
  options: { enabled: boolean; systemId: string },
): {
  task: TaskDetailDto | null;
  isFetching: boolean;
  errorMessage: string | undefined;
} {
  const active = options.enabled && taskId !== null && options.systemId !== '';
  const query = useQuery<TaskDetailDto>({
    queryKey: ['task', taskId] as const,
    queryFn: ({ signal }) => getTask(taskId as string, signal),
    enabled: active,
    staleTime: 0,
    retry: (failureCount, error) => !isFinalAnswer(error) && failureCount < 1,
    behavior: withdrawOnRefusal<TaskDetailDto>(),
  });

  const isFetching = active && (query.isFetching || query.isLoading);
  const settled = active && !isFetching;
  const matchesTask =
    settled &&
    query.isSuccess &&
    !query.isPlaceholderData &&
    query.data !== undefined &&
    query.data.id === taskId &&
    query.data.primary_managed_system_id === options.systemId;

  const task = matchesTask ? query.data : null;

  let errorMessage: string | undefined;
  if (settled && !matchesTask) {
    if (query.isError) {
      errorMessage = withdrawsRecord(query.error)
        ? OUTCOME_LINK_COPY.taskRejected
        : OUTCOME_LINK_COPY.taskLoadError;
    } else if (query.isSuccess && !query.isPlaceholderData) {
      errorMessage = OUTCOME_LINK_COPY.taskRejected;
    }
  }

  return {
    task,
    isFetching,
    errorMessage,
  };
}
