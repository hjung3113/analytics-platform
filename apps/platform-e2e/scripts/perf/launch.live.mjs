// Regression test for FINAL27 C15 (#4443, design §7): the guarded launcher runs the browser binary
// Playwright selects by default, so overhead and trace checks compare the same Chromium.
// Needs the pinned Playwright browser: CI runs it in the E2E shard job (Playwright image) on PRs that change the benchmark scripts;
// Platform static runs only `*.test.mjs` there (Node expands the glob itself), which this name avoids.
// Local: node --test apps/platform-e2e/scripts/perf/launch.live.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readlinkSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from '@playwright/test';
import { guardedLaunchOptions } from './record.mjs';

const SETTLE_MS = 300;

/** Executable of every direct child of this process but this probe's own `ps` (one snapshot, so no child can exit in between). */
function childExecutables() {
  return execFileSync('ps', ['-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'comm='], { encoding: 'utf8' })
    .split('\n').map(line => line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/))
    .filter(m => m && Number(m[2]) === process.pid && m[3] !== 'ps')
    .map(([, pid, , comm]) => {
      const proc = `/proc/${pid}/exe`; // Linux truncates `comm` to 15 chars; macOS gives the full path
      return existsSync(proc) ? readlinkSync(proc) : comm;
    });
}

/** Launches with the given options and returns the executable Playwright started. */
async function launchedExecutable(options) {
  const browser = await chromium.launch(options);
  try {
    await new Promise(resolve => setTimeout(resolve, SETTLE_MS));
    const [exe] = childExecutables();
    assert.ok(exe, 'Playwright started no browser process under this test process');
    return exe;
  } finally {
    await browser.close();
  }
}

test('C15: guarded launch runs the same executable as Playwright default launch', async () => {
  const saved = { pgid: process.env.AP_BENCH_PGID_DIR, stop: process.env.AP_BENCH_STOP_FLAG };
  Object.assign(process.env, {
    AP_BENCH_PGID_DIR: join(tmpdir(), 'perf-c15-pgid'),
    AP_BENCH_STOP_FLAG: join(tmpdir(), 'perf-c15-stop'),
  });
  try {
    const defaultExe = realpathSync(await launchedExecutable({}));
    const guarded = guardedLaunchOptions(chromium);
    assert.ok(guarded.env, 'AP_BENCH_PGID_DIR and AP_BENCH_STOP_FLAG no longer enable the guarded launch');
    assert.equal(realpathSync(guarded.env.AP_BENCH_REAL_CHROME), defaultExe);
    assert.equal(realpathSync(await launchedExecutable(guarded)), defaultExe);
  } finally {
    if (saved.pgid === undefined) delete process.env.AP_BENCH_PGID_DIR; else process.env.AP_BENCH_PGID_DIR = saved.pgid;
    if (saved.stop === undefined) delete process.env.AP_BENCH_STOP_FLAG; else process.env.AP_BENCH_STOP_FLAG = saved.stop;
  }
});
