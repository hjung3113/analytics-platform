// Process-isolation & supervisor lifecycle fault tests F1–F14 (#4443, design §7).
// Uses real forked stub workers under ./test-workers/ plus a fake IPC harness for protocol/ordering tests.
// Run: node --test apps/platform-e2e/scripts/perf/*.test.mjs
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { analyze } from './analyze.mjs';
import { main as measureMain } from './measure.mjs';
import { isAlive, openSegment } from './supervise.mjs';
import { SCENARIOS, checkAnalyzed, checkRawEventShapes, main as contractMain } from './trace-contract.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const STUB_MEASURE_WORKER = join(here, 'test-workers', 'stub-measure-worker.mjs');
const STUB_CONTRACT_WORKER = join(here, 'test-workers', 'stub-contract-worker.mjs');
const FIXTURES_DIR = join(here, 'fixtures');
const ORIGIN = 'http://app.test';

// Startup budget for process cases: above the stub workers' 2 s stand-in readiness wait, so a slow start
// reaches the phase under test instead of timing out in open.
const STARTUP_TIMEOUT_MS = 5_000;

const makeTempDir = prefix => mkdtempSync(join(tmpdir(), prefix));

const readPids = pidFile => {
  if (!existsSync(pidFile)) return [];
  return readFileSync(pidFile, 'utf8')
    .split('\n')
    .map(s => Number(s.trim()))
    .filter(n => Number.isInteger(n) && n > 0);
};

const spawnStub = (workerPath, env) => (_path, segEnv = {}) => fork(workerPath, [], {
  detached: true,
  stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  env: { ...process.env, ...segEnv, ...env },
});

// Startup cause attached to exit-code assertions: a wrong exit usually means open failed before the phase under test.
const errorText = e => (e instanceof Error ? e.message : e);
const startupCause = (res, log = []) =>
  JSON.stringify(res.thrown?.message ?? res.json?.error ?? errorText(res.result?.error) ?? res.errors?.join('\n') ?? (log.length ? log.join('\n') : null));

const stubActions = [
  { id: 'a.test', area: 'test', kind: 'discrete', start: '/home', done: { role: 'dialog' } },
  { id: 'a.next', area: 'test', kind: 'discrete', start: '/home', done: { role: 'dialog' } },
];
const freshStubActions = [
  { id: 'a.fresh', area: 'test', kind: 'discrete', fresh: true, start: '/home', done: { role: 'dialog' } },
  { id: 'a.next', area: 'test', kind: 'discrete', start: '/home', done: { role: 'dialog' } },
];

const runStubMeasure = async ({
  env = {},
  actions = stubActions,
  siteArgs = [`a=${ORIGIN}`],
  openTimeoutMs = STARTUP_TIMEOUT_MS,
  attemptTimeoutMs = 400,
  closeTimeoutMs = 300,
  killWaitMs = 2_000,
  maxDeadSegments = 3,
  killFn,
  signalTarget,
  onStage,
  writeFileFn,
  expectThrow = false,
}) => {
  const dir = makeTempDir('perf-f-');
  const pidFile = join(dir, 'standin.pids');
  const stateFile = join(dir, 'state.txt');
  const outDir = join(dir, 'out');
  const prevExitCode = process.exitCode;
  process.exitCode = undefined;
  const args = [];
  for (const s of siteArgs) args.push('--site', s);
  args.push('--rounds', '1', '--repeat', '1', '--out', outDir);
  let thrown = null;
  let result = null;
  try {
    result = await measureMain(args, {
      actions,
      spawnWorker: spawnStub(STUB_MEASURE_WORKER, {
        STANDIN_PID_FILE: pidFile,
        STATE_FILE: stateFile,
        ORIGIN,
        ...env,
      }),
      openTimeoutMs,
      attemptTimeoutMs,
      closeTimeoutMs,
      killWaitMs,
      maxDeadSegments,
      ...(killFn ? { killFn } : {}),
      ...(signalTarget ? { signalTarget } : {}),
      ...(onStage ? { onStage } : {}),
      ...(writeFileFn ? { writeFileFn } : {}),
      log: () => {},
      logError: () => {},
    });
  } catch (err) {
    thrown = err;
  }
  const exitCode = process.exitCode ?? result?.exitCode;
  process.exitCode = prevExitCode;
  const jsonPath = join(outDir, 'results.json');
  const mdPath = join(outDir, 'results.md');
  const json = existsSync(jsonPath) ? JSON.parse(readFileSync(jsonPath, 'utf8')) : null;
  const md = existsSync(mdPath) ? readFileSync(mdPath, 'utf8') : null;
  const standinPids = readPids(pidFile);
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  if (!expectThrow && thrown) {
    // caller asserts thrown itself
  }
  return { result, thrown, exitCode, json, md, standinPids, outDir, cleanup };
};

