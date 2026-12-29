// Production runner tests (#4466 slice 1): exercises the REAL `runServer` with
// controlled resource factories and signal delivery — no registrar list and no
// shutdown sequence are supplied by this test.

import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getTableName } from 'drizzle-orm';
import pg from 'pg';
import type { PgBoss } from 'pg-boss';
import type { Logger as PinoLogger } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { checkMenuDeclarations } from '../../cli/menu-declarations-check.js';
import type { AppConfig } from '../../config.js';
import type { Db, DbHandle } from '../../db/client.js';
import { RuntimeRoleError } from '../../db/runtime-role.js';
import type { JobLog } from '../../lib/job-log.js';
import type { StorageBackend } from '../../lib/storage/index.js';
import { SESSION_COOKIE_NAME } from '../../middleware/require-session.js';
import { denyAllSourceOwners } from '../../modules/log-explorer/deps.js';
import { MenuDispatchRegistrationError } from '../../modules/menu-dispatch/registry.js';
import { undeclaredMenuPermissions } from '../../modules/menu-dispatch/undeclared-menu-permissions.js';
import { buildServer as realBuildServer, type BuildServerOptions } from '../../server.js';
import { defined } from '../../test-support/defined.js';
import { menuSnapshot } from '../../test-support/menu-snapshot.js';
import { type ServerSignal, runServer } from '../run-server.js';

const WORKSPACE_ID = '00000000-0000-4000-8000-000000000025';
const ACTOR_ID = '10000000-0000-4000-8000-000000000001';
const RECIPIENT_ID = '30000000-0000-4000-8000-000000000001';
const GRANT_IN_ID = '40000000-0000-4000-8000-000000000001';
const GRANT_OUT_ID = '40000000-0000-4000-8000-000000000002';
const SECRET_MARKER = 'syn-dsn-secret-never-log-9941';
const SYNTHETIC_DSN = `postgres://synthetic_app:${SECRET_MARKER}@db.invalid:5439/platform_test`;
const SESSION_COOKIE = 'syn-runner-session';

const EXPECTED_WORK = [
  'dashboard.recovery_reconcile',
  'core.idempotency_purge',
  'core.rate_limits_purge',
  'core.sessions_purge',
  'core.attachments_purge',
  'platform.address_states_purge',
  'lifecycle.excerpt_purge',
  'knowledge.search.drain',
  'knowledge.search.backfill',
  'voc.similarity_preview_cleanup',
  'voc.embed_voc',
  'voc.embedding_backfill',
  'voc.cluster_autogen_shadow',
  'voc.cluster_suggestions',
  'tasks.create_public_update_review_candidates',
  'notifications.dispatch',
] as const;

const EXPECTED_SCHEDULES = [
  ['dashboard.recovery_reconcile', '*/5 * * * *', { workspace_id: WORKSPACE_ID, correlation_id: 'cron' }],
  ['core.idempotency_purge', '0 * * * *', { correlation_id: 'cron' }],
  ['core.rate_limits_purge', '15 * * * *', { correlation_id: 'cron' }],
  ['core.sessions_purge', '30 3 * * *', { correlation_id: 'cron' }],
  ['core.attachments_purge', '30 * * * *', { correlation_id: 'cron' }],
  ['platform.address_states_purge', '0 3 * * *', { correlation_id: 'cron' }],
  ['lifecycle.excerpt_purge', '45 3 * * *', { correlation_id: 'cron' }],
  ['knowledge.search.drain', '* * * * *', { correlation_id: 'cron' }],
  ['knowledge.search.backfill', '*/10 * * * *', { correlation_id: 'cron' }],
  ['voc.similarity_preview_cleanup', '*/10 * * * *', { correlation_id: 'cron' }],
  ['voc.embedding_backfill', '*/15 * * * *', { correlation_id: 'cron' }],
  ['voc.cluster_autogen_shadow', '0 * * * *', { correlation_id: 'cron' }],
  ['voc.cluster_suggestions', '0 * * * *', { correlation_id: 'cron' }],
] as const;

const EXPECTED_REGISTRAR_TRACE = [
  'boss.work:dashboard.recovery_reconcile',
  'boss.schedule:dashboard.recovery_reconcile',
  'boss.work:core.idempotency_purge',
  'boss.schedule:core.idempotency_purge',
  'boss.work:core.rate_limits_purge',
  'boss.schedule:core.rate_limits_purge',
  'boss.work:core.sessions_purge',
  'boss.schedule:core.sessions_purge',
  'boss.work:core.attachments_purge',
  'boss.schedule:core.attachments_purge',
  'boss.work:platform.address_states_purge',
  'boss.schedule:platform.address_states_purge',
  'boss.work:lifecycle.excerpt_purge',
  'boss.schedule:lifecycle.excerpt_purge',
  'boss.work:knowledge.search.drain',
  'boss.work:knowledge.search.backfill',
  'boss.schedule:knowledge.search.drain',
  'boss.schedule:knowledge.search.backfill',
  'boss.send:knowledge.search.backfill',
  'boss.work:voc.similarity_preview_cleanup',
  'boss.schedule:voc.similarity_preview_cleanup',
  'boss.work:voc.embed_voc',
  'boss.work:voc.embedding_backfill',
  'boss.schedule:voc.embedding_backfill',
  'boss.work:voc.cluster_autogen_shadow',
  'boss.schedule:voc.cluster_autogen_shadow',
  'boss.work:voc.cluster_suggestions',
  'boss.schedule:voc.cluster_suggestions',
  'boss.work:tasks.create_public_update_review_candidates',
  'boss.work:notifications.dispatch',
] as const;

