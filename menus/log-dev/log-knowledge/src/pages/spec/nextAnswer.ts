import type { QueryState } from '@ap/kernel';

/** What a read showed when it was asked again. */
export type HeldAnswer = Pick<QueryState<unknown>, 'response'> & { completedAt?: number | null };
type Read = HeldAnswer & Pick<QueryState<unknown>, 'status'>;

export const heldAnswer = ({ response, completedAt }: HeldAnswer): HeldAnswer => ({ response, completedAt: completedAt ?? null });
/** One answer is its response and when it came: a server may give the same content twice. */
export const isSameAnswer = (a: HeldAnswer, b: HeldAnswer): boolean => a.response === b.response && (a.completedAt ?? null) === (b.completedAt ?? null);

/**
 * Whether a read asked again has settled on another answer than the `held` one (#3930). `refetch` returns nothing and may join a read that is
 * already running, and `status` can still say `done` over the held answer just after the call, so the answer itself is compared.
 */
export const isNextAnswer = (held: HeldAnswer, read: Read): boolean => read.status === 'done' && read.response !== null && !isSameAnswer(read, held);

/** Whether a read is on its way, or queued offline: asking it again would only join it, so a check waits for it first. */
export const isRunning = ({ status }: Pick<Read, 'status'>): boolean => status === 'loading' || status === 'refreshing';