// --- F1: table of hangs at every lifecycle phase (process harness, through main) ---

const STUB_BROWSER_VERSION = '161.0.0.0';
const F1_CASES = [
  { phase: 'open', kind: 'open', expectMatch: /open|deadline/i },
  { phase: 'prep', kind: 'attempt', expectMatch: /prep/ },
  { phase: 'setup', kind: 'attempt', expectMatch: /action-setup/ },
  { phase: 'trace-start', kind: 'attempt', expectMatch: /tracing-start/ },
  { phase: 'input', kind: 'attempt', expectMatch: /action-input/ },
  { phase: 'poll', kind: 'attempt', expectMatch: /waiting-t0/ },
  { phase: 'trace-end', kind: 'attempt', expectMatch: /tracing-end/ },
  { phase: 'diag', kind: 'attempt', expectMatch: /error-diagnostics/ },
  { phase: 'fresh-close', kind: 'attempt', actions: freshStubActions, expectMatch: /context-close/ },
  { phase: 'warm-close', kind: 'close', expectMatch: /close/ },
  { phase: 'browser-close', kind: 'close', expectMatch: /close/ },
  { phase: 'server-close', kind: 'close', expectMatch: /close/ },
];

describe('F1 hung lifecycle phases', { concurrency: 4 }, () => {
  for (const tc of F1_CASES) {
    test(`F1: hung ${tc.phase} is killed at deadline, K verified, both result files written, exit 1`, async () => {
      const isClose = tc.kind === 'close';
      const res = await runStubMeasure({
        env: { FAULT_MODE: 'hang', FAULT_PHASE: tc.phase },
        actions: tc.actions ?? stubActions,
        openTimeoutMs: tc.kind === 'open' ? 250 : STARTUP_TIMEOUT_MS,
        attemptTimeoutMs: tc.kind === 'attempt' ? 800 : 2_000,
        closeTimeoutMs: isClose ? 250 : 2_000,
        maxDeadSegments: 3,
      });
      try {
        assert.equal(res.exitCode, 1, `expected exit 1 for ${tc.phase}; startup error ${startupCause(res)}`);
        assert.ok(res.json, `results.json missing for ${tc.phase}`);
        assert.ok(res.md, `results.md missing for ${tc.phase}`);
        // The version comes from the browser the worker launched; a run whose browser never opened states none.
        assert.equal(res.json.conditions.browser, tc.kind === 'open' ? null : STUB_BROWSER_VERSION);
        assert.equal(res.json.origin.ok, false, `origin.ok must be false (gap) for ${tc.phase}`);
        assert.ok(res.json.origin.gaps.length >= 1, `expected ledger gap for ${tc.phase}`);
        for (const pid of res.standinPids) {
          assert.equal(isAlive(pid), false, `stand-in PID ${pid} still alive after K (${tc.phase})`);
        }
        if (tc.kind === 'attempt') {
          const first = res.json.records[0];
          assert.equal(first.status, 'failed');
          assert.equal(first.origin.ok, null, 'killed attempt must have origin.ok = null');
          assert.match(first.reason, tc.expectMatch, `reason "${first.reason}" should name phase for ${tc.phase}`);
          assert.equal(first.meta.segment, 1);
          assert.ok(res.json.records.length >= 2, `next attempt should run in new segment for ${tc.phase}`);
          assert.equal(res.json.records[1].meta.segment, 2);
        } else if (tc.kind === 'close') {
          assert.ok(res.thrown, `close hang must fail invocation for ${tc.phase}`);
          assert.match(String(res.json.error ?? ''), tc.expectMatch);
          assert.equal(res.json.records.length, 2);
        } else {
          assert.ok(res.thrown, `open hang must throw for ${tc.phase}`);
          assert.match(String(res.json.error ?? ''), tc.expectMatch);
        }
      } finally {
        res.cleanup();
      }
    });
  }
});

