import { useCallback, useEffect, useRef, useState } from 'react';
import { clientCorrelationId, type ApiResponse, type GroupedPageResult, type TableQuery, isAnswered } from '@ap/contracts';
import { isTransientReadError, useKeptAnswers } from '@ap/kernel/host';
import type { LocalPageReader, RowsSource } from './useRowsSource';
import type { useTableView } from './useTableView';

type PagedRowsInput<T> = {
  source: RowsSource<T>;
  contextIdentity: string;
  view: Pick<ReturnType<typeof useTableView>, 'page' | 'sorting' | 'effectiveFilters' | 'controlled' | 'change'>;
  pageSize: number;
  /** The row-group column (#556d): part of the request identity, NOT of the Context identity — a group change returns to page 1 but keeps the selection. */
  groupBy: string | null;
  /** The `refreshOn` snapshot or the `rows` counter. It joins the request identity, so a change reloads the current page and keeps selection. */
  dataVersion: number | string;
  /** Opt-in (#2380): answered pages are kept in the Kernel query engine under this key; a kept page is shown without a request or loading state. */
  cacheKey?: string | undefined;
};

type PageRequest<T> = {
  context: string;
  page: number;
  key: string;
  query: TableQuery;
  read?: LocalPageReader<T>;
};

type SettledPage<T> = {
  request: PageRequest<T>;
  response: ApiResponse<GroupedPageResult<T>>;
  fromKeptDuringRender?: true;
};

function pageError(error: unknown, correlationId: string): ApiResponse<never> {
  return {
    outcome: 'error', data: null, assessments: [], trust: null,
    correlationId, message: String(error),
    ...(isTransientReadError(error) ? { recovery: { retryable: true } } : {}),
  };
}

export function pageView<T>(request: PageRequest<T>, settled: SettledPage<T> | null, pageSize: number) {
  // Same Context (page/sort/retry) keeps the last rows visible while loading; a new Context hides them.
  const current = settled?.request.context === request.context ? settled : null;
  const shown = current?.response ?? null;
  const shownPage = current?.request.page ?? request.page;
  const data: GroupedPageResult<T> | null = shown?.outcome === 'ok' ? shown.data : { rows: [], total: shown?.data?.total ?? 0, groups: undefined };
  if (data == null) throw new TypeError('A successful table page requires response data');

  const pageCount = Math.max(1, Math.ceil(data.total / pageSize));
  // 06 §19: a failed lookup (error·timeout·forbidden·too_large) is not a zero — only a successful
  // response (ok, or empty which IS a successful zero) may state a count or offer pages.
  const success = shown !== null && (isAnswered(shown.outcome));
  // #314: a successful page past the end. While the clamped refetch is in flight the status line keeps the
  // loading text; once that response has settled and the clamp was already notified (a consumer may ignore it),
  // it falls back to count + total pages only — never "9/3", never a page number that was not received.
  const outOfRange = success && shownPage >= pageCount;
  return { shown, shownPage, loading: current?.request !== request, data, pageCount, success, outOfRange };
}

/**
 * Resolve a local page during render. Fetch remote pages with their own AbortController.
 * A pending source waits for the caller's rows. While loading, the last settled page stays visible within the same Context.
 */
