import { ListFrame } from '../../../components/ListFrame';
import { PermissionDeniedCard } from '../../../components/PermissionDeniedCard';
import { ScopedListDenialCard } from '../../../components/ScopedListDenialCard';
import { ListStateMessage } from '../../../components/ListStateMessage';
import { rereadFailure, RereadFailedNotice, type RereadFailure } from '../../../components/RereadFailedNotice';
import { answeredEmpty, listView } from '../../../lib/query/list-view';
import { useMeBridge } from '../../../lib/api/me';
import { ApiError } from '../../../lib/api/types';
import { EVIDENCE_SOURCE_TYPE_LABELS } from '../../../lib/copy/enum-labels';
import { EVIDENCE_COPY as COPY } from '../../../lib/copy/evidence';
import { GLOSSARY } from '../../../lib/copy/glossary';
import { listSystemId, useListDenial, useScopedEmptyListPermission } from '../../../lib/cross-system/useListDenial';
import { useIsArchivedSystem } from '../../../lib/cross-system/useIsArchivedSystem';
import { PERMISSION_BLOCKED_REASONS } from '../../../lib/copy/permission-reasons';
import type { ClosableDetailParts } from '../../../lib/host/detail-parts';
import { useHostSearchWriter } from '../../../lib/host/useHostSearchWriter';
import { withdrawsRecord } from '../../../lib/query/refused-read';
import { nextReadOrder } from '../../../lib/query/read-retention';
import { useCheckQuery, useReadStarts } from '../../../lib/query/use-read';
import type { EvidenceInventoryItem, ListEvidenceInventoryResponse } from '@ap/feature-shared';
import {
  Button,
  ListShell,
  ListToolbar,
  SearchInput,
  Skeleton,
} from '@ap/ui';
import { type QueryClient, type QueryKey, skipToken, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ListDenialFocus } from '../../../components/ListAccessRequestPanel';
import {
  type EvidenceFilters,
  evidenceInventoryQueryKey,
  fetchEvidenceDetail,
  fetchEvidenceInventory,
} from '../api/evidence-inventory';
import { buildEvidencePanelParts } from '../components/EvidencePanel';
import { EvidenceRow } from '../components/EvidenceRow';
import { validateEvidenceSearch } from './integration-search';

type Search = {
  managedSystem?: string | undefined;
  source?: EvidenceFilters['source'] | undefined;
  q?: string | undefined;
  cursor?: string | undefined;
  pagePosition?: string | undefined;
  selected?: string | undefined;
};
function matches(item: EvidenceInventoryItem, search: Search) {
  if (
    search.managedSystem &&
    search.managedSystem !== 'all' &&
    search.managedSystem !== item.primary_managed_system_id
  )
    return false;
  if (search.source && search.source !== item.source_type) return false;
  const labels = [item.finding.title, item.finding.display_id];
  if (item.content_state === 'available') labels.push(item.quote_or_summary ?? '');
  if (item.source_type === 'voc' && item.source)
    labels.push(item.source.title, item.source.display_id);
  if (item.source_type === 'survey_response' && item.source)
    labels.push(item.source.survey_type, item.source.survey_display_id, item.source.question_label);
  return labels.some((label) =>
    label.toLowerCase().includes((search.q ?? '').trim().toLowerCase()),
  );
}
function denied(error: unknown) {
  return error instanceof ApiError && error.status === 403;
}

/** A withheld item as its own read gave it, or where that read's 403 or 404 stands in the order of reads (`nextReadOrder`). */
type Withdrawn = Record<string, EvidenceInventoryItem | number | undefined>;
/**
 * What the own read of an item last said, where that took its text away. A kept list and its later answers, under any filter, can still hold
 * the old text, so this lives beside them in the cache, outlives the screen, and only the item's own read takes it back (#5016). An item
 * that is gone has no row until the list, read again from its start after that, names it on any page: then it has one without its text, so that it can be opened.
 */
