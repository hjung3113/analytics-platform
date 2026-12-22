// Bounded emitted-artifact boot test (#4466 slice 1): builds the package once
// with its own `build` script in `beforeAll`, clones the already-migrated
// integration DB into an exclusive scratch DB (`WITH TEMPLATE`, since
// `platform_migrate` has no `CREATEDB` and historical migrations 0000..0075
// reference `fops_*` roles removed by cutover 0076), spawns the compiled
// `dist/index.js` against that scratch DB and a synthetic in-test
// S3-compatible readiness stub (HeadBucket 200), verifies `/health/ready` 200
// with all dependencies healthy and clean SIGTERM exit 0 — once with jobs
// enabled and once with JOBS_DISABLED=true — then asserts the shared DB's
// `core.managed_systems` is unchanged and drops the scratch DB even on failure.
//
// The second suite (#4466 slice 2a) boots the core entry from source on a clone emptied of seed, suite and product
// rows (`emptyScratchDb`), and pins the product files its closure (`tsconfig.core.json`) still reaches. Nothing
// ships a core build yet, so it lists the closure without emitting.

import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { is } from 'drizzle-orm';
import { getTableConfig, getViewConfig, PgTable, PgView } from 'drizzle-orm/pg-core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { truncateProductTables } from '../../test-support/reset-database.js';

