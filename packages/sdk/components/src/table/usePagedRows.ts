import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { clientCorrelationId, serializeGlobal, type ApiResponse, type ColumnFilter, type GroupedPageResult, type PageGroup, type PageSort, type TableQuery, isAnswered } from '@ap/contracts';
import { usePlatform, useQueryContext } from '@ap/kernel';
import { isTransientReadError, useKeptAnswers } from '@ap/kernel/host';
import type { TableLoadPage, TableUrlState } from './PlatformDataTable';
import type { LocalPageReader } from './useRowsSource';

type PagedRowsInput<T> = {
  loadPage: TableLoadPage<T> | undefined;
  readPage: LocalPageReader<T> | undefined;
  filterKey: string;
  urlState: TableUrlState | undefined;
  pageSize: number;
  /** Active column filters (#556b): part of the Context identity, so a change returns to page 1 and clears selection/transfers (ADR-0104). */
  columnFilters: ColumnFilter[];
  /** The row-group column (#556d): part of the request identity, NOT of the Context identity — a group change returns to page 1 but keeps the selection. */
  groupBy: string | null;
  /** The `refreshOn` snapshot or the `rows` counter. It joins the request identity, so a change reloads the current page and keeps selection. */
  dataVersion: number | string;
  /** The table's active sort (`urlState.sorting` when controlled). */
  activeSorting: PageSort[];
  viewport: RefObject<HTMLDivElement | null>;
  /** Opt-in (#2380): answered pages are kept in the Kernel query engine under this key; a kept page is shown without a request or loading state. */
  cacheKey?: string | undefined;
};

type PageResult<T> = {
  identity: string;
  epoch: number;
  response: ApiResponse<GroupedPageResult<T>>;
} & (
  | { source: 'local'; reader: LocalPageReader<T> }
  | { source: 'render-cache' | 'remote' }
);

function pageError(error: unknown, correlationId: string): ApiResponse<never> {
  return {
    outcome: 'error', data: null, assessments: [], trust: null,
    correlationId, message: String(error),
    ...(isTransientReadError(error) ? { recovery: { retryable: true } } : {}),
  };
}

/**
 * Resolve a local page during render. Fetch remote pages with their own AbortController.
 * In both modes a pending read retains the last settled page within the same Context.
 */
