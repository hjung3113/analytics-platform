// Isolated worker for the real-Chromium trace contract check (#4443, design §7).
// Reuses `TraceSession`, `TRACE_CATEGORIES`, and `PROFILE_CATEGORIES` from `record.mjs`.
// Plain `await` and `try/finally` only; no deadline-race wrappers and no swallowed close errors.
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { LOCALE, VIEWPORT } from './conditions.mjs';
import { TraceSession, guardedLaunchOptions } from './record.mjs';
import { serve } from './worker-host.mjs';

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

function defaultStartSyntheticServer() {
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
  return new Promise(resolvePromise => {
    server.listen(0, '127.0.0.1', () => {
      resolvePromise({ url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(done => server.close(done)) });
    });
  });
}

async function runScenario({ browser, origin, scenario, cpu, profile, sessionFactory }) {
  const context = await browser.newContext({ viewport: VIEWPORT, locale: LOCALE });
  let primaryError = null;
  let recording = null;
  try {
    if (scenario === 'nav') {
      await context.addInitScript(() => {
        if (location.pathname === '/nav') {
          performance.mark('ap:t0', { startTime: 0 });
        }
      });
    }
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    const session = sessionFactory(page, cdp, { cpu, profile });
    await session.init({ line: 'none' });

    let meta;
    if (scenario === 'discrete') {
      await page.goto(`${origin}/`);
      await page.waitForTimeout(100);
      await session.startTrace();
      await page.evaluate(() => performance.mark('ap:rec'));
      await page.waitForTimeout(380);
      await page.click('#go');
      await page.waitForTimeout(650);
      await page.evaluate(() => performance.mark('ap:stop'));
      meta = { actionId: 'synthetic.discrete', kind: 'discrete', url: `${origin}/`, cpu };
    } else if (scenario === 'window') {
      await page.goto(`${origin}/window`);
      await page.waitForTimeout(100);
      await session.startTrace();
      await page.evaluate(() => performance.mark('ap:rec'));
      await page.waitForTimeout(380);
      await page.evaluate(() => window.__runWindow());
      await page.waitForTimeout(320);
      await page.evaluate(() => performance.mark('ap:stop'));
      meta = { actionId: 'synthetic.window', kind: 'window', windowMs: 200, url: `${origin}/window`, cpu };
    } else if (scenario === 'continuous') {
      await page.goto(`${origin}/continuous`);
      await page.waitForTimeout(100);
      await session.startTrace();
      await page.evaluate(() => performance.mark('ap:rec'));
      await page.waitForTimeout(380);
      await page.click('#drag');
      await page.waitForTimeout(300);
      await page.evaluate(() => performance.mark('ap:stop'));
      meta = { actionId: 'synthetic.continuous', kind: 'continuous', url: `${origin}/continuous`, cpu };
    } else if (scenario === 'nav') {
      await page.goto(`${origin}/blank`);
      await session.startTrace();
      await page.goto(`${origin}/nav`, { waitUntil: 'commit' });
      await page.waitForTimeout(650);
      await page.evaluate(() => performance.mark('ap:stop'));
      meta = { actionId: 'synthetic.nav', kind: 'nav', url: `${origin}/nav`, cpu };
    } else {
      throw new Error(`unknown scenario: ${scenario}`);
    }
    const traced = await session.stopTrace();
    recording = {
      events: traced.events,
      meta: {
        dataLossOccurred: traced.dataLossOccurred,
        traceEndMs: traced.traceEndMs,
        eventCount: traced.eventCount,
        ...meta,
      },
    };
  } catch (error) {
    primaryError = error;
  } finally {
    try {
      await context.close();
    } catch (closeError) {
      if (!primaryError) throw closeError;
      throw new Error(`${primaryError.message}; cleanup failed: ${closeError.message}`);
    }
  }
  if (primaryError) throw primaryError;
  return recording;
}

export function createContractHandlers(deps = {}) {
  const {
    launch = () => chromium.launch(guardedLaunchOptions(chromium)),
    startServer = defaultStartSyntheticServer,
    sessionFactory = (page, cdp, opts) => new TraceSession(page, cdp, opts),
  } = deps;

  let server = null;
  let browser = null;
  let profile = false;

  return {
    async open({ profile: useProfile = false } = {}) {
      profile = Boolean(useProfile);
      server = await startServer();
      browser = await launch();
      return { url: server.url, version: typeof browser.version === 'function' ? browser.version() : 'unknown' };
    },

    async scenario({ scenario, cpu }) {
      if (!browser || !server) throw new Error('contract worker not opened');
      const recording = await runScenario({ browser, origin: server.url, scenario, cpu, profile, sessionFactory });
      return { recording };
    },

    async close() {
      let firstError = null;
      if (browser) {
        const target = browser;
        browser = null;
        try {
          await target.close();
        } catch (error) {
          firstError ??= error;
        }
      }
      if (server) {
        const target = server;
        server = null;
        try {
          await target.close();
        } catch (error) {
          firstError ??= error;
        }
      }
      if (firstError) throw firstError;
      return { closed: true };
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  serve(createContractHandlers());
}
