import {
  type QueryClient,
  type QueryKey,
  type Updater,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';

import { isPermissionDenied } from './types';

/**
 * One workspace-admin read denial per feature session, shared by every list that needs the same admin authority
 * (permission grants, denies and request review). A 403 on any of them records it; only a read of one of them that
 * started after the denial and succeeded clears it. The marker lives in the query cache, so a session reset clears
 * it with everything else.
 */
const ADMIN_READ_DENIAL_KEY = ['permission-admin-read', 'denial'] as const;

type AdminReadDenial = { sequence: number };

// Orders read starts against denials; `Date.now()` cannot tell apart two events in the same millisecond.
let sequence = 0;

function denialOf(client: QueryClient): AdminReadDenial | undefined {
  return client.getQueryData<AdminReadDenial | null>(ADMIN_READ_DENIAL_KEY) ?? undefined;
}

function recordDenial(client: QueryClient): void {
  client.setQueryDefaults(ADMIN_READ_DENIAL_KEY, { gcTime: Infinity, staleTime: Infinity });
  sequence += 1;
  client.setQueryData<AdminReadDenial | null>(ADMIN_READ_DENIAL_KEY, { sequence });
}

export function isAdminReadDenied(client: QueryClient): boolean {
  return denialOf(client) !== undefined;
}

/** Re-renders when the denial is recorded or cleared. */
export function useAdminReadDenied(): boolean {
  const client = useQueryClient();
  const marker = useQuery<AdminReadDenial | null>({
    queryKey: ADMIN_READ_DENIAL_KEY,
    queryFn: () => denialOf(client) ?? null,
    initialData: () => denialOf(client) ?? null,
    enabled: false,
    gcTime: Infinity,
    staleTime: Infinity,
  });
  return marker.data !== null && marker.data !== undefined;
}

/**
 * Runs an admin list read. A denial empties this list's cached rows before the error reaches the query (TanStack
 * Query keeps `data` on error), and records the shared denial so the other admin lists hide theirs too.
 */
export async function readAdminList<T>(
  client: QueryClient,
  queryKey: QueryKey,
  empty: T,
  read: () => Promise<T>,
): Promise<T> {
  sequence += 1;
  const startedAt = sequence;
  try {
    const result = await read();
    const denial = denialOf(client);
    if (denial && startedAt > denial.sequence) client.setQueryData(ADMIN_READ_DENIAL_KEY, null);
    return result;
  } catch (error) {
    if (isPermissionDenied(error)) {
      client.setQueryData<T>(queryKey, empty);
      recordDenial(client);
    }
    throw error;
  }
}

/** A local write into an admin list (a returned or revoked row) that is dropped while reads are denied. */
export function writeAdminList<T>(client: QueryClient, queryKey: QueryKey, updater: Updater<T | undefined, T | undefined>): void {
  if (isAdminReadDenied(client)) return;
  client.setQueryData<T>(queryKey, updater);
}
