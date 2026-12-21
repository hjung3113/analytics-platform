// Unit tests for awaitStop deadlines, OriginLedger/finish() through main, and report formatting (#4443).
// Run: node --test apps/platform-e2e/scripts/perf/*.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { main, shouldRetry } from './measure.mjs';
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

test('C2: recordAction bounds hung poll and hung catch-path diagnostics by deadline', async () => {
  const ledger = new OriginLedger();
  const hungPage = {
    on() {},
    off() {},
    url: () => ORIGIN,
    async goto() {},
    getByRole: () => ({ getByRole: () => ({ first: () => ({ async waitFor() {} }) }) }),
    async waitForTimeout() {},
    async screenshot() { return new Promise(() => {}); },
    evaluate: fn => {
      const src = String(fn);
      // Hung poll read and hung failure body text read.
      if (src.includes('__perfProbe?.status') || src.includes('innerText')) return new Promise(() => {});
      return Promise.resolve(true);
    },
  };
  const fakeSite = {
    name: 'a',
    url: ORIGIN,
    options: { timeout: 25, out: '/tmp/perf-c2-test' },
    async context() {
      return {
        context: { async close() {} },
        page: hungPage,
        session: {
          async startTrace() {},
          async stopTrace() { return new Promise(() => {}); },
        },
      };
    },
  };
  const start = Date.now();
  const captured = await recordAction(
    fakeSite,
    { id: 'a.hung', kind: 'discrete', done: { role: 'dialog' }, async input() {} },
    { round: 1, repeat: 1, ledger, attemptId: 1 },
  );
  assert.ok(Date.now() - start < 500, `recordAction blocked for ${Date.now() - start} ms`);
  assert.ok(captured.error instanceof StopTimeout);
  assert.equal(captured.pageText, null);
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

// --- C6: profile split labels approximate columns with ≈ ---

test('C6: profiles.md labels sampled React, chart engine, and other script columns with ≈', async () => {
  const files = new Map();
  const ctx = {};
  const profileFixture = {
    ...discreteFixture,
    events: [
      ...discreteFixture.events,
      { name: 'Profile', pid: discreteFixture.events.find(e => e.name === 'ap:t0').pid, tid: discreteFixture.events.find(e => e.name === 'ap:t0').tid, id: '0x1', ts: discreteFixture.events.find(e => e.name === 'ap:t0').ts, args: { data: { startTime: discreteFixture.events.find(e => e.name === 'ap:t0').ts } } },
    ],
  };
  const prevExitCode = process.exitCode;
  process.exitCode = undefined;
  try {
    await main(
      ['--site', `a=${ORIGIN}`, '--rounds', '1', '--repeat', '1', '--profile', '1', '--out', '/virtual-out'],
      {
        launch: async () => ({ async close() {} }),
        actions: [{ id: 'a.prof', area: 'test', kind: 'discrete', done: { role: 'text' } }],
        runRecord: async (site, _action, { ledger, attemptId }) => {
          const from = ledger.cursor();
          ledger.record(site.name, ctx, `${ORIGIN}/`, ORIGIN);
          const origin = ledger.claim(site.name, ctx, from, attemptId);
          return { recording: profileFixture, absentBefore: true, origin, error: null, errors: [], screenshot: null, pageText: null };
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
        fetchReactRegion: async () => new Map(),
        log: () => {},
        logError: () => {},
      },
    );
    const profilesMd = files.get('/virtual-out/profiles.md');
    assert.ok(profilesMd, 'profiles.md must be written');
    assert.match(profilesMd, /React ≈/);
    assert.match(profilesMd, /chart engine ≈/);
    assert.match(profilesMd, /other script ≈/);
  } finally {
    process.exitCode = prevExitCode;
  }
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