export function usePagedRows<T>(input: PagedRowsInput<T>) {
  const { filterKey, urlState, pageSize, activeSorting, viewport, columnFilters, groupBy, dataVersion, loadPage, readPage } = input;
  const { user, revision } = usePlatform();
  const global = useQueryContext();
  const [retryCount, setRetry] = useState(0);
  // Stable: the table registers it with the page's OutcomeScope, which re-publishes on every identity change.
  const retry = useCallback(() => setRetry(r => r + 1), []);
  const [result, setResult] = useState<PageResult<T> | null>(null);
  const [localRequest, setLocalRequest] = useState(() => ({ prefix: clientCorrelationId(), sequence: 0 }));

  // Context identity: global Context narrowed to the applied Condition preset (06 §15) + user + page filters + adapter revision. Selection never survives a Context change (DESIGN Tables).
  const contextIdentity = JSON.stringify([serializeGlobal(global), user.id, filterKey, revision, columnFilters]);
  const [ownPage, setOwnPage] = useState({ contextIdentity, index: 0 });
  const contextChanging = ownPage.contextIdentity !== contextIdentity;
  if (contextChanging) setOwnPage({ contextIdentity, index: 0 });
  const setPage = (index: number) => setOwnPage({ contextIdentity, index });
  const effectivePage = urlState ? (urlState.page ?? 1) - 1 : contextChanging ? 0 : ownPage.index;
  const committedContext = useRef(contextIdentity);
  useLayoutEffect(() => {
    if (committedContext.current === contextIdentity) return;
    committedContext.current = contextIdentity;
    if (viewport.current) viewport.current.scrollTop = 0;
  }, [contextIdentity, viewport]);
  const { cacheKey } = input;
  // `cacheKey` is part of the request: a new key after a write the table cannot see reads again, keeping the same Context's rows while it loads (#2380).
  const requestIdentity = JSON.stringify([contextIdentity, effectivePage, activeSorting, retryCount, groupBy, dataVersion, cacheKey ?? null, pageSize]);
  // A recurring identity starts a new mounted request after an intervening commit.
  const [request, setRequest] = useState({ identity: requestIdentity, epoch: 0 });
  const epoch = request.identity === requestIdentity ? request.epoch : request.epoch + 1;
  if (epoch !== request.epoch) setRequest({ identity: requestIdentity, epoch });
  const query: TableQuery = { page: effectivePage, pageSize, sorting: activeSorting, ...(columnFilters.length > 0 ? { filters: columnFilters } : {}), ...(groupBy ? { groupBy } : {}) };
  const kept = useKeptAnswers();
  const keptKey = (identity: string) => ['table', cacheKey, dataVersion, identity, pageSize];
  type Kept = ApiResponse<GroupedPageResult<T>>;
  let current = result;
  if (result !== null && JSON.parse(result.identity)[0] !== contextIdentity) {
    current = null;
    if (!readPage) setResult(null);
  }
  if (readPage && (result?.identity !== requestIdentity || result.epoch !== epoch || result.source !== 'local' || result.reader !== readPage)) {
    const sequence = localRequest.sequence + 1;
    const correlationId = `${localRequest.prefix}-${sequence}`;
    let response: Kept;
    try {
      response = readPage(query, correlationId);
    } catch (error) {
      // A throwing accessor has the same visible error outcome as a rejected remote load.
      response = pageError(error, correlationId);
    }
    current = { identity: requestIdentity, epoch, response, source: 'local', reader: readPage };
    setLocalRequest({ ...localRequest, sequence });
    setResult(current);
  }
  // A page already kept for this exact request appears in the same commit (#2380).
  const needsAnswer = current?.identity !== requestIdentity || current.epoch !== epoch;
  const cached = cacheKey !== undefined && needsAnswer ? kept.read<Kept>(keptKey(requestIdentity)) : undefined;
  if (cached) {
    // Keep the exact page displayed now so a subsequent cache miss can retain it during refresh.
    current = { identity: requestIdentity, epoch, response: cached, source: 'render-cache' };
    setResult(current);
  }
  const loading = needsAnswer && !cached;
  const remote = loadPage !== undefined;
  useEffect(() => {
    if (cacheKey !== undefined) kept.drop(['table', cacheKey], ['table', cacheKey, dataVersion]);
  }, [kept, cacheKey, dataVersion]);
  useEffect(() => {
    if (!loadPage) return;
    // The committed request already accepted this answer, even if the cache entry has since expired.
    if (!loading && current?.source === 'render-cache') return;
    const hit = cacheKey !== undefined ? kept.read<Kept>(keptKey(requestIdentity)) : undefined;
    if (hit) {
      // A different table can publish an answer between this render and the load effect.
      if (loading) setResult({ identity: requestIdentity, epoch, response: hit, source: 'remote' });
      return;
    }
    const controller = new AbortController();
    loadPage(query, controller.signal)
      .then(response => {
        if (controller.signal.aborted) return;
        // Only answered pages are kept: a failure is read again.
        if (cacheKey !== undefined && isAnswered(response.outcome)) kept.keep(keptKey(requestIdentity), response);
        setResult({ identity: requestIdentity, epoch, response, source: 'remote' });
      })
      .catch(error => {
        // Only the table's own abort cancels (#186, like the Kernel #183): a menu loadPage that rejects with
        // its own DOMException('…','AbortError') (internal timeout) is an error result, never swallowed.
        if (controller.signal.aborted) return;
        setResult({ identity: requestIdentity, epoch, response: pageError(error, clientCorrelationId()), source: 'remote' });
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Request identity and epoch own refetches: a same-render clamp can advance the epoch and return to the committed identity. Capture this render's loader and query without subscribing to their reference identity.
  }, [requestIdentity, epoch, remote]);

  // Same Context (page/sort/retry) keeps the last rows visible while loading; a new Context hides them.
  const shown = current?.response ?? null;
  const shownPage = current
    ? (JSON.parse(current.identity) as [string, number])[1]
    : effectivePage;
  const data = shown?.outcome === 'ok' ? shown.data! : { rows: [] as T[], total: shown?.data?.total ?? 0, groups: undefined as PageGroup[] | undefined };

  const pageCount = Math.max(1, Math.ceil(data.total / pageSize));
  // 06 §19: a failed lookup (error·timeout·forbidden·too_large) is not a zero — only a successful
  // response (ok, or empty which IS a successful zero) may state a count or offer pages.
  const success = shown !== null && (isAnswered(shown.outcome));
  // #314: a successful page past the end. While the clamped refetch is in flight the status line keeps the
  // loading text; once that response has settled and the clamp was already notified (a consumer may ignore it),
  // it falls back to count + total pages only — never "9/3", never a page number that was not received.
  const outOfRange = success && shownPage >= pageCount;
  if (!urlState && !loading && outOfRange) setPage(pageCount - 1);
  // A reader can change when the URL owner rerenders. Its replacement answer belongs to the
  // same local clamp episode, while each remote response can trigger its own clamp.
  const localClamp = useRef<{ identity: string; pageCount: number } | null>(null);
  const remoteClamp = useRef<typeof current>(null);
  useEffect(() => {
    const local = current?.source === 'local';
    if (!local || !urlState || loading || !outOfRange) localClamp.current = null;
    if (!urlState || loading || !outOfRange || current === null) return;
    if (local) {
      if (localClamp.current?.identity === current.identity && localClamp.current.pageCount === pageCount) return;
      localClamp.current = { identity: current.identity, pageCount };
    } else {
      if (remoteClamp.current === current) return;
      remoteClamp.current = current;
    }
    urlState.onChange({ sorting: activeSorting, page: pageCount === 1 ? null : pageCount }, 'clamp');
  }, [loading, outOfRange, current, pageCount, activeSorting, urlState]);

  return { contextIdentity, setPage, retry, effectivePage, shown, shownPage, loading, data, pageCount, success, outOfRange };
}
