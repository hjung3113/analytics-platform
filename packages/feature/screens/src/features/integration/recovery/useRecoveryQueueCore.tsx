import { fromConfirmed, useQueryReadResult } from '../../../lib/query/use-read';
import { ScopedListDenialCard } from '../../../components/ScopedListDenialCard';
import { useFeatureTime } from '../../../components/FeatureTimestamp';
import { ListLoadMore } from '../../../components/ListLoadMore';
import { RereadFailedNotice } from '../../../components/RereadFailedNotice';
import { listView } from '../../../lib/query/list-view';
import { ListStateMessage } from '../../../components/ListStateMessage';
import { useMeBridge } from '../../../lib/api/me';
import { fetchRecoveryDetail, fetchRecoveryHistory, fetchRecoveryItems } from '../../../lib/api/recovery';
import { ApiError } from '../../../lib/api/types';
import { HOME_QUEUE_COPY } from '../../../lib/copy/home';
import { RECOVERY_COPY as COPY } from '../../../lib/copy/recovery';
import { useDenialFocusReturn } from '../../../lib/cross-system/useDenialFocusReturn';
import { HostLink, useHostHere, useHostSeam } from '../../../lib/host/host-seam';
import type { HostSearch } from '../../../lib/host/search';
import { type RecoverySearch, safeRecoveryReturnTo } from '../../../lib/host/search-fields';
import { useHostSearchWriter } from '../../../lib/host/useHostSearchWriter';
import { RECOVERY_QUERY_KEY, invalidateRecovery } from '../../../lib/query/recovery';
import {
  type DashboardSummary,
  RECOVERY_CATEGORIES,
  type RecoveryCategory,
} from '@ap/feature-shared';
import {
  Button,
  ListToolbar,
  ObjectRow,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
} from '@ap/ui';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { validateIntegrationDashboardSearch } from '../routes/integration-search';
import { RecoveryFreshness } from './RecoveryFreshness';
import { RecoveryPanel, type RenderRecoveryAccess, buildRecoveryPanelParts } from './RecoveryPanel';

/** The recovery queue's URL and location, as a host gives them (router-bound adapter or the host seam). */
/** The keys a write sets; `undefined` clears one. */
export type RecoveryWrite = { [K in keyof RecoverySearch]?: RecoverySearch[K] | undefined };

export interface RecoveryQueueIo {
  search: RecoverySearch;
  write(values: RecoveryWrite, options?: { resetCursor?: boolean; replace?: boolean }): void;
  here: string;
}

