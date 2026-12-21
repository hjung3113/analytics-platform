// Supervisor CLI for the real-Chromium trace contract check (#4443, design §7).
// Contains NO Playwright import. Runs each scenario in `trace-contract.worker.mjs`,
// runs pure event-shape and analyzer checks on returned recordings, and fails non-zero
// on any check error, scenario timeout, close failure, or unverified kill.
//
//   node apps/platform-e2e/scripts/perf/trace-contract.mjs
//   node apps/platform-e2e/scripts/perf/trace-contract.mjs --cpu 1,6
//   node apps/platform-e2e/scripts/perf/trace-contract.mjs --write-fixtures
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { DEFAULT_DEADLINES, SIGNAL_EXIT_CODES, openSegment } from './supervise.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const WORKER_PATH = join(here, 'trace-contract.worker.mjs');
const FIXTURES_DIR = join(here, 'fixtures');
export const SCENARIOS = ['discrete', 'window', 'continuous', 'nav'];

export function checkRawEventShapes(recording, scenario) {
  const { events, meta } = recording;
  assert.equal(meta.dataLossOccurred, false, `${scenario}: trace data loss occurred`);
  const marks = events.filter(e => e.name.startsWith('ap:'));
  const t0 = marks.find(e => e.name === 'ap:t0');
  assert.ok(t0, `${scenario}: missing ap:t0 mark`);
  const stop = marks.find(e => e.name === 'ap:stop');
  assert.ok(stop, `${scenario}: missing ap:stop mark`);

  const onMain = e => e.pid === t0.pid && e.tid === t0.tid;
  const commits = events.filter(e => e.name === 'Commit' && e.ph === 'X' && onMain(e));
  const tasks = events.filter(e => e.name === 'RunTask' && e.ph === 'X' && onMain(e));
  assert.ok(commits.length > 0, `${scenario}: missing main-thread Commit (ph X)`);
  assert.ok(tasks.length > 0, `${scenario}: missing main-thread RunTask (ph X)`);

  // Verify RunTask spans on main thread are non-nested.
  const sortedTasks = tasks.slice().sort((a, b) => a.ts - b.ts);
  for (let i = 1; i < sortedTasks.length; i++) {
    assert.ok(sortedTasks[i].ts >= sortedTasks[i - 1].ts + sortedTasks[i - 1].dur - 1,
      `${scenario}: nested RunTask on main thread at ${sortedTasks[i].ts}`);
  }

  // Verify mark clock offset spread (trace ts/1000 - page startTime).
  const marksWithStart = marks.filter(m => typeof m.args?.data?.startTime === 'number');
  if (marksWithStart.length >= 2) {
    const offsets = marksWithStart.map(m => m.ts / 1000 - m.args.data.startTime);
    const spread = Math.max(...offsets) - Math.min(...offsets);
    assert.ok(spread <= 1.0, `${scenario}: mark clock offset spread ${spread.toFixed(3)} ms > 1.0 ms`);
  }

  if (scenario !== 'nav') {
    const rec = marks.find(e => e.name === 'ap:rec');
    assert.ok(rec, `${scenario}: missing ap:rec mark`);
    assert.ok(t0.ts - rec.ts >= 350_000, `${scenario}: pre-input margin ${(t0.ts - rec.ts) / 1000} ms < 350 ms`);
  } else {
    const navStart = events.find(e => e.name === 'navigationStart' && onMain(e));
    if (navStart) {
      assert.ok(Math.abs(t0.ts - navStart.ts) <= 500, `nav: ap:t0 differs from navigationStart by ${(t0.ts - navStart.ts) / 1000} ms`);
    }
  }

  if (scenario === 'discrete') {
    const installs = events.filter(e => e.name === 'TimerInstall' && onMain(e));
    const fires = events.filter(e => e.name === 'TimerFire' && onMain(e));
    const removes = events.filter(e => e.name === 'TimerRemove' && onMain(e));
    assert.ok(installs.some(e => e.args?.data?.timeout === 80 && e.args?.data?.timerId !== undefined), 'discrete: missing 80 ms TimerInstall');
    assert.ok(installs.some(e => e.args?.data?.timeout === 350 && e.args?.data?.timerId !== undefined), 'discrete: missing 350 ms TimerInstall');
    assert.ok(fires.length > 0, 'discrete: missing TimerFire');
    const cancelledId = installs.find(e => e.args?.data?.timeout === 350).args.data.timerId;
    assert.ok(removes.some(e => e.args?.data?.timerId === cancelledId), 'discrete: missing TimerRemove for cancelled 350 ms timer');

    const sends = events.filter(e => e.name === 'ResourceSendRequest' && e.args?.data?.url?.includes('/data.json'));
    const finishes = events.filter(e => e.name === 'ResourceFinish' && sends.some(s => s.args?.data?.requestId === e.args?.data?.requestId));
    assert.ok(sends.length >= 1, 'discrete: missing ResourceSendRequest for /data.json');
    assert.ok(finishes.length >= 1, 'discrete: missing ResourceFinish for /data.json');
    assert.ok(finishes[0].args?.data?.encodedDataLength > 0, 'discrete: ResourceFinish missing encodedDataLength');

    const shifts = events.filter(e => e.name === 'LayoutShift' && typeof e.args?.data?.score === 'number');
    assert.ok(shifts.length >= 1, 'discrete: missing LayoutShift');
  }

  if (scenario === 'continuous') {
    assert.ok(marks.some(e => e.name === 'ap:closed'), 'continuous: missing ap:closed mark');
  }
}

