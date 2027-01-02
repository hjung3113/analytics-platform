// VOC Cluster list shell: tab filter, visible cluster list, selection
// reconciliation, and the detail slot. The list route (search `selected`) and the
// detail route (path `clusterId`) both host this shell; selection storage is the
// route's concern. Screens live in features/voc-cluster per AGENTS ownership.

import { ListStateMessage } from '../../../../components/ListStateMessage';
import { ListNotice } from '../../../../lib/query/ReadContent';
import { answeredEmpty, listView, type ListView } from '../../../../lib/query/list-view';
import { useHostPrimaryActionTarget } from '../../../../lib/host/host-seam';
import { ScopedListDenialCard } from '../../../../components/ScopedListDenialCard';
import { useVocClusterDetail } from '../../hooks/useVocClusterDetail';
import { useVocClusterList } from '../../hooks/useVocClusterList';
import { useMeBridge } from '../../../../lib/api/me';
import { isPermissionDenied } from '../../../../lib/api/types';
import {
  fetchCapabilityScopeViaClient,
  permissionScopeKey,
  type CapabilityScope,
} from '../../../../lib/api/permission-reads';
import { PERMISSION_REQUEST_FLOW_COPY } from '../../../../lib/copy/permission-requests';
import { PERMISSION_BLOCKED_REASONS } from '../../../../lib/copy/permission-reasons';
import { CLUSTER_SUGGESTION_COPY, VOC_CLUSTER_LIST_CATEGORY } from '../../../../lib/copy/voc-cluster';
import {
  concreteListSystemId,
  focusListDenialCard,
  useListDenial,
  useScopedEmptyListPermission,
  type ScopedEmptyListPermission,
} from '../../../../lib/cross-system/useListDenial';
import { useOutsideRowClose } from '../../../../lib/host/useOutsideRowClose';
import { FeatureTimestamp } from '../../../../components/FeatureTimestamp';
import {
  Button,
  type FormExitRef,
  ListShell,
  ListToolbar,
  type ListToolbarTab,
  ObjectRow,
  SkeletonRows,
  requestFormExit,
  isFocusUnclaimed,
} from '@ap/ui';
import type { VocClusterDto } from '@ap/feature-shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';
import { useState } from 'react';
import {
  clusterSuggestionActorContext,
  useClusterSuggestions,
} from '../../hooks/useClusterSuggestions';
import { ClusterSuggestionSession } from '../suggestions/ClusterSuggestionSession';

import { ClusterStatusBadge } from '../../lib/presentation';
import type { VocClusterListPresentation } from '../types';
import { VocClusterDetailPanel } from './VocClusterDetailPanel';

function scopeExcludesSystem(scope: CapabilityScope | undefined, systemId: string | undefined) {
  return systemId !== undefined && scope?.kind === 'scoped' &&
    !scope.managed_system_ids.some((id) => id.toLowerCase() === systemId);
}

type ScopeEntry =
  | { context: string; state: 'checking'; previousErrorCount: number }
  | { context: string; state: 'confirmed' };

export const CLUSTER_LIST_CAPABILITY = 'finding.read';

export function clusterListScopeKey(actorContext: string | undefined) {
  return [...permissionScopeKey, CLUSTER_LIST_CAPABILITY, actorContext] as const;
}

