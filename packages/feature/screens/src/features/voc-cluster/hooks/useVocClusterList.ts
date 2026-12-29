// useVocClusterList — react-query wrapper for GET /voc-clusters.
// Optional managed_system_id filter mirrors the backend query param.

import { apiRequest } from '../../../lib/api/client';
import { ApiParseError } from '../../../lib/api/types';
import { listVocClustersResponseSchema } from '@ap/feature-shared';
import type { ListVocClustersResponse } from '@ap/feature-shared';
import { type ContentQueryResult, useContentQuery } from '../../../lib/query/use-read';

export function vocClusterListKey(managedSystemId?: string) {
  return ['voc-clusters', { managedSystemId }] as const;
}

export function useVocClusterList(
  managedSystemId?: string,
): ContentQueryResult<ListVocClustersResponse> {
  return useContentQuery({
    queryKey: vocClusterListKey(managedSystemId),
    queryFn: async ({ signal }) => {
      const path = managedSystemId
        ? '/voc-clusters?' + new URLSearchParams({ managed_system_id: managedSystemId })
        : '/voc-clusters';
      const res = await apiRequest('GET', path, listVocClustersResponseSchema, { signal });
      return res.data;
    },
    staleTime: 30_000,
    // A parse failure is deterministic: retrying it only delays the error.
    retry: (failureCount, error) => !(error instanceof ApiParseError) && failureCount < 1,
  });
}
