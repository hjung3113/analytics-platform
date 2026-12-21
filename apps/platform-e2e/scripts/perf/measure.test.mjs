// Run: node --test apps/platform-e2e/scripts/perf/measure.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Site, endOfWindow, runAction, shouldRetry, until, windowReached } from './measure.mjs';

const ORIGIN = 'http://app.test';
const FOREIGN = 'http://other.test/beacon.png';

/** The page answers each `evaluate` by what the function reads; `calls` keeps the network read's window. */
const fakePage = () => {
  const page = { calls: [], on() {}, off() {}, async goto() {}, async route() {}, async unroute() {}, async screenshot() {} };
  const chain = { getByRole: () => chain, first: () => chain, async waitFor() {} };
  page.getByRole = () => chain;
  page.waitForTimeout = () => {};
  page.evaluate = async (fn, arg) => {
    const source = fn.toString();
    if (source.includes('getEntriesByType')) { page.calls.push(arg); return { bytes: 0, requests: [[1815, 1830]].filter(([start, end]) => end >= arg[0] && start <= arg[1]).length, spans: [[1815, 1830]] }; }
    if (source.includes('__perfProbe?.snapshot')) return page.snapshot;
    if (source.includes('idleGap')) return 16.7;
    if (source.includes('innerHTML.length')) return 100;
    if (source.includes('body')) return '';
    return null;
  };
  return page;
};
/** A session whose clock matches the page's; a test replaces `calibrate` to make something happen there. */
const sessionOf = profile => ({ offset: 0, offsetError: 0, startProfile: async () => {}, stopProfile: async () => profile, calibrate: async () => {}, startTrace: async () => {}, stopTrace: async () => [] });
const entryOf = (page, session, requests) => ({ context: { close: async () => {} }, page, session, requests });
const siteOf = (page, session, requests) => Object.assign(new Site({ name: 'test', target: ORIGIN }, null, { out: '/tmp', timeout: 1000 }), {
  url: ORIGIN, reactRegion: new Map(), context: async () => entryOf(page, session, requests),
});
/** A profile with one function busy for a whole millisecond every millisecond from 0 to `end` ms. */
const busyProfile = end => ({ startTime: 0, nodes: [{ id: 0, callFrame: { functionName: 'work', url: '', lineNumber: 0, columnNumber: 0 }, children: [] }],
  samples: Array(end + 1).fill(0), timeDeltas: Array(end + 1).fill(1000) });
const windowAction = { id: 'test.window', area: 'test', kind: 'window', windowMs: 800, input: async () => {} };
const windowSnapshot = { t0: 1000, inputType: 'script', first: null, done: null, lastChange: 1820, changes: 2, timers: [{ ms: 80, start: 1810, fire: null }, { ms: 80, start: 1200, fire: 1280 }],
  frames: [984, 1000, 1016, 1100, 1300, 1802, 1820, 1850], paints: [984, 1001, 1017, 1101, 1301, 1804, 1824, 1852] };

/** A page whose probe answers with `snapshots` in order, then keeps the last one. */
const pageOf = snapshots => {
  const polls = [];
  return {
    polls,
    evaluate: async () => { polls.push(1); return snapshots[Math.min(polls.length, snapshots.length) - 1]; },
  };
};

test('a fixed window polls until a frame reaches its end and does not stop at the first snapshot', async () => {
  const early = { t0: 1000, frames: [984, 1000, 1016], paints: [984, 1000, 1016], done: null };
  const late = { t0: 1000, frames: [...early.frames, 1100, 1300, 1802], paints: [...early.paints, 1100, 1300, 1804], done: null };
  const page = pageOf([early, early, late]);
  const snapshot = await until(page, windowReached(800), { label: 'test window', timeout: 1000 });
  assert.equal(page.polls.length, 3);
  assert.equal(snapshot, late);
  assert.equal(endOfWindow(snapshot, 800).done, 1802);
  assert.equal(endOfWindow(early, 800).done, 1016);
});

test('a fixed window ends at its end frame: a later DOM change, later frames and later timers stay out of the record', async () => {
  const page = fakePage();
  page.snapshot = windowSnapshot;
  const record = await runAction(siteOf(page, sessionOf(busyProfile(2000)), []), windowAction, { round: 1, repeat: 1 });
  assert.equal(record.status, 'ok');
  assert.equal(record.done, 804);
  assert.deepEqual(page.calls, [[1000, 1804]]);
  assert.equal(record.cpu, 805);
  assert.equal(record.frames, 5);
  assert.equal(record.requests, 0);
  assert.deepEqual(record.mockTimers, [80]);
});
test('the window predicate is a Boolean that is false before the end', () => {
  const reached = windowReached(800);
  assert.equal(reached({ t0: null, frames: [] }), false);
  assert.equal(reached({ t0: 1000, frames: [1000, 1016] }), false);
  assert.equal(reached({ t0: 1000, frames: [1000, 1800] }), true);
  assert.equal(typeof reached({ t0: 1000, frames: [1000, 1016] }), 'boolean');
});

