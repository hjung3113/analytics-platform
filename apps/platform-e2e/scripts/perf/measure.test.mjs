// Unit tests for awaitStop deadlines, OriginLedger/finish() through main, and report formatting (#4443).
// Run: node --test apps/platform-e2e/scripts/perf/*.test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { actions as shippedActions } from './actions.mjs';
import { finish, main, shouldRetry } from './measure.mjs';
import { OriginLedger } from './origin.mjs';
import { Site, StopTimeout, TraceSession, awaitStop, recordAction } from './record.mjs';
import { markdown, summarize } from './report.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ORIGIN = 'http://app.test';
const FOREIGN = 'http://other.test/beacon.png';
const FOREIGN_2 = 'http://cdn.other.test/font.woff2';

const discreteFixture = JSON.parse(readFileSync(join(here, 'fixtures', 'discrete.json'), 'utf8'));

// --- Acceptance #3: awaitStop deadline covers the read itself ---

test('awaitStop throws StopTimeout when a single read hangs past the remaining deadline', async () => {
  const hungPage = {
    evaluate: () => new Promise(() => {}), // never resolves
  };
  const start = Date.now();
  await assert.rejects(
    () => awaitStop(hungPage, { kind: 'discrete', done: { role: 'dialog' } }, start + 30, { timeoutMs: 30, pollMs: 5 }),
    err => err instanceof StopTimeout && err.phase === 'waiting-t0',
  );
  assert.ok(Date.now() - start < 500, 'deadline must interrupt hung read promptly');
});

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

// --- Acceptance #6: OriginLedger + finish() through main with a fake browser ---

const runMainWithFake = async ({ actions, runRecord, onSiteClose }) => {
  const files = new Map();
  const prevExitCode = process.exitCode;
  process.exitCode = undefined;
  const fakeBrowser = { closed: false, async close() { this.closed = true; } };
  const createSite = (site, browser, options, ledger) => ({
    name: site.name,
    target: site.target,
    url: ORIGIN,
    options,
    ledger,
    reactRegion: null,
    async open() {},
    async close() { if (onSiteClose) await onSiteClose(this, ledger); },
  });
  try {
    const result = await main(
      ['--site', `a=${ORIGIN}`, '--rounds', '1', '--repeat', '1', '--out', '/virtual-out'],
      {
        launch: async () => fakeBrowser,
        actions,
        runRecord,
        createSite,
        writeFileFn: async (path, content) => { files.set(path, content); },
        mkdirFn: async () => {},
        fetchReactRegion: async () => new Map(),
        log: () => {},
        logError: () => {},
      },
    );
    const json = JSON.parse(files.get('/virtual-out/results.json'));
    const md = files.get('/virtual-out/results.md');
    const exitCode = process.exitCode ?? result.exitCode;
    return { result, json, md, exitCode, browserClosed: fakeBrowser.closed };
  } finally {
    process.exitCode = prevExitCode;
  }
};