function noteOwnAnswer(client: QueryClient, withdrawnKey: QueryKey, id: string, answer: EvidenceInventoryItem | number): void {
  const withdrawn = typeof answer === 'number' || answer.content_state === 'withheld' ? answer : undefined;
  client.setQueryData<Withdrawn>(withdrawnKey, (known) => known || withdrawn ? { ...known, [id]: withdrawn } : undefined);
}

export type EvidenceScreenProps = {
  /** The hosted menu's capability for scoped list reads. */
  capability?: string;
  /** Places the panel parts: the host frames them (standalone detail slot, bridge drawer) and the screen renders the result in place. */
  renderDetail: (parts: ClosableDetailParts) => ReactNode;
};

export function EvidenceScreen({ capability = 'finding.read', renderDetail }: EvidenceScreenProps) {
  const { search, write } = useHostSearchWriter('/integration/evidence', validateEvidenceSearch);
  const me = useMeBridge();
  const context = JSON.stringify([search.managedSystem, search.source, search.q]);
  if (!me.data || withdrawsRecord(me.error))
    return (
      <ListShell
        list={
          me.isError ? (
            <PermissionDeniedCard layout="card" category="근거" description={COPY.blocked} />
          ) : (
            <Skeleton className="h-32" role="status" aria-label={COPY.loading} />
          )
        }
      />
    );
  const viewer = `${me.data.workspace_id}:${me.data.actor.id}:${me.data.actor.role_level}`;
  return (
    <EvidenceSession
      key={`${viewer}:${context}`}
      search={search}
      write={write}
      viewer={viewer}
      sessionFailure={rereadFailure(me)}
      capability={capability}
      renderDetail={renderDetail}
    />
  );
}

