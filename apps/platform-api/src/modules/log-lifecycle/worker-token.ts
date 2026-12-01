import type { Db } from '../../db/client.js';
import type { Tx } from '../../db/tx.js';
import { HttpError } from '../../lib/errors.js';
import { isTransactionAborted } from '../../lib/pg-unique-violation.js';

import type { WorkerCaller } from './queue-service.js';
import { AttemptNotSucceededError, LeaseLostError } from './worker-refusals.js';

/** A worker call as the routes hand it over: always a token call, so the token id is known. */
export type TokenWorkerCaller = WorkerCaller & { tokenId: string };
export type WorkerTokenCheck = (tokenId: string, tx: Tx) => Promise<boolean>;

/** Judges the worker's token on the call's own transaction: a token revoked or expired answers 401 and the transaction rolls back. */
export async function requireActiveWorkerToken(check: WorkerTokenCheck, tokenId: string, tx: Tx): Promise<void> {
  if (!(await check(tokenId, tx))) throw new HttpError('auth.token_invalid', 'API token is not valid');
}

const UNTOUCHED = Symbol('untouched');
/** The result of a worker transaction that executed no DML and waited on no lock (see `createWorkerWrite`). */
export interface Untouched<T> {
  readonly [UNTOUCHED]: true;
  readonly value: T;
}
/** Marks a result whose transaction wrote nothing and waited on nothing, so it needs no final token judgment (#3431 F10). */
export const untouched = <T>(value: T): Untouched<T> => ({ [UNTOUCHED]: true, value });
const isUntouched = <T>(result: T | Untouched<T>): result is Untouched<T> =>
  typeof result === 'object' && result !== null && UNTOUCHED in result;

/** A refusal the work answers on its own; the token is judged first so a revoked token keeps its 401 ahead of 404/409. */
const isDomainRefusal = (error: unknown) =>
  error instanceof HttpError || error instanceof LeaseLostError || error instanceof AttemptNotSucceededError;

/**
 * The one transaction boundary of every log-lifecycle worker write (#3431). The token is judged as the LAST statement of the
 * transaction, after every lock the work waited on (request and attempt rows, the Round owner, Actor and token foreign keys of its
 * inserts and audit rows), so a token revoked or expired during any of those waits answers 401 and nothing is written. Isolation
 * stays READ COMMITTED: the final read sees a revocation committed while the work waited.
 *
 * - A domain refusal of the work is answered 401 instead when the token is no longer active; any other error (a database error,
 *   after which the transaction is aborted) is rethrown untouched, and so is a refusal the work mapped from a database error.
 * - `untouched(value)` skips the judgment. Only for a transaction that executed no DML, waited on no lock and returns no object
 *   data: an empty claim poll.
 */
export function createWorkerWrite(deps: { db: Db; tokenIsActive: WorkerTokenCheck }) {
  return function workerWrite<T>(caller: TokenWorkerCaller, work: (tx: Tx) => Promise<T | Untouched<T>>): Promise<T> {
    return deps.db.transaction(async (tx) => {
      let result: T | Untouched<T>;
      try {
        result = await work(tx);
      } catch (error) {
        if (isDomainRefusal(error)) {
          try {
            await requireActiveWorkerToken(deps.tokenIsActive, caller.tokenId, tx);
          } catch (judgment) {
            // A refusal mapped from a database error left the transaction aborted: it writes nothing, so its answer stands.
            if (isTransactionAborted(judgment)) throw error;
            throw judgment;
          }
        }
        throw error;
      }
      if (isUntouched(result)) return result.value;
      await requireActiveWorkerToken(deps.tokenIsActive, caller.tokenId, tx);
      return result;
    });
  };
}
