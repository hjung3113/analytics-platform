// InboxScreen — list-first layout for /vocs?view=inbox and /vocs?view=my, shared by the standalone
// router and the platform bridge (platform ADR-0071). Owns the list body (toolbar, filters, search,
// banners, VocList) and composes it with the detail the host renders for the selected VOC, so this
// module never imports the detail tree. URL state: see useInboxState.

import { ListLoadMore } from '../../../components/ListLoadMore';
import { ListDenialFocus } from '../../../components/ListAccessRequestPanel';
import { MyVocsRecoveryLink } from '../../../components/MyVocsRecoveryLink';
import { PermissionRecheckAction } from '../../../components/PermissionRecheckAction';
import { permissionCardExitAction } from '../../../components/permission-card-actions';
import { RequestAccessButton } from '../../admin/public';
import { GLOSSARY, createLabel } from '../../../lib/copy/glossary';
import { LIST_SEARCH_PLACEHOLDER } from '../../../lib/copy/list-search';
import { PERMISSION_BLOCKED_REASONS } from '../../../lib/copy/permission-reasons';
import { VOC_AREA_FILTER_EMPTY_COPY } from '../../../lib/copy/voc';
import { VOC_INBOX_ASSIGNMENT_COPY, VOC_INBOX_LABEL } from '../../../lib/copy/voc-views';
import { HostLink, useHostPermissionLinks, useHostPrimaryActionTarget, useHostSeam } from '../../../lib/host/host-seam';
import { HostPrimaryAction } from '../../../lib/host/HostPrimaryAction';
import { SEVERITY_LABELS } from '../../../ui/index';
import {
  type SeverityEnum,
  ActiveFilterBar,
  Button,
  ListFilterButton,
  ListShell,
  ListSortButton,
  ListToolbar,
  PermissionBlockedPanel,
  SearchInput,
} from '@ap/ui';
import { Plus } from 'lucide-react';
import type * as React from 'react';
import { useState } from 'react';
import { VocAreaFilterSelect } from '../components/VocAreaFilterSelect';
import { VocList } from '../components/list/VocList';
import { DEFAULT_SORT, FILTER_CATEGORIES, SORT_OPTIONS, inboxTabStrip } from './inbox-config';
import { useInboxState } from './useInboxState';

const CREATE_HREF = '/vocs?action=create';
const REQUEST_CAPABILITY = 'voc.read';

type InboxRequestTarget = { listKey: string; systemId: string; dialogExactScopeTarget?: boolean | undefined };

export interface InboxScreenProps {
  view: 'inbox' | 'my';
  /** The host's detail for the selected VOC; `onClose` drops `selected` from the URL. */
  renderDetail: (
    vocId: string,
    options: { managedSystemId: string | undefined; onClose: () => void },
  ) => React.ReactNode;
}

