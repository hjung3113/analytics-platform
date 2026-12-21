// Run: node --test apps/platform-e2e/scripts/perf/measure.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Site, doneReached, mockWait, quietReached, resolveWindow, runAction, shouldRetry, until, windowReached } from './measure.mjs';

const ORIGIN = 'http://app.test';
const FOREIGN = 'http://other.test/beacon.png';
const FOREIGN_2 = 'http://cdn.other.test/font.woff2';

/** Explicit frame observation: rAF timestamp (`at`), separate paint timestamp (`paint` or `null`), and optional mutation flag. */
const obs = (at, paint, changed = false) => ({ at, paint, changed });

/** The page answers each `evaluate` by what the function reads; `calls` keeps the network read's window. */
const fakePage = ({ resources = [[1815, 1830]], snapshots = null } = {}) => {
  let polls = 0;
  const page = { calls: [], polls: 0, on() {}, off() {}, async goto() {}, async route() {}, async unroute() {}, async screenshot() {} };
  const chain = { getByRole: () => chain, first: () => chain, async waitFor() {} };
  page.getByRole = () => chain;
  page.waitForTimeout = () => {};
  page.evaluate = async (fn, arg) => {
    const source = fn.toString();
    if (source.includes('getEntriesByType')) {
      page.calls.push(arg);
      return {
        bytes: 0,
        requests: resources.filter(([start, end]) => end >= arg[0] && start <= arg[1]).length,
        spans: resources,
      };
    }
    if (source.includes('__perfProbe?.snapshot')) {
      if (snapshots) {
        const next = snapshots[Math.min(polls, snapshots.length - 1)];
        polls += 1;
        page.polls = polls;
        return next;
      }
      return page.snapshot;
    }
    if (source.includes('idleGap')) return 16.7;
    if (source.includes('innerHTML.length')) return 100;
    if (source.includes('body')) return '';
    return null;
  };
  return page;
};
/** A session whose clock matches the page's; a test replaces `calibrate` or `events` to exercise post-window reads. */
const sessionOf = (profile, events = []) => ({
  offset: 0,
  offsetError: 0,
  startProfile: async () => {},
  stopProfile: async () => profile,
  calibrate: async () => {},
  startTrace: async () => {},
  stopTrace: async () => events,
});
const entryOf = (page, session, requests) => ({ context: { close: async () => {} }, page, session, requests });
const siteOf = (page, session, requests, options = {}) => Object.assign(
  new Site({ name: 'test', target: ORIGIN }, null, { out: '/tmp', timeout: 1000, ...options }),
  { url: ORIGIN, reactRegion: new Map(), context: async () => entryOf(page, session, requests) },
);
/** A profile with one function busy for a whole millisecond every millisecond from 0 to `end` ms. */
const busyProfile = end => ({
  startTime: 0,
  nodes: [{ id: 0, callFrame: { functionName: 'work', url: '', lineNumber: 0, columnNumber: 0 }, children: [] }],
  samples: Array(end + 1).fill(0),
  timeDeltas: Array(end + 1).fill(1000),
});
const windowAction = { id: 'test.window', area: 'test', kind: 'window', windowMs: 800, input: async () => {} };
const discreteAction = { id: 'test.discrete', area: 'test', kind: 'discrete', done: { role: 'dialog' }, input: async () => {} };

const windowObservations = [
  obs(984, 984),
  obs(1000, 1001),
  obs(1016, 1017),
  obs(1100, 1101, true),
  obs(1300, 1301),
  obs(1802, 1804),
  obs(1820, 1824, true),
  obs(1850, 1852),
];
const windowSnapshot = {
  t0: 1000,
  inputType: 'script',
  first: null,
  firstFrame: null,
  done: null,
  doneFrame: null,
  lastChange: 1820,
  lastChangeFrame: 6,
  changes: 2,
  timers: [
    { ms: 80, start: 1810, fire: 1890 },
    { ms: 80, start: 1200, fire: 1280 },
  ],
  observations: windowObservations,
};

/** A page whose probe answers with `snapshots` in order, then keeps the last one. */
const pageOf = snapshots => {
  const polls = [];
  return {
    polls,
    evaluate: async () => {
      polls.push(1);
      return snapshots[Math.min(polls.length, snapshots.length) - 1];
    },
  };
};

// --- FINAL11 C2 + FINAL14 C4: fixed-window poll, paint gating, single cutoff ---

