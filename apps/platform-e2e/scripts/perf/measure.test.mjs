// Unit tests for awaitStop soft deadlines, OriginLedger/finish() through main (fake worker),
// report formatting, C6/C7/C8, C9, and F10/F12 (#4443, design §7).
// Run: node --test apps/platform-e2e/scripts/perf/*.test.mjs
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { analyze } from './analyze.mjs';
import { finish, main, shouldRetry } from './measure.mjs';
import { OriginLedger } from './origin.mjs';
import { StopTimeout, TraceSession, awaitStop } from './record.mjs';
import { markdown, summarize } from './report.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ORIGIN = 'http://app.test';
const FOREIGN = 'http://other.test/beacon.png';
const FOREIGN_2 = 'http://cdn.other.test/font.woff2';

const discreteFixture = JSON.parse(readFileSync(join(here, 'fixtures', 'discrete.json'), 'utf8'));

/** Creates an in-memory fake IPC worker child for supervisor tests (no Playwright, no real fork). */
export function makeFakeWorker({ onCall, pid = 90001, browserPgid = 90002 } = {}) {
  const openCalls = [];
  const attemptCalls = [];
  const spawnWorker = () => {
    const child = new EventEmitter();
    child.pid = pid;
    child.connected = true;
    child.stderr = new EventEmitter();
    child.stderr.destroy = () => {};
    child.stdout = { destroy() {} };
    child.stdin = { destroy() {} };
    child.unref = () => {};
    child.disconnect = () => { child.connected = false; };
    child.send = message => {
      if (message.op === 'open') openCalls.push(message.args);
      if (message.op === 'attempt') attemptCalls.push(message.args);
      queueMicrotask(async () => {
        try {
          const response = onCall ? await onCall(message, child) : { ok: true, value: {} };
          if (response === undefined) return; // caller deliberately omits or delays reply
          child.emit('message', { id: message.id, ...response });
        } catch (error) {
          child.emit('message', {
            id: message.id,
            ok: false,
            error: { name: error?.name ?? 'Error', message: String(error?.message ?? error) },
          });
        }
      });
      return true;
    };
    return child;
  };
  const psFn = () => [
    { pid: process.pid, ppid: 1, pgid: process.pid },
    { pid, ppid: process.pid, pgid: pid },
    { pid: browserPgid, ppid: pid, pgid: browserPgid },
  ];
  const alive = new Set([pid, browserPgid]);
  let lastChild = null;
  const origSpawn = spawnWorker;
  const wrappedSpawn = () => {
    lastChild = origSpawn();
    return lastChild;
  };
  const killFn = target => {
    const wasWorkerAlive = alive.has(pid);
    if (target < 0) {
      const pgid = -target;
      if (pgid === pid) alive.delete(pid);
      if (pgid === browserPgid) alive.delete(browserPgid);
    } else {
      alive.delete(target);
    }
    if (wasWorkerAlive && !alive.has(pid) && lastChild) {
      queueMicrotask(() => lastChild.emit('exit', null, 'SIGKILL'));
    }
  };
  const aliveFn = targetPid => alive.has(targetPid);
  return { spawnWorker: wrappedSpawn, psFn, killFn, aliveFn, openCalls, attemptCalls };
}

