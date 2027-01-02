import { rereadFailure, type RereadFailure } from '../../components/RereadFailedNotice';
import { isNextPageError, withdrawsPages, withdrawsRecord } from './read-retention';

/** One read of a list, as TanStack Query gives it. The paging fields belong to an infinite query. */
export interface ListRead {
  data?: unknown;
  error: unknown;
  isError: boolean;
  isPlaceholderData?: boolean;
  isFetching: boolean;
  fetchStatus?: 'fetching' | 'paused' | 'idle';
  errorUpdateCount: number;
  refetch: () => Promise<unknown>;
  hasNextPage?: boolean;
  isFetchingNextPage?: boolean;
  isFetchNextPageError?: boolean;
  fetchNextPage?: () => Promise<unknown>;
}

/** The permission check behind a list, `ScopedEmptyListPermission` of `useListDenial`. */
export interface ListGate {
  state: 'unchecked' | 'allowed' | 'checking' | 'error' | 'blocked';
  retry?: () => void;
}

export interface ListView {
  /** The one thing the list draws. `rows` without rows: loaded pages are empty and a next page can still hold some. While they are read again, `waiting`. */
  body: 'waiting' | 'failed' | 'refused' | 'empty' | 'rows';
  /** Why `failed`; null when the permission check failed. */
  error: unknown;
  /** Reads again exactly what made the body `failed`. */
  retry: () => void;
  /** No answer yet and the read waits for the network. */
  paused: boolean;
  /** The kept answer could not be read again: the one notice over it. */
  notice: RereadFailure | null;
  /** The next page control. `unavailable`: in place, but the whole re-read comes first. */
  more: { hasMore: boolean; loadingMore: boolean; failed: boolean; unavailable: boolean };
}

const pageFailed = (read: ListRead) =>
  (read.isFetchNextPageError === true || isNextPageError(read.error)) && read.data !== undefined && !withdrawsPages(read.error);
const readFailed = (read: ListRead) => read.error != null && !pageFailed(read);
const answered = (read: ListRead) =>
  read.data !== undefined && read.isPlaceholderData !== true && !(readFailed(read) && withdrawsRecord(read.error));

/** The server answered the current question with no rows. A later failure does not take that back; a placeholder never says it. */
export function answeredEmpty(reads: readonly ListRead[], rows: number): boolean {
  return rows === 0 && reads.every(answered);
}

/**
 * What a list shows (#5016). `reads` hold its rows, the paged one first. `companions` are further reads its content depends on, such as the
 * total that tells «no match» from «nothing yet». `rows` counts what would be drawn. `gate` hangs on `answeredEmpty`, never on a transport result.
 */
export function listView({ reads, companions = [], rows, gate = { state: 'unchecked' }, denied = false }: {
  reads: readonly [ListRead, ...ListRead[]];
  companions?: readonly ListRead[];
  rows: number;
  gate?: ListGate;
  denied?: boolean;
}): ListView {
  const [paged] = reads;
  const all = [...reads, ...companions];
  const failed = all.filter(readFailed);
  const unanswered = failed.filter((read) => !answered(read));
  const withdrawn = unanswered.some((read) => withdrawsRecord(read.error));
  const emptyPageFailed = rows === 0 && pageFailed(paged);
  // What a companion failed to say matters once the rows are known to be none.
  const underWay = reads.some((read) => !answered(read) && !readFailed(read));

  let body: ListView['body'];
  if (denied || gate.state === 'blocked') body = 'refused';
  else if (withdrawn) body = 'failed';
  else if (rows > 0) body = 'rows';
  else if (gate.state === 'error' || (unanswered.length > 0 && !underWay) || emptyPageFailed) body = 'failed';
  else if (gate.state === 'checking' || !all.every(answered)) body = 'waiting';
  else if (!paged.hasNextPage) body = 'empty';
  else body = paged.isFetching && paged.isFetchingNextPage !== true ? 'waiting' : 'rows';

  const drawn = body === 'rows' || body === 'empty';
  return {
    body,
    error: unanswered[0]?.error ?? (emptyPageFailed ? paged.error : null),
    retry: () => {
      if (gate.state === 'error') gate.retry?.();
      else if (unanswered.length > 0) for (const read of unanswered) void read.refetch();
      else if (emptyPageFailed) void paged.fetchNextPage?.();
    },
    paused: body === 'waiting' && all.some((read) => !answered(read) && read.fetchStatus === 'paused'),
    notice: drawn ? rereadFailure(...failed.filter((read) => answered(read) || companions.includes(read))) : null,
    more: {
      hasMore: drawn && paged.hasNextPage === true,
      loadingMore: paged.isFetchingNextPage === true,
      failed: pageFailed(paged),
      unavailable: readFailed(paged),
    },
  };
}