test('main + ledger: fresh-close foreign request fails attempt, blocks retry, and sets verdict/json/md/exitCode', async () => {
  const ctx = {};
  const { result, json, md, exitCode, browserClosed } = await runMainWithFake({
    actions: [{ id: 'a.fresh', area: 'test', kind: 'discrete', fresh: true, done: { role: 'text' } }],
    runRecord: async (site, _action, { ledger, attemptId }) => {
      const from = ledger.cursor();
      ledger.record(site.name, ctx, `${ORIGIN}/`, ORIGIN);
      // Fresh teardown request recorded before claim().
      ledger.record(site.name, ctx, FOREIGN, ORIGIN);
      const origin = ledger.claim(site.name, ctx, from, attemptId);
      return { recording: null, absentBefore: true, origin, error: new Error('locator.waitFor: Timeout'), errors: [], screenshot: null, pageText: '' };
    },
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

test('main + ledger: warm teardown foreign request is residual in verdict, json, md, and exitCode', async () => {
  const ctx1 = { name: 'c1' };
  const ctx2 = { name: 'c2' };
  const { result, json, md, exitCode } = await runMainWithFake({
    actions: [{ id: 'a.ok', area: 'test', kind: 'discrete', done: { role: 'text' } }],
    runRecord: async (site, _action, { ledger, attemptId }) => {
      const from = ledger.cursor();
      ledger.record(site.name, ctx1, `${ORIGIN}/`, ORIGIN);
      const origin = ledger.claim(site.name, ctx1, from, attemptId);
      return { recording: discreteFixture, absentBefore: true, origin, error: null, errors: [], screenshot: null, pageText: null };
    },
    onSiteClose: async (site, ledger) => {
      // Second warm context emits foreign request while first context closes.
      ledger.record(site.name, ctx2, FOREIGN_2, ORIGIN);
    },
  });
  assert.equal(result.origin.ok, false);
  assert.deepEqual(result.origin.foreign, [FOREIGN_2]);
  assert.deepEqual(result.origin.residual, [FOREIGN_2]);
  assert.deepEqual(json.origin, result.origin);
  assert.match(md, /residual:/);
  assert.equal(exitCode, 1);
});

test('main + ledger: warm in-action foreign request is claimed once and never duplicated as residual', async () => {
  const ctx = {};
  const { result, json, exitCode } = await runMainWithFake({
    actions: [{ id: 'a.warm', area: 'test', kind: 'discrete', done: { role: 'text' } }],
    runRecord: async (site, _action, { ledger, attemptId }) => {
      const from = ledger.cursor();
      ledger.record(site.name, ctx, FOREIGN, ORIGIN);
      const origin = ledger.claim(site.name, ctx, from, attemptId);
      return { recording: discreteFixture, absentBefore: true, origin, error: null, errors: [], screenshot: null, pageText: null };
    },
  });
  assert.equal(result.origin.ok, false);
  assert.deepEqual(result.origin.foreign, [FOREIGN]);
  assert.deepEqual(result.origin.residual, []);
  assert.equal(json.records[0].status, 'failed');
  assert.equal(exitCode, 1);
});

test('main + ledger: locator retry keeps the first attempt as superseded in results.json', async () => {
  const ctx = {};
  let calls = 0;
  const { result, json, exitCode } = await runMainWithFake({
    actions: [{ id: 'a.retry', area: 'test', kind: 'discrete', done: { role: 'text' } }],
    runRecord: async (site, _action, { ledger, attemptId }) => {
      calls += 1;
      const from = ledger.cursor();
      ledger.record(site.name, ctx, `${ORIGIN}/`, ORIGIN);
      const origin = ledger.claim(site.name, ctx, from, attemptId);
      if (calls === 1) {
        return { recording: null, absentBefore: true, origin, error: new Error('locator.waitFor: Timeout 12000ms exceeded.'), errors: [], screenshot: null, pageText: '' };
      }
      return { recording: discreteFixture, absentBefore: true, origin, error: null, errors: [], screenshot: null, pageText: null };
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

  const md = markdown(summary, records, { rounds: 1, repeat: 1, cpu: 6, sites: [{ name: 'a', target: ORIGIN }], origin: { ok: true, foreign: [], residual: [] } });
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

// --- C1: setup, recording or analysis exception fails invocation; empty benchmark never exits 0 ---

test('C1: missing build directory error propagates through main(), records error, and exits non-zero', async () => {
  const files = new Map();
  const prevExitCode = process.exitCode;
  process.exitCode = undefined;
  const fakeBrowser = { closed: false, async close() { this.closed = true; } };
  try {
    await assert.rejects(
      () => main(
        ['--site', 'a=/nonexistent/dist-dir-for-c1-test', '--rounds', '1', '--repeat', '1', '--out', '/virtual-out'],
        {
          launch: async () => fakeBrowser,
          actions: [{ id: 'a.ok', area: 'test', kind: 'discrete', done: { role: 'text' } }],
          createSite: (site, browser, options, ledger) => new Site(site, browser, options, ledger),
          writeFileFn: async (path, content) => { files.set(path, content); },
          mkdirFn: async () => {},
          log: () => {},
          logError: () => {},
        },
      ),
      /index\.html/,
    );
    assert.equal(fakeBrowser.closed, true);
    assert.equal(process.exitCode, 1);
    const json = JSON.parse(files.get('/virtual-out/results.json'));
    const md = files.get('/virtual-out/results.md');
    assert.equal(json.records.length, 0);
    assert.match(String(json.error ?? ''), /index\.html/);
    assert.match(md, /Invocation status: \*\*FAILED\*\*/);
  } finally {
    process.exitCode = prevExitCode;
  }
});

test('C1: exception after one successful attempt propagates, preserves partial results, and exits non-zero', async () => {
  const files = new Map();
  const prevExitCode = process.exitCode;
  process.exitCode = undefined;
  const fakeBrowser = { closed: false, async close() { this.closed = true; } };
  const ctx = {};
  let calls = 0;
  try {
    await assert.rejects(
      () => main(
        ['--site', `a=${ORIGIN}`, '--rounds', '1', '--repeat', '1', '--out', '/virtual-out'],
        {
          launch: async () => fakeBrowser,
          actions: [
            { id: 'a.first', area: 'test', kind: 'discrete', done: { role: 'text' } },
            { id: 'a.boom', area: 'test', kind: 'discrete', done: { role: 'text' } },
          ],
          runRecord: async (site, _action, { ledger, attemptId }) => {
            calls += 1;
            if (calls === 2) throw new Error('recorder exploded mid-run');
            const from = ledger.cursor();
            ledger.record(site.name, ctx, `${ORIGIN}/`, ORIGIN);
            const origin = ledger.claim(site.name, ctx, from, attemptId);
            return { recording: discreteFixture, absentBefore: true, origin, error: null, errors: [], screenshot: null, pageText: null };
          },
          createSite: (site, browser, options, ledger) => ({
            name: site.name,
            target: site.target,
            url: ORIGIN,
            options,
            ledger,
            reactRegion: null,
            async open() {},
            async close() {},
          }),
          writeFileFn: async (path, content) => { files.set(path, content); },
          mkdirFn: async () => {},
          log: () => {},
          logError: () => {},
        },
      ),
      /recorder exploded mid-run/,
    );
    assert.equal(fakeBrowser.closed, true);
    assert.equal(process.exitCode, 1);
    const json = JSON.parse(files.get('/virtual-out/results.json'));
    assert.equal(json.records.length, 1);
    assert.equal(json.records[0].status, 'ok');
    assert.match(String(json.error ?? ''), /recorder exploded mid-run/);
  } finally {
    process.exitCode = prevExitCode;
  }
});

test('C1: empty benchmark (no matching actions) exits non-zero', async () => {
  const { result, exitCode, json } = await runMainWithFake({
    actions: [],
    runRecord: async () => { throw new Error('should not be called'); },
  });
  assert.equal(json.records.length, 0);
  assert.equal(result.exitCode, 1);
  assert.equal(exitCode, 1);
});

test('C1: browser launch failure still writes results.json and results.md and exits non-zero', async () => {
  const files = new Map();
  const prevExitCode = process.exitCode;
  process.exitCode = undefined;
  try {
    await assert.rejects(
      () => main(
        ['--site', `a=${ORIGIN}`, '--rounds', '1', '--repeat', '1', '--out', '/virtual-out'],
        {
          launch: async () => { throw new Error('chromium binary missing'); },
          actions: [{ id: 'a.ok', area: 'test', kind: 'discrete', done: { role: 'text' } }],
          writeFileFn: async (path, content) => { files.set(path, content); },
          mkdirFn: async () => {},
          log: () => {},
          logError: () => {},
        },
      ),
      /chromium binary missing/,
    );
    assert.equal(process.exitCode, 1);
    assert.ok(files.has('/virtual-out/results.json'), 'results.json must be written on launch failure');
    assert.ok(files.has('/virtual-out/results.md'), 'results.md must be written on launch failure');
    const json = JSON.parse(files.get('/virtual-out/results.json'));
    const md = files.get('/virtual-out/results.md');
    assert.equal(json.records.length, 0);
    assert.match(String(json.error ?? ''), /chromium binary missing/);
    assert.match(md, /Invocation status: \*\*FAILED\*\*/);
    assert.match(md, /chromium binary missing/);
  } finally {
    process.exitCode = prevExitCode;
  }
});

test('C1: rejected final write attaches reportError without replacing the original invocation error', async () => {
  const prevExitCode = process.exitCode;
  process.exitCode = undefined;
  const fakeBrowser = { closed: false, async close() { this.closed = true; } };
  const writeErr = new Error('disk full during final write');
  try {
    let caught = null;
    try {
      await main(
        ['--site', 'a=/nonexistent/dist-dir-for-c1-write-fail', '--rounds', '1', '--repeat', '1', '--out', '/virtual-out'],
        {
          launch: async () => fakeBrowser,
          actions: [{ id: 'a.ok', area: 'test', kind: 'discrete', done: { role: 'text' } }],
          createSite: (site, browser, options, ledger) => new Site(site, browser, options, ledger),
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
    assert.equal(fakeBrowser.closed, true);
    assert.equal(process.exitCode, 1);
  } finally {
    process.exitCode = prevExitCode;
  }
});

// --- C2: deadlines cover late readiness, failure diagnostics, and Tracing.end ---

test('C2: awaitStop rejects a ready observation that resolves past the deadline', async () => {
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

const withTestGuard = (promise, ms, label) => new Promise((resolvePromise, rejectPromise) => {
  const timer = setTimeout(() => rejectPromise(new Error(`RED_HANG: ${label} exceeded ${ms} ms`)), ms);
  promise.then(
    value => { clearTimeout(timer); resolvePromise(value); },
    error => { clearTimeout(timer); rejectPromise(error); },
  );
});

const makeRealWaitPage = (overrides = {}) => ({
  on() {},
  off() {},
  url: () => ORIGIN,
  async goto() {},
  async route() {},
  async unroute() {},
  getByRole: () => ({ getByRole: () => ({ first: () => ({ async waitFor() {} }) }) }),
  waitForTimeout: ms => new Promise(done => setTimeout(done, ms)),
  async screenshot() { return new Promise(() => {}); },
  evaluate: async () => true,
  ...overrides,
});

test('C2: recordAction bounds hung poll and hung catch-path diagnostics by deadline', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'perf-c2-poll-'));
  const ledger = new OriginLedger();
  const events = [];
  const fakeCdp = {
    on() {},
    once() {},
    async send(method) {
      events.push(`cdp:${method}`);
      if (method === 'Tracing.end') return new Promise(() => {});
    },
  };
  let contextClosed = false;
  let inputCalled = false;
  let pollCalled = false;
  let diagCalled = false;
  const hungPage = makeRealWaitPage({
    evaluate: fn => {
      const src = String(fn);
      if (src.includes('__perfProbe?.status')) { pollCalled = true; return new Promise(() => {}); }
      if (src.includes('innerText')) { diagCalled = true; return new Promise(() => {}); }
      if (src.includes('document.querySelector')) return Promise.resolve(10);
      return Promise.resolve(true);
    },
  });
  const session = new TraceSession(hungPage, fakeCdp, { cpu: 1, profile: false });
  const fakeSite = {
    name: 'a',
    url: ORIGIN,
    options: { timeout: 650, diagTimeoutMs: 40, traceEndTimeoutMs: 40, cleanupTimeoutMs: 40, out: outDir },
    async context() {
      return {
        context: { async close() { contextClosed = true; } },
        page: hungPage,
        session,
      };
    },
  };
  try {
    const start = Date.now();
    const captured = await withTestGuard(
      recordAction(
        fakeSite,
        { id: 'a.hung', kind: 'discrete', done: { role: 'dialog' }, async input() { inputCalled = true; } },
        { round: 1, repeat: 1, ledger, attemptId: 1 },
      ),
      2500,
      'recordAction hung poll',
    );
    assert.ok(Date.now() - start < 2200, `recordAction blocked for ${Date.now() - start} ms`);
    assert.ok(events.includes('cdp:Tracing.start'), 'must reach Tracing.start');
    assert.equal(inputCalled, true, 'must reach action.input');
    assert.equal(pollCalled, true, 'must reach awaitStop poll');
    assert.ok(captured.error instanceof StopTimeout);
    assert.equal(captured.error.phase, 'waiting-t0');
    assert.equal(diagCalled, true, 'must reach error diagnostics');
    assert.ok(events.includes('cdp:Tracing.end'), 'must attempt Tracing.end cleanup');
    assert.equal(captured.pageText, null);
    assert.equal(contextClosed, true, 'poisoned warm context must close');
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('C2: shipped shell.theme.toLight setup hang is bounded and triggers teardown', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'perf-c2-setup-'));
  const action = shippedActions.find(a => a.id === 'shell.theme.toLight');
  assert.ok(action?.setup, 'missing shell.theme.toLight setup');
  const ledger = new OriginLedger();
  let startTraceCalled = false;
  let contextClosed = false;
  const page = makeRealWaitPage({
    evaluate: fn => {
      const src = String(fn);
      if (src.includes("dataset.theme = 'dark'")) return new Promise(() => {});
      if (src.includes('document.querySelector')) return Promise.resolve(10);
      return Promise.resolve(true);
    },
  });
  const fakeSite = {
    name: 'a',
    url: ORIGIN,
    options: { timeout: 650, diagTimeoutMs: 40, traceEndTimeoutMs: 40, cleanupTimeoutMs: 40, out: outDir },
    async context() {
      return {
        context: { async close() { contextClosed = true; } },
        page,
        session: {
          async startTrace() { startTraceCalled = true; },
          async stopTrace() {},
        },
      };
    },
  };
  try {
    const captured = await withTestGuard(
      recordAction(fakeSite, action, { round: 1, repeat: 1, ledger, attemptId: 1 }),
      1200,
      'shell.theme.toLight setup hang',
    );
    assert.ok(captured.error instanceof StopTimeout);
    assert.equal(captured.error.phase, 'action-setup');
    assert.equal(startTraceCalled, false);
    assert.equal(contextClosed, true);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('C2: shipped shell.theme.toDark input hang after startTrace stops trace and evicts context', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'perf-c2-input-'));
  const action = shippedActions.find(a => a.id === 'shell.theme.toDark');
  assert.ok(action?.input, 'missing shell.theme.toDark input');
  const ledger = new OriginLedger();
  let startTraceCalled = false;
  let stopTraceCalled = false;
  let contextClosed = false;
  const page = makeRealWaitPage({
    evaluate: fn => {
      const src = String(fn);
      if (src.includes("markInput('script')")) return new Promise(() => {});
      if (src.includes('document.querySelector')) return Promise.resolve(10);
      return Promise.resolve(true);
    },
  });
  const fakeSite = {
    name: 'a',
    url: ORIGIN,
    options: { timeout: 650, diagTimeoutMs: 40, traceEndTimeoutMs: 40, cleanupTimeoutMs: 40, out: outDir },
    async context() {
      return {
        context: { async close() { contextClosed = true; } },
        page,
        session: {
          async startTrace() { startTraceCalled = true; },
          async stopTrace() { stopTraceCalled = true; },
        },
      };
    },
  };
  try {
    const captured = await withTestGuard(
      recordAction(fakeSite, action, { round: 1, repeat: 1, ledger, attemptId: 1 }),
      2200,
      'shell.theme.toDark input hang',
    );
    assert.ok(captured.error instanceof StopTimeout);
    assert.equal(captured.error.phase, 'action-input');
    assert.equal(startTraceCalled, true);
    assert.equal(stopTraceCalled, true);
    assert.equal(contextClosed, true);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('C2: shipped continuous action endContinuous hang is bounded and cleans up trace', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'perf-c2-cont-'));
  const action = shippedActions.find(a => a.id === 'table.scroll');
  assert.ok(action?.input, 'missing table.scroll input');
  const ledger = new OriginLedger();
  let stopTraceCalled = false;
  let contextClosed = false;
  const box = { x: 10, y: 10, width: 100, height: 40 };
  const page = makeRealWaitPage({
    mouse: { async move() {}, async wheel() {} },
    getByRole: () => ({
      getByRole: () => ({ first: () => ({ async waitFor() {} }) }),
      locator: () => ({ nth: () => ({ async boundingBox() { return box; } }) }),
    }),
    evaluate: fn => {
      const src = String(fn);
      if (src.includes('endContinuous')) return new Promise(() => {});
      if (src.includes('document.querySelector')) return Promise.resolve(10);
      return Promise.resolve(true);
    },
  });
  const fakeSite = {
    name: 'a',
    url: ORIGIN,
    options: { timeout: 650, diagTimeoutMs: 40, traceEndTimeoutMs: 40, cleanupTimeoutMs: 40, out: outDir },
    async context() {
      return {
        context: { async close() { contextClosed = true; } },
        page,
        session: {
          async startTrace() {},
          async stopTrace() { stopTraceCalled = true; },
        },
      };
    },
  };
  try {
    const captured = await withTestGuard(
      recordAction(fakeSite, action, { round: 1, repeat: 1, ledger, attemptId: 1 }),
      2200,
      'table.scroll endContinuous hang',
    );
    assert.ok(captured.error instanceof StopTimeout);
    assert.equal(captured.error.phase, 'action-input');
    assert.equal(stopTraceCalled, true);
    assert.equal(contextClosed, true);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('C2: TraceSession.startTrace bounds a hung Tracing.start command by deadline', async () => {
  const fakeCdp = {
    on() {},
    once() {},
    async send(method) {
      if (method === 'Tracing.start') return new Promise(() => {});
    },
  };
  const session = new TraceSession({}, fakeCdp, { cpu: 1, profile: false });
  const start = Date.now();
  await assert.rejects(
    () => withTestGuard(session.startTrace(25), 400, 'startTrace'),
    err => err instanceof StopTimeout && err.phase === 'tracing-start',
  );
  assert.ok(Date.now() - start < 400, `startTrace blocked for ${Date.now() - start} ms`);
});

test('C2: hung fresh context.close in recordAction is bounded and returns teardownError', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'perf-c2-fresh-close-'));
  const ledger = new OriginLedger();
  const page = makeRealWaitPage({
    evaluate: fn => {
      const src = String(fn);
      if (src.includes('__perfProbe?.status')) {
        return Promise.resolve({ status: { t0: 0, first: 10, done: 20, lastChange: 20, closed: null }, now: 500 });
      }
      return Promise.resolve(true);
    },
  });
  const fakeSite = {
    name: 'a',
    url: ORIGIN,
    options: { timeout: 200, diagTimeoutMs: 30, traceEndTimeoutMs: 30, cleanupTimeoutMs: 30, out: outDir },
    async context() {
      return {
        context: { close: () => new Promise(() => {}) },
        page,
        session: {
          async startTrace() {},
          async stopTrace() { return { events: [], dataLossOccurred: false, traceEndMs: 1, eventCount: 0 }; },
        },
      };
    },
  };
  try {
    const captured = await withTestGuard(
      recordAction(
        fakeSite,
        { id: 'a.fresh-hang', nav: true, fresh: true, start: '/home', done: 'settle' },
        { round: 1, repeat: 1, ledger, attemptId: 1 },
      ),
      600,
      'fresh context.close hang',
    );
    assert.ok(captured.teardownError instanceof StopTimeout);
    assert.equal(captured.teardownError.phase, 'context-close');
    assert.ok(captured.error instanceof StopTimeout);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('C2: unverified fresh teardown fails the invocation through main() and blocks retry', async () => {
  const files = new Map();
  const prevExitCode = process.exitCode;
  process.exitCode = undefined;
  const fakeBrowser = { closed: false, async close() { this.closed = true; } };
  const ctx = {};
  const teardownErr = new StopTimeout({ phase: 'context-close', timeoutMs: 30, lastStatus: null });
  let calls = 0;
  try {
    await assert.rejects(
      () => main(
        ['--site', `a=${ORIGIN}`, '--rounds', '1', '--repeat', '1', '--out', '/virtual-out'],
        {
          launch: async () => fakeBrowser,
          actions: [{ id: 'a.fresh', area: 'test', kind: 'discrete', fresh: true, done: { role: 'text' } }],
          runRecord: async (site, _action, { ledger, attemptId }) => {
            calls += 1;
            const from = ledger.cursor();
            ledger.record(site.name, ctx, `${ORIGIN}/`, ORIGIN);
            const origin = ledger.claim(site.name, ctx, from, attemptId);
            return {
              recording: null,
              absentBefore: true,
              origin,
              error: new Error('locator.waitFor: Timeout'),
              teardownError: teardownErr,
              errors: [],
              screenshot: null,
              pageText: '',
            };
          },
          createSite: (site, browser, options, ledger) => ({
            name: site.name,
            target: site.target,
            url: ORIGIN,
            options,
            ledger,
            reactRegion: null,
            async open() {},
            async close() {},
          }),
          writeFileFn: async (path, content) => { files.set(path, content); },
          mkdirFn: async () => {},
          log: () => {},
          logError: () => {},
        },
      ),
      err => err === teardownErr,
    );
    assert.equal(calls, 1, 'must not retry when teardown failed');
    assert.equal(fakeBrowser.closed, true);
    assert.equal(process.exitCode, 1);
    const json = JSON.parse(files.get('/virtual-out/results.json'));
    assert.equal(json.records.length, 1);
    assert.equal(json.records[0].status, 'failed');
    assert.match(String(json.error ?? ''), /context-close/);
  } finally {
    process.exitCode = prevExitCode;
  }
});

test('C2: Site.close bounds hung warm context.close, evicts context, and closes server', async () => {
  let serverClosed = false;
  const fakeBrowser = {
    async newContext() {
      return {
        on() {},
        async addInitScript() {},
        async newPage() { return { setDefaultTimeout() {} }; },
        async newCDPSession() { return { on() {}, once() {}, async send() {} }; },
        close: () => new Promise(() => {}),
      };
    },
  };
  const site = new Site(
    { name: 'a', target: ORIGIN },
    fakeBrowser,
    { cpu: 1, profile: false, cleanupTimeoutMs: 30 },
    new OriginLedger(),
  );
  site.url = ORIGIN;
  site.server = { async close() { serverClosed = true; } };
  await site.context({ role: 'admin', fresh: false });
  assert.equal(site.contexts.size, 1);
  await assert.rejects(
    () => withTestGuard(site.close(), 400, 'Site.close'),
    err => err instanceof StopTimeout && err.phase === 'context-close',
  );
  assert.equal(site.contexts.size, 0);
  assert.equal(serverClosed, true);
});

test('C2: finish() bounds hung browser.close() and fails invocation', async () => {
  const files = new Map();
  const res = await withTestGuard(
    finish({
      opened: [],
      browser: { close: () => new Promise(() => {}) },
      ledger: new OriginLedger(),
      records: [],
      options: { out: '/virtual-out', cpu: 1, cleanupTimeoutMs: 30 },
      rounds: 1,
      repeat: 1,
      profileN: 0,
      writeFileFn: async (path, content) => { files.set(path, content); },
      mkdirFn: async () => {},
    }),
    400,
    'finish browser.close',
  );
  assert.equal(res.exitCode, 1);
  assert.match(String(res.error ?? ''), /browser-close/);
});

test('C2: TraceSession.stopTrace bounds a hung Tracing.end command by deadline', async () => {
  const listeners = new Map();
  const fakeCdp = {
    on(event, fn) { listeners.set(event, fn); },
    once() {},
    async send(method) {
      if (method === 'Tracing.end') return new Promise(() => {});
    },
  };
  const session = new TraceSession({}, fakeCdp, { cpu: 1, profile: false });
  await session.startTrace();
  const start = Date.now();
  await assert.rejects(
    () => session.stopTrace(25),
    err => err instanceof StopTimeout && err.phase === 'tracing-end',
  );
  assert.ok(Date.now() - start < 500, `stopTrace blocked for ${Date.now() - start} ms`);
});

test('C2: TraceSession.stopTrace shares one deadline across Tracing.end and Tracing.tracingComplete', async () => {
  const fakeCdp = {
    on() {},
    once() {}, // Tracing.tracingComplete never fires
    async send(method) {
      if (method === 'Tracing.end') {
        await new Promise(done => setTimeout(done, 40));
      }
    },
  };
  const session = new TraceSession({}, fakeCdp, { cpu: 1, profile: false });
  await session.startTrace();
  const start = Date.now();
  await assert.rejects(
    () => session.stopTrace(60),
    err => err instanceof StopTimeout && err.phase === 'tracing-complete',
  );
  const elapsed = Date.now() - start;
  assert.ok(elapsed >= 50 && elapsed < 85, `expected ~60 ms shared deadline, got ${elapsed} ms`);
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
    opened: [{ name: 'a', target: ORIGIN, async close() {} }],
    browser: { async close() {} },
    ledger: new OriginLedger(),
    records: [stubbedRecord],
    options: { cpu: 1, profile: true, out: '/virtual-out' },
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

// --- C7: successful action rows carry only analyzer values; host/recorder metadata live in meta ---

test('C7: successful action rows keep host load and recorder metadata inside meta', async () => {
  const ctx = {};
  const { json } = await runMainWithFake({
    actions: [{ id: 'a.clean', area: 'test', kind: 'discrete', done: { role: 'text' } }],
    runRecord: async (site, _action, { ledger, attemptId }) => {
      const from = ledger.cursor();
      ledger.record(site.name, ctx, `${ORIGIN}/`, ORIGIN);
      const origin = ledger.claim(site.name, ctx, from, attemptId);
      const rec = {
        events: discreteFixture.events,
        meta: { ...discreteFixture.meta, traceEndMs: 12.3, eventCount: 456 },
      };
      return { recording: rec, absentBefore: true, origin, error: null, errors: [], screenshot: null, pageText: null };
    },
  });
  const row = json.records[0];
  assert.equal(row.status, 'ok');
  for (const forbidden of ['loadavg', 'loadEnd', 'traceEndMs', 'eventCount']) {
    assert.equal(forbidden in row, false, `unexpected top-level field: ${forbidden}`);
  }
  assert.equal(row.meta?.traceEndMs, 12.3);
  assert.equal(row.meta?.eventCount, 456);
  assert.ok(Array.isArray(row.meta?.loadavg));
  assert.ok(Array.isArray(row.meta?.loadEnd));
});