function useClusterEmptyListPermission({
  systemId,
  actorContext,
  empty,
}: {
  systemId: string | undefined;
  actorContext: string | undefined;
  empty: boolean;
}): ScopedEmptyListPermission & { retry?: () => void; scopeAnswer?: object | undefined } {
  const enabled = empty && systemId !== undefined;
  const scopeQuery = useQuery({
    queryKey: clusterListScopeKey(actorContext),
    queryFn: ({ signal }) => fetchCapabilityScopeViaClient(CLUSTER_LIST_CAPABILITY, { signal }),
    enabled,
    staleTime: 30_000,
    retry: false,
    refetchOnWindowFocus: ({ state }) =>
      scopeExcludesSystem(state.data?.scope, systemId) ? 'always' : true,
  });
  const scope = scopeQuery.data?.scope;
  const context = JSON.stringify([actorContext, systemId]);
  const [entry, setEntry] = useState<ScopeEntry>({
    context, state: 'checking', previousErrorCount: scopeQuery.errorUpdateCount,
  });
  const sameEntry = entry.context === context;
  const confirmed = scope !== undefined && (!scopeQuery.isStale || (sameEntry && entry.state === 'confirmed'));
  if (enabled && confirmed && (!sameEntry || entry.state !== 'confirmed')) {
    setEntry({ context, state: 'confirmed' });
  } else if (!sameEntry) {
    setEntry({ context, state: 'checking', previousErrorCount: scopeQuery.errorUpdateCount });
  }
  const recheckScopeOnEntry = React.useEffectEvent(() => {
    if (!confirmed && scopeQuery.fetchStatus === 'idle') {
      void scopeQuery.refetch({ cancelRefetch: false });
    }
  });
  // A System switch can keep the same enabled query observer, so stale data needs an explicit recheck.
  React.useEffect(() => {
    if (enabled) recheckScopeOnEntry();
  }, [context, enabled]);

  const excluded = scopeExcludesSystem(scope, systemId);
  const requestPermission = useScopedEmptyListPermission({
    capability: CLUSTER_LIST_CAPABILITY,
    managedSystemId: systemId,
    empty: enabled && confirmed && excluded,
  });

  if (!enabled) return { state: 'unchecked' };
  // A new System waits for a fresh scope. A failed recheck keeps a decision confirmed here.
  if (!confirmed) {
    if (entry.state === 'checking' && scopeQuery.errorUpdateCount > entry.previousErrorCount &&
      scopeQuery.isError && scopeQuery.fetchStatus === 'idle') {
      return { state: 'error', retry: () => void scopeQuery.refetch() };
    }
    return { state: 'checking' };
  }
  if (!excluded) return { state: 'allowed' };

  // The effective scope determines denial. The point check supplies requestability.
  if (requestPermission.state === 'blocked') return { ...requestPermission, scopeAnswer: scopeQuery.data };
  const block = requestPermission.state === 'checking' || requestPermission.state === 'error'
    ? requestPermission.lastBlocked
    : undefined;
  return {
    ...(block ?? { state: 'blocked', roleRequired: false, request: null }),
    scopeAnswer: scopeQuery.data,
    ...(requestPermission.state === 'error' ? { retry: requestPermission.retry } : {}),
  };
}

type SuggestionDenialFocusProps = {
  denied: boolean;
  deniedRef: React.RefObject<HTMLDivElement | null>;
  children: React.ReactNode;
};

class SuggestionDenialFocus extends React.Component<SuggestionDenialFocusProps> {
  override getSnapshotBeforeUpdate(previous: SuggestionDenialFocusProps) {
    if (previous.denied || !this.props.denied) return null;
    const focused = document.activeElement;
    return focused?.closest(
      '#cluster-tab-suggestions, [aria-labelledby="cluster-tab-suggestions"], [data-testid="cluster-suggestion-panel"]',
    )
      ? focused : null;
  }

  override componentDidUpdate(_previous: SuggestionDenialFocusProps, _state: unknown, focused: Element | null) {
    if (!focused) return;
    // The host detail slot removes its panel in a separate commit.
    queueMicrotask(() => {
      if (focused.isConnected || !isFocusUnclaimed()) return;
      focusListDenialCard(this.props.deniedRef.current, { preventScroll: true });
    });
  }

  override render() {
    return this.props.children;
  }
}

