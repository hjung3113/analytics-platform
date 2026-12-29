import { QueryCache, QueryClient, type QueryKey } from '@tanstack/react-query';
import type { ApiResponse, EntityAuditPage } from '@ap/contracts';
import type { CursorMore, CursorMoreError } from '../audit/cursor-pages';
import { jsonHash } from '../json-hash';
import type { RefusalTarget } from '../platform/hierarchy-refresh';

export type ReadResult<T, R extends ApiResponse<T> = ApiResponse<T>> = { response: R; notSent?: true };
export type QueryAnswer<T> = ReadResult<T> & { request: number; refusalTarget?: RefusalTarget };

type AuditRead =
  | { status: 'denied'; after: number; more: CursorMore }
  | { status: 'reopened'; after: number };

/**
 * The Kernel's internal query client (ADR-0086). One per `PlatformProvider` or isolated preview, stable for its lifetime:
 * a mounted observer stays bound to its first client. It is passed to `useQuery(options, client)` explicitly, so it is not the client a menu or
 * feature-screen `QueryClientProvider` sees, and no TanStack type leaves `@ap/kernel`.
 */
export type QueryEngine = {
  client: QueryClient;
  /** `${adapterEpoch}:${revision}:${userId}` — index 1 of every Kernel query key. */
  gen: string;
  auditReads: ReturnType<typeof createAuditReads>;
};

export function createQueryEngine(client: QueryClient, gen: string): QueryEngine {
  return { client, gen, auditReads: createAuditReads(client) };
}

const committedEngines = new WeakMap<QueryClient, QueryEngine>();

export function commitQueryEngine(engine: QueryEngine): void {
  committedEngines.set(engine.client, engine);
  removeOtherGenerations(engine.client, engine.gen);
}

/** One store per session generation, independent of observer lifetime and query cache GC. */
function createAuditReads(client: QueryClient) {
  const reads = new Map<string, AuditRead>();
  const listeners = new Set<() => void>();
  const cache = client.getQueryCache();
  const notify = () => listeners.forEach(listener => listener());
  return {
    get: (hash: string) => reads.get(hash),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    deny(hash: string, after: number, error: CursorMoreError) {
      if (reads.get(hash)?.status === 'denied') return;
      const more = Object.freeze<CursorMore>({ status: 'error', load: () => undefined, error, last: null });
      reads.set(hash, { status: 'denied', after, more });
      // Reset in place to discard cached pages and cancel an older first-page read without a refetch.
      cache.get(hash)?.reset();
      notify();
    },
    accept(hash: string, answer: QueryAnswer<EntityAuditPage>) {
      const read = reads.get(hash);
      if (read?.status !== 'denied' || answer.request <= read.after || answer.response.outcome !== 'ok') return;
      // Keep only the request boundary so paused observers cannot replay a pre-denial answer on recovery.
      reads.set(hash, { status: 'reopened', after: read.after });
      notify();
    },
  };
}

export function createQueryClient(gcTime = 5 * 60 * 1000, acceptRefusal?: (response: ApiResponse<unknown>, target: RefusalTarget) => void): QueryClient {
  const client = new QueryClient({
    queryCache: new QueryCache({
      // Fetch success keeps reaching the committed store while Suspense hides the Provider.
      onSuccess(data, query) {
        if (query.queryKey[0] === 'audit') {
          const engine = committedEngines.get(client);
          if (engine && query.queryKey[1] === engine.gen) {
            engine.auditReads.accept(query.queryHash, data as QueryAnswer<EntityAuditPage>);
          }
        } else if (acceptRefusal) {
          // Only envelope reads attach a dispatch target. Other cache entries can hold null or unwrapped data.
          const answer = data as QueryAnswer<unknown> | null;
          if (answer?.refusalTarget && answer.response) {
            acceptRefusal(answer.response, answer.refusalTarget);
          }
        }
      },
    }),
    defaultOptions: {
      queries: {
        staleTime: 0,
        gcTime,
        retry: false,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        structuralSharing: false,
        // A record field named `constructor` makes TanStack's `hashKey` throw (#3247).
        queryKeyHashFn: jsonHash,
      },
    },
  });
  return client;
}

/** Drops every query of another session generation, so old data leaves memory in the commit that renders the new one. */
export function removeOtherGenerations(client: QueryClient, gen: string): void {
  client.removeQueries({ predicate: query => query.queryKey[1] !== gen });
}

/**
 * A write bump supersedes every `menu` query of those endpoints (ADR-0086): cancel first (aborts an in-flight read and
 * reverts to the prior state, so a pending initial read cannot win with its pre-write snapshot), then invalidate (active
 * ones refetch with the prior data kept; inactive ones turn stale; disabled observers are not refetched). The invalidation
 * uses `cancelRefetch: false` so a request started after the cancel (a group Retry) is shared, not aborted again.
 */
export function invalidateEndpoints(client: QueryClient, endpointIds: readonly string[]): void {
  const predicate = (query: { queryKey: QueryKey }) => query.queryKey[0] === 'menu' && endpointIds.includes(query.queryKey[2] as string);
  void client.cancelQueries({ predicate }).then(() => client.invalidateQueries({ predicate }, { cancelRefetch: false }));
}

/**
 * Provider lifetime of the client: `mount()` (online/focus wiring, so offline-paused requests resume — no
 * `QueryClientProvider` does it for us) and the one cancel rule: a pending (fetching or paused) query with no enabled observer left is cancelled.
 */
export function startQueryEngine(client: QueryClient): () => void {
  client.mount();
  const stop = client.getQueryCache().subscribe(event => {
    if (event.type !== 'observerRemoved' && event.type !== 'observerOptionsUpdated' && event.type !== 'observerAdded') return;
    const { query } = event;
    if (query.state.fetchStatus !== 'idle' && !query.observers.some(observer => observer.options.enabled !== false)) {
      void client.cancelQueries({ queryKey: query.queryKey, exact: true });
    }
  });
  return () => { stop(); client.unmount(); };
}