function makeConfig(over: Partial<AppConfig> = {}): AppConfig {
  return {
    NODE_ENV: 'test',
    PORT: 0,
    HOST: '127.0.0.1',
    DATABASE_URL: SYNTHETIC_DSN,
    AUTH_PROVIDER: 'mock',
    WORKSPACE_ID,
    WORKSPACE_NAME: 'Platform',
    SEED_MODE: 'core',
    PUBLIC_ATTACHMENT_ORIGIN: "'self'",
    TRUSTED_PROXY_HOPS: 0,
    NOTIFICATION_EMAIL_CHANNEL: 'mock',
    VOC_SIMILARITY_PREVIEW: 'enabled',
    PERMISSION_SPACE_GRANTS: 'disabled',
    EMBEDDING_PROVIDER: 'disabled',
    EMBEDDING_VERSION: 1,
    OIDC_SCOPES: 'openid email profile',
    DB_POOL_MAX: 10,
    DB_POOL_ACQUIRE_TIMEOUT_MS: 5_000,
    DB_STATEMENT_TIMEOUT_MS: 15_000,
    DB_LOCK_TIMEOUT_MS: 5_000,
    DB_IDLE_IN_TRANSACTION_TIMEOUT_MS: 30_000,
    HTTP_REQUEST_TIMEOUT_MS: 30_000,
    ATTACHMENT_UPLOAD_CONCURRENCY: 4,
    MENU_RESOLVER_TIMEOUT_MS: 3_000,
    MENU_UPSTREAM_TIMEOUT_MS: 27_000,
    JOBS_DISABLED: false,
    PLATFORM_IN_HOUSE: false,
    ...over,
  };
}

function sqlText(query: unknown): string {
  if (!query || typeof query !== 'object') return '';
  try {
    const name = getTableName(query as Parameters<typeof getTableName>[0]);
    if (name) return name;
  } catch {
    // not a Drizzle table
  }
  const chunks = (query as { queryChunks?: unknown }).queryChunks;
  if (!Array.isArray(chunks)) return '';
  return chunks
    .map((chunk) => {
      const value = (chunk as { value?: unknown } | null)?.value;
      return Array.isArray(value) ? value.join('') : sqlText(chunk);
    })
    .join(' ');
}

function createFakeDb(poolEvents: string[]) {
  const createdUrls: string[] = [];
  const poolEnds: number[] = [];
  let nextPoolIndex = 0;

  const makePool = (options: Record<string, unknown>) => {
    const index = nextPoolIndex++;
    const emitter = new EventEmitter();
    const pool = Object.assign(emitter, {
      options,
      totalCount: 0,
      query: vi.fn(async (sql: string) => {
        if (String(sql).trim() === 'select 1') return { rows: [{ '?column?': 1 }] };
        return { rows: [{ counter: 1, ttl_ms: '60000' }] };
      }),
      end: vi.fn(async () => {
        poolEvents.push(`pool.end:${index}`);
        poolEnds.push(index);
      }),
      connect: vi.fn(async () => ({ query: async () => ({ rows: [] }), release: () => {} })),
    });
    return pool as unknown as pg.Pool;
  };

  const poolSpy = vi.spyOn(pg, 'Pool').mockImplementation(function (opts?: pg.PoolConfig) {
    return makePool((opts ?? {}) as Record<string, unknown>);
  });

  const queryResult = (rows: unknown[]) => {
    const chain = Object.assign(Promise.resolve(rows), {
      limit: async () => rows,
      orderBy: () => chain,
      groupBy: () => chain,
      for: async () => rows,
      offset: () => chain,
    });
    return chain;
  };
  const spaceGrantRows = [
    {
      id: GRANT_IN_ID,
      permissionGroupId: null,
      actorId: RECIPIENT_ID,
      capability: 'saved_view.approve',
      scopeKind: 'space',
      scopeSite: null,
      scopeRoom: null,
      scopeSpace: 'syn-space',
      managedSystemId: null,
      grantedByActorId: ACTOR_ID,
      grantedAt: new Date('2026-01-01T00:00:00.000Z'),
      expiresAt: null,
      departmentRuleId: null,
    },
    {
      id: GRANT_OUT_ID,
      permissionGroupId: null,
      actorId: RECIPIENT_ID,
      capability: 'saved_view.approve',
      scopeKind: 'space',
      scopeSite: null,
      scopeRoom: null,
      scopeSpace: 'other-space',
      managedSystemId: null,
      grantedByActorId: ACTOR_ID,
      grantedAt: new Date('2026-01-01T00:00:00.000Z'),
      expiresAt: null,
      departmentRuleId: null,
    },
  ];
  const tableNameOf = (table: unknown): string => {
    try {
      return getTableName(table as Parameters<typeof getTableName>[0]);
    } catch {
      return '';
    }
  };
  const db = {
    select: () => ({
      from: (table: unknown) => {
        const rows = tableNameOf(table) === 'permission_grants' ? spaceGrantRows : [];
        return {
          where: () => queryResult(rows),
          innerJoin: () => ({ where: () => queryResult([]) }),
        };
      },
    }),
    update: () => ({
      set: () => ({
        where: () => ({
          returning: async () => [{ csrfToken: 'syn-csrf-token' }],
        }),
      }),
    }),
    transaction: async <T>(run: (tx: unknown) => Promise<T>) =>
      run({
        insert: () => ({
          values: (values: Record<string, unknown>) => {
            const row = {
              id: GRANT_IN_ID,
              workspaceId: values.workspaceId ?? WORKSPACE_ID,
              actorId: values.actorId ?? RECIPIENT_ID,
              capability: values.capability ?? 'saved_view.approve',
              scopeKind: values.scopeKind ?? 'space',
              scopeSite: values.scopeSite ?? null,
              scopeRoom: values.scopeRoom ?? null,
              scopeSpace: values.scopeSpace ?? null,
              managedSystemId: values.managedSystemId ?? null,
              grantedByActorId: values.grantedByActorId ?? ACTOR_ID,
              grantedAt: new Date('2026-01-01T00:00:00.000Z'),
              expiresAt: values.expiresAt ?? null,
              permissionGroupId: values.permissionGroupId ?? null,
              departmentRuleId: values.departmentRuleId ?? null,
            };
            return Object.assign(Promise.resolve(undefined), {
              onConflictDoNothing: async () => undefined,
              returning: async () => [row],
            });
          },
        }),
        update: () => ({
          set: () => ({
            where: async () => {},
          }),
        }),
        execute: async (query: unknown) => {
          if (sqlText(query).includes('workspace_settings')) {
            return {
              rows: [
                {
                  workspace_id: WORKSPACE_ID,
                  voc_cluster_suggestions_enabled: false,
                  coverage_thresholds: {},
                  permission_self_approval: 'allowed',
                  survey_anonymity_threshold: 5,
                },
              ],
            };
          }
          return { rows: [] };
        },
        select: () => ({
          from: (table: unknown) => {
            const name = tableNameOf(table);
            const rows =
              name === 'actors'
                ? [
                    {
                      id: RECIPIENT_ID,
                      workspaceId: WORKSPACE_ID,
                      externalId: 'syn-recipient',
                      displayName: 'Synthetic Recipient',
                      email: 'recipient@example.invalid',
                      roleLevel: 'user',
                      actorType: 'internal_member',
                      role_level: 'user',
                      actor_type: 'internal_member',
                    },
                  ]
                : [];
            return {
              where: () => queryResult(rows),
              innerJoin: () => ({ where: () => queryResult([]) }),
            };
          },
        }),
      }),
    execute: async (query: unknown) => {
      const text = sqlText(query);
      if (text.includes('WITH touched AS') || text.includes('core.sessions')) {
        return {
          rows: [
            {
              session_id: 'syn-sess-id',
              session_workspace_id: WORKSPACE_ID,
              actor_id: ACTOR_ID,
              actor_workspace_id: WORKSPACE_ID,
              actor_type: 'internal_member',
              role_level: 'admin',
              workspace_id: WORKSPACE_ID,
              expires_at: new Date(Date.now() + 60_000).toISOString(),
              revoked_at: null,
              external_id: 'syn-admin',
              display_name: 'Synthetic Admin',
              email: 'admin@example.invalid',
            },
          ],
        };
      }
      if (text.includes('permission_grants') || text.includes('permission_denies') || text.includes('permission_requests')) {
        return { rows: [{ count: 0 }] };
      }
      return { rows: [] };
    },
  } as unknown as Db;

  const createDb = (url: string, opts?: { budgets?: unknown }) => {
    createdUrls.push(url);
    const pool = makePool({
      connectionString: url,
      ...(opts?.budgets ? { max: 10, connectionTimeoutMillis: 5_000 } : {}),
    });
    const handle: DbHandle = {
      db,
      pool,
      close: () => pool.end(),
    };
    return handle;
  };

  return { createDb, createdUrls, poolEnds, poolSpy };
}

