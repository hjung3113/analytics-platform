// The permission check of every screen, fetched through `client.ts` (`fetchPermissionCheckViaClient`) and without the `../api` barrel
// the platform bridge graph bans. `usePermissionCheck` has the same query key but keeps the former answer when a check is refused.

import { type QueryFunctionContext, type UseQueryOptions } from '@tanstack/react-query';
import { useCheckQuery } from '../query/use-read';

import { fetchPermissionCheckViaClient, type PermissionCheckResponse } from '../api/permission-reads';
import { withdrawOnRefusal } from '../query/refused-read';

export interface UsePermissionCheckArgs {
  capability: string;
  managedSystemId?: string;
}

/** Root of every permission-check query key; invalidate with it to drop all point checks. */
export const permissionCheckRootKey = ['permission-check'] as const;

export function permissionCheckQueryKey(args: UsePermissionCheckArgs) {
  return [...permissionCheckRootKey, args.capability, args.managedSystemId ?? null] as const;
}

export function permissionCheckQueryOptions(args: UsePermissionCheckArgs) {
  return {
    queryKey: permissionCheckQueryKey(args),
    queryFn: ({ signal }: QueryFunctionContext) =>
      fetchPermissionCheckViaClient(args.capability, {
        ...(args.managedSystemId !== undefined ? { managedSystemId: args.managedSystemId } : {}),
        signal,
      }),
    retry: false as const,
    staleTime: 30_000,
    // A refused check takes the former answer with it for every reader of the key; a passing failure or a 401 keeps it.
    behavior: withdrawOnRefusal<PermissionCheckResponse>(),
  };
}

export function usePermissionCheckBridge(
  args: UsePermissionCheckArgs,
  { denialIdentity, ...options }: Pick<UseQueryOptions<PermissionCheckResponse>, 'enabled' | 'refetchOnWindowFocus'> &
    { denialIdentity?: readonly (string | number)[] } = {},
) {
  const query = permissionCheckQueryOptions(args);
  return useCheckQuery<PermissionCheckResponse>({
    ...query, enabled: true, ...options,
    ...(denialIdentity && {
      // Denials need a check that starts after they arrive, even if a point check is in flight.
      queryKey: [...query.queryKey, ...denialIdentity],
      placeholderData: () => undefined,
    }),
  });
}
