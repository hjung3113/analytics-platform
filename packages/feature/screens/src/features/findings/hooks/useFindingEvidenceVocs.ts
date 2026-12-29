import { apiRequest } from '../../../lib/api/client';
import { fetchEntityLinksByTarget } from '../../../lib/api/entity-links';
import { apiPath, withRequestedId } from '../../../lib/api/path';
import { ApiError, ApiParseError } from '../../../lib/api/types';
import { normalizeVocId } from '../../../lib/cross-system/vocQueryKeys';
import { type VocDetailResult, vocDetailResultSchema } from '../../../lib/cross-system/vocDetailSchema';
import { withdrawOnRefusal } from '../../../lib/query/refused-read';
import { useCheckQueries, useCheckQuery } from '../../../lib/query/use-read';
import type {
  EntityLinkDto,
  ListEntityLinksResponse,
} from '@ap/feature-shared';

const EVIDENCE_LINKS_STALE_TIME_MS = 30 * 1000;

export function evidenceVocLinksFromEntityLinks(
  findingId: string,
  response: ListEntityLinksResponse,
): EntityLinkDto[] {
  return response.items.filter(
    (link) =>
      link.status === 'active' &&
      link.source_type === 'voc' &&
      link.target_type === 'finding' &&
      link.relation_type === 'evidence_of' &&
      // FO ADR-0023 §A: a hidden link's existence stays concealed (no placeholder, no count).
      link.visibility_state !== 'hidden' &&
      (link.visibility_state !== 'allowed' || link.target_id === findingId),
  );
}

function shouldRetryDetailRead(failureCount: number, error: unknown): boolean {
  return (
    !(error instanceof ApiParseError) &&
    !(
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 429
    ) &&
    failureCount < 1
  );
}

export function useFindingEvidenceVocs(findingId: string) {
  const linksQuery = useCheckQuery({
    queryKey: ['entity-links', 'finding', findingId, 'evidence_of'] as const,
    queryFn: ({ signal }) => fetchEntityLinksByTarget('finding', findingId, { signal }),
    select: (response) => evidenceVocLinksFromEntityLinks(findingId, response),
    staleTime: EVIDENCE_LINKS_STALE_TIME_MS,
    behavior: withdrawOnRefusal<ListEntityLinksResponse>(),
    retry: false,
  });
  // Keep observers for the displayed titles, but only a confirmed link can enable a read.
  const links = linksQuery.data ?? [];
  const allowedVocIds = [
    ...new Set(
      links
        .filter(
          (link): link is Extract<EntityLinkDto, { visibility_state: 'allowed' }> =>
            link.visibility_state === 'allowed',
        )
        .map((link) => link.source_id),
    ),
  ];

  // vocEntityLinkProvider.getInternalSummary returns null and entityLinkTargetSummarySchema
  // has no 'voc' variant, so resolve readable VOC display_id + title via GET /vocs/:id.
  const vocQueries = useCheckQueries({
    queries: allowedVocIds.map((vocId) => ({
      // Own key: useVocDetail caches the raw response under ['voc', id].
      queryKey: ['voc', normalizeVocId(vocId), 'evidence-ref'] as const,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const res = await apiRequest(
          'GET',
          apiPath`/vocs/${vocId}`,
          withRequestedId(vocDetailResultSchema, vocId),
          { signal },
        );
        return res.data;
      },
      enabled: linksQuery.isSuccess,
      staleTime: EVIDENCE_LINKS_STALE_TIME_MS,
      behavior: withdrawOnRefusal<VocDetailResult>(),
      retry: shouldRetryDetailRead,
    })),
  });

  return {
    linksQuery,
    vocQueryById: new Map(allowedVocIds.map((vocId, index) => [vocId, vocQueries[index]])),
    rereadQueries: [linksQuery, ...(linksQuery.isSuccess ? vocQueries : [])],
  };
}