const PACKAGE_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const DIST_ENTRY = fileURLToPath(new URL('../../../dist/index.js', import.meta.url));
const CORE_ENTRY = fileURLToPath(new URL('../core.ts', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../../../../..', import.meta.url));
const MIGRATIONS_DIR = join(PACKAGE_ROOT, 'migrations');
const OWNERS_JSON = join(REPO_ROOT, 'tooling/architecture/owners.json');
const SCHEMA_OWNERS_JSON = join(REPO_ROOT, 'tooling/architecture/check-boundaries.schema-owners.json');
const SHARED_SOURCE = 'packages/feature/shared/src/';
const SCHEMA_SOURCE = 'apps/platform-api/src/db/schema/';
// The one schema file that defines no table: SQL text helpers every schema file uses.
const SCHEMA_HELPERS = `${SCHEMA_SOURCE}check-values.ts`;
const TSX_LOADER = createRequire(import.meta.url).resolve('tsx');
const APP_URL = process.env.DATABASE_URL ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const ADMIN_URL = process.env.CI_PG_ADMIN_URL ?? '';
const STORAGE_BUCKET = 'syn-ready-bucket';
const BUILD_CMD_TIMEOUT_MS = 170_000;
const BUILD_HOOK_TIMEOUT_MS = 180_000;
const SCRATCH_DB_PREFIX = 'platform_boot_';
const SCRUBBED_CHILD_ENV_KEYS = [
  'CI_PG_ADMIN_URL',
  'DATABASE_URL_MIGRATE',
  'TEST_DB_ALLOW_RESET',
  'TEST_DB_RESET_TARGET',
  'PGHOST',
  'PGHOSTADDR',
  'PGPORT',
  'PGUSER',
  'PGDATABASE',
  'PGSERVICE',
  'PGSERVICEFILE',
  'PGOPTIONS',
] as const;
const REDIRECTING_QUERY_PARAMS = new Set([
  'host',
  'hostaddr',
  'port',
  'user',
  'dbname',
  'database',
  'options',
  'service',
]);
const execFileAsync = promisify(execFile);
const runIntegration = Boolean(APP_URL && WORKSPACE_ID);

interface ManagedSystemCounts {
  total: number;
  active_platform: number;
}

interface ScratchDbConfig {
  adminUrl: string;
  sourceDb: string;
  scratchDb: string;
  scratchAppUrl: string;
}

function quoteIdent(ident: string): string {
  return `"${ident.replaceAll('"', '""')}"`;
}

function assertNoRedirectingParams(url: URL, label: string): void {
  for (const key of url.searchParams.keys()) {
    if (REDIRECTING_QUERY_PARAMS.has(key.toLowerCase())) {
      throw new Error(`${label} must not set query parameter '${key}'`);
    }
  }
}

function resolveScratchDbConfig(): ScratchDbConfig {
  if (!ADMIN_URL) {
    throw new Error(
      'artifact-boot.integration.test.ts requires CI_PG_ADMIN_URL to clone an isolated scratch database ' +
        '(platform_migrate has no CREATEDB and migrations 0000..0075 require pre-cutover fops_* roles).',
    );
  }
  const appUrl = new URL(APP_URL);
  const adminUrl = new URL(ADMIN_URL);
  for (const [parsed, label] of [
    [appUrl, 'DATABASE_URL'],
    [adminUrl, 'CI_PG_ADMIN_URL'],
  ] as const) {
    if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
      throw new Error(`${label} must use postgres:// or postgresql://`);
    }
    assertNoRedirectingParams(parsed, label);
    if ((parsed.port || '5432') === '5434') {
      throw new Error(`refusing ${label} on port 5434 (development database)`);
    }
  }
  const appPort = appUrl.port || '5432';
  const adminPort = adminUrl.port || '5432';
  if (appUrl.hostname !== adminUrl.hostname || appPort !== adminPort) {
    throw new Error(
      `CI_PG_ADMIN_URL (${adminUrl.hostname}:${adminPort}) must target the same Postgres server as DATABASE_URL (${appUrl.hostname}:${appPort})`,
    );
  }
  const sourceDb = decodeURIComponent(appUrl.pathname.replace(/^\//, ''));
  const adminDb = decodeURIComponent(adminUrl.pathname.replace(/^\//, ''));
  if (!sourceDb) {
    throw new Error('DATABASE_URL must name a database');
  }
  if (adminDb === sourceDb) {
    throw new Error('CI_PG_ADMIN_URL must connect to a database other than DATABASE_URL (e.g. /postgres) to clone WITH TEMPLATE');
  }
  const scratchDb = `${SCRATCH_DB_PREFIX}${randomBytes(6).toString('hex')}`;
  const scratchUrl = new URL(appUrl.toString());
  scratchUrl.pathname = `/${encodeURIComponent(scratchDb)}`;
  return {
    adminUrl: ADMIN_URL,
    sourceDb,
    scratchDb,
    scratchAppUrl: scratchUrl.toString(),
  };
}

async function queryManagedSystemCounts(connectionString: string): Promise<ManagedSystemCounts> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    const res = await client.query<ManagedSystemCounts>(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE external_key = 'platform' AND archived_at IS NULL)::int AS active_platform
         FROM core.managed_systems`,
    );
    return res.rows[0] ?? { total: 0, active_platform: 0 };
  } finally {
    await client.end();
  }
}

async function dropScratchDb(config: ScratchDbConfig | undefined): Promise<void> {
  if (!config) return;
  const admin = new pg.Client({ connectionString: config.adminUrl });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${quoteIdent(config.scratchDb)} WITH (FORCE)`);
  } finally {
    await admin.end();
  }
}

async function runPnpm(args: readonly string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync('pnpm', [...args], {
      cwd: PACKAGE_ROOT,
      maxBuffer: 10 * 1024 * 1024,
      timeout: BUILD_CMD_TIMEOUT_MS,
    });
    return stdout;
  } catch (err) {
    const detail = err as {
      message?: string;
      code?: number | string | null;
      signal?: string | null;
      stdout?: string;
      stderr?: string;
    };
    const parts = [
      `pnpm ${args.join(' ')} failed (code=${String(detail.code ?? 'unknown')}, signal=${String(detail.signal ?? 'none')})`,
      detail.message ?? '',
      detail.stdout ? `stdout:\n${detail.stdout}` : '',
      detail.stderr ? `stderr:\n${detail.stderr}` : '',
    ].filter(Boolean);
    throw new Error(parts.join('\n'));
  }
}

async function buildArtifact(): Promise<void> {
  await runPnpm(['run', 'build']);
  if (!existsSync(DIST_ENTRY)) {
    throw new Error(`pnpm --filter @ap/platform-api build succeeded but did not emit ${DIST_ENTRY}`);
  }
}

/**
 * The source files the core entry reaches, as `/`-separated repository paths without installed dependencies. The
 * compiler resolves them from `tsconfig.core.json` and writes nothing.
 */
async function listCoreClosure(): Promise<string[]> {
  const stdout = await runPnpm(['exec', 'tsc', '-p', 'tsconfig.core.json', '--listFilesOnly']);
  return stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => relative(REPO_ROOT, line).split(sep).join('/'))
    .filter((file) => !file.split('/').includes('node_modules'));
}