const runMainWithFakeWorker = async ({ actions, onAttempt, onClose, onOpen, siteArg = `a=${ORIGIN}`, extraArgs = [], writeFileFn: customWriteFile }) => {
  const files = new Map();
  const prevExitCode = process.exitCode;
  process.exitCode = undefined;
  let closed = false;
  const fake = makeFakeWorker({
    onCall: async (msg, child) => {
      if (msg.op === 'open') {
        if (onOpen) return onOpen(msg.args, child);
        return { ok: true, value: { sites: [{ name: 'a', target: ORIGIN, url: ORIGIN }] } };
      }
      if (msg.op === 'attempt') {
        return onAttempt(msg.args, child);
      }
      if (msg.op === 'close') {
        closed = true;
        child.emit('exit', 0, null);
        if (onClose) return onClose(msg.args, child);
        return { ok: true, value: { entries: [], error: null } };
      }
      return { ok: false, error: { message: `unexpected op: ${msg.op}` } };
    },
  });
  // Emit exit after reply for clean close so both reply and K complete.
  const origSpawn = fake.spawnWorker;
  const spawnWorker = () => {
    const child = origSpawn();
    const origSend = child.send;
    child.send = msg => {
      if (msg.op === 'close') {
        queueMicrotask(async () => {
          closed = true;
          const res = onClose ? await onClose(msg.args, child) : { ok: true, value: { entries: [], error: null } };
          child.emit('message', { id: msg.id, ...res });
          child.emit('exit', 0, null);
        });
        return true;
      }
      return origSend(msg);
    };
    return child;
  };
  try {
    const result = await main(
      ['--site', siteArg, '--rounds', '1', '--repeat', '1', '--out', '/virtual-out', ...extraArgs],
      {
        actions,
        spawnWorker,
        psFn: fake.psFn,
        killFn: fake.killFn,
        aliveFn: fake.aliveFn,
        writeFileFn: customWriteFile ?? (async (path, content) => { files.set(path, content); }),
        mkdirFn: async () => {},
        log: () => {},
        logError: () => {},
      },
    );
    const json = files.has('/virtual-out/results.json') ? JSON.parse(files.get('/virtual-out/results.json')) : null;
    const md = files.get('/virtual-out/results.md') ?? '';
    const exitCode = process.exitCode ?? result.exitCode;
    return { result, json, md, files, exitCode, browserClosed: closed, openCalls: fake.openCalls, attemptCalls: fake.attemptCalls };
  } finally {
    process.exitCode = prevExitCode;
  }
};

// --- awaitStop soft between-poll deadline (hard hung-read deadline is tested in lifecycle.test.mjs F1) ---

test('awaitStop throws StopTimeout with phase and lastStatus when never ready', async () => {
  const neverReadyPage = {
    evaluate: async () => ({
      status: { t0: 100, first: 150, done: null, lastChange: 150, closed: null },
      now: 200,
    }),
  };
  await assert.rejects(
    () => awaitStop(neverReadyPage, { kind: 'discrete', done: { role: 'dialog' } }, Date.now() + 40, { timeoutMs: 40, pollMs: 10 }),
    err => err instanceof StopTimeout && err.phase === 'waiting-done' && err.lastStatus?.first === 150,
  );
});

test('awaitStop resolves only after quiet margin past later of done and lastChange', async () => {
  let step = 0;
  const responses = [
    { status: { t0: 100, first: 120, done: 150, lastChange: 150, closed: null }, now: 200 },
    { status: { t0: 100, first: 120, done: 150, lastChange: 250, closed: null }, now: 500 }, // 250 ms < 380 ms
    { status: { t0: 100, first: 120, done: 150, lastChange: 250, closed: null }, now: 640 }, // 390 ms >= 380 ms
  ];
  const page = { evaluate: async () => responses[Math.min(step++, responses.length - 1)] };
  const status = await awaitStop(page, { kind: 'discrete', done: { role: 'dialog' } }, Date.now() + 500, { timeoutMs: 500, pollMs: 5 });
  assert.equal(step, 3);
  assert.equal(status.lastChange, 250);
});

test('awaitStop rejects a ready observation that resolves past the deadline', async () => {
  let clock = 0;
  const page = {
    evaluate: async () => {
      clock = 101;
      return { status: { t0: 0, first: 10, done: 20, lastChange: 20, closed: null }, now: 500 };
    },
  };
  await assert.rejects(
    () => awaitStop(page, { kind: 'discrete', done: { role: 'dialog' } }, 100, { timeoutMs: 100, pollMs: 5, nowFn: () => clock }),
    err => err instanceof StopTimeout,
  );
});

// --- F10: existing four ledger tests driven by fake worker replies, assertions unchanged ---

