// Real-Chromium contract check for the trace-based benchmark (#4443).
// Verifies the event shapes and known synthetic-page values at CPU 1x and 6x (guards Playwright/Chromium bumps).
//
//   node apps/platform-e2e/scripts/perf/trace-contract.mjs
//   node apps/platform-e2e/scripts/perf/trace-contract.mjs --cpu 1,6
//   node apps/platform-e2e/scripts/perf/trace-contract.mjs --write-fixtures
//
// With --write-fixtures, records raw traces from real Chromium on synthetic pages into ./fixtures/*.json.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = join(here, 'fixtures');

export const TRACE_CATEGORIES = [
  'devtools.timeline',
  'disabled-by-default-devtools.timeline',
  'disabled-by-default-devtools.timeline.frame',
  'blink.user_timing',
  'loading',
].join(',');

export const PROFILE_CATEGORIES = [
  TRACE_CATEGORIES,
  'v8.execute',
  'disabled-by-default-v8.cpu_profiler',
].join(',');

const DISCRETE_HTML = `<!doctype html>
<title>synthetic discrete</title>
<main>
  <h1>synthetic</h1>
  <button id="go">go</button>
  <div id="out"><p id="below">below</p></div>
</main>
<script>
  let loop = false;
  const tick = () => { if (loop) requestAnimationFrame(tick); };
  document.getElementById('go').addEventListener('pointerdown', () => {
    performance.mark('ap:t0');
    loop = true;
    requestAnimationFrame(tick);
  }, true);
  document.getElementById('go').addEventListener('click', () => {
    // 80 ms timer that mutates DOM and marks first/change/done
    setTimeout(() => {
      const el = document.createElement('p');
      el.textContent = 'late';
      document.getElementById('out').append(el);
      performance.mark('ap:change');
      performance.mark('ap:done');
    }, 80);
    // 350 ms timer cancelled at 120 ms
    const cancelled = setTimeout(() => {}, 350);
    setTimeout(() => clearTimeout(cancelled), 120);
    // One fetch that prepends a tall node to cause a layout shift
    fetch('/data.json').then(r => r.text()).then(text => {
      const el = document.createElement('div');
      el.textContent = text.slice(0, 8);
      el.style.height = '200px';
      document.getElementById('out').prepend(el);
      performance.mark('ap:first');
      performance.mark('ap:change');
    });
    // 30 ms synchronous busy handler
    const end = performance.now() + 30;
    while (performance.now() < end) { /* busy */ }
  });
</script>`;

const WINDOW_HTML = `<!doctype html>
<title>synthetic window</title>
<main>
  <h1>window</h1>
  <div id="out">box</div>
</main>
<script>
  window.__runWindow = () => {
    let loop = true;
    const tick = () => { if (loop) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    performance.mark('ap:t0');
    // 80 ms timer that spans the 200 ms window end (scheduled at +160 ms)
    setTimeout(() => {
      setTimeout(() => {
        document.getElementById('out').textContent = 'after';
        performance.mark('ap:change');
      }, 80);
    }, 160);
    // 30 ms busy work inside window
    const end = performance.now() + 30;
    while (performance.now() < end) { /* busy */ }
    setTimeout(() => { loop = false; }, 350);
  };
</script>`;

const CONTINUOUS_HTML = `<!doctype html>
<title>synthetic continuous</title>
<main>
  <h1>continuous</h1>
  <button id="drag">drag</button>
  <div id="box" style="width:100px;height:40px;background:#ccc"></div>
</main>
<script>
  let loop = false;
  const tick = () => { if (loop) requestAnimationFrame(tick); };
  document.getElementById('drag').addEventListener('pointerdown', () => {
    performance.mark('ap:t0');
    loop = true;
    requestAnimationFrame(tick);
    let step = 0;
    const id = setInterval(() => {
      step += 1;
      document.getElementById('box').style.transform = 'translateX(' + (step * 4) + 'px)';
      if (step >= 6) {
        clearInterval(id);
        performance.mark('ap:closed');
      }
    }, 25);
  }, true);
</script>`;

