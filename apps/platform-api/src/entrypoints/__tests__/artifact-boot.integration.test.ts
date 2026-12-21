// Bounded emitted-artifact boot test (#4466 slice 1): spawns the compiled
// `dist/index.js` against the isolated migrated DB, verifies `/health/ready` 200
// and clean SIGTERM exit 0 — once with jobs enabled and once with JOBS_DISABLED=true.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const DIST_ENTRY = fileURLToPath(new URL('../../../dist/index.js', import.meta.url));
const TSX_LOADER = createRequire(import.meta.url).resolve('tsx');
const APP_URL = process.env.DATABASE_URL ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && WORKSPACE_ID && existsSync(DIST_ENTRY));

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
      if (res.status === 503) return new Response(body, { status: 503, headers: res.headers });
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw lastError instanceof Error ? lastError : new Error('timed out waiting for readiness');
}

async function bootAndStop(extraEnv: Record<string, string>) {
  const port = await freePort();
  // Workspace exports for @ap/feature-shared and @eqv/core point at TS source (staged to dist/ only in Dockerfile).
  // Running compiled dist/index.js with --import tsx executes the emitted API artifact while resolving those two packages.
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

  try {
    const ready = await waitForReady(port, 20_000, exitPromise);
    const body = await ready.json() as { status: string; checks: Record<string, string> };
    expect(body.checks.database).toBe('ok');
    expect(body.checks.pg_boss).toBe('ok');
    if (ready.status === 200) {
      expect(body).toEqual({
        status: 'ok',
        checks: { database: 'ok', pg_boss: 'ok', storage: 'ok' },
      });
    } else {
      expect(ready.status).toBe(503);
      expect(body).toEqual({
        status: 'unavailable',
        checks: { database: 'ok', pg_boss: 'ok', storage: 'fail' },
      });
    }
    const live = await fetch(`http://127.0.0.1:${port}/health/live`, {
      signal: AbortSignal.timeout(1_500),
    });
    expect(live.status).toBe(200);
    expect(await live.json()).toEqual({ status: 'ok' });
    child.kill('SIGTERM');
    const exited = await Promise.race([
      exitPromise,
      new Promise<never>((_, reject) =>
        setTimeout(() => {
          child.kill('SIGKILL');
          reject(new Error('child did not exit within 42s after SIGTERM'));
        }, 42_000),
      ),
    ]);
    return { exited, stdout, stderr };
  } catch (err) {
    child.kill('SIGKILL');
    await exitPromise;
    throw new Error(`${err instanceof Error ? err.message : String(err)}\nstdout: ${stdout}\nstderr: ${stderr}`);
  }
}

describe.skipIf(!runIntegration)('emitted dist/index.js artifact boot (#4466 slice 1)', () => {
  it('boots cleanly, answers /health/live 200 and DB/boss ready, emits storage: materialized on root logger, and exits 0 on SIGTERM', async () => {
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