test('the window predicate is a synchronous Boolean that stays false until the selected end frame is painted', () => {
  const reached = windowReached(800);
  assert.equal(reached({ t0: null, observations: [] }), false);
  assert.equal(reached({ t0: 1000, observations: [obs(1000, 1001), obs(1016, 1017)] }), false);
  // Frame-only end observation: rAF reached 800 ms, paint has not arrived yet.
  assert.equal(reached({ t0: 1000, observations: [obs(1000, 1001), obs(1800, null)] }), false);
  // Later frame being painted does not satisfy an unpainted selected frame.
  assert.equal(reached({ t0: 1000, observations: [obs(1000, 1001), obs(1800, null), obs(1816, 1820)] }), false);
  assert.equal(reached({ t0: 1000, observations: [obs(1000, 1001), obs(1800, 1804)] }), true);
  assert.equal(typeof reached({ t0: 1000, observations: [obs(1000, 1001), obs(1800, null)] }), 'boolean');
});

test('a fixed window polls past a frame-only observation until the selected frame paint arrives', async () => {
  const early = { t0: 1000, observations: [obs(984, 984), obs(1000, 1001), obs(1016, 1017)], done: null };
  const frameOnly = { t0: 1000, observations: [...early.observations, obs(1100, 1101), obs(1300, 1301), obs(1802, null)], done: null };
  const painted = { t0: 1000, observations: [...early.observations, obs(1100, 1101), obs(1300, 1301), obs(1802, 1809)], done: null };
  const page = pageOf([early, frameOnly, painted]);
  const snapshot = await until(page, windowReached(800), { label: 'test window', timeout: 1000 });
  assert.equal(page.polls.length, 3);
  assert.equal(snapshot, painted);
  assert.equal(resolveWindow(snapshot, windowAction).end, 1809);
});

test('a fixed window fails with a missing-paint reason when the selected end frame stays unpainted', async () => {
  const unpainted = {
    t0: 1000,
    inputType: 'script',
    first: null,
    done: null,
    changes: 0,
    timers: [],
    observations: [obs(984, 984), obs(1000, 1001), obs(1802, null)],
  };
  const page = fakePage({ snapshots: [unpainted] });
  const record = await runAction(siteOf(page, sessionOf(busyProfile(2000)), [], { timeout: 100 }), { ...windowAction, windowMs: 800 }, { round: 1, repeat: 1 });
  // Bound the wait cleanly in unit tests via direct until check below too.
  assert.equal(record.status, 'failed');
  assert.match(record.reason, /missing paint timestamp/);
});

test('resolveWindow never falls back to rAF or elapsed time when a required frame paint is missing', () => {
  assert.throws(
    () => resolveWindow({ t0: 1000, observations: [obs(1000, 1001), obs(1016, 1017)] }, windowAction),
    /did not reach 800 ms/,
  );
  assert.throws(
    () => resolveWindow({ t0: 1000, observations: [obs(1000, 1001), obs(1802, null)] }, windowAction),
    /missing paint timestamp for window end frame 1/,
  );
  assert.throws(
    () => resolveWindow({ t0: 1000, doneFrame: 1, lastChangeFrame: 1, firstFrame: 0, observations: [obs(1000, 1001), obs(1200, null)] }, discreteAction),
    /missing paint timestamp for done frame 1/,
  );
  assert.throws(
    () => resolveWindow({ t0: 1000, doneFrame: 1, lastChangeFrame: 2, firstFrame: 0, observations: [obs(1000, 1001), obs(1200, 1205), obs(1300, null)] }, discreteAction),
    /missing paint timestamp for settle frame 2/,
  );
  assert.throws(
    () => resolveWindow({ t0: 1000, doneFrame: 1, lastChangeFrame: 1, firstFrame: 0, observations: [obs(1000, null), obs(1200, 1205)] }, discreteAction),
    /missing paint timestamp for first frame 0/,
  );
});