test('F10 / main + ledger: fresh-close foreign request fails attempt, blocks retry, and sets verdict/json/md/exitCode', async () => {
  const { result, json, md, exitCode, browserClosed } = await runMainWithFakeWorker({
    actions: [{ id: 'a.fresh', area: 'test', kind: 'discrete', fresh: true, done: { role: 'text' } }],
    onAttempt: async args => ({
      ok: true,
      value: {
        contextId: 'ctx-fresh',
        entries: [
          { site: 'a', contextId: 'ctx-fresh', url: `${ORIGIN}/`, baseURL: ORIGIN, attempt: args.attemptId },
          { site: 'a', contextId: 'ctx-fresh', url: FOREIGN, baseURL: ORIGIN, attempt: args.attemptId },
        ],
        outcome: { ok: false, reason: 'locator.waitFor: Timeout', absentBefore: true, errors: [], screenshot: null, pageText: '' },
      },
    }),
  });
  assert.equal(browserClosed, true);
  assert.equal(result.origin.ok, false);
  assert.deepEqual(result.origin.foreign, [FOREIGN]);
  assert.deepEqual(result.origin.residual, []);
  assert.deepEqual(json.origin, result.origin);
  assert.match(md, /Origin verdict: \*\*FAILED\*\*/);
  assert.equal(exitCode, 1);
  assert.equal(json.records.length, 1); // NOT retried
  assert.equal(json.records[0].status, 'failed');
  assert.equal(shouldRetry(json.records[0]), false);
});

test('F10 / main + ledger: warm teardown foreign request is residual in verdict, json, md, and exitCode', async () => {
  const action = { id: 'a.ok', area: 'test', kind: 'discrete', done: { role: 'text' } };
  const metrics = analyze(discreteFixture, action);
  const { result, json, md, exitCode } = await runMainWithFakeWorker({
    actions: [action],
    onAttempt: async args => ({
      ok: true,
      value: {
        contextId: 'c1',
        entries: [{ site: 'a', contextId: 'c1', url: `${ORIGIN}/`, baseURL: ORIGIN, attempt: args.attemptId }],
        outcome: { ok: true, metrics, absentBefore: true, errors: [], screenshot: null, pageText: null, meta: { traceEndMs: 1, eventCount: 1 } },
      },
    }),
    onClose: async () => ({
      ok: true,
      value: {
        entries: [{ site: 'a', contextId: 'c2', url: FOREIGN_2, baseURL: ORIGIN, attempt: null }],
        error: null,
      },
    }),
  });
  assert.equal(result.origin.ok, false);
  assert.deepEqual(result.origin.foreign, [FOREIGN_2]);
  assert.deepEqual(result.origin.residual, [FOREIGN_2]);
  assert.deepEqual(json.origin, result.origin);
  assert.match(md, /residual:/);
  assert.equal(exitCode, 1);
});

test('F10 / main + ledger: warm in-action foreign request is claimed once and never duplicated as residual', async () => {
  const action = { id: 'a.warm', area: 'test', kind: 'discrete', done: { role: 'text' } };
  const metrics = analyze(discreteFixture, action);
  const { result, json, exitCode } = await runMainWithFakeWorker({
    actions: [action],
    onAttempt: async args => ({
      ok: true,
      value: {
        contextId: 'c1',
        entries: [{ site: 'a', contextId: 'c1', url: FOREIGN, baseURL: ORIGIN, attempt: args.attemptId }],
        outcome: { ok: true, metrics, absentBefore: true, errors: [], screenshot: null, pageText: null, meta: { traceEndMs: 1, eventCount: 1 } },
      },
    }),
  });
  assert.equal(result.origin.ok, false);
  assert.deepEqual(result.origin.foreign, [FOREIGN]);
  assert.deepEqual(result.origin.residual, []);
  assert.equal(json.records[0].status, 'failed');
  assert.equal(exitCode, 1);
});

test('F10 / main + ledger: locator retry keeps the first attempt as superseded in results.json', async () => {
  const action = { id: 'a.retry', area: 'test', kind: 'discrete', done: { role: 'text' } };
  const metrics = analyze(discreteFixture, action);
  let calls = 0;
  const { result, json, exitCode } = await runMainWithFakeWorker({
    actions: [action],
    onAttempt: async args => {
      calls += 1;
      const entries = [{ site: 'a', contextId: 'c1', url: `${ORIGIN}/`, baseURL: ORIGIN, attempt: args.attemptId }];
      if (calls === 1) {
        return {
          ok: true,
          value: {
            contextId: 'c1',
            entries,
            outcome: { ok: false, reason: 'locator.waitFor: Timeout 12000ms exceeded.', absentBefore: true, errors: [], screenshot: null, pageText: '' },
          },
        };
      }
      return {
        ok: true,
        value: {
          contextId: 'c1',
          entries,
          outcome: { ok: true, metrics, absentBefore: true, errors: [], screenshot: null, pageText: null, meta: { traceEndMs: 1, eventCount: 1 } },
        },
      };
    },
  });
  assert.equal(calls, 2);
  assert.equal(exitCode, 0);
  assert.equal(result.origin.ok, true);
  assert.equal(json.records.length, 2);
  assert.equal(json.records[0].superseded, true);
  assert.equal(json.records[0].status, 'failed');
  assert.equal(json.records[1].retried, true);
  assert.equal(json.records[1].status, 'ok');
  assert.equal(json.summary[0].runs, 1);
  assert.equal(json.summary[0].failed, 0);
  assert.equal(json.summary[0].retried, 1);
});

