import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';

import { readAdminList, useWorkspaceAdmin } from '../../../lib/api/admin-read-denial';
import { type ResolveActorsResponse, resolveActors } from '../../../lib/api/actors';
import { fetchEveryAnalyticsAreaPage } from '../../../lib/api/analytics-areas-all';
import {
  fetchManagedSystemDefaultCandidates,
  fetchManagedSystemDefaultDiagnostics,
} from '../../../lib/api/managed-systems';
import { fetchPermissionRequestsAllViaClient } from '../../../lib/api/permission-reads';
import {
  type AnalyticsAreaDto,
  type ManagedSystemDto,
  fetchManagedSystems,
} from '../../../lib/api/registry-reads';
import { groupAreasByMs } from '../lib/groupAreasByMs.js';
import { refreshSaveRead } from '../../../lib/query/use-save-frame';

// Shared by string with other screens' ['managed-systems', …] queries; the
// prefix invalidate below also refreshes them. Do not rename or narrow.
export const managedSystemsQueryKey = ['managed-systems'] as const;
const registryWriteReads = [
  managedSystemsQueryKey, ['managed-system-default-diagnostics'], ['managed-system-default-candidates'],
] as const;

export function useManagedSystemsRegistry(includeArchived: boolean): {
  systems: ManagedSystemDto[];
  areasByMs: Map<string, AnalyticsAreaDto[]>;
  renderedAreaCount: number;
  resolved: ResolveActorsResponse | undefined;
  actorsPending: boolean;
  listKey: readonly [...typeof managedSystemsQueryKey, { includeArchived: boolean }];
  listQuery: {
    data: { items: ManagedSystemDto[]; total: number } | undefined;
    isPending: boolean;
    isSuccess: boolean;
    isError: boolean;
    isFetching: boolean;
    error: unknown;
    errorUpdateCount: number;
    refetch: () => Promise<{ data?: { items: ManagedSystemDto[]; total: number } | undefined; isError: boolean }>;
  };
  diagnosticsQuery: ReturnType<typeof useDefaultDiagnostics>;
  invalidate: () => Promise<void>;
  refreshRegistration: () => void;
} {
  const queryClient = useQueryClient();

  const listKey = [...managedSystemsQueryKey, { includeArchived }] as const;
  const listQuery = useQuery({
    queryKey: listKey,
    queryFn: ({ signal }) => fetchManagedSystems({ includeArchived, signal }),
    retry: false,
  });
  const areasQuery = useQuery({
    queryKey: ['analytics-areas', { includeArchived }] as const,
    queryFn: ({ signal }) => fetchEveryAnalyticsAreaPage({ includeArchived, signal }),
    retry: false,
  });

  const diagnosticsQuery = useDefaultDiagnostics();

  const systems = useMemo(() => listQuery.data?.items ?? [], [listQuery.data]);
  const areas = useMemo(() => areasQuery.data?.items ?? [], [areasQuery.data]);
  const areasByMs = useMemo(() => groupAreasByMs(areas, includeArchived), [areas, includeArchived]);
  const renderedAreaCount = useMemo(
    () => systems.reduce((count, system) => count + (areasByMs.get(system.id)?.length ?? 0), 0),
    [areasByMs, systems],
  );

  const ownerActorIds = useMemo(
    () => [
      ...new Set(
        systems
          .flatMap((m) => [m.default_owner_actor_id, m.default_reviewer_actor_id])
          .filter((v): v is string => !!v),
      ),
    ],
    [systems],
  );
  const ownerTeamIds = useMemo(
    () => [
      ...new Set(
        systems
          .flatMap((m) => [m.default_owner_team_id, m.default_reviewer_team_id])
          .filter((v): v is string => !!v),
      ),
    ],
    [systems],
  );
  const resolveQuery = useQuery({
    queryKey: ['actors-resolve', ownerActorIds, ownerTeamIds] as const,
    queryFn: ({ signal }) =>
      resolveActors({ actorIds: ownerActorIds, teamIds: ownerTeamIds }, signal),
    enabled: ownerActorIds.length > 0 || ownerTeamIds.length > 0,
    retry: false,
  });

  async function invalidate() {
    await Promise.all(registryWriteReads.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
  }

  return {
    systems,
    areasByMs,
    renderedAreaCount,
    resolved: resolveQuery.data,
    actorsPending: resolveQuery.isPending,
    listKey,
    listQuery: {
      data: listQuery.data,
      isPending: listQuery.isPending,
      isSuccess: listQuery.isSuccess,
      isError: listQuery.isError,
      isFetching: listQuery.isFetching || areasQuery.isFetching,
      error: listQuery.error,
      errorUpdateCount: listQuery.errorUpdateCount,
      refetch: () => listQuery.refetch(),
    },
    diagnosticsQuery,
    invalidate,
    refreshRegistration: () => refreshSaveRead(queryClient, ...registryWriteReads),
  };
}

/**
 * The page's pending permission-request count. Mount it above the `workspace.admin` gate so the shared admin-list
 * recovery owns its retry while the gate rechecks; every other registry read stays inside the gate body
 * (`useManagedSystemsRegistry`), so a gate close cancels it and a late answer cannot outlive the loss.
 */
export function useManagedSystemsRequestsCount(): number | undefined {
  const queryClient = useQueryClient();
  const admin = useWorkspaceAdmin();
  const requestsKey = ['permission-requests', 'all'] as const;
  const requestsQuery = useQuery({
    queryKey: requestsKey,
    queryFn: ({ signal }) => readAdminList(queryClient, requestsKey,
      () => fetchPermissionRequestsAllViaClient(signal), { signal }),
    enabled: admin.listEnabled,
    retry: false,
  });
  return admin.allowed && requestsQuery.isSuccess ? requestsQuery.data.count : undefined;
}

export function useRegistryActorOptions(managedSystemId: string | undefined, reviewer: boolean) {
  const query = useQuery({
    queryKey: ['managed-system-default-candidates', managedSystemId],
    queryFn: ({ signal }) => fetchManagedSystemDefaultCandidates(managedSystemId, signal),
    retry: false,
    staleTime: 0,
  });
  return { ...query, data: reviewer ? query.data?.reviewers : query.data?.owners };
}

export function useKnownOwnerTeam(
  knownTeamId: string | undefined,
): { id: string; name: string } | undefined {
  const teamQuery = useQuery({
    queryKey: ['actors-resolve', [], knownTeamId ? [knownTeamId] : []] as const,
    enabled: knownTeamId !== undefined,
    retry: false,
    queryFn: ({ signal }) => resolveActors({ teamIds: knownTeamId ? [knownTeamId] : [] }, signal),
  });
  return teamQuery.data?.teams[0];
}

function useDefaultDiagnostics() {
  return useQuery({
    queryKey: ['managed-system-default-diagnostics'],
    queryFn: ({ signal }) => fetchManagedSystemDefaultDiagnostics(signal),
    retry: false,
  });
}
