import { isCancelledError, type Query, type QueryClient } from '@tanstack/react-query';

import type { MeResponse } from '../api/me-query';
import { ApiError } from '../api/types';
import { UnauthenticatedError } from '../api/unauthenticated';

/** Both the feature API and the bridge's system reads carry their HTTP status on the error. */
function httpStatus(error: unknown): number | undefined {
  return error instanceof Error && 'status' in error && typeof error.status === 'number'
    ? error.status
    : undefined;
}

/** A 401, in either form the reads throw it. */
function isUnauthenticated(error: unknown): boolean {
  return error instanceof UnauthenticatedError || httpStatus(error) === 401;
}

/**
 * For `retry`: asking again would get the same answer, a 401 included. A timeout (408), a limiter (429), a 5xx, a malformed answer and a
 * network error may pass. Whether the record leaves the screen is another question: `withdrawsRecord`.
 */
export function isFinalAnswer(error: unknown): boolean {
  if (isUnauthenticated(error)) return true;
  const status = httpStatus(error);
  return status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429;
}

/**
 * For the cache and the screen: the server answered that this reader may not have the record, because it is gone or refused. A 401 is about
 * the session, not about the record: it only starts the host's session check, and the host clears the cache if the session is over (CPBR-24).
 * Until then the content and any typed text stay. `isLostRead` of `@ap/contracts` cannot be used here: it reads the outcome of an adapter
 * envelope, and these reads throw an `ApiError` with an HTTP status.
 */
export function withdrawsRecord(error: unknown): boolean {
  return isFinalAnswer(error) && !isUnauthenticated(error);
}

/** A refused next page takes the loaded pages along only when it speaks of the reader or the list; a bad cursor does not. */
export function withdrawsPages(error: unknown): boolean {
  const status = httpStatus(error);
  return status === 403 || status === 404;
}

const nextPageErrors = new WeakSet<object>();

/** TanStack Query forgets that an error came from a next page as soon as the whole list is read again; the error itself still says so. */
export function isNextPageError(error: unknown): boolean {
  return error instanceof Error && nextPageErrors.has(error);
}

/**
 * The permission gate a list read stands behind. Declare it as the `meta` of every query the server answers behind that gate, and on no
 * other: a 403 to one of them withdraws them all, mounted, cached or under way. A missing role closes the gate for every Managed System, any other refusal
 * only for the one that was asked. A detail read has a gate of its own.
 */
export function behindGate(gate: 'tasks' | 'task-requests' | 'findings' | 'milestones', managedSystemId: string | undefined) {
  return { permissionGate: { gate, managedSystemId: managedSystemId ?? 'all' } };
}

type GateMeta = Partial<ReturnType<typeof behindGate>> | undefined;

function withdrawGate(client: QueryClient, refused: Query, error: Error): void {
  const closed = (refused.meta as GateMeta)?.permissionGate;
  if (!closed) return;
  const everySystem = isRoleRequired(error);
  for (const query of client.getQueryCache().getAll()) {
    const own = (query.meta as GateMeta)?.permissionGate;
    if (query === refused || own?.gate !== closed.gate || query.state.error === error) continue;
    // Nothing to withdraw. A refusal written here would count as asked and let a disabled query be refetched.
    if (query.state.data === undefined && query.state.fetchStatus === 'idle') continue;
    if (everySystem || own.managedSystemId === closed.managedSystemId) settleRefused(query, error);
  }
}

function isRoleRequired(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403 && error.detail?.reason === 'role_required';
}

type ReadRequest = {
  page: boolean;
  started: number;
  previousUpdate: number | undefined;
};

type ReadRetention = {
  confirmedUpdates: WeakMap<Query, number>;
  starts: WeakMap<Query, { fullStart: number; answers: WeakMap<object, number> }>;
  revision: number;
  subscribers: Set<() => void>;
};

const retentionByClient = new WeakMap<QueryClient, ReadRetention>();
let order = 0;

/** Read starts and write acknowledgements can occur in the same clock tick. */
export function nextReadOrder(): number {
  return ++order;
}

export function readProvenance(client: QueryClient) {
  return retentionByClient.get(client);
}

export function ownsReadRetention(client: QueryClient): boolean {
  return retentionByClient.has(client);
}

/** A manual cache write changes the displayed value, but cannot confirm it. */
export function hasFetchedAnswer(client: QueryClient, hash: string): boolean {
  const retention = retentionByClient.get(client);
  if (!retention) return true;
  const query = client.getQueryCache().get(hash);
  return query !== undefined && retention.confirmedUpdates.get(query) === query.state.dataUpdateCount;
}

