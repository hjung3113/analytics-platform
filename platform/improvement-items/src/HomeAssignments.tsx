import { useLayoutEffect } from 'react';
import { type HomeTodoState, useI18n, useMessages, PlatformLink, useMenuQuery, usePlatform } from '@ap/kernel';
import { ChevronRight } from 'lucide-react';
import { Button, formatRetryAfterSeconds, rateLimitedMessage, useActionBatch } from '@ap/ui';
import { START_COPY, START_MESSAGES } from './start-text';
import { itemsEndpoint, IMPROVEMENT_ITEMS_MENU_ID, type ListParams } from './endpoints';
import { filtersForView } from './model';
import { myAssignmentsLink } from './links';

const mine: ListParams = { page: 0, pageSize: 1, sorting: [], filters: filtersForView('mine') };
const pending: ListParams = { ...mine, filters: [...filtersForView('mine').filter(f => f.id !== 'status'), { id: 'status', op: 'in', value: ['done'] }] };

export default function HomeAssignments({ onState }: { onState?: (state: HomeTodoState) => void } = {}) {
  const m = useMessages(START_MESSAGES);
  const { lang } = useI18n();
  const c = START_COPY[lang];
  const { canOpen, linkTo } = usePlatform();
  const allowed = canOpen(IMPROVEMENT_ITEMS_MENU_ID);
  const assigned = useMenuQuery(itemsEndpoint, mine, allowed);
  const done = useMenuQuery(itemsEndpoint, pending, allowed);

  const queries = [assigned, done];
  const isReading = (q: typeof assigned) =>
    !q.response || q.status === 'loading' || q.status === 'refreshing' || q.cancel !== undefined;
  const isError = (q: typeof assigned) =>
    q.response !== null && q.response.outcome !== 'ok' && q.response.outcome !== 'empty' && q.response.outcome !== 'forbidden';
  const count = (q: typeof assigned) =>
    q.response?.outcome === 'ok' ? q.response.data?.total : q.response?.outcome === 'empty' ? q.response.data?.total ?? 0 : undefined;

  const total = count(assigned);
  const waiting = count(done);
  const hasRow = (total ?? 0) > 0 || (waiting ?? 0) > 0;
  const refused = allowed && queries.some(q => q.response?.outcome === 'forbidden');
  const failures = allowed ? queries.filter(isError) : [];
  const messages = new Set(failures.map(({ response }) => {
    const capacity = response?.capacity;
    return capacity?.reason === 'rate_limit'
      ? rateLimitedMessage(formatRetryAfterSeconds(capacity.retryAfterSeconds, lang), lang)
      : c.homeFailed;
  }));
  const loading = allowed && queries.some(isReading);
  const retryReads = failures
    .filter(q => q.response?.outcome !== 'too_large' && q.response?.recovery?.retryable !== false)
    .map(q => q.refetchAndWait);
  const retry = useActionBatch(retryReads);
  const showRetry = retryReads.length > 0 || retry.running;
  const state: HomeTodoState = !allowed ? 'none' : (hasRow || failures.length > 0 || refused || showRetry) ? 'shown' : loading ? 'reading' : 'empty';

  useLayoutEffect(() => { onState?.(state); }, [onState, state]);

  // An empty element would leave its divider in Home's list.
  if (!allowed || (onState && state !== 'shown')) return null;

  return (
    <div>
      {hasRow && (
        <ul>
          <li key="improvement-assignments" data-list-row>
            <PlatformLink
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
      {(failures.length > 0 || showRetry) && (
        <div role={failures.length > 0 ? 'alert' : undefined} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <div className="space-y-1 text-sm text-text-secondary">
            {[...messages].map(message => <p key={message}>{message}</p>)}
          </div>
          {showRetry && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="aria-disabled:opacity-50"
              {...retry.buttonProps}
            >
              {c.retry}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
