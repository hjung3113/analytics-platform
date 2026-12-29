import { apiPath } from '../../../lib/api/path';
// useVocClusterDetail — react-query wrapper for GET /voc-clusters/:id.
// Returns the full VocClusterDto including the members array.

import { apiRequest } from '../../../lib/api/client';
import { withdrawOnRefusal } from '../../../lib/query/refused-read';
import { useCheckQuery } from '../../../lib/query/use-read';
import { vocClusterDtoSchema } from '@ap/feature-shared';
import type { VocClusterDto } from '@ap/feature-shared';
import type { UseQueryResult } from '@tanstack/react-query';

export function useVocClusterDetail(
  id: string | null | undefined,
  { enabled = true }: { enabled?: boolean } = {},
): UseQueryResult<VocClusterDto> {
  return useCheckQuery({
    queryKey: ['voc-cluster', id] as const,
    queryFn: async ({ signal }) => {
      const res = await apiRequest<VocClusterDto>(
        'GET',
        apiPath`/voc-clusters/${id as string}`,
        vocClusterDtoSchema,
        { signal },
      );
      return res.data;
    },
    enabled: enabled && Boolean(id),
    staleTime: 30_000,
    behavior: withdrawOnRefusal<VocClusterDto>(),
  });
}
