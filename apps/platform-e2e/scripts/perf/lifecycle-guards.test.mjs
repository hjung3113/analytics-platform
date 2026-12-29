// Regression tests for FINAL26 lifecycle gaps C2, C10, C11, C12, C13, C14 (#4443, design §7).
// Run: node --test apps/platform-e2e/scripts/perf/*.test.mjs
import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { analyze } from './analyze.mjs';
import { main as measureMain } from './measure.mjs';
import { OriginLedger } from './origin.mjs';
import { isAlive, killProcessTree, openSegment } from './supervise.mjs';
import { main as contractMain } from './trace-contract.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const STUB_MEASURE_WORKER = join(here, 'test-workers', 'stub-measure-worker.mjs');
const STUB_CONTRACT_WORKER = join(here, 'test-workers', 'stub-contract-worker.mjs');
const FIXTURE_DIR = join(here, 'fixtures');
const ORIGIN = 'http://app.test';
const FOREIGN = 'http://other.test/beacon.png';
const discreteFixture = JSON.parse(readFileSync(join(FIXTURE_DIR, 'discrete.json'), 'utf8'));
const allFixtures = {
  discrete: discreteFixture,
  window: JSON.parse(readFileSync(join(FIXTURE_DIR, 'window.json'), 'utf8')),
  continuous: JSON.parse(readFileSync(join(FIXTURE_DIR, 'continuous.json'), 'utf8')),
  nav: JSON.parse(readFileSync(join(FIXTURE_DIR, 'nav.json'), 'utf8')),
};

const makeTempDir = prefix => mkdtempSync(join(tmpdir(), prefix));

const readPids = pidFile => {
  if (!existsSync(pidFile)) return [];
  return readFileSync(pidFile, 'utf8')
    .split('\n')
    .map(s => Number(s.trim()))
    .filter(n => Number.isInteger(n) && n > 0);
};

const cleanupPids = pids => {
  for (const pid of pids) {
    try { process.kill(-pid, 'SIGKILL'); } catch { /* ignore */ }
    try { process.kill(pid, 'SIGKILL'); } catch { /* ignore */ }
  }
};

const waitForFile = async (path, match, timeoutMs = 2_000) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (existsSync(path)) {
      const content = readFileSync(path, 'utf8');
      if (!match || content.includes(match)) return content;
    }
    await new Promise(done => setTimeout(done, 10));
  }
  throw new Error(`timed out waiting for ${path}${match ? ` matching ${match}` : ''}`);
};

const spawnStub = (workerPath, env) => (_path, segEnv = {}) => fork(workerPath, [], {
  detached: true,
  stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  env: { ...process.env, ...segEnv, ...env },
});

const runNodeSubprocess = (code, args = [], env = {}) => new Promise(resolvePromise => {
  const child = spawn(process.execPath, [...args, '--input-type=module', '-e', code], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...env },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => { stdout += String(chunk); });
  child.stderr.on('data', chunk => { stderr += String(chunk); });
  child.on('exit', (codeNum, signal) => resolvePromise({ code: codeNum, signal, stdout, stderr }));
});

const makeFakeChild = (pid, onSend) => {
  const child = new EventEmitter();
  child.pid = pid;
  child.connected = true;
  child.stderr = new EventEmitter();
  child.stderr.destroy = () => {};
  child.stdout = { destroy() {} };
  child.stdin = { destroy() {} };
  child.unref = () => {};
  child.disconnect = () => { child.connected = false; };
  child.send = msg => onSend(msg, child);
  return child;
};

// --- C2: pre-open worker SIGKILL kills detached browser in both CLIs ---

