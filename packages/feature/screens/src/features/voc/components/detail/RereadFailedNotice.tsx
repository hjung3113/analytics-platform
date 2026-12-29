import type { UseQueryResult } from '@tanstack/react-query';
import * as React from 'react';
import { ReadAgainButton, RereadFailedNotice, type RereadFailure } from '../../../../components/RereadFailedNotice';
import type { ReadRereadFailure } from '../../../../lib/query/use-read';

export { ReadAgainButton, RereadFailedNotice, type RereadFailure };

export type RereadQuery = Pick<UseQueryResult<unknown>, 'isError' | 'isFetching' | 'errorUpdateCount' | 'refetch'> & {
  reread?: ReadRereadFailure<unknown> | null | undefined;
};

/** The failure of the reads behind a detail that is on screen, or null when none of them failed. */
export function rereadFailure(...reads: RereadQuery[]): RereadFailure | null {
  const failed = reads.filter((read) => read.reread != null || read.isError);
  if (failed.length === 0) return null;
  return {
    count: reads.reduce((sum, read) => sum + (read.reread?.count ?? read.errorUpdateCount), 0),
    retrying: failed.some((read) => read.reread?.retrying ?? read.isFetching),
    onRetry: () => {
      for (const read of failed) {
        if (read.reread != null) read.reread.onRetry();
        else void read.refetch();
      }
    },
  };
}

/**
 * The same for a detail that is not on screen because its first read failed: `onRetry` asks again for each of `reads` that failed.
 * It is `retrying` until all of them answered. TanStack Query puts a read without an answer back to pending when it runs again, so the
 * query alone cannot tell a retry from a first load. `id` is the record: a retry does not carry over to the next one.
 */
export function useReadAgain(
  id: string,
  ...reads: Pick<UseQueryResult<unknown>, 'data' | 'isError' | 'errorUpdateCount' | 'refetch'>[]
): RereadFailure {
  const [retryingId, setRetryingId] = React.useState<string | null>(null);
  return {
    count: reads.reduce((sum, read) => sum + read.errorUpdateCount, 0),
    retrying: retryingId === id,
    onRetry: () => {
      setRetryingId(id);
      const failed = reads.filter((read) => read.isError || read.data === undefined);
      void Promise.all(failed.map((read) => read.refetch())).then(() => {
        setRetryingId((current) => (current === id ? null : current));
      });
    },
  };
}