/** The modules that own the tables and views a schema file defines, from the reviewed table owner list. */
async function schemaFileOwners(file: string, tableOwners: ReadonlyMap<string, string>): Promise<string[]> {
  const exported = Object.values((await import(join(REPO_ROOT, file))) as Record<string, unknown>);
  const relations: { schema: string | undefined; name: string }[] = [
    ...exported.filter((value) => is(value, PgTable)).map((table) => getTableConfig(table)),
    ...exported.filter((value) => is(value, PgView)).map((view) => getViewConfig(view)),
  ];
  if (relations.length === 0) throw new Error(`${file} defines no table, so the owner list cannot say whose it is`);
  return relations.map(({ schema, name }) => {
    const owner = tableOwners.get(`${schema ?? 'public'}.${name}`);
    if (!owner) throw new Error(`${file}: ${schema}.${name} has no owner in check-boundaries.schema-owners.json`);
    return owner;
  });
}

/**
 * What a file closure holds of the products: a module by name (its `serverModules` role), a shared definition outside
 * `src/core/` and a schema file by path, any other product package by name (its owner role). A schema file is a product's
 * when no server-platform module owns a table in it, as in boundary rule 14.
 */
async function productReach(files: readonly string[]): Promise<string[]> {
  const { owners, serverModules } = JSON.parse(readFileSync(OWNERS_JSON, 'utf8')) as {
    owners: Record<string, string>;
    serverModules: { modules: Record<string, string> };
  };
  const tableOwners = new Map(
    (JSON.parse(readFileSync(SCHEMA_OWNERS_JSON, 'utf8')) as { owners: [string, string][] }).owners,
  );
  const roleOf = (module: string) => {
    const role = serverModules.modules[module];
    if (!role) throw new Error(`module ${module} has no serverModules role in owners.json`);
    return role;
  };
  const packageDirs = Object.keys(owners);
  const reached = new Set<string>();
  for (const file of files) {
    const module = /^apps\/platform-api\/src\/modules\/([^/]+)\//.exec(file)?.[1];
    if (module) {
      const role = roleOf(module);
      if (role === 'server-reference' || role === 'server-log-eqv') reached.add(module);
      continue;
    }
    if (file.startsWith(SCHEMA_SOURCE) && file !== SCHEMA_HELPERS) {
      const roles = (await schemaFileOwners(file, tableOwners)).map(roleOf);
      if (!roles.includes('server-platform')) reached.add(file);
      continue;
    }
    if (file.startsWith(SHARED_SOURCE)) {
      if (!file.startsWith(`${SHARED_SOURCE}core/`)) reached.add(file);
      continue;
    }
    const dir = packageDirs.find((candidate) => file.startsWith(`${candidate}/`));
    if (!dir) throw new Error(`${file} is in no workspace package owners.json names`);
    if (/^(feature|eqv)-/.test(owners[dir] ?? '')) {
      const manifest = JSON.parse(readFileSync(join(REPO_ROOT, dir, 'package.json'), 'utf8')) as { name: string };
      reached.add(manifest.name);
    }
  }
  return [...reached].sort();
}

