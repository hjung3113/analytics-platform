import type { ListEntityLinksResponse } from '@ap/feature-shared';
import { queryOptions, skipToken } from '@tanstack/react-query';

import { fetchEntityLinksBySource } from '../../../lib/api/entity-links';
import { withdrawOnRefusal } from '../../../lib/query/refused-read';

// A disabled observer can also set the shared query's options. Both the list
// and drawer use these options and the feature client's refusal-aware retry policy.
export function findingRequestedTaskLinksOptions(findingId: string | null) {
  return queryOptions({
    queryKey: ['entity-links', 'finding', findingId, 'requested_task'] as const,
    queryFn: findingId === null ? skipToken : ({ signal }) =>
      fetchEntityLinksBySource('finding', findingId, { signal }),
    staleTime: 30_000,
    behavior: withdrawOnRefusal<ListEntityLinksResponse>(),
  });
}