function createHarness(over: {
  config?: Partial<AppConfig>;
  missingQueue?: string;
  holdBossStop?: Promise<void>;
  holdLastWork?: { name: string; promise: Promise<void>; onEntered: () => void };
  failListen?: Error;
  failGuard?: Error;
} = {}) {
  const events: string[] = [];
  const logs: unknown[] = [];
  const stderrLines: string[] = [];
  const exitCodes: number[] = [];
  const signals = new Map<ServerSignal, () => void>();
  const bossCtorOptions: Array<Record<string, unknown>> = [];
  const workCalls: Array<{ name: string; opts: unknown }> = [];
  const scheduleCalls: Array<{ name: string; cron: string; data: unknown }> = [];
  const sendCalls: Array<{ name: string; data: unknown; opts: unknown }> = [];
  const storageCalls: Array<{ log: JobLog | undefined }> = [];
  const buildServerCalls: BuildServerOptions[] = [];

  const { createDb, createdUrls, poolEnds, poolSpy } = createFakeDb(events);

  const makeLogger = (): PinoLogger => {
    const logger: Record<string, unknown> = {
      level: 'info',
      info: (...args: unknown[]) => logs.push({ level: 'info', args }),
      warn: (...args: unknown[]) => logs.push({ level: 'warn', args }),
      error: (...args: unknown[]) => logs.push({ level: 'error', args }),
      debug: (...args: unknown[]) => logs.push({ level: 'debug', args }),
      fatal: (...args: unknown[]) => logs.push({ level: 'fatal', args }),
      trace: (...args: unknown[]) => logs.push({ level: 'trace', args }),
      silent: () => {},
      child: () => logger,
    };
    return logger as unknown as PinoLogger;
  };

  const fakeStorage: StorageBackend = {
    async put() {
      return { key: 'unused' };
    },
    async get() {
      throw new Error('unused');
    },
    async delete() {},
    async exists() {
      return false;
    },
  };

  const createBoss = (opts: ConstructorParameters<typeof PgBoss>[0]): PgBoss => {
    bossCtorOptions.push(opts as Record<string, unknown>);
    const boss = {
      on: vi.fn(),
      start: vi.fn(async () => {
        events.push('boss.start');
      }),
      getQueues: vi.fn(async (names?: string[]) => {
        const list = names ?? [...EXPECTED_WORK];
        return list
          .filter((name) => name !== over.missingQueue)
          .map((name) => ({ name }));
      }),
      work: vi.fn(async (name: string, workOpts: unknown) => {
        workCalls.push({ name, opts: workOpts });
        if (over.holdLastWork && name === over.holdLastWork.name) {
          events.push(`boss.work.start:${name}`);
          over.holdLastWork.onEntered();
          await over.holdLastWork.promise;
        }
        events.push(`boss.work:${name}`);
      }),
      schedule: vi.fn(async (name: string, cron: string, data: unknown) => {
        scheduleCalls.push({ name, cron, data });
        events.push(`boss.schedule:${name}`);
      }),
      send: vi.fn(async (name: string, data: unknown, sendOpts: unknown) => {
        sendCalls.push({ name, data, opts: sendOpts });
        events.push(`boss.send:${name}`);
        return 'job-1';
      }),
      getDb: () => ({ executeSql: async () => ({ rows: [] }) }),
      stop: vi.fn(async (stopOpts: unknown) => {
        events.push(`boss.stop:start:${JSON.stringify(stopOpts)}`);
        if (over.holdBossStop) await over.holdBossStop;
        events.push('boss.stop:end');
      }),
    };
    return boss as unknown as PgBoss;
  };

  const deps = {
    loadConfig: () => makeConfig(over.config),
    sourceAssemblyFromEnv: () => ({ sourceReadPort: null, sourceOwnerAccess: denyAllSourceOwners }),
    createDb,
    assertRuntimeDbRole: vi.fn(async () => {
      events.push('guard:runtimeRole');
      if (over.failGuard) throw over.failGuard;
    }),
    assertPlatformIdentityReady: vi.fn(async () => {
      events.push('guard:identityReady');
    }),
    createRootLogger: () => makeLogger(),
    createPlatformSystemsSync: () => ({
      run: vi.fn(async () => {
        events.push('systems.sync');
        return { declaration: 'absent' as const, registered: [], renamed: [], conflicts: [] };
      }),
    }),
    createBoss,
    getStorage: (opts: { log: JobLog }) => {
      storageCalls.push({ log: opts?.log });
      events.push(`getStorage:log=${Boolean(opts?.log)}`);
      return fakeStorage;
    },
    createNotificationEmailChannel: async () => ({ send: async () => {} }),
    buildServer: async (opts: BuildServerOptions) => {
      buildServerCalls.push(opts);
      events.push('buildServer');
      const app = await realBuildServer({ ...opts, storage: fakeStorage });
      app.addHook('onClose', async () => {
        events.push('app.onClose');
      });
      if (over.failListen) {
        app.listen = (async () => {
          events.push('app.listen:fail');
          throw over.failListen;
        }) as typeof app.listen;
      } else {
        const origListen = app.listen.bind(app);
        app.listen = (async (listenOpts: unknown) => {
          events.push('app.listen:start');
          const res = await origListen(listenOpts as { host: string; port: number });
          events.push('app.listen:bound');
          return res;
        }) as typeof origListen;
      }
      return app;
    },
    onSignal: (signal: ServerSignal, listener: () => void) => {
      signals.set(signal, listener);
    },
    exit: (code: number) => {
      events.push(`exit:${code}`);
      exitCodes.push(code);
    },
    reportError: (msg: string) => {
      stderrLines.push(msg);
    },
    writeStderr: (chunk: string) => {
      stderrLines.push(chunk);
    },
  };

  return {
    deps,
    events,
    logs,
    stderrLines,
    exitCodes,
    signals,
    bossCtorOptions,
    workCalls,
    scheduleCalls,
    sendCalls,
    storageCalls,
    buildServerCalls,
    createdUrls,
    poolEnds,
    poolSpy,
  };
}

