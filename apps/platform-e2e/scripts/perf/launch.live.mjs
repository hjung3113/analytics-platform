// Regression test for FINAL27 C15 (#4443, design §7): the guarded launcher runs the browser binary
// Playwright selects by default, so overhead and trace checks compare the same Chromium.
// Needs the pinned Playwright browser: CI runs it in the E2E shard job (Playwright image) on PRs that change the benchmark scripts;
// Platform static runs only `*.test.mjs` there (Node expands the glob itself), which this name avoids.
// Local: node --test apps/platform-e2e/scripts/perf/launch.live.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from '@playwright/test';
import { analyze } from './analyze.mjs';
import { Site, guardedLaunchOptions, recordAction } from './record.mjs';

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

// --- The page of a first or repeat open (#4443): no `Runtime` domain, nothing left behind ---

const SOURCE_POSITIONS = 'V8.CollectSourcePositions';
const FIRST = { id: 'open.fixture.first', nav: true, fresh: true, start: '/', first: { role: 'heading', level: 1 } };

/**
 * One guarded browser and one mock site with a function V8 parses again as soon as `Runtime` is enabled.
 * `tap(command)` sees every command to the page: it may change it and returns the commands to send in its place.
 */
async function withFixtureSite(run) {
  const root = mkdtempSync(join(tmpdir(), 'perf-raw-page-'));
  const functions = Array.from({ length: 4000 }, (_, i) => `function a${i}(x){return x+${i}}`).join('\n');
  const calls = Array.from({ length: 20_000 }, (_, i) => `a${i % 4000}(1)`).join(';');
  // A new module URL per load: V8 keeps the positions it collected for a script it has already compiled in this process.
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>x</title><main><h1>x</h1></main><script>const s=document.createElement("script");s.type="module";s.src="/m.js?"+performance.timeOrigin;document.body.append(s)</script>');
  // An error object is what makes V8 collect source positions for the `Runtime` domain. Since Chromium 161 it parses only the
  // function that creates the error again, not the whole module, so the bulk of the module sits in that function.
  writeFileSync(join(root, 'm.js'), `${functions}\nfunction mk(){${calls};return new Error('x')};mk();`);
  const browser = await chromium.launch(guardedLaunchOptions(chromium));
  const control = { tap: command => [command] };
  const openSession = browser.newBrowserCDPSession.bind(browser);
  browser.newBrowserCDPSession = async () => {
    const session = await openSession();
    const send = session.send.bind(session);
    session.send = async (method, params) => {
      if (method !== 'Target.sendMessageToTarget') return send(method, params);
      const command = JSON.parse(params.message);
      if (command.method === 'Tracing.start') command.params.categories += ',disabled-by-default-v8.compile';
      let reply;
      for (const message of control.tap(command)) reply = await send(method, { ...params, message: JSON.stringify(message) });
      return reply;
    };
    return session;
  };
  const site = new Site({ name: 'fixture', target: root }, browser, { cpu: 1, net: 'none', timeout: 5_000, out: join(root, 'out') });
  try {
    await site.open();
    await run({ browser, site, control, record: action => recordAction(site, action, { round: 1, repeat: 1, attemptId: 1 }) });
  } finally {
    await site.close();
    await browser.close();
    rmSync(root, { recursive: true, force: true });
  }
}

/** Main-thread ms V8 spent on source positions. Chromium asks for those of one small script by itself, so a count is not enough. */
const sourcePositionMs = ({ recording }) => recording.events
  .filter(event => event.name === SOURCE_POSITIONS).reduce((sum, event) => sum + (event.dur ?? 0) / 1000, 0);

for (const [kind, action] of [['first', FIRST], ['repeat', { ...FIRST, id: 'open.fixture.repeat', warm: true }]]) {
  test(`#4443: the measured page of a ${kind} open runs without the Runtime domain`, async () => {
    await withFixtureSite(async ({ control, record }) => {
      const measured = await record(action);
      assert.equal(measured.error, null);
      assert.ok(analyze(measured.recording, action).done > 0);

      // The same page with the domain on: a second parse of the large function, so the measured page must stay far below it.
      control.tap = command => (command.method === 'Page.enable' ? [{ id: 0, method: 'Runtime.enable', params: {} }, command] : [command]);
      const [measuredMs, enabledMs] = [sourcePositionMs(measured), sourcePositionMs(await record(action))];
      assert.ok(enabledMs > 1, `the fixture no longer shows an enabled Runtime domain (${enabledMs} ms)`);
      assert.ok(measuredMs < enabledMs / 5, `${SOURCE_POSITIONS} ${measuredMs} ms (${enabledMs} ms with Runtime on): something enabled Runtime on the measured page`);
    });
  });
}

test('#4443: a page crash during the trace fails the attempt, leaves no context, and the next attempt is measured', async () => {
  await withFixtureSite(async ({ browser, control, record }) => {
    const root = await browser.newBrowserCDPSession();
    const contexts = async () => (await root.send('Target.getBrowserContexts')).browserContextIds.length;
    const before = await contexts();
    let tracing = false;
    control.tap = command => {
      tracing ||= command.method === 'Tracing.start';
      return tracing && command.method === 'Runtime.evaluate' ? [{ id: 0, method: 'Page.crash', params: {} }, command] : [command];
    };
    const crashed = await record(FIRST);
    assert.match(crashed.error.message, /page crashed/);
    assert.equal(crashed.recording, null);
    assert.equal(await contexts(), before);

    control.tap = command => [command];
    const next = await record(FIRST);
    assert.equal(next.error, null);
    assert.ok(analyze(next.recording, FIRST).done > 0);
    assert.equal(await contexts(), before);
  });
});
