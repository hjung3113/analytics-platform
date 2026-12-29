import type { TaskDetailDto } from '@ap/feature-shared';
import { type Query, type QueryClient, notifyManager, useQuery, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';
import type { RereadFailure } from '../../../components/RereadFailedNotice';
import { isPermissionDenied } from '../../../lib/api/types';
import { getTask, listTasks } from '../../../lib/api/tasks';
import { SURVEY_OUTCOME_LINK_COPY as OUTCOME_LINK_COPY } from '../../../lib/copy/survey-builder';
import {
  clearAnswer,
  isFinalAnswer,
  settleRefused,
  withdrawOnRefusal,
  withdrawsRecord,
} from '../../../lib/query/refused-read';

export const SURVEY_OUTCOME_PICKER_QUERY_KEY = ['tasks', 'survey-outcome-picker'] as const;

/**
 * Shared scoped Task picker list read for Create and Builder (#4989).
 * Refused reads withdraw cached pages; failed or pending reads mark the list unavailable so
 * stale candidates are never presented as selectable results.
 */
export function useOutcomeTaskPickerList(args: {
  systemId: string;
  search: string;
  enabled: boolean;
}) {
  const { systemId, search, enabled } = args;
  const client = useQueryClient();
  const queryKey = [...SURVEY_OUTCOME_PICKER_QUERY_KEY, systemId, search] as const;
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      listTasks({
        managed_system_id: systemId,
        ...(search.trim() ? { q: search.trim() } : {}),
        limit: 20,
        signal,
      }),
    enabled: enabled && Boolean(systemId),
    retry: false,
    behavior: withdrawOnRefusal<Awaited<ReturnType<typeof listTasks>>>((error) => {
      if (!isPermissionDenied(error)) return [];
      const family = error.detail?.reason === 'role_required'
        ? SURVEY_OUTCOME_PICKER_QUERY_KEY
        : [...SURVEY_OUTCOME_PICKER_QUERY_KEY, systemId];
      const cache = client.getQueryCache();
      const current = cache.find({ queryKey, exact: true });
      notifyManager.batch(() => {
        for (const page of cache.findAll({ queryKey: family })) {
          if (page === current) continue;
          if (page.getObserversCount() > 0) settleRefused(page, error);
          else clearAnswer(client, page);
        }
      });
      return [];
    }),
  });
  return {
    items: query.data?.items,
    listUnavailable: Boolean(query.isError || query.isPending),
    isError: query.isError,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
  };
}

/**
 * Retires every cached Task picker list page for the selected Managed System (Create and Builder
 * share the same key family) when an exact Task read is refused, cancelling any pre-refusal
 * in-flight list read so a later unmount cannot revert the cache back to the refused row (FSC-08).
 * Pages of other Managed Systems stay intact. Observed enabled pickers for that system start a
 * fresh list read; new authorized list evidence is required before any row returns.
 */
function retireOutcomeTaskPickerPages(client: QueryClient, systemId: string): void {
  if (!systemId) return;
  const queries = client.getQueryCache().findAll({
    queryKey: [...SURVEY_OUTCOME_PICKER_QUERY_KEY, systemId],
  });
  const toClearOnly: Query[] = [];
  const toClearAndAsk: Query[] = [];

  for (const query of queries) {
    if (query.getObserversCount() === 0 || query.isDisabled()) {
      toClearOnly.push(query);
      continue;
    }
    if (
      query.state.status === 'error' &&
      query.state.data === undefined &&
      query.state.fetchStatus === 'idle'
    ) {
      continue;
    }
    if (query.state.data !== undefined || query.state.fetchStatus !== 'idle') {
      toClearAndAsk.push(query);
    }
  }

  notifyManager.batch(() => {
    for (const query of toClearOnly) clearAnswer(client, query);
    for (const query of toClearAndAsk) {
      clearAnswer(client, query);
      void query.fetch().catch(() => undefined);
    }
  });
}

/**
 * Exact read for a user-chosen outcome Task ID (#4989).
 * The Task is shown and sent only from a finished, successful, non-placeholder read of that exact
 * ID (`staleTime: 0`). Absence from a picker list alone never clears it; while reading, refused,
 * or failed, the chosen Task is not confirmed (`task` is `null`) so Create stays disabled until it
 * is confirmed or cleared. A failed (non-refusal) read exposes `retryFailure` for in-place retry.
 * A refused exact read also retires the selected Managed System's Task picker list pages so
 * clearing the choice cannot expose a cached row before new authorized list evidence arrives.
 */
export function useSelectedOutcomeTask(
  taskId: string | null,
  options: { enabled: boolean; systemId: string },
): {
  task: TaskDetailDto | null;
  isFetching: boolean;
  errorMessage: string | undefined;
  retryFailure: RereadFailure | undefined;
  dataUpdatedAt: number;
} {
  const queryClient = useQueryClient();
  const active = options.enabled && taskId !== null && options.systemId !== '';
  const activeKey = active ? `${options.systemId}:${taskId}` : null;
  const [retrying, setRetrying] = React.useState<{ key: string; gen: number } | null>(null);
  const retryGen = React.useRef(0);
  if (retrying !== null && retrying.key !== activeKey) {
    setRetrying(null);
  }
  const query = useQuery<TaskDetailDto>({
    queryKey: ['task', taskId] as const,
    queryFn: ({ signal }) => getTask(taskId as string, signal),
    enabled: active,
    staleTime: 0,
    retry: (failureCount, error) => !isFinalAnswer(error) && failureCount < 1,
    behavior: withdrawOnRefusal<TaskDetailDto>(() => {
      retireOutcomeTaskPickerPages(queryClient, options.systemId);
      return [];
    }),
  });

  const isIdle = !query.isFetching && !query.isPaused;
  const confirmed =
    active &&
    query.isSuccess &&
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
    errorMessage = withdrawsRecord(query.error)
      ? OUTCOME_LINK_COPY.taskRejected
      : OUTCOME_LINK_COPY.taskLoadError;
  } else if (settledMismatch) {
    errorMessage = OUTCOME_LINK_COPY.taskRejected;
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
