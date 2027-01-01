import { type HomeTodoSlot, useMessages, PlatformLink, useMenuQuery, usePlatform } from '@ap/kernel';
import type { ComponentProps } from 'react';
import { ChevronRight } from 'lucide-react';
import { START_MESSAGES, useStartCopy } from './start-text';
import { Button } from '@ap/ui';
import { itemsEndpoint, IMPROVEMENT_ITEMS_MENU_ID, type ListParams } from './endpoints';
import { filtersForView } from './model';
import { myAssignmentsLink } from './links';

const mine: ListParams = { page: 0, pageSize: 1, sorting: [], filters: filtersForView('mine') };
const pending: ListParams = { ...mine, filters: [...filtersForView('mine').filter(f => f.id !== 'status'), { id: 'status', op: 'in', value: ['done'] }] };

export default function HomeAssignments({ render }: ComponentProps<HomeTodoSlot['Todo']>) {
  const m = useMessages(START_MESSAGES);
  const c = useStartCopy();
  const { canOpen, linkTo } = usePlatform();
  const allowed = canOpen(IMPROVEMENT_ITEMS_MENU_ID);
  const assigned = useMenuQuery(itemsEndpoint, mine, allowed);
  const done = useMenuQuery(itemsEndpoint, pending, allowed);
  if (!allowed) return render?.([]) ?? null;

  const queries = [assigned, done];
  const refused = queries.some(q => q.response?.outcome === 'forbidden');
  const failed = queries.filter(q => q.response && !['ok', 'empty', 'forbidden'].includes(q.response.outcome));
  const loading = queries.some(q => !q.response || q.status === 'loading');
  const rereading = queries.some(q => q.status === 'refreshing');
  const retrying = failed.some(q => q.status === 'loading' || q.status === 'refreshing');
  const count = (query: typeof assigned) => {
    const response = query.response;
    return response?.outcome === 'ok' ? response.data?.total : response?.outcome === 'empty' ? response.data?.total ?? 0 : undefined;
  };
  const total = count(assigned);
  const waiting = count(done);
  const retry = () => {
    failed.filter(q => q.status !== 'loading' && q.status !== 'refreshing').forEach(q => q.refetch());
  };
  const rows = (total ?? 0) > 0 || (waiting ?? 0) > 0 ? [
    <li key="improvement-assignments" data-list-row>
      <PlatformLink href={myAssignmentsLink(linkTo)}
        className="flex min-h-11 w-full items-center gap-3 px-4 py-2 text-sm hover:bg-surface-row-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring">
        <span className="min-w-0 flex-1 break-keep wrap-anywhere font-medium text-text-primary">{c.homeTitle}</span>
        <span className="min-w-0 break-keep wrap-anywhere text-right text-xs tabular-nums row-meta">
          {total === 1 ? m('homeAssignmentsOneItem') : total !== undefined && m('homeAssignmentsItems', { total })}
          {total !== undefined && waiting !== undefined && waiting > 0 && ' · '}
          {waiting !== undefined && waiting > 0 && m('homeAssignmentsDoneAwaitingEffectCheck', { waiting })}
        </span>
        <ChevronRight className="size-4 shrink-0 text-text-muted" aria-hidden />
      </PlatformLink>
    </li>,
  ] : [];

  const state = refused ? 'refused' : failed.length > 0 ? 'failed' : loading ? 'loading' : rereading ? 'rereading' : 'ready';
  if (render) {
    return render([{
      id: 'improvement-assignments',
      rows: refused ? [] : rows,
      state,
      ...(failed.length > 0 ? { messages: [c.homeFailed], retry, retrying } : {}),
    }]);
  }
  return <>
    {rows.length > 0 && <ul>{rows}</ul>}
    {(loading || rereading) && <p role="status">{c.loading}</p>}
    {refused && <p>{c.homeDenied}</p>}
    {failed.length > 0 && <div role="alert">
      <p>{c.homeFailed}</p>
      <Button type="button" variant="secondary" size="sm"
        aria-busy={retrying || undefined}
        aria-disabled={retrying || undefined}
        className="aria-disabled:opacity-50"
        onClick={() => { if (!retrying) retry(); }}>{c.retry}</Button>
    </div>}
  </>;
}
