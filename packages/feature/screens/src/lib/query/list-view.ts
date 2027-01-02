import type { RefetchOptions } from '@tanstack/react-query';

import { readAgain, rereadFailure, type RereadFailure } from '../../components/RereadFailedNotice';
import { isNextPageError, withdrawsPages, withdrawsRecord } from './read-retention';
import type { PagedRead, ReadResult } from './use-read';

/** One read of a list, as TanStack Query gives it. The paging fields belong to an infinite query. */
export interface ListRead {
  data?: unknown;
  error: unknown;
  isError: boolean;
  isPlaceholderData?: boolean;
  isFetching: boolean;
  fetchStatus?: 'fetching' | 'paused' | 'idle';
  errorUpdateCount: number;
  refetch: (options?: RefetchOptions) => Promise<unknown>;
  hasNextPage?: boolean;
  isFetchingNextPage?: boolean;
  isFetchNextPageError?: boolean;
  fetchNextPage?: () => Promise<unknown>;
}

/** A confirming read (`useCheckQuery`, `useCheckInfiniteQuery`), as a list takes it. */
export const asListRead = (read: ReadResult<unknown> & Partial<PagedRead<unknown>>): ListRead => {
  const { shown, failed, rereadFailed, error, isFetching, fetchStatus, errorUpdateCount, refetch } = read;
  return {
    data: shown, isError: failed || rereadFailed, error, isFetching, fetchStatus, errorUpdateCount, refetch,
    ...(read.fetchNextPage && {
      hasNextPage: read.hasNextPage === true, isFetchingNextPage: read.isFetchingNextPage === true,
      isFetchNextPageError: read.isFetchNextPageError === true, fetchNextPage: read.fetchNextPage,
    }),
  };
};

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
  /** Reads again what made the body `failed`, and every failed read beside it. */
  retry: () => void;
  /** No answer yet and the read waits for the network. */
  paused: boolean;
  /** The kept answer could not be read again: the one notice over it. */
  notice: RereadFailure | null;
  /** The next page control. `unavailable`: in place, but the list is read again, or has to be, first. */
  more: { hasMore: boolean; loadingMore: boolean; failed: boolean; unavailable: boolean };
}

/** The whole read runs or waits for the network, not its next page. */
const readingAgain = (read: ListRead) =>
  (read.fetchStatus === undefined ? read.isFetching : read.fetchStatus !== 'idle') && read.isFetchingNextPage !== true;
const pageFailed = (read: ListRead) =>
  (read.isFetchNextPageError === true || isNextPageError(read.error)) && read.data !== undefined && !withdrawsPages(read.error);
const readFailed = (read: ListRead) => read.error != null && !pageFailed(read);
const toldBeside = (reads: readonly ListRead[]) => reads.filter((read) => readFailed(read) && !withdrawsRecord(read.error));
const answered = (read: ListRead) =>
  read.data !== undefined && read.isPlaceholderData !== true && !(readFailed(read) && withdrawsRecord(read.error));

/** The server answered the current question with no rows. A later failure does not take that back; a placeholder never says it. */
export function answeredEmpty(reads: readonly ListRead[], rows: number): boolean {
  return rows === 0 && reads.every(answered);
}

/**
 * What a list shows (#5016). `reads` hold its rows, the paged one first. `companions` are further reads its content depends on, such as the
 * total that tells «no match» from «nothing yet». `beside` are reads it shows next to them, such as tab counts: they never decide the body, but
 * their failure is told and asked again like any other. `rows` counts what would be drawn. `gate` hangs on `answeredEmpty`, never on a transport result.
 */
export function listView({ reads, companions = [], beside = [], rows, gate = { state: 'unchecked' }, denied = false }: {
  reads: readonly [ListRead, ...ListRead[]];
  companions?: readonly ListRead[];
  beside?: readonly ListRead[];
  rows: number;
  gate?: ListGate;
  denied?: boolean;
}): ListView {
  const [paged] = reads;
  const all = [...reads, ...companions];
  const failed = all.filter(readFailed);
  const besideFailed = toldBeside(beside);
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
      else if (unanswered.length === 0 && emptyPageFailed) void paged.fetchNextPage?.();
      readAgain([...(gate.state === 'error' ? [] : unanswered), ...besideFailed]);
    },
    paused: body === 'waiting' && all.some((read) => !answered(read) && read.fetchStatus === 'paused'),
    notice: drawn ? rereadFailure(...failed.filter((read) => answered(read) || companions.includes(read)), ...besideFailed) : null,
    more: {
      hasMore: drawn && paged.hasNextPage === true,
      loadingMore: paged.isFetchingNextPage === true,
      failed: pageFailed(paged),
      unavailable: readFailed(paged) || readingAgain(paged),
    },
  };
}

/** The one notice over several lists on one screen, such as the columns of a board: it speaks for each that kept what it showed, and asks only those again. */
export function sharedNotice(views: readonly Pick<ListView, 'notice'>[], beside: readonly ListRead[] = []): RereadFailure | null {
  const failures = [...views.map((view) => view.notice), rereadFailure(...toldBeside(beside))].filter((failure) => failure !== null);
  return failures.length === 0 ? null : {
    count: failures.reduce((sum, failure) => sum + failure.count, 0),
    retrying: failures.some((failure) => failure.retrying),
    onRetry: () => { for (const failure of failures) failure.onRetry(); },
  };
}
