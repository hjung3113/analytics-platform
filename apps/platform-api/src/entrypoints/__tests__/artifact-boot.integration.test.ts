// Bounded emitted-artifact boot test (#4466 slice 1): builds the package once
// with its own `build` script in `beforeAll`, spawns the compiled
// `dist/index.js` against the isolated migrated DB and a synthetic in-test
// S3-compatible readiness stub (HeadBucket 200), verifies `/health/ready` 200
// with all dependencies healthy and clean SIGTERM exit 0 — once with jobs
// enabled and once with JOBS_DISABLED=true.

import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { beforeAll, describe, expect, it } from 'vitest';

const PACKAGE_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const DIST_ENTRY = fileURLToPath(new URL('../../../dist/index.js', import.meta.url));
const TSX_LOADER = createRequire(import.meta.url).resolve('tsx');
const APP_URL = process.env.DATABASE_URL ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const STORAGE_BUCKET = 'syn-ready-bucket';
const BUILD_CMD_TIMEOUT_MS = 170_000;
const BUILD_HOOK_TIMEOUT_MS = 180_000;
const execFileAsync = promisify(execFile);
const runIntegration = Boolean(APP_URL && WORKSPACE_ID);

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

async function bootAndStop(extraEnv: Record<string, string>) {
  const port = await freePort();
  const storageStub = await startStorageStub();
  // Workspace-loader limitation: local package exports for @ap/feature-shared and @eqv/core
  // point at TypeScript source (staged to JS only in apps/platform-api/Dockerfile). Running
  // compiled dist/index.js with --import tsx exercises the emitted API runner and signal wiring;
  // release package resolution without tsx is verified by the container image build.
  const child = spawn(process.execPath, ['--import', TSX_LOADER, DIST_ENTRY], {
    env: {
      ...process.env,
      NODE_ENV: 'development',
      HOST: '127.0.0.1',
      PORT: String(port),
      DATABASE_URL: APP_URL,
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
  beforeAll(buildArtifact, BUILD_HOOK_TIMEOUT_MS);

  it('boots cleanly, answers /health/live 200 and /health/ready 200 with all checks ok, emits storage: materialized on root logger, and exits 0 on SIGTERM', async () => {
    const { exited, stdout } = await bootAndStop({ JOBS_DISABLED: 'false' });
    expect(exited).toEqual({ code: 0, signal: null });
    expect(stdout).toContain('storage: materialized');
    expect(stdout).toContain('shutting down');
    expect(stdout).not.toContain('jobs disabled');
  }, 65_000);

  it('boots independently with JOBS_DISABLED=true, logs jobs disabled, and exits 0 on SIGTERM', async () => {
    const { exited, stdout } = await bootAndStop({ JOBS_DISABLED: 'true' });
    expect(exited).toEqual({ code: 0, signal: null });
    expect(stdout).toContain('jobs disabled');
    expect(stdout).toContain('shutting down');
    expect(stdout).not.toContain('storage: materialized');
  }, 65_000);
});
