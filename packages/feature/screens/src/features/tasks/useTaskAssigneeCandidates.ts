import type { ActorListItem } from '@ap/feature-shared';
import { queryOptions, useQueryClient } from '@tanstack/react-query';
import { useCheckQuery } from '../../lib/query/use-read';
import { listTaskAssigneeCandidates } from '../../lib/api/actors';
import { ApiError } from '../../lib/api/types';

export type TaskAssigneeCandidates =
  | { kind: 'loading'; hasCachedResult: boolean }
  | { kind: 'error'; retry: () => void }
  | { kind: 'ready'; actors: ActorListItem[] };

export type RefreshTaskAssigneeCandidates = () => boolean;

export function taskAssigneeCandidatesQueryKey(workspaceId: string, managedSystemId: string) {
  return ['task-assignee-candidates', workspaceId, managedSystemId] as const;
}

export function isIneligibleTaskResponsibilityActor(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.code === 'validation.failed' &&
    Array.isArray(error.detail?.fields) &&
    error.detail.fields.some(
      (field: { path?: unknown; code?: unknown } | null) =>
        field?.code === 'ineligible_actor' &&
        Array.isArray(field.path) &&
        (field.path[0] === 'assignee_actor_id' || field.path[0] === 'assigned_reviewer_actor_id'),
    )
  );
}

export function useTaskAssigneeCandidates({
  workspaceId,
  managedSystemId,
  enabled,
}: {
  workspaceId: string;
  managedSystemId: string;
  enabled: boolean;
}) {
  const client = useQueryClient();
  // The host clears the feature QueryClient when the session generation changes.
  const options = queryOptions({
    queryKey: taskAssigneeCandidatesQueryKey(workspaceId, managedSystemId),
    queryFn: ({ signal }) => listTaskAssigneeCandidates(managedSystemId, signal),
    staleTime: 0,
    retry: false,
  });
  const query = useCheckQuery({ ...options, enabled });
  let candidates: TaskAssigneeCandidates = {
    kind: 'loading',
    hasCachedResult: query.data !== undefined,
  };
  if (query.fetchStatus === 'idle') {
    if (query.isError) {
      candidates = {
        kind: 'error',
        retry: () => { void query.refetch(); },
      };
    } else if (query.isSuccess) {
      candidates = { kind: 'ready', actors: query.data };
    }
  }

  function captureRefresh(): RefreshTaskAssigneeCandidates {
    const filters = { queryKey: options.queryKey, exact: true };
    const submittedQuery = client.getQueryCache().find(filters);
    return () => {
      // A late rejection must not repopulate a cache cleared on session retirement.
      if (!submittedQuery || client.getQueryCache().find(filters) !== submittedQuery) return false;
      void client.resetQueries(filters);
      // Join the reset's refetch, or start it if the submitted scope is no longer observed.
      void client.fetchQuery(options).catch(() => {
        // The query's error state is rendered in the picker.
      });
      return true;
    };
  }

  return { candidates, dataUpdatedAt: query.dataUpdatedAt, captureRefresh };
}
