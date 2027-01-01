import { RequestAccessButton } from '../../../../components/request-access-button';
import { ListDenialFocus } from '../../../../components/ListAccessRequestPanel';
import { PermissionRecheckAction } from '../../../../components/PermissionRecheckAction';
import { permissionCardExitAction } from '../../../../components/permission-card-actions';
// TriageScreen — the triage workbench (queue, tabs with counts, selection, advance, inline panel, undo) over the host seam.
//
// Reads URL state (tab, managedSystem, selected) from the route search.
// useTriagePages shares a cursor chain per scope and reads a missing selection separately.
//
// Architecture (from PLAN-21 §Architecture sketch):
//   No new route file-route. /vocs?view=triage mounts TriageRoute from vocs.tsx
//   if (search.view === 'triage'); TriageRoute renders this screen. The platform bridge
//   mounts it under its own HostSeamProvider (platform ADR-0071): search, navigation, links and
//   notices go through the seam, never TanStack Router or sonner.
//
// Decision D-1.2: Triage view does NOT read sort= from URL (server-pinned per #15).
// Decision D-1.3: useVocList's transport reused (not forked) — backend differentiates shape.
//
// The point check gates a selected Managed System. At the default scope,
// capability scope can admit scoped actors; the queue enforces read ∩ triage.