test('a fixed window ends at its selected frame paint: later DOM change, frames, timers, requests, CPU and trace stay out', async () => {
  const events = [
    { name: 'Layout', ph: 'X', ts: 1200_000, dur: 10_000 },
    { name: 'Layout', ph: 'X', ts: 1800_000, dur: 20_000 }, // clips to [1800, 1804] = 4 ms
    { name: 'Layout', ph: 'X', ts: 1810_000, dur: 15_000 }, // outside [1000, 1804]
  ];
  const page = fakePage({ resources: [[1815, 1830]] });
  page.snapshot = windowSnapshot;
  const record = await runAction(siteOf(page, sessionOf(busyProfile(2000), events), [], { trace: true }), windowAction, { round: 1, repeat: 1 });
  assert.equal(record.status, 'ok');
  assert.equal(record.done, 804);
  assert.equal(record.seen, 804);
  assert.equal(record.changes, 1);
  assert.deepEqual(page.calls, [[1000, 1804]]);
  assert.equal(record.cpu, 805);
  assert.equal(record.frames, 5);
  assert.equal(record.requests, 0);
  assert.equal(record.layoutPaint, 14);
  assert.deepEqual(record.mockTimers, [80]);
  assert.equal(record.mockTimerMs, 80);
  assert.deepEqual(record.origin, { ok: true, foreign: [] });
});

// --- FINAL12 C4 + FINAL14 C4: timer attribution and valid lifetimes ---

test('a mock timer started between end frame rAF and paint counts for its overlap with the painted window', async () => {
  const page = fakePage();
  page.snapshot = {
    t0: 1000,
    inputType: 'script',
    first: null,
    firstFrame: null,
    done: null,
    doneFrame: null,
    lastChange: 1802,
    lastChangeFrame: 5,
    changes: 1,
    timers: [{ ms: 80, start: 1804, fire: 1884 }],
    observations: [obs(984, 984), obs(1000, 1001), obs(1016, 1017), obs(1100, 1101), obs(1300, 1301), obs(1802, 1809), obs(1820, 1824), obs(1850, 1852)],
  };
  const record = await runAction(siteOf(page, sessionOf(busyProfile(2000)), []), windowAction, { round: 1, repeat: 1 });
  assert.equal(record.status, 'ok');
  assert.equal(record.done, 809);
  assert.deepEqual(record.mockTimers, [80]);
  assert.equal(record.mockTimerMs, 5);
});

test('pending timers active at the cutoff contribute the same clipped overlap as timers that fire later', () => {
  const pending = mockWait([{ ms: 80, start: 1804, fire: null }], 1000, 1809, []);
  const firedLater = mockWait([{ ms: 80, start: 1804, fire: 1884 }], 1000, 1809, []);
  assert.deepEqual(pending, { ms: 5, timerMs: 5, delays: [80], otherTimers: [] });
  assert.deepEqual(pending, firedLater);

  const outside = mockWait([
    { ms: 80, start: 900, fire: 980 },
    { ms: 80, start: 1809, fire: 1889 },
    { ms: 80, start: 1810, fire: null },
    { ms: 500, start: 1900, fire: 2400 },
    { ms: 80, start: 950, fire: 1030 },
    { ms: 500, start: 1200, fire: null },
  ], 1000, 1809, []);
  assert.deepEqual(outside, { ms: 30, timerMs: 30, delays: [80], otherTimers: [500] });
});

test('runAction waits for a frame-only end snapshot to become painted before attributing an in-frame pending timer', async () => {
  const baseObs = [obs(984, 984), obs(1000, 1001), obs(1016, 1017), obs(1100, 1101), obs(1300, 1301)];
  const frameOnly = {
    t0: 1000,
    inputType: 'script',
    first: null,
    done: null,
    lastChangeFrame: 5,
    changes: 1,
    timers: [{ ms: 80, start: 1804, fire: null }],
    observations: [...baseObs, obs(1802, null)],
  };
  const painted = {
    ...frameOnly,
    observations: [...baseObs, obs(1802, 1809)],
  };
  const page = fakePage({ snapshots: [frameOnly, painted] });
  const record = await runAction(siteOf(page, sessionOf(busyProfile(2000)), []), windowAction, { round: 1, repeat: 1 });
  assert.equal(page.polls, 2);
  assert.equal(record.status, 'ok');
  assert.equal(record.done, 809);
  assert.deepEqual(record.mockTimers, [80]);
  assert.equal(record.mockTimerMs, 5);
});

// --- Discrete / settle window consistency ---

