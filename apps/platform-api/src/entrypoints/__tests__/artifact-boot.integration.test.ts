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

import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const PACKAGE_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const DIST_ENTRY = fileURLToPath(new URL('../../../dist/index.js', import.meta.url));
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

async function buildArtifact(): Promise<void> {
  try {
    await execFileAsync('pnpm', ['run', 'build'], {
      cwd: PACKAGE_ROOT,
      maxBuffer: 10 * 1024 * 1024,
      timeout: BUILD_CMD_TIMEOUT_MS,
    });
  } catch (err) {
    const detail = err as {
      message?: string;
      code?: number | string | null;
      signal?: string | null;
      stdout?: string;
      stderr?: string;
    };
    const parts = [
      `pnpm --filter @ap/platform-api build failed (code=${String(detail.code ?? 'unknown')}, signal=${String(detail.signal ?? 'none')})`,
      detail.message ?? '',
      detail.stdout ? `stdout:\n${detail.stdout}` : '',
      detail.stderr ? `stderr:\n${detail.stderr}` : '',
    ].filter(Boolean);
    throw new Error(parts.join('\n'));
  }
  if (!existsSync(DIST_ENTRY)) {
    throw new Error(`pnpm --filter @ap/platform-api build succeeded but did not emit ${DIST_ENTRY}`);
  }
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

async function bootAndStop(databaseUrl: string, extraEnv: Record<string, string>) {
  const port = await freePort();
  const storageStub = await startStorageStub();
  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  for (const key of SCRUBBED_CHILD_ENV_KEYS) delete childEnv[key];
  // Workspace-loader limitation: local package exports for @ap/feature-shared and @eqv/core
  // point at TypeScript source (staged to JS only in apps/platform-api/Dockerfile). Running
  // compiled dist/index.js with --import tsx exercises the emitted API runner and signal wiring;
  // release package resolution without tsx is verified by the container image build.
  const child = spawn(process.execPath, ['--import', TSX_LOADER, DIST_ENTRY], {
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

describe.skipIf(!runIntegration)('emitted dist/index.js artifact boot (#4466 slice 1)', () => {
  let scratch: ScratchDbConfig | undefined;
  let sharedBefore: ManagedSystemCounts | undefined;

  beforeAll(async () => {
    const config = resolveScratchDbConfig();
    await buildArtifact();
    sharedBefore = await queryManagedSystemCounts(APP_URL);
    const admin = new pg.Client({ connectionString: config.adminUrl });
    await admin.connect();
    const startMs = performance.now();
    try {
      await admin.query(
        `CREATE DATABASE ${quoteIdent(config.scratchDb)} WITH TEMPLATE ${quoteIdent(config.sourceDb)}`,
      );
      scratch = config;
    } finally {
      await admin.end();
    }
    const elapsedSec = ((performance.now() - startMs) / 1000).toFixed(2);
    console.info(`[artifact-boot] cloned ${config.sourceDb} -> ${config.scratchDb} in ${elapsedSec}s`);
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
