import { PermissionDeniedCard } from '../../../components/PermissionDeniedCard';
import { ScopedListDenialCard } from '../../../components/ScopedListDenialCard';
import { ListStateMessage } from '../../../components/ListStateMessage';
import { rereadFailure, RereadFailedNotice, type RereadFailure } from '../../../components/RereadFailedNotice';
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
import type { EvidenceInventoryItem, ListEvidenceInventoryResponse } from '@ap/feature-shared';
import {
  Button,
  ListShell,
  ListToolbar,
  SearchInput,
  Skeleton,
} from '@ap/ui';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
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
  const [paging, setPaging] = useState(() => ({
    root: search.cursor,
    cursor: search.cursor,
    depth: 1,
    depths: new Map<string | undefined, number>([[search.cursor, 1]]),
  }));
  const [withdrawn, setWithdrawn] = useState(
    new Map<string, { item: EvidenceInventoryItem | 'gone'; updatedAt: number }>(),
  );
  const rows = useRef(new Map<string, HTMLDivElement>());
  const origin = useRef<string | null>(null);
  const pendingCloseFocus = useRef(false);
  const searchRef = useRef<HTMLDivElement>(null);
  const list = useInfiniteQuery({
    queryKey: [
      ...evidenceInventoryQueryKey(), viewer, 'list',
      search.managedSystem, search.source, search.q, paging.root,
    ],
    initialPageParam: paging.root,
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
    gcTime: 0,
    staleTime: 0,
  });
  const loadedPages = list.data?.pages.length ?? 0;
  const pageIndex = list.data?.pageParams.indexOf(search.cursor) ?? -1;
  const nextCursor = list.data?.pages.at(-1)?.page.cursor;
  if (paging.cursor !== search.cursor) {
    const knownDepth = paging.depths.get(search.cursor);
    if (search.cursor === undefined && paging.root === undefined) {
      setPaging({ ...paging, cursor: undefined, depth: 1 });
    } else if (knownDepth !== undefined) {
      setPaging({ ...paging, cursor: search.cursor, depth: knownDepth });
    } else if (pageIndex >= 0) {
      const nextDepths = new Map(paging.depths);
      nextDepths.set(search.cursor, pageIndex + 1);
      setPaging({ ...paging, cursor: search.cursor, depth: pageIndex + 1, depths: nextDepths });
    } else if (nextCursor !== undefined && search.cursor === nextCursor) {
      const nextDepth = loadedPages + 1;
      const nextDepths = new Map(paging.depths);
      nextDepths.set(search.cursor, nextDepth);
      setPaging({ ...paging, cursor: search.cursor, depth: nextDepth, depths: nextDepths });
    } else {
      setPaging({
        root: search.cursor,
        cursor: search.cursor,
        depth: 1,
        depths: new Map([[search.cursor, 1]]),
      });
    }
  }
  const activeDepth = paging.cursor === search.cursor ? paging.depth : (paging.depths.get(search.cursor) ?? (pageIndex >= 0 ? pageIndex + 1 : 1));
  const needsMore = loadedPages > 0 && loadedPages < activeDepth && list.hasNextPage;
  const listFailed = list.isError && (!list.isFetchNextPageError || needsMore);
  const visiblePages = list.data?.pages.slice(0, activeDepth) ?? [];
  const targetCursorRaw = list.data?.pageParams[visiblePages.length - 1];
  const targetCursor = typeof targetCursorRaw === 'string' ? targetCursorRaw : undefined;
  const { fetchNextPage } = list;
  useEffect(() => {
    if (needsMore) {
      // The entry asks for more pages than loaded: continue with the fresh continuation while no read is running or failed.
      if (!list.isFetching && !list.isError) void fetchNextPage({ cancelRefetch: false });
      return;
    }
    // After a re-read names pages by new cursors (or ends sooner), replace the address in place with this position's cursor.
    if (list.isSuccess && !list.isFetching && visiblePages.length > 0 && search.cursor !== targetCursor) {
      const pos = visiblePages.length;
      setPaging((prev) => {
        if (prev.depths.get(targetCursor) === pos) return prev;
        const nextDepths = new Map(prev.depths);
        nextDepths.set(targetCursor, pos);
        return { ...prev, depths: nextDepths };
      });
      write((previous) => ({ ...previous, cursor: targetCursor }), { replace: true });
    }
  }, [needsMore, list.isFetching, list.isError, list.isSuccess, visiblePages.length, search.cursor, targetCursor, fetchNextPage, write]);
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
    queryFn: ({ signal }) => fetchEvidenceDetail(search.selected as string, signal),
    enabled: Boolean(search.selected),
    retry: false,
    gcTime: 0,
    staleTime: 0,
  });
  // Withdrawal outlives selection and page responses, but resets with this keyed
  // session/scope. Only a newer successful detail read may restore available text.
  if (search.selected && !detail.isFetching) {
    const previous = withdrawn.get(search.selected);
    const unreadable =
      denied(detail.error) || (detail.error instanceof ApiError && detail.error.status === 404);
    const updatedAt = detail.isError ? detail.errorUpdatedAt : detail.dataUpdatedAt;
    if (updatedAt > (previous?.updatedAt ?? 0)) {
      const item = unreadable ? 'gone' : detail.isSuccess ? detail.data : undefined;
      if (item === 'gone' || item?.content_state === 'withheld') {
        const entries = new Map(withdrawn);
        entries.set(search.selected, { item, updatedAt });
        setWithdrawn(entries);
      } else if (previous && item?.content_state === 'available') {
        const entries = new Map(withdrawn);
        entries.delete(search.selected);
        setWithdrawn(entries);
      }
    }
  }
  useEffect(() => {
    const error = list.error;
    const fields = error instanceof ApiError ? error.detail?.fields : undefined;
    if (
      list.data === undefined &&
      search.cursor !== undefined &&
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
      write((previous) => ({ ...previous, cursor: undefined }), { replace: true });
    }
  }, [list.error, list.data, write, search.cursor]);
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
    empty: list.isSuccess && list.data.pages.every(page => page.items.length === 0),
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
  const items = blocked ? [] : [
    ...new Map(visiblePages.flatMap(page => page.items.flatMap(item => {
      const replacement = withdrawn.get(item.id)?.item;
      return replacement === 'gone' ? [] : [replacement ?? item];
    })).map(item => [item.id, item])).values(),
  ];
  const retryList = () => {
    if (list.isFetchNextPageError && needsMore) void fetchNextPage();
    else void list.refetch();
  };
  const filtered = Boolean(search.source || search.q);
  function changeFilter(next: Search) {
    write(() => ({ ...next, cursor: undefined }));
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
      <ListShell
        list={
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
                          retryList();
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
            {!blocked && search.cursor && paging.root !== undefined && items.length > 0 && (
              <div className="px-5 py-2">
                <Button
                  variant="subtle"
                  size="sm"
                  spacing="compact"
                  onClick={() => write((previous) => ({ ...previous, cursor: undefined }))}
                >
                  {COPY.startOver}
                </Button>
              </div>
            )}
            {listBlocked ? (
              <ScopedListDenialCard
                {...cardProps}
                category={COPY.title}
                reason={COPY.blocked}
                returnRouteIntent="/integration/evidence"
                capability={capability}
                recoverToMyVocs
              />
            ) : blocked ? (
              <ListDenialFocus container={cardProps.deniedRef}>
                <PermissionDeniedCard
                  layout="card"
                  category="근거"
                  description={archived ? PERMISSION_BLOCKED_REASONS.archivedSystem : COPY.blocked}
                />
              </ListDenialFocus>
            ) : scopedPermission.state === 'checking' || ((list.isPending || list.isFetching) && items.length === 0) ? (
              <Skeleton className="h-32" role="status" aria-label={COPY.loading} />
            ) : scopedPermission.state === 'error' ? (
              <ListStateMessage
                variant="error"
                title={COPY.error}
                action={{ label: COPY.retry, onClick: scopedPermission.retry }}
              />
            ) : listFailed && items.length === 0 ? (
              <ListStateMessage
                variant="error"
                title={COPY.error}
                action={{ label: COPY.retry, onClick: retryList }}
              />
            ) : items.length === 0 ? (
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
            ) : (
              items
                .filter(
                  (item) =>
                    !(
                      item.id === search.selected &&
                      detail.error instanceof ApiError &&
                      detail.error.status === 404
                    ),
                )
                .map((item) => (
                  <EvidenceRow
                    key={item.id}
                    item={item.id === search.selected && safeDetail ? safeDetail : item}
                    loading={
                      !manualRefresh && !safeDetail &&
                      item.id === search.selected &&
                      (detail.isPending || detail.isFetching || detail.isError)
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
                ))
            )}
            {!blocked && items.length > 0 && listFailed && (
              <ListStateMessage
                variant="error"
                title={COPY.moreError}
                action={{ label: COPY.retry, onClick: retryList }}
              />
            )}
            {!blocked && scopedPermission.state !== 'checking' && scopedPermission.state !== 'error'
              && items.length > 0 && !listFailed && lastPage?.has_more && (
              <div className="p-4">
                <Button
                  variant="subtle"
                  size="sm"
                  disabled={list.isFetching}
                  onClick={() => {
                    const nextDepth = visiblePages.length + 1;
                    const nextCursorValue = lastPage?.cursor;
                    setPaging((prev) => {
                      const nextDepths = new Map(prev.depths);
                      nextDepths.set(nextCursorValue, nextDepth);
                      return { ...prev, depths: nextDepths };
                    });
                    write((previous) => ({ ...previous, cursor: nextCursorValue }));
                  }}
                >
                  {COPY.more}
                </Button>
              </div>
            )}
          </>
        }
      />
      {search.selected && !listBlocked
        ? renderDetail(
            buildEvidencePanelParts({
              item: safeDetail,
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
