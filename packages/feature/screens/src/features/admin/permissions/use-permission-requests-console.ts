import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';

import { readAdminList, useWorkspaceAdmin } from '../../../lib/api/admin-read-denial';
import {
  type AdminPermissionRequestRow,
  fetchPermissionRequestsAllViaClient,
} from '../../../lib/api/permission-reads';
import { isPermissionDenied } from '../../../lib/api/types';
import { useWorkspaceActors } from '../../../lib/cross-system/useWorkspaceActors';

import { managedSystemsCatalogQuery } from '../../../lib/cross-system/useManagedSystemNames';
import { managedSystemLabels } from '../../../lib/format/managed-system-label';
import { useHostSearchWriter } from '../../../lib/host/useHostSearchWriter';
import { type ReviewTab, validatePermissionRequestsSearch } from './permission-requests-search.js';
import type { SystemNamesRead } from './permission-request-decision-form';
import { permissionRequestsReviewKey } from './useDecidePermissionRequest.js';
import { aggregatePermissionRequests } from '../../../lib/copy/permission-groups';

const REQUESTS_PATH = '/admin/permissions/requests';
// One identity while the list is absent, so the reconcile effect's dependency does not change on every render.
const NO_REQUESTS: AdminPermissionRequestRow[] = [];

/**
 * `autoSelect` (default `true`) keeps the standalone rule: the first visible request is selected on the first
 * reconcile and on a tab change. The platform bridge passes `false`: selection comes from the URL only, a stale one is
 * still dropped.
 */
export function usePermissionRequestsConsole({
  autoSelect = true,
}: { autoSelect?: boolean } = {}): {
  allRequests: AdminPermissionRequestRow[];
  visibleRequests: AdminPermissionRequestRow[];
  activeTab: ReviewTab;
  selected: AdminPermissionRequestRow | null;
  selectedId: string | null;
  actorNames: Record<string, string>;
  managedSystemNames: Record<string, string>;
  approvalSystemNames: Record<string, string>;
  systemNamesRead: SystemNamesRead;
  isPending: boolean;
  isError: boolean;
  isDenied: boolean;
  handleTabChange: (next: ReviewTab) => void;
  handleSelect: (id: string) => void;
  handleClose: () => void;
} {
  const { search, write } = useHostSearchWriter(REQUESTS_PATH, validatePermissionRequestsSearch);
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: permissionRequestsReviewKey,
    queryFn: ({ signal }) =>
      readAdminList(queryClient, permissionRequestsReviewKey, { requests: [], count: 0 }, () =>
        fetchPermissionRequestsAllViaClient({ status: 'all', signal }),
      { signal }),
    retry: false,
  });
  const actors = useWorkspaceActors({ retry: false, staleTime: 0 });
  const actorNames = Object.fromEntries(
    (actors.actors ?? []).map((actor) => [actor.id, actor.display_name]),
  );
  const managedSystemsQuery = useQuery({ ...managedSystemsCatalogQuery(), retry: false });
  const managedSystemNames: Record<string, string> = {};
  const approvalSystemNames: Record<string, string> = {};
  const systems = managedSystemsQuery.data?.items ?? [];
  const labels = managedSystemLabels(systems);
  for (const { id, name, slug } of systems) {
    managedSystemNames[id] = name;
    if (name && slug) approvalSystemNames[id] = labels.get(id) ?? name;
  }
  // Tab + selection are URL state; `pending` is the default tab (omitted).
  const activeTab: ReviewTab = search.tab ?? 'pending';
  const selectedId = search.selected ?? null;
  const hasAppliedInitialSelection = React.useRef(false);
  const admin = useWorkspaceAdmin();
  const denied = (!admin.pending && !admin.failed && !admin.allowed) || isPermissionDenied(query.error);
  const allRequests = aggregatePermissionRequests(admin.allowed ? (query.data?.requests ?? NO_REQUESTS) : NO_REQUESTS);
  const visibleRequests =
    activeTab === 'all'
      ? allRequests
      : allRequests.filter((request) => request.status === activeTab);
  const matchesSelection = (request: (typeof allRequests)[number]) => request.batchItems.some(item => item.id === selectedId);
  const selected = allRequests.find(matchesSelection) ?? null;

  function handleTabChange(next: ReviewTab): void {
    // Existing selection rule: keep the selection if it is visible in the new
    // tab, else select the first visible request (autoSelect), else none — in
    // one write.
    const nextVisible =
      next === 'all' ? allRequests : allRequests.filter((request) => request.status === next);
    const selectionIsVisible =
      selectedId !== null && nextVisible.some(matchesSelection);
    const nextSelectedId = selectionIsVisible
      ? selectedId
      : autoSelect
        ? (nextVisible[0]?.id ?? null)
        : null;
    write((prev) => {
      const { tab: _tab, selected: _selected, ...rest } = prev;
      return {
        ...rest,
        ...(next !== 'pending' ? { tab: next } : {}),
        ...(nextSelectedId !== null ? { selected: nextSelectedId } : {}),
      };
    });
  }

  function handleSelect(id: string): void {
    write((prev) => ({ ...prev, selected: id }));
  }

  function handleClose(): void {
    write(({ selected: _selected, ...rest }) => rest);
  }

  React.useEffect(() => {
    // Reconcile only against successfully loaded data: a failed/loading list
    // must never clear a deep-linked selection. Tab-change selection is decided
    // in handleTabChange (atomic push); URL-driven tab changes (Back, deep
    // links) are NOT re-selected here so history restores the exact prior UI.
    if (!query.isSuccess || !admin.allowed) return;

    if (selectedId !== null && !visibleRequests.some(request => request.batchItems.some(item => item.id === selectedId))) {
      // A refetch can move the selected request to another status tab. Keep its
      // detail/draft mounted so the revision-safe stale review can reconcile it.
      if (
        hasAppliedInitialSelection.current &&
        allRequests.some(request => request.batchItems.some(item => item.id === selectedId))
      )
        return;
      // Stale/mismatched selection. On the very first reconcile (a deep link
      // whose selection is not in the tab) fall back to the first visible
      // request like the original UI; afterwards drop only a missing record.
      const fallbackId =
        autoSelect && !hasAppliedInitialSelection.current ? (visibleRequests[0]?.id ?? null) : null;
      hasAppliedInitialSelection.current = true;
      write(
        ({ selected: _selected, ...rest }) =>
          fallbackId === null ? rest : { ...rest, selected: fallbackId },
        { replace: true },
      );
      return;
    }

    if (!hasAppliedInitialSelection.current) {
      hasAppliedInitialSelection.current = true;
      const firstVisibleId = visibleRequests[0]?.id;
      if (autoSelect && selectedId === null && firstVisibleId !== undefined) {
        write((prev) => ({ ...prev, selected: firstVisibleId }), { replace: true });
      }
    }
  }, [allRequests, autoSelect, admin.allowed, query.isSuccess, selectedId, visibleRequests, write]);

  return {
    allRequests,
    visibleRequests,
    activeTab,
    selected,
    selectedId,
    actorNames,
    managedSystemNames,
    approvalSystemNames,
    systemNamesRead: { isFetching: managedSystemsQuery.isFetching, retry: () => void managedSystemsQuery.refetch() },
    isPending: !denied && (admin.pending || (admin.allowed && query.isPending)),
    isError: admin.failed || query.isError,
    isDenied: denied,
    handleTabChange,
    handleSelect,
    handleClose,
  };
}