const cleanups: Array<() => Promise<void> | void> = [];

/** A string-owner bundle serving `syn.rows`, and a snapshot declaring it plus `snapshotOnly` (#4459). */
async function writeMenuFiles(snapshotOnly: readonly string[], bundleOver: Record<string, unknown> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'syn-runner-boot-'));
  cleanups.push(async () => rm(dir, { recursive: true, force: true }));
  const [keyFile, bundleFile, snapshotFile] = ['identity.key', 'bundle.json', 'snapshot.json'].map((name) => join(dir, name)) as [string, string, string];
  const row = (id: string) => ({
    id, menuId: 'syn', paramKeys: ['q'], permission: 'syn:view', requiresScope: false, context: {}, kinds: [], mergeTimeDomain: false,
  });
  const snapshot = menuSnapshot({
    menus: [{ id: 'syn', space: '', permission: 'syn:view', requiresScope: false, context: {} }],
    permissions: ['syn:view'],
    endpoints: ['syn.rows', ...snapshotOnly].map(row),
    actions: [],
  });
  await Promise.all([
    writeFile(keyFile, generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' })),
    writeFile(snapshotFile, JSON.stringify(snapshot)),
    writeFile(bundleFile, JSON.stringify({
      endpoints: [{ id: 'syn.rows' }],
      actions: [],
      permissions: [{ permission: 'syn:view', capability: 'workspace.read' }],
      endpointOwners: { 'syn.rows': '/upstream/syn/rows' },
      ...bundleOver,
    })),
  ]);
  return {
    snapshot,
    config: {
      JOBS_DISABLED: true,
      MENU_DECLARATIONS_FILE: bundleFile,
      MENU_DECLARATIONS_SNAPSHOT_FILE: snapshotFile,
      MENU_UPSTREAM_BASE_URL: 'https://upstream.invalid',
      MENU_IDENTITY_KEY_FILE: keyFile,
      MENU_IDENTITY_KEY_ID: 'k-syn-1',
    } satisfies Partial<AppConfig>,
  };
}

afterEach(async () => {
  while (cleanups.length) {
    await cleanups.pop()?.();
  }
  vi.restoreAllMocks();
});

async function runWithCleanup(h: ReturnType<typeof createHarness>) {
  const running = await runServer(h.deps);
  if (running) {
    cleanups.push(async () => {
      await running.app.close().catch(() => {});
    });
  }
  return running;
}

