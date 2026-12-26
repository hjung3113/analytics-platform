import type { UseQueryResult } from '@tanstack/react-query';
import { RereadFailedNotice, type RereadFailure } from '../../../../components/RereadFailedNotice';

export { RereadFailedNotice, type RereadFailure };

/** The failure of the reads behind a detail that is on screen, or null when none of them failed. */
export function rereadFailure(
  ...reads: Pick<UseQueryResult<unknown>, 'isError' | 'isFetching' | 'errorUpdateCount' | 'refetch'>[]
): RereadFailure | null {
  const failed = reads.filter((read) => read.isError);
  if (failed.length === 0) return null;
  return {
    count: reads.reduce((sum, read) => sum + read.errorUpdateCount, 0),
    retrying: failed.some((read) => read.isFetching),
    onRetry: () => {
      for (const read of failed) void read.refetch();
    },
  };
}
