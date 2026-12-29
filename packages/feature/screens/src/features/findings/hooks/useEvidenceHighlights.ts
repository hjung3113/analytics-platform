import { apiPath } from '../../../lib/api/path';
import { apiRequest } from '../../../lib/api/client';
import { type ReadResult, useCheckQuery } from '../../../lib/query/use-read';
import {
  type EvidenceHighlightDto,
  listEvidenceHighlightsResponseSchema,
} from '@ap/feature-shared';

export function useEvidenceHighlights(
  findingId: string | null | undefined,
): ReadResult<EvidenceHighlightDto[]> {
  return useCheckQuery({
    queryKey: ['finding', findingId, 'evidence-highlights'] as const,
    queryFn: async ({ signal }) => {
      const res = await apiRequest(
        'GET',
        apiPath`/findings/${findingId as string}/evidence-highlights`,
        listEvidenceHighlightsResponseSchema,
        { signal },
      );
      return res.data.items;
    },
    enabled: Boolean(findingId),
    staleTime: 30_000,
  });
}
