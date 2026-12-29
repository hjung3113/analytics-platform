/**
 * Times the shipped Timeline + paired time scatter before and after a change, step by step in one browser (#4934).
 *   node apps/platform-e2e/scripts/timeline-pair/run.mjs [--before=<path-to-other-checkout>]
 * Per dataset (even, fab) and gesture (zoom, pan, select), reports in ms (n, p50, p95 and paired after-before diff p25/p50/p75):
 *   task          — CDP Performance.getMetrics TaskDuration delta from just before the first input to the frame after the last (all main-thread work).
 *   script        — CDP Performance.getMetrics ScriptDuration delta over the same interval (main-thread JS only).
 *   longest frame — largest single-frame requestAnimationFrame callback total in the step.
 *   settle        — (zoom only) duration of the 150 ms settle timer callback.
 * Leaves out GPU and compositor time (off-main-thread raster, compositing and presentation).
 * Not in CI and has no pass mark: timings depend on host CPU, thermal state and background load.
 */
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { loadavg } from 'node:os';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { checkData } from './data-check.mjs';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const fixtureDir = join(root, 'apps/platform-web/src/dev/fixtures/timeline-pair');
const FIXTURE_FILES = ['index.html', 'style.css', 'main.tsx', 'data.ts', 'vite.config.ts'];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const DATASETS = ['even', 'fab'], STEPS = 30, WARMUP = 1, DRAG_MOVES = 8;
const METRICS = [['task', 'task(ms)'], ['script', 'script(ms)'], ['longestFrame', 'longest frame(ms)']];

const fail = message => { console.error(message); process.exit(1); };
let beforeRoot = null;
for (const arg of process.argv.slice(2)) {
  if (!arg.startsWith('--before=')) fail(`Unknown argument: ${arg}`);
  if (beforeRoot !== null) fail('Duplicate --before argument');
  beforeRoot = arg.slice('--before='.length);
  if (!beforeRoot) fail('Missing path for --before=');
}
const checkCheckout = (dir, label) => {
  const abs = resolve(dir), web = join(abs, 'apps/platform-web');
  if (!existsSync(abs) || !existsSync(join(web, 'package.json'))) fail(`${label} checkout path not found: ${dir}`);
  if (!existsSync(join(web, 'node_modules/vite/package.json'))) fail(`${label} checkout has no installed packages: ${dir}`);
  return abs;
};
const afterRoot = checkCheckout(root, 'Current');
if (beforeRoot !== null) beforeRoot = checkCheckout(beforeRoot, '--before');

const t0 = performance.now(), loadStart = loadavg();
checkData();
const checkSec = (performance.now() - t0) / 1000;

const buildSide = (checkoutRoot, tag, stageOnly) => new Promise((done, reject) => {
  const web = join(checkoutRoot, 'apps/platform-web');
  const outDir = join(web, 'node_modules', tag === 'before' ? '.timeline-pair-before' : '.timeline-pair');
  let configPath = join(fixtureDir, 'vite.config.ts');
  if (stageOnly) {
    // Keep the other checkout clean: stage only inside its gitignored apps/platform-web/node_modules/.
    const stageDir = join(web, 'node_modules/.timeline-pair-before-src');
    mkdirSync(stageDir, { recursive: true });
    for (const file of FIXTURE_FILES) cpSync(join(fixtureDir, file), join(stageDir, file));
    configPath = join(stageDir, 'vite.config.ts');
  }
  const child = spawn('pnpm', ['exec', 'vite', 'build', '--config', configPath], {
    cwd: web, env: { ...process.env, TIMELINE_PAIR_OUT: outDir }, stdio: ['ignore', 'ignore', 'pipe'],
  });
  let err = '';
  child.stderr.on('data', chunk => { err += chunk; });
  child.on('error', reject);
  child.on('close', code => code === 0 ? done({ name: tag, dist: outDir }) : reject(new Error(`vite build (${tag}) failed: ${err.trim()}`)));
});

const span = r => r ? r[1] - r[0] : 0;
const samePair = (a, b) => Boolean(a && b && Math.abs(a[0] - b[0]) < 1 && Math.abs(a[1] - b[1]) < 1);
const resetView = page => page.evaluate(() => { window.timelinePair.setView(null); return window.timelinePair.waitFrame(); });
const drag = async (page, x1, x2, y, shift) => {
  await page.mouse.move(x1, y);
  if (shift) await page.keyboard.down('Shift');
  await page.mouse.down();
  for (let i = 1; i <= DRAG_MOVES; i++) {
    // Queue the frame waiter before the move so it catches the same frame that handles the move.
    const frame = page.evaluate(() => window.timelinePair.waitFrame());
    await page.mouse.move(x1 + ((x2 - x1) * i) / DRAG_MOVES, y);
    await frame;
  }
  await page.mouse.up();
  if (shift) await page.keyboard.up('Shift');
  await page.evaluate(() => window.timelinePair.waitFrame());
};

