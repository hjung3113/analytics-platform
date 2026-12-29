import { apiRequest } from '../../../lib/api/client';
import type { MeResponse } from '../../../lib/api/me';
import { ApiError } from '../../../lib/api/types';
import { vocClusterSuggestionsResponseSchema } from '@ap/feature-shared';
import { useContentQuery } from '../../../lib/query/use-read';

export function clusterSuggestionActorContext(me: MeResponse | undefined) {
  return me?.actor ? `${me.workspace_id}:${me.actor.id}:${me.actor.role_level}` : undefined;
}

export function clusterSuggestionsKey(managedSystemId?: string, actorContext?: string) {
  return ['voc-cluster-suggestions', { managedSystemId, actorContext }] as const;
}

export function useClusterSuggestions(
  managedSystemId?: string,
  actorContext?: string,
  enabled = true,
) {
  return useContentQuery({
    queryKey: clusterSuggestionsKey(managedSystemId, actorContext),
    queryFn: async ({ signal }) => {
      const path = managedSystemId
        ? '/voc-cluster-suggestions?' + new URLSearchParams({ managed_system_id: managedSystemId })
        : '/voc-cluster-suggestions';
      return (await apiRequest('GET', path, vocClusterSuggestionsResponseSchema, { signal })).data;
    },
    enabled,
    staleTime: 30_000,
    retry: (count, error) => !(error instanceof ApiError) && count < 1,
  });
}