test('OriginLedger assigns at most one claimant per entry', () => {
  const ledger = new OriginLedger();
  const ctx = {};
  ledger.record('a', ctx, FOREIGN, ORIGIN);
  const c1 = ledger.claim('a', ctx, 0, 'attempt-1');
  const c2 = ledger.claim('a', ctx, 0, 'attempt-2');
  assert.deepEqual(c1, { ok: false, foreign: [FOREIGN] });
  assert.deepEqual(c2, { ok: true, foreign: [] });
  assert.deepEqual(ledger.verdict().residual, []);
});

// --- Acceptance #7: report labels diagnostics with ≈ and picks primary metric per kind ---

test('report labels diagnostics with ≈ and uses busy as primary metric for window actions', () => {
  const records = [
    { site: 'a', id: 'w', area: 'shell', role: 'admin', kind: 'window', repeat: 1, round: 1, status: 'ok', done: 800, busy: 42.5, longestTask: 18, shift: 0, shiftNoRecentInput: 0, mockWait: 10, doneNet: 790, kb: 4, requests: 1, download: 5, meta: { loadavg: [1.2] } },
    { site: 'a', id: 'c', area: 'analysis', role: 'admin', kind: 'continuous', repeat: 1, round: 1, status: 'ok', done: 500, frameP95: 33.2, busy: 99, longestTask: 20, shift: 0, shiftNoRecentInput: 0, mockWait: 0, doneNet: 500, kb: 0, requests: 0, download: 0, meta: { loadavg: [1.2] } },
  ];
  const summary = summarize(records, { repeat: 1 });
  assert.equal(summary.find(r => r.id === 'w').median, 42.5);
  assert.equal(summary.find(r => r.id === 'c').median, 33.2);

  const md = markdown(summary, records, { rounds: 1, repeat: 1, cpu: 6, sites: [{ name: 'a', target: ORIGIN }], origin: { ok: true, foreign: [], residual: [], gaps: [] } });
  assert.match(md, /mock ≈/);
  assert.match(md, /net ≈/);
  assert.match(md, /kb \/ req ≈/);
  assert.match(md, /dl ≈/);
  assert.match(md, /shift\(!ri\) ≈/);
  assert.match(md, /\(busy, fixed window\)/);
  assert.match(md, /\(p95 frame\)/);
  const decisionLine = md.split('\n').find(line => line.startsWith('- Decision-grade metrics'));
  assert.ok(decisionLine, 'missing decision-grade legend line');
  assert.doesNotMatch(decisionLine, /shift\(!ri\)/);
  const diagLine = md.split('\n').find(line => line.startsWith('- Diagnostics marked'));
  assert.ok(diagLine, 'missing diagnostics legend line');
  assert.match(diagLine, /shift\(!ri\) ≈/);
});

// --- C1 / F12: setup failures and empty benchmark ---

test('C1 / F12: empty benchmark (no matching actions) exits non-zero', async () => {
  const { result, exitCode, json } = await runMainWithFakeWorker({
    actions: [],
    onAttempt: async () => { throw new Error('should not be called'); },
  });
  assert.equal(json.records.length, 0);
  assert.equal(result.exitCode, 1);
  assert.equal(exitCode, 1);
});