const NAV_HTML = `<!doctype html>
<title>synthetic nav</title>
<main>
  <h1>nav loaded</h1>
  <div id="out"></div>
</main>
<script>
  let loop = true;
  const tick = () => { if (loop) requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  fetch('/data.json').then(r => r.text()).then(() => {
    const el = document.createElement('p');
    el.textContent = 'fetched';
    document.getElementById('out').append(el);
    performance.mark('ap:first');
    performance.mark('ap:change');
  });
  setTimeout(() => {
    const el = document.createElement('p');
    el.textContent = 'settled';
    document.getElementById('out').append(el);
    performance.mark('ap:change');
    performance.mark('ap:done');
    setTimeout(() => { loop = false; }, 450);
  }, 80);
</script>`;

function startSyntheticServer() {
  const server = createServer((req, res) => {
    if (req.url === '/data.json') {
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ rows: 'x'.repeat(4000) }));
      }, 60);
      return;
    }
    if (req.url === '/window') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(WINDOW_HTML); return; }
    if (req.url === '/continuous') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(CONTINUOUS_HTML); return; }
    if (req.url?.startsWith('/nav')) {
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(NAV_HTML);
      }, 50);
      return;
    }
    if (req.url === '/blank') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><title>blank</title>'); return; }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(DISCRETE_HTML);
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(done => server.close(done)) });
    });
  });
}

const TRACE_START_TIMEOUT_MS = 15_000;
const TRACE_END_TIMEOUT_MS = 15_000;
const EVAL_TIMEOUT_MS = 10_000;
const CLEANUP_TIMEOUT_MS = 5_000;

const raceWithDeadline = (promise, remainingMs, onTimeout) => {
  if (remainingMs <= 0) return Promise.reject(onTimeout());
  let timer;
  return new Promise((resolvePromise, rejectPromise) => {
    timer = setTimeout(() => rejectPromise(onTimeout()), remainingMs);
    promise.then(
      value => { clearTimeout(timer); resolvePromise(value); },
      error => { clearTimeout(timer); rejectPromise(error); },
    );
  });
};

const closeBounded = (target, timeoutMs = CLEANUP_TIMEOUT_MS, label = 'close') => raceWithDeadline(
  Promise.resolve().then(() => target.close()),
  timeoutMs,
  () => new Error(`${label} timeout after ${timeoutMs} ms`),
);

const stepBounded = (promise, label, timeoutMs = EVAL_TIMEOUT_MS) => raceWithDeadline(
  Promise.resolve().then(() => promise),
  timeoutMs,
  () => new Error(`${label} timeout after ${timeoutMs} ms`),
);

const evalBounded = (page, fn, timeoutMs = EVAL_TIMEOUT_MS) => stepBounded(page.evaluate(fn), 'page.evaluate', timeoutMs);

