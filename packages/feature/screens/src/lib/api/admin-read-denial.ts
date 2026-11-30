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

function cacheId(queryKey: QueryKey): string {
  return JSON.stringify(queryKey);
}

function recordDenial(client: QueryClient, deniedKey: QueryKey): void {
  const session = sessionOf(client);
  const denied = cacheId(deniedKey);
  // Every admin list needs the same authority, so every cached snapshot from before the denial goes, not only the
  // denied one: a later recovery on one list must not bring another list's old rows back. The denied read empties its
  // own data (TanStack Query keeps `data` on error). The others go back to pending: `reset()` also cancels a read in
  // flight without restoring its pre-read rows, and pending is not mistaken for a confirmed empty list.
  for (const [id, { queryKey, empty }] of session.lists) {
    if (id === denied) client.setQueryData(queryKey, empty);
    else client.getQueryCache().find({ queryKey, exact: true })?.reset();
  }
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
 * Registers a cache entry that holds admin-list rows outside a list read (such as rows a write returned), so a denial
 * clears it with the lists.
 */
export function registerAdminCache(client: QueryClient, queryKey: QueryKey, empty: unknown): void {
  sessionOf(client).lists.set(cacheId(queryKey), { queryKey, empty });
}

const WRITE_EPOCH_KEY = ['permission-admin-read', 'epoch'] as const;

/** One object per feature session: a session reset clears the cache, and the next read creates a new one. */
function epochOf(client: QueryClient): object {
  let epoch = client.getQueryData<object>(WRITE_EPOCH_KEY);
  if (!epoch) {
    epoch = {};
    client.setQueryDefaults(WRITE_EPOCH_KEY, { gcTime: Infinity, staleTime: Infinity });
    client.setQueryData(WRITE_EPOCH_KEY, epoch);
  }
  return epoch;
}

/** Taken when an admin write starts; see `isCurrentAdminWrite`. */
export type AdminWriteFence = { epoch: object; denial: number };

export function adminWriteFence(client: QueryClient): AdminWriteFence {
  return { epoch: epochOf(client), denial: sessionOf(client).lastDenial };
}

/**
 * Whether a write's returned rows may enter the admin caches: the same feature session and no denial since the write
 * started. A late acknowledgement after a session reset or a denial would otherwise add rows to another session's list.
 */
export function isCurrentAdminWrite(client: QueryClient, fence: AdminWriteFence): boolean {
  return fence.epoch === epochOf(client) && fence.denial === sessionOf(client).lastDenial && !isAdminReadDenied(client);
}

export type AdminListReadOptions<T> = {
  /** The query's signal: a cancelled read changes no shared state (a newer read owns the outcome). */
  signal?: AbortSignal;
  /** Applied only to a result this read accepts (not to the empty value a pre-denial read resolves to). */
  accept?: (result: T) => T;
};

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
  options: AdminListReadOptions<T> = {},
): Promise<T> {
  const { signal, accept = (result: T) => result } = options;
  const session = sessionOf(client);
  const own = cacheId(queryKey);
  session.lists.set(own, { queryKey, empty });
  sequence += 1;
  const startedAt = sequence;
  try {
    const result = await read();
    // A cancelled read's result is discarded by the query, so it must not lift the denial or restart other reads.
    if (signal?.aborted) return result;
    if (startedAt < session.lastDenial) return empty;
    if (denialOf(client)) {
      client.setQueryData(ADMIN_READ_DENIAL_KEY, null);
      // The other lists were left pending (or denied) by the denial: read them again now that the authority is back.
      for (const [id, entry] of session.lists) {
        if (id !== own) void client.resetQueries({ queryKey: entry.queryKey, exact: true });
      }
    }
    return accept(result);
  } catch (error) {
    if (isPermissionDenied(error) && !signal?.aborted) recordDenial(client, queryKey);
    throw error;
  }
}

/** A local write into an admin list (a returned or revoked row) that is dropped while reads are denied. */
export function writeAdminList<T>(client: QueryClient, queryKey: QueryKey, updater: Updater<T | undefined, T | undefined>): void {
  if (isAdminReadDenied(client)) return;
  client.setQueryData<T>(queryKey, updater);
}
