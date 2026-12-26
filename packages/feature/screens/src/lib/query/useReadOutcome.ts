import { useState } from 'react';

import { withdrawsRecord } from './refused-read';

/** `answered` holds through a failed or running re-read: the answer is in the cache until a refusal takes it out. */
export type ReadOutcome = 'waiting' | 'answered' | 'refused' | 'failed';

export interface OutcomeRead {
  data: unknown;
  isError: boolean;
  error: unknown;
}

/**
 * What a read last said about `target`. TanStack Query forgets the error of a query without data as soon as it reads again, so the last
 * failure is kept here: `waiting` is only the time before the first outcome in this mount, and a re-read never returns to it. A failure
 * from before the mount is not an outcome of the read that runs now, so it counts as `waiting`.
 */
export function useReadOutcome(read: OutcomeRead, target: string): ReadOutcome {
  const [last, setLast] = useState<{ target: string; failure: 'refused' | 'failed' | null }>({ target, failure: null });
  let failure = last.target === target ? last.failure : null;
  if (read.data !== undefined) failure = null;
  else if (read.isError) failure = withdrawsRecord(read.error) ? 'refused' : 'failed';
  if (last.target !== target || last.failure !== failure) setLast({ target, failure });
  if (read.data !== undefined) return 'answered';
  return failure ?? 'waiting';
}
