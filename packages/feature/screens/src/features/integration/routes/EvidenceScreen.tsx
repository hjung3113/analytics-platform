import { PermissionDeniedCard } from '../../../components/PermissionDeniedCard';
import { ScopedListDenialCard } from '../../../components/ScopedListDenialCard';
import { ListStateMessage } from '../../../components/ListStateMessage';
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
import type { EvidenceInventoryItem, ListEvidenceInventoryResponse } from '@ap/feature-shared';
import {
  Button,
  ListShell,
  ListToolbar,
  SearchInput,
  Skeleton,
} from '@ap/ui';
import { useQuery } from '@tanstack/react-query';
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
  const restoreSearchFocusRef = useRef(false);
  const context = JSON.stringify([search.managedSystem, search.source, search.q]);
  if (!me.isSuccess || me.isError)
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
  const viewer = `${me.data.workspace_id}:${me.data.actor.id}:${me.data.actor.role_level}:${me.dataUpdatedAt}`;
  return (
    <EvidenceSession
      key={`${viewer}:${context}`}
      search={search}
      write={write}
      viewer={viewer}
      capability={capability}
      renderDetail={renderDetail}
      restoreSearchFocusRef={restoreSearchFocusRef}
    />
  );
}

function EvidenceSession({
  search,
  write,
  viewer,
  capability,
  renderDetail,
  restoreSearchFocusRef,
}: {
  search: Search;
  write: (update: (previous: Search) => Search, options?: { replace?: boolean }) => void;
  viewer: string;
  capability: string;
  renderDetail: EvidenceScreenProps['renderDetail'];
  restoreSearchFocusRef: React.MutableRefObject<boolean>;
}) {
  const [draft, setDraft] = useState(search.q ?? '');
  const [refresh, setRefresh] = useState(0);
  const [manualRefresh, setManualRefresh] = useState(false);
  const [pages, setPages] = useState<{
    refresh: number;
    root: string;
    entries: Map<
      string,
      { response: ListEvidenceInventoryResponse; items: EvidenceInventoryItem[] }
    >;
  }>({ refresh, root: search.cursor ?? '', entries: new Map() });
  const [withdrawn, setWithdrawn] = useState(
    new Map<string, { item: EvidenceInventoryItem | 'gone'; updatedAt: number }>(),
  );
  const rows = useRef(new Map<string, HTMLDivElement>());
  const origin = useRef<string | null>(null);
  const pendingCloseFocus = useRef(false);
  const searchRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!restoreSearchFocusRef.current) return;
    restoreSearchFocusRef.current = false;
    searchRef.current?.querySelector<HTMLElement>('input')?.focus({ preventScroll: true });
  }, [restoreSearchFocusRef]);
  const list = useQuery({
    queryKey: [
      ...evidenceInventoryQueryKey(),
      viewer,
      refresh,
      'list',
      search.managedSystem,
      search.source,
      search.q,
      search.cursor,
    ],
    queryFn: ({ signal }) =>
      fetchEvidenceInventory(
        {
          ...(search.managedSystem ? { managedSystem: search.managedSystem } : {}),
          ...(search.source ? { source: search.source } : {}),
          ...(search.q ? { q: search.q } : {}),
          ...(search.cursor !== undefined ? { cursor: search.cursor } : {}),
        },
        signal,
      ),
    retry: false,
    gcTime: 0,
    staleTime: 0,
  });
  const detail = useQuery({
    queryKey: [
      ...evidenceInventoryQueryKey(),
      viewer,
      refresh,
      'detail',
      search.managedSystem,
      search.source,
      search.q,
      search.cursor,
      search.selected,
    ],
    queryFn: ({ signal }) => fetchEvidenceDetail(search.selected as string, signal),
    enabled: Boolean(search.selected),
    retry: false,
    gcTime: 0,
    staleTime: 0,
  });
  const [wasFetching, setWasFetching] = useState(false);
  if (wasFetching !== list.isFetching) {
    setWasFetching(list.isFetching);
    if (list.isFetching && list.data && !manualRefresh)
      setPages({ refresh, root: search.cursor ?? '', entries: new Map() });
  }
  const pageKey = search.cursor ?? '';
  // Keep successful earlier pages for a load-more retry. No previous session/scope
  // state survives the keyed session, and failed reauthorization hides all content.
  if (pages.refresh !== refresh && !manualRefresh)
    setPages({ refresh, root: pageKey, entries: new Map() });
  else if (
    list.isSuccess &&
    !list.isFetching &&
    pages.entries.get(pageKey)?.response !== list.data
  ) {
    const entries = pages.refresh === refresh ? new Map(pages.entries) : new Map();
    entries.set(pageKey, { response: list.data, items: list.data.items });
    setPages({ refresh, root: pages.refresh === refresh ? pages.root : pageKey, entries });
  }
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
      pages.entries.size === 0 &&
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
  }, [list.error, write, pages.entries.size, search.cursor]);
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
    empty: list.isSuccess && list.data.items.length === 0,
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
  const visiblePages: {
    response: ListEvidenceInventoryResponse;
    items: EvidenceInventoryItem[];
  }[] = [];
  const visited = new Set<string>();
  // Keep the loaded chain's root as load more advances the URL; a loaded first
  // page takes precedence. The root shares the existing page-cache lifetime.
  let cursor: string | undefined = pages.entries.has('') ? '' : pages.root;
  while (cursor !== undefined && !visited.has(cursor)) {
    const page = pages.entries.get(cursor);
    if (!page) break;
    visited.add(cursor);
    visiblePages.push(page);
    if (cursor === pageKey) break;
    cursor = page.response.page.cursor;
  }
  const lastPage = visiblePages.at(-1)?.response.page;
  const items =
    blocked || (pages.refresh !== refresh && !manualRefresh)
      ? []
      : [
          ...new Map(
            visiblePages
              .flatMap((page) =>
                page.items.flatMap((item) => {
                  const replacement = withdrawn.get(item.id)?.item;
                  return replacement === 'gone' ? [] : [replacement ?? item];
                }),
              )
              .map((item) => [item.id, item]),
          ).values(),
        ];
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
  const safeDetail = !blocked && !detail.isFetching && !detail.isError ? detail.data : undefined;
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
                      <div ref={searchRef}>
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
                          setRefresh((value) => value + 1);
                        }}
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        {GLOSSARY.refresh}
                      </Button>
                    </fieldset>
                  }
                />
                <p className="border-b border-border-subtle px-5 py-3 text-xs text-text-muted">
                  {COPY.description}
                </p>
              </>
            )}
            {!blocked && search.cursor && !pages.entries.has('') && items.length > 0 && (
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
            ) : list.isError && items.length === 0 ? (
              <ListStateMessage
                variant="error"
                title={COPY.error}
                action={{ label: COPY.retry, onClick: () => void list.refetch() }}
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
                        onClick={() => {
                          restoreSearchFocusRef.current = true;
                          searchRef.current?.querySelector<HTMLElement>('input')?.focus({ preventScroll: true });
                          changeFilter({ ...search, source: undefined });
                        }}
                      >
                        {COPY.searchAll}
                      </Button>
                      <Button
                        type="button"
                        variant="subtle"
                        size="sm"
                        onClick={() => {
                          restoreSearchFocusRef.current = true;
                          searchRef.current?.querySelector<HTMLElement>('input')?.focus({ preventScroll: true });
                          changeFilter({
                            managedSystem: search.managedSystem,
                            selected: search.selected,
                          });
                        }}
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
                          focusTarget: () => {
                            restoreSearchFocusRef.current = true;
                            return searchRef.current?.querySelector<HTMLElement>('input') ?? null;
                          },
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
                      !manualRefresh &&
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
            {!blocked && items.length > 0 && list.isError && (
              <ListStateMessage
                variant="error"
                title={COPY.moreError}
                action={{ label: COPY.retry, onClick: () => void list.refetch() }}
              />
            )}
            {!blocked && scopedPermission.state !== 'checking' && scopedPermission.state !== 'error'
              && items.length > 0 && !list.isError && lastPage?.has_more && (
              <div className="p-4">
                <Button
                  variant="subtle"
                  size="sm"
                  disabled={list.isFetching}
                  onClick={() => write((previous) => ({ ...previous, cursor: lastPage?.cursor }))}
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
              loading: !blocked && (detail.isPending || detail.isFetching),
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
