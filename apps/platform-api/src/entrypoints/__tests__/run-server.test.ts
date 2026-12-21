// Production runner tests (#4466 slice 1): exercises the REAL `runServer` with
// controlled resource factories and signal delivery — no registrar list and no
// shutdown sequence are supplied by this test.

import { generateKeyPairSync } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import pg from 'pg';
import type { PgBoss } from 'pg-boss';
import type { Logger as PinoLogger } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AppConfig } from '../../config.js';
import type { Db, DbHandle } from '../../db/client.js';
import { RuntimeRoleError } from '../../db/runtime-role.js';
import type { JobLog } from '../../lib/job-log.js';
import type { StorageBackend } from '../../lib/storage/index.js';
import { SESSION_COOKIE_NAME } from '../../middleware/require-session.js';
import { denyAllSourceOwners } from '../../modules/log-explorer/deps.js';
import { buildServer as realBuildServer, type BuildServerOptions } from '../../server.js';
import { defined } from '../../test-support/defined.js';
import { menuSnapshot } from '../../test-support/menu-snapshot.js';
import { type ServerSignal, runServer, type RunningServer } from '../run-server.js';

const WORKSPACE_ID = '00000000-0000-4000-8000-000000000025';
const ACTOR_ID = '10000000-0000-4000-8000-000000000001';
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

  const emptyWhere = () =>
    Object.assign(Promise.resolve([]), {
      limit: async () => [],
      orderBy: () => Object.assign(Promise.resolve([]), { limit: async () => [] }),
    });
  const db = {
    select: () => ({
      from: () => ({
        where: emptyWhere,
        innerJoin: () => ({ where: emptyWhere }),
      }),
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
        insert: () => ({ values: async () => {} }),
        execute: async () => ({ rows: [] }),
        select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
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

afterEach(async () => {
  while (cleanups.length) {
    await cleanups.pop()?.();
  }
  vi.restoreAllMocks();
});

async function runWithCleanup(h: ReturnType<typeof createHarness>): Promise<RunningServer | undefined> {
  const running = await runServer(h.deps);
  if (running) {
    cleanups.push(async () => {
      await running.app.close().catch(() => {});
    });
  }
  return running;
}

describe('runServer production runner (#4466 slice 1)', () => {
  it('runs both DB guards before one boss start, shares the target DSN without logging it, and registers all 7 groups (16 work, 13 schedules, 1 boot send) before listen', async () => {
    const h = createHarness();
    const running = await runWithCleanup(h);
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

    const roleIdx = h.events.indexOf('guard:runtimeRole');
    const readyIdx = h.events.indexOf('guard:identityReady');
    const bossStartIdx = h.events.indexOf('boss.start');
    const listenIdx = h.events.indexOf('app.listen:start');
    expect(roleIdx).toBeGreaterThanOrEqual(0);
    expect(readyIdx).toBeGreaterThan(roleIdx);
    expect(bossStartIdx).toBeGreaterThan(readyIdx);
    expect(listenIdx).toBeGreaterThan(bossStartIdx);

    // Every work/schedule/send happens before listen and with exact names, crons and options.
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
    for (const name of EXPECTED_WORK) {
      expect(h.events.indexOf(`boss.work:${name}`)).toBeLessThan(listenIdx);
    }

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
            ],
            permissions: ['syn:view'],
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
    expect(passed?.menuRequirements).toEqual([{ id: 'syn', permission: 'syn:view' }]);
    expect(passed?.menuSpaces?.get('syn')).toBe('syn-space');
    expect(passed?.menuDispatch).toHaveLength(1);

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
});