/** Each entry sends real input to the plot and proves the gesture changed what it is named for. */
const GESTURES = [
  {
    name: 'zoom', settle: true, prepare: resetView,
    run: async (page, box, dir) => {
      const settled = page.evaluate(() => window.timelinePair.waitSettled());
      await page.mouse.move(box.x + Math.round(box.width * 0.55), box.y + 80);
      await page.keyboard.down('Control'); await page.mouse.wheel(0, dir ? 120 : -120); await page.keyboard.up('Control');
      await settled;
    },
    check: (a, b) => Boolean(a.time && b.time && Math.abs(span(b.time) - span(a.time)) > 1),
  },
  {
    name: 'pan', settle: false,
    prepare: page => page.evaluate(() => { const [s, e] = window.timelinePair.domain, l = e - s; window.timelinePair.setView([s + l * 0.25, s + l * 0.75]); return window.timelinePair.waitFrame(); }),
    run: (page, box, dir) => drag(page, box.x + 560, box.x + 560 + (dir ? 120 : -120), box.y + 80, true),
    check: (a, b) => Boolean(a.time && b.time && Math.abs(b.time[0] - a.time[0]) > 1 && Math.abs(span(b.time) - span(a.time)) < 1000),
  },
  {
    name: 'select', settle: false, prepare: resetView,
    run: (page, box, dir) => (dir ? drag(page, box.x + 480, box.x + 300, box.y + 80, false) : drag(page, box.x + 260, box.x + 440, box.y + 80, false)),
    check: (a, b) => Boolean(b.range && span(b.range) > 0 && !samePair(a.range, b.range)),
  },
];

const readMetrics = async cdp => {
  const { metrics } = await cdp.send('Performance.getMetrics');
  let task = 0, script = 0;
  for (const { name, value } of metrics) {
    if (name === 'TaskDuration') task = value * 1000;
    else if (name === 'ScriptDuration') script = value * 1000;
  }
  return { task, script };
};

const q = (values, p) => { const s = [...values].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * p))] ?? 0; };
const fmt = v => v.toFixed(2);
const reportLine = (prefix, after, before) => {
  if (!before) return `${prefix} n=${after.length} | p50=${fmt(q(after, 0.5))} p95=${fmt(q(after, 0.95))}`;
  const diff = after.map((v, i) => v - before[i]);
  return `${prefix} n=${after.length} | before p50=${fmt(q(before, 0.5))} p95=${fmt(q(before, 0.95))} | after p50=${fmt(q(after, 0.5))} p95=${fmt(q(after, 0.95))} | diff p25=${fmt(q(diff, 0.25))} p50=${fmt(q(diff, 0.5))} p75=${fmt(q(diff, 0.75))}`;
};

const servers = [];
let browser = null, cleaned = false, pageError = null, rejectPageError = null;
const pageErrorPromise = new Promise((_, reject) => { rejectPageError = reject; });
pageErrorPromise.catch(() => {});
const guard = promise => {
  promise.catch(() => {});
  return pageError ? Promise.reject(pageError) : Promise.race([promise, pageErrorPromise]);
};
const cleanup = async () => {
  if (cleaned) return;
  cleaned = true;
  if (browser) await browser.close().catch(() => {});
  for (const s of servers) { s.closeAllConnections?.(); s.close(); }
};
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { await cleanup(); process.exit(130); });

