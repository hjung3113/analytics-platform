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
    on() {},
    off() {},
    setDefaultTimeout() {},
    url: () => 'http://app.test/home',
    goto: () => step('goto'),
    route: () => step('route'),
    unroute: async () => {},
    getByRole: () => ({ getByRole: () => ({ first: () => ({ waitFor: async () => {} }) }) }),
    locator: () => ({ innerText: async () => { await step('page-text'); return 'body'; } }),
    waitForTimeout: ms => new Promise(done => setTimeout(done, Math.min(ms, 20))),
    screenshot: () => step('screenshot'),
    async evaluate(fn) {
      const source = String(fn);
      if (source.includes('__perfProbe?.status')) {
        const t0 = faults.neverStarts ? null : 0;
        return { status: { t0, first: 10, done: 20, lastChange: 20, closed: null }, now: 500 };
      }
      return source.includes('document.querySelector') ? 10 : false;
    },
  };
  return {
    async newContext() {
      let traced = null;
      const cdp = {
        on() {},
        once: (_event, done) => { traced = done; },
        async send(method, params) {
          if (method === 'Emulation.setCPUThrottlingRate') return step(`rate:${params.rate}`);
          if (method === 'Tracing.end') { await step('trace-end'); traced({ dataLossOccurred: false }); }
          return undefined;
        },
      };
      return {
        on() {},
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

async function withSite(run) {
  const dir = mkdtempSync(join(tmpdir(), 'perf-throttle-'));
  const log = [];
  const faults = {};
  const options = { cpu: 6, profile: false, timeout: 150, out: dir };
  const site = new Site({ name: 'a', target: 'http://app.test' }, makeFakeBrowser(log, faults), options);
  const act = async (overrides = {}) => {
    log.length = 0;
    const action = { id: 'a.test', done: { role: 'dialog' }, input: async () => { log.push('input'); }, ...overrides };
    const result = await recordAction(site, action, { round: 1, repeat: 1, attemptId: 1 });
    return { ...result, log: [...log] };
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
