import type { VocListItem } from '@ap/feature-shared';
import { apiClient } from '../../../lib/api/client';

export interface UseVocListParams {
  view: 'inbox' | 'my' | 'triage';
  managedSystemId?: string;
  tab?: string;
  /**
   * #821 server-side text search. Inbox/my views only; the backend rejects it
   * for view=triage. Goes into the query key and, when present, the query string.
   */
  q?: string;
  filters?: Record<string, string[]>;
  sort?: string;
  cursor?: string;
  limit?: number;
  /**
   * #383: carries the re-triage deep link's target into the triage queue.
   * The queue predicate excludes already-triaged VOCs, so without this the
   * "Triage에서 변경" link lands on a queue that cannot show what it points at.
   * view='triage' only — the backend rejects it on other views.
   */
  pinVocId?: string;
  /**
   * REV-2 #9: when false the query stays in 'pending' status and does not
   * fire its queryFn. Used by TriageRoute to avoid fetching the queue
   * before the capability gate decides.
   */
  enabled?: boolean;
}

export interface VocListPage {
  items: VocListItem[];
  page: { has_more: boolean; cursor?: string };
  out_of_scope_summary?: {
    count: number;
    severity_distribution: Record<string, number>;
  };
}

/**
 * Legacy unparsed GET /vocs transport shared by `useVocListPages` (Inbox/My)
 * and `useTriagePages` (Triage). Keeps the single `apiClient` call.
 */
export async function fetchVocListPage(
  params: Pick<UseVocListParams, 'view'> & {
    [K in 'managedSystemId' | 'tab' | 'q' | 'filters' | 'sort' | 'limit' | 'pinVocId']:
      | UseVocListParams[K]
      | undefined;
  },
  options: { signal: AbortSignal; cursor: string | undefined },
): Promise<VocListPage> {
  const { view, managedSystemId, tab, q, filters, sort, limit, pinVocId } = params;
  const { signal, cursor } = options;
  const qs = new URLSearchParams();
  qs.set('view', view);
  if (managedSystemId) qs.set('managed_system_id', managedSystemId);
  if (tab) qs.set('tab', tab);
  if (q) qs.set('q', q);
  if (filters) {
    for (const [filterKey, values] of Object.entries(filters)) {
      if (values.length > 0) {
        // Filter keys are unified on the URL/UI name (`filter.reporterStatus`,
        // matching the prototype's `reporterStatus`). The backend list
        // endpoint expects the long-form param `filter.reporter_facing_status`,
        // so we translate ONLY at this query-string boundary. Keeping the
        // single UI key everywhere else removes the prior dual-key mismatch
        // (#89) where FILTER_CATEGORIES used a key that never appeared in the URL.
        const param =
          filterKey === 'filter.reporterStatus' ? 'filter.reporter_facing_status' : filterKey;
        qs.set(param, values.join(','));
      }
    }
  }
  if (pinVocId) qs.set('pin_voc_id', pinVocId);
  if (sort) qs.set('sort', sort);
  if (cursor) qs.set('cursor', cursor);
  if (limit !== undefined) qs.set('limit', String(limit));

  const res = await apiClient<VocListPage>('GET', '/vocs?' + qs.toString(), { signal });
  return res.data;
}