describe('runServer production runner (#4466 slice 1)', () => {
  it('runs both DB guards before one boss start, shares the target DSN without logging it, and completes the ordered registrar trace (16 work, 13 schedules, 1 boot send) before listen', async () => {
    let releaseLastWork!: () => void;
    let enteredLastWork!: () => void;
    const holdLastWorkPromise = new Promise<void>((resolve) => {
      releaseLastWork = resolve;
    });
    const lastWorkEntered = new Promise<void>((resolve) => {
      enteredLastWork = resolve;
    });
    const h = createHarness({
      holdLastWork: {
        name: 'notifications.dispatch',
        promise: holdLastWorkPromise,
        onEntered: enteredLastWork,
      },
    });
    const runPromise = runWithCleanup(h);
    let running: Awaited<ReturnType<typeof runWithCleanup>>;
    try {
      const entered = await Promise.race([
        lastWorkEntered.then(() => 'entered' as const),
        runPromise.then(
          () => 'completed' as const,
          (err: unknown) => ({ status: 'rejected' as const, err }),
        ),
      ]);
      if (typeof entered === 'object') {
        throw entered.err;
      }
      expect(entered, 'final worker notifications.dispatch must enter before runServer completes').toBe('entered');
      // Yield across an event-loop turn while the final worker registration stays held so
      // an unawaited `boss.work(...)` advances into `buildServer` / `app.listen` before release.
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
      expect(h.events.includes('buildServer')).toBe(false);
      expect(h.events.some((e) => e.startsWith('app.listen'))).toBe(false);
      releaseLastWork();
      running = await runPromise;
    } finally {
      releaseLastWork();
      await runPromise.catch(() => {});
    }
    expect(running).toBeDefined();

    expect(h.createdUrls).toEqual([SYNTHETIC_DSN]);
    expect(h.bossCtorOptions).toHaveLength(1);
    expect(h.bossCtorOptions[0]).toMatchObject({
      connectionString: SYNTHETIC_DSN,
      schema: 'pgboss',
      migrate: false,
      createSchema: false,
      supervise: true,
      schedule: true,
    });

    expect(h.events.filter((e) => e === 'boss.start')).toHaveLength(1);
    const roleIdx = h.events.indexOf('guard:runtimeRole');
    const readyIdx = h.events.indexOf('guard:identityReady');
    const bossStartIdx = h.events.indexOf('boss.start');
    const buildServerIdx = h.events.indexOf('buildServer');
    const listenIdx = h.events.indexOf('app.listen:start');
    expect(roleIdx).toBeGreaterThanOrEqual(0);
    expect(readyIdx).toBeGreaterThan(roleIdx);
    expect(bossStartIdx).toBeGreaterThan(readyIdx);
    expect(buildServerIdx).toBeGreaterThan(bossStartIdx);
    expect(listenIdx).toBeGreaterThan(buildServerIdx);

    // Every work/schedule/send completes in exact interleaved order strictly before listen.
    expect(h.workCalls.map((c) => c.name)).toEqual([...EXPECTED_WORK]);
    expect(h.workCalls.every((c) => JSON.stringify(c.opts) === '{"includeMetadata":true}')).toBe(true);
    expect(h.scheduleCalls.map((c) => [c.name, c.cron, c.data])).toEqual(
      EXPECTED_SCHEDULES.map(([name, cron, data]) => [name, cron, data]),
    );
    expect(h.sendCalls).toEqual([
      {
        name: 'knowledge.search.backfill',
        data: { correlation_id: 'boot' },
        opts: { singletonKey: 'boot' },
      },
    ]);
    const isRegistrarEvent = (e: string) =>
      e.startsWith('boss.work:') || e.startsWith('boss.schedule:') || e.startsWith('boss.send:');
    expect(h.events.slice(0, listenIdx).filter(isRegistrarEvent)).toEqual([...EXPECTED_REGISTRAR_TRACE]);
    expect(h.events.slice(listenIdx).filter(isRegistrarEvent)).toEqual([]);
    expect(h.events.indexOf('boss.work:notifications.dispatch')).toBeLessThan(buildServerIdx);

    // First getStorage call receives the structured job log before buildServer.
    expect(h.storageCalls).toHaveLength(1);
    expect(h.storageCalls[0]?.log).toBeDefined();
    expect(h.events.indexOf('getStorage:log=true')).toBeLessThan(h.events.indexOf('buildServer'));

    // DSN / secret marker never appears in any log or stderr output.
    const emitted = JSON.stringify({ logs: h.logs, stderr: h.stderrLines });
    expect(emitted).not.toContain(SECRET_MARKER);
    expect(emitted).not.toContain(SYNTHETIC_DSN);
  });

  it('keeps all VOC work and schedule registrations when embeddings are disabled', async () => {
    const h = createHarness({ config: { EMBEDDING_PROVIDER: 'disabled' } });
    await runWithCleanup(h);
    const vocWork = h.workCalls.map((c) => c.name).filter((n) => n.startsWith('voc.') || n.startsWith('tasks.'));
    expect(vocWork).toEqual([
      'voc.similarity_preview_cleanup',
      'voc.embed_voc',
      'voc.embedding_backfill',
      'voc.cluster_autogen_shadow',
      'voc.cluster_suggestions',
      'tasks.create_public_update_review_candidates',
    ]);
    expect(h.scheduleCalls.map((c) => c.name).filter((n) => n.startsWith('voc.'))).toEqual([
      'voc.similarity_preview_cleanup',
      'voc.embedding_backfill',
      'voc.cluster_autogen_shadow',
      'voc.cluster_suggestions',
    ]);
  });

  it('keeps pg-boss started without supervisor, scheduler or registrars when JOBS_DISABLED=true', async () => {
    const h = createHarness({ config: { JOBS_DISABLED: true } });
    await runWithCleanup(h);

    expect(h.bossCtorOptions).toHaveLength(1);
    expect(h.bossCtorOptions[0]).toMatchObject({ supervise: false, schedule: false });
    expect(h.events.filter((e) => e === 'boss.start')).toHaveLength(1);
    expect(h.workCalls).toEqual([]);
    expect(h.scheduleCalls).toEqual([]);
    expect(h.sendCalls).toEqual([]);
    expect(JSON.stringify(h.logs)).toContain('jobs disabled');
  });

  it('exits 1 without starting boss or listening when a DB guard fails', async () => {
    const h = createHarness({ failGuard: new RuntimeRoleError('wrong role') });
    const running = await runServer(h.deps);
    expect(running).toBeUndefined();
    expect(h.bossCtorOptions).toHaveLength(0);
    expect(h.events.some((e) => e.startsWith('app.listen'))).toBe(false);
    expect(h.exitCodes).toEqual([1]);
    expect(h.stderrLines).toEqual(['wrong role']);
  });

  it('rejects partial registration failure with the original error before listen', async () => {
    const h = createHarness({ missingQueue: 'platform.address_states_purge' });
    await expect(runServer(h.deps)).rejects.toThrow(/platform\.address_states_purge/);
    expect(h.events.some((e) => e.startsWith('app.listen'))).toBe(false);
  });

  it('stops boss, closes runtime pool and exits 1 on listen failure', async () => {
    const h = createHarness({ failListen: new Error('EADDRINUSE') });
    const running = await runServer(h.deps);
    expect(running).toBeUndefined();
    const stopIdx = h.events.findIndex((e) => e.startsWith('boss.stop:start'));
    const poolEndIdx = h.events.indexOf('pool.end:0');
    const exitIdx = h.events.indexOf('exit:1');
    expect(stopIdx).toBeGreaterThan(-1);
    expect(poolEndIdx).toBeGreaterThan(stopIdx);
    expect(exitIdx).toBeGreaterThan(poolEndIdx);
    expect(h.exitCodes).toEqual([1]);
  });

  it('drains on SIGTERM with readiness 200->503 and liveness 200 during held boss stop, then closes app-owned pools once before runtime pool across repeated signals', async () => {
    let releaseBossStop!: () => void;
    const holdBossStop = new Promise<void>((resolve) => {
      releaseBossStop = resolve;
    });
    const h = createHarness({ holdBossStop });
    const running = defined(await runWithCleanup(h), 'running server');

    const beforeReady = await running.app.inject({ method: 'GET', url: '/health/ready' });
    expect(beforeReady.statusCode).toBe(200);

    const onTerm = defined(h.signals.get('SIGTERM'), 'SIGTERM handler');
    const onInt = defined(h.signals.get('SIGINT'), 'SIGINT handler');
    expect(onTerm).toBeTypeOf('function');
    expect(onInt).toBeTypeOf('function');

    onTerm();
    onInt(); // repeated signal must be ignored (single-shot)

    await vi.waitFor(() => {
      expect(h.events.some((e) => e.startsWith('boss.stop:start'))).toBe(true);
    });

    const duringReady = await running.app.inject({ method: 'GET', url: '/health/ready' });
    const duringLive = await running.app.inject({ method: 'GET', url: '/health/live' });
    expect(duringReady.statusCode).toBe(503);
    expect(duringLive.statusCode).toBe(200);
    expect(h.poolEnds).toEqual([]);

    releaseBossStop();
    await vi.waitFor(() => {
      expect(h.exitCodes).toEqual([0]);
    });

    // App-owned pools (2 = importApplyRunnerPool, 1 = selfApprovalPool) close once before runtime pool (0).
    expect(h.poolEnds).toEqual([2, 1, 0]);
    expect(h.events.filter((e) => e.startsWith('boss.stop:start'))).toHaveLength(1);
    expect(h.exitCodes).toEqual([0]);
  });

  it('forwards valid configured menu queries with a non-empty allowed param, rejects an extra param, carries bootstrap/requirements/spaces, and fails closed on invalid declarations before listen', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'syn-runner-menu-'));
    cleanups.push(async () => rm(dir, { recursive: true, force: true }));

    const { privateKey } = generateKeyPairSync('ed25519');
    const keyFile = join(dir, 'identity.key');
    const bundleFile = join(dir, 'bundle.json');
    const snapshotFile = join(dir, 'snapshot.json');
    const badBundleFile = join(dir, 'bad-bundle.json');

    await Promise.all([
      writeFile(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' })),
      writeFile(
        bundleFile,
        JSON.stringify({
          endpoints: [
            {
              id: 'syn.rows',
              menuId: 'syn',
              paramKeys: ['q'],
              permission: 'syn:view',
              requiresScope: false,
              context: {},
              mergeTimeDomain: false,
            },
          ],
          actions: [],
          permissions: [{ permission: 'syn:view', capability: 'workspace.read' }],
          endpointOwners: { 'syn.rows': '/upstream/syn/rows' },
        }),
      ),
      writeFile(
        snapshotFile,
        JSON.stringify(
          menuSnapshot({
            menus: [
              {
                id: 'syn',
                space: 'syn-space',
                permission: 'syn:view',
                requiresScope: false,
                context: {},
              },
              {
                id: 'syn-undeclared',
                space: 'syn-space',
                permission: 'syn:missing',
                requiresScope: false,
                context: {},
              },
            ],
            permissions: ['syn:view', 'syn:missing'],
            endpoints: [
              {
                id: 'syn.rows',
                menuId: 'syn',
                paramKeys: ['q'],
                permission: 'syn:view',
                requiresScope: false,
                context: {},
                kinds: [],
                mergeTimeDomain: false,
              },
            ],
            actions: [],
          }),
        ),
      ),
      writeFile(badBundleFile, '{ invalid json'),
    ]);

    // Invalid declaration stops boot before listen.
    const invalid = createHarness({
      config: {
        JOBS_DISABLED: true,
        MENU_DECLARATIONS_FILE: badBundleFile,
        MENU_DECLARATIONS_SNAPSHOT_FILE: snapshotFile,
      },
    });
    await expect(runServer(invalid.deps)).rejects.toThrow();
    expect(invalid.events.some((e) => e.startsWith('app.listen'))).toBe(false);

    // Valid declaration forwards allowed param and rejects extra param.
    const fetchedCalls: Array<{ url: string; body: unknown }> = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const headers = new Headers(init?.headers);
      const cid = headers.get('x-correlation-id') ?? '';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      fetchedCalls.push({ url, body });
      return new Response(
        JSON.stringify({
          outcome: 'ok',
          data: [{ id: 'row-1' }],
          assessments: [],
          trust: null,
          correlationId: cid,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;
    cleanups.push(() => {
      globalThis.fetch = origFetch;
    });

    const valid = createHarness({
      config: {
        JOBS_DISABLED: true,
        PERMISSION_SPACE_GRANTS: 'enabled',
        MENU_DECLARATIONS_FILE: bundleFile,
        MENU_DECLARATIONS_SNAPSHOT_FILE: snapshotFile,
        MENU_UPSTREAM_BASE_URL: 'https://upstream.invalid',
        MENU_IDENTITY_KEY_FILE: keyFile,
        MENU_IDENTITY_KEY_ID: 'k-syn-1',
      },
    });
    const running = defined(await runWithCleanup(valid), 'running server');

    // Requirements and menuSpaces are handed straight through to buildServer.
    const passed = valid.buildServerCalls[0];
    expect(passed?.menuRequirements).toEqual([
      { id: 'syn', permission: 'syn:view' },
      { id: 'syn-undeclared', permission: 'syn:missing' },
    ]);
    expect(passed?.menuSpaces?.get('syn')).toBe('syn-space');
    expect(passed?.menuDispatch).toHaveLength(1);

    // Requirements consumer: undeclared menu permission logs a warning and appears in usage-summary.
    const expectedFindings = undeclaredMenuPermissions(
      [{ id: 'syn-undeclared', permission: 'syn:missing' }],
      [],
    );
    const warningMessages = valid.logs
      .filter((entry) => (entry as { level: string }).level === 'warn')
      .map((entry) => String((entry as { args: unknown[] }).args[0] ?? ''));
    expect(warningMessages).toContain(`menu syn-undeclared: ${expectedFindings[0]?.reason}`);

    const summary = await running.app.inject({
      method: 'GET',
      url: '/api/v1/platform/usage-summary?preset=all',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_COOKIE}` },
    });
    expect(summary.statusCode).toBe(200);
    expect(summary.json().outcome).toBe('ok');
    expect(summary.json().data.undeclaredMenuPermissions).toEqual(expectedFindings);

    // Space consumer: enabled Space grant catalog lookup and direct-grant authorization read menuSpaces.
    const grantList = await running.app.inject({
      method: 'GET',
      url: '/permissions/grants?scope_kind=space',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_COOKIE}` },
    });
    expect(grantList.statusCode).toBe(200);
    expect(grantList.json().items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: GRANT_IN_ID, scope_space: 'syn-space', in_catalog: true }),
        expect.objectContaining({ id: GRANT_OUT_ID, scope_space: 'other-space', in_catalog: false }),
      ]),
    );

    const grantOutside = await running.app.inject({
      method: 'POST',
      url: '/permissions/grants',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_COOKIE}` },
      payload: {
        actor_id: RECIPIENT_ID,
        capability: 'saved_view.approve',
        scope_kind: 'space',
        scope_space: 'other-space',
        reason: 'Synthetic outside space grant',
      },
    });
    expect(grantOutside.statusCode).toBe(422);
    expect(grantOutside.json().message).toContain('space is not in the menu declaration snapshot');

    const grantInside = await running.app.inject({
      method: 'POST',
      url: '/permissions/grants',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_COOKIE}` },
      payload: {
        actor_id: RECIPIENT_ID,
        capability: 'saved_view.approve',
        scope_kind: 'space',
        scope_space: 'syn-space',
        reason: 'Synthetic configured space grant',
      },
    });
    expect(grantInside.statusCode, JSON.stringify(valid.logs.filter((l) => (l as { level: string }).level === 'error'))).toBe(201);
    expect(grantInside.json()).toMatchObject({
      actor_id: RECIPIENT_ID,
      capability: 'saved_view.approve',
      scope_kind: 'space',
      scope_space: 'syn-space',
    });

    // Bootstrap exposes the declared permission.
    const boot = await running.app.inject({
      method: 'GET',
      url: '/api/v1/platform/bootstrap',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_COOKIE}` },
    });
    expect(boot.statusCode, JSON.stringify(valid.logs.filter((l) => (l as { level: string }).level === 'error'))).toBe(200);
    expect(boot.json().session?.grantablePermissions).toContain('syn:view');
    expect(boot.json().session?.user?.permissions).toContain('syn:view');

    // Valid query with non-empty allowed param forwards to upstream.
    const okRes = await running.app.inject({
      method: 'POST',
      url: '/api/v1/menu-query',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_COOKIE}` },
      payload: { endpoint: 'syn.rows', params: { q: 'hello-syn' }, context: {} },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json()).toMatchObject({ outcome: 'ok', data: [{ id: 'row-1' }] });
    expect(fetchedCalls).toHaveLength(1);
    expect(fetchedCalls[0]?.url).toContain('/upstream/syn/rows');
    expect(fetchedCalls[0]?.body).toMatchObject({ endpoint: 'syn.rows', params: { q: 'hello-syn' } });

    // Extra undeclared param is rejected without calling upstream.
    const extraRes = await running.app.inject({
      method: 'POST',
      url: '/api/v1/menu-query',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_COOKIE}` },
      payload: { endpoint: 'syn.rows', params: { q: 'hello-syn', extra: 'nope' }, context: {} },
    });
    expect(fetchedCalls).toHaveLength(1);
    expect(extraRes.json().outcome).toBe('error');
  });

  it('refuses the boot when the snapshot file holds an endpoint nobody serves, and accepts one a server module serves (#4459)', async () => {
    const missing = createHarness({ config: (await writeMenuFiles(['home.notices', 'sample.demo.x', 'sample.demo.y'])).config });
    const error = await runServer(missing.deps).then(() => undefined, (reason: unknown) => reason);
    expect(error).toBeInstanceOf(MenuDispatchRegistrationError);
    const { problems } = error as MenuDispatchRegistrationError;
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('["sample.demo.x","sample.demo.y"]');
    expect(missing.events.some((e) => e.startsWith('app.listen'))).toBe(false);

    const served = createHarness({ config: (await writeMenuFiles(['home.notices'])).config });
    expect(await runWithCleanup(served)).toBeDefined();
  });

  it('refuses the boot with the message the upgrade check gives for the same files (#4655)', async () => {
    const { config } = await writeMenuFiles(['home.notices', 'sample.demo.x', 'sample.demo.y']);
    const refusal = (run: Promise<unknown>) => run.then(() => 'accepted', (reason: unknown) => (reason as Error).message);
    const boot = await refusal(runServer(createHarness({ config }).deps));
    expect(boot).toContain('["sample.demo.x","sample.demo.y"]');
    expect(await refusal(checkMenuDeclarations(config.MENU_DECLARATIONS_FILE, config.MENU_DECLARATIONS_SNAPSHOT_FILE))).toBe(boot);
  });

  it('boots with a deliberately absent endpoint the bundle lists and answers endpoint_not_implemented; refuses a listed id a module serves (#4459)', async () => {
    const listed = createHarness({ config: (await writeMenuFiles(['sample.demo.x'], { unimplementedEndpoints: ['sample.demo.x'] })).config });
    const running = defined(await runWithCleanup(listed), 'running server');
    const answer = await running.app.inject({
      method: 'POST',
      url: '/api/v1/menu-query',
      headers: { cookie: `${SESSION_COOKIE_NAME}=${SESSION_COOKIE}` },
      payload: { endpoint: 'sample.demo.x', params: {}, context: {} },
    });
    expect(answer.json()).toMatchObject({ outcome: 'error', message: 'endpoint_not_implemented' });

    const served = createHarness({ config: (await writeMenuFiles(['home.notices'], { unimplementedEndpoints: ['home.notices'] })).config });
    await expect(runServer(served.deps)).rejects.toThrow(/home\.notices: .*this server implements it/);
  });

  it('starts when the list the refusal shows is pasted as unimplementedEndpoints of the same bundle (#4459)', async () => {
    const snapshotOnly = ['home.notices', 'sample.demo.x', 'sample.demo.y'];
    const refusedBoot = createHarness({ config: (await writeMenuFiles(snapshotOnly)).config });
    const error = await runServer(refusedBoot.deps).then(() => undefined, (reason: unknown) => reason);
    const list = defined(/\[.*\]$/m.exec((error as Error).message)?.[0], 'list in the refusal');
    const unimplementedEndpoints: unknown = JSON.parse(list);
    expect(unimplementedEndpoints).toEqual(['sample.demo.x', 'sample.demo.y']);
    const pasted = createHarness({ config: (await writeMenuFiles(snapshotOnly, { unimplementedEndpoints })).config });
    expect(await runWithCleanup(pasted)).toBeDefined();
  });

  it('answers declarations_stale on both menu ports with the digest of the snapshot file (#4459)', async () => {
    const { config, snapshot } = await writeMenuFiles([]);
    const harness = createHarness({ config });
    const running = defined(await runWithCleanup(harness), 'running server');
    const web = `sha256:${'b'.repeat(64)}`;
    const headers = { cookie: `${SESSION_COOKIE_NAME}=${SESSION_COOKIE}`, 'x-platform-declarations': web };
    const message = `declarations_stale: web ${web}, server ${snapshot.digest}`;
    const query = await running.app.inject({ method: 'POST', url: '/api/v1/menu-query', headers, payload: { endpoint: 'sample.demo.x', params: {}, context: {} } });
    expect(query.json()).toMatchObject({ outcome: 'error', message });
    // The fake database holds no session row, so the CSRF read gets one here.
    const { db } = defined(harness.buildServerCalls[0], 'buildServer call').dbHandle;
    const rows = { where: () => ({ limit: async () => [{ csrfToken: 'syn-csrf-token' }] }) };
    vi.spyOn(db, 'select').mockReturnValue({ from: () => rows } as never);
    const action = await running.app.inject({
      method: 'POST', url: '/api/v1/menu-action', headers: { ...headers, 'x-csrf-token': 'syn-csrf-token' }, payload: { action: 'sample.demo.x', context: {}, input: {}, idempotencyKey: randomUUID() },
    });
    expect(action.json(), action.body).toMatchObject({ outcome: 'error', message });
  });

  it('records a differing web digest once in the server log (#4459)', async () => {
    const { config, snapshot } = await writeMenuFiles([]);
    const harness = createHarness({ config });
    const running = defined(await runWithCleanup(harness), 'running server');
    const web = `sha256:${'b'.repeat(64)}`;
    const headers = { cookie: `${SESSION_COOKIE_NAME}=${SESSION_COOKIE}`, 'x-platform-declarations': web };
    for (let sent = 0; sent < 2; sent += 1) await running.app.inject({ method: 'POST', url: '/api/v1/menu-query', headers, payload: { endpoint: 'sample.demo.x', params: {}, context: {} } });
    const recorded = harness.logs.filter((entry) => JSON.stringify(entry).includes(web));
    expect(recorded).toEqual([{ level: 'warn', args: [{ web, server: snapshot.digest }, expect.any(String)] }]);
  });
});
