// Background job runtime helpers (FO ADR-0009).
//
// `initBoss` constructs a pg-boss instance against the same Postgres reachable
// via DATABASE_URL (platform_app role). pg-boss's own bootstrap migrations are
// disabled — the `pgboss` schema, tables, and stored functions are installed by
// Drizzle migration 0002 and upgraded by 0183, both running as platform_migrate, so
// the running app never needs DDL privileges (option (A) in the Slice 1 spec; FO ADR-0008 spirit).
//
// `shutdownBoss` resolves only after pg-boss has finished stopping. Callers
// invoke this BEFORE closing the Fastify app and the Drizzle pool so in-flight
// jobs see a clean database (FO ADR-0009: graceful shutdown).

import { PgBoss } from 'pg-boss';

import { type JobLog, errorFields, warningFields } from './job-log.js';

export type Boss = PgBoss;

export interface InitBossOptions {
  connectionString: string;
  /**
   * Structured logger (FO ADR-0013, amended 2026-09-22). Required: pg-boss
   * emits 'error' and 'warning' events; they must reach the process root
   * logger instead of being swallowed.
   */
  log: JobLog;
  /**
   * Operator maintenance only (JOBS_DISABLED). pg-boss still starts so readiness and enqueueing work, but without the
   * maintenance supervisor and the cron scheduler.
   */
  jobsDisabled?: boolean;
  /** Optional factory for controlled runner tests; defaults to constructing a real PgBoss instance. */
  createBoss?: (opts: ConstructorParameters<typeof PgBoss>[0]) => Boss;
}

export async function initBoss(opts: InitBossOptions): Promise<Boss> {
  const createBoss = opts.createBoss ?? ((bossOpts: ConstructorParameters<typeof PgBoss>[0]) => new PgBoss(bossOpts));
  const boss = createBoss({
    connectionString: opts.connectionString,
    schema: 'pgboss',
    // FO ADR-0008 + Slice 1 spec choice (A): the running platform_app role has no
    // DDL on pgboss.*; the schema is owned by migrations 0002 and 0183. A pg-boss
    // release with a newer schema version needs a follow-up Drizzle migration
    // (docs/04-database-and-migrations.md → pg-boss schema). Boot must never
    // try to migrate from the request-handling process.
    migrate: false,
    createSchema: false,
    // Queue history creates and drops one partition per day, which platform_app may not do. Off is pg-boss's default;
    // it is written down because migration 0183 leaves the partitions out and grants nothing on queue_stats.
    persistQueueStats: false,
    // Rebuilding a bloated index needs its owner. pg-boss still reports the bloat as a warning.
    reindex: false,
    // Maintenance + cron scheduling stay on; they only need DML.
    supervise: !opts.jobsDisabled,
    schedule: !opts.jobsDisabled,
  });

  boss.on('error', (err: unknown) => opts.log.error('pg-boss error', errorFields(err)));
  boss.on('warning', (warning: unknown) =>
    opts.log.warn('pg-boss warning', warningFields(warning)),
  );

  await boss.start();
  return boss;
}

/**
 * Runs the module job registrars (each one creates queues and attaches workers or cron rows). With jobs disabled none
 * of them runs and one info line says so; nothing consumes or schedules work in this process.
 */
export async function registerJobsUnlessDisabled(
  disabled: boolean,
  log: JobLog,
  registrars: ReadonlyArray<() => Promise<unknown>>,
): Promise<void> {
  if (disabled) {
    log.info('jobs disabled');
    return;
  }
  for (const register of registrars) await register();
}

export interface ShutdownBossOptions {
  /**
   * Hard upper bound on how long to wait for in-flight jobs. pg-boss default
   * is 30s; we mirror that. SIGTERM tests rely on this resolving deterministically.
   */
  timeoutMs?: number;
}

export async function shutdownBoss(boss: Boss, opts: ShutdownBossOptions = {}): Promise<void> {
  const timeout = opts.timeoutMs ?? 30_000;
  // graceful=true waits for in-flight jobs; close=true closes the pool.
  // pg-boss emits 'stopped' once everything has wound down; we resolve when
  // boss.stop() itself resolves, which already awaits the graceful drain.
  await boss.stop({ graceful: true, close: true, timeout });
}
