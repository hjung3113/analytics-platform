// `GET /permission-requests/scope-candidates` (ADR-0154 decision 5): the Scope catalog's sites and rooms with the
// caller's coverage for one capability. The only source of ungranted room names; screens never derive them from the session.
// Its own module so the bridge 권한 요청 page reaches it without the `.` barrel.

import {
  type PermissionScopeCatalogCandidate,
  permissionScopeCandidatesResponseSchema,
} from '@ap/feature-shared';
import { useQuery } from '@tanstack/react-query';

import { apiRequest } from './client';

export type { PermissionScopeCatalogCandidate };

/** The common prefix: invalidating it refreshes the candidates of every capability. */
export const permissionScopeCandidatesKey = ['permission-requests', 'scope-candidates'] as const;

export async function fetchPermissionScopeCandidates(
  capability: string,
  signal?: AbortSignal,
): Promise<PermissionScopeCatalogCandidate[]> {
  const response = await apiRequest(
    'GET',
    // `scope.read` is the server's default, so its address stays without the parameter.
    capability === 'scope.read'
      ? '/permission-requests/scope-candidates'
      : `/permission-requests/scope-candidates?capability=${encodeURIComponent(capability)}`,
    permissionScopeCandidatesResponseSchema,
    signal ? { signal } : {},
  );
  return response.data.sites;
}

export function usePermissionScopeCandidates(capability: string, enabled = true) {
  return useQuery({
    queryKey: [...permissionScopeCandidatesKey, capability],
    queryFn: ({ signal }) => fetchPermissionScopeCandidates(capability, signal),
    enabled,
    retry: false,
    staleTime: 30_000,
  });
}
