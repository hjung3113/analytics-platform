// Unit tests for awaitStop deadlines, OriginLedger/finish() through main, and report formatting (#4443).
// Run: node --test apps/platform-e2e/scripts/perf/*.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { main, shouldRetry } from './measure.mjs';
import { OriginLedger } from './origin.mjs';
import { StopTimeout, awaitStop } from './record.mjs';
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
    { site: 'a', id: 'w', area: 'shell', role: 'admin', kind: 'window', repeat: 1, round: 1, status: 'ok', done: 800, busy: 42.5, longestTask: 18, shift: 0, shiftNoRecentInput: 0, mockWait: 10, doneNet: 790, kb: 4, requests: 1, download: 5, loadavg: [1.2] },
    { site: 'a', id: 'c', area: 'analysis', role: 'admin', kind: 'continuous', repeat: 1, round: 1, status: 'ok', done: 500, frameP95: 33.2, busy: 99, longestTask: 20, shift: 0, shiftNoRecentInput: 0, mockWait: 0, doneNet: 500, kb: 0, requests: 0, download: 0, loadavg: [1.2] },
  ];
  const summary = summarize(records, { repeat: 1 });
  assert.equal(summary.find(r => r.id === 'w').median, 42.5);
  assert.equal(summary.find(r => r.id === 'c').median, 33.2);

  const md = markdown(summary, records, { rounds: 1, repeat: 1, cpu: 6, sites: [{ name: 'a', target: ORIGIN }], origin: { ok: true, foreign: [], residual: [] } });
  assert.match(md, /mock ≈/);
  assert.match(md, /net ≈/);
  assert.match(md, /kb \/ req ≈/);
  assert.match(md, /dl ≈/);
  assert.match(md, /\(busy, fixed window\)/);
  assert.match(md, /\(p95 frame\)/);
});