export function InboxScreen({ view, renderDetail }: InboxScreenProps): React.ReactElement {
  const { canLink, lang = 'ko' } = useHostSeam();
  const canCreate = canLink(CREATE_HREF);
  const primaryActionTarget = useHostPrimaryActionTarget();
  const { permissionHomeHref } = useHostPermissionLinks();
  const {
    search,
    area,
    areaLabel,
    removeArea,
    activeTab,
    currentSort,
    currentFilters,
    draft,
    setDraft,
    commit,
    vocList,
    items,
    outOfScopeSummary,
    listError,
    permissionError,
    requestable,
    request,
    deniedRef,
    keptSystemId,
    inboxPermissionBlocked,
    isSearching,
    handleTabChange,
    handleFiltersChange,
    handleAreaChange,
    handleSortChange,
    handleRowSelect,
    handlePanelClose,
    handleCreate,
  } = useInboxState(view);

  const { keyHash, exactScopeTarget, requestCheckSystemId, requestCheckRetry, requestPending } = vocList;
  const currentSystemId = requestCheckSystemId ?? request?.managedSystemId;
  // The host already remounts the screen per session. Keep this target across a refetch
  // of the same list, while each new 403 still gets its own permission-check query.
  const [deniedTarget, setDeniedTarget] = useState<InboxRequestTarget>();
  let requestTarget = deniedTarget;
  if (currentSystemId !== undefined) {
    if (!deniedTarget || deniedTarget.listKey !== keyHash || deniedTarget.systemId !== currentSystemId) {
      requestTarget = { listKey: keyHash, systemId: currentSystemId };
      setDeniedTarget(requestTarget);
    }
  } else if (deniedTarget && (deniedTarget.listKey !== keyHash || permissionError !== null || vocList.isSuccess)) {
    requestTarget = undefined;
    setDeniedTarget(undefined);
  }

  const requestCheckStatus = requestTarget && vocList.isFetching ? 'pending' : vocList.requestCheckStatus;
  const requestCheckAction = requestCheckStatus === 'pending' || requestCheckStatus === 'error'
    ? <PermissionRecheckAction status={requestCheckStatus} retry={() => void requestCheckRetry()} />
    : undefined;
  const showRequestPanel = requestCheckAction === undefined && (request !== undefined || requestPending);
  let requestEligibility: React.ComponentProps<typeof RequestAccessButton>['requestEligibility'] = 'unavailable';
  if (requestCheckStatus === 'pending' || requestCheckStatus === 'error') requestEligibility = requestCheckStatus;
  else if (requestPending) requestEligibility = 'in-review';
  else if (request) requestEligibility = 'available';
  const needsSystemSelection =
    !showRequestPanel && requestCheckAction === undefined && requestable?.permission === REQUEST_CAPABILITY &&
    requestable.managed_system_id == null;
  const blockedPanel = (
    <PermissionBlockedPanel
      state="blocked_not_requestable"
      layout="card"
      headingLevel={3}
      announceBody
      lang={lang}
      category={VOC_INBOX_LABEL}
      description={PERMISSION_BLOCKED_REASONS.vocInbox}
      {...(needsSystemSelection ? { reason: PERMISSION_BLOCKED_REASONS.vocTriageMissingReadSelectSystem } : {})}
      {...(requestCheckAction === undefined
        ? { requestStatus: 'not-requestable' }
        : { requestAction: requestCheckAction })}
      exitAction={permissionCardExitAction(permissionHomeHref, lang)}
    />
  );

  const outOfScopeBanner = outOfScopeSummary ? (
    <PermissionBlockedPanel
      state="summary_visible"
      category="조회 권한 외 VOC"
      summary={
        <div>
          <p>{outOfScopeSummary.count}건의 VOC를 조회할 수 없습니다.</p>
          <p className="text-xs text-text-muted">
            심각도 분포:{' '}
            {Object.entries(outOfScopeSummary.severity_distribution)
              .map(([sev, n]) => `${SEVERITY_LABELS[sev as SeverityEnum] ?? sev}=${String(n)}`)
              .join(', ')}
          </p>
        </div>
      }
      className="mx-4 mt-3"
    />
  ) : null;

  const deniedCreateAction = inboxPermissionBlocked && canCreate ? (
    <HostPrimaryAction>
      <Button asChild variant="secondary" size="sm" spacing="compact">
        <HostLink to={CREATE_HREF}>
          <Plus className="h-4 w-4" aria-hidden="true" />
          {createLabel('VOC')}
        </HostLink>
      </Button>
    </HostPrimaryAction>
  ) : undefined;
  // A denied Inbox needs a local toolbar only when it has an action the host cannot render.
  const showToolbar = !inboxPermissionBlocked || (canCreate && primaryActionTarget === null);

  const mineFiltered = area !== undefined || Object.keys(currentFilters).length > 0;
  const mineEmptyTitle = mineFiltered
    ? VOC_AREA_FILTER_EMPTY_COPY.title
    : VOC_INBOX_ASSIGNMENT_COPY[lang].mineEmpty;
  const list = (
    <>
      {!showToolbar && deniedCreateAction}
      {showToolbar && <ListToolbar
        {...(view === 'my' ? { title: GLOSSARY.myVocs } : {})}
        {...(view === 'inbox' && !inboxPermissionBlocked
          ? {
              ...inboxTabStrip(lang, activeTab),
              activeTab,
              onTabChange: handleTabChange,
            }
          : {})}
        action={
          inboxPermissionBlocked ? deniedCreateAction : (
            // #886 UX-7: on a narrow toolbar the actions get their own row; the controls wrap within it rather than overflow.
            <div className="flex flex-wrap items-center justify-end gap-2">
              {/* #821: server-side text search on GET /vocs. The box is a local
                draft; useCommittedSearchDraft writes the URL q on debounce or
                Enter/blur (#864). */}
              <SearchInput
                placeholder={LIST_SEARCH_PLACEHOLDER}
                value={draft}
                onValueChange={setDraft}
                onCommit={commit}
              />
              <VocAreaFilterSelect
                value={area}
                managedSystemId={search.managedSystem}
                onChange={handleAreaChange}
              />
              <ListFilterButton
                categories={
                  view === 'my'
                    ? FILTER_CATEGORIES.filter((category) => category.key !== 'filter.severity')
                    : FILTER_CATEGORIES
                }
                values={currentFilters}
                onChange={handleFiltersChange}
              />
              <ListSortButton
                options={
                  view === 'my'
                    ? SORT_OPTIONS.filter((option) => !option.value.startsWith('severity:'))
                    : SORT_OPTIONS
                }
                value={currentSort}
                defaultValue={DEFAULT_SORT}
                onChange={handleSortChange}
              />
              {/* Prototype: primary Button (not a text link). #679 Korean-first label. */}
              {canCreate && (
                <HostPrimaryAction>
                  <Button asChild variant="primary" size="sm" spacing="compact">
                    <HostLink to={CREATE_HREF}>
                      <Plus className="h-4 w-4" aria-hidden="true" />
                      {createLabel('VOC')}
                    </HostLink>
                  </Button>
                </HostPrimaryAction>
              )}
            </div>
          )
        }
      />}
      {!inboxPermissionBlocked && (
        <ActiveFilterBar
          items={
            area === undefined ? [] : [{ key: 'area', label: areaLabel, onRemove: removeArea }]
          }
          onClearAll={removeArea}
          className="mx-4 my-2"
        />
      )}
      {(permissionError !== null || requestTarget !== undefined) && (
        <ListDenialFocus container={deniedRef} {...(permissionError !== null ? { className: 'm-4 space-y-3' } : {})}>
          {requestTarget ? (
            <RequestAccessButton
              key={JSON.stringify([requestTarget.listKey, REQUEST_CAPABILITY, requestTarget.systemId])}
              layout="card"
              capability={REQUEST_CAPABILITY}
              returnRouteIntent={`/vocs?view=${view}`}
              exactScopeTarget={requestTarget.dialogExactScopeTarget ?? exactScopeTarget}
              onOpenChange={open => setDeniedTarget({
                ...requestTarget, dialogExactScopeTarget: open ? exactScopeTarget : undefined,
              })}
              {...(vocList.requestCheckAllowed && !vocList.isFetching ? {
                onAccessGranted: () => { void vocList.refetch(); },
              } : {})}
              managedSystemId={requestTarget.systemId}
              {...(requestPending ? { pending: true } : {})}
              requestEligibility={requestEligibility}
              renderTrigger={(_onRequestAccess, panel) => {
                if (permissionError === null) return null;
                if (!showRequestPanel) return blockedPanel;
                return (
                  <PermissionBlockedPanel
                    layout="card"
                    headingLevel={3}
                    announceBody
                    state="request_access"
                    category={VOC_INBOX_LABEL}
                    // #562 copy: a named Managed System means this selected scope is out of reach.
                    reason={PERMISSION_BLOCKED_REASONS.vocInboxManagedSystem}
                    {...panel}
                  />
                );
              }}
            />
          ) : blockedPanel}
          {permissionError !== null && view === 'inbox' && requestable === undefined ? (
            <MyVocsRecoveryLink />
          ) : null}
        </ListDenialFocus>
      )}
      {permissionError === null && (
        <>
          {outOfScopeBanner}
          <VocList
            items={items}
            // Treat any pending read (including offline-paused reads) as loading so an
            // unanswered list never renders the empty state. Placeholder data keeps the
            // previous page's rows mounted while the next key loads; an empty previous
            // page stays on the skeleton branch. A real error replaces placeholder data.
            loading={
              vocList.isPending ||
              vocList.isLoading ||
              vocList.isPlaceholderData ||
              (items.length === 0 &&
                (vocList.isFetching || vocList.fetchStatus === 'fetching' || vocList.fetchStatus === 'paused'))
            }
            hasMore={vocList.hasNextPage}
            error={listError ?? null}
            selectedId={search.selected ?? null}
            onSelect={handleRowSelect}
            view={view}
            {...(view === 'inbox' && activeTab === 'unassigned'
              ? { unassignedBadgeTone: 'neutral' as const }
              : {})}
            {...(view === 'inbox' && activeTab === 'mine' ? { emptyTitle: mineEmptyTitle } : {})}
            searching={isSearching}
            areaFiltered={view === 'inbox' && area !== undefined}
            areaLabel={areaLabel}
            onRetry={() => {
              void vocList.refetch();
            }}
            {...(canCreate ? { onCreate: handleCreate } : {})}
          />
          <ListLoadMore
            hasMore={vocList.hasNextPage}
            loadingMore={vocList.isFetchingNextPage}
            failed={vocList.isFetchNextPageError}
            onLoadMore={() => {
              void vocList.fetchNextPage();
            }}
          />
        </>
      )}
    </>
  );

  const detailPanel =
    search.selected !== undefined
      ? renderDetail(search.selected, {
          managedSystemId: keptSystemId ?? search.managedSystem,
          onClose: handlePanelClose,
        })
      : undefined;

  return <ListShell list={list} {...(detailPanel !== undefined ? { detailPanel } : {})} />;
}