const serve = async dist => {
  const server = createServer((req, res) => {
    try { const p = normalize(new URL(req.url, 'http://x').pathname); res.writeHead(200, { 'content-type': TYPES[extname(p)] ?? 'application/octet-stream' }).end(readFileSync(join(dist, p))); }
    catch { res.writeHead(404).end(); }
  });
  servers.push(server);
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${server.address().port}/index.html`;
};

try {
  const tBuild0 = performance.now();
  const [built, launched] = await Promise.all([
    Promise.all(beforeRoot ? [buildSide(beforeRoot, 'before', true), buildSide(afterRoot, 'after', false)] : [buildSide(afterRoot, 'after', false)]),
    chromium.launch(),
  ]);
  browser = launched;
  const buildSec = (performance.now() - tBuild0) / 1000;
  const sides = await Promise.all(built.map(async b => ({ ...b, url: await serve(b.dist) })));
  const tMeasure0 = performance.now();
  // The data sets run at once, each in its own page process; within one, before and after still take turns.
  const results = await Promise.all(DATASETS.map(async dataset => {
    const rows = [], parts = [];
    const tLoad0 = performance.now();
    const pages = await guard(Promise.all(sides.map(async side => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR' });
      const page = await context.newPage();
      page.on('pageerror', err => { if (!pageError) { pageError = err; rejectPageError(err); } });
      const cdp = await context.newCDPSession(page);
      await cdp.send('Performance.enable');
      await page.goto(`${side.url}?data=${dataset}`);
      await page.locator('canvas[role="img"]').waitFor();
      await page.evaluate(() => window.timelinePair.waitFrame(2));
      const box = await page.locator('canvas[role="img"]').boundingBox();
      if (!box) throw new Error(`${side.name}/${dataset}: plot canvas has no box`);
      return { side, context, page, cdp, box };
    })));
    parts.push(`${dataset}.load:${((performance.now() - tLoad0) / 1000).toFixed(1)}s`);
    for (const gesture of GESTURES) {
      const tG0 = performance.now();
      const rec = new Map(pages.map(p => [p.side.name, { task: [], script: [], longestFrame: [], settle: [] }]));
      await guard(Promise.all(pages.map(p => gesture.prepare(p.page))));
      for (let step = 0; step < WARMUP + STEPS; step++) {
        // Side order flips every 2 steps while direction flips every step, so each order meets each direction once per 4 steps.
        const dir = step % 2;
        for (const p of step % 4 < 2 ? pages : [...pages].reverse()) {
          const beforeState = await guard(p.page.evaluate(() => window.timelinePair.start()));
          const m0 = await guard(readMetrics(p.cdp));
          await guard(gesture.run(p.page, p.box, dir));
          const m1 = await guard(readMetrics(p.cdp));
          const sample = await guard(p.page.evaluate(() => window.timelinePair.stop()));
          if (pageError) throw pageError;
          if (!gesture.check(beforeState, sample.state)) throw new Error(`${dataset}/${gesture.name} (${p.side.name}) step ${step} had no effect`);
          if (!sample.frames.length) throw new Error(`${dataset}/${gesture.name} (${p.side.name}) step ${step} drew no frame`);
          if (step >= WARMUP) {
            const bucket = rec.get(p.side.name);
            bucket.task.push(m1.task - m0.task);
            bucket.script.push(m1.script - m0.script);
            bucket.longestFrame.push(Math.max(...sample.frames));
            if (gesture.settle) bucket.settle.push(Math.max(0, ...sample.settles));
          }
        }
      }
      parts.push(`${dataset}.${gesture.name}:${((performance.now() - tG0) / 1000).toFixed(1)}s`);
      rows.push({ dataset, gesture: gesture.name, settle: gesture.settle, rec });
    }
    await Promise.all(pages.map(p => p.context.close()));
    return { rows, parts };
  }));
  const rows = results.flatMap(r => r.rows), parts = results.flatMap(r => r.parts);

  const measureSec = (performance.now() - tMeasure0) / 1000;
  const totalSec = (performance.now() - t0) / 1000, loadEnd = loadavg();
  console.log('Timeline pair — numbers belong to this machine and this run (not comparable across hosts).');
  console.log(`loadavg start: [${loadStart.map(fmt).join(' ')}]  end: [${loadEnd.map(fmt).join(' ')}]  check: ${checkSec.toFixed(1)}s  build: ${buildSec.toFixed(1)}s  measure: ${measureSec.toFixed(1)}s  total: ${totalSec.toFixed(1)}s`);
  console.log(`parts: ${parts.join('  ')}`);
  for (const row of rows) {
    const a = row.rec.get('after'), b = row.rec.get('before');
    for (const [key, label] of METRICS) {
      console.log(reportLine(`${row.dataset.padEnd(4)} ${row.gesture.padEnd(6)} ${label.padEnd(17)}`, a[key], b?.[key]));
    }
    if (row.settle) console.log(reportLine(`${row.dataset.padEnd(4)} ${row.gesture.padEnd(6)} ${'settle(ms)'.padEnd(17)}`, a.settle, b?.settle));
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
} finally {
  await cleanup();
}
