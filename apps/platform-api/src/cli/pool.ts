import pg from 'pg';

import { attachPoolErrorListener } from '../db/client.js';

/**
 * Pool error listener of an operator command. It keeps an otherwise unhandled pool or client error from ending the process
 * with the raw error and stack. A failed query still rejects, and the command handles that.
 */
export const reportedByQuery = (): void => {};

/** A pool for a command that does not use `createDb`. */
export function createCliPool(config: pg.PoolConfig): pg.Pool {
  const pool = new pg.Pool(config);
  attachPoolErrorListener(pool, reportedByQuery);
  return pool;
}
