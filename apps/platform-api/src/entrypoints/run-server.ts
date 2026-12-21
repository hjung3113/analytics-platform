// Production server runner (#4466 slice 1). Boot order is fixed by FO ADR-0009:22-27:
//   1. Connect Drizzle pool (platform_app) and assert the runtime DB role (#402) + 0076 guards (#1100 a).
//   2. Create the single pino root logger and run best-effort Managed System sync.
//   3. Start pg-boss against the same Postgres.
//   4. Register the seven ordered job groups (skipped when JOBS_DISABLED=true).
//   5. Load menu declarations (fail closed before HTTP).
//   6. Build Fastify HTTP, install SIGTERM/SIGINT single-shot drain, and listen.
//
// Graceful shutdown reverses the order: drain flag (readiness 503) → stop pg-boss
// (let in-flight jobs drain) → close Fastify (and app-owned pools) → close runtime pool.
//
// The migrate-role connection (DATABASE_URL_MIGRATE) is never imported here —
// only drizzle-kit and the seed script touch it (FO ADR-0008).

import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import type { PgBoss } from 'pg-boss';

import { createFullJobRegistrars } from '../composition/full-jobs.js';
import { type AppConfig, loadConfig } from '../config.js';
import { type CreateDbOptions, type DbHandle, createDb } from '../db/client.js';
import { IdentityNotReadyError, assertPlatformIdentityReady } from '../db/identity-readiness.js';
import { RuntimeRoleError, assertRuntimeDbRole } from '../db/runtime-role.js';
import { type JobLog, toJobLog } from '../lib/job-log.js';
import { type Boss, initBoss, registerJobsUnlessDisabled, shutdownBoss } from '../lib/jobs.js';
import { createRootLogger } from '../lib/logger.js';
import { type DrainState, createDrainState, createShutdown } from '../lib/shutdown.js';
import { getStorage } from '../lib/storage/factory.js';
import type { StorageBackend } from '../lib/storage/index.js';
import { type MenuDeclarationConfig, type MenuDeclarationSetup, loadMenuDeclarationSetup } from '../menu-declarations.js';
import { createAuditService } from '../modules/core/audit/index.js';
import { sourceAssemblyFromEnv } from '../modules/log-explorer/source-assembly.js';
import { createPlatformSystemsSync } from '../modules/managed-systems/index.js';
import {
  type NotificationChannel,
  createNotificationEmailChannel,
  createNotificationNotifier,
  createPgBossNotificationDispatcher,
} from '../modules/notifications/index.js';
import { createCheckService } from '../modules/permissions/index.js';
import type { DeclaredCheckService } from '../modules/menu-dispatch/declared-endpoints.js';
import { createEmbeddingProvider, isEmbeddingEnabled } from '../modules/voc/embedding/factory.js';
import type { EmbeddingProvider } from '../modules/voc/embedding/port.js';
import { type BuildServerOptions, buildServer } from '../server.js';

export type ServerSignal = 'SIGTERM' | 'SIGINT';

/**
 * Injectable resource factories and process bindings for exercising the production runner.
 * Deliberately excludes registrar lists and shutdown orchestration so tests always run
 * the real boot sequence, the real 7 registrar groups, and the real `createShutdown`.
 */
export interface RunServerDeps {
  loadConfig?: () => AppConfig;
  sourceAssemblyFromEnv?: typeof sourceAssemblyFromEnv;
  createDb?: (url: string, opts?: CreateDbOptions) => DbHandle;
  assertRuntimeDbRole?: (pool: pg.Pool) => Promise<void>;
  assertPlatformIdentityReady?: (pool: pg.Pool) => Promise<void>;
  createRootLogger?: typeof createRootLogger;
  createPlatformSystemsSync?: typeof createPlatformSystemsSync;
  createBoss?: (opts: ConstructorParameters<typeof PgBoss>[0]) => Boss;
  getStorage?: (opts: { log: JobLog }) => StorageBackend;
  createEmbeddingProvider?: (config: AppConfig) => EmbeddingProvider;
  isEmbeddingEnabled?: (config: AppConfig) => boolean;
  createNotificationEmailChannel?: (log: JobLog, config: AppConfig) => Promise<NotificationChannel>;
  loadMenuDeclarationSetup?: (
    config: MenuDeclarationConfig,
    deps: { db: DbHandle['db']; checkService: DeclaredCheckService },
  ) => Promise<MenuDeclarationSetup | null>;
  buildServer?: (opts: BuildServerOptions) => Promise<FastifyInstance>;
  onSignal?: (signal: ServerSignal, listener: () => void) => void;
  exit?: (code: number) => void;
  reportError?: (message: string) => void;
  writeStderr?: (chunk: string) => void;
  shutdownDeadlineMs?: number;
  shutdownBossTimeoutMs?: number;
}