async function captureTrace(cdp, categories, fn, timeoutMs = TRACE_END_TIMEOUT_MS) {
  const events = [];
  const onData = ({ value }) => events.push(...value);
  cdp.on('Tracing.dataCollected', onData);
  const complete = new Promise(done => cdp.once('Tracing.tracingComplete', done));
  let startAttempted = false;
  let stopped = false;
  try {
    startAttempted = true;
    await raceWithDeadline(
      Promise.resolve().then(() => cdp.send('Tracing.start', { categories, transferMode: 'ReportEvents' })),
      TRACE_START_TIMEOUT_MS,
      () => new Error(`Tracing.start timeout after ${TRACE_START_TIMEOUT_MS} ms`),
    );
    const result = await fn();
    const endStart = performance.now();
    const deadline = endStart + timeoutMs;
    const remaining = () => Math.max(0, deadline - performance.now());
    await raceWithDeadline(
      cdp.send('Tracing.end'),
      remaining(),
      () => new Error(`Tracing.end timeout after ${timeoutMs} ms`),
    );
    const meta = await raceWithDeadline(
      complete,
      remaining(),
      () => new Error(`Tracing.tracingComplete timeout after ${timeoutMs} ms`),
    );
    stopped = true;
    const traceEndMs = Math.round((performance.now() - endStart) * 10) / 10;
    return { events, meta: { dataLossOccurred: Boolean(meta?.dataLossOccurred), traceEndMs, eventCount: events.length, ...result } };
  } catch (error) {
    if (startAttempted && !stopped) {
      const cleanupDeadline = performance.now() + CLEANUP_TIMEOUT_MS;
      const cleanupRemaining = () => Math.max(0, cleanupDeadline - performance.now());
      await raceWithDeadline(
        Promise.resolve().then(() => cdp.send('Tracing.end')),
        cleanupRemaining(),
        () => new Error(`Tracing.end cleanup timeout after ${CLEANUP_TIMEOUT_MS} ms`),
      ).catch(() => {});
      await raceWithDeadline(
        complete,
        cleanupRemaining(),
        () => new Error(`Tracing.tracingComplete cleanup timeout after ${CLEANUP_TIMEOUT_MS} ms`),
      ).catch(() => {});
    }
    throw error;
  } finally {
    cdp.off('Tracing.dataCollected', onData);
  }
}

async function recordScenario(browser, origin, scenario, cpu, categories) {
  const context = await stepBounded(
    browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR' }),
    'browser.newContext',
  );
  try {
    if (scenario === 'nav') {
      await stepBounded(
        context.addInitScript(() => {
          if (location.pathname === '/nav') {
            performance.mark('ap:t0', { startTime: 0 });
          }
        }),
        'context.addInitScript',
      );
    }
    const page = await stepBounded(context.newPage(), 'context.newPage');
    const cdp = await stepBounded(context.newCDPSession(page), 'context.newCDPSession');
    await stepBounded(cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu }), 'Emulation.setCPUThrottlingRate');

    let recording;
    if (scenario === 'discrete') {
      await stepBounded(page.goto(`${origin}/`), 'page.goto');
      await stepBounded(page.waitForTimeout(100), 'page.waitForTimeout');
      recording = await captureTrace(cdp, categories, async () => {
        await evalBounded(page, () => performance.mark('ap:rec'));
        await stepBounded(page.waitForTimeout(380), 'page.waitForTimeout');
        await stepBounded(page.click('#go'), 'page.click');
        await stepBounded(page.waitForTimeout(650), 'page.waitForTimeout');
        await evalBounded(page, () => performance.mark('ap:stop'));
        return { actionId: 'synthetic.discrete', kind: 'discrete', url: `${origin}/`, cpu };
      });
    } else if (scenario === 'window') {
      await stepBounded(page.goto(`${origin}/window`), 'page.goto');
      await stepBounded(page.waitForTimeout(100), 'page.waitForTimeout');
      recording = await captureTrace(cdp, categories, async () => {
        await evalBounded(page, () => performance.mark('ap:rec'));
        await stepBounded(page.waitForTimeout(380), 'page.waitForTimeout');
        await evalBounded(page, () => window.__runWindow());
        await stepBounded(page.waitForTimeout(320), 'page.waitForTimeout');
        await evalBounded(page, () => performance.mark('ap:stop'));
        return { actionId: 'synthetic.window', kind: 'window', windowMs: 200, url: `${origin}/window`, cpu };
      });
    } else if (scenario === 'continuous') {
      await stepBounded(page.goto(`${origin}/continuous`), 'page.goto');
      await stepBounded(page.waitForTimeout(100), 'page.waitForTimeout');
      recording = await captureTrace(cdp, categories, async () => {
        await evalBounded(page, () => performance.mark('ap:rec'));
        await stepBounded(page.waitForTimeout(380), 'page.waitForTimeout');
        await stepBounded(page.click('#drag'), 'page.click');
        await stepBounded(page.waitForTimeout(300), 'page.waitForTimeout');
        await evalBounded(page, () => performance.mark('ap:stop'));
        return { actionId: 'synthetic.continuous', kind: 'continuous', url: `${origin}/continuous`, cpu };
      });
    } else if (scenario === 'nav') {
      await stepBounded(page.goto(`${origin}/blank`), 'page.goto');
      recording = await captureTrace(cdp, categories, async () => {
        await stepBounded(page.goto(`${origin}/nav`, { waitUntil: 'commit' }), 'page.goto');
        await stepBounded(page.waitForTimeout(650), 'page.waitForTimeout');
        await evalBounded(page, () => performance.mark('ap:stop'));
        return { actionId: 'synthetic.nav', kind: 'nav', url: `${origin}/nav`, cpu };
      });
    } else {
      throw new Error(`unknown scenario: ${scenario}`);
    }
    return recording;
  } finally {
    await closeBounded(context, CLEANUP_TIMEOUT_MS, 'context.close').catch(() => {});
  }
}