test('C1 / F12: rejected final write attaches reportError without replacing the original open error', async () => {
  const prevExitCode = process.exitCode;
  process.exitCode = undefined;
  const writeErr = new Error('disk full during final write');
  const fake = makeFakeWorker({
    onCall: async msg => {
      if (msg.op === 'open') return { ok: false, error: { message: 'No built app: expected index.html' } };
      return { ok: true, value: { entries: [], error: null } };
    },
  });
  try {
    let caught = null;
    try {
      await main(
        ['--site', 'a=/nonexistent/dist-dir', '--rounds', '1', '--repeat', '1', '--out', '/virtual-out'],
        {
          actions: [{ id: 'a.ok', area: 'test', kind: 'discrete', done: { role: 'text' } }],
          spawnWorker: fake.spawnWorker,
          psFn: fake.psFn,
          killFn: fake.killFn,
          aliveFn: fake.aliveFn,
          writeFileFn: async () => { throw writeErr; },
          mkdirFn: async () => {},
          log: () => {},
          logError: () => {},
        },
      );
    } catch (err) {
      caught = err;
    }
    assert.ok(caught, 'main must reject');
    assert.match(String(caught.message ?? caught), /index\.html/);
    assert.equal(caught.reportError, writeErr);
    assert.equal(process.exitCode, 1);
  } finally {
    process.exitCode = prevExitCode;
  }
});

// --- C6 / C8: profile split labels approximate columns with ≈ without hand-shaped trace events ---

test('C6/C8: profiles.md labels sampled React, chart engine, and other script columns with ≈', async () => {
  const files = new Map();
  const stubbedRecord = {
    site: 'a',
    id: 'a.prof',
    area: 'test',
    role: 'admin',
    kind: 'discrete',
    round: 1,
    repeat: 1,
    status: 'ok',
    done: 120.4,
    busy: 41.2,
    longestTask: 25.0,
    download: 9.5,
    mockWait: 80,
    react: 12.3,
    chartEngine: 8.4,
    otherScript: 19.3,
    cpu: 40.0,
    top: [],
    meta: { loadavg: [1.0] },
  };
  const result = await finish({
    ledger: new OriginLedger(),
    records: [stubbedRecord],
    options: { cpu: 1, profile: true, out: '/virtual-out' },
    sites: [{ name: 'a', target: ORIGIN }],
    rounds: 1,
    repeat: 1,
    profileN: 1,
    writeFileFn: async (path, content) => { files.set(path, content); },
    mkdirFn: async () => {},
  });
  assert.equal(result.exitCode, 0);
  const profilesMd = files.get('/virtual-out/profiles.md');
  assert.ok(profilesMd, 'profiles.md must be written');
  assert.match(profilesMd, /React ≈/);
  assert.match(profilesMd, /chart engine ≈/);
  assert.match(profilesMd, /other script ≈/);
  assert.match(profilesMd, /\| 12\.3 \| 8\.4 \| 19\.3 \|/);
});

// --- C9: CLI entry test for --profile forwarding + worker-side Tracing.start category check ---

test('C9: --profile 1 forwards options.profile=true to worker and writes profiles.md and profile JSON', async () => {
  const action = { id: 'a.prof', area: 'test', kind: 'discrete', done: { role: 'text' } };
  const metrics = analyze(discreteFixture, action);
  const { result, files, openCalls, exitCode } = await runMainWithFakeWorker({
    actions: [action],
    extraArgs: ['--profile', '1'],
    onAttempt: async args => ({
      ok: true,
      value: {
        contextId: 'c1',
        entries: [{ site: 'a', contextId: 'c1', url: `${ORIGIN}/`, baseURL: ORIGIN, attempt: args.attemptId }],
        outcome: { ok: true, metrics, absentBefore: true, errors: [], screenshot: null, pageText: null, meta: { traceEndMs: 1, eventCount: 1 } },
      },
    }),
  });
  assert.equal(exitCode, 0);
  assert.equal(result.origin.ok, true);
  assert.equal(openCalls.length, 1);
  assert.equal(openCalls[0].options.profile, true);
  const profilesMd = files.get('/virtual-out/profiles.md');
  assert.ok(profilesMd, 'profiles.md must be written when --profile 1');
  assert.match(profilesMd, /a\/a\.prof/);
  assert.ok(files.has('/virtual-out/profiles/a--a.prof.json'), 'profiles/a--a.prof.json must exist');
});

