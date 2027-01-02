import { isCancelledError, notifyManager, type Query, type QueryClient, type QueryKey } from '@tanstack/react-query';

import type { MeResponse } from '../api/me-query';
import { isApiPathId } from '../api/path-id';
import type { PermissionCheckResponse } from '../api/permission-reads';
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

/** What the server calls a right the reader lacks. Any other reason, such as `not_reporter`, is about the record that was asked for. */
const READER_REASONS: ReadonlySet<unknown> = new Set([
  'role_required', 'no_grant', 'explicit_deny', 'grant_revoked', 'grant_expired', 'workspace_mismatch',
]);

/**
 * Whether a refusal says something about the reader, and so about every other answer, or only about one record. The reason decides. Without
 * one, a path that names a record speaks of that record, and a read of a whole list speaks of the reader.
 */
function refusesReader(error: unknown): boolean {
  if (httpStatus(error) !== 403) return false;
  if (!(error instanceof ApiError)) return true;
  const reason = error.detail?.reason;
  if (error.code === 'permission.scope_required' || READER_REASONS.has(reason)) return true;
  return reason === undefined && !error.path?.split('/').some(isApiPathId);
}

/**
 * Cache entries no read filled: this browser wrote them, they hold nothing the server said, and a refusal takes none of them. They outlive
 * their readers, which is how `own-entries.node.test.ts` finds one that is not named here.
 */
export const OWN_ENTRIES: readonly (readonly string[])[] = [
  ['workspace-admin-session'], ['surveys', 'results-read-denial'], ['inbox-read-state'], ['task-request-read-denial'],
];

/** The session identity has a check of its own. */
function isOwn({ meta, queryKey }: Query): boolean {
  return meta?.sessionIdentity === true || OWN_ENTRIES.some((key) => key.every((part, index) => queryKey[index] === part));
}

/** Answers about what the reader may do, by the head of their key. They are no content: they never start the cache again. */
const PERMISSION_KEYS: ReadonlySet<unknown> = new Set(['permission-check', 'permission-scope', 'managed-system-scope']);
const isPermission = ({ queryKey }: Query) => PERMISSION_KEYS.has(queryKey[0]);

/** One record, as a detail read answers it: bare, or with the order of its read. A read of another shape says so in its `meta`. */
function isRecord({ meta, state: { data } }: Query): boolean {
  if (meta?.openRecord === true) return data !== undefined;
  const record = (data as { data?: unknown } | undefined)?.data ?? data;
  return typeof record === 'object' && record !== null && 'id' in record;
}

/**
 * The server newly refused the reader some content, so the cache starts again (#5016), whatever the key and whenever the answer came: every
 * read under way ends, every answer goes, and what is on the screen is asked again. `sources` are the reads that brought the refusal. They,
 * the browser's own entries and content that is already gone are left alone, and that is what makes the reads come to rest. Only a read of
 * a source that is still under way ends and is asked again: it may carry an answer from before the refusal.
 *
 * A shown permission answer, and an open record because typed text lives in it, stay in place while they are asked again, and go with their
 * last reader until then. Their own answer counts as on any other day.
 */
function startAgain(client: QueryClient, { refusedAs, unconfirmed }: ReadRetention, sources: readonly Query[], refusal: string): void {
  const hash = sources[0]?.queryHash;
  if (hash === undefined || refusedAs.get(hash) === refusal) return;
  refusedAs.set(hash, refusal);
  notifyManager.batch(() => {
    const again: Query[] = [];
    for (const query of client.getQueryCache().getAll()) {
      const { data, fetchStatus } = query.state;
      const permission = isPermission(query);
      const underWay = fetchStatus !== 'idle';
      if (isOwn(query) || (!permission && !underWay && data === undefined)) continue;
      if (sources.includes(query)) {
        if (underWay && query.getObserversCount() > 0) again.push(query);
        continue;
      }
      const active = query.isActive();
      if (query.getObserversCount() > 0 && (underWay || active)) again.push(query);
      if (active && (permission || isRecord(query))) unconfirmed.add(query);
      else clearAnswer(client, query);
    }
    for (const query of again) {
      // A fetch joins a read under way that has no data yet, so that read ends first.
      void query.cancel({ silent: true });
      query.setState({ fetchStatus: 'idle' });
      void query.fetch().catch(() => undefined);
    }
  });
}

/** The server explained empty lists: this check says the reader may not read them. They stay as they are, under that decision. */
export function noteListDenial(client: QueryClient, checkKey: QueryKey, emptyLists: readonly QueryKey[]): void {
  const retention = retentionByClient.get(client);
  const sources = [checkKey, ...emptyLists].flatMap((queryKey) => client.getQueryCache().find({ queryKey, exact: true }) ?? []);
  if (retention) startAgain(client, retention, sources, 'denied');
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
  /** Answers from before a refusal that stay in place and that their own read has not confirmed yet. They are not kept after their last reader. */
  unconfirmed: WeakSet<Query>;
  /** By query hash, so it outlives the entry: what a read was last refused as. The same refusal again is no news. */
  refusedAs: Map<string, string>;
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
  const retention: ReadRetention = { confirmedUpdates, starts: new WeakMap(), unconfirmed: new WeakSet(), refusedAs: new Map(), revision: 0, subscribers: new Set() };
  retentionByClient.set(client, retention);

  cache.subscribe((event) => {
    const { query } = event;
    // An emptied cache is the end of a session.
    if (event.type === 'removed' && cache.getAll().length === 0) retention.refusedAs.clear();
    // The read of a leaving reader is cancelled, and that puts back the answer from before it (FSC-08).
    if (event.type === 'observerRemoved' && query.getObserversCount() === 0 && retention.unconfirmed.delete(query)) clearAnswer(client, query);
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
        retention.unconfirmed.delete(query);
        // The same «no» of a check again is no news.
        if ((data as Partial<PermissionCheckResponse> | null)?.decision?.allow !== false) retention.refusedAs.delete(query.queryHash);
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
      if (refusesReader(error) && !isPermission(query)) {
        const { code, detail } = error instanceof ApiError ? error : { code: '', detail: undefined };
        startAgain(client, retention, [query], `${code} ${String(detail?.reason)}`);
      } else retention.refusedAs.delete(query.queryHash);
      if (isRoleRequired(error)) {
        const identity = cache.getAll().find((entry) => entry.meta?.sessionIdentity === true);
        const role = (identity?.state.data as MeResponse | undefined)?.actor?.role_level;
        if (identity && (role === 'admin' || role === 'developer')) {
          void identity.fetch(undefined, { cancelRefetch: false }).catch(() => undefined);
        }
      }
      return;
    }
    if (action.type !== 'error') return;
    retention.refusedAs.delete(query.queryHash);
    if (!request?.page) errors.set(query, error);
  });
}

/**
 * Clears a cached answer and ends any running or paused read on that query.
 * Observed queries are reset in place; unobserved queries are dropped, destroyed and removed from the cache.
 */
export function clearAnswer(client: QueryClient, query: Query): void {
  if (query.getObserversCount() > 0) {
    query.reset();
    return;
  }
  dropAnswer(query);
  query.destroy();
  client.getQueryCache().remove(query);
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