test('a discrete action waits for settle frame paint and cuts every metric by that single painted window', async () => {
  const obsDone = [
    obs(984, 984),
    obs(1000, 1001),
    obs(1100, 1106, true),
    obs(1200, 1208, true),
  ];
  const obsQuietUnpainted = [
    ...obsDone.slice(0, 3),
    obs(1200, 1208, true),
    obs(1300, null, true),
    obs(1650, 1652),
  ];
  const obsQuietPainted = [
    ...obsDone.slice(0, 3),
    obs(1200, 1208, true),
    obs(1300, 1310, true),
    obs(1650, 1652),
    obs(1700, 1705, true),
  ];
  const snapDone = { t0: 1000, inputType: 'pointerdown', firstFrame: 2, doneFrame: 3, lastChangeFrame: 3, timers: [], observations: obsDone };
  const snapQuiet1 = { t0: 1000, inputType: 'pointerdown', firstFrame: 2, doneFrame: 3, lastChangeFrame: 4, timers: [{ ms: 80, start: 1250, fire: 1330 }], observations: obsQuietUnpainted };
  const snapQuiet2 = { t0: 1000, inputType: 'pointerdown', firstFrame: 2, doneFrame: 3, lastChangeFrame: 4, timers: [{ ms: 80, start: 1250, fire: 1330 }], observations: obsQuietPainted };
  assert.equal(doneReached(discreteAction)(snapDone), true);
  assert.equal(quietReached(3)(snapQuiet1), false);
  assert.equal(quietReached(3)(snapQuiet2), true);

  const page = fakePage({ snapshots: [snapDone, snapQuiet1, snapQuiet2], resources: [[1260, 1290], [1350, 1380]] });
  const record = await runAction(siteOf(page, sessionOf(busyProfile(2000)), []), discreteAction, { round: 1, repeat: 1 });
  assert.equal(page.polls, 3);
  assert.equal(record.status, 'ok');
  assert.equal(record.first, 106);
  assert.equal(record.seen, 208);
  assert.equal(record.done, 310);
  assert.equal(record.frames, 4); // frames [1000, 1100, 1200, 1300]
  assert.equal(record.changes, 3);
  assert.deepEqual(page.calls, [[1000, 1310]]);
  assert.equal(record.requests, 1);
  assert.equal(record.cpu, 311);
  assert.deepEqual(record.mockTimers, [80]);
  assert.equal(record.mockTimerMs, 60);
});

test('a discrete settle poll fails with a missing-paint reason when the later settle frame stays unpainted', async () => {
  const obsDone = [obs(984, 984), obs(1000, 1001), obs(1100, 1106, true), obs(1200, 1208, true)];
  const obsQuietUnpainted = [...obsDone, obs(1300, null, true), obs(1650, 1652)];
  const snapDone = { t0: 1000, inputType: 'pointerdown', firstFrame: 2, doneFrame: 3, lastChangeFrame: 3, timers: [], observations: obsDone };
  const snapQuietUnpainted = { t0: 1000, inputType: 'pointerdown', firstFrame: 2, doneFrame: 3, lastChangeFrame: 4, timers: [], observations: obsQuietUnpainted };
  const page = fakePage({ snapshots: [snapDone, snapQuietUnpainted] });
  const record = await runAction(siteOf(page, sessionOf(busyProfile(2000)), [], { timeout: 100 }), discreteAction, { round: 1, repeat: 1 });
  assert.equal(record.status, 'failed');
  assert.match(record.reason, /missing paint timestamp for settle frame 4/);
});

test('a continuous action cuts all metrics at [t0, closed] and carries a clean origin verdict', async () => {
  const contAction = { id: 'test.cont', area: 'test', kind: 'continuous', input: async () => {} };
  const page = fakePage({ resources: [[1050, 1200], [1400, 1500]] });
  page.snapshot = {
    t0: 1000,
    closed: 1300,
    inputType: 'pointerdown',
    firstFrame: null,
    doneFrame: null,
    lastChangeFrame: null,
    timers: [{ ms: 80, start: 1250, fire: 1330 }, { ms: 80, start: 1350, fire: 1430 }],
    observations: [obs(984, 984), obs(1000, 1001), obs(1100, 1102), obs(1300, 1302), obs(1400, 1402)],
  };
  const record = await runAction(siteOf(page, sessionOf(busyProfile(2000)), []), contAction, { round: 1, repeat: 1 });
  assert.equal(record.status, 'ok');
  assert.equal(record.done, 300);
  assert.equal(record.frames, 3);
  assert.deepEqual(page.calls, [[1000, 1300]]);
  assert.equal(record.requests, 1);
  assert.equal(record.cpu, 301);
  assert.deepEqual(record.mockTimers, [80]);
  assert.equal(record.mockTimerMs, 50);
  assert.deepEqual(record.origin, { ok: true, foreign: [] });
});

// --- FINAL11 C3, FINAL12 C3, FINAL13 C1, FINAL14 C5: origin guard across teardown and retry ---

