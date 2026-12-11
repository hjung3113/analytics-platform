import { addAbortListener } from 'node:events';

import type pg from 'pg';

import { dbOnClient } from './client.js';
import type { DrizzleTx } from './tx.js';

export type RunTransaction = <T>(work: (tx: DrizzleTx) => Promise<T>) => Promise<T>;

/** Bounds checkout and transaction work by the same signal. A COMMIT already sent can still land. */
export function transactionUntil(pool: pg.Pool, signal: AbortSignal): RunTransaction {
  return async work => {
    signal.throwIfAborted();
    let rejectCut!: (reason: unknown) => void;
    const cut = new Promise<never>((_resolve, reject) => { rejectCut = reject; });
    let checkedOut: pg.PoolClient | undefined;
    using _listener = addAbortListener(signal, () => {
      rejectCut(signal.reason);
      // Drop the connection immediately, including when a statement is still in flight.
      const client = checkedOut;
      checkedOut = undefined;
      client?.release(true);
    });

    const checkout = pool.connect();
    const client = await Promise.race([checkout, cut]).catch(error => {
      // pg-pool cannot cancel a queued checkout. Return any late client untouched.
      void checkout.then(late => late.release(), () => {});
      throw error;
    });
    if (signal.aborted) {
      client.release();
      signal.throwIfAborted();
    }
    checkedOut = client;
    try {
      const settled = dbOnClient(client).transaction(async tx => {
        signal.throwIfAborted();
        const result = await work(tx);
        signal.throwIfAborted();
        return result;
      });
      return await Promise.race([settled, cut]);
    } finally {
      const finished = checkedOut;
      checkedOut = undefined;
      finished?.release();
    }
  };
}