async function startStorageStub(): Promise<{ endpoint: string; headBucketCount: () => number; close: () => Promise<void> }> {
  let count = 0;
  const server: HttpServer = createHttpServer((req, res) => {
    const path = (req.url ?? '').split('?')[0];
    if (req.method === 'HEAD' && (path === `/${STORAGE_BUCKET}` || path === `/${STORAGE_BUCKET}/`)) {
      count += 1;
      res.writeHead(200);
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    endpoint: `http://127.0.0.1:${port}`,
    headBucketCount: () => count,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitForReady(
  port: number,
  deadlineMs: number,
  exitPromise: Promise<{ code: number | null; signal: NodeJS.Signals | null }>,
): Promise<Response> {
  const deadline = Date.now() + deadlineMs;
  let exited = false;
  let exitInfo: { code: number | null; signal: NodeJS.Signals | null } | undefined;
  void exitPromise.then((info) => {
    exited = true;
    exitInfo = info;
  });
  let lastError: unknown;
  while (Date.now() < deadline) {
    if (exited) {
      throw new Error(`child exited before ready: ${JSON.stringify(exitInfo)}`);
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health/ready`, {
        signal: AbortSignal.timeout(1_500),
      });
      if (res.status === 200) return res;
      const body = await res.text();
      lastError = new Error(`ready returned ${res.status}: ${body}`);
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw lastError instanceof Error ? lastError : new Error('timed out waiting for readiness');
}

async function bootAndStop(databaseUrl: string, extraEnv: Record<string, string>, entry: string = DIST_ENTRY) {
  const port = await freePort();
  const storageStub = await startStorageStub();
  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  for (const key of SCRUBBED_CHILD_ENV_KEYS) delete childEnv[key];
  // Workspace-loader limitation: local package exports for @ap/feature-shared and @eqv/core
  // point at TypeScript source (staged to JS only in apps/platform-api/Dockerfile). Running
  // compiled dist/index.js with --import tsx exercises the emitted API runner and signal wiring;
  // release package resolution without tsx is verified by the container image build.
  const child = spawn(process.execPath, ['--import', TSX_LOADER, entry], {
    env: {
      ...childEnv,
      NODE_ENV: 'development',
      HOST: '127.0.0.1',
      PORT: String(port),
      DATABASE_URL: databaseUrl,
      WORKSPACE_ID,
      AUTH_PROVIDER: 'mock',
      EMBEDDING_PROVIDER: 'disabled',
      STORAGE_S3_ENDPOINT: storageStub.endpoint,
      STORAGE_S3_REGION: 'us-east-1',
      STORAGE_S3_BUCKET: STORAGE_BUCKET,
      STORAGE_S3_ACCESS_KEY_ID: 'syn-access-key',
      STORAGE_S3_SECRET_ACCESS_KEY: 'syn-secret-key',
      STORAGE_S3_FORCE_PATH_STYLE: 'true',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });

  const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });

  let shutdownTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const ready = await waitForReady(port, 20_000, exitPromise);
    expect(ready.status).toBe(200);
    const body = await ready.json() as { status: string; checks: Record<string, string> };
    expect(body).toEqual({
      status: 'ok',
      checks: { database: 'ok', pg_boss: 'ok', storage: 'ok' },
    });
    expect(storageStub.headBucketCount()).toBeGreaterThanOrEqual(1);
    const live = await fetch(`http://127.0.0.1:${port}/health/live`, {
      signal: AbortSignal.timeout(1_500),
    });
    expect(live.status).toBe(200);
    expect(await live.json()).toEqual({ status: 'ok' });
    child.kill('SIGTERM');
    const exited = await Promise.race([
      exitPromise,
      new Promise<never>((_, reject) => {
        shutdownTimer = setTimeout(() => {
          child.kill('SIGKILL');
          reject(new Error('child did not exit within 42s after SIGTERM'));
        }, 42_000);
      }),
    ]);
    return { exited, stdout, stderr };
  } catch (err) {
    child.kill('SIGKILL');
    await exitPromise;
    throw new Error(`${err instanceof Error ? err.message : String(err)}\nstdout: ${stdout}\nstderr: ${stderr}`);
  } finally {
    clearTimeout(shutdownTimer);
    await storageStub.close();
  }
}

/**
 * Clones the integration database into `config.scratchDb`. The source must have no open connection. `onCreated` runs
 * as soon as the database exists, so the caller drops it even when closing the admin connection fails.
 */
async function cloneScratchDb(config: ScratchDbConfig, onCreated: () => void): Promise<void> {
  const admin = new pg.Client({ connectionString: config.adminUrl });
  await admin.connect();
  const startMs = performance.now();
  try {
    await admin.query(
      `CREATE DATABASE ${quoteIdent(config.scratchDb)} WITH TEMPLATE ${quoteIdent(config.sourceDb)}`,
    );
    onCreated();
  } finally {
    await admin.end();
  }
  const elapsedSec = ((performance.now() - startMs) / 1000).toFixed(2);
  console.info(`[artifact-boot] cloned ${config.sourceDb} -> ${config.scratchDb} in ${elapsedSec}s`);
}

/**
 * The queues the migration SQL creates: the first value of each row in every `INSERT INTO pgboss.queue (name, …) VALUES`.
 * The insert inside pg-boss's own `create_queue` function names a parameter instead of a literal, so it adds none.
 */
function migrationQueueNames(): string[] {
  const names = new Set<string>();
  for (const file of readdirSync(MIGRATIONS_DIR).filter((entry) => entry.endsWith('.sql'))) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8').replace(/--.*$/gm, '');
    for (const [, rows = ''] of sql.matchAll(/INSERT\s+INTO\s+pgboss\.queue\s*\(\s*name\b[^)]*\)\s*VALUES([^;]*)/gi)) {
      for (const [, name = ''] of rows.matchAll(/\(\s*'([^']+)'/g)) names.add(name);
    }
  }
  return [...names].sort();
}

async function withScratchAdmin<T>(config: ScratchDbConfig, run: (client: pg.Client) => Promise<T>): Promise<T> {
  const url = new URL(config.adminUrl);
  url.pathname = `/${encodeURIComponent(config.scratchDb)}`;
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

/**
 * Removes from a scratch clone the seed, other suites' rows and every other row `truncateProductTables` clears (it
 * keeps one reference table a migration fills), all queued jobs and schedules, and every queue no migration creates
 * (pg-boss adds its own at every start). What pg-boss wrote at run time on the rows that remain stays: timestamps and
 * cached counts in `pgboss.version` and `pgboss.queue`. So the core boot test proves that the core boots without seed
 * or product rows, not that it boots on a freshly migrated database.
 */
async function emptyScratchDb(config: ScratchDbConfig): Promise<void> {
  await withScratchAdmin(config, async (client) => {
    await truncateProductTables(client);
    await client.query('TRUNCATE pgboss.job, pgboss.schedule');
    await client.query('DELETE FROM pgboss.queue WHERE name <> ALL($1::text[])', [migrationQueueNames()]);
  });
}

async function queueNames(config: ScratchDbConfig): Promise<string[]> {
  return withScratchAdmin(config, async (client) => {
    const { rows } = await client.query<{ name: string }>('SELECT name FROM pgboss.queue');
    return rows.map((row) => row.name).sort();
  });
}

describe.skipIf(!runIntegration)('emitted dist/index.js artifact boot (#4466 slice 1)', () => {
  let scratch: ScratchDbConfig | undefined;
  let sharedBefore: ManagedSystemCounts | undefined;

  beforeAll(async () => {
    const config = resolveScratchDbConfig();
    await buildArtifact();
    sharedBefore = await queryManagedSystemCounts(APP_URL);
    await cloneScratchDb(config, () => {
      scratch = config;
    });
  }, BUILD_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    const config = scratch;
    scratch = undefined;
    try {
      if (config) {
        const scratchCounts = await queryManagedSystemCounts(config.scratchAppUrl);
        expect(scratchCounts.active_platform).toBe(1);
        const sharedAfter = await queryManagedSystemCounts(APP_URL);
        expect(sharedAfter).toEqual(sharedBefore);
      }
    } finally {
      await dropScratchDb(config);
    }
  });

  it('boots cleanly, answers /health/live 200 and /health/ready 200 with all checks ok, emits storage: materialized on root logger, and exits 0 on SIGTERM', async () => {
    if (!scratch) throw new Error('scratch database was not initialized');
    const { exited, stdout } = await bootAndStop(scratch.scratchAppUrl, { JOBS_DISABLED: 'false' });
    expect(exited).toEqual({ code: 0, signal: null });
    expect(stdout).toContain('storage: materialized');
    expect(stdout).toContain('shutting down');
    expect(stdout).not.toContain('jobs disabled');
  }, 65_000);

  it('boots independently with JOBS_DISABLED=true, logs jobs disabled, and exits 0 on SIGTERM', async () => {
    if (!scratch) throw new Error('scratch database was not initialized');
    const { exited, stdout } = await bootAndStop(scratch.scratchAppUrl, { JOBS_DISABLED: 'true' });
    expect(exited).toEqual({ code: 0, signal: null });
    expect(stdout).toContain('jobs disabled');
    expect(stdout).toContain('shutting down');
    expect(stdout).not.toContain('storage: materialized');
  }, 65_000);
});

// The product files the core entry still reaches. This list only shrinks: a new file fails, and a file that is no longer
// reached fails until it is deleted. The goal is an empty list (#4466).
// All of them come through one entry, `@ap/feature-shared/audit-events` (`enums/audit-events.ts`), which joins the audit
// detail schemas of every product. The audit service imports it at runtime and seven platform files import its types, so
// each of the eight keeps the files in this list. They leave together once a product brings its own events.
// An empty list does not prove the core free of product code: it counts neither a product table in a schema file the core
// owns (`core.saved_views`) nor product behaviour inside mixed modules.
const CORE_PRODUCT_REACH: readonly string[] = [
  'audit/eqv.ts',
  'audit/finding.ts',
  'audit/improvement-items.ts',
  'audit/log-datasets.ts',
  'audit/log-explorer-investigation.ts',
  'audit/log-explorer.ts',
  'audit/log-knowledge-access.ts',
  'audit/log-knowledge-catalog.ts',
  'audit/log-knowledge-draft.ts',
  'audit/log-knowledge-item.ts',
  'audit/log-knowledge-spec.ts',
  'audit/log-lifecycle.ts',
  'audit/log-rules.ts',
  'audit/milestone.ts',
  'audit/survey.ts',
  'audit/task-request.ts',
  'audit/task.ts',
  'audit/voc-cluster-suggestion.ts',
  'audit/voc-cluster.ts',
  'audit/voc.ts',
  'enums/audit-events.ts',
  'enums/eqv.ts',
  'enums/findings.ts',
  'enums/improvement-items.ts',
  'enums/log-datasets.ts',
  'enums/log-explorer.ts',
  'enums/log-knowledge.ts',
  'enums/log-lifecycle.ts',
  'enums/surveys.ts',
  'enums/tasks.ts',
  'enums/voc.ts',
  'findings/comments.ts',
  'findings/index.ts',
  'findings/status.ts',
  'knowledge-item-activity.ts',
  'project-materials.ts',
  'row-reference.ts',
  'surveys/dto.ts',
  'surveys/results.ts',
  'task-requests/index.ts',
  'tasks/status.ts',
  'validation-issue-limits.ts',
  'vf-review.ts',
  'voc-clusters/status.ts',
  'vocs/create-request.ts',
  'vocs/rich-content.ts',
].map((file) => `${SHARED_SOURCE}${file}`);

describe.skipIf(!runIntegration)('core entry boot and product reach (#4466 slice 2a)', () => {
  let scratch: ScratchDbConfig | undefined;
  let closure: string[] = [];

  beforeAll(async () => {
    const config = resolveScratchDbConfig();
    closure = await listCoreClosure();
    await cloneScratchDb(config, () => {
      scratch = config;
    });
    await emptyScratchDb(config);
  }, BUILD_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    const config = scratch;
    scratch = undefined;
    await dropScratchDb(config);
  });

  it('boots with seed, suite and product rows, jobs, schedules and non-migration queues removed, answers ready 200 and exits 0 on SIGTERM', async () => {
    if (!scratch) throw new Error('scratch database was not initialized');
    const migrationQueues = migrationQueueNames();
    expect(migrationQueues).not.toEqual([]);
    expect(await queueNames(scratch)).toEqual(migrationQueues);
    const { exited } = await bootAndStop(scratch.scratchAppUrl, { JOBS_DISABLED: 'false' }, CORE_ENTRY);
    expect(exited).toEqual({ code: 0, signal: null });
  }, 65_000);

  it('reaches exactly the recorded product files', async () => {
    expect(closure).toContain('apps/platform-api/src/entrypoints/core.ts');
    // An entry closure holds no test code. The whole package's file list does, and it is not this entry's.
    expect(closure.filter((file) => /\/(__tests__|test-support)\//.test(file))).toEqual([]);
    expect(await productReach(closure)).toEqual([...CORE_PRODUCT_REACH].sort());
  });
});
