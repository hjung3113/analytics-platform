import type { Pool, PoolClient } from 'pg';
import { expect, vi } from 'vitest';

import { defined } from './defined.js';

export type Lock = readonly [sql: string, args: readonly unknown[]];
export const LOCK_OBSERVATION_MS = 3_000;

/** Run a scenario while the named PostgreSQL lock is held, with observable handoffs. */
export async function whileLockHeld<T>(
  pool: Pool,
  [sql, args]: Lock,
  run: (lock: {
    client: PoolClient;
    waitForBlocked: (count: number) => Promise<void>;
    release: () => Promise<void>;
    commit: () => Promise<void>;
  }) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let released = false;
  const end = async (statement: 'commit' | 'rollback') => {
    if (released) return;
    released = true;
    await client.query(statement);
  };
  const release = () => end('rollback');
  const commit = () => end('commit');
  try {
    await client.query('begin');
    const { rows } = await client.query<{ pid: number }>('select pg_backend_pid() as pid');
    const pid = defined(rows[0]).pid;
    await client.query(sql, [...args]);
    const waitForBlocked = async (count: number) => {
      await vi.waitFor(
        async () => {
          const waiting = await pool.query<{ count: number }>(
            `with recursive blocked(pid) as (
              select $1::int union
              select a.pid from pg_stat_activity a join blocked b on b.pid = any(pg_blocking_pids(a.pid))
            ) select (count(*) - 1)::int as count from blocked`,
            [pid],
          );
          expect(defined(waiting.rows[0]).count, 'requests blocked on the held lock').toBe(count);
        },
        { timeout: LOCK_OBSERVATION_MS, interval: 20 },
      );
    };
    return await run({ client, waitForBlocked, release, commit });
  } finally {
    try {
      await release();
    } finally {
      client.release();
    }
  }
}

/**
 * Start `call` behind the held lock, run `whileBlocked` once PostgreSQL shows the call waiting on it (a revoke, a hide),
 * then end the holder and return the call's answer: the shape of every post-lock re-check test (#3431, #4174). The holder
 * rolls back by default; `holder: 'commit'` commits it after `whileBlocked`, for a wait that only ends in the caller's
 * favour when the holder's write lands (a partial unique index slot freed by a close).
 */
export async function afterLockWait<T>(
  pool: Pool,
  lock: Lock,
  call: () => Promise<T>,
  whileBlocked: () => Promise<unknown>,
  opts: { holder?: 'commit' | 'rollback' } = {},
): Promise<T> {
  return whileLockHeld(pool, lock, async ({ waitForBlocked, release, commit }) => {
    const pending = call();
    // Observed below; this only keeps a refusal from surfacing as unhandled while the lock is still held.
    pending.catch(() => undefined);
    try {
      await waitForBlocked(1);
      await whileBlocked();
      if (opts.holder === 'commit') await commit();
    } finally {
      await release();
    }
    return pending;
  });
}

export interface RevokeWhileBlockedScenario<T> {
  pool: Pool;
  lock: Lock;
  call: () => Promise<T>;
  revoke: () => Promise<unknown>;
  restore: () => Promise<unknown>;
  assertRefused: (response: T) => Promise<void> | void;
  assertSucceeded: (response: T) => Promise<void> | void;
}

/**
 * Shared block -> revoke -> release -> assert refused -> restore -> resend cycle for pre-commit authority tests (#4174).
 * Ensures the right is always restored on failure so later cases see clean state.
 */
export async function verifyRevokedDuringLockWait<T>(scenario: RevokeWhileBlockedScenario<T>): Promise<void> {
  let revoked = false;
  try {
    const refused = await afterLockWait(scenario.pool, scenario.lock, scenario.call, async () => {
      await scenario.revoke();
      revoked = true;
    });
    await scenario.assertRefused(refused);
  } finally {
    if (revoked) {
      await scenario.restore();
      revoked = false;
    }
  }
  const retried = await scenario.call();
  await scenario.assertSucceeded(retried);
}
