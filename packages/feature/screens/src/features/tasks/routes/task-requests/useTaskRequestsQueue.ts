import { captureApiSession } from '../../../../lib/api/client';
import { resolveActors } from '../../../../lib/api/actors';
import { mapUnknownError } from '../../../../lib/api/errorMapper';
import { useMeBridge } from '../../../../lib/api/me';
import { fetchTaskRequests, getTaskRequest } from '../../../../lib/api/task-requests';
import { ApiError } from '../../../../lib/api/types';
import { TASK_REQUEST_STATUS_LABELS } from '../../../../lib/copy/enum-labels';
import { GLOSSARY } from '../../../../lib/copy/glossary';
import type { ListTaskRequestsResponse } from '@ap/feature-shared';
import type { TaskRequestDto, TaskRequestStatus } from '@ap/feature-shared';
import type { ListToolbarTab } from '@ap/ui';
import {
  type InfiniteData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import * as React from 'react';

import { managedSystemsCatalogQuery } from '../../../../lib/cross-system/useManagedSystemNames';
import { withdrawsRecord } from '../../../../lib/query/refused-read';
import { useQueryReadResult } from '../../../../lib/query/use-read';
import { useTaskPanelSelection } from '../../hooks/useTaskPanelSelection';
import type { NameMaps } from './TaskRequestRow';
import { isPermissionDenied } from './predicates';
import {
  applyTaskRequestVocSource,
  recordTaskRequestDecision,
  recordTaskRequestDenial,
  recordTaskRequestReads,
  startTaskRequestRead,
  taskRequestReadStateKey,
  useTaskRequestReadStates,
} from './taskRequestReadState';

const PAGE_SIZE = 50;

export type TaskRequestTab = TaskRequestStatus | 'all';

const TAB_ORDER: Array<{ value: TaskRequestTab; label: string }> = [
  { value: 'pending_review', label: TASK_REQUEST_STATUS_LABELS.pending_review },
  { value: 'needs_more_evidence', label: TASK_REQUEST_STATUS_LABELS.needs_more_evidence },
  { value: 'approved', label: TASK_REQUEST_STATUS_LABELS.approved },
  { value: 'rejected', label: TASK_REQUEST_STATUS_LABELS.rejected },
  { value: 'all', label: GLOSSARY.all },
];

export interface UseTaskRequestsQueueResult {
  activeTab: TaskRequestTab;
  setActiveTab: (tab: TaskRequestTab) => void;
  hasItems: boolean;
  selectedId: string | null;
  linkMissing: boolean;
  detachedReadDenied: boolean;
  setSelectedId: (id: string | null) => void;
  tabs: ListToolbarTab[];
  shown: TaskRequestDto[];
  names: NameMaps;
  selected: TaskRequestDto | null;
  confirmedSelected: TaskRequestDto | undefined;
  settledSelectedDetail: TaskRequestDto | undefined;
  retrySelectedDetail: (() => void) | null;
  currentActorId: string | null;
  currentRole: string | null;
  confirmedRole: string | null;
  isLoading: boolean;
  queueSettled: boolean;
  hasReadAnswer: boolean;
  permissionDeniedError: { message: string } | null;
  hasError: boolean;
  queueReadRefused: boolean;
  refetch: () => void;
  onDecisionComplete: (item: TaskRequestDto) => void;
  recentlyApprovedRequestId: string | null;
  hasNextRequest: boolean;
  goToNextRequest: () => Promise<void>;
  /** The decided request is opened again from outside the queue (the approve toast action). */
  reopenRequest: (id: string) => void;
  hasMore: boolean;
  loadingMore: boolean;
  loadMoreError: boolean;
  loadMore: () => void;
}

export function useTaskRequestsQueue({
  selectedParam,
  managedSystem,
  reviewer,
  reviewerTeam,
  onSelectionChange,
  autoSelect = true,
  keepMissingSelection = false,
  detailOnly = false,
}: {
  reviewer?: string | undefined;
  reviewerTeam?: string | undefined;
  selectedParam?: string | undefined;
  managedSystem?: string | undefined;
  onSelectionChange?: ((id: string | null, replace: boolean) => void) | undefined;
  /** `false`: no first-row auto-select; the selection is `selectedParam` only (a host with its own detail). */
  autoSelect?: boolean;
  /** The platform supplies its own missing-ID recovery and retains the URL until dismissal. */
  keepMissingSelection?: boolean;
  /** Full-page entry gets its own record read even when the queue already has the item. */
  detailOnly?: boolean;
  /** Keeps the detail record mounted across a temporary re-read failure while a decision dialog is open. */
}): UseTaskRequestsQueueResult {
  const queryClient = useQueryClient();
  const entryId = React.useId();
  const meQuery = useMeBridge(true);
  const [activeTab, setActiveTab] = React.useState<TaskRequestTab>('pending_review');
  const [completedDecision, setCompletedDecision] = React.useState<{
    item: TaskRequestDto;
    context: string;
    originParam: string | null;
    selectionId: string | null;
    retained: boolean;
    nextRequestId: string | null;
    overlayData: InfiniteData<ListTaskRequestsResponse> | undefined;
  } | null>(null);
  const decisionContext = JSON.stringify([activeTab, managedSystem, reviewer, reviewerTeam]);
  const scope = managedSystem === undefined ? {} : { managed_system_id: managedSystem };
  const reviewerKey =
    reviewer === undefined && reviewerTeam === undefined
      ? []
      : [reviewer, reviewerTeam, reviewer === 'me' ? meQuery.data?.actor.id : null];
  const reviewerFiltersActive = reviewer !== undefined || reviewerTeam !== undefined;
  const summaryQuery = useQuery({
    queryKey: ['task-requests', managedSystem, 'summary'] as const,
    queryFn: ({ signal }) => fetchTaskRequests({ ...scope, signal, limit: 1 }),
  });
  const filteredSummaryQuery = useQuery({
    queryKey: ['task-requests', managedSystem, 'filtered-summary', ...reviewerKey] as const,
    queryFn: ({ signal }) =>
      fetchTaskRequests({
        ...scope,
        ...(reviewer === undefined ? {} : { reviewer }),
        ...(reviewerTeam === undefined ? {} : { reviewer_team_id: reviewerTeam }),
        signal,
        limit: 1,
      }),
    enabled: reviewerFiltersActive,
  });
  const pagesKey = [
    'task-requests',
    managedSystem,
    'pages',
    activeTab,
    ...reviewerKey,
  ] as const;
  const taskRequestsQuery = useInfiniteQuery({
    queryKey: pagesKey,
    staleTime: 30_000,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ signal, pageParam }) => {
      const order = startTaskRequestRead();
      const page = await fetchTaskRequests({
        ...scope,
        ...(reviewer === undefined ? {} : { reviewer }),
        ...(reviewerTeam === undefined ? {} : { reviewer_team_id: reviewerTeam }),
        signal,
        limit: PAGE_SIZE,
        ...(activeTab === 'all' ? {} : { status: activeTab }),
        ...(pageParam === undefined ? {} : { cursor: pageParam }),
      });
      if (!signal.aborted) recordTaskRequestReads(queryClient, page.items, order);
      return page;
    },
    getNextPageParam: (last) => (last.page?.has_more ? last.page.cursor : undefined),
  });
  const confirmedPages = useQueryReadResult(taskRequestsQuery, { queryKey: pagesKey }).confirmed;
  const queueReadRefused =
    (!taskRequestsQuery.isFetchNextPageError && withdrawsRecord(taskRequestsQuery.error)) ||
    withdrawsRecord(summaryQuery.error);
  if (completedDecision && queueReadRefused && !detailOnly) setCompletedDecision(null);
  const readStates = useTaskRequestReadStates();
  // Pages own row membership. After denial, carry the latest VOC source
  // projection across cached pages and the decision overlay.
  const items = React.useMemo(
    () =>
      (taskRequestsQuery.data?.pages.flatMap((page) => page.items) ?? []).flatMap((item) => {
        const overlay = completedDecision?.context === decisionContext &&
          completedDecision.overlayData === taskRequestsQuery.data &&
          completedDecision.item.id === item.id ? completedDecision.item : undefined;
        if (overlay && activeTab !== 'all' && overlay.status !== activeTab) return [];
        return [applyTaskRequestVocSource(overlay ?? item, readStates?.[taskRequestReadStateKey(item.id)])];
      }),
    [taskRequestsQuery.data, completedDecision, decisionContext, activeTab, readStates],
  );
  const { selectedId, linkMissing, setLocalSelectedId, selectRow, closePanel, markLinkMissing } =
    useTaskPanelSelection({
      selectedParam,
      items,
      context: [JSON.stringify([activeTab, reviewer, reviewerTeam]), managedSystem],
      onSelectionChange,
      autoSelect,
    });
  const setSelectedId = React.useCallback(
    (id: string | null) => {
      setCompletedDecision(null);
      if (id === null) closePanel();
      else selectRow(id);
    },
    [closePanel, selectRow],
  );
  const detailId = detailOnly ? selectedParam ?? null : selectedId;
  const listedItem = items.find((item) => item.id === selectedId);
  const confirmedListed = confirmedPages?.pages.flatMap((page) => page.items).find((item) => item.id === selectedId);
  const trackDetachedDenial = keepMissingSelection && !detailOnly;
  const readState = keepMissingSelection && detailId !== null
    ? readStates?.[taskRequestReadStateKey(detailId)] : undefined;
  const detachedReadDenied = trackDetachedDenial && readState?.denied === true;
  const canReadDetached = taskRequestsQuery.data !== undefined &&
    (listedItem === undefined || readState !== undefined);
  const approvalReceipt = completedDecision?.context === decisionContext &&
    completedDecision.retained && completedDecision.item.id === detailId ? completedDecision.item : undefined;
  const detailKey = detailOnly ? ['task-request', detailId, 'entry', entryId] : ['task-request', detailId];
  const selectedDetail = useQuery({
    queryKey: detailKey,
    queryFn: async ({ signal }) => {
      const id = detailId as string;
      const order = startTaskRequestRead();
      try {
        const item = await getTaskRequest(id, signal);
        if (!signal.aborted) recordTaskRequestReads(queryClient, [item], order, keepMissingSelection);
        return item;
      } catch (error) {
        if (
          keepMissingSelection && !signal.aborted && error instanceof ApiError &&
          (error.status === 404 || error.status === 403)
        ) {
          recordTaskRequestDenial(queryClient, id);
        }
        throw error;
      }
    },
    enabled: detailId !== null && (detailOnly || canReadDetached || approvalReceipt !== undefined),
    ...(detailOnly ? { gcTime: 0 } : {}),
    staleTime: detachedReadDenied || approvalReceipt !== undefined ? 0 : 30_000,
    retry: false,
  });
  const confirmedDetail = useQueryReadResult(selectedDetail, { queryKey: detailKey }).confirmed;
  const recoveredItem = readState?.denied === false ? readState.latest.item : undefined;
  const detailItem = selectedDetail.data ?? null;
  const availableItem = detailOnly ? detailItem : listedItem ?? detailItem;
  // Either read can acknowledge the receipt for display. Only the point read arms writes during the handoff.
  const approvalAnswer = [confirmedListed, confirmedDetail].find(
    (item) => item?.status === 'approved' || item?.status === 'converted',
  );
  const selectedItem = approvalReceipt
    ? applyTaskRequestVocSource(approvalAnswer ?? approvalReceipt, readState)
    : availableItem && (recoveredItem ?? availableItem);
  const scopeItem = recoveredItem ?? selectedDetail.data;
  const filteredOut =
    scopeItem?.id === detailId &&
    managedSystem !== undefined &&
    managedSystem !== 'all' &&
    scopeItem.primary_managed_system_id !== managedSystem;
  const unavailable =
    !selectedDetail.isFetching &&
    selectedDetail.error instanceof ApiError &&
    (selectedDetail.error.status === 404 ||
      (keepMissingSelection && selectedDetail.error.status === 403));
  const selectedMissing =
    detachedReadDenied || ((filteredOut || unavailable) && (detailOnly || listedItem === undefined));
  const selected =
    !linkMissing &&
    !(keepMissingSelection && selectedMissing) &&
    selectedId &&
    !(
      completedDecision?.context === decisionContext &&
      completedDecision.overlayData === taskRequestsQuery.data &&
      completedDecision.item.id === selectedId &&
      activeTab !== 'all' &&
      completedDecision.item.status !== activeTab &&
      !completedDecision.retained
    )
      ? selectedItem
      : null;
  React.useEffect(() => {
    if (selectedMissing && !keepMissingSelection) markLinkMissing();
  }, [selectedMissing, keepMissingSelection, markLinkMissing]);
  // Restore the tab from the same record the drawer can display.
  const restoredDetail = selected?.id === selectedParam ? selected : null;
  const followedParam = React.useRef({ param: selectedParam, consumed: false });
  React.useEffect(() => {
    followedParam.current = { param: selectedParam, consumed: false };
  }, [selectedParam]);
  // The router may still be settling the decision's own selection clear when the toast action navigates back
  // to the same id; the URL then never leaves that id, so the local close and the consumed tab follow would hold.
  const reopenRequest = React.useCallback(
    (id: string) => {
      setCompletedDecision(null);
      followedParam.current = { param: selectedParam, consumed: false };
      setLocalSelectedId(id);
    },
    [selectedParam, setLocalSelectedId],
  );
  React.useEffect(() => {
    if (
      selectedParam === undefined ||
      (followedParam.current.param === selectedParam && followedParam.current.consumed) ||
      selectedId !== selectedParam ||
      restoredDetail == null ||
      (managedSystem !== undefined &&
        managedSystem !== 'all' &&
        restoredDetail.primary_managed_system_id !== managedSystem)
    )
      return;
    // Consume even matching statuses and the all tab, so manual tab changes persist.
    followedParam.current = { param: selectedParam, consumed: true };
    const destination =
      TAB_ORDER.find((tab) => tab.value === restoredDetail.status)?.value ?? 'all';
    if (activeTab !== 'all' && activeTab !== destination) setActiveTab(destination);
  }, [selectedParam, selectedId, restoredDetail, managedSystem, activeTab]);

  const managedSystemsQuery = useQuery(managedSystemsCatalogQuery());

  const actorIds = React.useMemo(() => {
    const ids = new Set<string>();
    for (const item of [...items, ...(selected ? [selected] : [])]) {
      if (item.requester_actor_id) ids.add(item.requester_actor_id);
      if (item.reviewer_actor_id) ids.add(item.reviewer_actor_id);
      if (item.assigned_reviewer_actor_id) ids.add(item.assigned_reviewer_actor_id);
    }
    return [...ids];
  }, [items, selected]);
  const teamIds = React.useMemo(() => {
    const ids = new Set<string>();
    for (const item of [...items, ...(selected ? [selected] : [])]) {
      if (item.assigned_reviewer_team_id) ids.add(item.assigned_reviewer_team_id);
    }
    // The reviewer filter's team picker offers teams already known in context:
    // the current value and the scoped Managed System defaults.
    if (reviewerTeam) ids.add(reviewerTeam);
    const scoped =
      managedSystem !== undefined && managedSystem !== 'all'
        ? managedSystemsQuery.data?.items.find((system) => system.id === managedSystem)
        : undefined;
    if (scoped?.default_reviewer_team_id) ids.add(scoped.default_reviewer_team_id);
    if (scoped?.default_owner_team_id) ids.add(scoped.default_owner_team_id);
    const selectedSystem = selected
      ? managedSystemsQuery.data?.items.find(
          (system) => system.id === selected.primary_managed_system_id,
        )
      : undefined;
    if (selectedSystem?.default_owner_team_id) ids.add(selectedSystem.default_owner_team_id);
    return [...ids];
  }, [items, selected, reviewerTeam, managedSystem, managedSystemsQuery.data?.items]);
  const actorsQuery = useQuery({
    queryKey: ['actors-resolve', actorIds, teamIds] as const,
    queryFn: ({ signal }) => resolveActors({ actorIds, teamIds }, signal),
    enabled: actorIds.length > 0 || teamIds.length > 0,
    staleTime: 10 * 60 * 1000,
  });

  const names = React.useMemo<NameMaps>(() => {
    const actorsById: NameMaps['actorsById'] = {};
    for (const actor of actorsQuery.data?.actors ?? []) {
      actorsById[actor.id] = actor;
    }
    const managedSystemsById: NameMaps['managedSystemsById'] = {};
    for (const ms of managedSystemsQuery.data?.items ?? []) {
      managedSystemsById[ms.id] = {
        name: ms.name,
        ...(ms.default_reviewer_team_id
          ? { defaultReviewerTeamId: ms.default_reviewer_team_id }
          : {}),
        ...(ms.default_owner_team_id ? { defaultOwnerTeamId: ms.default_owner_team_id } : {}),
      };
    }
    const teamsById = Object.fromEntries(
      (actorsQuery.data?.teams ?? []).map((team) => [
        team.id,
        { name: team.name },
      ]),
    );
    return {
      actorsById,
      actorsPending: actorIds.length > 0 && actorsQuery.isPending,
      managedSystemsById,
      ...(Object.keys(teamsById).length > 0 ? { teamsById } : {}),
    };
  }, [
    actorIds.length,
    actorsQuery.data?.actors,
    actorsQuery.data?.teams,
    actorsQuery.isPending,
    managedSystemsQuery.data?.items,
  ]);

  const badgeQuery = reviewerFiltersActive ? filteredSummaryQuery : summaryQuery;
  const badgePage = badgeQuery.data?.page;
  const tabs = React.useMemo<ListToolbarTab[]>(
    () =>
      TAB_ORDER.map((tab) => {
        // #706 — counts are unknown until the read succeeds (covers pending,
        // error, and refetch-after-error without data); unknown must never
        // render as 0 (ListTabs renders badgeCount only when set).
        const base = {
          value: tab.value,
          label: tab.label,
          urgent: tab.value === 'pending_review',
        };
        if (badgePage?.status_counts === undefined) return base;
        const badgeCount =
          tab.value === 'all' ? badgePage.total : badgePage.status_counts[tab.value];
        if (badgeCount === undefined) return base;
        return {
          ...base,
          badgeCount,
        };
      }),
    [badgePage],
  );

  const shown = items;

  const isDecisionSessionCurrent = React.useMemo(() => captureApiSession(), []);
  const onDecisionComplete = React.useCallback(
    (updatedItem: TaskRequestDto) => {
      if (!isDecisionSessionCurrent()) return;
      recordTaskRequestDecision(queryClient, updatedItem);
      queryClient.setQueryData(['task-request', updatedItem.id], updatedItem);
      // Patch each cached status according to membership, retaining all-tab order.
      for (const query of queryClient
        .getQueryCache()
        .findAll({ queryKey: ['task-requests', managedSystem, 'pages'] })) {
        const tab = query.queryKey[3];
        queryClient.setQueryData<InfiniteData<ListTaskRequestsResponse>>(
          query.queryKey,
          (current) =>
            current
              ? {
                  ...current,
                  pages: current.pages.map((page) => ({
                    ...page,
                    items: page.items.flatMap((item) =>
                      item.id !== updatedItem.id
                        ? [item]
                        : tab === 'all' || tab === updatedItem.status
                          ? [updatedItem]
                          : [],
                    ),
                  })),
                }
              : current,
        );
      }
      // A late result may update caches, but cannot take a newer selection's focus.
      if (selectedId === updatedItem.id) {
        const index = items.findIndex((item) => item.id === updatedItem.id);
        const retained = updatedItem.status === 'approved';
        const nextRequestId = retained
          ? index >= 0
            ? (items[index + 1]?.id ?? items[index - 1]?.id ?? null)
            : (items[0]?.id ?? null)
          : null;
        const nextId =
          retained || activeTab === 'all' || activeTab === updatedItem.status
            ? updatedItem.id
            : (items[index + 1]?.id ?? items[index - 1]?.id ?? null);
        setCompletedDecision({
          item: updatedItem,
          context: decisionContext,
          originParam: selectedParam ?? null,
          selectionId: nextId,
          retained,
          nextRequestId,
          overlayData: queryClient.getQueryData<InfiniteData<ListTaskRequestsResponse>>([
            'task-requests',
            managedSystem,
            'pages',
            activeTab,
            ...(reviewer === undefined && reviewerTeam === undefined
              ? []
              : [reviewer, reviewerTeam, reviewer === 'me' ? meQuery.data?.actor.id : null]),
          ]),
        });
        if (nextId !== selectedId) {
          setLocalSelectedId(nextId);
          onSelectionChange?.(nextId, true);
        }
      }
      void queryClient.invalidateQueries({ queryKey: ['task-requests', managedSystem] });
    },
    [
      managedSystem,
      queryClient,
      isDecisionSessionCurrent,
      onSelectionChange,
      selectedId,
      items,
      activeTab,
      decisionContext,
      setLocalSelectedId,
      selectedParam,
      reviewer,
      reviewerTeam,
      meQuery.data?.actor.id,
    ],
  );

  const { fetchNextPage } = taskRequestsQuery;
  const recentlyApprovedRequestId =
    completedDecision?.context === decisionContext && completedDecision.retained
      ? completedDecision.item.id
      : null;
  const hasNextRequest =
    recentlyApprovedRequestId !== null &&
    (items.some((item) => item.id !== recentlyApprovedRequestId) || taskRequestsQuery.hasNextPage);
  const goToNextRequest = React.useCallback(async () => {
    if (recentlyApprovedRequestId === null) return;
    const preferred = completedDecision?.nextRequestId;
    const next =
      (preferred && items.some((item) => item.id === preferred) ? preferred : undefined) ??
      items.find((item) => item.id !== recentlyApprovedRequestId)?.id;
    if (next) {
      setSelectedId(next);
      return;
    }
    if (!taskRequestsQuery.hasNextPage) return;
    const result = await fetchNextPage();
    const nextItem = result.data?.pages
      .flatMap((page) => page.items)
      .find((item) => item.id !== recentlyApprovedRequestId);
    if (nextItem) setSelectedId(nextItem.id);
  }, [
    recentlyApprovedRequestId,
    completedDecision?.nextRequestId,
    items,
    taskRequestsQuery.hasNextPage,
    fetchNextPage,
    setSelectedId,
  ]);
  React.useEffect(() => {
    if (!completedDecision || completedDecision.context !== decisionContext) return;
    if (
      (selectedParam ?? null) !== completedDecision.originParam &&
      (selectedParam ?? null) !== completedDecision.selectionId
    ) {
      setCompletedDecision(null);
      return;
    }
    // Once the URL reached the advanced selection, the origin param is no longer in-flight:
    // navigating back to it (the approve toast action) is a fresh request, not this decision.
    if (
      (selectedParam ?? null) === completedDecision.selectionId &&
      completedDecision.originParam !== completedDecision.selectionId
    ) {
      setCompletedDecision({ ...completedDecision, originParam: completedDecision.selectionId });
      return;
    }
    if (completedDecision.retained) return;
    if (items.length === 0 && taskRequestsQuery.hasNextPage) {
      if (!taskRequestsQuery.isFetching && !taskRequestsQuery.isError)
        void fetchNextPage();
      return;
    }
    if (taskRequestsQuery.isFetching || !taskRequestsQuery.isSuccess) return;
    if (
      !items.some((item) => item.id === selectedId) &&
      (selectedId !== null || items.length > 0)
    ) {
      const nextId = items[0]?.id ?? null;
      setCompletedDecision({ ...completedDecision, selectionId: nextId });
      setLocalSelectedId(nextId);
      onSelectionChange?.(nextId, true);
    }
  }, [
    completedDecision,
    selectedParam,
    decisionContext,
    items,
    selectedId,
    taskRequestsQuery.isFetching,
    taskRequestsQuery.isSuccess,
    taskRequestsQuery.isError,
    taskRequestsQuery.hasNextPage,
    fetchNextPage,
    setLocalSelectedId,
    onSelectionChange,
  ]);

  return {
    activeTab,
    setActiveTab: (tab) => {
      setCompletedDecision(null);
      setActiveTab(tab);
    },
    hasItems: summaryQuery.isSuccess && (summaryQuery.data.page?.total ?? 0) > 0,
    selectedId,
    linkMissing: linkMissing || (keepMissingSelection && selectedMissing),
    detachedReadDenied,
    setSelectedId,
    tabs,
    shown,
    names,
    selected,
    confirmedSelected: selectedDetail.isError || detachedReadDenied ? undefined
      : detailOnly || approvalReceipt !== undefined ? confirmedDetail
      : confirmedListed ?? confirmedDetail,
    settledSelectedDetail: !detachedReadDenied && selectedDetail.isSuccess && !selectedDetail.isFetching
      ? recoveredItem ?? selectedDetail.data : undefined,
    retrySelectedDetail: selectedDetail.isError && !unavailable && !detachedReadDenied ? () => { void selectedDetail.refetch(); } : null,
    currentActorId: meQuery.data?.actor.id ?? null,
    currentRole: meQuery.data?.actor.role_level ?? null,
    confirmedRole: meQuery.confirmed?.actor.role_level ?? null,
    isLoading: taskRequestsQuery.isLoading || summaryQuery.isLoading,
    queueSettled:
      taskRequestsQuery.isSuccess &&
      !taskRequestsQuery.isFetching &&
      !taskRequestsQuery.isPlaceholderData,
    hasReadAnswer: taskRequestsQuery.data !== undefined,
    permissionDeniedError: isPermissionDenied(taskRequestsQuery.error ?? summaryQuery.error)
      ? { message: mapUnknownError(taskRequestsQuery.error ?? summaryQuery.error).message }
      : null,
    hasError:
      (taskRequestsQuery.error !== null && !taskRequestsQuery.isFetchNextPageError) ||
      summaryQuery.isError,
    queueReadRefused,
    refetch: () => {
      void taskRequestsQuery.refetch();
      void summaryQuery.refetch();
      if (reviewerFiltersActive) void filteredSummaryQuery.refetch();
    },
    onDecisionComplete,
    recentlyApprovedRequestId,
    hasNextRequest,
    goToNextRequest,
    reopenRequest,
    hasMore: taskRequestsQuery.hasNextPage,
    loadingMore: taskRequestsQuery.isFetchingNextPage,
    loadMoreError: taskRequestsQuery.isFetchNextPageError,
    loadMore: () => {
      void taskRequestsQuery.fetchNextPage();
    },
  };
}