function EvidenceSession({
  search,
  write,
  viewer,
  sessionFailure,
  capability,
  renderDetail,
}: {
  search: Search;
  write: (update: (previous: Search) => Search, options?: { replace?: boolean }) => void;
  viewer: string;
  sessionFailure: RereadFailure | null;
  capability: string;
  renderDetail: EvidenceScreenProps['renderDetail'];
}) {
  const [draft, setDraft] = useState(search.q ?? '');
  const [manualRefresh, setManualRefresh] = useState(false);
  // The host stores pagePosition on the entry as "depth:root cursor". A bare cursor opens a new chain.
  const position = search.pagePosition;
  const separator = position?.indexOf(':') ?? 0;
  const root = position === undefined ? search.cursor : position.slice(separator + 1) || undefined;
  const activeDepth = position === undefined ? 1 : Number(position.slice(0, separator));
  const queryClient = useQueryClient();
  const withdrawnKey = [...evidenceInventoryQueryKey(), viewer, 'withdrawn'];
  const { shown: withdrawn } = useCheckQuery<Withdrawn>({ queryKey: withdrawnKey, queryFn: skipToken, gcTime: Infinity });
  const readStartOf = useReadStarts(withdrawn !== undefined);
  const rows = useRef(new Map<string, HTMLDivElement>());
  const origin = useRef<string | null>(null);
  const pendingCloseFocus = useRef(false);
  const searchRef = useRef<HTMLDivElement>(null);
  const listKey = [...evidenceInventoryQueryKey(), viewer, 'list', search.managedSystem, search.source, search.q, root];
  const list = useInfiniteQuery({
    queryKey: listKey,
    initialPageParam: root,
    getNextPageParam: (page: ListEvidenceInventoryResponse) => page.page.has_more ? page.page.cursor : undefined,
    queryFn: ({ pageParam, signal }): Promise<ListEvidenceInventoryResponse> =>
      fetchEvidenceInventory(
        {
          ...(search.managedSystem ? { managedSystem: search.managedSystem } : {}),
          ...(search.source ? { source: search.source } : {}),
          ...(search.q ? { q: search.q } : {}),
          ...(pageParam !== undefined ? { cursor: pageParam } : {}),
        },
        signal,
      ),
    retry: false,
    staleTime: 0,
  });
  const loadedPages = list.data?.pages.length ?? 0;
  const needsMore = loadedPages > 0 && loadedPages < activeDepth && list.hasNextPage;
  const visiblePages = list.data?.pages.slice(0, activeDepth) ?? [];
  const targetCursorRaw = list.data?.pageParams[visiblePages.length - 1];
  const targetCursor = typeof targetCursorRaw === 'string' ? targetCursorRaw : undefined;
  const { fetchNextPage } = list;
  useEffect(() => {
    if (needsMore) {
      // The entry asks for more pages than loaded: continue with the fresh continuation while no read is running or failed.
      if (!list.isFetching && list.error === null) void fetchNextPage({ cancelRefetch: false });
      return;
    }
    // After a re-read names pages by new cursors (or ends sooner), replace the address in place with this position's cursor.
    if (list.isSuccess && !list.isFetching && visiblePages.length > 0 && search.cursor !== targetCursor) {
      write(() => ({ ...search, cursor: targetCursor }), { replace: true });
    }
  }, [needsMore, list.isFetching, list.error, list.isSuccess, visiblePages.length, search, targetCursor, fetchNextPage, write]);
  const detail = useQuery({
    queryKey: [
      ...evidenceInventoryQueryKey(),
      viewer,
      'detail',
      search.managedSystem,
      search.source,
      search.q,
      search.selected,
    ],
    queryFn: async ({ signal }) => {
      const id = search.selected as string;
      try {
        const item = await fetchEvidenceDetail(id, signal);
        if (!signal.aborted) noteOwnAnswer(queryClient, withdrawnKey, id, item);
        return item;
      } catch (error) {
        if (!signal.aborted && error instanceof ApiError && [403, 404].includes(error.status)) noteOwnAnswer(queryClient, withdrawnKey, id, nextReadOrder());
        throw error;
      }
    },
    enabled: Boolean(search.selected),
    retry: false,
    gcTime: 0,
    staleTime: 0,
  });
  useEffect(() => {
    const error = list.error;
    const fields = error instanceof ApiError ? error.detail?.fields : undefined;
    if (
      list.data === undefined &&
      root !== undefined &&
      error instanceof ApiError &&
      error.status === 422 &&
      Array.isArray(fields) &&
      fields.some(
        (field) =>
          field?.code === 'invalid_cursor' &&
          Array.isArray(field.path) &&
          field.path.length === 1 &&
          field.path[0] === 'cursor',
      )
    ) {
      write(() => ({ ...search, cursor: undefined, pagePosition: undefined }), { replace: true });
    }
  }, [list.error, list.data, write, root, search]);
  useEffect(() => {
    if (manualRefresh && !list.isPending && !list.isFetching && !detail.isFetching)
      setManualRefresh(false);
  }, [manualRefresh, list.isPending, list.isFetching, detail.isFetching]);
  const closeSelection = useCallback(() => {
    write((previous) => ({ ...previous, selected: undefined }), { replace: true });
  }, [write]);
  const scopedPermission = useScopedEmptyListPermission({
    capability,
    managedSystemId: listSystemId(search.managedSystem),
    emptyLists: [answeredEmpty([list], list.data?.pages.flatMap(page => page.items).length ?? 0) && listKey],
    recheckPolicy: 'hold-request',
  });
  const { denied: listBlocked, cardProps, keptSystemId } = useListDenial({
    error: list.error,
    scopedPermission,
    managedSystemId: search.managedSystem,
    drawer: { selectedId: search.selected ?? null, close: closeSelection },
  });
  const blocked = listBlocked || denied(detail.error);
  // The list card checks the archive itself; only a selected-detail denial is left to name it here.
  const archived = useIsArchivedSystem(blocked && !listBlocked ? keptSystemId : undefined);
  useEffect(() => {
    if (!blocked) return;
    setDraft('');
    rows.current.clear();
    origin.current = null;
  }, [blocked]);
  const lastPage = visiblePages.at(-1)?.page;
  // A further page does not read the earlier ones again, so the start of the chain counts: every page drawn is at least as new.
  const listStart = readStartOf({ queryKey: listKey, data: list.data });
  const items = blocked ? [] : [
    ...new Map(visiblePages.flatMap(page => page.items.flatMap(item => {
      const answer = withdrawn?.[item.id] ?? item;
      if (typeof answer !== 'number') return [answer];
      return listStart > answer ? [{ ...item, content_state: 'withheld' as const }] : [];
    })).map(item => [item.id, item])).values(),
  ];
  const view = listView({ reads: [list], rows: items.length, gate: scopedPermission, denied: blocked });
  // The address asks for a page that did not come.
  const addressedPageFailed = view.body === 'rows' && view.more.failed && needsMore;
  const filtered = Boolean(search.source || search.q);
  function changeFilter(next: Search) {
    write(() => ({ ...next, cursor: undefined, pagePosition: undefined }));
  }
  const close = useCallback(() => {
    pendingCloseFocus.current = true;
    closeSelection();
  }, [closeSelection]);
  // The host applies the URL after `write` returns (seam navigate is not awaited): focus once `selected` is gone.
  useLayoutEffect(() => {
    if (search.selected || !pendingCloseFocus.current) return;
    pendingCloseFocus.current = false;
    const row = origin.current ? rows.current.get(origin.current) : undefined;
    (row ?? searchRef.current?.querySelector<HTMLInputElement>('input'))?.focus();
    origin.current = null;
  }, [search.selected]);
  const safeDetail = !blocked ? detail.data : undefined;
  return (
    <>
      <ListFrame
        view={view}
        head={
          <>
            {/* A denied list read shows only its card; a denied selected detail keeps the list controls (#2677). */}
            {listBlocked ? null : (
              <>
                <ListToolbar
                  title={COPY.title}
                  tabs={[
                    { value: 'all', label: GLOSSARY.all, disabled: blocked },
                    ...Object.entries(EVIDENCE_SOURCE_TYPE_LABELS).map(([value, label]) => ({
                      value,
                      label,
                      disabled: blocked,
                    })),
                  ]}
                  tabsAriaLabel={COPY.sourceTabs}
                  activeTab={search.source ?? 'all'}
                  onTabChange={(value) =>
                    changeFilter({
                      ...search,
                      source: value === 'all' ? undefined : (value as Search['source']),
                    })
                  }
                  action={
                    <fieldset disabled={blocked} className="flex items-center gap-2">
                      <div ref={searchRef} tabIndex={-1}>
                        <SearchInput
                          placeholder={COPY.search}
                          value={draft}
                          onValueChange={setDraft}
                          onCommit={() => {
                            if (blocked) return;
                            const q = draft.trim().slice(0, 200);
                            if (q !== (search.q ?? '')) changeFilter({ ...search, q: q || undefined });
                          }}
                        />
                      </div>
                      <Button
                        variant="subtle"
                        size="sm"
                        spacing="compact"
                        disabled={manualRefresh}
                        onClick={() => {
                          setManualRefresh(true);
                          if (addressedPageFailed) void fetchNextPage();
                          else void list.refetch();
                          if (search.selected) void detail.refetch();
                        }}
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        {GLOSSARY.refresh}
                      </Button>
                    </fieldset>
                  }
                />
                {sessionFailure && (
                  <RereadFailedNotice failure={sessionFailure} detailRef={searchRef} framed />
                )}
                <p className="border-b border-border-subtle px-5 py-3 text-xs text-text-muted">
                  {COPY.description}
                </p>
              </>
            )}
            {!blocked && search.cursor && root !== undefined && items.length > 0 && (
              <div className="px-5 py-2">
                <Button
                  variant="subtle"
                  size="sm"
                  spacing="compact"
                  onClick={() => write((previous) => ({ ...previous, cursor: undefined, pagePosition: undefined }))}
                >
                  {COPY.startOver}
                </Button>
              </div>
            )}
          </>
        }
        waiting={<Skeleton className="h-32" role="status" aria-label={COPY.loading} />}
        refused={
          listBlocked ? (
            <ScopedListDenialCard
              {...cardProps}
              category={COPY.title}
              reason={COPY.blocked}
              returnRouteIntent="/integration/evidence"
              capability={capability}
              recoverToMyVocs
            />
          ) : (
            <ListDenialFocus container={cardProps.deniedRef}>
              <PermissionDeniedCard
                layout="card"
                category="근거"
                description={archived ? PERMISSION_BLOCKED_REASONS.archivedSystem : COPY.blocked}
              />
            </ListDenialFocus>
          )
        }
        failed={
          <ListStateMessage
            variant="error"
            title={COPY.error}
            action={{ label: COPY.retry, onClick: view.retry }}
          />
        }
        empty={
          filtered && search.source && search.q ? (
            <ListStateMessage
              variant="filtered"
              title={COPY.filteredEmpty}
              actionContent={
                <div className="flex items-center justify-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => changeFilter({ ...search, source: undefined })}
                  >
                    {COPY.searchAll}
                  </Button>
                  <Button
                    type="button"
                    variant="subtle"
                    size="sm"
                    onClick={() =>
                      changeFilter({
                        managedSystem: search.managedSystem,
                        selected: search.selected,
                      })
                    }
                  >
                    {COPY.clear}
                  </Button>
                </div>
              }
            />
          ) : (
            <ListStateMessage
              variant={filtered ? 'filtered' : 'empty'}
              title={filtered ? COPY.filteredEmpty : COPY.empty}
              {...(filtered
                ? {
                    action: {
                      label: COPY.clear,
                      onClick: () =>
                        changeFilter({
                          managedSystem: search.managedSystem,
                          selected: search.selected,
                        }),
                    },
                  }
                : {})}
            />
          )
        }
        more={{
          label: COPY.more,
          hasMore: view.body === 'rows' && lastPage?.has_more === true,
          loadingMore: false,
          failed: addressedPageFailed,
          unavailable: list.isFetching || view.more.unavailable,
          error: <ListStateMessage variant="error" title={COPY.moreError} />,
          onLoadMore: () => {
            if (addressedPageFailed) {
              void fetchNextPage();
              return;
            }
            if (!lastPage?.has_more) return;
            write((previous) => ({
              ...previous,
              cursor: lastPage.cursor,
              pagePosition: `${visiblePages.length + 1}:${root ?? ''}`,
            }));
            // A page that failed before Back left its error on the list. This press owns a fresh attempt.
            if (loadedPages === visiblePages.length && view.more.failed) void fetchNextPage({ cancelRefetch: false });
          },
        }}
      >
        {items.map((item) => (
            <EvidenceRow
              key={item.id}
              item={item.id === search.selected && safeDetail ? safeDetail : item}
              loading={
                !manualRefresh && !safeDetail &&
                item.id === search.selected &&
                (detail.isPending || detail.isFetching || (detail.isError && item.content_state === 'available'))
              }
              rowRef={(node) => {
                if (node) rows.current.set(item.id, node);
                else rows.current.delete(item.id);
              }}
              selected={search.selected === item.id}
              onSelect={() => {
                origin.current = item.id;
                write((previous) => ({ ...previous, selected: item.id }));
              }}
            />
        ))}
      </ListFrame>
      {search.selected && !listBlocked
        ? renderDetail(
            buildEvidencePanelParts({
              item: safeDetail,
              read: detail,
              loading: !blocked && !safeDetail && (detail.isPending || detail.isFetching),
              error: blocked ? (list.error ?? detail.error) : detail.error,
              mismatch: Boolean(safeDetail && !matches(safeDetail, search)),
              onClose: close,
              onRetry: () => void detail.refetch(),
            }),
          )
        : null}
    </>
  );
}
