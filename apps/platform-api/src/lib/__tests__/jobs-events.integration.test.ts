// pg-boss `error` / `warning` events must reach the structured logger through
// the bounded projections (errorFields / warningFields), never as raw objects:
// driver errors and warnings can embed DSNs, SQL and parameters (#406).

import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { type DbHandle, createDb } from '../../db/client.js';
import { type JobLog, JOB_WORK_OPTIONS, withJobLogging } from '../job-log.js';
import { initBoss, shutdownBoss } from '../jobs.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && WORKSPACE_ID);

describe.skipIf(!runIntegration)('initBoss event logging (#406)', () => {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } satisfies JobLog;
  let boss: Awaited<ReturnType<typeof initBoss>>;
  let db: DbHandle;
  const queue = `synthetic.failure.${randomUUID()}`;

  beforeAll(async () => {
    db = createDb(process.env.DATABASE_URL_MIGRATE ?? '');
    boss = await initBoss({ connectionString: APP_URL, log });
  });

  afterAll(async () => {
    await shutdownBoss(boss);
    await db.pool.query('delete from pgboss.job where name = $1', [queue]);
    await db.pool.query('delete from pgboss.queue where name = $1', [queue]);
    await db.close();
  });

  it('logs pg-boss errors as err_name/err_code only', () => {
    const err = Object.assign(new Error('connect postgres://u:s3cr3t@h/x failed'), {
      code: 'ECONNREFUSED',
    });
    boss.emit('error', err);
    expect(log.error).toHaveBeenCalledWith('pg-boss error', {
      err_name: 'Error',
      err_code: 'ECONNREFUSED',
    });
    expect(JSON.stringify(log.error.mock.calls)).not.toContain('s3cr3t');
  });

  it('logs pg-boss warnings without message or data (they can carry SQL/parameters)', () => {
    boss.emit('warning', { message: 'SELECT s3cr3t', data: { sql: 's3cr3t' } });
    expect(log.warn).toHaveBeenCalledWith('pg-boss warning', {});
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain('s3cr3t');
  });

  it('retries a job whose query failed, then stores the failure without the statement and the values', async () => {
    const missing = randomUUID();
    await boss.createQueue(queue);
    let runs = 0;
    await boss.work(queue, { ...JOB_WORK_OPTIONS, pollingIntervalSeconds: 0.5 }, withJobLogging(log, queue, async () => {
      runs += 1;
      await db.db.execute(sql`insert into core.actors (workspace_id, external_id, email, display_name, role_level, actor_type)
        values (${missing}, 'synthetic', 'synthetic@example.com', 'Synthetic', 'user', 'internal_member')`);
    }));
    const id = await boss.send(queue, {}, { retryLimit: 1, retryDelay: 0 });
    const read = async () => (await db.pool.query('select state::text, retry_count, output from pgboss.job where id = $1', [id])).rows[0];
    await vi.waitFor(async () => expect(await read()).toMatchObject({ state: 'failed', retry_count: 1 }), { timeout: 15_000, interval: 250 });

    expect(runs).toBe(2);
    const { output } = await read();
    expect(output).toEqual({
      name: 'Error',
      message: 'database query failed',
      type: 'DrizzleQueryError',
      code: '23503',
      constraint: expect.stringMatching(/^actors_workspace_id_/),
      schema: 'core',
      table: 'actors',
    });
  }, 20_000);
});
