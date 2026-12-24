// The `pgboss` schema is installed and upgraded by hand-reviewed migrations (0002, 0183), never by the running server.
// These suites hold what that costs us: the schema the migrations leave is the one the installed pg-boss package expects,
// a queue in use survives the upgrade, and platform_app runs all of it without a schema right.

import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { PgBoss, getConstructionPlans } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { JobLog } from '../../lib/job-log.js';
import { type Boss, initBoss, shutdownBoss } from '../../lib/jobs.js';
import { type DbHandle, createDb } from '../client.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const runIntegration = Boolean(APP_URL && MIGRATE_URL);

const MIGRATIONS_DIR = join(__dirname, '..', '..', '..', 'migrations');
const UPGRADE = '0183_pgboss_schema_49';

/** The schema number the installed package expects (`pgboss.schema` in its package.json). */
function packageSchemaVersion(): number {
  const entry = createRequire(import.meta.url).resolve('pg-boss');
  const manifest = JSON.parse(readFileSync(join(dirname(entry), '..', 'package.json'), 'utf8')) as {
    pgboss: { schema: number };
  };
  return manifest.pgboss.schema;
}

const temporarySchema = (label: string) => `pgboss_${label}_${randomBytes(4).toString('hex')}`;

/** Migration text for another schema name. Migrations before 0076 name the roles `fops_*`. */
const forSchema = (sql: string, schema: string) =>
  sql.replace(/\bpgboss\b/g, schema).replace(/\bfops_(app|migrate)\b/g, 'platform_$1');

const statementsOf = (tag: string) =>
  readFileSync(join(MIGRATIONS_DIR, `${tag}.sql`), 'utf8').split('--> statement-breakpoint');

/** Every pgboss statement of the migrations before the upgrade: the schema, our queues, the wrapper and the grants. */
function statementsBeforeUpgrade(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith('.sql') && file < UPGRADE)
    .sort()
    .flatMap((file) => statementsOf(file.slice(0, -'.sql'.length)))
    .filter((statement) => /\bpgboss\./.test(statement.replace(/--[^\n]*/g, '')));
}

