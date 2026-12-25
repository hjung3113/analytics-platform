import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { dbTimeoutKind } from '../../lib/db-timeout.js';
import { defined } from '../../test-support/defined.js';
import { createDb, type DbHandle, type DbTimeBudgets } from '../client.js';
import { transactionUntil } from '../deadline-transaction.js';
import type { Tx } from '../tx.js';

const appUrl = process.env.DATABASE_URL ?? '';
const migrateUrl = process.env.DATABASE_URL_MIGRATE ?? '';
const workspace = process.env.WORKSPACE_ID ?? '';
const longTimeout = 5_000;
const tolerance = 500;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

describe.skipIf(!appUrl || !migrateUrl || !workspace)('deadline transaction against PostgreSQL', () => {
  let observer: DbHandle;
  let activity: DbHandle;
  let runtime: DbHandle | undefined;
  let actor: string;
  let otherActor: string;
  let marker: string;
  let applicationName: string;
  const onPoolError = vi.fn<(error: Error) => void>();

  beforeEach(async () => {
    observer = createDb(migrateUrl);
    activity = createDb(appUrl);
    const { rows } = await observer.pool.query<{ id: string }>(
      "select id from core.actors where workspace_id = $1 and external_id in ('mock-admin-1', 'mock-user-1') order by external_id",
      [workspace],
    );
    expect(rows).toHaveLength(2);
    actor = defined(rows[0]).id;
    otherActor = defined(rows[1]).id;
    marker = randomUUID();
    applicationName = 'deadline-' + marker;
  });

  afterEach(async () => {
    await runtime?.close();
    runtime = undefined;
    await observer.pool.query('delete from core.audit_log where subject_id = $1', [marker]);
    await observer.close();
    await activity.close();
  });

  function pool(overrides: Partial<DbTimeBudgets> = {}) {
    const url = new URL(appUrl);
    url.searchParams.set('application_name', applicationName);
    onPoolError.mockClear();
    runtime = createDb(url.href, {
      onPoolError,
      budgets: {
        poolMax: 1, acquireTimeoutMs: longTimeout, statementTimeoutMs: longTimeout + 1_000,
        lockTimeoutMs: longTimeout, idleInTransactionTimeoutMs: longTimeout + 1_000,
        ...overrides,
      },
    });
    return runtime.pool;
  }

  async function holdRow(id: string) {
    const client = await observer.pool.connect();
    try {
      await client.query('begin');
      await client.query('select id from core.actors where id = $1 for update', [id]);
    } catch (error) {
      client.release(true);
      throw error;
    }
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      try {
        await client.query('rollback');
      } finally {
        client.release();
      }
    };
  }

  const share = (tx: Tx, id: string) => tx.execute(sql`select id from core.actors where id = ${id} for share`);
  const insertMarker = (tx: Tx) => tx.execute(sql`insert into core.audit_log
    (workspace_id, actor_id, event_type, subject_type, subject_id, summary)
    values (${workspace}, ${actor}, 'deadline_test', 'test', ${marker}, 'deadline marker')`);
  const markers = async () => (await observer.pool.query('select id from core.audit_log where subject_id = $1', [marker])).rows;
  const sessions = (predicate: 'all' | 'idle in transaction' | 'lock' | 'transaction') => activity.pool.query<{ pid: number }>(
    `select pid from pg_stat_activity where application_name = $1${{
      all: '', 'idle in transaction': " and state = 'idle in transaction'", lock: " and wait_event_type = 'Lock'",
      transaction: ' and xact_start is not null',
    }[predicate]}`, [applicationName],
  );

  async function atDeadline(operation: Promise<unknown>, signal: AbortSignal, started: number, budget: number) {
    const failure = await operation.catch((error: unknown) => error);
    expect(failure).toBe(signal.reason);
    expect(signal.aborted).toBe(true);
    expect(performance.now() - started).toBeLessThan(budget + tolerance);
  }

  it('U1 returns on checkout deadline and releases the eventual client without BEGIN', async () => {
    const p = pool();
    const held = await p.connect();
    const work = vi.fn(async () => undefined);
    const statements = vi.spyOn(held, 'query');
    let late: typeof held | undefined;
    const budget = 200;
    try {
      const started = performance.now();
      const signal = AbortSignal.timeout(budget);
      await atDeadline(transactionUntil(p, signal)(work), signal, started, budget);
      expect(work).not.toHaveBeenCalled();
    } finally {
      p.once('acquire', acquired => { late = acquired; });
      held.release();
    }
    const started = performance.now();
    try {
      const next = await p.connect();
      next.release();
    } catch (error) {
      late?.release();
      throw error;
    }
    expect(performance.now() - started).toBeLessThan(tolerance);
    expect(p.waitingCount).toBe(0);
    expect(statements).not.toHaveBeenCalled();
    expect((await sessions('idle in transaction')).rows).toEqual([]);
  }, longTimeout * 2);

  it('U2 cuts a connection blocked on a row before its work can persist a marker', async () => {
    const p = pool();
    const release = await holdRow(actor);
    const budget = 300;
    try {
      const started = performance.now();
      const signal = AbortSignal.timeout(budget);
      const operation = transactionUntil(p, signal)(async tx => {
        await share(tx, actor);
        await insertMarker(tx);
      });
      const answer = atDeadline(operation, signal, started, budget).catch((error: unknown) => error);
      await vi.waitFor(async () => expect((await sessions('lock')).rows).toHaveLength(1), { interval: 10, timeout: budget });
      expect(await answer).toBeUndefined();
      expect(p.totalCount).toBe(0);
    } finally {
      await release();
    }
    await vi.waitFor(async () => expect((await sessions('all')).rows).toEqual([]));
    expect(onPoolError).not.toHaveBeenCalled();
    expect(await markers()).toEqual([]);
  });

  it('U3 uses one deadline across successive waits', async () => {
    const p = pool();
    const first = await holdRow(actor);
    const second = await holdRow(otherActor);
    const budget = 600;
    const reachedSecond = vi.fn();
    try {
      const started = performance.now();
      const signal = AbortSignal.timeout(budget);
      const answer = atDeadline(transactionUntil(p, signal)(async tx => {
        await share(tx, actor);
        reachedSecond();
        await share(tx, otherActor);
      }), signal, started, budget).catch((error: unknown) => error);
      await delay(budget * 0.6);
      await first();
      await vi.waitFor(async () => {
        expect(reachedSecond).toHaveBeenCalledOnce();
        expect((await sessions('lock')).rows).toHaveLength(1);
      }, { interval: 10, timeout: budget * 0.3 });
      expect(await answer).toBeUndefined();
    } finally {
      await first();
      await second();
    }
  }, longTimeout * 2);

  it('U4 never commits work that finishes between statements after abort', async () => {
    const p = pool();
    const entered = deferred();
    const resume = deferred();
    const controller = new AbortController();
    const reason = new Error('deadline passed between statements');
    const operation = transactionUntil(p, controller.signal)(async tx => {
      await insertMarker(tx);
      entered.resolve();
      await resume.promise;
    });
    const answer = expect(operation).rejects.toBe(reason);
    try {
      await Promise.race([entered.promise, operation]);
      controller.abort(reason);
      await answer;
    } finally {
      resume.resolve();
    }
    await vi.waitFor(async () => expect((await sessions('transaction')).rows).toEqual([]));
    expect(await markers()).toEqual([]);
  });

  it('U5 commits successfully, reusing the backend and original database timeout', async () => {
    const p = pool();
    const pid = await transactionUntil(p, AbortSignal.timeout(longTimeout))(async tx => {
      await insertMarker(tx);
      return (await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)).rows[0]?.pid;
    });
    expect(pid).toEqual(expect.any(Number));
    expect(await markers()).toHaveLength(1);
    expect((await p.query('select pg_backend_pid() as pid')).rows).toEqual([{ pid }]);
    expect((await p.query('show lock_timeout')).rows).toEqual([{ lock_timeout: '5s' }]);
  });

  it.each(['lock', 'pool_acquire'] as const)('U6 preserves the shorter database %s timeout', async kind => {
    const shortTimeout = 200;
    const p = pool(kind === 'lock' ? { lockTimeoutMs: shortTimeout } : { acquireTimeoutMs: shortTimeout });
    const signal = AbortSignal.timeout(longTimeout);
    const release = kind === 'lock' ? await holdRow(actor) : (await p.connect()).release;
    try {
      const outcome = await transactionUntil(p, signal)(tx => share(tx, actor)).catch((error: unknown) => error);
      expect(dbTimeoutKind(outcome)).toBe(kind);
      if (kind === 'lock') expect(outcome).toMatchObject({ cause: { code: '55P03' } });
      expect(signal.aborted).toBe(false);
    } finally {
      await release();
    }
  });

  it('U7 rejects with the exact caller reason and discards the checked-out client', async () => {
    const p = pool();
    const entered = deferred();
    const resume = deferred();
    const controller = new AbortController();
    const reason = { connection: 'closed' };
    const operation = transactionUntil(p, controller.signal)(async tx => {
      await insertMarker(tx);
      entered.resolve();
      await resume.promise;
    });
    const answer = expect(operation).rejects.toBe(reason);
    try {
      await Promise.race([entered.promise, operation]);
      controller.abort(reason);
      await answer;
      expect(p.totalCount).toBe(0);
    } finally {
      resume.resolve();
    }
    await vi.waitFor(async () => expect((await sessions('all')).rows).toEqual([]));
    expect(onPoolError).not.toHaveBeenCalled();
    expect(await markers()).toEqual([]);
    const work = vi.fn(async () => undefined);
    await expect(transactionUntil(p, controller.signal)(work)).rejects.toBe(reason);
    expect(work).not.toHaveBeenCalled();
  });
});