export function usePagedRows<T>(input: PagedRowsInput<T>) {
  const { contextIdentity, view, pageSize, groupBy, dataVersion, source } = input;
  const { page: effectivePage, sorting: activeSorting, effectiveFilters: columnFilters, controlled, change } = view;
  const local = source.kind === 'local';
  const remote = source.kind === 'remote';
  const readPage = local ? source.read : undefined;
  const [retryCount, setRetry] = useState(0);
  // Stable: the table registers it with the page's OutcomeScope, which re-publishes on every identity change.
  const retry = useCallback(() => setRetry(r => r + 1), []);
  const [settled, setSettled] = useState<SettledPage<T> | null>(null);
  const [localRequest, setLocalRequest] = useState(() => ({ prefix: clientCorrelationId(), sequence: 0 }));

  const { cacheKey } = input;
  // `cacheKey` is part of the request: a new key after a write the table cannot see reads again, keeping the same Context's rows while it loads (#2380).
  const key = JSON.stringify([contextIdentity, effectivePage, activeSorting, retryCount, groupBy, dataVersion, cacheKey ?? null, pageSize]);
  const makeRequest = (): PageRequest<T> => ({
    context: contextIdentity,
    page: effectivePage,
    key,
    ...(readPage ? { read: readPage } : {}),
    query: { page: effectivePage, pageSize, sorting: activeSorting, ...(columnFilters.length > 0 ? { filters: columnFilters } : {}), ...(groupBy ? { groupBy } : {}) },
  });
  // Returning to a previous key starts a new round, even when a render-time clamp brings the key back.
  const [previousRequest, setRequest] = useState(makeRequest);
  const request = previousRequest.key === key && previousRequest.read === readPage ? previousRequest : makeRequest();
  if (request !== previousRequest) setRequest(request);

  const kept = useKeptAnswers();
  const keptKey = ['table', cacheKey, dataVersion, request.key, pageSize];
  type Kept = ApiResponse<GroupedPageResult<T>>;
  let current = settled;
  if (settled !== null && settled.request.context !== request.context) {
    current = null;
    if (!local) setSettled(null);
  }
  if (local && settled?.request !== request) {
    const sequence = localRequest.sequence + 1;
    const correlationId = `${localRequest.prefix}-${sequence}`;
    let response: Kept;
    try {
      response = source.read(request.query, correlationId);
    } catch (error) {
      // A throwing accessor has the same visible error outcome as a rejected remote load.
      response = pageError(error, correlationId);
    }
    current = { request, response };
    setLocalRequest({ ...localRequest, sequence });
    setSettled(current);
  }
  // A page already kept for this exact request appears in the same commit (#2380).
  const needsAnswer = current?.request !== request;
  const cached = remote && cacheKey !== undefined && needsAnswer ? kept.read<Kept>(keptKey) : undefined;
  if (cached) {
    // Keep the exact page displayed now so a subsequent cache miss can retain it during refresh.
    current = { request, response: cached, fromKeptDuringRender: true };
    setSettled(current);
  }
  const { shown, shownPage, loading, data, pageCount, success, outOfRange } = pageView(request, current, pageSize);
  useEffect(() => {
    if (cacheKey !== undefined) kept.drop(['table', cacheKey], ['table', cacheKey, dataVersion]);
  }, [kept, cacheKey, dataVersion]);
  useEffect(() => {
    if (!remote) return;
    // The committed request already accepted this answer, even if the cache entry has since expired.
    if (current?.request === request && current.fromKeptDuringRender) return;
    const hit = cacheKey !== undefined ? kept.read<Kept>(keptKey) : undefined;
    if (hit) {
      // A different table can publish an answer between this render and the load effect.
      if (loading) setSettled({ request, response: hit });
      return;
    }
    const controller = new AbortController();
    const { load } = source;
    load(request.query, controller.signal)
      .then(response => {
        if (controller.signal.aborted) return;
        // Only answered pages are kept: a failure is read again.
        if (cacheKey !== undefined && isAnswered(response.outcome)) kept.keep(keptKey, response);
        setSettled({ request, response });
      })
      .catch(error => {
        // Only the table's own abort cancels (#186, like the Kernel #183): a menu loadPage that rejects with
        // its own DOMException('…','AbortError') (internal timeout) is an error result, never swallowed.
        if (controller.signal.aborted) return;
        setSettled({ request, response: pageError(error, clientCorrelationId()) });
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- The request object owns refetches. Capture this render's loader without subscribing to its reference identity.
  }, [request, remote]);

  if (!controlled && !loading && outOfRange) change({ page: pageCount - 1 }, 'clamp');
  // A replacement local reader belongs to the same clamp episode. Each remote answer can notify.
  const localClamp = useRef<{ key: string; pageCount: number } | null>(null);
  const remoteClamp = useRef<SettledPage<T> | null>(null);
  useEffect(() => {
    if (!local || !controlled || loading || !outOfRange) localClamp.current = null;
    if (!controlled || loading || !outOfRange || current === null) return;
    if (local) {
      const { key } = current.request;
      if (localClamp.current?.key === key && localClamp.current.pageCount === pageCount) return;
      localClamp.current = { key, pageCount };
    } else {
      if (remoteClamp.current === current) return;
      remoteClamp.current = current;
    }
    change({ page: pageCount - 1 }, 'clamp');
  }, [loading, outOfRange, current, pageCount, controlled, change, local]);

  return { retry, shown, shownPage, loading, data, pageCount, success, outOfRange };
}
