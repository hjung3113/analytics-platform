import { useState } from 'react';

import { withdrawsRecord } from './refused-read';

/** `answered` holds through a failed or running re-read: the answer is in the cache until a refusal takes it out. */
export type ReadOutcome = 'waiting' | 'answered' | 'refused' | 'failed';

export interface OutcomeRead {
  data: unknown;
  isError: boolean;
  error: unknown;
  /** Failures so far. With it, a refusal is also told when the next read starts before the refusal was drawn. */
  errorUpdateCount?: number;
}

/**
 * What a read last said about `target`. TanStack Query forgets the error of a query without data as soon as it reads again, so the last
 * failure is kept here: `waiting` is only the time before the first outcome in this mount, and a re-read never returns to it. A failure
 * from before the mount is not an outcome of the read that runs now, so it counts as `waiting`.
 * Only a refusal takes an answer out of the cache and counts as a failure: an answer that is gone with a higher count was refused.
 */
export function useReadOutcome(read: OutcomeRead, target: string): ReadOutcome {
  const [last, setLast] = useState<{ target: string; failure: 'refused' | 'failed' | null; answeredAt: number | null }>({ target, failure: null, answeredAt: null });
  const count = read.errorUpdateCount ?? 0;
  let { failure, answeredAt } = last.target === target ? last : { failure: null, answeredAt: null };
  if (read.data !== undefined) failure = null;
  else if (read.isError) failure = withdrawsRecord(read.error) ? 'refused' : 'failed';
  else if (answeredAt !== null && count > answeredAt) failure = 'refused';
  answeredAt = read.data !== undefined ? count : null;
  if (last.target !== target || last.failure !== failure || last.answeredAt !== answeredAt) setLast({ target, failure, answeredAt });
  if (read.data !== undefined) return 'answered';
  return failure ?? 'waiting';
}