test('C2: measure worker SIGKILL before open reply still kills detached stand-in browser', async () => {
  const dir = makeTempDir('perf-c2-m-');
  const pidFile = join(dir, 'standin.pids');
  const workerPidFile = join(dir, 'worker.pid');
  const markerFile = join(dir, 'marker.txt');
  const outDir = join(dir, 'out');
  const prevExitCode = process.exitCode;
  process.exitCode = undefined;
  let standinPids = [];
  try {
    const runPromise = measureMain(
      ['--site', `a=${ORIGIN}`, '--rounds', '1', '--repeat', '1', '--out', outDir],
      {
        actions: [{ id: 'a.test', area: 'test', kind: 'discrete', done: { role: 'dialog' } }],
        spawnWorker: spawnStub(STUB_MEASURE_WORKER, {
          FAULT_MODE: 'open-hang-ready',
          STANDIN_PID_FILE: pidFile,
          WORKER_PID_FILE: workerPidFile,
          MARKER_FILE: markerFile,
        }),
        openTimeoutMs: 3_000,
        killWaitMs: 1_500,
        log: () => {},
        logError: () => {},
      },
    ).catch(err => err);

    await waitForFile(markerFile, 'open-entered');
    standinPids = readPids(pidFile);
    assert.ok(standinPids.length >= 1, 'must have spawned stand-in before SIGKILL');
    const workerPid = readPids(workerPidFile)[0];
    assert.ok(workerPid, 'worker pid missing');
    process.kill(workerPid, 'SIGKILL');

    const thrown = await runPromise;
    assert.ok(thrown instanceof Error, 'open crash must fail invocation');
    for (const pid of standinPids) {
      assert.equal(isAlive(pid), false, `stand-in PID ${pid} survived pre-open worker SIGKILL`);
    }
  } finally {
    cleanupPids(standinPids);
    process.exitCode = prevExitCode;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('C2: contract worker SIGKILL before open reply still kills detached stand-in browser', async () => {
  const dir = makeTempDir('perf-c2-c-');
  const pidFile = join(dir, 'standin.pids');
  const workerPidFile = join(dir, 'worker.pid');
  const markerFile = join(dir, 'marker.txt');
  const prevExitCode = process.exitCode;
  process.exitCode = undefined;
  let standinPids = [];
  try {
    const runPromise = contractMain(['--cpu', '1'], {
      spawnWorker: spawnStub(STUB_CONTRACT_WORKER, {
        FAULT_MODE: 'open-hang-ready',
        STANDIN_PID_FILE: pidFile,
        WORKER_PID_FILE: workerPidFile,
        MARKER_FILE: markerFile,
      }),
      openTimeoutMs: 3_000,
      killWaitMs: 1_500,
      log: () => {},
      logError: () => {},
    });

    await waitForFile(markerFile, 'open-entered');
    standinPids = readPids(pidFile);
    assert.ok(standinPids.length >= 1, 'must have spawned stand-in before SIGKILL');
    const workerPid = readPids(workerPidFile)[0];
    process.kill(workerPid, 'SIGKILL');

    const res = await runPromise;
    assert.equal(res.exitCode, 1);
    for (const pid of standinPids) {
      assert.equal(isAlive(pid), false, `stand-in PID ${pid} survived pre-open contract worker SIGKILL`);
    }
  } finally {
    cleanupPids(standinPids);
    process.exitCode = prevExitCode;
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- C2 siblings: inventory failure, EPERM + reparented member, no worker-pgid fallback, reused PGID ---

test('C2: killProcessTree returns verified=false when process inventory throws', async () => {
  const result = await killProcessTree({
    workerPid: 50001,
    workerExited: Promise.resolve(),
    isWorkerExited: () => true,
    recordedPids: [],
    recordedGroups: [],
    psFn: () => { throw new Error('ps failed'); },
    killFn: () => {},
    aliveFn: () => false,
    sleepFn: async () => {},
    waitMs: 50,
  });
  assert.equal(result.verified, false, 'inventory failure must never attest verified teardown');
});

test('C2: killProcessTree catches unrecorded reparented group member and EPERM signal error', async () => {
  const recordedGroup = 51000;
  const rendererPid = 51009;
  const result = await killProcessTree({
    workerPid: 50999,
    workerExited: Promise.resolve(),
    isWorkerExited: () => true,
    recordedPids: [recordedGroup],
    recordedGroups: [recordedGroup],
    psFn: () => [
      { pid: process.pid, ppid: 1, pgid: process.pid, stat: 'S' },
      { pid: rendererPid, ppid: 1, pgid: recordedGroup, stat: 'S' },
    ],
    killFn: target => {
      if (target === -recordedGroup) {
        const err = new Error('Operation not permitted');
        err.code = 'EPERM';
        throw err;
      }
    },
    aliveFn: pid => pid === rendererPid,
    sleepFn: async () => {},
    nowFn: (() => { let t = 0; return () => (t += 30); })(),
    waitMs: 50,
  });
  assert.equal(result.verified, false, 'reparented group member surviving EPERM must fail verification');
  assert.ok(result.survivingPids.includes(rendererPid), `expected surviving renderer ${rendererPid} in ${JSON.stringify(result.survivingPids)}`);
});

test('C2: snapshotGroups refuses to fall back to the worker own process group', () => {
  const workerPid = 52000;
  const seg = openSegment('fake', {
    spawnWorker: () => makeFakeChild(workerPid, () => true),
    psFn: () => [
      { pid: process.pid, ppid: 1, pgid: process.pid, stat: 'S' },
      { pid: workerPid, ppid: process.pid, pgid: workerPid, stat: 'S' },
      { pid: 52001, ppid: workerPid, pgid: workerPid, stat: 'S' },
    ],
  });
  const snap = seg.snapshotGroups();
  assert.deepEqual(snap.groups, [], 'descendants sharing worker pgid must not count as a detached browser group');
});

test('C2: killProcessTree does not SIGKILL a recycled PGID whose leader start changed', async () => {
  const workerPid = 53000;
  const browserPgid = 53010;
  let phase = 'open';
  const killed = [];
  let childRef = null;
  const seg = openSegment('fake', {
    spawnWorker: () => {
      childRef = makeFakeChild(workerPid, () => true);
      return childRef;
    },
    psFn: () => {
      if (phase === 'open') {
        return [
          { pid: process.pid, ppid: 1, pgid: process.pid, stat: 'S', start: 'Mon Dec 21 10:00:00 2026' },
          { pid: workerPid, ppid: process.pid, pgid: workerPid, stat: 'S', start: 'Mon Dec 21 10:00:01 2026' },
          { pid: browserPgid, ppid: workerPid, pgid: browserPgid, stat: 'S', start: 'Mon Dec 21 10:00:02 2026' },
        ];
      }
      // After browser died, an unrelated process reused browserPgid with a different start time.
      return [
        { pid: process.pid, ppid: 1, pgid: process.pid, stat: 'S', start: 'Mon Dec 21 10:00:00 2026' },
        { pid: browserPgid, ppid: 54000, pgid: browserPgid, stat: 'S', start: 'Mon Dec 21 10:05:00 2026' },
      ];
    },
    killFn: (target, sig) => {
      killed.push(target);
      if (sig === 'SIGKILL' && (target === workerPid || target === -workerPid)) {
        queueMicrotask(() => childRef?.emit('exit', null, 'SIGKILL'));
      }
    },
    aliveFn: pid => pid === browserPgid,
    sleepFn: async () => {},
    waitMs: 50,
  });

  const snap = seg.snapshotGroups();
  assert.deepEqual(snap.groups, [browserPgid]);
  phase = 'recycled';
  const k = await seg.end();
  assert.equal(killed.includes(-browserPgid), false, `must not SIGKILL recycled PGID -${browserPgid}: ${JSON.stringify(killed)}`);
  assert.equal(k.verified, true);
});

// --- C10: gap and K run BEFORE any progress I/O on non-reply ---

test('C10: delayed rejecting intermediate write cannot skip K or turn timed-out segment clean', async () => {
  const dir = makeTempDir('perf-c10-');
  const outDir = join(dir, 'out');
  const prevExitCode = process.exitCode;
  process.exitCode = undefined;
  const order = [];
  const files = new Map();
  let closeSent = false;
  let workerPid = 60001;
  let browserPgid = 60002;
  let alive = new Set([workerPid, browserPgid]);
  let childRef = null;
  let firstAttempt = true;

  const spawnWorker = () => {
    const child = makeFakeChild(workerPid, msg => {
      if (msg.op === 'open') {
        queueMicrotask(() => child.emit('message', {
          id: msg.id,
          ok: true,
          value: { sites: [{ name: 'a', target: ORIGIN, url: ORIGIN }] },
        }));
      } else if (msg.op === 'attempt' && firstAttempt) {
        firstAttempt = false;
        // Reply arrives late (after 30 ms attempt deadline) carrying a foreign request.
        setTimeout(() => {
          child.emit('message', {
            id: msg.id,
            ok: true,
            value: {
              contextId: 'c1',
              entries: [{ site: 'a', contextId: 'c1', url: FOREIGN, baseURL: ORIGIN, attempt: msg.args.attemptId }],
              outcome: { ok: false, reason: 'late error', absentBefore: true, errors: [], screenshot: null, pageText: null, meta: null },
            },
          });
        }, 80);
      } else if (msg.op === 'close') {
        closeSent = true;
        order.push('close-sent');
        queueMicrotask(() => {
          child.emit('message', { id: msg.id, ok: true, value: { entries: [], error: null } });
          child.emit('exit', 0, null);
        });
      }
      return true;
    });
    childRef = child;
    return child;
  };

  let thrown = null;
  try {
    await measureMain(['--site', `a=${ORIGIN}`, '--rounds', '1', '--repeat', '1', '--out', outDir], {
      actions: [{ id: 'a.slow', area: 'test', kind: 'discrete', done: { role: 'text' } }],
      spawnWorker,
      psFn: () => [
        { pid: process.pid, ppid: 1, pgid: process.pid, stat: 'S' },
        ...(alive.has(workerPid) ? [{ pid: workerPid, ppid: process.pid, pgid: workerPid, stat: 'S' }] : []),
        ...(alive.has(browserPgid) ? [{ pid: browserPgid, ppid: workerPid, pgid: browserPgid, stat: 'S' }] : []),
      ],
      killFn: (target, sig) => {
        if (sig === 'SIGKILL') {
          if (!order.includes('k-kill')) order.push('k-kill');
          alive.clear();
          queueMicrotask(() => childRef?.emit('exit', null, 'SIGKILL'));
        }
      },
      aliveFn: pid => alive.has(pid),
      writeFileFn: async (path, content) => {
        if (path.endsWith('results.json') && !files.has('intermediate-rejected')) {
          files.set('intermediate-rejected', true);
          order.push('write-intermediate');
          await new Promise(done => setTimeout(done, 120));
          throw new Error('simulated intermediate write failure');
        }
        files.set(path, content);
      },
      mkdirFn: async () => {},
      attemptTimeoutMs: 30,
      closeTimeoutMs: 200,
      killWaitMs: 500,
      log: () => {},
      logError: () => {},
    });
  } catch (err) {
    thrown = err;
  }
  const exitCode = process.exitCode ?? result?.exitCode;
  process.exitCode = prevExitCode;
  try {
    assert.ok(thrown);
    assert.equal(closeSent, false, 'timed-out segment must never receive a close call');
    assert.equal(exitCode, 1);
    const json = JSON.parse(files.get(`${outDir}/results.json`));
    assert.equal(json.origin.ok, false, 'timed-out segment must never report origin.ok=true');
    assert.ok(json.origin.gaps.length >= 1, 'timed-out segment must record a ledger gap');
    if (order.includes('write-intermediate')) {
      assert.ok(order.indexOf('k-kill') < order.indexOf('write-intermediate'), `K must run before intermediate write: ${JSON.stringify(order)}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- C11: real OS signals (SIGINT, SIGTERM, SIGHUP) during close / open ---

const MEASURE_RUNNER = `
import { main } from ${JSON.stringify(pathToFileURL(join(here, 'measure.mjs')).href)};
import { fork } from 'node:child_process';
const workerPath = process.env.RUNNER_WORKER;
const standinPidFile = process.env.STANDIN_PID_FILE;
const markerFile = process.env.MARKER_FILE;
const outDir = process.env.OUT_DIR;
main(['--site', 'a=http://app.test', '--rounds', '1', '--repeat', '1', '--out', outDir], {
  actions: [{ id: 'a.test', area: 'test', kind: 'discrete', done: { role: 'dialog' } }],
  spawnWorker: (_p, segEnv = {}) => fork(workerPath, [], {
    detached: true,
    execArgv: [],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    env: { ...process.env, ...segEnv, FAULT_MODE: 'hang', FAULT_PHASE: 'browser-close', STANDIN_PID_FILE: standinPidFile, MARKER_FILE: markerFile },
  }),
  openTimeoutMs: 3000,
  attemptTimeoutMs: 3000,
  closeTimeoutMs: 10000,
  killWaitMs: 2000,
}).catch(() => {
  process.exitCode = process.exitCode ?? 1;
});
`;

const CONTRACT_RUNNER = `
import { main } from ${JSON.stringify(pathToFileURL(join(here, 'trace-contract.mjs')).href)};
import { fork } from 'node:child_process';
const workerPath = process.env.RUNNER_WORKER;
const faultMode = process.env.FAULT_MODE;
const standinPidFile = process.env.STANDIN_PID_FILE;
const markerFile = process.env.MARKER_FILE;
await main(['--cpu', '1'], {
  spawnWorker: (_p, segEnv = {}) => fork(workerPath, [], {
    detached: true,
    execArgv: [],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    env: { ...process.env, ...segEnv, FAULT_MODE: faultMode, STANDIN_PID_FILE: standinPidFile, MARKER_FILE: markerFile },
  }),
  openTimeoutMs: 10000,
  scenarioTimeoutMs: 3000,
  closeTimeoutMs: 10000,
  killWaitMs: 2000,
});
`;

for (const [sig, expectedCode] of [['SIGTERM', 143], ['SIGINT', 130], ['SIGHUP', 129]]) {
  test(`C11: real ${sig} during measure final close runs K, writes results, exits ${expectedCode}`, async () => {
    const dir = makeTempDir(`perf-c11-m-${sig}-`);
    const pidFile = join(dir, 'standin.pids');
    const markerFile = join(dir, 'marker.txt');
    const outDir = join(dir, 'out');
    const child = spawn(process.execPath, ['--input-type=module', '-e', MEASURE_RUNNER], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        RUNNER_WORKER: STUB_MEASURE_WORKER,
        STANDIN_PID_FILE: pidFile,
        MARKER_FILE: markerFile,
        OUT_DIR: outDir,
      },
    });
    const exited = new Promise(resolvePromise => child.on('exit', (code, signal) => resolvePromise({ code, signal })));
    try {
      await waitForFile(markerFile, 'browser-close-entered', 4_000);
      child.kill(sig);
      const outcome = await exited;
      assert.equal(outcome.signal, null, `supervisor must handle ${sig} rather than dying by signal`);
      assert.equal(outcome.code, expectedCode, `expected exit ${expectedCode} for ${sig}, got ${outcome.code}`);
      const json = JSON.parse(readFileSync(join(outDir, 'results.json'), 'utf8'));
      const md = readFileSync(join(outDir, 'results.md'), 'utf8');
      assert.match(String(json.error ?? ''), new RegExp(`interrupted by ${sig}`));
      assert.match(md, new RegExp(`interrupted by ${sig}`));
      assert.equal(json.origin.ok, false);
      for (const pid of readPids(pidFile)) {
        assert.equal(isAlive(pid), false, `stand-in PID ${pid} survived ${sig} during measure close`);
      }
    } finally {
      cleanupPids(readPids(pidFile));
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

for (const [faultMode, marker, sig, expectedCode] of [
  ['open-hang-ready', 'open-entered', 'SIGINT', 130],
  ['hang-browser-close', 'browser-close-entered', 'SIGTERM', 143],
]) {
  test(`C11: real ${sig} during contract ${faultMode} runs K and exits ${expectedCode}`, async () => {
    const dir = makeTempDir(`perf-c11-c-${sig}-`);
    const pidFile = join(dir, 'standin.pids');
    const markerFile = join(dir, 'marker.txt');
    let stdout = '';
    let stderr = '';
    const child = spawn(process.execPath, ['--input-type=module', '-e', CONTRACT_RUNNER], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        RUNNER_WORKER: STUB_CONTRACT_WORKER,
        FAULT_MODE: faultMode,
        STANDIN_PID_FILE: pidFile,
        MARKER_FILE: markerFile,
      },
    });
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    const exited = new Promise(resolvePromise => child.on('exit', (code, signal) => resolvePromise({ code, signal })));
    try {
      await waitForFile(markerFile, marker, 4_000);
      child.kill(sig);
      const outcome = await exited;
      assert.equal(outcome.signal, null, `contract supervisor must handle ${sig}`);
      assert.equal(outcome.code, expectedCode);
      assert.match(stdout, /kill verified/);
      assert.doesNotMatch(stdout, /^OK /m);
      assert.match(stderr, new RegExp(`interrupted by ${sig}`));
      for (const pid of readPids(pidFile)) {
        assert.equal(isAlive(pid), false, `stand-in PID ${pid} survived ${sig} during contract ${faultMode}`);
      }
    } finally {
      cleanupPids(readPids(pidFile));
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

// --- C12: strict reply schema validation for both CLIs ---

const runMalformedMeasure = async ({ onOpen, onAttempt, onClose }) => {
  const files = new Map();
  const prevExitCode = process.exitCode;
  process.exitCode = undefined;
  let kRan = false;
  const workerPid = 65001;
  const browserPgid = 65002;
  const alive = new Set([workerPid, browserPgid]);
  let childRef = null;
  const action = { id: 'a.val', area: 'test', kind: 'discrete', done: { role: 'text' } };
  const metrics = analyze(discreteFixture, action);

  let thrown = null;
  let result = null;
  try {
    result = await measureMain(['--site', `a=${ORIGIN}`, '--rounds', '1', '--repeat', '1', '--out', '/vout'], {
      actions: [action],
      spawnWorker: () => {
        childRef = makeFakeChild(workerPid, msg => {
          queueMicrotask(() => {
            if (msg.op === 'open') {
              const val = onOpen ? onOpen() : { sites: [{ name: 'a', target: ORIGIN, url: ORIGIN }] };
              childRef.emit('message', { id: msg.id, ok: true, value: val });
            } else if (msg.op === 'attempt') {
              const val = onAttempt
                ? onAttempt(msg.args.attemptId, metrics)
                : { contextId: 'c1', entries: [], outcome: { ok: true, metrics, absentBefore: true, errors: [], screenshot: null, pageText: null, meta: { traceEndMs: 1, eventCount: 1 } } };
              childRef.emit('message', { id: msg.id, ok: true, value: val });
            } else if (msg.op === 'close') {
              const val = onClose ? onClose() : { entries: [], error: null };
              childRef.emit('message', { id: msg.id, ok: true, value: val });
              childRef.emit('exit', 0, null);
            }
          });
          return true;
        });
        return childRef;
      },
      psFn: () => [
        { pid: process.pid, ppid: 1, pgid: process.pid, stat: 'S' },
        { pid: workerPid, ppid: process.pid, pgid: workerPid, stat: 'S' },
        { pid: browserPgid, ppid: workerPid, pgid: browserPgid, stat: 'S' },
      ],
      killFn: () => {
        kRan = true;
        alive.clear();
        queueMicrotask(() => childRef?.emit('exit', null, 'SIGKILL'));
      },
      aliveFn: pid => alive.has(pid),
      writeFileFn: async (path, content) => { files.set(path, content); },
      mkdirFn: async () => {},
      attemptTimeoutMs: 500,
      closeTimeoutMs: 500,
      killWaitMs: 500,
      log: () => {},
      logError: () => {},
    });
  } catch (err) {
    thrown = err;
  }
  const exitCode = process.exitCode ?? result?.exitCode;
  process.exitCode = prevExitCode;
  const json = files.has('/vout/results.json') ? JSON.parse(files.get('/vout/results.json')) : null;
  return { thrown, exitCode, json, kRan };
};

for (const tc of [
  {
    name: 'measure attempt missing outcome',
    opts: { onAttempt: () => ({ contextId: 'c1', entries: [] }) },
  },
  {
    name: 'measure attempt with non-finite primary metric',
    opts: { onAttempt: (_id, m) => ({ contextId: 'c1', entries: [], outcome: { ok: true, metrics: { ...m, done: NaN } } }) },
  },
  {
    name: 'measure attempt missing entries array',
    opts: { onAttempt: (_id, m) => ({ contextId: 'c1', outcome: { ok: true, metrics: m } }) },
  },
  {
    name: 'measure close with null ledger entry',
    opts: { onClose: () => ({ entries: [null], error: null }) },
  },
  {
    name: 'measure open with empty sites array',
    opts: { onOpen: () => ({ sites: [] }) },
  },
]) {
  test(`C12: ${tc.name} fails as protocol error, runs K, writes results, exits 1`, async () => {
    const res = await runMalformedMeasure(tc.opts);
    assert.equal(res.exitCode, 1, `expected exit 1 for ${tc.name}`);
    assert.equal(res.kRan, true, `K must run for ${tc.name}`);
    assert.ok(res.json, `results.json must be written for ${tc.name}`);
    assert.equal(res.json.origin.ok, false, `origin.ok must be false for ${tc.name}`);
    const combined = `${res.json.error ?? ''} ${res.json.records.map(r => r.reason).join(' ')}`;
    assert.match(combined, /protocol/i, `expected protocol error message, got: ${combined}`);
  });
}

for (const tc of [
  { name: 'contract open missing version', onOpen: () => ({ url: 'http://127.0.0.1:1' }) },
  { name: 'contract scenario missing recording meta', onScenario: () => ({ recording: { events: [] } }) },
  { name: 'contract close with closed=false', onClose: () => ({ closed: false }) },
]) {
  test(`C12: ${tc.name} fails as protocol error with exit 1 and no OK line`, async () => {
    const prevExitCode = process.exitCode;
    process.exitCode = undefined;
    const logs = [];
    const errors = [];
    const workerPid = 66001;
    const browserPgid = 66002;
    const alive = new Set([workerPid, browserPgid]);
    let childRef = null;
    try {
      const res = await contractMain(['--cpu', '1'], {
        spawnWorker: () => {
          childRef = makeFakeChild(workerPid, msg => {
            queueMicrotask(() => {
              if (msg.op === 'open') {
                childRef.emit('message', { id: msg.id, ok: true, value: tc.onOpen ? tc.onOpen() : { url: 'http://127.0.0.1:1', version: '1.0' } });
              } else if (msg.op === 'scenario') {
                const val = tc.onScenario ? tc.onScenario() : { recording: allFixtures[msg.args.scenario] };
                childRef.emit('message', { id: msg.id, ok: true, value: val });
              } else if (msg.op === 'close') {
                childRef.emit('message', { id: msg.id, ok: true, value: tc.onClose ? tc.onClose() : { closed: true } });
                childRef.emit('exit', 0, null);
              }
            });
            return true;
          });
          return childRef;
        },
        psFn: () => [
          { pid: process.pid, ppid: 1, pgid: process.pid, stat: 'S' },
          { pid: workerPid, ppid: process.pid, pgid: workerPid, stat: 'S' },
          { pid: browserPgid, ppid: workerPid, pgid: browserPgid, stat: 'S' },
        ],
        killFn: () => {
          alive.clear();
          queueMicrotask(() => childRef?.emit('exit', null, 'SIGKILL'));
        },
        aliveFn: pid => alive.has(pid),
        log: msg => logs.push(msg),
        logError: msg => errors.push(msg),
      });
      assert.equal(res.exitCode, 1);
      assert.equal(logs.some(line => /^OK /.test(line)), false);
      assert.match(errors.join('\n'), /protocol/i);
    } finally {
      process.exitCode = prevExitCode;
    }
  });
}

// --- C13: Playwright-free supervisor import graph ---

const BLOCK_PW_HOOK = `
import { registerHooks } from 'node:module';
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@playwright/test' || specifier === 'playwright' || specifier === 'playwright-core' || specifier.startsWith('playwright/')) {
      throw new Error('Playwright import forbidden in supervisor: ' + specifier);
    }
    return nextResolve(specifier, context);
  },
});
`;

test('C13: measure.mjs, trace-contract.mjs, and supervise.mjs import without Playwright', async () => {
  const hookUrl = `data:text/javascript,${encodeURIComponent(BLOCK_PW_HOOK)}`;
  const measureUrl = pathToFileURL(join(here, 'measure.mjs')).href;
  const contractUrl = pathToFileURL(join(here, 'trace-contract.mjs')).href;
  const superviseUrl = pathToFileURL(join(here, 'supervise.mjs')).href;
  const ok = await runNodeSubprocess(
    `await import(${JSON.stringify(measureUrl)}); await import(${JSON.stringify(contractUrl)}); await import(${JSON.stringify(superviseUrl)}); console.log('IMPORT_OK');`,
    ['--import', hookUrl],
  );
  assert.equal(ok.code, 0, `supervisor import failed under Playwright ban: ${ok.stderr}`);
  assert.match(ok.stdout, /IMPORT_OK/);

  // Control: prove the hook catches Playwright in a worker module.
  const workerUrl = pathToFileURL(join(here, 'measure.worker.mjs')).href;
  const bad = await runNodeSubprocess(`await import(${JSON.stringify(workerUrl)});`, ['--import', hookUrl]);
  assert.notEqual(bad.code, 0, 'hook must reject worker importing Playwright');
  assert.match(bad.stderr, /Playwright import forbidden/);
});

// --- C14: OS liveness treats zombies as dead on Linux and macOS ---

test('C14: isAlive treats Linux /proc/<pid>/stat zombies as dead and handles parens in comm', () => {
  const noopKill = () => {};
  const linuxCase = (statContent) => isAlive(42, {
    platform: 'linux',
    killFn: noopKill,
    readFileFn: () => statContent,
  });
  assert.equal(linuxCase('42 (chrome (gpu)) Z 1 42 42 0 -1'), false, 'Linux Z state must be dead');
  assert.equal(linuxCase('42 (renderer) X 1 42 42 0 -1'), false, 'Linux X state must be dead');
  assert.equal(linuxCase('42 (renderer) S 1 42 42 0 -1'), true, 'Linux S state must be alive');
  assert.equal(linuxCase('42 (renderer) T 1 42 42 0 -1'), true, 'Linux T (stopped) state must be alive');
  assert.equal(isAlive(42, {
    platform: 'linux',
    killFn: noopKill,
    readFileFn: () => { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; },
  }), false, 'missing /proc/<pid>/stat must be dead');
});

test('C14: isAlive treats macOS ps zombies as dead and treats empty exit-1 as dead', () => {
  const noopKill = () => {};
  assert.equal(isAlive(42, { platform: 'darwin', killFn: noopKill, execFileFn: () => 'Z+\n' }), false);
  assert.equal(isAlive(42, { platform: 'darwin', killFn: noopKill, execFileFn: () => 'Z\n' }), false);
  assert.equal(isAlive(42, { platform: 'darwin', killFn: noopKill, execFileFn: () => 'S\n' }), true);
  assert.equal(isAlive(42, {
    platform: 'darwin',
    killFn: noopKill,
    execFileFn: () => { const e = new Error('gone'); e.status = 1; e.stdout = ''; throw e; },
  }), false);
});

test('C14: killProcessTree treats zombie rows as dead immediately', async () => {
  const result = await killProcessTree({
    workerPid: 70001,
    workerExited: Promise.resolve(),
    isWorkerExited: () => true,
    recordedPids: [70002],
    recordedGroups: [70002],
    psFn: () => [
      { pid: process.pid, ppid: 1, pgid: process.pid, stat: 'S' },
      { pid: 70002, ppid: 1, pgid: 70002, stat: 'Z' },
    ],
    killFn: () => {},
    aliveFn: () => { throw new Error('aliveFn should not report zombie as surviving'); },
    sleepFn: async () => {},
    waitMs: 50,
  });
  assert.equal(result.verified, true);
  assert.deepEqual(result.survivingPids, []);
});

// --- F10 sibling: claimAttempt at-most-one unit test ---

test('F10 sibling: OriginLedger.claimAttempt assigns at most one claimant per entry', () => {
  const ledger = new OriginLedger();
  ledger.record('a', 'c1', FOREIGN, ORIGIN, 1);
  ledger.record('a', 'c1', FOREIGN, ORIGIN, null); // between attempts -> residual
  const first = ledger.claimAttempt('a', 'c1', 1);
  const second = ledger.claimAttempt('a', 'c1', 1);
  assert.deepEqual(first, { ok: false, foreign: [FOREIGN] });
  assert.deepEqual(second, { ok: true, foreign: [] });
  const verdict = ledger.verdict();
  assert.equal(verdict.ok, false);
  assert.deepEqual(verdict.residual, [FOREIGN]);
});
