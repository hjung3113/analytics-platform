// Unit tests for the browser-recording layer that need no browser: `defaultChromiumExecutable` (FINAL27 C18)
// and the CPU throttle of a warm context (fake browser and CDP session).
// Run: node --test apps/platform-e2e/scripts/perf/*.test.mjs
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Site, defaultChromiumExecutable, recordAction } from './record.mjs';

/** A Playwright browser cache with one Chromium revision: `chromium-<rev>/…/chrome` and `chromium_headless_shell-<rev>/…/chrome-headless-shell`. */
function makeCache(root) {
  const file = (relative) => {
    const path = join(root, relative);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, '');
    return path;
  };
  return {
    chrome: file('chromium-1259/chrome-linux/chrome'),
    shell: file('chromium_headless_shell-1259/chrome-linux/chrome-headless-shell'),
  };
}

for (const [name, segments] of [
  ['the default cache root', []],
  ['a cache root that itself contains chromium-<number>', ['chromium-42', 'chromium-7']],
]) {
  test(`C18: the headless shell resolves from the revision directory nearest the executable under ${name}`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'perf-c18-'));
    try {
      const cache = makeCache(segments.reduce((path, segment) => join(path, segment), dir));
      assert.equal(defaultChromiumExecutable({ executablePath: () => cache.chrome }), cache.shell);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('C18: an executable outside any revision directory is rejected', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perf-c18-'));
  try {
    assert.throws(() => defaultChromiumExecutable({ executablePath: () => join(dir, 'chrome-linux', 'chrome') }), /cannot locate the Playwright registry directory/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * A browser whose pages and CDP sessions write what happens, in order, to `log`: `rate:<n>` for each
 * `Emulation.setCPUThrottlingRate`, and one entry per step an action runs in the page. `faults` breaks one step.
 */
function makeFakeBrowser(log, faults) {
  // A `'hang'` fault never replies; as with real CDP, closing the context rejects what is still pending.
  const pending = [];
  const step = async name => {
    log.push(name);
    if (faults[name] === 'hang') {
      faults.hungAt = performance.now();
      await new Promise((_, reject) => pending.push(reject));
    }
    if (faults[name]) throw new Error(`${name} failed`);
  };
  const page = {
    on() { faults.listeners = (faults.listeners ?? 0) + 1; },
    off() { faults.listeners -= 1; },
    setDefaultTimeout() {},
    url: () => 'http://app.test/home',
    async goto(url) {
      await step('goto');
      for (const asked of [url, ...(faults.requests ?? [])]) faults.onOwnedRequest?.({ url: () => asked });
    },
    route: () => step('route'),
    unroute: async () => {},
    getByRole: () => ({ getByRole: () => ({ first: () => ({ waitFor: async () => {} }) }) }),
    locator: () => ({ innerText: async () => { await step('page-text'); return 'body'; } }),
    waitForTimeout: async ms => { if (faults.spend) faults.spend(ms); else await new Promise(done => setTimeout(done, Math.min(ms, 20))); },
    screenshot: () => step('screenshot'),
    waitForEvent: async () => { throw new Error('no download'); },
    async evaluate(fn, arg) {
      const source = String(fn);
      if (faults.present && source.includes('__perfProbe.present')) return faults.present(arg);
      if (faults.emptyRegion && source.includes('__perfProbe.emptyRegion')) return faults.emptyRegion();
      if (source.includes('__perfProbe?.status')) {
        faults.spend?.(450);
        const t0 = faults.neverStarts ? null : 0;
        return { status: { t0, first: 10, done: 20, lastChange: 20, closed: null }, now: 500 };
      }
      return source.includes('document.querySelector') ? 10 : false;
    },
  };
  return {
    /** The browser-level session: `Target.sendMessageToTarget` carries the page's own commands. */
    async newBrowserCDPSession() {
      const listeners = new Map();
      const emit = (event, payload) => { for (const listener of listeners.get(event) ?? []) listener(payload); };
      const pageEvent = (method, params = {}) => emit('Target.receivedMessageFromTarget', { sessionId: 's1', message: JSON.stringify({ method, params }) });
      const answer = async (method, params) => {
        faults.sent?.push([method, params]);
        if (faults.crashOn === method) { pageEvent('Inspector.targetCrashed'); return new Promise(() => {}); }
        if (faults.loseOn === method) { emit('Target.detachedFromTarget', { sessionId: 's1' }); return new Promise(() => {}); }
        if (faults[method] === 'silent') return new Promise(() => {});
        if (method === 'Log.enable' && faults.logError) pageEvent('Log.entryAdded', { entry: { level: 'error', text: faults.logError } });
        if (faults[method] === 'refused') throw new Error(`${method} refused`);
        if (method === 'Emulation.setCPUThrottlingRate') return step(`rate:${params.rate}`);
        if (method === 'Fetch.enable') return step('route');
        if (method === 'Page.navigate') {
          await step('goto');
          for (const url of [params.url, ...(faults.requests ?? [])]) pageEvent('Network.requestWillBeSent', { request: { url } });
          pageEvent('Page.frameNavigated', { frame: { id: 'f1', loaderId: 'l1', url: params.url } });
          return { frameId: 'f1', loaderId: 'l1', errorText: faults.errorText };
        }
        if (method === 'Page.captureScreenshot') { await step('screenshot'); return { data: '' }; }
        if (method === 'Tracing.end' && faults.loseAfterEnd) {
          setImmediate(() => emit('Target.detachedFromTarget', { sessionId: 's1' })); // after the reply, and no `tracingComplete`
          return {};
        }
        if (method === 'Tracing.end') { await step('trace-end'); pageEvent('Tracing.tracingComplete', { dataLossOccurred: false }); }
        if (method === 'Runtime.evaluate') {
          const source = params.expression;
          if (source.includes('__perfErrors')) return { result: { value: ['Error: in-page'] } };
          if (source.includes('innerText')) { await step('page-text'); return { result: { value: 'raw body' } }; }
          if (source.includes('readyState') || source.includes('present')) return { result: { value: true } };
          return { result: { value: await page.evaluate(source) } };
        }
        return {};
      };
      return {
        on: (event, listener) => { listeners.set(event, [...(listeners.get(event) ?? []), listener]); },
        async detach() { log.push('detach'); },
        async send(method, params) {
          if (method === 'Target.createBrowserContext') return { browserContextId: 'c1' };
          if (method === 'Target.createTarget') return { targetId: 't1' };
          if (method === 'Target.attachToTarget') return { sessionId: 's1' };
          if (method === 'Target.disposeBrowserContext') { log.push('close'); return {}; }
          if (method !== 'Target.sendMessageToTarget') throw new Error(`unexpected browser command ${method}`);
          const { id, method: name, params: args } = JSON.parse(params.message);
          answer(name, args).then(
            result => ({ id, result: result ?? {} }),
            error => ({ id, error: { message: error.message } }),
          ).then(reply => emit('Target.receivedMessageFromTarget', { sessionId: 's1', message: JSON.stringify(reply) }));
          return {};
        },
      };
    },
    async newContext() {
      faults.ownedContexts = (faults.ownedContexts ?? 0) + 1;
      let traced = null;
      const cdp = {
        on() {},
        once: (_event, done) => { traced = done; },
        async send(method, params) {
          if (method === 'Emulation.setCPUThrottlingRate') return step(`rate:${params.rate}`);
          if (method === 'Tracing.start') faults.onTraceStart?.();
          if (method === 'Tracing.end') { await step('trace-end'); faults.spend?.(1000); traced({ dataLossOccurred: false }); }
          return undefined;
        },
      };
      return {
        on: (event, listener) => { if (event === 'request') faults.onOwnedRequest = listener; },
        addInitScript: async () => {},
        newPage: async () => page,
        newCDPSession: async () => cdp,
        close: async () => {
          log.push('close');
          faults.closedAt = performance.now();
          for (const reject of pending.splice(0)) reject(new Error('context closed'));
        },
      };
    },
  };
}

async function withSite(run, { net, build, onRequest = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'perf-throttle-'));
  const log = [];
  const faults = {};
  const options = { cpu: 6, profile: false, timeout: 150, out: dir, net };
  const site = new Site({ name: 'a', target: 'http://app.test', build }, makeFakeBrowser(log, faults), options, onRequest);
  const act = async (overrides = {}) => {
    log.length = 0;
    const action = { id: 'a.test', done: { role: 'dialog' }, input: async () => { log.push('input'); }, ...overrides };
    const result = await recordAction(site, action, { round: 1, repeat: 1, attemptId: 1 });
    // `detach` ends the browser-level session of an open page after its context closed; it is not an action step.
    return { ...result, log: log.filter(entry => entry !== 'detach'), detached: log.at(-1) === 'detach' };
  };
  try {
    await site.open();
    await run({ act, faults, site, log });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The rate in force when each page step ran. */
function ratesByStep(log) {
  let rate = 1;
  const rates = [];
  for (const entry of log) {
    if (entry.startsWith('rate:')) rate = Number(entry.slice(5));
    else if (entry !== 'close') rates.push(rate);
  }
  return rates;
}

/** The action ran throttled from its first step to its last, then the context was parked at rate 1. */
function assertThrottledThenParked(log) {
  assert.ok(log.indexOf('rate:6') === 0, `rate 6 must come before the first step: ${log}`);
  assert.deepEqual([...new Set(ratesByStep(log))], [6], `every step must run at rate 6: ${log}`);
  assert.equal(log.at(-1), 'rate:1', `the warm context must be parked at rate 1: ${log}`);
  assert.equal(log.filter(entry => entry === 'rate:1').length, 1, `parked once: ${log}`);
}

for (const [name, overrides] of [
  ['an input action', {}],
  ['a setup action', { setup: async () => {} }],
  ['a warm navigation', { nav: true, warm: true, start: '/home' }],
]) {
  test(`throttle: ${name} runs at rate N, parks at rate 1, and the next action starts at rate N again`, async () => {
    await withSite(async ({ act }) => {
      const first = await act(overrides);
      assert.equal(first.error, null);
      assertThrottledThenParked(first.log);
      const next = await act(overrides);
      assert.equal(next.contextId, first.contextId, 'the warm context is reused');
      assertThrottledThenParked(next.log);
    });
  });
}

for (const [name, fault, overrides, expected] of [
  ['a failed input', {}, { input: async () => { throw new Error('input broke'); } }, /input broke/],
  ['a failed setup', {}, { setup: async () => { throw new Error('setup broke'); } }, /setup broke/],
  ['a failed navigation', { goto: true }, {}, /goto failed/],
  ['a stop timeout', { neverStarts: true }, {}, /stop timeout/],
]) {
  test(`throttle: ${name} parks the warm context at rate 1 and the next action starts at rate N`, async () => {
    await withSite(async ({ act, faults }) => {
      const warm = await act();
      Object.assign(faults, fault);
      const failed = await act(overrides);
      assert.match(failed.error.message, expected);
      assert.equal(failed.contextId, warm.contextId);
      assertThrottledThenParked(failed.log);
      for (const key of Object.keys(fault)) delete faults[key];
      const next = await act();
      assert.equal(next.contextId, warm.contextId);
      assertThrottledThenParked(next.log);
    });
  });
}

for (const [name, fault, parks] of [
  ['a trace that cannot be stopped', { 'trace-end': true }, 0],
  ['a failed action on a page that no longer answers', { goto: true, 'page-text': true }, 0],
  ['a rate reset that fails', { 'rate:1': true }, 1],
]) {
  test(`throttle: ${name} evicts and closes the warm context`, async () => {
    await withSite(async ({ act, faults, site }) => {
      Object.assign(faults, fault);
      const result = await act();
      assert.equal(result.log.filter(entry => entry === 'rate:1').length, parks, `${result.log}`);
      assert.equal(result.log.at(-1), 'close', `${result.log}`);
      assert.equal(site.contexts.size, 0);
    });
  });
}

test('throttle: a fresh context closes without being parked', async () => {
  await withSite(async ({ act }) => {
    const { log } = await act({ fresh: true, nav: true, start: '/home' });
    assert.equal(log.includes('rate:1'), false, `${log}`);
    assert.equal(log.at(-1), 'close', `${log}`);
  });
});

/** The rate in force when the first `step` of the log ran. */
const rateAt = (log, step) => ratesByStep(log)[log.filter(entry => !entry.startsWith('rate:')).indexOf(step)];

test('throttle: an action setup runs at rate N on a new warm context and on a reused one', async () => {
  await withSite(async ({ act, log }) => {
    const setup = async () => { log.push('setup'); };
    for (const result of [await act({ setup }), await act({ setup })]) {
      assert.equal(rateAt(result.log, 'setup'), 6, `${result.log}`);
    }
  });
});

for (const [name, overrides, firstStep] of [
  ['navigation', { nav: true, start: '/home' }, 'route'],
  ['setup action', { setup: async () => {} }, 'goto'],
]) {
  test(`throttle: a fresh ${name} takes its first route or navigation at rate N`, async () => {
    await withSite(async ({ act }) => {
      const { log } = await act({ fresh: true, ...overrides });
      assert.equal(log.find(entry => !entry.startsWith('rate:')), firstStep, `${log}`);
      assert.equal(rateAt(log, firstStep), 6, `${log}`);
    });
  });
}

test('throttle: a failed screenshot read evicts the warm context without parking it and keeps the action error', async () => {
  await withSite(async ({ act, faults, site }) => {
    faults.screenshot = true;
    const result = await act({ input: async () => { throw new Error('input broke'); } });
    assert.match(result.error.message, /input broke/);
    assert.equal(result.log.includes('rate:1'), false, `${result.log}`);
    assert.equal(result.log.at(-1), 'close', `${result.log}`);
    assert.equal(site.contexts.size, 0);
  });
});

for (const [name, overrides, check] of [
  ['a successful action', {}, result => assert.ok(result.recording && !result.error)],
  ['a failed action', { input: async () => { throw new Error('input broke'); } }, result => assert.match(result.error.message, /input broke/)],
]) {
  // The test timeout fails a park without a bound, which would otherwise never return.
  test(`throttle: a park that never replies after ${name} evicts the context and returns the captured result`, { timeout: 5_000 }, async () => {
    await withSite(async ({ act, faults, site }) => {
      faults['rate:1'] = 'hang';
      const result = await act(overrides);
      check(result);
      assert.deepEqual(result.log.slice(-2), ['rate:1', 'close'], `${result.log}`);
      assert.equal(site.contexts.size, 0);
      // The bound follows the action timeout (150 ms here), not the full park bound.
      assert.ok(faults.closedAt - faults.hungAt < 1_500, `closed ${faults.closedAt - faults.hungAt} ms after the park`);
    });
  });
}

// --- First and repeat opens: a page Playwright does not own, so `Runtime` stays off (#4443) ---

const FIRST = { nav: true, fresh: true, start: '/home' };
const REPEAT = { ...FIRST, warm: true };

for (const [name, overrides] of [['first', FIRST], ['repeat', REPEAT]]) {
  test(`open page: a ${name} open never enables Runtime and creates no Playwright context`, async () => {
    await withSite(async ({ act, faults }) => {
      faults.sent = [];
      const result = await act(overrides);
      assert.equal(result.error, null);
      assert.ok(result.recording);
      assert.equal(faults.ownedContexts, undefined);
      assert.ok(faults.sent.some(([method]) => method === 'Page.navigate'));
      assert.deepEqual(faults.sent.filter(([method]) => method === 'Runtime.enable'), []);
    });
  });
}

const line = (latency, throughput) => ({ offline: false, latency, downloadThroughput: throughput, uploadThroughput: throughput });
for (const [net, expected] of [
  [undefined, [line(40, 1_250_000)]],
  ['10mbit', [line(40, 1_250_000)]],
  ['lan', [line(5, 12_500_000)]],
  ['none', []],
]) {
  test(`open page: --net ${net ?? '(default)'} sets the line of a first open and leaves a repeat open without a limit`, async () => {
    await withSite(async ({ act, faults }) => {
      const linesOf = async overrides => {
        faults.sent = [];
        assert.equal((await act(overrides)).error, null);
        return faults.sent.filter(([method]) => method === 'Network.emulateNetworkConditions').map(([, params]) => params);
      };
      assert.deepEqual(await linesOf(FIRST), expected);
      assert.deepEqual(await linesOf(REPEAT), []);
    }, { net });
  });
}

test('open page: every request reaches the origin ledger under the page context, data: URLs excepted', async () => {
  const seen = [];
  await withSite(async ({ act, faults }) => {
    faults.requests = ['http://other.test/beacon.png', 'data:image/png;base64,AA'];
    const { contextId } = await act(FIRST);
    assert.ok(seen.some(entry => entry.url === 'http://app.test/home'));
    assert.ok(seen.some(entry => entry.url === 'http://other.test/beacon.png'));
    assert.ok(!seen.some(entry => entry.url.startsWith('data:')));
    for (const entry of seen) assert.deepEqual([entry.site, entry.contextId, entry.baseURL], ['a', contextId, 'http://app.test']);
  }, { onRequest: entry => seen.push(entry) });
});

for (const [name, fault, expected, reads] of [
  ['a failed navigation', { goto: true }, /goto failed/, true],
  ['a navigation the network refused', { errorText: 'net::ERR_CONNECTION_REFUSED' }, /net::ERR_CONNECTION_REFUSED/, true],
  ['a stop timeout', { neverStarts: true }, /stop timeout/, true],
  ['a trace that cannot be stopped', { 'trace-end': true }, /trace-end failed/, true],
  ['a page crash', { crashOn: 'Tracing.start' }, /page crashed/, false],
  ['a lost session', { loseOn: 'Tracing.start' }, /session lost/, false],
  ['a session lost after the trace end replied', { loseAfterEnd: true }, /session lost/, false],
]) {
  test(`open page: ${name} keeps the reason and leaves no context behind`, { timeout: 5_000 }, async () => {
    await withSite(async ({ act, faults }) => {
      Object.assign(faults, fault);
      const result = await act(FIRST);
      assert.match(result.error.message, expected);
      assert.equal(result.recording, null);
      assert.equal(result.pageText, reads ? 'raw body' : null);
      assert.deepEqual(result.errors, reads ? ['Error: in-page'] : []);
      assert.equal(result.screenshot !== null, reads);
      assert.equal(result.log.at(-1), 'close', `${result.log}`);
      assert.equal(result.detached, true);
    });
  });
}

test('open page: failure diagnostics that never reply are bounded and keep the action error', { timeout: 5_000 }, async () => {
  await withSite(async ({ act, faults }) => {
    Object.assign(faults, { neverStarts: true, 'Page.captureScreenshot': 'silent' });
    const result = await act(FIRST);
    assert.match(result.error.message, /stop timeout/);
    assert.equal(result.screenshot, null);
    assert.equal(result.log.at(-1), 'close');
  });
});

test('open page: script errors come before browser log errors, so refused data requests cannot push them out', async () => {
  await withSite(async ({ act, faults }) => {
    faults.logError = 'status of 404';
    assert.deepEqual((await act(FIRST)).errors, ['Error: in-page', 'status of 404']);
  });
});

for (const [name, fault, expected] of [
  ['page setup', { 'Page.enable': 'refused' }, /Page\.enable refused/],
  ['trace session', { 'rate:6': true }, /rate:6 failed/],
]) {
  test(`open page: a ${name} command that fails disposes the half-open context`, async () => {
    await withSite(async ({ act, faults, log }) => {
      Object.assign(faults, fault);
      await assert.rejects(() => act(FIRST), expected);
      assert.deepEqual(log.slice(-2), ['close', 'detach']);
    });
  });
}

test('warm context: an action leaves no error listener on the page it hands on', async () => {
  await withSite(async ({ act, faults }) => {
    await act();
    await act();
    assert.equal(faults.listeners, 0);
  });
});

test('open page: a site taken for a mock build that asks for the bootstrap fails at once with the reason', async () => {
  await withSite(async ({ act, faults }) => {
    Object.assign(faults, { neverStarts: true, requests: ['http://app.test/api/v1/platform/bootstrap'] });
    const result = await act(FIRST);
    assert.match(result.error.message, /site a .*production build/);
    assert.equal(result.log.at(-1), 'close');
  });
});

const BOOTSTRAP = 'http://app.test/api/v1/platform/bootstrap';
for (const [kind, overrides] of [['document', FIRST], ['Playwright', {}]]) {
  test(`build identity: a ${kind} page fails when what its app asks for contradicts the site's build`, async () => {
    for (const [build, requests, expected] of [
      ['mock', [], null],
      ['mock', [BOOTSTRAP], /site a .*mock build.*production build/],
      ['production', [BOOTSTRAP], null],
      ['production', [], /site a .*production build.*mock build/],
    ]) {
      await withSite(async ({ act, faults }) => {
        faults.requests = requests;
        const { error, recording } = await act(overrides);
        if (expected) assert.match(error?.message ?? 'no error', expected, `${build} ${requests}`);
        else assert.equal(error, null, `${build} ${requests}`);
        assert.equal(recording === null, expected !== null);
      }, { build });
    }
  });
}

test('build identity: a warm context keeps what its app asked for in an earlier action', async () => {
  await withSite(async ({ act, faults }) => {
    faults.requests = [BOOTSTRAP];
    assert.equal((await act()).error, null);
    faults.requests = [];
    assert.equal((await act()).error, null);
  }, { build: 'production' });
});

// --- The effect of an action: an input that changes nothing is a failure, never a time (#4493) ---

const PANEL = { css: '[data-panel]' };
const SHOWS = { done: 'settle', effect: { expected: 'the panel on screen', shows: PANEL } };
const pressed = log => log.filter(entry => entry === 'input').length;

test('effect: an input that lands without its effect fails once with the action and what was expected', async () => {
  await withSite(async ({ act, faults, site }) => {
    faults.present = () => false;
    const { error, recording, log } = await act(SHOWS);
    assert.match(error?.message ?? 'no error', /^a\.test: .*the panel on screen/);
    assert.equal(recording, null);
    assert.equal(pressed(log), 1);
    // The page answered, so it is parked and kept like after any other failed action.
    assert.equal(log.at(-1), 'rate:1');
    assert.equal(site.contexts.size, 1);
  });
});

test('effect: one that shows only some reads after the stop still passes', async () => {
  await withSite(async ({ act, faults }) => {
    let readsAfter = 0;
    faults.present = () => faults.ended && ++readsAfter > 2;
    const { error, recording } = await act({ ...SHOWS, input: async () => { faults.ended = true; } });
    assert.equal(error, null);
    assert.ok(recording);
  });
});

for (const [name, overrides] of [
  ['an effect', SHOWS],
  ['a named end', { done: PANEL }],
  ['a first answer', { done: 'settle', first: PANEL }],
]) {
  test(`effect: ${name} that is already true before the input fails before the input`, async () => {
    await withSite(async ({ act, faults }) => {
      faults.present = () => true;
      const { error, recording, log } = await act(overrides);
      assert.match(error?.message ?? 'no error', /^a\.test: already true before the input: /);
      assert.equal(recording, null);
      assert.equal(pressed(log), 0);
    });
  });
}

test('effect: a setup that is still finishing is waited for', async () => {
  await withSite(async ({ act, faults }) => {
    let reads = 0;
    faults.present = () => ++reads <= 2;
    const { error, absentBefore } = await act({ done: PANEL });
    assert.equal(error, null);
    assert.equal(absentBefore, true);
  });
});

test('effect: a value that ends as it began fails; one that moved passes', async () => {
  await withSite(async ({ act }) => {
    let height = 445;
    const effect = { expected: 'another row height', changes: async () => height };
    const still = await act({ done: 'settle', effect });
    assert.match(still.error?.message ?? 'no error', /^a\.test: .*another row height/);
    assert.equal(still.recording, null);
    const moved = await act({ done: 'settle', effect, input: async () => { height = 505; } });
    assert.equal(moved.error, null);
    assert.ok(moved.recording);
  });
});

test('effect: a value still moving from the setup is not taken as the start value', async () => {
  await withSite(async ({ act }) => {
    const settling = [1, 2, 3];
    const { error } = await act({ done: 'settle', effect: { expected: 'another value', changes: async () => settling.shift() ?? 3 } });
    assert.match(error?.message ?? 'no error', /another value/);
  });
});

test('effect: every read is before the trace starts or after it ended', async () => {
  for (const effect of [SHOWS.effect, { expected: 'another value', changes: null }]) {
    await withSite(async ({ act, faults, log }) => {
      let done = false;
      const read = value => { log.push('read'); return value; };
      faults.onTraceStart = () => log.push('trace-start');
      faults.present = () => read(done);
      const { error, log: steps } = await act({
        done: 'settle', effect: effect.shows ? effect : { ...effect, changes: async () => read(done) }, input: async () => { done = true; },
      });
      assert.equal(error, null);
      const [from, to] = [steps.indexOf('trace-start'), steps.indexOf('trace-end')];
      assert.ok(steps.slice(0, from).includes('read') && steps.slice(to).includes('read'), `${steps}`);
      assert.equal(steps.slice(from, to).includes('read'), false, `${steps}`);
    });
  }
});

test('effect: a failed read is the action\'s own failure, not a locator failure that would be tried again', async () => {
  await withSite(async ({ act }) => {
    let input = false;
    const changes = async () => { if (input) throw new Error('locator.getAttribute: Timeout'); return 1; };
    const { error } = await act({ done: 'settle', effect: { expected: 'another value', changes }, input: async () => { input = true; } });
    assert.match(error?.message ?? 'no error', /^a\.test: .*another value.*locator\.getAttribute/);
  });
});

for (const [name, answerAt, passes] of [['just inside', 11_970, true], ['just after', 12_030, false]]) {
  test(`effect: an answer ${name} the attempt's deadline, with the stop and the trace drain on the same clock`, async t => {
    await withSite(async ({ act, faults, site }) => {
      site.options.timeout = 12_000;
      let sinceInput = null;
      faults.present = () => sinceInput !== null && sinceInput >= answerAt;
      const { error, recording } = await act({ ...SHOWS, input: async () => {
        t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
        sinceInput = 0;
        faults.spend = ms => { sinceInput += ms; t.mock.timers.tick(ms); };
      } });
      if (passes) { assert.equal(error, null); assert.ok(recording); return; }
      assert.match(error?.message ?? 'no error', /^a\.test: the input had no effect/);
      assert.equal(recording, null);
      assert.equal(sinceInput, 12_000);
    });
  });
}

for (const [name, rows, overrides, passes] of [
  ['no row', 0, SHOWS, false],
  ['no row, on an action with a named end only,', 0, { done: PANEL }, false],
  ['no row, declared as the expected end,', 0, { ...SHOWS, endsEmpty: true }, true],
  ['one row', 1, SHOWS, true],
]) {
  test(`effect: a region with ${name} ${passes ? 'records' : 'fails with the action and the region'}`, async () => {
    await withSite(async ({ act, faults }) => {
      let done = false;
      faults.present = () => done;
      faults.emptyRegion = () => (rows === 0 ? 'table «events» without a row' : null);
      const { error, recording } = await act({ ...overrides, input: async () => { done = true; } });
      if (passes) { assert.equal(error, null); assert.ok(recording); return; }
      assert.match(error?.message ?? 'no error', /^a\.test: .*table «events» without a row/);
      assert.equal(recording, null);
    });
  });
}

test('effect: rows that come after the effect are waited for, and read only after the trace', async () => {
  await withSite(async ({ act, faults, log }) => {
    let done = false, reads = 0;
    faults.present = () => done;
    faults.emptyRegion = () => { log.push('rows'); return ++reads > 2 ? null : 'table «events» without a row'; };
    const { error, log: steps } = await act({ ...SHOWS, input: async () => { done = true; } });
    assert.equal(error, null);
    assert.equal(reads, 3);
    assert.ok(steps.indexOf('rows') > steps.indexOf('trace-end'), `${steps}`);
  });
});

test('effect: an action that ends on arriving at a screen makes no claim about its data', async () => {
  await withSite(async ({ act, faults }) => {
    let done = false;
    faults.present = () => done;
    faults.emptyRegion = () => 'notice «no server»';
    const { error } = await act({ done: 'settle', first: PANEL, input: async () => { done = true; } });
    assert.equal(error, null);
  });
});

test('effect: a stop timeout names the action and what it waited for', async () => {
  await withSite(async ({ act, faults }) => {
    faults.neverStarts = true;
    assert.match((await act()).error.message, /^a\.test: .*"role":"dialog".*stop timeout/);
    assert.match((await act({ done: null, download: true })).error.message, /^a\.test: .*file download.*stop timeout/);
  });
});