/** Retire a refused response at the cache, for all readers of the key and future mounts. */
export function retireRefusedAnswers(client: QueryClient): void {
  if (ownsReadRetention(client)) return;
  const cache = client.getQueryCache();
  const requests = new WeakMap<Query, ReadRequest>();
  const confirmedUpdates = new WeakMap<Query, number>();
  const errors = new WeakMap<Query, Error>();
  const retention: ReadRetention = { confirmedUpdates, starts: new WeakMap(), revision: 0, subscribers: new Set() };
  retentionByClient.set(client, retention);

  cache.subscribe((event) => {
    const { query } = event;
    if (event.type !== 'updated') return;
    const { action } = event;
    const request = requests.get(query);
    if (action.type === 'fetch') {
      requests.set(query, {
        page: Boolean(query.state.fetchMeta?.fetchMore),
        started: nextReadOrder(),
        previousUpdate: confirmedUpdates.get(query),
      });
      return;
    }
    if (action.type === 'success') {
      const { data } = query.state;
      let reader = retention.starts.get(query);
      if (!action.manual) {
        requests.delete(query);
        if (request && !request.page) {
          reader = { fullStart: request.started, answers: reader?.answers ?? new WeakMap() };
          retention.starts.set(query, reader);
        }
      }
      if (reader && typeof data === 'object' && data !== null) {
        const { fullStart, answers } = reader;
        const previous = answers.get(data);
        answers.set(data, fullStart);
        // Structural sharing can keep the previous object after a successful full read.
        if (!action.manual && previous !== fullStart) {
          retention.revision += 1;
          for (const notify of retention.subscribers) notify();
        }
      }
      if (action.manual) {
        confirmedUpdates.delete(query);
        const error = errors.get(query);
        if (error) query.setState({ status: 'error', error });
        return;
      }
      errors.delete(query);
      if (!request) return;
      const update = query.state.dataUpdateCount;
      if (!request.page || confirmedUpdates.get(query) === update - 1) {
        confirmedUpdates.set(query, update);
      }
      return;
    }

    if (action.type === 'error') {
      requests.delete(query);
      if (request?.page) nextPageErrors.add(action.error);
    }
    if (action.type === 'setState' && 'data' in action.state && action.state.data === undefined) retention.starts.delete(query);
    const error = action.type === 'error' || action.type === 'failed' ? action.error
      : action.type === 'setState' && action.state.status === 'error' ? action.state.error : undefined;
    if (isCancelledError(error)) {
      if (error.revert && request?.previousUpdate === query.state.dataUpdateCount) {
        confirmedUpdates.set(query, request.previousUpdate);
      }
      return;
    }
    if (!error || (action.type === 'setState' && error === errors.get(query))) return;
    if (withdrawsRecord(error)) {
      if (query.state.fetchMeta?.fetchMore && !withdrawsPages(error)) return;
      if (action.type === 'failed') {
        settleRefused(query, error);
        return;
      }
      confirmedUpdates.delete(query);
      errors.delete(query);
      if (action.type === 'error') dropAnswer(query);
      if (httpStatus(error) === 403) withdrawGate(client, query, error);
      if (isRoleRequired(error)) {
        const identity = cache.getAll().find((entry) => entry.meta?.sessionIdentity === true);
        const role = (identity?.state.data as MeResponse | undefined)?.actor?.role_level;
        if (identity && (role === 'admin' || role === 'developer')) {
          void identity.fetch(undefined, { cancelRefetch: false }).catch(() => undefined);
        }
      }
      return;
    }
    if (action.type === 'error' && !request?.page) errors.set(query, error);
  });
}

export type CachedAnswer = Pick<Query, 'state' | 'setState'>;

/** Takes the answer out of a cached query and leaves the query to its observers. A success without data is no state, so it becomes pending. */
export function dropAnswer(query: CachedAnswer): void {
  query.setState({ data: undefined, fetchMeta: null, ...(query.state.status === 'success' ? { status: 'pending' as const } : {}) });
}

/**
 * Ends the read of a query and writes the refusal as its outcome, in one step. Until a read has settled, TanStack Query can put back the
 * state from before it (an observer that leaves cancels with `revert`), and that state holds the withdrawn answer. A silent cancel settles
 * the read, so nothing is left to put back, whoever leaves, returns or asks next.
 */
export function settleRefused(query: Query, error: unknown): void {
  const refusal = error instanceof Error ? error : new Error(String(error));
  void query.cancel({ silent: true });
  query.setState({
    data: undefined,
    status: 'error',
    error: refusal,
    errorUpdatedAt: Date.now(),
    errorUpdateCount: query.state.errorUpdateCount + 1,
    fetchStatus: 'idle',
    fetchMeta: null,
    fetchFailureCount: 0,
    fetchFailureReason: null,
  });
}
