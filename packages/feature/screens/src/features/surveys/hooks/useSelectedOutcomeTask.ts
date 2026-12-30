import type { TaskDetailDto } from '@ap/feature-shared';
import { useQuery } from '@tanstack/react-query';
import * as React from 'react';
import type { RereadFailure } from '../../../components/RereadFailedNotice';
import { isPermissionDenied } from '../../../lib/api/types';
import { SURVEY_OUTCOME_LINK_COPY as OUTCOME_LINK_COPY } from '../../../lib/copy/survey-builder';
import { taskDetailQueryOptions } from '../../../lib/cross-system/taskDetailQueryOptions';
import { withdrawsRecord } from '../../../lib/query/refused-read';

/**
 * Exact read for a user-chosen outcome Task ID (#4989).
 * The Task is shown and sent only from a finished, successful, non-placeholder read of that exact
 * ID (`staleTime: 0`). Absence from a picker list alone never clears it; while reading, refused,
 * or failed, the chosen Task is not confirmed (`task` is `null`) so Create stays disabled until it
 * is confirmed or cleared. A failed (non-refusal) read exposes `retryFailure` for in-place retry.
 */
export function useSelectedOutcomeTask(
  taskId: string | null,
  options: { enabled: boolean; systemId: string; savedLink?: boolean },
): {
  task: TaskDetailDto | null;
  isFetching: boolean;
  errorMessage: string | undefined;
  retryFailure: RereadFailure | undefined;
  dataUpdatedAt: number;
} {
  const active = options.enabled && taskId !== null && options.systemId !== '';
  const activeKey = active ? `${options.systemId}:${taskId}` : null;
  const [retrying, setRetrying] = React.useState<{ key: string; gen: number } | null>(null);
  const retryGen = React.useRef(0);
  if (retrying !== null && retrying.key !== activeKey) {
    setRetrying(null);
  }
  const query = useQuery<TaskDetailDto>({
    ...taskDetailQueryOptions(taskId),
    enabled: active,
    staleTime: 0,
  });

  const isIdle = !query.isFetching && !query.isPaused;
  const confirmed =
    active &&
    query.isSuccess &&
    !query.isPlaceholderData &&
    isIdle &&
    query.data !== undefined &&
    query.data.id === taskId &&
    query.data.primary_managed_system_id === options.systemId;
  const settledError = active && query.isError && isIdle;
  const settledMismatch = active && query.isSuccess && isIdle && !confirmed;
  const isFetching = active && !(confirmed || settledError || settledMismatch);
  const isRetryingCurrent = retrying !== null && retrying.key === activeKey;
  const failedRetryable =
    active && (isRetryingCurrent || (query.isError && !withdrawsRecord(query.error)));

  const task = confirmed ? query.data : null;

  let errorMessage: string | undefined;
  if (settledError) {
    if (options.savedLink) {
      errorMessage = isPermissionDenied(query.error)
        ? OUTCOME_LINK_COPY.savedTaskReadDenied
        : OUTCOME_LINK_COPY.taskLoadError;
    } else {
      errorMessage = withdrawsRecord(query.error)
        ? OUTCOME_LINK_COPY.taskRejected
        : OUTCOME_LINK_COPY.taskLoadError;
    }
  } else if (settledMismatch) {
    errorMessage = options.savedLink ? OUTCOME_LINK_COPY.taskLoadError : OUTCOME_LINK_COPY.taskRejected;
  }

  const retryFailure: RereadFailure | undefined = failedRetryable
    ? {
        count: query.errorUpdateCount ?? 0,
        retrying: isRetryingCurrent || query.isFetching,
        onRetry: () => {
          if (!activeKey || isRetryingCurrent) return;
          const gen = (retryGen.current += 1);
          setRetrying({ key: activeKey, gen });
          void Promise.resolve(query.refetch?.()).finally(() => {
            setRetrying((current) => (current?.gen === gen ? null : current));
          });
        },
      }
    : undefined;

  return {
    task,
    isFetching,
    errorMessage,
    retryFailure,
    dataUpdatedAt: query.dataUpdatedAt ?? 0,
  };
}