export function VocClusterListShell({
  selectedId,
  keepsCreatedSelection,
  onSelect,
  toolbarActions,
  primaryAction,
  resetTabFor,
  onCloseDetail,
  defaultToFirst = false,
  managedSystemId,
  onSuggestionModeChange,
  renderDetail,
  leave,
}: {
  selectedId: string | null;
  keepsCreatedSelection?: (list: object | undefined, scope: object | undefined) => boolean;
  onSelect: (id: string) => void;
  toolbarActions?: React.ReactNode;
  /**
   * The screen's standalone primary action (Cluster 생성), wrapped in HostPrimaryAction. It does not
   * read this list, so it stays on a denied list; with a host head it mounts once, outside the
   * denied/readable branches, so a settling denial keeps its node and focus (#2677).
   */
  primaryAction?: React.ReactNode;
  resetTabFor?: string | undefined;
  /**
   * `reconcile: true` = the shell dropped a selection that fell out of the visible list (not a user close).
   * `guard: true` = ask first when the detail holds written text; a refused list and a Scope change close without it.
   */
  onCloseDetail: (opts?: { reconcile?: boolean; guard?: boolean }) => void;
  defaultToFirst?: boolean;
  /** Optional scope from the list route's `managedSystem` URL param (undefined = caller's scope union). */
  managedSystemId?: string | undefined;
  onSuggestionModeChange?: (active: boolean, options?: { preserveSelection: boolean }) => void;
  /** A host that draws the cluster detail itself (the platform, outside these providers); absent = the built-in side panel. */
  renderDetail?: (
    clusterId: string,
    options: { onClose: () => void },
  ) => React.ReactNode | undefined;
  /** The exit request of the draft in that host's detail. */
  leave?: FormExitRef | undefined;
}): React.ReactElement {
  const queryClient = useQueryClient();
  const listQuery = useVocClusterList(managedSystemId);
  const clusters = listQuery.data?.items ?? [];
  const { data: me } = useMeBridge();
  const eligible = me?.actor.role_level === 'admin' || me?.actor.role_level === 'developer';
  const actorContext = clusterSuggestionActorContext(me);
  const systemId = concreteListSystemId(managedSystemId)?.toLowerCase();
  const scopedPermission = useClusterEmptyListPermission({
    systemId,
    actorContext,
    empty: answeredEmpty([listQuery], clusters.length),
  });
  const scopedBlocked = scopedPermission.state === 'blocked';
  const keepsSelection = scopedBlocked && !isPermissionDenied(listQuery.error) &&
    keepsCreatedSelection?.(listQuery.data, scopedPermission.scopeAnswer) === true;
  const { denied, deniedRef, permissionError, request } = useListDenial({
    error: listQuery.error,
    forbidden: 'permission',
    scopedPermission,
    managedSystemId,
    drawer: { selectedId, preserveSelection: keepsSelection, close: () => onCloseDetail({ reconcile: true }) },
  });
  const checkingScope = scopedPermission.state === 'checking';
  const scopeUnverified = checkingScope || scopedPermission.state === 'error';
  const view = listView({ reads: [listQuery], rows: clusters.length, gate: scopedPermission, denied });
  const listPending = view.body === 'waiting';
  const listUsable = (view.body === 'rows' || view.body === 'empty') && view.notice === null;
  const suggestionsQuery = useClusterSuggestions(managedSystemId, actorContext, eligible && !denied);
  const sessionContext = `${managedSystemId ?? 'all'}:${actorContext}`;
  const [tab, setTab] = useState<{ active: ClusterTab; resetFor: string | undefined }>({
    active: 'all', resetFor: resetTabFor,
  });
  const activeTab = tab.resetFor === resetTabFor ? tab.active : 'all';
  if (tab.resetFor !== resetTabFor) setTab({ active: 'all', resetFor: resetTabFor });
  const setActiveTab = React.useCallback((active: ClusterTab) => {
    setTab({ active, resetFor: resetTabFor });
  }, [resetTabFor]);
  const [selectionPaused, setSelectionPaused] = useState(false);
  const [suggestionSlots, setSuggestionSlots] = useState<{
    panel: React.ReactNode;
    count: number | undefined;
    context: string;
  }>({ panel: null, count: undefined, context: '' });
  const suggestionTabActive = activeTab === 'suggestions';
  // Keep a mounted session through verification of a newly empty list in its own context.
  const sessionInContext = suggestionTabActive && suggestionSlots.context === sessionContext &&
    suggestionSlots.count !== undefined;
  const suggestionsAvailable = suggestionsQuery.shown?.available === true &&
    (suggestionsQuery.confirmed !== undefined || sessionInContext);
  const awaitingScopedList = systemId !== undefined && listPending && !sessionInContext;
  const showSuggestionsTab = eligible && suggestionsAvailable && !denied &&
    (view.body !== 'failed' || scopedPermission.state === 'error') && !awaitingScopedList && (!scopeUnverified || sessionInContext);
  const suggestionMode = suggestionTabActive && showSuggestionsTab;
  const automaticExit = suggestionTabActive && !suggestionMode && (denied || !listPending);
  const pauseClusterSelection = suggestionTabActive || selectionPaused;
  React.useEffect(() => {
    if (automaticExit) {
      setActiveTab('all');
      setSelectionPaused(true);
    }
    onSuggestionModeChange?.(suggestionMode, {
      preserveSelection: (suggestionTabActive && !suggestionMode) || selectionPaused,
    });
  }, [automaticExit, selectionPaused, suggestionMode, suggestionTabActive, onSuggestionModeChange, setActiveTab]);
  const receiveSuggestionSlots = React.useCallback(
    (slots: { panel: React.ReactNode; count: number | undefined }) => {
      setSuggestionSlots({ ...slots, context: sessionContext });
    },
    [sessionContext],
  );
  const matchesActiveTab = React.useCallback(
    (cluster: TabSubject) => matchesTab(activeTab, cluster),
    [activeTab],
  );
  const visibleClusters = clusters.filter(matchesActiveTab);
  const selectedInList =
    selectedId !== null && clusters.some((cluster) => cluster.id === selectedId);
  const selectedAbsentFromList =
    !pauseClusterSelection && (listUsable || keepsSelection) && selectedId !== null && !selectedInList;
  const selectedDetailQuery = useVocClusterDetail(selectedAbsentFromList ? selectedId : null);
  const selectedVisibleInList =
    selectedId !== null && visibleClusters.some((cluster) => cluster.id === selectedId);

  function changeTab(tab: ClusterTab) {
    const change = () => {
      setSelectionPaused(false);
      onSuggestionModeChange?.(tab === 'suggestions', { preserveSelection: false });
      setActiveTab(tab);
    };
    // While the list is not read, the open detail's own read says what the cluster is.
    const selected =
      clusters.find((cluster) => cluster.id === selectedId) ??
      selectedDetailQuery.shown ??
      queryClient.getQueryData<VocClusterDto>(['voc-cluster', selectedId]);
    // The suggestions put their own panel in the place of the detail. A cluster that is not read may be hidden once it is.
    const hidesDetail =
      tab === 'suggestions' || (tab !== 'all' && (selected === undefined || !matchesTab(tab, selected)));
    if (hidesDetail) requestFormExit(leave, change);
    else change();
  }

  React.useEffect(() => {
    if (!pauseClusterSelection && listUsable && defaultToFirst && selectedId === null && visibleClusters[0])
      onSelect(visibleClusters[0].id);
  }, [pauseClusterSelection, listUsable, defaultToFirst, onSelect, selectedId, visibleClusters]);

  const closeOutsideRow = React.useCallback(
    ({ guard }: { guard: boolean }) => onCloseDetail({ reconcile: true, ...(guard ? { guard } : {}) }),
    [onCloseDetail],
  );
  const settleSelection = useOutsideRowClose({ selectedId, managedSystemId, close: closeOutsideRow });
  React.useEffect(() => {
    if (pauseClusterSelection || !listUsable || selectedId === null) return;

    if (selectedInList) {
      settleSelection(selectedVisibleInList ? null : { system: false, filter: activeTab });
      return;
    }

    if (!selectedDetailQuery.confirmed || selectedDetailQuery.isFetching) return;
    const outsideManagedSystem =
      managedSystemId !== undefined &&
      selectedDetailQuery.confirmed.primary_managed_system_id !== managedSystemId;
    settleSelection(
      outsideManagedSystem || !matchesActiveTab(selectedDetailQuery.confirmed)
        ? { system: outsideManagedSystem, filter: activeTab }
        : null,
    );
  }, [
    activeTab,
    managedSystemId,
    matchesActiveTab,
    settleSelection,
    pauseClusterSelection,
    listUsable,
    selectedDetailQuery.confirmed,
    selectedDetailQuery.isFetching,
    selectedId,
    selectedInList,
    selectedVisibleInList,
  ]);

  const resolvedAbsentDetailIsVisible =
    selectedAbsentFromList &&
    (selectedDetailQuery.isPending ||
      selectedDetailQuery.isFetching ||
      selectedDetailQuery.failed || selectedDetailQuery.rereadFailed ||
      (selectedDetailQuery.confirmed !== undefined &&
        (managedSystemId === undefined ||
          selectedDetailQuery.confirmed.primary_managed_system_id === managedSystemId) &&
        matchesActiveTab(selectedDetailQuery.confirmed)));
  const showClusterDetail =
    (!denied || keepsSelection) && !scopeUnverified && !suggestionTabActive &&
    (selectedVisibleInList || resolvedAbsentDetailIsVisible);

  const primaryActionTarget = useHostPrimaryActionTarget();
  const listRegionRef = React.useRef<HTMLDivElement>(null);
  const shell = (
    <ListShell
      // A denied list shows only its card: the page head already names the screen (#2677).
      {...(denied ? {} : {
        toolbar: {
          title: '반복 VOC',
          subtitle: 'VOC를 유사 주제로 묶어 Finding으로 승격합니다.',
          actions: (
            <>
              {primaryActionTarget === null ? primaryAction : null}
              {toolbarActions}
            </>
          ),
        },
      })}
      {...(suggestionMode ? {} : { notice: <ListNotice view={view} detailRef={listRegionRef} /> })}
      list={<>
        {primaryActionTarget !== null ? primaryAction : null}
        {denied ? (
        <>
          {primaryActionTarget === null && primaryAction ? (
            <div className="flex justify-end px-5 pt-3">{primaryAction}</div>
          ) : null}
        <ScopedListDenialCard
          category={VOC_CLUSTER_LIST_CATEGORY}
          reason={PERMISSION_BLOCKED_REASONS.vocClusterList}
          returnRouteIntent="/voc-clusters"
          request={request ?? undefined}
          deniedRef={deniedRef}
          restoreFocus={false}
          recoveryAction={scopedBlocked && !permissionError && scopedPermission.retry && (
            <Button variant="secondary" size="sm" onClick={(event) => {
              if (document.activeElement === event.currentTarget) deniedRef.current?.focus({ preventScroll: true });
              scopedPermission.retry?.();
            }}>
              {PERMISSION_REQUEST_FLOW_COPY.ko.retry}
            </Button>
          )}
        />
        </>
      ) : (
        <ClusterListBody
          clusters={visibleClusters}
          allClusters={clusters}
          view={view}
          panelRef={listRegionRef}
          selectedId={selectedId}
          onSelect={(id) => {
            setSelectionPaused(false);
            onSuggestionModeChange?.(false, { preserveSelection: false });
            onSelect(id);
          }}
          activeTab={suggestionTabActive && !suggestionMode ? 'all' : activeTab}
          onTabChange={changeTab}
          suggestionEligible={showSuggestionsTab}
          suggestionCount={
            suggestionMode && suggestionSlots.context === sessionContext
              ? suggestionSlots.count
              : showSuggestionsTab
                ? suggestionsQuery.shown?.items.length
                : undefined
          }
          suggestionList={
            suggestionMode ? (
              <ClusterSuggestionSession
                key={sessionContext}
                managedSystemId={managedSystemId}
                actorContext={actorContext}
                onSlots={receiveSuggestionSlots}
              >
                {({ list }) => list}
              </ClusterSuggestionSession>
            ) : undefined
          }
        />
      )}
      </>}
      detailPanel={
        suggestionMode ? (
          suggestionSlots.context === sessionContext ? (
            suggestionSlots.panel
          ) : null
        ) : showClusterDetail ? (
          renderDetail !== undefined ? (
            renderDetail(selectedId, { onClose: () => onCloseDetail() })
          ) : (
            <VocClusterDetailPanel
              key={selectedId}
              clusterId={selectedId}
              onClose={() => onCloseDetail()}
            />
          )
        ) : undefined
      }
    />
  );
  return <SuggestionDenialFocus denied={denied} deniedRef={deniedRef}>{shell}</SuggestionDenialFocus>;
}

