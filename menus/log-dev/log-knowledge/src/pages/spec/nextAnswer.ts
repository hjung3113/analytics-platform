import type { QueryState } from '@ap/kernel';

/** What a read showed when it was asked again. */
export type HeldAnswer = Pick<QueryState<unknown>, 'response'> & { completedAt?: number | null };

/**
 * Whether a read asked again has settled on another answer than the `held` one (#3930). `refetch` returns nothing and may join a read that is
 * already running, and `status` can still say `done` over the held answer just after the call, so the answer itself is compared.
 */
export const isNextAnswer = (held: HeldAnswer, read: HeldAnswer & Pick<QueryState<unknown>, 'status'>): boolean =>
  read.status === 'done' && read.response !== null && (read.response !== held.response || read.completedAt !== held.completedAt);
