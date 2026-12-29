import { apiRequest } from '../../../lib/api/client';
import { fetchEntityLinksByTarget } from '../../../lib/api/entity-links';
import { apiPath, withRequestedId } from '../../../lib/api/path';
import { ApiError, ApiParseError } from '../../../lib/api/types';
import { normalizeVocId } from '../../../lib/cross-system/vocQueryKeys';
import { type VocDetailResult, vocDetailResultSchema } from '../../../lib/cross-system/vocDetailSchema';
import { withdrawOnRefusal } from '../../../lib/query/refused-read';
import { contentView, useCheckQueries, useCheckQuery } from '../../../lib/query/use-read';
import type { RereadQuery } from '../../../components/RereadFailedNotice';
import type {
  EntityLinkDto,
  ListEntityLinksResponse,
  VocDetailEnvelope,
} from '@ap/feature-shared';

const EVIDENCE_LINKS_STALE_TIME_MS = 30 * 1000;

export type LinkedEvidenceVocItem =
  | { kind: 'loading'; linkId: string }
  | { kind: 'restricted'; linkId: string }
  | { kind: 'error'; linkId: string }
  | { kind: 'readable'; linkId: string; vocId: string; displayId: string; title: string };

export interface FindingEvidenceVocsResult {
  status: 'loading' | 'error' | 'loaded';
  items: LinkedEvidenceVocItem[];
  rereadQueries?: RereadQuery[];
}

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

function hasFullVocTitle(voc: VocDetailResult | undefined): voc is VocDetailEnvelope {
  return voc !== undefined && 'title' in voc && 'display_id' in voc;
}

export function useFindingEvidenceVocs(findingId: string): FindingEvidenceVocsResult {
  const linksQuery = useCheckQuery({
    queryKey: ['entity-links', 'finding', findingId, 'evidence_of'] as const,
    queryFn: ({ signal }) => fetchEntityLinksByTarget('finding', findingId, { signal }),
    select: (response) => evidenceVocLinksFromEntityLinks(findingId, response),
    staleTime: EVIDENCE_LINKS_STALE_TIME_MS,
    behavior: withdrawOnRefusal<ListEntityLinksResponse>(),
    retry: false,
  });
  const shownLinks = contentView(linksQuery);

  const links = shownLinks.isSuccess ? (shownLinks.data ?? []) : [];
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
      staleTime: EVIDENCE_LINKS_STALE_TIME_MS,
      behavior: withdrawOnRefusal<VocDetailResult>(),
      retry: shouldRetryDetailRead,
    })),
  });

  const rereadQueries: RereadQuery[] = [linksQuery, ...vocQueries];

  if (shownLinks.isPending) {
    return { status: 'loading', items: [], rereadQueries };
  }

  if (shownLinks.isError) {
    return { status: 'error', items: [], rereadQueries };
  }

  const vocQueryById = new Map(allowedVocIds.map((vocId, index) => [vocId, vocQueries[index]]));
  const items: LinkedEvidenceVocItem[] = links.map((link) => {
    if (link.visibility_state !== 'allowed') {
      return { kind: 'restricted', linkId: link.id };
    }
    const rawVocQuery = vocQueryById.get(link.source_id);
    if (!rawVocQuery) {
      return { kind: 'loading', linkId: link.id };
    }
    const vocQuery = contentView(rawVocQuery);
    if (vocQuery.isPending) {
      return { kind: 'loading', linkId: link.id };
    }
    // A read the server refused stays a placeholder; any other failure (parse, 5xx) is an error.
    if (
      vocQuery.isError &&
      !(vocQuery.error instanceof ApiError && (vocQuery.error.status === 403 || vocQuery.error.status === 404))
    ) {
      return { kind: 'error', linkId: link.id };
    }
    if (!vocQuery.isError && vocQuery.isSuccess && hasFullVocTitle(vocQuery.data)) {
      return {
        kind: 'readable',
        linkId: link.id,
        vocId: link.source_id,
        displayId: vocQuery.data.display_id,
        title: vocQuery.data.title,
      };
    }
    return { kind: 'restricted', linkId: link.id };
  });

  return { status: 'loaded', items, rereadQueries };
}