test('C9 control: --profile 0 forwards options.profile=false and writes neither profile artifact', async () => {
  const action = { id: 'a.prof', area: 'test', kind: 'discrete', done: { role: 'text' } };
  const metrics = analyze(discreteFixture, action);
  const { files, openCalls, exitCode } = await runMainWithFakeWorker({
    actions: [action],
    extraArgs: ['--profile', '0'],
    onAttempt: async args => ({
      ok: true,
      value: {
        contextId: 'c1',
        entries: [{ site: 'a', contextId: 'c1', url: `${ORIGIN}/`, baseURL: ORIGIN, attempt: args.attemptId }],
        outcome: { ok: true, metrics, absentBefore: true, errors: [], screenshot: null, pageText: null, meta: { traceEndMs: 1, eventCount: 1 } },
      },
    }),
  });
  assert.equal(exitCode, 0);
  assert.equal(openCalls[0].options.profile, false);
  assert.equal(files.has('/virtual-out/profiles.md'), false);
  assert.equal(files.has('/virtual-out/profiles/a--a.prof.json'), false);
});

test('C9 worker: TraceSession.startTrace includes disabled-by-default-v8.cpu_profiler only when profile is true', async () => {
  const seen = [];
  const makeCdp = () => ({
    on() {},
    once() {},
    async send(method, params) {
      if (method === 'Tracing.start') seen.push(params.categories);
    },
  });
  const sOff = new TraceSession({}, makeCdp(), { cpu: 1, profile: false });
  await sOff.startTrace();
  const sOn = new TraceSession({}, makeCdp(), { cpu: 1, profile: true });
  await sOn.startTrace();
  assert.equal(seen[0].includes('disabled-by-default-v8.cpu_profiler'), false);
  assert.equal(seen[1].includes('disabled-by-default-v8.cpu_profiler'), true);
});

// --- C7: successful action rows carry only analyzer values; host/recorder metadata live in meta ---

test('C7: successful action rows keep host load and recorder metadata inside meta', async () => {
  const action = { id: 'a.clean', area: 'test', kind: 'discrete', done: { role: 'text' } };
  const metrics = analyze(discreteFixture, action);
  const { json } = await runMainWithFakeWorker({
    actions: [action],
    onAttempt: async args => ({
      ok: true,
      value: {
        contextId: 'c1',
        entries: [{ site: 'a', contextId: 'c1', url: `${ORIGIN}/`, baseURL: ORIGIN, attempt: args.attemptId }],
        outcome: { ok: true, metrics, absentBefore: true, errors: [], screenshot: null, pageText: null, meta: { traceEndMs: 12.3, eventCount: 456 } },
      },
    }),
  });
  const row = json.records[0];
  assert.equal(row.status, 'ok');
  for (const forbidden of ['loadavg', 'loadEnd', 'traceEndMs', 'eventCount']) {
    assert.equal(forbidden in row, false, `unexpected top-level field: ${forbidden}`);
  }
  assert.equal(row.meta?.traceEndMs, 12.3);
  assert.equal(row.meta?.eventCount, 456);
  assert.equal(row.meta?.segment, 1);
  assert.ok(Array.isArray(row.meta?.loadavg));
  assert.ok(Array.isArray(row.meta?.loadEnd));
});

// --- Build kind, line and server time of a run (#4443) ---

/** A dist directory per build kind; a non-mock build also writes the menu declaration snapshot. */
function withDists(run) {
  const root = mkdtempSync(join(tmpdir(), 'perf-builds-'));
  for (const kind of ['mock', 'production']) {
    mkdirSync(join(root, kind));
    writeFileSync(join(root, kind, 'index.html'), '');
  }
  writeFileSync(join(root, 'production', 'menu-declarations.snapshot.json'), JSON.stringify({ menus: [{ permission: 'platform:view' }] }));
  return Promise.resolve(run({ mock: join(root, 'mock'), production: join(root, 'production') }))
    .finally(() => rmSync(root, { recursive: true, force: true }));
}

const OPEN = { id: 'open.x.first', area: 'opening', nav: true, fresh: true, start: '/x' };
const CLICK = { id: 'shell.x', area: 'shell', kind: 'discrete', done: { role: 'dialog' } };
const failedAttempt = async () => ({ ok: true, value: { contextId: null, entries: [], outcome: { ok: false, reason: 'stub' } } });
const BROWSER = '161.0.8000.1';
const openEcho = async args => ({ ok: true, value: { browser: BROWSER, sites: args.sites.map(site => ({ name: site.name, target: site.target, url: ORIGIN })) } });
const runSites = (siteArg, { actions = [OPEN], extraArgs = [] } = {}) =>
  runMainWithFakeWorker({ actions, siteArg, extraArgs, onOpen: openEcho, onAttempt: failedAttempt });