// --- F2: late rejection after deadline and unhandled rejection before deadline ---

test('F2: call rejecting after deadline is killed cleanly with no unhandled rejection in supervisor', async () => {
  const unhandled = [];
  const onUnhandled = err => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  const res = await runStubMeasure({
    env: { FAULT_MODE: 'reject-late', FAULT_PHASE: 'input' },
    attemptTimeoutMs: 800,
    closeTimeoutMs: 1_000,
  });
  try {
    await new Promise(done => setTimeout(done, 450));
    assert.equal(unhandled.length, 0, `supervisor saw unhandledRejection: ${unhandled[0]}`);
    assert.equal(res.exitCode, 1);
    assert.equal(res.json.records[0].status, 'failed');
    assert.match(res.json.records[0].reason, /action-input/);
    assert.equal(res.json.records[1].meta.segment, 2);
    for (const pid of res.standinPids) assert.equal(isAlive(pid), false);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    res.cleanup();
  }
});

test('F2: worker unhandled rejection before deadline kills segment cleanly without supervisor rejection', async () => {
  const unhandled = [];
  const onUnhandled = err => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  const res = await runStubMeasure({
    env: { FAULT_MODE: 'unhandled-before', FAULT_PHASE: 'input' },
    attemptTimeoutMs: 1_000,
    closeTimeoutMs: 1_000,
  });
  try {
    assert.equal(unhandled.length, 0, `supervisor saw unhandledRejection: ${unhandled[0]}`);
    assert.equal(res.exitCode, 1);
    assert.equal(res.json.records[0].status, 'failed');
    assert.match(res.json.records[0].reason, /worker exit|deadline/);
    assert.equal(res.json.records[1].meta.segment, 2);
    for (const pid of res.standinPids) assert.equal(isAlive(pid), false);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    res.cleanup();
  }
});

// --- F3: worker exit(7) and top-level throw during an attempt ---

test('F3: worker calling process.exit(7) records exit code and stderr tail and continues', async () => {
  const res = await runStubMeasure({
    env: { FAULT_MODE: 'exit' },
    attemptTimeoutMs: 1_500,
    closeTimeoutMs: 1_000,
  });
  try {
    assert.equal(res.exitCode, 1);
    const first = res.json.records[0];
    assert.equal(first.status, 'failed');
    assert.equal(first.origin.ok, null);
    assert.match(first.reason, /worker exit code=7/);
    assert.match(first.reason, /stub worker crashed with exit 7/);
    assert.equal(res.json.records[1].status, 'ok');
    assert.equal(res.json.records[1].meta.segment, 2);
    for (const pid of res.standinPids) assert.equal(isAlive(pid), false);
  } finally {
    res.cleanup();
  }
});

test('F3: worker top-level throw during attempt records exit details and continues', async () => {
  const res = await runStubMeasure({
    env: { FAULT_MODE: 'throw-top' },
    attemptTimeoutMs: 1_500,
    closeTimeoutMs: 1_000,
  });
  try {
    assert.equal(res.exitCode, 1);
    const first = res.json.records[0];
    assert.equal(first.status, 'failed');
    assert.match(first.reason, /worker exit code=1/);
    assert.match(first.reason, /top-level uncaught boom/);
    assert.equal(res.json.records[1].status, 'ok');
    assert.equal(res.json.records[1].meta.segment, 2);
    for (const pid of res.standinPids) assert.equal(isAlive(pid), false);
  } finally {
    res.cleanup();
  }
});

// --- F4: synchronous while (true) {} spin ---