test('a request to another origin during clock calibration fails the action with a single origin verdict', async () => {
  const requests = [];
  const page = fakePage();
  page.snapshot = windowSnapshot;
  const session = sessionOf(busyProfile(2000));
  session.calibrate = async () => { requests.push(`${ORIGIN}/assets/app.js`, FOREIGN); };
  const record = await runAction(siteOf(page, session, requests), windowAction, { round: 1, repeat: 1 });
  assert.equal(record.status, 'failed');
  assert.deepEqual(record.origin, { ok: false, foreign: [FOREIGN] });
  assert.equal(record.reason, `requests to another origin (#2897): ${FOREIGN}`);
});

test('a fresh context that sees the same foreign request at calibration and teardown does not duplicate the diagnostic', async () => {
  const requests = [];
  const page = fakePage();
  page.snapshot = windowSnapshot;
  const session = sessionOf(busyProfile(2000));
  session.calibrate = async () => { requests.push(`${ORIGIN}/assets/app.js`, FOREIGN); };
  const site = siteOf(page, session, requests);
  const entry = entryOf(page, session, requests);
  entry.context.close = async () => {};
  site.context = async () => entry;
  const record = await runAction(site, { ...windowAction, fresh: true }, { round: 1, repeat: 1 });
  assert.equal(record.status, 'failed');
  assert.deepEqual(record.origin, { ok: false, foreign: [FOREIGN] });
  assert.equal(record.reason, `requests to another origin (#2897): ${FOREIGN}`);
});

test('a fresh context that requests another origin while closing fails its action after close settles', async () => {
  const requests = [];
  const page = fakePage();
  page.snapshot = windowSnapshot;
  const session = sessionOf(busyProfile(2000));
  const site = siteOf(page, session, requests);
  const entry = entryOf(page, session, requests);
  let closed = false;
  entry.context.close = async () => {
    await new Promise(done => setTimeout(done, 10));
    requests.push(FOREIGN);
    closed = true;
  };
  site.context = async () => entry;
  const record = await runAction(site, { ...windowAction, fresh: true }, { round: 1, repeat: 1 });
  assert.equal(closed, true);
  assert.equal(record.status, 'failed');
  assert.deepEqual(record.origin, { ok: false, foreign: [FOREIGN] });
  assert.equal(record.reason, `requests to another origin (#2897): ${FOREIGN}`);
  assert.equal(shouldRetry(record), false);
});

test('a fresh context hitting a locator timeout and then requesting another origin while closing preserves both and is not retried', async () => {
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
  assert.deepEqual(record.origin, { ok: false, foreign: [FOREIGN] });
  assert.match(record.reason, /^requests to another origin \(#2897\)/);
  assert.match(record.reason, /locator\.waitFor/);
  assert.equal(shouldRetry(record), false);
  // Even if reason were replaced by a locator error, origin.ok === false still blocks retry.
  assert.equal(shouldRetry({ status: 'failed', origin: { ok: false, foreign: [FOREIGN] }, reason: 'locator.waitFor: Timeout 30000ms exceeded.' }), false);
  assert.equal(shouldRetry({ status: 'failed', origin: { ok: true, foreign: [] }, reason: 'locator.waitFor: Timeout 30000ms exceeded.' }), true);
  assert.equal(shouldRetry({ status: 'ok', origin: { ok: true, foreign: [] }, reason: undefined }), false);
});

test('closing a site reports a request to another origin that no action was running for', async () => {
  const site = Object.assign(new Site({ name: 'test', target: ORIGIN }, null, { out: '/tmp' }), { url: ORIGIN });
  site.contexts.set('admin:false', { requests: [`${ORIGIN}/`, 'data:image/png;base64,AAAA', FOREIGN], context: { close: async () => {} } });
  assert.deepEqual((await site.close()).foreign, [FOREIGN]);
});

test('a second warm context that requests another origin while the first one is still closing is reported', async () => {
  const site = Object.assign(new Site({ name: 'test', target: ORIGIN }, null, { out: '/tmp' }), { url: ORIGIN });
  const later = [];
  let releaseFirst;
  const firstClosing = new Promise(done => { releaseFirst = done; });
  site.contexts.set('admin:false', {
    requests: [`${ORIGIN}/`],
    context: {
      close: async () => {
        setTimeout(() => { later.push(FOREIGN_2); releaseFirst(); }, 10);
        await firstClosing;
      },
    },
  });
  site.contexts.set('viewer:false', { requests: later, context: { close: async () => {} } });
  assert.deepEqual((await site.close()).foreign, [FOREIGN_2]);
});