export function checkAnalyzed(analyze, recording, scenario, cpu, profile = false) {
  const action = scenario === 'window'
    ? { id: 'synthetic.window', kind: 'window', windowMs: 200 }
    : scenario === 'continuous'
      ? { id: 'synthetic.continuous', kind: 'continuous' }
      : scenario === 'nav'
        ? { id: 'synthetic.nav', kind: 'nav', nav: true, done: { role: 'text' } }
        : { id: 'synthetic.discrete', kind: 'discrete', done: { role: 'text' } };
  const result = analyze(recording, action);
  if (scenario === 'discrete') {
    assert.ok(result.longestTask >= 25, `discrete cpu=${cpu}: longestTask=${result.longestTask} < 25`);
    assert.ok(result.busy >= 25, `discrete cpu=${cpu}: busy=${result.busy} < 25`);
    assert.ok(result.mockTimers.includes(80), `discrete cpu=${cpu}: missing 80 ms mock timer in ${JSON.stringify(result.mockTimers)}`);
    assert.ok(result.requests >= 1, `discrete cpu=${cpu}: requests=${result.requests} < 1`);
    assert.ok(result.kb > 0, `discrete cpu=${cpu}: kb=${result.kb} <= 0`);
    assert.ok(result.shift > 0, `discrete cpu=${cpu}: shift=${result.shift} <= 0`);
  } else if (scenario === 'window') {
    assert.equal(result.done, 200, `window cpu=${cpu}: done=${result.done} !== 200`);
    assert.ok(result.busy >= 25, `window cpu=${cpu}: busy=${result.busy} < 25`);
  } else if (scenario === 'continuous') {
    assert.ok(result.frameP95 > 0, `continuous cpu=${cpu}: frameP95=${result.frameP95} <= 0`);
  } else if (scenario === 'nav') {
    assert.ok(result.done > 0, `nav cpu=${cpu}: done=${result.done} <= 0`);
    assert.ok(result.requests >= 1, `nav cpu=${cpu}: requests=${result.requests} < 1`);
  }
  const profileChunks = recording.events.filter(e => e.name === 'ProfileChunk').length;
  if (profile) {
    assert.ok(profileChunks > 0, `${scenario}: missing ProfileChunk events with --profile`);
    assert.ok(result.cpu > 0, `${scenario}: expected cpu > 0 from ProfileChunk, got ${result.cpu}`);
  }
  return { result, profileChunks };
}

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

const validateContractReply = (op, value) => {
  if (!isPlainObject(value)) return `${op} reply must be an object`;
  if (op === 'open') {
    if (typeof value.url !== 'string' || !value.url) return 'open.url must be a non-empty string';
    if (typeof value.version !== 'string' || !value.version) return 'open.version must be a non-empty string';
    return null;
  }
  if (op === 'scenario') {
    if (!isPlainObject(value.recording)) return 'scenario.recording must be an object';
    if (!Array.isArray(value.recording.events)) return 'scenario.recording.events must be an array';
    if (!isPlainObject(value.recording.meta)) return 'scenario.recording.meta must be an object';
    if (typeof value.recording.meta.dataLossOccurred !== 'boolean') {
      return 'scenario.recording.meta.dataLossOccurred must be a boolean';
    }
    return null;
  }
  if (op === 'close') {
    if (value.closed !== true) return 'close.closed must be true';
    return null;
  }
  return `unexpected op: ${String(op)}`;
};

