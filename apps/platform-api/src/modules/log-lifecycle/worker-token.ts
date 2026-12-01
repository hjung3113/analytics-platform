import type { Tx } from '../../db/tx.js';
import { HttpError } from '../../lib/errors.js';

import type { WorkerCaller } from './queue-service.js';

/** A worker call as the routes hand it over: always a token call, so the token id is known. */
export type TokenWorkerCaller = WorkerCaller & { tokenId: string };
export type WorkerTokenCheck = (tokenId: string, tx: Tx) => Promise<boolean>;

/**
 * Re-judges the worker's token on the call's own transaction. Every worker write calls it after the last lock it waited on and
 * before its first write: a token revoked or expired during the wait answers 401 and the transaction writes nothing (#3431).
 */
export async function requireActiveWorkerToken(check: WorkerTokenCheck, tokenId: string, tx: Tx): Promise<void> {
  if (!(await check(tokenId, tx))) throw new HttpError('auth.token_invalid', 'API token is not valid');
}