test('F4: handler spinning in while (true) {} is killed at deadline and run continues', async () => {
  const res = await runStubMeasure({
    env: { FAULT_MODE: 'spin' },
    attemptTimeoutMs: 900,
    closeTimeoutMs: 1_000,
  });
  try {
    assert.equal(res.exitCode, 1);
    const first = res.json.records[0];
    assert.equal(first.status, 'failed');
    assert.match(first.reason, /attempt deadline/);
    assert.equal(res.json.records[1].status, 'ok');
    assert.equal(res.json.records[1].meta.segment, 2);
    for (const pid of res.standinPids) assert.equal(isAlive(pid), false);
  } finally {
    res.cleanup();
  }
});

// --- F5: stopped stand-in + hung worker; worker exit leaving orphaned stand-in ---

test('F5: SIGSTOP stand-in + hung worker still kills stand-in PID via K', async () => {
  const res = await runStubMeasure({
    env: { FAULT_MODE: 'stop-standin-hang' },
    attemptTimeoutMs: 900,
    closeTimeoutMs: 1_000,
  });
  try {
    assert.equal(res.exitCode, 1);
    assert.ok(res.standinPids.length >= 1, 'must have spawned at least one stand-in');
    for (const pid of res.standinPids) {
      assert.equal(isAlive(pid), false, `stopped stand-in PID ${pid} survived K`);
    }
    assert.equal(res.json.records[1].status, 'ok');
  } finally {
    res.cleanup();
  }
});

test('F5: worker exiting leaving stand-in behind still kills stand-in PID via recorded group in K', async () => {
  const res = await runStubMeasure({
    env: { FAULT_MODE: 'exit-orphan-standin' },
    attemptTimeoutMs: 1_500,
    closeTimeoutMs: 1_000,
  });
  try {
    assert.equal(res.exitCode, 1);
    assert.ok(res.standinPids.length >= 1, 'must have spawned at least one stand-in');
    for (const pid of res.standinPids) {
      assert.equal(isAlive(pid), false, `orphaned stand-in PID ${pid} survived K`);
    }
    assert.equal(res.json.records[1].status, 'ok');
  } finally {
    res.cleanup();
  }
});

// --- F6: kill dep does nothing -> teardown unverified with PIDs, no new segment, exit 1 ---