export interface RunningServer {
  app: FastifyInstance;
  boss: Boss;
  dbHandle: DbHandle;
  drainState: DrainState;
  shutdown: (signal: string, code?: number) => Promise<void>;
}

export async function runServer(deps: RunServerDeps = {}): Promise<RunningServer | undefined> {
  const config = (deps.loadConfig ?? loadConfig)();
  const sourceAssembly = (deps.sourceAssemblyFromEnv ?? sourceAssemblyFromEnv)();
  const exit = deps.exit ?? ((code: number) => process.exit(code));
  const reportError = deps.reportError ?? ((message: string) => console.error(message));
  const writeStderr = deps.writeStderr ?? ((chunk: string) => { process.stderr.write(chunk); });
  const onSignal = deps.onSignal ?? ((signal: ServerSignal, listener: () => void) => { process.on(signal, listener); });

  const workspaceId = config.WORKSPACE_ID;
  if (!workspaceId) throw new Error('WORKSPACE_ID is required for recovery reconciliation');
  if (!config.DATABASE_URL) {
    reportError('DATABASE_URL is required to start the backend (platform_app role).');
    exit(1);
    return undefined;
  }

  // #1266 b3: the runtime pool carries the DB time budgets and logs (never exits
  // on) an idle-client error. The root logger is created further below, after the
  // startup guards, so the listener resolves it lazily and falls back to stderr.
  const poolErrorLog: { current?: ReturnType<typeof createRootLogger> } = {};
  const dbHandle = (deps.createDb ?? createDb)(config.DATABASE_URL, {
    budgets: {
      poolMax: config.DB_POOL_MAX,
      acquireTimeoutMs: config.DB_POOL_ACQUIRE_TIMEOUT_MS,
      statementTimeoutMs: config.DB_STATEMENT_TIMEOUT_MS,
      lockTimeoutMs: config.DB_LOCK_TIMEOUT_MS,
      idleInTransactionTimeoutMs: config.DB_IDLE_IN_TRANSACTION_TIMEOUT_MS,
    },
    onPoolError: (err) => {
      const fields = { errName: err.name, code: (err as { code?: unknown }).code };
      if (poolErrorLog.current) poolErrorLog.current.error(fields, 'db pool error');
      else writeStderr(`db pool error ${JSON.stringify(fields)}\n`);
    },
  });

  // #402 (FO ADR-0008): fail fast unless the runtime connection is actually
  // authenticated as the plain platform_app role. The guard queries the connected
  // role (current_user), not the URL text, so a URL pointed at platform_migrate or
  // any privileged role is rejected before pg-boss or HTTP start. Migration and
  // seed CLIs use DATABASE_URL_MIGRATE and never enter this guard.
  try {
    await (deps.assertRuntimeDbRole ?? assertRuntimeDbRole)(dbHandle.pool);
    // #1100 a: refuse a database whose role rename ran but whose 0076 guards are not committed.
    await (deps.assertPlatformIdentityReady ?? assertPlatformIdentityReady)(dbHandle.pool);
  } catch (err) {
    // Only guard rejections carry safe, curated messages; a driver error (e.g.
    // connection refused) is reported by name so it can never echo a DSN.
    reportError(
      err instanceof RuntimeRoleError || err instanceof IdentityNotReadyError
        ? err.message
        : `runtime DB role check failed (${err instanceof Error ? err.name : 'unknown error'}); verify DATABASE_URL is reachable`,
    );
    exit(1);
    return undefined;
  }

  // FO ADR-0013 (amended 2026-09-22): ONE pino root logger per process — job logs
  // and request logs share its level + redaction. Created after the
  // console.error guards above, which run before a logger can be trusted.
  const logger = (deps.createRootLogger ?? createRootLogger)(config);
  poolErrorLog.current = logger;
  const jobLog = toJobLog(logger);

  // #1289 node i (ADR-0110 decision 5): ensure the 「플랫폼」 system and the declared business systems after the guards
  // and before HTTP. It never blocks boot: a missing workspace/system actor (production starts the backend before
  // `bootstrap`; restart the backend afterwards) or a DB error is logged and the server starts.
  try {
    await (deps.createPlatformSystemsSync ?? createPlatformSystemsSync)({
      db: dbHandle.db,
      auditService: createAuditService(),
      log: jobLog,
      workspaceId,
      filePath: config.PLATFORM_SYSTEMS_FILE,
    }).run();
  } catch (err) {
    logger.error(
      { errName: err instanceof Error ? err.name : 'unknown', code: (err as { code?: unknown }).code },
      'platform systems sync failed; continuing without it',
    );
  }

  const boss = await initBoss({
    connectionString: config.DATABASE_URL,
    log: jobLog,
    jobsDisabled: config.JOBS_DISABLED,
    ...(deps.createBoss ? { createBoss: deps.createBoss } : {}),
  });
  const notificationDispatcher = createPgBossNotificationDispatcher(boss);
  const notify = createNotificationNotifier(notificationDispatcher);
  // #168 (FO ADR-0034 D6). The VOC registrar runs even when the provider is disabled:
  // the backfill cron row must exist so enabling a provider is a config change, not
  // a queue-registration change. Both handlers no-op while disabled.
  const embeddingProvider = (deps.createEmbeddingProvider ?? createEmbeddingProvider)(config);
  const embeddingEnabled = (deps.isEmbeddingEnabled ?? isEmbeddingEnabled)(config);
  const resolveStorage = deps.getStorage ?? ((opts: { log: JobLog }) => getStorage(undefined, opts));
  const resolveEmailChannel = deps.createNotificationEmailChannel ?? createNotificationEmailChannel;

  // JOBS_DISABLED (operator maintenance, restore verification): no registrar runs, so no worker and no cron.
  await registerJobsUnlessDisabled(
    config.JOBS_DISABLED,
    jobLog,
    createFullJobRegistrars({
      boss,
      db: dbHandle.db,
      pool: dbHandle.pool,
      workspaceId,
      jobLog,
      getStorage: resolveStorage,
      embeddingProvider,
      embeddingVersion: config.EMBEDDING_VERSION,
      embeddingEnabled,
      notify,
      createNotificationEmailChannel: () => resolveEmailChannel(jobLog, config),
    }),
  );

  const drainState = createDrainState();

  // #1729 h (ADR-0146/0147/0148): the production menu-declaration path — bundle, Ed25519 identity
  // key, forwarder and (when configured) the Scope grant-service resolver — loads after the guards
  // and before HTTP; any failure stops the boot (fail closed, no key material in errors). An unset
  // `MENU_DECLARATIONS_FILE` builds nothing and the server starts exactly as before.
  const menuDeclarations = await (deps.loadMenuDeclarationSetup ?? loadMenuDeclarationSetup)(config, {
    db: dbHandle.db,
    // ADR-0157: the bundle's capability registry is handed to this factory; the contribution carries the same registry to
    // `buildServer`, so the server holds one vocabulary.
    checkService: (capabilities) => createCheckService({ db: dbHandle.db, capabilities }),
  });
  const app = await (deps.buildServer ?? buildServer)({
    config,
    drainState,
    ...(sourceAssembly.sourceReadPort ? { logExplorer: { sourceReadPort: sourceAssembly.sourceReadPort, sourceOwnerAccess: sourceAssembly.sourceOwnerAccess } } : {}),
    ...(menuDeclarations ? { menuDispatch: menuDeclarations.menuDispatch, menuRequirements: menuDeclarations.menuRequirements, menuSpaces: menuDeclarations.menuSpaces } : {}),
    ...(menuDeclarations?.scopeCatalog ? { scopeCatalog: menuDeclarations.scopeCatalog } : {}),
    ...(menuDeclarations?.scopeResolver ? { scopeResolver: menuDeclarations.scopeResolver } : {}),
    ...(menuDeclarations?.timeDomainAssertions ? { timeDomainAssertions: menuDeclarations.timeDomainAssertions } : {}),
    dbHandle,
    boss,
    logger,
    notificationDispatcher,
    embeddingProvider,
  });

  // Single-shot, deadline-bounded shutdown (lib/shutdown.ts): drain flag first so
  // readiness turns 503, then pg-boss → Fastify → pool (FO ADR-0009), 40 s in total.
  const shutdown = createShutdown({
    drain: drainState,
    log: app.log,
    stopBoss: ({ timeoutMs }) => shutdownBoss(boss, { timeoutMs }),
    closeApp: () => app.close(),
    closePool: () => dbHandle.close(),
    exit,
    ...(deps.shutdownDeadlineMs !== undefined ? { deadlineMs: deps.shutdownDeadlineMs } : {}),
    ...(deps.shutdownBossTimeoutMs !== undefined ? { bossTimeoutMs: deps.shutdownBossTimeoutMs } : {}),
  });

  onSignal('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  onSignal('SIGINT', () => {
    void shutdown('SIGINT');
  });

  try {
    await app.listen({ host: config.HOST, port: config.PORT });
  } catch (err) {
    app.log.error(err);
    await shutdownBoss(boss).catch(() => {});
    await dbHandle.close();
    exit(1);
    return undefined;
  }

  return { app, boss, dbHandle, drainState, shutdown };
}
