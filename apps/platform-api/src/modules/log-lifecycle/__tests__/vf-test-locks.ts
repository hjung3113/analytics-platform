import type { Pool, PoolClient } from 'pg';
import { expect, vi } from 'vitest';

import { defined } from '../../../test-support/defined.js';

export type Lock = readonly [sql: string, args: readonly unknown[]];
const LOCK_OBSERVATION_MS = 3_000;

/** Keep the next lock held until the action responds or PostgreSQL proves it reached that lock. */
export async function expectVfResponseBeforeLock<T>(pool: Pool, [sql, args]: Lock, run: () => Promise<T>): Promise<T> {
  const lock = await pool.connect();
  let response: Promise<T> | undefined;
  try {
    await lock.query('begin');
    const holder = await lock.query<{ pid: number }>('select pg_backend_pid() as pid');
    const pid = defined(holder.rows[0]).pid;
    await lock.query(sql, [...args]);
    let settled = false;
    response = run();
    void response.then(() => { settled = true; }, () => { settled = true; });
    const blockers = await vi.waitFor(async () => {
      if (settled) return [];
      const waiting = await pool.query('select pid from pg_stat_activity where $1::int = any(pg_blocking_pids(pid))', [pid]);
      expect(settled || waiting.rowCount).toBeTruthy();
      return waiting.rows;
    }, { timeout: LOCK_OBSERVATION_MS, interval: 20 });
    expect(blockers, 'the action reached its next lock before rechecking access').toEqual([]);
    return await response;
  } finally {
    try {
      await lock.query('rollback');
    } finally {
      lock.release();
      await response;
    }
  }
}

/** Run a scenario while the named PostgreSQL row lock is held, with observable handoffs. */
export async function whileVfLockHeld<T>(
  pool: Pool, [sql, args]: Lock,
  run: (lock: { client: PoolClient; waitForBlocked: (count: number) => Promise<void>; release: () => Promise<void>; commit: () => Promise<void> }) => Promise<T>,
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
      await vi.waitFor(async () => {
        const waiting = await pool.query<{ count: number }>(`with recursive blocked(pid) as (
          select $1::int union
          select a.pid from pg_stat_activity a join blocked b on b.pid = any(pg_blocking_pids(a.pid))
        ) select (count(*) - 1)::int as count from blocked`, [pid]);
        expect(defined(waiting.rows[0]).count, 'requests blocked on the held row').toBe(count);
      }, { timeout: LOCK_OBSERVATION_MS, interval: 20 });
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
 * then end the holder and return the call's answer: the shape of every post-lock re-check test (#3431). The holder rolls back
 * by default; `holder: 'commit'` commits it after `whileBlocked`, for a wait that only ends in the caller's favour when the
 * holder's write lands (a partial unique index slot freed by a close).
 */
export async function afterLockWait<T>(
  pool: Pool, lock: Lock, call: () => Promise<T>, whileBlocked: () => Promise<unknown>, opts: { holder?: 'commit' | 'rollback' } = {},
): Promise<T> {
  return whileVfLockHeld(pool, lock, async ({ waitForBlocked, release, commit }) => {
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
