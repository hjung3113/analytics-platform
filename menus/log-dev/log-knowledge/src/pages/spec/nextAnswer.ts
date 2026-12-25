import { useLayoutEffect } from 'react';
import type { QueryState } from '@ap/kernel';

/** What a read showed when it was asked again. */
export type HeldAnswer = Pick<QueryState<unknown>, 'response'> & { completedAt?: number | null };
type Running = Pick<QueryState<unknown>, 'status' | 'cancel'>;
type Read = HeldAnswer & Running;

export const heldAnswer = ({ response, completedAt }: HeldAnswer): HeldAnswer => ({ response, completedAt: completedAt ?? null });
/** One answer is its response and when it came: a server may give the same content twice. */
export const isSameAnswer = (a: HeldAnswer, b: HeldAnswer): boolean => a.response === b.response && (a.completedAt ?? null) === (b.completedAt ?? null);

/**
 * Whether a read is on its way, or queued offline: asking it again would only join it, so a check waits for it first. A read queued over an answer
 * it keeps says `done`; the Kernel gives `cancel` exactly while an open read is on its way or queued.
 */
export const isRunning = ({ status, cancel }: Running): boolean => status === 'loading' || status === 'refreshing' || cancel !== undefined;

/**
 * Whether a read asked again has settled on another answer than the `held` one (#3930). `refetch` returns nothing and may join a read that is
 * already running, and `status` can still say `done` over the held answer just after the call, so the answer itself is compared. While the read
 * is asked once more, on its way or queued, its answer is not final.
 */
export const isNextAnswer = (held: HeldAnswer, read: Read): boolean => read.status === 'done' && !isRunning(read) && read.response !== null && !isSameAnswer(read, held);

/** Stops the reads of a check once it has ended, however it did, or its editor closed: the Kernel rejects what they answer after that. */
export function useStopEnded(stop: AbortController | undefined): void {
  useLayoutEffect(() => stop && (() => stop.abort()), [stop]);
}
