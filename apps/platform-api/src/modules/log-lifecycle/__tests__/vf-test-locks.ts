import type { Pool } from 'pg';
import { expect, vi } from 'vitest';

import { defined } from '../../../test-support/defined.js';

type Lock = readonly [sql: string, args: readonly unknown[]];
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
