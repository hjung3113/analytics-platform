import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { type HomeTodoState, useMessages, PlatformLink, useMenuQuery, usePlatform } from '@ap/kernel';
import { ChevronRight } from 'lucide-react';
import { Button, useRowRemoval } from '@ap/ui';
import { START_MESSAGES, useStartCopy } from './start-text';
import { itemsEndpoint, IMPROVEMENT_ITEMS_MENU_ID, type ListParams } from './endpoints';
import { filtersForView } from './model';
import { myAssignmentsLink } from './links';

const mine: ListParams = { page: 0, pageSize: 1, sorting: [], filters: filtersForView('mine') };
const pending: ListParams = { ...mine, filters: [...filtersForView('mine').filter(f => f.id !== 'status'), { id: 'status', op: 'in', value: ['done'] }] };
const DEFAULT_RATE_LIMIT_SECONDS = 5;

function rateLimitRetryAt(response: unknown, completedAt: number | null): number | undefined {
  const capacity = (response as { capacity?: { reason?: string; retryAfterSeconds?: number } } | null | undefined)?.capacity;
  if (capacity?.reason !== 'rate_limit') return undefined;
  const wait = capacity.retryAfterSeconds ?? DEFAULT_RATE_LIMIT_SECONDS;
  if (!Number.isFinite(wait) || wait <= 0) return 0;
  return (completedAt ?? Date.now()) + wait * 1000;
}

export default function HomeAssignments({ onState }: { onState?: (state: HomeTodoState) => void } = {}) {
  const m = useMessages(START_MESSAGES);
  const c = useStartCopy();
  const { canOpen, linkTo } = usePlatform();
  const allowed = canOpen(IMPROVEMENT_ITEMS_MENU_ID);
  const assigned = useMenuQuery(itemsEndpoint, mine, allowed);
  const done = useMenuQuery(itemsEndpoint, pending, allowed);

  const listRef = useRef<HTMLDivElement>(null);
  const panelFallbackRef = useMemo<RefObject<HTMLElement | null>>(() => ({
    get current() {
      return listRef.current?.closest('[data-home-work-panel]') as HTMLElement | null;
    },
  }), []);
  const removal = useRowRemoval(panelFallbackRef);

  const [tickNow, setTickNow] = useState(() => Date.now());
  const [retryingIds, setRetryingIds] = useState<readonly string[] | null>(null);
  const retryingRef = useRef(false);

  const queries = [
    { id: 'assigned', query: assigned },
    { id: 'done-awaiting-effect-check', query: done },
  ];

  const isReading = (query: typeof assigned) =>
    !query.response || query.status === 'loading' || query.status === 'refreshing' || query.cancel !== undefined;

  const isErrorOutcome = (query: typeof assigned) =>
    query.response !== null && query.response.outcome !== 'ok' && query.response.outcome !== 'empty' && query.response.outcome !== 'forbidden';

  const now = Math.max(tickNow, Date.now());
  const nextRetryAt = queries.reduce<number | undefined>((earliest, { query }) => {
    if (isReading(query) || !isErrorOutcome(query)) return earliest;
    if (query.response?.outcome === 'too_large' || query.response?.recovery?.retryable === false) return earliest;
    const at = rateLimitRetryAt(query.response, query.completedAt);
    if (at === undefined || at <= now) return earliest;
    return earliest === undefined ? at : Math.min(earliest, at);
  }, undefined);

  useEffect(() => {
    if (nextRetryAt === undefined) return;
    const delay = Math.max(0, nextRetryAt - Date.now());
    const timer = window.setTimeout(() => setTickNow(Date.now()), delay);
    return () => window.clearTimeout(timer);
  }, [nextRetryAt]);

  const stillRetrying = retryingIds !== null && queries.some(({ id, query }) => retryingIds.includes(id) && isReading(query));
  useEffect(() => {
    if (retryingIds !== null && !stillRetrying) {
      retryingRef.current = false;
      setRetryingIds(null);
    }
  }, [retryingIds, stillRetrying]);

  const reads = queries.map(({ id, query }) => {
    const response = query.response;
    if (!response || isReading(query)) return { id, state: 'reading' as const };
    if (response.outcome === 'forbidden') return { id, state: 'refused' as const };
    if (response.outcome === 'ok' || response.outcome === 'empty') return { id, state: 'ready' as const };
    const terminal = response.outcome === 'too_large' || response.recovery?.retryable === false;
    const retryAt = rateLimitRetryAt(response, query.completedAt);
    const retryableNow = !terminal && (retryAt === undefined || now >= retryAt);
    return { id, state: 'failed' as const, retryableNow, refetch: query.refetch };
  });

  const count = (query: typeof assigned) => {
    const response = query.response;
    return response?.outcome === 'ok' ? response.data?.total : response?.outcome === 'empty' ? response.data?.total ?? 0 : undefined;
  };
  const total = count(assigned);
  const waiting = count(done);
  const hasRow = (total ?? 0) > 0 || (waiting ?? 0) > 0;
  const refused = allowed && reads.some(read => read.state === 'refused');
  const failed = allowed && reads.some(read => read.state === 'failed');
  const loading = allowed && reads.some(read => read.state === 'reading');
  const retrying = retryingIds !== null;
  const retryTargets = reads.filter((read): read is { id: string; state: 'failed'; retryableNow: true; refetch: () => void } => read.state === 'failed' && read.retryableNow);
  const showRetry = retryTargets.length > 0 || retrying;

  const reported: HomeTodoState = !allowed
    ? 'none'
    : (hasRow || failed || refused || retrying)
      ? 'shown'
      : loading
        ? 'reading'
        : 'empty';

  useLayoutEffect(() => {
    onState?.(reported);
  }, [onState, reported]);

  if (!allowed) return null;

  const onRetry = () => {
    if (retryingRef.current || retryTargets.length === 0) return;
    retryingRef.current = true;
    const ids = retryTargets.map(target => target.id);
    setRetryingIds(ids);
    for (const target of retryTargets) target.refetch();
  };

  return (
    <div ref={listRef}>
      {hasRow && (
        <ul>
          <li key="improvement-assignments" data-list-row>
            <PlatformLink
              ref={removal.control('improvement-assignments')}
              href={myAssignmentsLink(linkTo)}
              className="flex min-h-11 w-full items-center gap-3 px-4 py-2 text-sm hover:bg-surface-row-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
            >
              <span className="min-w-0 flex-1 break-keep wrap-anywhere font-medium text-text-primary">{c.homeTitle}</span>
              <span className="min-w-0 break-keep wrap-anywhere text-right text-xs tabular-nums row-meta">
                {total === 1 ? m('homeAssignmentsOneItem') : total !== undefined && m('homeAssignmentsItems', { total })}
                {total !== undefined && waiting !== undefined && waiting > 0 && ' · '}
                {waiting !== undefined && waiting > 0 && m('homeAssignmentsDoneAwaitingEffectCheck', { waiting })}
              </span>
              <ChevronRight className="size-4 shrink-0 text-text-muted" aria-hidden />
            </PlatformLink>
          </li>
        </ul>
      )}
      {!onState && loading && <p role="status">{c.loading}</p>}
      {refused && <p className="px-4 py-3 text-sm text-text-secondary">{c.homeDenied}</p>}
      {(failed || retrying) && (
        <div role={failed ? 'alert' : undefined} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          {failed && <p className="text-sm text-text-secondary">{c.homeFailed}</p>}
          {showRetry && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              aria-busy={retrying || undefined}
              aria-disabled={retrying || undefined}
              className="aria-disabled:opacity-50"
              onClick={onRetry}
            >
              {c.retry}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
