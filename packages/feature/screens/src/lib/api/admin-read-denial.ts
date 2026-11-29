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
 * (permission grants, denies, request review and department rules). A 403 on any of them records it; only a read of one of them that
 * started after the denial and succeeded clears it. The marker lives in the query cache, so a session reset clears
 * it with everything else.
 */
const ADMIN_READ_DENIAL_KEY = ['permission-admin-read', 'denial'] as const;

type AdminReadDenial = { sequence: number };

// Orders read starts against denials; `Date.now()` cannot tell apart two events in the same millisecond.
let sequence = 0;

type AdminListSession = {
  /** Every admin list read in this client, with its empty value, so one denial can empty all of them. */
  lists: Map<string, { queryKey: QueryKey; empty: unknown }>;
  /** The latest denial, kept after recovery: a read that started before it never caches its result. */
  lastDenial: number;
};

const sessions = new WeakMap<QueryClient, AdminListSession>();

function sessionOf(client: QueryClient): AdminListSession {
  let session = sessions.get(client);
  if (!session) {
    session = { lists: new Map(), lastDenial: 0 };
    sessions.set(client, session);
  }
  return session;
}

function denialOf(client: QueryClient): AdminReadDenial | undefined {
  return client.getQueryData<AdminReadDenial | null>(ADMIN_READ_DENIAL_KEY) ?? undefined;
}

function recordDenial(client: QueryClient): void {
  const session = sessionOf(client);
  // Every admin list needs the same authority, so every cached snapshot from before the denial goes, not only the
  // denied one: a later recovery on one list must not bring another list's old rows back.
  for (const { queryKey, empty } of session.lists.values()) client.setQueryData(queryKey, empty);
  client.setQueryDefaults(ADMIN_READ_DENIAL_KEY, { gcTime: Infinity, staleTime: Infinity });
  sequence += 1;
  session.lastDenial = sequence;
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
 * Runs an admin list read. A denial empties every admin list's cached rows before the error reaches the query
 * (TanStack Query keeps `data` on error) and records the shared denial. A read that started before a denial resolves
 * to the empty value, so its late result cannot repopulate a list either.
 */
export async function readAdminList<T>(
  client: QueryClient,
  queryKey: QueryKey,
  empty: T,
  read: () => Promise<T>,
): Promise<T> {
  const session = sessionOf(client);
  session.lists.set(JSON.stringify(queryKey), { queryKey, empty });
  sequence += 1;
  const startedAt = sequence;
  try {
    const result = await read();
    if (startedAt < session.lastDenial) return empty;
    if (denialOf(client)) client.setQueryData(ADMIN_READ_DENIAL_KEY, null);
    return result;
  } catch (error) {
    if (isPermissionDenied(error)) recordDenial(client);
    throw error;
  }
}

/** A local write into an admin list (a returned or revoked row) that is dropped while reads are denied. */
export function writeAdminList<T>(client: QueryClient, queryKey: QueryKey, updater: Updater<T | undefined, T | undefined>): void {
  if (isAdminReadDenied(client)) return;
  client.setQueryData<T>(queryKey, updater);
}