const formatWorkerFailure = (label, res) => {
  if (res.failed === 'deadline') {
    return `${label} deadline exceeded in phase=${res.phase ?? 'unknown'}`;
  }
  if (res.failed === 'exit') {
    const tail = res.stderrTail?.trim().slice(-200);
    return `${label} worker exit code=${res.exit?.code ?? 'null'} signal=${res.exit?.signal ?? 'null'}${tail ? ` stderr=${tail}` : ''}`;
  }
  if (res.failed === 'protocol') {
    return `${label} protocol error: ${res.error?.message ?? 'unknown'}`;
  }
  return `${label}: ${res.error?.message ?? 'worker error'}`;
};

export async function main(argv = process.argv.slice(2), deps = {}) {
  if ((deps.platform ?? process.platform) === 'win32') {
    throw new Error('trace-contract.mjs requires POSIX process groups (win32 is unsupported)');
  }

  const {
    workerPath = WORKER_PATH,
    spawnWorker,
    psFn,
    killFn,
    aliveFn,
    sleepFn,
    nowFn,
    setTimer,
    clearTimer,
    openTimeoutMs = DEFAULT_DEADLINES.open,
    scenarioTimeoutMs = DEFAULT_DEADLINES.contract,
    closeTimeoutMs = DEFAULT_DEADLINES.close,
    killWaitMs = DEFAULT_DEADLINES.killWait,
    requireBrowserGroup = true,
    signalTarget = process,
    log = message => console.log(message),
    logError = message => console.error(message),
  } = deps;

  const { values } = parseArgs({
    args: argv,
    options: {
      cpu: { type: 'string' },
      'write-fixtures': { type: 'boolean' },
      profile: { type: 'boolean' },
      'shapes-only': { type: 'boolean' },
    },
  });

  const cpus = (values.cpu ?? '1,6').split(',').map(Number);
  const useProfile = Boolean(values.profile);
  let analyze = null;
  if (!values['shapes-only']) {
    try {
      ({ analyze } = await import('./analyze.mjs'));
    } catch {
      logError('trace-contract: analyze.mjs not found (red until implemented)');
      process.exitCode = 1;
      return { exitCode: 1, passed: 0, error: new Error('analyze.mjs not found') };
    }
  }

  const segmentDeps = {
    ...(spawnWorker ? { spawnWorker } : {}),
    ...(psFn ? { psFn } : {}),
    ...(killFn ? { killFn } : {}),
    ...(aliveFn ? { aliveFn } : {}),
    ...(sleepFn ? { sleepFn } : {}),
    ...(nowFn ? { nowFn } : {}),
    ...(setTimer ? { setTimer } : {}),
    ...(clearTimer ? { clearTimer } : {}),
    validateReply: validateContractReply,
    killWaitMs,
  };

  let primaryError = null;
  let cleanupError = null;
  let interruptedSignal = null;
  let interruptExitCode = null;
  let passed = 0;
  let total = cpus.length * SCENARIOS.length;
  let closeSent = false;
  let segmentBroken = false;
  const segment = openSegment(workerPath, segmentDeps);

  const onSignal = signal => {
    if (interruptedSignal) return;
    interruptedSignal = signal;
    interruptExitCode = SIGNAL_EXIT_CODES[signal] ?? 1;
    primaryError ??= new Error(`interrupted by ${signal}`);
    void segment.end();
  };

  const handledSignals = Object.keys(SIGNAL_EXIT_CODES);
  for (const sig of handledSignals) {
    signalTarget.on?.(sig, onSignal);
  }

  try {
    try {
      const openRes = await segment.call('open', { profile: useProfile }, openTimeoutMs);
      if (interruptedSignal) throw new Error(`interrupted by ${interruptedSignal}`);
      if (!('reply' in openRes)) {
        segmentBroken = true;
        throw new Error(formatWorkerFailure('open', openRes));
      }
      const snap = segment.snapshotGroups();
      if (requireBrowserGroup && (snap.error || !snap.groups.length)) {
        throw new Error(snap.error
          ? `browser process group snapshot failed: ${snap.error}`
          : 'no browser process group found after open');
      }
      log(`chromium ${openRes.reply.version} cpus=${cpus.join(',')} categories=${useProfile ? 'profile' : 'default'} browserGroups=${JSON.stringify(snap.groups)}`);

      if (values['write-fixtures']) await mkdir(FIXTURES_DIR, { recursive: true });
      for (const cpu of cpus) {
        for (const scenario of SCENARIOS) {
          if (interruptedSignal) throw new Error(`interrupted by ${interruptedSignal}`);
          const res = await segment.call('scenario', { scenario, cpu }, scenarioTimeoutMs);
          if (interruptedSignal) throw new Error(`interrupted by ${interruptedSignal}`);
          if (!('reply' in res)) {
            segmentBroken = true;
            throw new Error(formatWorkerFailure(`scenario cpu=${cpu} ${scenario}`, res));
          }
          const recording = res.reply.recording;
          checkRawEventShapes(recording, scenario);
          if (values['write-fixtures'] && cpu === 1) {
            const outPath = join(FIXTURES_DIR, `${scenario}.json`);
            const serialized = JSON.stringify(recording);
            await writeFile(outPath, serialized);
            log(`wrote fixture ${outPath} (${recording.events.length} events, ${(serialized.length / 1024).toFixed(1)} KB)`);
          }
          let summary = `events=${recording.events.length} traceEndMs=${recording.meta.traceEndMs}`;
          if (analyze) {
            const { result, profileChunks } = checkAnalyzed(analyze, recording, scenario, cpu, useProfile);
            if (useProfile) summary += ` profileChunks=${profileChunks} cpu=${result.cpu}`;
            summary += ` done=${result.done} busy=${result.busy} longest=${result.longestTask} shift=${result.shift} req=${result.requests} kb=${result.kb}`;
          }
          passed += 1;
          log(`PASS cpu=${cpu} ${scenario.padEnd(10)} ${summary}`);
        }
      }
      if (interruptedSignal) throw new Error(`interrupted by ${interruptedSignal}`);
      closeSent = true;
      const closeRes = await segment.call('close', {}, closeTimeoutMs);
      if (interruptedSignal) {
        primaryError ??= new Error(`interrupted by ${interruptedSignal}`);
      } else if (!('reply' in closeRes)) {
        segmentBroken = true;
        cleanupError = new Error(formatWorkerFailure('close', closeRes));
      }
    } catch (error) {
      primaryError ??= error;
      if (!closeSent && !segmentBroken && !segment.ended && !interruptedSignal) {
        const closeRes = await segment.call('close', {}, closeTimeoutMs);
        if (interruptedSignal) {
          primaryError ??= new Error(`interrupted by ${interruptedSignal}`);
        } else if (!('reply' in closeRes)) {
          segmentBroken = true;
          cleanupError = new Error(formatWorkerFailure('close', closeRes));
        }
      }
    } finally {
      const k = await segment.end();
      if (k.verified) {
        log('kill verified');
      } else {
        const detail = k.error ? `; ${k.error}` : '';
        const msg = `teardown unverified: surviving PIDs [${k.survivingPids.join(', ')}]${detail}`;
        cleanupError = cleanupError ? new Error(`${cleanupError.message}; ${msg}`) : new Error(msg);
        logError(msg);
      }
    }

    const finalError = primaryError ?? cleanupError;
    if (finalError) {
      logError(`FAIL: ${primaryError ? primaryError.message : cleanupError.message}`);
      if (primaryError && cleanupError) {
        logError(`CLEANUP FAIL: ${cleanupError.message}`);
      }
      const exitCode = interruptExitCode ?? 1;
      process.exitCode = exitCode;
      return { exitCode, passed, total, error: finalError, cleanupError };
    }
    log(`OK (${passed}/${total} scenarios, kill verified)`);
    return { exitCode: 0, passed, total, error: null, cleanupError: null };
  } finally {
    // C11: Keep signal handlers registered until K and final output finish.
    for (const sig of handledSignals) {
      signalTarget.off?.(sig, onSignal);
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
