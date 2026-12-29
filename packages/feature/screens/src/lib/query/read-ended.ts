import type { UseQueryResult } from '@tanstack/react-query';

/**
 * True once the query has finished its current read: not pending and not fetching or paused.
 * Use for one-shot actions that must wait until a read (including a warm-cache or offline read) has ended.
 */
export function readEnded(read: Pick<UseQueryResult, 'isPending' | 'fetchStatus'>): boolean {
  return !read.isPending && read.fetchStatus === 'idle';
}