function checkRawEventShapes(recording, scenario) {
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

async function main() {
  const { values } = parseArgs({ options: {
    cpu: { type: 'string' },
    'write-fixtures': { type: 'boolean' },
    profile: { type: 'boolean' },
    'shapes-only': { type: 'boolean' },
  } });
  const cpus = (values.cpu ?? '1,6').split(',').map(Number);
  const categories = values.profile ? PROFILE_CATEGORIES : TRACE_CATEGORIES;
  const server = await startSyntheticServer();
  let browser = null;
  let analyze = null;
  try {
    browser = await chromium.launch();
    if (!values['shapes-only']) {
      try {
        ({ analyze } = await import('./analyze.mjs'));
      } catch {
        console.error('trace-contract: analyze.mjs not found (red until implemented)');
        process.exitCode = 1;
        return;
      }
    }
    console.log(`chromium ${browser.version()} cpus=${cpus.join(',')} categories=${values.profile ? 'profile' : 'default'}`);
    if (values['write-fixtures']) await mkdir(FIXTURES_DIR, { recursive: true });
    for (const cpu of cpus) {
      for (const scenario of ['discrete', 'window', 'continuous', 'nav']) {
        const recording = await recordScenario(browser, server.url, scenario, cpu, categories);
        checkRawEventShapes(recording, scenario);
        if (values['write-fixtures'] && cpu === 1) {
          const outPath = join(FIXTURES_DIR, `${scenario}.json`);
          await writeFile(outPath, JSON.stringify(recording));
          console.log(`wrote fixture ${outPath} (${recording.events.length} events, ${(JSON.stringify(recording).length / 1024).toFixed(1)} KB)`);
        }
        let summary = `events=${recording.events.length} traceEndMs=${recording.meta.traceEndMs}`;
        const profileChunks = recording.events.filter(e => e.name === 'ProfileChunk').length;
        if (values.profile) summary += ` profileChunks=${profileChunks}`;
        if (analyze) {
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
          if (values.profile) {
            assert.ok(profileChunks > 0, `${scenario}: missing ProfileChunk events with --profile`);
            assert.ok(result.cpu > 0, `${scenario}: expected cpu > 0 from ProfileChunk, got ${result.cpu}`);
            summary += ` cpu=${result.cpu}`;
          }
          summary += ` done=${result.done} busy=${result.busy} longest=${result.longestTask} shift=${result.shift} req=${result.requests} kb=${result.kb}`;
        }
        console.log(`PASS cpu=${cpu} ${scenario.padEnd(10)} ${summary}`);
      }
    }
  } finally {
    if (browser) await closeBounded(browser, CLEANUP_TIMEOUT_MS, 'browser.close').catch(() => {});
    await closeBounded(server, CLEANUP_TIMEOUT_MS, 'server.close').catch(() => {});
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(err => {
    console.error(err);
    process.exitCode = 1;
  });
}