test('a request to another origin that arrives after the window, during clock calibration, fails the action', async () => {
  const requests = [];
  const page = fakePage();
  page.snapshot = windowSnapshot;
  const session = sessionOf(busyProfile(2000));
  session.calibrate = async () => { requests.push(`${ORIGIN}/assets/app.js`, FOREIGN); };
  const record = await runAction(siteOf(page, session, requests), windowAction, { round: 1, repeat: 1 });
  assert.equal(record.status, 'failed');
  assert.equal(record.reason, `requests to another origin (#2897): ${FOREIGN}`);
});

test('a fresh context that requests another origin while it closes fails its action', async () => {
  const requests = [];
  const page = fakePage();
  page.snapshot = windowSnapshot;
  const session = sessionOf(busyProfile(2000));
  const site = siteOf(page, session, requests);
  const entry = entryOf(page, session, requests);
  entry.context.close = async () => { requests.push(FOREIGN); };
  site.context = async () => entry;
  const record = await runAction(site, { ...windowAction, fresh: true }, { round: 1, repeat: 1 });
  assert.equal(record.status, 'failed');
  assert.equal(record.reason, `requests to another origin (#2897): ${FOREIGN}`);
});

test('closing a site reports a request to another origin that no action was running for', async () => {
  const site = Object.assign(new Site({ name: 'test', target: ORIGIN }, null, { out: '/tmp' }), { url: ORIGIN });
  site.contexts.set('admin:false', { requests: [`${ORIGIN}/`, 'data:image/png;base64,AAAA', FOREIGN], context: { close: async () => {} } });
  assert.deepEqual((await site.close()).foreign, [FOREIGN]);
});

test('a second warm context that requests another origin while the first one is closing is reported', async () => {
  const site = Object.assign(new Site({ name: 'test', target: ORIGIN }, null, { out: '/tmp' }), { url: ORIGIN });
  const later = [];
  site.contexts.set('admin:false', { requests: [`${ORIGIN}/`], context: { close: async () => {} } });
  site.contexts.set('viewer:false', { requests: later, context: { close: async () => { later.push(FOREIGN); } } });
  assert.deepEqual((await site.close()).foreign, [FOREIGN]);
});

test('a fresh context that hits a locator timeout and then requests another origin while closing is not retried', async () => {
  const requests = [];
  const page = fakePage();
  page.getByRole = () => { throw new Error('locator.waitFor: Timeout 30000ms exceeded.'); };
  const session = sessionOf(busyProfile(2000));
  const site = siteOf(page, session, requests);
  const entry = entryOf(page, session, requests);
  entry.context.close = async () => { requests.push(FOREIGN); };
  site.context = async () => entry;
  const record = await runAction(site, { ...windowAction, fresh: true }, { round: 1, repeat: 1 });
  assert.equal(record.status, 'failed');
  assert.match(record.reason, /^requests to another origin \(#2897\)/);
  assert.match(record.reason, /locator\.waitFor/);
  assert.equal(shouldRetry(record), false);
  assert.equal(shouldRetry({ status: 'failed', reason: 'locator.waitFor: Timeout 30000ms exceeded.' }), true);
  assert.equal(shouldRetry({ status: 'ok', reason: undefined }), false);
});

test('a mock timer started after the end frame timestamp but before it is painted counts toward the window', async () => {
  const page = fakePage();
  page.snapshot = { ...windowSnapshot, lastChange: 1802, timers: [{ ms: 80, start: 1804, fire: 1812 }],
    frames: [984, 1000, 1016, 1100, 1300, 1802, 1820, 1850], paints: [984, 1001, 1017, 1101, 1301, 1809, 1824, 1852] };
  const record = await runAction(siteOf(page, sessionOf(busyProfile(2000)), []), windowAction, { round: 1, repeat: 1 });
  assert.equal(record.status, 'ok');
  assert.equal(record.done, 809);
  assert.deepEqual(record.mockTimers, [80]);
  assert.equal(record.mockTimerMs, 5);
});