test('F6: no-op kill dep reports teardown unverified with PIDs, starts no new segment, exits 1', async () => {
  const dir = makeTempDir('perf-f6-');
  const outDir = join(dir, 'out');
  const prevExitCode = process.exitCode;
  process.exitCode = undefined;
  let spawnCount = 0;
  const workerPid = 81001;
  const browserPid = 81002;
  const spawnWorker = () => {
    spawnCount += 1;
    const child = new EventEmitter();
    child.pid = workerPid;
    child.connected = true;
    child.stderr = new EventEmitter();
    child.stderr.destroy = () => {};
    child.stdout = { destroy() {} };
    child.stdin = { destroy() {} };
    child.unref = () => {};
    child.disconnect = () => { child.connected = false; };
    child.send = msg => {
      if (msg.op === 'open') {
        queueMicrotask(() => child.emit('message', { id: msg.id, ok: true, value: { sites: [{ name: 'a', target: ORIGIN, url: ORIGIN }] } }));
      }
      // Hang on attempt to trigger K.
      return true;
    };
    return child;
  };
  let thrown = null;
  try {
    await measureMain(['--site', `a=${ORIGIN}`, '--rounds', '1', '--repeat', '1', '--out', outDir], {
      actions: stubActions,
      spawnWorker,
      psFn: () => [
        { pid: process.pid, ppid: 1, pgid: process.pid },
        { pid: workerPid, ppid: process.pid, pgid: workerPid },
        { pid: browserPid, ppid: workerPid, pgid: browserPid },
      ],
      killFn: () => {}, // does nothing!
      aliveFn: pid => pid === workerPid || pid === browserPid,
      sleepFn: async () => {},
      nowFn: (() => { let t = 0; return () => { t += 50; return t; }; })(),
      killWaitMs: 100,
      attemptTimeoutMs: 20,
      log: () => {},
      logError: () => {},
    });
  } catch (err) {
    thrown = err;
  }
  const exitCode = process.exitCode;
  process.exitCode = prevExitCode;
  try {
    assert.ok(thrown, 'must throw teardown unverified');
    assert.match(thrown.message, /teardown unverified/);
    assert.match(thrown.message, new RegExp(String(workerPid)));
    assert.match(thrown.message, new RegExp(String(browserPid)));
    assert.equal(spawnCount, 1, 'must NOT start a new segment when K is unverified');
    assert.equal(exitCode, 1);
    const json = JSON.parse(readFileSync(join(outDir, 'results.json'), 'utf8'));
    const md = readFileSync(join(outDir, 'results.md'), 'utf8');
    assert.match(String(json.error ?? ''), /teardown unverified/);
    assert.match(md, /teardown unverified/);
    assert.match(md, new RegExp(String(browserPid)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- F7: reply after deadline, duplicate reply, unknown id (fake harness) ---

test('F7: late reply after deadline, duplicate reply, and unknown id are dropped silently', async () => {
  const child = new EventEmitter();
  child.pid = 70001;
  child.connected = true;
  child.stderr = new EventEmitter();
  child.stderr.destroy = () => {};
  child.stdout = { destroy() {} };
  child.stdin = { destroy() {} };
  child.unref = () => {};
  child.disconnect = () => {};
  let timerCb = null;
  let sentId = null;
  child.send = msg => { sentId = msg.id; return true; };

  const seg = openSegment('fake', {
    spawnWorker: () => child,
    psFn: () => [],
    killFn: () => { child.emit('exit', 0, null); },
    aliveFn: () => false,
    setTimer: fn => { timerCb = fn; return 1; },
    clearTimer: () => { timerCb = null; },
  });

  // Unknown id before call is ignored.
  child.emit('message', { id: 999, ok: true, value: 'ghost' });

  const callPromise = seg.call('attempt', { attemptId: 1 }, 50);
  // Unknown id during call is ignored.
  child.emit('message', { id: 999, ok: true, value: 'ghost-during' });
  // Fire deadline timer.
  assert.ok(timerCb, 'timer must be armed before reply');
  timerCb();
  const res = await callPromise;
  assert.equal(res.failed, 'deadline');

  // Late reply for closed id and duplicate reply must have no effect.
  child.emit('message', { id: sentId, ok: true, value: 'late' });
  child.emit('message', { id: sentId, ok: true, value: 'duplicate' });
  await seg.end();
});

// --- F8: order log close reply -> K verified -> verdict -> writes ---

test('F8: shutdown order is strictly close-reply -> k-verified -> verdict -> write', async () => {
  const stages = [];
  const res = await runStubMeasure({
    env: { FAULT_MODE: 'ok' },
    attemptTimeoutMs: 2_000,
    closeTimeoutMs: 2_000,
    onStage: stage => stages.push(stage),
  });
  try {
    assert.equal(res.exitCode, 0);
    const closeReplyIdx = stages.indexOf('close-reply');
    const kVerifiedIdx = stages.indexOf('k-verified');
    const verdictIdx = stages.indexOf('verdict');
    const writeIdx = stages.indexOf('write');
    assert.ok(closeReplyIdx >= 0, `missing close-reply in ${JSON.stringify(stages)}`);
    assert.ok(kVerifiedIdx > closeReplyIdx, `k-verified must follow close-reply: ${JSON.stringify(stages)}`);
    assert.ok(verdictIdx > kVerifiedIdx, `verdict must follow k-verified: ${JSON.stringify(stages)}`);
    assert.ok(writeIdx > verdictIdx, `write must follow verdict: ${JSON.stringify(stages)}`);
  } finally {
    res.cleanup();
  }
});

// --- F9: no result write occurs between request and reply ---

test('F9: supervisor writes only between reply and next request, never while a call is outstanding', async () => {
  const events = [];
  const res = await runStubMeasure({
    env: { FAULT_MODE: 'ok' },
    attemptTimeoutMs: 2_000,
    closeTimeoutMs: 2_000,
    onStage: stage => {
      if (stage === 'request' || stage === 'reply' || stage === 'write-intermediate' || stage === 'write') {
        events.push(stage);
      }
    },
  });
  try {
    assert.equal(res.exitCode, 0);
    let outstanding = false;
    for (const ev of events) {
      if (ev === 'request') outstanding = true;
      else if (ev === 'reply') outstanding = false;
      else if (ev === 'write-intermediate' || ev === 'write') {
        assert.equal(outstanding, false, `write occurred while worker call was outstanding: ${JSON.stringify(events)}`);
      }
    }
    assert.ok(events.includes('request') && events.includes('reply') && events.includes('write-intermediate'));
  } finally {
    res.cleanup();
  }
});

// --- F10 (dead segment): gap fails origin.ok, killed attempt is not retried ---

test('F10 dead segment: ledger gap sets origin.ok=false, names gap, and does not retry killed attempt', async () => {
  const res = await runStubMeasure({
    env: { FAULT_MODE: 'hang-once' },
    attemptTimeoutMs: 900,
    closeTimeoutMs: 1_000,
  });
  try {
    assert.equal(res.exitCode, 1);
    assert.equal(res.json.records.length, 2, 'killed attempt must not be retried');
    assert.equal(res.json.records[0].status, 'failed');
    assert.equal(res.json.records[0].origin.ok, null);
    assert.equal(res.json.records[1].status, 'ok');
    assert.equal(res.json.records[1].meta.segment, 2);
    assert.equal(res.json.origin.ok, false);
    assert.equal(res.json.origin.gaps.length, 1);
    assert.equal(res.json.origin.gaps[0].segment, 1);
    assert.equal(res.json.origin.gaps[0].actionId, 'a.test');
    assert.match(res.md, /gaps:/);
  } finally {
    res.cleanup();
  }
});

// --- F11: three dead segments abort the invocation ---

test('F11: three dead segments abort invocation with reason in both files', async () => {
  const fourActions = [1, 2, 3, 4].map(i => ({ id: `a.${i}`, area: 'test', kind: 'discrete', start: '/home', done: { role: 'dialog' } }));
  const res = await runStubMeasure({
    env: { FAULT_MODE: 'hang-always' },
    actions: fourActions,
    attemptTimeoutMs: 180,
    closeTimeoutMs: 500,
    maxDeadSegments: 3,
  });
  try {
    assert.equal(res.exitCode, 1);
    assert.ok(res.thrown, 'must abort with error');
    assert.match(res.thrown.message, /aborted after 3 dead segments/);
    assert.equal(res.json.records.length, 3, 'must stop after 3rd dead segment');
    assert.match(String(res.json.error ?? ''), /aborted after 3 dead segments/);
    assert.match(res.md, /aborted after 3 dead segments/);
    for (const pid of res.standinPids) assert.equal(isAlive(pid), false);
  } finally {
    res.cleanup();
  }
});

// --- F12: open failures (launch rejects, second site fails) ---

test('F12: launch rejection inside open writes both result files and exits 1', async () => {
  const res = await runStubMeasure({
    env: { FAULT_MODE: 'open-launch-reject' },
    openTimeoutMs: STARTUP_TIMEOUT_MS,
  });
  try {
    assert.equal(res.exitCode, 1, `expected exit 1; startup error ${startupCause(res)}`);
    assert.ok(res.thrown);
    assert.match(String(res.json.error ?? ''), /chromium binary missing/);
    assert.match(res.md, /chromium binary missing/);
    for (const pid of res.standinPids) assert.equal(isAlive(pid), false);
  } finally {
    res.cleanup();
  }
});

test('F12: second site open failure preserves original error in both files and exits 1', async () => {
  const res = await runStubMeasure({
    env: { FAULT_MODE: 'open-second-site-fail' },
    siteArgs: [`a=${ORIGIN}`, `b=${ORIGIN}`],
    openTimeoutMs: STARTUP_TIMEOUT_MS,
  });
  try {
    assert.equal(res.exitCode, 1, `expected exit 1; startup error ${startupCause(res)}`);
    assert.ok(res.thrown);
    assert.match(String(res.json.error ?? ''), /second site open failed/);
    assert.match(res.md, /second site open failed/);
    for (const pid of res.standinPids) assert.equal(isAlive(pid), false);
  } finally {
    res.cleanup();
  }
});

// --- F13: SIGINT mid-attempt ---

test('F13: SIGINT mid-attempt writes interrupted results, kills worker and stand-in, exits 130', async () => {
  const signals = new EventEmitter();
  const res = await runStubMeasure({
    env: { FAULT_MODE: 'hang-always' },
    openTimeoutMs: STARTUP_TIMEOUT_MS,
    attemptTimeoutMs: 5_000,
    closeTimeoutMs: 1_000,
    signalTarget: signals,
    onStage: stage => {
      if (stage === 'request') {
        setTimeout(() => signals.emit('SIGINT', 'SIGINT'), 80);
      }
    },
  });
  try {
    assert.equal(
      res.exitCode,
      130,
      `exit ${res.exitCode} before or without SIGINT: startup error ${startupCause(res)}`,
    );
    assert.ok(res.json, 'results.json must be written on SIGINT');
    assert.ok(res.md, 'results.md must be written on SIGINT');
    assert.match(String(res.json.error ?? ''), /interrupted/);
    assert.match(res.md, /interrupted/);
    assert.equal(res.json.origin.ok, false);
    for (const pid of res.standinPids) assert.equal(isAlive(pid), false);
  } finally {
    res.cleanup();
  }
});

// --- F14: trace-contract lifecycle faults + pure checks on the 4 recorded fixtures ---

test('F14: pure contract checks pass on all four unchanged recorded fixtures', () => {
  for (const scenario of SCENARIOS) {
    const recording = JSON.parse(readFileSync(join(FIXTURES_DIR, `${scenario}.json`), 'utf8'));
    checkRawEventShapes(recording, scenario);
    checkAnalyzed(analyze, recording, scenario, 1, false);
  }
});

for (const fault of [
  { mode: 'hang-context-close', expectNoPassFor: 'discrete', expectMatch: /deadline exceeded/ },
  { mode: 'hang-browser-close', expectNoPassFor: null, expectMatch: /close deadline exceeded/ },
  { mode: 'hang-server-close', expectNoPassFor: null, expectMatch: /close deadline exceeded/ },
  { mode: 'bad-check', expectNoPassFor: 'discrete', expectMatch: /missing ap:stop/ },
]) {
  test(`F14: trace-contract fails non-zero without OK line on ${fault.mode}`, async () => {
    const dir = makeTempDir('perf-f14-');
    const pidFile = join(dir, 'standin.pids');
    const logs = [];
    const errors = [];
    const res = { errors, result: null };
    const prevExitCode = process.exitCode;
    process.exitCode = undefined;
    try {
      res.result = await contractMain(['--cpu', '1'], {
        spawnWorker: spawnStub(STUB_CONTRACT_WORKER, {
          FAULT_MODE: fault.mode,
          STANDIN_PID_FILE: pidFile,
        }),
        openTimeoutMs: STARTUP_TIMEOUT_MS,
        scenarioTimeoutMs: 250,
        closeTimeoutMs: 250,
        killWaitMs: 2_000,
        log: msg => logs.push(msg),
        logError: msg => errors.push(msg),
      });
      const exitCode = process.exitCode ?? res.result.exitCode;
      assert.equal(
        exitCode,
        1,
        `expected exit 1 on ${fault.mode}; startup error ${startupCause(res, errors)}`,
      );
      assert.equal(logs.some(line => /^OK /.test(line)), false, `must not print OK line: ${JSON.stringify(logs)}`);
      if (fault.expectNoPassFor) {
        assert.equal(
          logs.some(line => line.startsWith('PASS ') && line.includes(fault.expectNoPassFor)),
          false,
          `must not print PASS for ${fault.expectNoPassFor}: ${JSON.stringify(logs)}`,
        );
      }
      assert.match(errors.join('\n'), fault.expectMatch);
      for (const pid of readPids(pidFile)) {
        assert.equal(isAlive(pid), false, `stand-in PID ${pid} survived contract K`);
      }
    } finally {
      process.exitCode = prevExitCode;
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