async function inTransaction(handle: DbHandle, statements: string[]) {
  const client = await handle.pool.connect();
  try {
    await client.query('begin');
    for (const statement of statements) await client.query(statement);
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

/** What defines a pg-boss schema, one sorted line per object, with the schema name taken out. */
async function catalogOf(handle: DbHandle, schema: string): Promise<string[]> {
  const { rows } = await handle.pool.query<{ line: string }>(
    `with ns as (select oid from pg_namespace where nspname = $1),
          rel as (select c.* from pg_class c join ns on ns.oid = c.relnamespace where c.relkind in ('r', 'p'))
     select 'table ' || relname || ' ' || coalesce('partition by ' || pg_get_partkeydef(oid), '')
              || coalesce(' ' || pg_get_expr(relpartbound, oid), '') as line from rel
     union all
     select 'column ' || rel.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
              || case when a.attnotnull then ' not null' else '' end
              || coalesce(' default ' || pg_get_expr(d.adbin, d.adrelid), '')
       from rel join pg_attribute a on a.attrelid = rel.oid and a.attnum > 0 and not a.attisdropped
       left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
     union all
     select 'index ' || pg_get_indexdef(i.indexrelid) || case when i.indisvalid then '' else ' INVALID' end
       from rel join pg_index i on i.indrelid = rel.oid
     union all
     select 'constraint ' || rel.relname || ' ' || k.conname || ' ' || pg_get_constraintdef(k.oid)
       from rel join pg_constraint k on k.conrelid = rel.oid
     union all
     select 'function ' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') '
              || pg_get_function_result(p.oid) || ' ' || l.lanname || ' ' || p.provolatile::text ||' definer=' || p.prosecdef
              || ' ' || regexp_replace(p.prosrc, '\\s+', ' ', 'g')
       from pg_proc p join ns on ns.oid = p.pronamespace join pg_language l on l.oid = p.prolang
     union all
     select 'enum ' || t.typname || ' ' || string_agg(e.enumlabel, ',' order by e.enumsortorder)
       from pg_type t join ns on ns.oid = t.typnamespace join pg_enum e on e.enumtypid = t.oid group by t.typname`,
    [schema],
  );
  return rows.map(({ line }) => line.replaceAll(`${schema}.`, 'pgboss.').trim()).sort();
}

const DATED_PARTITION = /\bqueue_stats_\d{8}/;
const WRAPPER = 'function create_queue(queue_name text, options jsonb) void plpgsql v definer=true';
const RAW_IN_PACKAGE = 'function create_queue(';
const RAW_HERE = 'function _create_queue_unsafe(';

describe.skipIf(!runIntegration)('pgboss schema left by the migrations', () => {
  let app: DbHandle;
  let migrate: DbHandle;
  const fresh = temporarySchema('fresh');

  beforeAll(async () => {
    app = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    await migrate.pool.query(getConstructionPlans(fresh));
  });

  afterAll(async () => {
    await migrate?.pool.query(`drop schema if exists ${fresh} cascade`);
    await app?.close();
    await migrate?.close();
  });

  it('is at the schema version the installed package expects', async () => {
    // A failure after a pg-boss update means the release needs a new migration (docs/04 -> pg-boss schema).
    const { rows } = await app.pool.query<{ version: number }>('select version from pgboss.version');
    expect(rows).toEqual([{ version: packageSchemaVersion() }]);
  });

  it('equals a fresh install of the installed package, except for the named differences', async () => {
    // Named differences: pg-boss's create_queue is our _create_queue_unsafe, our create_queue is the wrapper over it,
    // and the dated queue_stats partitions do not exist here (persistQueueStats is off). Grants are held below.
    const expected = (await catalogOf(migrate, fresh))
      .filter((line) => !DATED_PARTITION.test(line))
      .map((line) => line.replace(RAW_IN_PACKAGE, RAW_HERE))
      .sort();
    const live = await catalogOf(migrate, 'pgboss');
    const wrapper = live.filter((line) => line.startsWith(WRAPPER));

    expect(wrapper).toHaveLength(1);
    expect(expected.length).toBeGreaterThan(150);
    expect(live.filter((line) => !wrapper.includes(line))).toEqual(expected);
  });

  it('leaves no background index build for a server to run', async () => {
    const { rows } = await app.pool.query("select name, status from pgboss.bam where status <> 'completed'");
    expect(rows).toEqual([]);
  });

  it('gives platform_app the table rights the server uses and no others', async () => {
    const { rows } = await migrate.pool.query<{ table: string; rights: string }>(
      `select c.relname as table,
              concat_ws(',', case when has_table_privilege('platform_app', c.oid, 'select') then 'select' end,
                             case when has_table_privilege('platform_app', c.oid, 'insert') then 'insert' end,
                             case when has_table_privilege('platform_app', c.oid, 'update') then 'update' end,
                             case when has_table_privilege('platform_app', c.oid, 'delete') then 'delete' end,
                             case when has_table_privilege('platform_app', c.oid, 'truncate') then 'truncate' end) as rights
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'pgboss' and c.relkind in ('r', 'p')`,
    );
    const all = 'select,insert,update,delete';
    expect(Object.fromEntries(rows.map(({ table, rights }) => [table, rights]))).toEqual({
      bam: all,
      instance: all,
      job: all,
      job_common: all,
      job_dependency: 'select,delete',
      queue: all,
      queue_stats: '',
      schedule: all,
      subscription: all,
      version: all,
      warning: all,
    });
  });

  it('refuses platform_app every schema change, the raw create_queue and a partitioned queue', async () => {
    const refused = [
      'create table pgboss.app_made (id int)',
      'alter table pgboss.job add column app_made int',
      'alter table pgboss.queue_stats add column app_made int',
      'create index on pgboss.job_dependency (parent_id)',
      'drop index pgboss.job_common_i11',
      'reindex index pgboss.job_common_i11',
      'drop table pgboss.instance',
      'create or replace function pgboss.job_now() returns timestamptz language sql stable as $$ select now() $$',
      `select pgboss._create_queue_unsafe('app.raw', '{"policy":"standard"}')`,
      `select pgboss.create_queue('app.partitioned', '{"policy":"standard","partition":true}')`,
      `select pgboss.delete_queue('core.sessions_purge')`,
    ];
    for (const statement of refused) {
      await expect(app.pool.query(statement), statement).rejects.toMatchObject({ code: '42501' });
    }
    // The wrapper itself refuses the partition. Without it, only the missing right to create a table would.
    await expect(app.pool.query(refused.find((sql) => sql.includes('app.partitioned')) ?? '')).rejects.toThrow(
      /partition=true is not permitted/,
    );
  });
});

describe.skipIf(!runIntegration)('pg-boss 12.18 schema with jobs, upgraded by the migration', () => {
  const schema = temporarySchema('from30');
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } satisfies JobLog;
  let app: DbHandle;
  let migrate: DbHandle;
  let boss: Boss | undefined;

  const ids = {
    pending: randomUUID(),
    later: randomUUID(),
    retry: randomUUID(),
    completed: randomUUID(),
    failed: randomUUID(),
    exhausted: randomUUID(),
  };
  const queue = 'notifications.dispatch';

  const start = async () => {
    boss = await initBoss({
      connectionString: APP_URL,
      log,
      createBoss: (options) => new PgBoss({ ...(options as object), schema }),
    });
    return boss;
  };
  const stateOf = async (id: string) =>
    (
      await app.pool.query<{ state: string; retry_count: number }>(
        `select state, retry_count from ${schema}.job where id = $1`,
        [id],
      )
    ).rows[0];

  beforeAll(async () => {
    app = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    await inTransaction(migrate, statementsBeforeUpgrade().map((sql) => forSchema(sql, schema)));

    const insert = (id: string, name: string, columns: Record<string, unknown>) => {
      const row: Record<string, unknown> = { id, name, data: { id }, policy: 'standard', ...columns };
      const names = Object.keys(row);
      return app.pool.query(
        `insert into ${schema}.job (${names.join(', ')}) values (${names.map((_, i) => `$${i + 1}`).join(', ')})`,
        Object.values(row),
      );
    };
    await app.pool.query(`select ${schema}.create_queue('test.dead', '{"policy":"standard"}')`);
    await app.pool.query(
      `select ${schema}.create_queue('test.main', '{"policy":"standard","retryLimit":0,"deadLetter":"test.dead"}')`,
    );
    const past = new Date(Date.now() - 60_000);
    await insert(ids.pending, queue, { retry_limit: 5 });
    await insert(ids.later, queue, { start_after: new Date(Date.now() + 3_600_000) });
    await insert(ids.retry, queue, { state: 'retry', retry_limit: 5, retry_count: 1, started_on: past });
    await insert(ids.completed, queue, { state: 'completed', completed_on: past, output: { ok: true } });
    await insert(ids.failed, queue, { state: 'failed', completed_on: past, retry_limit: 5, retry_count: 5 });
    await insert(ids.exhausted, 'test.main', { retry_limit: 0, dead_letter: 'test.dead' });
    await app.pool.query(
      `insert into ${schema}.schedule (name, key, cron, timezone, data) values ($1, '', '0 3 * * *', null, '{}')`,
      [queue],
    );
  }, 60_000);

  afterAll(async () => {
    if (boss) await shutdownBoss(boss, { timeoutMs: 1_000 }).catch(() => {});
    await migrate?.pool.query(`drop schema if exists ${schema} cascade`);
    await app?.close();
    await migrate?.close();
  });

  it('is refused by the server until the migration ran', async () => {
    await expect(start()).rejects.toThrow(/migration/i);
    await boss?.stop({ graceful: false }).catch(() => {});
    boss = undefined;
  });

  it('keeps every job, queue and schedule', async () => {
    const jobs = `select id, name, state, data, retry_count, retry_limit, start_after, output, dead_letter
                    from ${schema}.job order by id`;
    const queues = `select name, policy, retry_limit, retry_delay, retry_backoff, dead_letter, table_name
                      from ${schema}.queue order by name`;
    const before = [(await app.pool.query(jobs)).rows, (await app.pool.query(queues)).rows];
    await inTransaction(migrate, statementsOf(UPGRADE).map((sql) => forSchema(sql, schema)));

    expect([(await app.pool.query(jobs)).rows, (await app.pool.query(queues)).rows]).toEqual(before);
    expect(before[0]).toHaveLength(6);
    const schedule = await app.pool.query(`select name, cron, kind, timezone from ${schema}.schedule`);
    expect(schedule.rows).toEqual([{ name: queue, cron: '0 3 * * *', kind: 'cron', timezone: 'UTC' }]);
    expect(
      (await app.pool.query(`select count(*)::int as pending from ${schema}.bam where status <> 'completed'`)).rows,
    ).toEqual([{ pending: 0 }]);
  });

  it('cannot run twice', async () => {
    await expect(
      inTransaction(migrate, statementsOf(UPGRADE).map((sql) => forSchema(sql, schema))),
    ).rejects.toThrow(/schema 30/);
  });

  it('runs the old jobs and new ones as platform_app, with no error in the log', async () => {
    const running = await start();
    const seen: string[] = [];
    let failOnce = true;
    await running.work<{ id: string }>(queue, { pollingIntervalSeconds: 0.5 }, async ([job]) => {
      if (job) seen.push(job.data.id);
    });
    await running.work('test.main', { pollingIntervalSeconds: 0.5 }, () => Promise.reject(new Error('no')));
    await running.createQueue('test.retry', { retryLimit: 2, retryDelay: 1 });
    const retried = await running.send('test.retry', {});
    await running.work('test.retry', { pollingIntervalSeconds: 0.5 }, () => {
      if (!failOnce) return Promise.resolve();
      failOnce = false;
      return Promise.reject(new Error('once'));
    });

    await vi.waitFor(
      async () => {
        expect(seen.sort()).toEqual([ids.pending, ids.retry].sort());
        expect(await stateOf(ids.pending)).toMatchObject({ state: 'completed' });
        expect(await stateOf(ids.exhausted)).toMatchObject({ state: 'failed' });
        expect(await stateOf(retried ?? '')).toEqual({ state: 'completed', retry_count: 1 });
      },
      { timeout: 20_000, interval: 250 },
    );
    expect(await stateOf(ids.later)).toMatchObject({ state: 'created' });
    expect(await stateOf(ids.failed)).toMatchObject({ state: 'failed' });

    // Dead letter: the exhausted job left a copy of its data in the other queue.
    const [dead] = await running.fetch<{ id: string }>('test.dead');
    expect(dead?.data).toEqual({ id: ids.exhausted });

    // Singleton: the second send inside the window is dropped.
    const once = { singletonKey: 'one', singletonSeconds: 3600 };
    expect(await running.send('test.dead', {}, once)).toEqual(expect.any(String));
    expect(await running.send('test.dead', {}, once)).toBeNull();

    // An operator's replay of a failed job, then schedule changes, then one full maintenance pass.
    await running.retry(queue, ids.failed);
    await vi.waitFor(async () => expect(await stateOf(ids.failed)).toMatchObject({ state: 'completed' }), {
      timeout: 10_000,
      interval: 250,
    });
    await running.schedule('test.dead', '*/5 * * * *', {}, { tz: 'Asia/Seoul' });
    expect(await running.getSchedules('test.dead')).toMatchObject([{ cron: '*/5 * * * *', timezone: 'Asia/Seoul' }]);
    await running.unschedule('test.dead');
    await app.pool.query(`update ${schema}.version set cron_on = null, reindex_on = null`);
    await app.pool.query(`update ${schema}.queue set monitor_on = null, monitor_claim_on = null, maintain_on = null`);
    await running.supervise();
    await shutdownBoss(running, { timeoutMs: 5_000 });
    boss = undefined;

    expect(log.error.mock.calls).toEqual([]);
  }, 60_000);
});