test('build kind: an action other than a first or repeat open is refused on a production site before any worker starts', async () => {
  await withDists(async ({ production, mock }) => {
    let opened = 0;
    await assert.rejects(
      () => runMainWithFakeWorker({ actions: [OPEN, CLICK], siteArg: `p=${production}`, onOpen: async args => { opened += 1; return openEcho(args); }, onAttempt: failedAttempt }),
      /production site p.*shell\.x/,
    );
    assert.equal(opened, 0);
    assert.equal((await runSites(`m=${mock}`, { actions: [OPEN, CLICK] })).json.records.length, 2);
    assert.equal((await runSites(`p=${production}`)).openCalls[0].sites[0].build, 'production');
  });
});

for (const [stated, actual] of [['production', 'mock'], ['mock', 'production']]) {
  test(`build kind: a ${actual} dist stated as ${stated} is refused`, async () => {
    await withDists(async dists => {
      await assert.rejects(() => runSites(`s=${dists[actual]}`, { extraArgs: ['--build', `s=${stated}`] }), new RegExp(`site s is a ${actual} build, stated as ${stated}`));
      const right = await runSites(`s=${dists[actual]}`, { extraArgs: ['--build', `s=${actual}`] });
      assert.equal(right.openCalls[0].sites[0].build, actual);
    });
  });
}

for (const [name, extraArgs, expected] of [
  ['an unknown line', ['--net', '4g'], /--net 4g.*10mbit, lan, none/],
  ['a negative server time', ['--server-ms=-1'], /--server-ms -1/],
  ['a server time that is not a number', ['--server-ms', 'fast'], /--server-ms fast/],
  ['an empty server time', ['--server-ms', ''], /--server-ms : /],
  ['a server time with a fraction', ['--server-ms', '1.5'], /--server-ms 1\.5/],
  ['a server time over a minute', ['--server-ms', '60001'], /--server-ms 60001/],
  ['a CPU rate below 1', ['--cpu', '0.5'], /--cpu 0\.5/],
  ['a CPU rate that is not finite', ['--cpu', 'Infinity'], /--cpu Infinity/],
  ['a CPU rate that is not a number', ['--cpu', 'slow'], /--cpu slow/],
  ['a site name used twice', ['--site', 'a=http://other.test'], /--site a=http:\/\/other\.test: .*already/],
  ['an unknown build kind', ['--build', 'a=real'], /--build a=real/],
  ['a build statement for no site', ['--build', 'zz=mock'], /--build zz=mock/],
  ['a served origin stated as production', ['--build', 'a=production'], /dist directory/],
]) {
  test(`run conditions: ${name} is refused`, async () => {
    await assert.rejects(() => runSites(`a=${ORIGIN}`, { extraArgs }), expected);
  });
}

test('run conditions: results.json and the results.md header state browser, build, lines, server time, CPU rate and tool share', async () => {
  await withDists(async ({ production }) => {
    const { json, md, openCalls } = await runSites(`p=${production}`, { extraArgs: ['--net', 'lan', '--server-ms', '30', '--cpu', '1'] });
    assert.equal(openCalls[0].options.net, 'lan');
    assert.equal(openCalls[0].options.serverMs, 30);
    assert.deepEqual(json.conditions, {
      browser: BROWSER,
      builds: { p: 'production' },
      firstVisitLine: { name: 'lan', latencyMs: 5, bitsPerSecond: 100_000_000 },
      repeatOpenLine: { name: 'none' },
      serverMs: 30,
      cpu: 1,
      toolShare: { firstOpen: 'excluded', repeatOpen: 'excluded', inAppOpen: 'included', otherAction: 'included' },
    });
    const header = md.slice(0, md.indexOf('## Ranked table'));
    assert.match(header, /p = .*\(production build\)/);
    assert.match(header, /Chromium 161\.0\.8000\.1, 1440×900/);
    assert.match(header, /CPU 1×/);
    assert.match(header, /First visits: `lan` \(5 ms latency, 100 Mbit\/s\)/);
    assert.match(header, /Repeat opens: no limit/);
    assert.match(header, /Server time: 30 ms/);
    assert.match(header, /DevTools `Runtime` share: excluded from first and repeat opens; included in in-app opens and every other action/);
    assert.match(header, /not comparable/);
  });
});
