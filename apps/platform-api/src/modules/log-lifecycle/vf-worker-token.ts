import type { Tx } from '../../db/tx.js';
import { HttpError } from '../../lib/errors.js';

import type { WorkerCaller } from './queue-service.js';

export type VfWorkerCaller = WorkerCaller & { tokenId: string };
export type WorkerTokenCheck = (tokenId: string, tx: Tx) => Promise<boolean>;

export async function requireActiveVfWorkerToken(check: WorkerTokenCheck, tokenId: string, tx: Tx): Promise<void> {
  if (!(await check(tokenId, tx))) throw new HttpError('auth.token_invalid', 'API token is not valid');
}