type ClusterTab = 'all' | 'confirmed' | 'no-finding' | 'suggestions';
type TabSubject = { status: string; linked_findings?: unknown[] | undefined };

function matchesTab(tab: ClusterTab, cluster: TabSubject): boolean {
  if (tab === 'confirmed') return cluster.status === 'confirmed';
  if (tab === 'no-finding') return (cluster.linked_findings ?? []).length === 0;
  return true;
}

function dot() {
  return <span className="h-1 w-1 rounded-full bg-text-muted/60" aria-hidden="true" />;
}

function ClusterListBody({
  clusters,
  allClusters,
  view,
  panelRef,
  selectedId,
  onSelect,
  activeTab,
  onTabChange,
  suggestionEligible,
  suggestionCount,
  suggestionList,
}: {
  clusters: VocClusterListPresentation[];
  allClusters: VocClusterListPresentation[];
  view: ListView;
  panelRef: React.RefObject<HTMLDivElement | null>;
  selectedId: string | null;
  onSelect: (id: string) => void;
  activeTab: ClusterTab;
  onTabChange: (tab: ClusterTab) => void;
  suggestionEligible: boolean;
  suggestionCount: number | undefined;
  suggestionList: React.ReactNode;
}): React.ReactElement {
  // #706 — counts are unknown until the list read succeeds (covers pending,
  // error, and refetch-after-error without data); unknown must never render
  // as 0 (ListTabs renders badgeCount only when set).
  const countsKnown = view.body === 'rows' || view.body === 'empty';
  const tabs: ListToolbarTab[] = [
    {
      value: 'all',
      label: '전체',
      ...(countsKnown ? { badgeCount: allClusters.length } : {}),
      id: 'cluster-tab-all',
      controlsId: 'cluster-list-panel',
      testId: 'cluster-tab-all',
    },
    {
      value: 'confirmed',
      label: '확정',
      ...(countsKnown
        ? { badgeCount: allClusters.filter((cluster) => cluster.status === 'confirmed').length }
        : {}),
      id: 'cluster-tab-confirmed',
      controlsId: 'cluster-list-panel',
      testId: 'cluster-tab-confirmed',
    },
    {
      value: 'no-finding',
      label: 'Finding 없음',
      ...(countsKnown
        ? {
            badgeCount: allClusters.filter(
              (cluster) => (cluster.linked_findings ?? []).length === 0,
            ).length,
          }
        : {}),
      id: 'cluster-tab-no-finding',
      controlsId: 'cluster-list-panel',
      testId: 'cluster-tab-no-finding',
    },
  ];
  if (suggestionEligible)
    tabs.push({
      value: 'suggestions',
      label: CLUSTER_SUGGESTION_COPY.tab,
      ...(suggestionCount !== undefined ? { badgeCount: suggestionCount } : {}),
      id: 'cluster-tab-suggestions',
      controlsId: 'cluster-list-panel',
      testId: 'cluster-tab-suggestions',
    });
  const sectionRef = React.useRef<HTMLElement>(null);
  return (
    <section ref={sectionRef} className="flex min-h-full flex-col">
      <ListToolbar
        tabs={tabs}
        activeTab={activeTab}
        onTabChange={(next) => onTabChange(next as typeof activeTab)}
        tabsAriaLabel="반복 VOC 필터"
      />

      <div
        ref={panelRef}
        tabIndex={-1}
        id="cluster-list-panel"
        role="tabpanel"
        aria-labelledby={`cluster-tab-${activeTab}`}
      >
        {activeTab === 'suggestions' && suggestionList ? (
          suggestionList
        ) : view.body === 'failed' ? (
          <div data-testid="cluster-list-error">
            <ListStateMessage
              variant="error"
              title="반복 VOC 목록을 불러오지 못했습니다"
              body="잠시 후 다시 시도하세요."
              action={{ label: '다시 시도', onClick: view.retry }}
            />
          </div>
        ) : view.body === 'waiting' ? (
          <div className="space-y-2 p-4" data-testid="cluster-list-skeleton">
            <SkeletonRows count={3} size="compact" />
          </div>
        ) : view.body === 'empty' ? (
          <div data-testid="cluster-empty-state">
            <ListStateMessage
              variant="empty"
              title="생성된 반복 VOC가 없습니다."
              body="VOC를 묶어 만든 반복 VOC가 여기에 표시됩니다."
            />
          </div>
        ) : clusters.length === 0 ? (
          // Prototype title casing is surface-specific; the reset action follows FO ADR-0052.
          <ListStateMessage
            variant="filtered"
            title="이 필터에 해당하는 반복 VOC가 없습니다"
            body={`선택한 조건: ${activeTab === 'confirmed' ? '확정' : 'Finding 없음'}`}
            action={{
              label: '필터 초기화',
              focusTarget: () =>
                sectionRef.current?.querySelector<HTMLElement>('#cluster-tab-all, [role="tab"]') ??
                null,
              onClick: () => onTabChange('all'),
            }}
          />
        ) : (
          <div data-testid="cluster-list">
            {clusters.map((cluster) => (
              <ClusterRow
                key={cluster.id}
                cluster={cluster}
                selected={selectedId === cluster.id}
                onClick={() => onSelect(cluster.id)}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

function ClusterRow({
  cluster,
  selected,
  onClick,
}: {
  cluster: VocClusterListPresentation;
  selected: boolean;
  onClick: () => void;
}): React.ReactElement {
  const memberCount = cluster.member_count;

  return (
    <ObjectRow
      id={cluster.display_id}
      title={cluster.title}
      selected={selected}
      density="default"
      onClick={onClick}
      badges={<ClusterStatusBadge status={cluster.status} />}
      meta={
        <>
          <span>VOC {memberCount}개</span>
          {dot()}
          <span><FeatureTimestamp at={cluster.created_at} notation="list" /></span>
        </>
      }
    />
  );
}