/** The router-free queue body: URL reads and writes come through `io`, links through the host seam. */
export function useRecoveryQueueCore(
  view: 'operational' | 'actionable',
  active: boolean,
  renderRequestAccess: RenderRecoveryAccess | undefined,
  io: RecoveryQueueIo,
) {
  const me = useMeBridge();
  const client = useQueryClient();
  const { canLink, hostCarriesReturn } = useHostSeam();
  const time = useFeatureTime();
  const { search, write, here } = io;
  const actor = me.data?.actor.id;
  const workspace = me.data?.workspace_id;
  const enabled = active && actor !== undefined && workspace !== undefined;
  const context = JSON.stringify([
    view,
    search.category,
    search.managedSystem,
    search.presentation,
    search.history,
    actor,
    workspace,
  ]);
  const contextRef = useRef(context);
  const origin = useRef<{ id: string; context: string; node: HTMLElement } | undefined>(undefined);
  const rows = useRef(new Map<string, HTMLElement>());
  const heading = useRef<HTMLHeadingElement>(null);
  const denialCard = useRef<HTMLDivElement>(null);
  const focusFrame = useRef<number | undefined>(undefined);
  const pendingFocus = useRef<(() => void) | undefined>(undefined);
  const cancelFocus = useCallback(() => {
    if (focusFrame.current !== undefined) cancelAnimationFrame(focusFrame.current);
    focusFrame.current = undefined;
    pendingFocus.current = undefined;
  }, []);
  const update = useCallback(
    (values: RecoveryWrite, reset = false) => {
      cancelFocus();
      write(values, { resetCursor: reset });
    },
    [cancelFocus, write],
  );
  useEffect(() => {
    if (contextRef.current !== context) {
      contextRef.current = context;
      origin.current = undefined;
      cancelFocus();
    }
  }, [context, cancelFocus]);
  useEffect(() => cancelFocus, [cancelFocus]);
  useEffect(() => {
    if (search.selected) cancelFocus();
  }, [search.selected, cancelFocus]);
  useEffect(() => {
    if (!active) cancelFocus();
  }, [active, cancelFocus]);
  const common = {
    ...(search.category ? { category: search.category } : {}),
    ...(search.managedSystem ? { managed_system_id: search.managedSystem } : {}),
    limit: 50,
  };
  const list = useInfiniteQuery({
    queryKey: [
      ...RECOVERY_QUERY_KEY,
      'list',
      workspace,
      actor,
      view,
      search.category,
      search.managedSystem,
      search.presentation,
      search.cursor,
    ],
    queryFn: ({ signal, pageParam }) =>
      fetchRecoveryItems(
        {
          ...common,
          view,
          presentation: search.presentation ?? 'visible',
          ...(pageParam ? { cursor: pageParam } : {}),
        },
        signal,
      ),
    initialPageParam: search.cursor,
    getNextPageParam: (page) => (page.page.has_more ? page.page.cursor : undefined),
    enabled: enabled && !search.history,
    retry: false,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });
  const history = useInfiniteQuery({
    queryKey: [
      ...RECOVERY_QUERY_KEY,
      'history',
      workspace,
      actor,
      search.category,
      search.managedSystem,
      search.cursor,
    ],
    queryFn: ({ signal, pageParam }) =>
      fetchRecoveryHistory({ ...common, ...(pageParam ? { cursor: pageParam } : {}) }, signal),
    initialPageParam: search.cursor,
    getNextPageParam: (page) => (page.page.has_more ? page.page.cursor : undefined),
    enabled: enabled && !!search.history,
    retry: false,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });
  const detailKey = [...RECOVERY_QUERY_KEY, 'detail', workspace, actor, search.selected, search.managedSystem];
  const detail = useQuery({
    queryKey: detailKey,
    queryFn: ({ signal }) => fetchRecoveryDetail(search.selected as string, signal),
    enabled: enabled && !!search.selected,
    retry: false,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });
  const detailRead = useQueryReadResult(detail, { queryKey: detailKey });
  const pageSummary = useQuery<DashboardSummary>({
    queryKey: [
      'dashboard-summary',
      search.managedSystem === 'all' ? undefined : search.managedSystem,
    ],
    enabled: false,
  });
  const current = search.history ? history : list;
  const cursorError = current.data === undefined && !current.isFetchNextPageError &&
    current.error instanceof ApiError && current.error.code === 'validation.failed';
  useEffect(() => {
    if (cursorError && search.cursor) write({ cursor: undefined }, { replace: true });
  }, [cursorError, search.cursor, write]);
  const close = useCallback(() => {
    const id = search.selected;
    update({ selected: undefined });
    let frames = 0;
    function focus() {
      const captured = origin.current;
      const row =
        captured && captured.id === id && captured.context === context
          ? captured.node
          : id
            ? rows.current.get(id)
            : undefined;
      const target = row?.isConnected
        ? row
        : heading.current?.isConnected
          ? heading.current
          : denialCard.current;
      if (!target?.isConnected) return;
      if (target.closest('[hidden]')) {
        if (++frames < 10) focusFrame.current = requestAnimationFrame(focus);
        return;
      }
      target.focus();
      focusFrame.current = undefined;
    }
    // Focus after the selection has cleared and the panel unmounted, so nothing restores focus later.
    pendingFocus.current = focus;
  }, [search.selected, context, update]);
  useEffect(() => {
    const run = pendingFocus.current;
    if (search.selected || !run) return;
    pendingFocus.current = undefined;
    focusFrame.current = requestAnimationFrame(run);
  }, [search.selected]);
  const selected = search.selected;
  const first = current.data?.pages[0];
  const denied = current.error instanceof ApiError && current.error.status === 403;
  const items = search.history
    ? history.data?.pages.flatMap((page) =>
        page.items.map((row) => ({
          key: row.id,
          item: row.item,
          episode: `${COPY.occurrence(row.occurrence)} · ${COPY.state[row.resolution.outcome]}`,
          resolution: row.resolution.resolved_at,
        })),
      )
    : list.data?.pages.flatMap((page) =>
        page.items.map((item) => ({
          key: item.recovery_item_id,
          item,
          episode: '',
          resolution: '',
        })),
      );
  const queueView = listView({ reads: [current], rows: items?.length ?? 0, denied });
  const queueRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (active && selected && current.data)
      rows.current.get(selected)?.scrollIntoView({ block: 'nearest' });
  }, [active, selected, current.data]);
  const queueTitle = view === 'actionable' ? COPY.actionable : COPY.title;
  const returnLink =
    hostCarriesReturn !== true &&
    safeRecoveryReturnTo(search.returnTo) &&
    canLink(search.returnTo as string) ? (
      <HostLink to={search.returnTo as string}>{COPY.returnQueue}</HostLink>
    ) : null;
  // A denied list read shows only its card: the card carries the section title and the list
  // controls cannot act on a denied read; the way back stays under the card (#2677).
  const listDenied = denied && !me.isPending;
  useDenialFocusReturn(listDenied, denialCard);
  const controls = (
    <>
      <h2 ref={heading} tabIndex={-1} className="mb-3 text-sm font-semibold">
        {queueTitle}
      </h2>
      <ListToolbar
        tabs={[
          { value: 'visible', label: COPY.visible },
          { value: 'hidden', label: COPY.hidden },
          { value: 'history', label: COPY.history },
        ]}
        activeTab={search.history ? 'history' : (search.presentation ?? 'visible')}
        tabsAriaLabel={COPY.title}
        onTabChange={(tab) =>
          update(
            {
              history: tab === 'history' ? true : undefined,
              presentation: tab === 'hidden' ? 'hidden' : undefined,
            },
            true,
          )
        }
        action={
          <Button variant="subtle" size="sm" onClick={() => void invalidateRecovery(client)}>
            {COPY.refresh}
          </Button>
        }
      />
      <div className="my-3 flex flex-wrap items-center gap-3">
        <Select
          value={search.category ?? 'all'}
          onValueChange={(value) =>
            update({ category: value === 'all' ? undefined : (value as RecoveryCategory) }, true)
          }
        >
          <SelectTrigger aria-label={COPY.category} className="w-64">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="all">{COPY.all}</SelectItem>
              {RECOVERY_CATEGORIES.map((category) => (
                <SelectItem key={category} value={category}>
                  {HOME_QUEUE_COPY[category].title}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        {search.history ? (
          <p className="text-xs text-text-muted">
            {COPY.historyWindow} · {history.data?.pages[0]?.total ?? '—'}건
          </p>
        ) : (
          list.data && (
            <p className="text-xs text-text-muted">
              {COPY.totals(
                list.data.pages[0]?.visible_total ?? 0,
                list.data.pages[0]?.hidden_total ?? 0,
              )}
            </p>
          )
        )}
        {returnLink}
      </div>
      <RecoveryFreshness
        computedAt={first?.computed_at}
        failed={queueView.notice !== null || queueView.body === 'failed'}
        updatedAt={current.dataUpdatedAt}
        pageComputedAt={pageSummary.data?.computed_at}
      />
    </>
  );
  const queue = (
    <section ref={queueRef} tabIndex={-1} className="mt-9" data-testid="recovery-queue">
      {listDenied ? null : controls}
      {me.isPending || (queueView.body === 'waiting' && enabled) ? (
        <Skeleton className="h-24" role="status" aria-label={COPY.loading} />
      ) : listDenied ? (
        // A confirmed denial wins over a failed session refetch; the session retry then joins the way back.
        <ScopedListDenialCard
          category={queueTitle}
          reason={COPY.listDenied}
          returnRouteIntent={here}
          deniedRef={denialCard}
          headingLevel={2}
          recoveryAction={
            me.isError || returnLink ? (
              <div className="flex flex-wrap items-center justify-center gap-3">
                {me.isError ? (
                  <Button variant="subtle" size="sm" onClick={() => void me.refetch()}>
                    {COPY.retryQueue}
                  </Button>
                ) : null}
                {returnLink}
              </div>
            ) : undefined
          }
        />
      ) : me.isError ? (
        <ListStateMessage
          variant="error"
          title={COPY.error}
          action={{ label: COPY.retryQueue, onClick: () => void me.refetch() }}
        />
      ) : null}
      {me.data && !me.isError && queueView.notice && (
        <RereadFailedNotice failure={queueView.notice} detailRef={queueRef} framed />
      )}
      {me.data && !me.isError && queueView.body === 'failed' && (
        <ListStateMessage
          variant="error"
          title={COPY.error}
          action={{ label: COPY.retryQueue, onClick: queueView.retry }}
        />
      )}
      {me.data && !denied && (items?.length ? (
        <>
          <div>
            {items.map((row) => {
              const sourceTitle = row.item.source?.title;
              return (
                <ObjectRow
                  key={row.key}
                  ref={(node) => {
                    if (node) rows.current.set(row.item.recovery_item_id, node);
                    else rows.current.delete(row.item.recovery_item_id);
                  }}
                  {...(row.item.source?.display_id ? { id: row.item.source.display_id } : {})}
                  title={sourceTitle ?? row.item.reason}
                  meta={
                    <span>
                      {sourceTitle !== undefined && (
                        <>
                          <span className="text-text-muted">{row.item.reason}</span>
                          {' · '}
                        </>
                      )}
                      {[
                        row.episode ? '' : row.item.responsible_actor_hint.label,
                        row.resolution ? time.list(row.resolution) : '',
                        !search.history && row.item.presentation.state === 'muted'
                          ? COPY.muted
                          : '',
                        !search.history &&
                        row.item.presentation.state === 'snoozed' &&
                        row.item.presentation.snoozed_until
                          ? COPY.snoozed(time.list(row.item.presentation.snoozed_until))
                          : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                      {row.episode && (
                        <>
                          {' '}
                          · <span>{row.episode}</span>
                        </>
                      )}
                    </span>
                  }
                  selected={selected === row.item.recovery_item_id}
                  onClick={(event) => {
                    origin.current = {
                      id: row.item.recovery_item_id,
                      context,
                      node: event.currentTarget,
                    };
                    update({ selected: row.item.recovery_item_id });
                  }}
                />
              );
            })}
          </div>
          <ListLoadMore
            {...queueView.more}
            onLoadMore={() => void current.fetchNextPage()}
          />
        </>
      ) : queueView.body === 'empty' && !me.isError ? (
        <ListStateMessage
          variant="empty"
          title={
            search.history
              ? COPY.emptyHistory
              : search.presentation === 'hidden'
                ? COPY.emptyHidden
                : COPY.empty
          }
        />
      ) : null)}
    </section>
  );
  const panelProps = {
    ...(renderRequestAccess ? { renderRequestAccess } : {}),
    id: selected as string,
    item: detail.data,
    target: fromConfirmed({ detailRead }, ({ detailRead: item }) => item.recovery_item_id === selected ? item.recovery_item_id : undefined),
    loading: detail.isPending,
    detailError: detail.error,
    sessionError: me.error,
    updatedAt: detail.dataUpdatedAt,
    pageComputedAt: pageSummary.data?.computed_at,
    onClose: close,
    onRetry: () => void (detail.error ? detail.refetch() : me.refetch()),
    returnTo: here,
  };
  const detailPanel =
    active && selected ? (
      <RecoveryPanel key={`${context}:${selected}`} {...panelProps} />
    ) : undefined;
  const detailParts =
    active && selected
      ? buildRecoveryPanelParts({ ...panelProps, itemKey: `${context}:${selected}` })
      : undefined;
  return { queue, detailPanel, detailParts };
}

/** The dashboard screen's search over the host seam: the 연동 schema, with `history` as the core's boolean. */
function validateRecoveryScreenSearch(raw: HostSearch) {
  const parsed = validateIntegrationDashboardSearch(raw);
  return {
    category: parsed.category,
    selected: parsed.selected,
    presentation: parsed.presentation,
    history: parsed.history === true ? 'true' : undefined,
    returnTo: parsed.returnTo,
    cursor: parsed.cursor,
    managedSystem: parsed.managedSystem,
  };
}

/** The queue for a host-seam screen (the bridge-safe dashboard); the router-bound `useRecoveryQueue` stays Home's. */
export function useRecoveryQueueOnSeam(
  view: 'operational' | 'actionable',
  renderRequestAccess?: RenderRecoveryAccess,
) {
  const { search: raw, write: writeSearch } = useHostSearchWriter(
    '/integration',
    validateRecoveryScreenSearch,
  );
  const here = useHostHere();
  const search = useMemo<RecoverySearch>(
    () => ({
      ...(raw.category !== undefined ? { category: raw.category } : {}),
      ...(raw.selected !== undefined ? { selected: raw.selected } : {}),
      ...(raw.presentation !== undefined ? { presentation: raw.presentation } : {}),
      ...(raw.history === 'true' ? { history: true } : {}),
      ...(raw.returnTo !== undefined ? { returnTo: raw.returnTo } : {}),
      ...(raw.cursor !== undefined ? { cursor: raw.cursor } : {}),
      ...(raw.managedSystem !== undefined ? { managedSystem: raw.managedSystem } : {}),
    }),
    [raw],
  );
  const write = useCallback<RecoveryQueueIo['write']>(
    (values, options) => {
      const text: Record<string, string | undefined> = {};
      for (const [key, value] of Object.entries(values)) {
        text[key] =
          key === 'history' ? (value === true ? 'true' : undefined) : (value as string | undefined);
      }
      writeSearch(
        (previous) => ({
          ...previous,
          ...(options?.resetCursor ? { cursor: undefined } : {}),
          ...text,
        }),
        options?.replace === true ? { replace: true } : undefined,
      );
    },
    [writeSearch],
  );
  const io = useMemo(() => ({ search, write, here }), [search, write, here]);
  return useRecoveryQueueCore(view, true, renderRequestAccess, io);
}