import { MyVocsRecoveryLink } from '../../../../components/MyVocsRecoveryLink';
import { type NavCounts, fetchNavCounts } from '../../../../lib/api/nav';
import { isPermissionDenied } from '../../../../lib/api/types';
import { createLabel } from '../../../../lib/copy/glossary';
import { PERMISSION_BLOCKED_REASONS } from '../../../../lib/copy/permission-reasons';
import { ListStateMessage } from '../../../../components/ListStateMessage';
import { useListDenial } from '../../../../lib/cross-system/useListDenial';
import { permissionCheckStatus } from '../../../../lib/cross-system/permission-check-status';
import { usePermissionCheckBridge } from '../../../../lib/cross-system/usePermissionCheckBridge';
import { HostLink, useHostPermissionLinks, useHostSeam } from '../../../../lib/host/host-seam';
import { useHostSearchWriter } from '../../../../lib/host/useHostSearchWriter';
import { NAV_COUNTS_QUERY_KEY } from '../../../../lib/query/navCounts';
import { withdrawsRecord } from '../../../../lib/query/refused-read';
import { Button, PermissionBlockedPanel } from '@ap/ui';
import { isCancelledError, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import type * as React from 'react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTriageGate } from '../../hooks/useTriageGate';
import { useTriagePages } from '../../hooks/useTriagePages';
import { useTriageOwnWrites } from '../../hooks/useTriageOwnWrites';
import { useTriagePanelDrafts } from '../../hooks/useTriagePanelState';
import { VOC_LIST_LOAD_ERROR_LABELS } from '../../../../lib/copy/voc';
import { VOC_TRIAGE_GATE_ERROR_TITLES, VOC_TRIAGE_PAGING_COPY } from '../../../../lib/copy/voc-views';
import { validateVocSearch } from '../../routes/voc-search';
import {
  TriagePublicUpdateDialog,
  useTriagePublicUpdate,
} from './TriagePublicUpdateDialog';
import { type TriageTab, VocTriageScreen } from './VocTriageScreen';

// ── URL state shape ───────────────────────────────────────────────────────────

const TRIAGE_TAB_COUNT_KEYS = {
  unassigned: 'voc.tab.unassigned',
  untriaged: 'voc.tab.untriaged',
  high: 'voc.tab.high',
  waiting: 'voc.tab.waiting',
} as const satisfies Record<TriageTab, keyof NavCounts>;

function triageTabCounts(
  navCounts: NavCounts | undefined,
): Partial<Record<TriageTab, number>> | undefined {
  if (navCounts === undefined) return undefined;
  const tabCounts: Partial<Record<TriageTab, number>> = {};
  for (const tab of Object.keys(TRIAGE_TAB_COUNT_KEYS) as TriageTab[]) {
    const value = navCounts[TRIAGE_TAB_COUNT_KEYS[tab]];
    if (value !== undefined) tabCounts[tab] = value;
  }
  return tabCounts;
}

function detailActionDropsKeptValues(
  action: { type: string; data?: unknown; error?: unknown },
): boolean {
  if (action.type === 'success') {
    return typeof action.data === 'object' && action.data !== null && !('title' in action.data);
  }
  return action.type === 'error' && !isCancelledError(action.error) && withdrawsRecord(action.error);
}

// ── Component ─────────────────────────────────────────────────────────────────

export function TriageScreen(): React.ReactElement {
  const { search, write } = useHostSearchWriter('/vocs', validateVocSearch);
  const { canLink, lang = 'ko' } = useHostSeam();
  const { permissionHomeHref } = useHostPermissionLinks();
  const queryClient = useQueryClient();
  const panelDrafts = useTriagePanelDrafts();
  const { dropAll: dropAllDrafts, dropVoc: dropVocDraft } = panelDrafts;
  const ownWrites = useTriageOwnWrites();
  const { dropAll: dropAllOwnWrites, dropVoc: dropVocOwnWrite } = ownWrites;
  useEffect(() => {
    return queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated') return;
      const key = event.query.queryKey;
      if (key.length !== 2 || key[0] !== 'voc' || typeof key[1] !== 'string') return;
      if (!detailActionDropsKeptValues(event.action)) return;
      dropVocDraft(key[1]);
      dropVocOwnWrite(key[1]);
    });
  }, [queryClient, dropVocDraft, dropVocOwnWrite]);
  const [processedCount, setProcessedCount] = useState(0);
  const moreButtonRef = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    // Ref cleanup runs before removal, while both the button and queue are connected.
    return () => {
      if (document.activeElement === button) button.closest<HTMLElement>('section')?.focus();
    };
  }, []);
  const handleProcessed = useCallback((delta: 1 | -1): void => {
    setProcessedCount((count) => count + delta);
  }, []);
  // Where the retry button of the failure state stood when the state left with the focus on it.
  const focusReturn = useRef<Element | null>(null);
  const gateRetryRef = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      if (document.activeElement === button) focusReturn.current = button.closest('[role="alert"]')?.parentElement ?? null;
    };
  }, []);
  useLayoutEffect(() => {
    const host = focusReturn.current;
    if (host === null) return;
    focusReturn.current = null;
    const target = host.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ??
      host.querySelector<HTMLElement>('a[href], button:not(:disabled)');
    target?.focus({ preventScroll: true });
  });

  // Active tab defaults to 'unassigned' when not set in URL
  const activeTab: TriageTab = (search.tab as TriageTab | undefined) ?? 'unassigned';
  const area = search['filter.analytics_area'];

  // Which reads gate the screen, and which only feed it: see `useTriageGate`.
  const gate = useTriageGate(search.managedSystem);
  const { allowed: isApproved, check: capCheck, me, confirmedMe } = gate;
  const publicUpdate = useTriagePublicUpdate({ confirmedMe });
  const { reset: resetPublicUpdate } = publicUpdate;
  const actorId = confirmedMe?.actor.id ?? me?.actor.id ?? null;
  const [seenActorId, setSeenActorId] = useState<string | null>(actorId);
  if (actorId !== null && actorId !== seenActorId) {
    setSeenActorId(actorId);
    if (seenActorId !== null) {
      resetPublicUpdate();
      dropAllDrafts();
    }
  }
  const navCountsQuery = useQuery({
    queryKey: [...NAV_COUNTS_QUERY_KEY, search.managedSystem] as const,
    queryFn: ({ signal }) =>
      fetchNavCounts({
        signal,
        ...(search.managedSystem !== undefined ? { managedSystemId: search.managedSystem } : {}),
      }),
    enabled: isApproved,
    retry: false,
  });

  // Fetch triage queue — server-pinned sort, no sort param sent (D-1.2).
  // REV-2 #9: gate BEFORE fetch via enabled:false so a blocked actor doesn't
  // trigger a queue query (and doesn't see a flash of queue chrome).
  // #383: a deep link from the VOC detail panel ("트리아지에서 변경") carries its
  // target as `selected`. Already-triaged VOCs are excluded by the queue
  // predicate, so the target must be pinned explicitly or the queue cannot show
  // it. Out-of-scope / unknown ids are dropped server-side.
  const { data, selectionRead, isSuccess, isFetching, fetchStatus, isError, error, refetch, markedStale, hasMore, pageError, isFetchingNextPage, loadMore, retryPage } =
    useTriagePages({
      view: 'triage',
      ...(search.managedSystem !== undefined ? { managedSystemId: search.managedSystem } : {}),
      tab: activeTab,
      ...(area !== undefined ? { filters: { 'filter.analytics_area': [area] } } : {}),
      ...(search.selected !== undefined ? { pinVocId: search.selected } : {}),
      enabled: isApproved,
    });

  const queueContext = JSON.stringify([activeTab, search.managedSystem, area]);
  const instance = useId();
  const [lastDenial, setLastDenial] = useState<{ queueContext: string; error: typeof error; generation: number }>({
    queueContext, error: null, generation: 0,
  });
  // No answer and no failure: the first read runs, or waits for the network (`isLoading` is false while it waits).
  const unanswered = data === undefined && !isError;
  // A retry of an empty query temporarily drops its error. Keep the denial card in place, also while the retry waits for the network.
  const heldError = (isFetching || unanswered) && lastDenial.queueContext === queueContext ? lastDenial.error : null;
  const denialError = isPermissionDenied(error) ? error : heldError;
  const denialChanged = denialError !== lastDenial.error || queueContext !== lastDenial.queueContext;
  const generation = lastDenial.generation + Number(denialChanged);
  if (denialChanged) {
    setLastDenial({ queueContext, error: denialError, generation });
  }
  const { denied: queueDenied, requestable: queueHint, request: deniedRequest } = useListDenial({
    error: denialError,
    forbidden: 'permission',
    managedSystemId: search.managedSystem,
  });
  const isBlocked = gate.state === 'blocked' || queueDenied;
  const checkRefused =
    gate.check.isError &&
    !isCancelledError(gate.check.error) &&
    withdrawsRecord(gate.check.error);
  const publicUpdateAccessLost =
    (gate.state === 'blocked' || checkRefused) &&
    (search.managedSystem === undefined ||
      publicUpdate.session?.managedSystemId === search.managedSystem);
  useEffect(() => {
    if (isBlocked) dropAllDrafts();
  }, [isBlocked, dropAllDrafts]);
  // The refused queue took its rows with it. A blocked System keeps its cached rows, so the records that correct them stay too.
  useEffect(() => {
    if (queueDenied) dropAllOwnWrites();
  }, [queueDenied, dropAllOwnWrites]);
  const missingRead = queueHint?.permission === 'voc.read';
  const queueRequest = missingRead || queueHint?.permission === 'voc.triage'
    ? deniedRequest ?? undefined
    : undefined;
  const hintedCheck = usePermissionCheckBridge({
    capability: queueRequest?.capability ?? 'voc.triage',
    ...(queueRequest ? { managedSystemId: queueRequest.managedSystemId } : {}),
  }, {
    denialIdentity: ['voc-triage-denial', instance, generation],
    enabled: queueRequest !== undefined,
  });
  const items = data?.items ?? [];
  // The nav-count endpoint ignores Analytics Area, so its numbers would not match a
  // filtered queue: omit them (unknown-total presentation) until the filter is cleared.
  const areaFiltered = area !== undefined;
  const navCounts = areaFiltered ? undefined : navCountsQuery.data?.counts;
  const queueTotal = navCounts?.['voc.triage'];
  const tabCounts = triageTabCounts(navCounts);
  const queueTotalUnavailableState =
    navCountsQuery.isPending && !areaFiltered ? 'loading' : 'unavailable';

  // ── Handlers ────────────────────────────────────────────────────────────────

  // Every write folds on the latest pending search (several before the host acknowledges the first) and
  // changes only its own keys; the rest (managedSystem, returnTo, …) rides along.
  function triageWrite(
    changes: Readonly<Record<string, string | undefined>>,
    options?: { replace?: boolean },
  ): void {
    write((previous) => ({ ...previous, view: 'triage', ...changes }), options);
  }

  function handleAreaChange(next: string | undefined): void {
    // Selection and the #383 pin stay: only the queue's Area scope changes.
    triageWrite({ 'filter.analytics_area': next });
  }

  function handleTabChange(tab: TriageTab): void {
    // #922: changing tabs drops the #383 deep-link pin (selected) — a pinned
    // VOC must not union into every tab's list. Deep-link entry keeps pinning.
    triageWrite({ tab, selected: undefined });
  }

  function handleSelectVoc(id: string): void {
    triageWrite({ selected: id });
  }

  function handleAdvanceVoc(id: string | null): void {
    triageWrite({ selected: id ?? undefined }, { replace: true });
  }

  // #935: retry a failed queue read in place.
  function handleRetryQueue(): void {
    void refetch();
  }

  // ── Body (queue or gate notice) ─────────────────────────────────────────────

  let body: React.ReactElement;
  if (gate.state === 'loading') {
    body = (
      <div className="flex items-center justify-center h-full">
        <span className="text-sm text-text-muted">불러오는 중…</span>
      </div>
    );
  } else if (gate.state === 'blocked' || queueDenied) {
    // A queue denial gates cached rows while the triage pre-check admits the queue.
    const check = queueDenied ? hintedCheck : capCheck;
    const checkStatus = queueDenied && queueRequest === undefined ? 'success' : permissionCheckStatus({
      isPending: check.isPending, isError: check.isError,
      fetchStatus: queueDenied && fetchStatus !== 'idle' ? fetchStatus : check.fetchStatus,
    });
    const permissionState = checkStatus === 'success' &&
      (!queueDenied || (queueRequest && check.data?.decision.allow === false)) ? check.data?.state : undefined;
    const pending = permissionState === 'pending_request';
    const panelState = mapToPanelState(permissionState);
    const blockedRequestProps = checkStatus === 'success'
      ? { requestStatus: 'not-requestable' as const }
      : { requestAction: <PermissionRecheckAction status={checkStatus} retry={() => void check.refetch()} /> };
    const capability = queueDenied ? queueRequest?.capability : 'voc.triage';
    const managedSystemId = queueDenied ? queueRequest?.managedSystemId : search.managedSystem;
    // #1170: `voc.read` is requestable only per Managed System. A queue denial
    // without one means the actor holds triage across several Systems — the
    // request dialog would submit a workspace-wide request the API rejects, so
    // the panel stays non-requestable until a System is selected.
    const readNeedsSystemSelection = missingRead && queueRequest === undefined;
    let reason: string = PERMISSION_BLOCKED_REASONS.vocTriage;
    if (readNeedsSystemSelection) reason = PERMISSION_BLOCKED_REASONS.vocTriageMissingRead;
    else if (missingRead) reason = PERMISSION_BLOCKED_REASONS.vocTriageMissingReadManagedSystem;
    else if (search.managedSystem !== undefined) reason = PERMISSION_BLOCKED_REASONS.vocTriageManagedSystem;
    body = (
      <ListDenialFocus className="flex flex-col items-center justify-center h-full gap-4 p-6" label="분류">
        <div className="flex items-center gap-2">
          {canLink('/vocs?action=create') && (
            <Button asChild variant="secondary" size="sm" spacing="compact">
              <HostLink to="/vocs?action=create">
                <Plus className="h-4 w-4" aria-hidden="true" />
                {createLabel('VOC')}
              </HostLink>
            </Button>
          )}
          {panelState === 'blocked_not_requestable' && <MyVocsRecoveryLink />}
        </div>
        {panelState === 'request_access' && capability !== undefined ? (
          <RequestAccessButton
            layout="card"
            capability={capability}
            {...(!queueDenied || pending ? { pending } : {})}
            returnRouteIntent="/vocs?view=triage"
            {...(typeof managedSystemId === 'string' ? { managedSystemId } : {})}
            renderTrigger={(_onRequestAccess, panel) => (
              <PermissionBlockedPanel
                layout="card"
                headingLevel={2}
                announceBody
                state={panelState}
                category="분류"
                reason={reason}
                {...panel}
              />
            )}
          />
        ) : (
          <PermissionBlockedPanel layout="card" headingLevel={2} announceBody lang={lang} state={panelState} category="분류"
            {...(panelState === 'summary_visible' ? {} : {
              description: reason,
              ...blockedRequestProps,
              exitAction: permissionCardExitAction(permissionHomeHref, lang),
            })} />
        )}
        {readNeedsSystemSelection && <p className="text-sm text-text-muted">{PERMISSION_BLOCKED_REASONS.vocTriageMissingReadSelectSystem}</p>}
      </ListDenialFocus>
    );
  } else if (gate.state === 'failed') {
    // No answer yet is not a verdict: say what could not be read. The button stays mounted through every retry.
    const { about, count, retrying, retry } = gate.failure;
    body = (
      <div role="alert" className="flex items-center justify-center h-full">
        <ListStateMessage
          variant="error"
          title={VOC_TRIAGE_GATE_ERROR_TITLES[about]}
          actionContent={
            // The body stands here, with the gap `EmptyState` gives it, so that the count can key it: new text is announced, and the
            // button beside it is not remounted.
            <div className="flex flex-col items-center gap-3">
              <p key={count} className="text-text-muted">{VOC_LIST_LOAD_ERROR_LABELS.body}</p>
              <Button
                ref={gateRetryRef}
                type="button"
                variant="primary"
                size="sm"
                aria-busy={retrying || undefined}
                aria-disabled={retrying || undefined}
                className="aria-disabled:opacity-50"
                onClick={() => {
                  if (!retrying) retry();
                }}
              >
                {VOC_LIST_LOAD_ERROR_LABELS.retry}
              </Button>
            </div>
          }
        />
      </div>
    );
  } else {
    // #922: a pending tab refetch must not swap the whole screen for a loading
    // state — that unmounts the tablist and drops focus. The pending state is
    // handed to the screen and rendered inside the queue column instead; the
    // route-level loading state above stays only for the first answers of the gate.
    const queueReading = fetchStatus !== 'idle';
    body = (
      <VocTriageScreen
        panelDrafts={panelDrafts}
        ownWrites={ownWrites}
        items={items}
        hasMore={hasMore}
        queueFooter={hasMore || pageError ? (
          <>
            {pageError && <p role="alert">{VOC_TRIAGE_PAGING_COPY.error}</p>}
            <Button
              ref={moreButtonRef}
              variant="secondary"
              size="sm"
              aria-disabled={queueReading}
              // eslint-disable-next-line shadcn/no-restyle -- keeps the variant's own resting fill while busy: the button must stay a pointer target so a second press keeps focus (#4819)
              className="aria-disabled:opacity-50 aria-disabled:hover:bg-surface-raised aria-disabled:on-canvas-band:hover:bg-transparent"
              onClick={() => {
                if (queueReading) return;
                if (pageError) retryPage();
                else loadMore();
              }}
            >
              {isFetchingNextPage ? VOC_TRIAGE_PAGING_COPY.loading : pageError ? VOC_TRIAGE_PAGING_COPY.retry : VOC_TRIAGE_PAGING_COPY.more}
            </Button>
          </>
        ) : null}
        selectedId={search.selected ?? null}
        {...(selectionRead !== undefined ? { selectionRead } : {})}
        activeTab={activeTab}
        queueRead={{ unanswered, reading: queueReading, failed: isError }}
        queueAnswered={data !== undefined}
        onRetryQueue={handleRetryQueue}
        queueContext={queueContext}
        {...(search.managedSystem !== undefined ? { managedSystemId: search.managedSystem } : {})}
        {...(area !== undefined ? { areaFilter: area } : {})}
        onAreaChange={handleAreaChange}
        queueSettled={isSuccess && !markedStale && !queueReading}
        {...(queueTotal !== undefined ? { queueTotal } : {})}
        {...(queueTotal === undefined ? { queueTotalUnavailableState } : {})}
        {...(tabCounts !== undefined ? { tabCounts } : {})}
        processedCount={processedCount}
        onProcessed={handleProcessed}
        {...(me !== undefined ? { me } : {})}
        confirmedMe={confirmedMe}
        onAdvanceVoc={handleAdvanceVoc}
        onSelectVoc={handleSelectVoc}
        onTabChange={handleTabChange}
        onConfirmSuccess={publicUpdate.open}
        onUndoConfirm={publicUpdate.dismiss}
        onPublicUpdateHoldChange={publicUpdate.setHeld}
      />
    );
  }

  return (
    <>
      {body}
      <TriagePublicUpdateDialog
        controller={publicUpdate}
        {...(me !== undefined ? { me } : {})}
        confirmedMe={confirmedMe}
        accessLost={publicUpdateAccessLost}
      />
    </>
  );
}

TriageScreen.displayName = 'TriageScreen';

// Maps the FE permission-check state enum (FrontendPermissionState) to the
// narrower PermissionBlockedPanel state enum (PermissionState in src/ui).
// Both spellings of "not requestable" exist historically — the API uses
// 'blocked_non_requestable' while the UI primitive uses
// 'blocked_not_requestable'. This mapping isolates that drift to one place.
function mapToPanelState(
  state: string | undefined,
): 'request_access' | 'summary_visible' | 'denied' | 'blocked_not_requestable' {
  switch (state) {
    case 'request_access':
    case 'pending_request':
      return 'request_access';
    case 'summary_visible':
      return 'summary_visible';
    case 'expired':
    case 'revoked':
      return 'request_access';
    case 'rejected':
      return 'denied';
    case undefined:
    // 'approved' should never reach this mapper (handled above) — fall through.
    default:
      return 'blocked_not_requestable';
  }
}
