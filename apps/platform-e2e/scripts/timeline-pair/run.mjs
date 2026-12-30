/**
 * Times the shipped Timeline + paired time scatter before and after a change, in one browser (#4934).
 *   node apps/platform-e2e/scripts/timeline-pair/run.mjs --before=<path-to-other-checkout>   (--before=. compares this checkout with itself)
 *   node apps/platform-e2e/scripts/timeline-pair/run.mjs --before=<path> --sweep [--hours=29,48] [--cpu=1,4] [--rounds=5] [--no-gpu]
 * A step runs from a page's first input to that page's next step; the last one of a gesture ends after a wait. The browser's
 * own main-thread counters are read back to back, so within a gesture every ms of work lands in exactly one step, however the
 * page scheduled it.
 *   input task / input script — TaskDuration / ScriptDuration from the first input until one frame after the release.
 *   rest task / rest script   — the same counters from there until the page's next step.
 *   busiest input             — the largest task time between one input and the next.
 * The wait after a release only keeps the two builds apart; it does not decide what is counted. Builds strictly
 * alternate, so a step stays open during the other build's turn. Work later than that counts in the next step.
 * Inputs go to one page at a time; the two data sets of a build share only the wait.
 * Leaves out workers, raster, GPU and compositor time, and CSS transitions (the pages ask for reduced motion).
 * It does not say when a move reached the screen, only what it cost the main thread.
 * Not in CI and has no pass mark: timings depend on host CPU, thermal state and background load.
 */
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { loadavg } from 'node:os';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { checkData } from './data-check.mjs';
import { runSweep } from './sweep.mjs';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const fixtureDir = join(root, 'apps/platform-web/src/dev/fixtures/timeline-pair');
const FIXTURE_FILES = ['index.html', 'style.css', 'main.tsx', 'data.ts', 'vite.config.ts'];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const DATASETS = ['even', 'fab'], STEPS = 30, WARMUP = 1, DRAG_MOVES = 8, WAIT_MS = 200, END_WAIT_MS = 300, PREP_WAIT_MS = 250;
const METRICS = [
  ['inputTask', 'input task(ms)'],
  ['inputScript', 'input script(ms)'],
  ['restTask', 'rest task(ms)'],
  ['restScript', 'rest script(ms)'],
  ['busiestInput', 'busiest input(ms)'],
];

const fail = message => { console.error(message); process.exit(1); };
const parseNumList = (raw, flag, min) => {
  if (!raw) fail(`Missing value for ${flag}`);
  const nums = raw.split(',').map(Number);
  if (nums.some(n => !Number.isFinite(n) || n < min)) fail(`Invalid ${flag}: ${raw}`);
  return nums;
};
let beforeArg = null, sweep = false, hoursList = null, cpuList = null, rounds = null, noGpu = false;
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith('--before=')) {
    if (beforeArg !== null) fail('Duplicate --before argument');
    beforeArg = arg.slice('--before='.length);
    if (!beforeArg) fail('Missing path for --before=');
  } else if (arg === '--sweep') {
    sweep = true;
  } else if (arg.startsWith('--hours=')) {
    hoursList = parseNumList(arg.slice('--hours='.length), '--hours=', 1);
  } else if (arg.startsWith('--cpu=')) {
    cpuList = parseNumList(arg.slice('--cpu='.length), '--cpu=', 1);
  } else if (arg.startsWith('--rounds=')) {
    const raw = arg.slice('--rounds='.length);
    const n = Number(raw);
    if (!raw || !Number.isInteger(n) || n < 1) fail(`Invalid --rounds=: ${raw}`);
    rounds = n;
  } else if (arg === '--no-gpu') {
    noGpu = true;
  } else {
    fail(`Unknown argument: ${arg}`);
  }
}
if (beforeArg === null) fail('Missing --before=<path-to-other-checkout>');
if (!sweep && (hoursList !== null || cpuList !== null || rounds !== null || noGpu)) {
  fail('Sweep options (--hours, --cpu, --rounds, --no-gpu) require --sweep');
}
const checkCheckout = (dir, label) => {
  const abs = resolve(dir), web = join(abs, 'apps/platform-web');
  if (!existsSync(abs) || !existsSync(join(web, 'package.json'))) fail(`${label} checkout path not found: ${dir}`);
  const vitePkgPath = join(web, 'node_modules/vite/package.json');
  if (!existsSync(vitePkgPath)) fail(`${label} checkout has no installed packages: ${dir}`);
  const vitePkg = JSON.parse(readFileSync(vitePkgPath, 'utf8'));
  const relBin = typeof vitePkg.bin === 'string' ? vitePkg.bin : vitePkg.bin?.vite;
  const viteBin = relBin ? resolve(join(web, 'node_modules/vite'), relBin) : '';
  if (!viteBin || !existsSync(viteBin)) fail(`${label} checkout has no installed vite binary: ${dir}`);
  return { root: abs, web, viteBin };
};
const afterCheckout = checkCheckout(root, 'Current');
const beforeCheckout = checkCheckout(beforeArg, '--before');

const t0 = performance.now(), loadStart = loadavg();
checkData();
const checkSec = (performance.now() - t0) / 1000;

const children = new Set(), servers = new Set(), ownedDirs = new Set();
let browserLaunch = null, aborted = false, abortErr = null, rejectAbort = null, cleanupPromise = null, signalCode = null;
const abortPromise = new Promise((_, reject) => { rejectAbort = reject; });
abortPromise.catch(() => {});
const abort = err => {
  aborted = true;
  if (!abortErr) { abortErr = err; rejectAbort(err); }
};
const guard = promise => {
  promise.catch(() => {});
  return abortErr ? Promise.reject(abortErr) : Promise.race([promise, abortPromise]);
};
const sleep = ms => new Promise(done => { setTimeout(done, ms); });
const cleanup = () => {
  if (cleanupPromise) return cleanupPromise;
  aborted = true;
  cleanupPromise = (async () => {
    for (const entry of children) {
      entry.child.kill('SIGTERM');
      setTimeout(() => { if (children.has(entry)) entry.child.kill('SIGKILL'); }, 2000).unref();
    }
    await Promise.all([...children].map(entry => entry.exited));
    if (browserLaunch) {
      const b = await browserLaunch.catch(() => null);
      if (b) await b.close().catch(() => {});
    }
    await Promise.all([...servers].map(s => {
      s.closeAllConnections?.();
      return s.listening ? new Promise(done => s.close(done)) : Promise.resolve();
    }));
    for (const dir of ownedDirs) rmSync(dir, { recursive: true, force: true });
  })();
  return cleanupPromise;
};
for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
  process.on(sig, async () => {
    if (signalCode === null) { signalCode = code; process.exitCode = code; }
    abort(new Error(`Interrupted by ${sig}`));
    await cleanup();
    process.exit(signalCode);
  });
}

const buildSide = (checkout, tag, stageOnly) => new Promise((done, reject) => {
  if (aborted) { reject(abortErr ?? new Error('Aborted')); return; }
  // Each run stages and builds in its own directory under apps/platform-web/node_modules/ so concurrent runs never collide.
  const runDir = mkdtempSync(join(checkout.web, `node_modules/.timeline-pair-${tag}-`));
  ownedDirs.add(runDir);
  const outDir = join(runDir, 'dist');
  let rootDir = fixtureDir, configPath = join(fixtureDir, 'vite.config.ts');
  if (stageOnly) {
    const stageDir = join(runDir, 'src');
    mkdirSync(stageDir, { recursive: true });
    for (const file of FIXTURE_FILES) cpSync(join(fixtureDir, file), join(stageDir, file));
    rootDir = stageDir;
    configPath = join(stageDir, 'vite.config.ts');
  }
  const child = spawn(process.execPath, [checkout.viteBin, 'build', '--config', configPath], {
    cwd: checkout.web,
    env: { ...process.env, TIMELINE_PAIR_ROOT: rootDir, TIMELINE_PAIR_OUT: outDir, TIMELINE_PAIR_CACHE: join(runDir, 'cache') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '', resolveExit = null;
  const exited = new Promise(r => { resolveExit = r; });
  const entry = { child, exited };
  children.add(entry);
  const finish = () => { children.delete(entry); resolveExit(); };
  child.stdout.on('data', chunk => { out += chunk; });
  child.stderr.on('data', chunk => { out += chunk; });
  child.on('error', err => { finish(); reject(err); });
  child.on('close', (code, signal) => {
    finish();
    if (code === 0) done({ name: tag, dist: outDir });
    else reject(new Error(`vite build (${tag}) failed (${signal ? `signal ${signal}` : `exit ${code}`}): ${out.trim()}`));
  });
});

const span = r => r ? r[1] - r[0] : 0;
const samePair = (a, b) => Boolean(a && b && Math.abs(a[0] - b[0]) < 1 && Math.abs(a[1] - b[1]) < 1);
const readMetrics = async cdp => {
  const { metrics } = await cdp.send('Performance.getMetrics');
  let task = 0, script = 0;
  for (const { name, value } of metrics) {
    if (name === 'TaskDuration') task = value * 1000;
    else if (name === 'ScriptDuration') script = value * 1000;
  }
  return { task, script };
};
const mark = async p => {
  const m = await guard(readMetrics(p.cdp));
  const delta = { task: m.task - p.last.task, script: m.script - p.last.script };
  p.last = m;
  return delta;
};
const input = async (p, send) => {
  await guard(send());
  await guard(p.page.evaluate(() => new Promise(r => { requestAnimationFrame(r); })));
  p.moves.push(await mark(p));
};
const drag = async (p, x1, x2, shift) => {
  const y = p.box.y + 80, { mouse, keyboard } = p.page;
  await input(p, async () => { await mouse.move(x1, y); if (shift) await keyboard.down('Shift'); await mouse.down(); });
  for (let i = 1; i <= DRAG_MOVES; i++) await input(p, () => mouse.move(x1 + ((x2 - x1) * i) / DRAG_MOVES, y));
  await input(p, async () => { await mouse.up(); if (shift) await keyboard.up('Shift'); });
};

/** Each entry sends real input to the plot and proves the gesture changed what it is named for. */
const GESTURES = [
  {
    name: 'zoom', prepare: null,
    run: (p, dir) => input(p, async () => {
      await p.page.mouse.move(p.box.x + Math.round(p.box.width * 0.55), p.box.y + 80);
      await p.page.keyboard.down('Control'); await p.page.mouse.wheel(0, dir ? 120 : -120); await p.page.keyboard.up('Control');
    }),
    check: (a, b) => Boolean(a.time && b.time && Math.abs(span(b.time) - span(a.time)) > 1),
  },
  {
    name: 'pan',
    prepare: p => p.page.evaluate(() => { const [s, e] = window.timelinePair.domain, l = e - s; window.timelinePair.setView([s + l * 0.25, s + l * 0.75]); }),
    run: (p, dir) => drag(p, p.box.x + 560, p.box.x + 560 + (dir ? 120 : -120), true),
    check: (a, b) => Boolean(a.time && b.time && Math.abs(b.time[0] - a.time[0]) > 1 && Math.abs(span(b.time) - span(a.time)) < 1000),
  },
  {
    name: 'select', prepare: p => p.page.evaluate(() => window.timelinePair.setView(null)),
    run: (p, dir) => (dir ? drag(p, p.box.x + 480, p.box.x + 300, false) : drag(p, p.box.x + 260, p.box.x + 440, false)),
    check: (a, b) => Boolean(b.range && span(b.range) > 0 && !samePair(a.range, b.range)),
  },
];

const q = (values, p) => { const s = [...values].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * p))] ?? 0; };
const fmt = v => v.toFixed(2);
const reportLine = (prefix, after, before) => {
  const diff = after.map((v, i) => v - before[i]);
  return `${prefix} n=${after.length} | before p50=${fmt(q(before, 0.5))} p95=${fmt(q(before, 0.95))} | after p50=${fmt(q(after, 0.5))} p95=${fmt(q(after, 0.95))} | diff p25=${fmt(q(diff, 0.25))} p50=${fmt(q(diff, 0.5))} p75=${fmt(q(diff, 0.75))}`;
};

const serve = async dist => {
  if (aborted) throw abortErr ?? new Error('Aborted');
  const server = createServer((req, res) => {
    try { const p = normalize(new URL(req.url, 'http://x').pathname); res.writeHead(200, { 'content-type': TYPES[extname(p)] ?? 'application/octet-stream' }).end(readFileSync(join(dist, p))); }
    catch { res.writeHead(404).end(); }
  });
  servers.add(server);
  await new Promise((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done); });
  return `http://127.0.0.1:${server.address().port}/index.html`;
};

const emptyBucket = () => ({ inputTask: [], inputScript: [], restTask: [], restScript: [], busiestInput: [], afterWait: [] });

try {
  const tBuild0 = performance.now();
  // Remove the 60 Hz frame cap so per-move frame waits do not add 16.7 ms each; cleanup() owns all shutdown signals.
  const launchArgs = ['--disable-frame-rate-limit', '--disable-gpu-vsync'];
  if (noGpu) launchArgs.push('--disable-gpu', '--enable-unsafe-swiftshader');
  // Headless Chromium draws in software unless it is asked for the graphics card.
  else if (sweep) launchArgs.push('--enable-gpu', '--ignore-gpu-blocklist', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : []));
  browserLaunch = chromium.launch({
    args: launchArgs,
    handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
  });
  const [built, browser] = await guard(Promise.all([
    Promise.all([buildSide(beforeCheckout, 'before', true), buildSide(afterCheckout, 'after', false)]),
    browserLaunch,
  ]));
  const buildSec = (performance.now() - tBuild0) / 1000;
  const sides = await guard(Promise.all(built.map(async b => ({ ...b, url: await serve(b.dist) }))));

  if (sweep) {
    await runSweep(
      { browser, sides, guard, abort, sleep, readMetrics, span, q, fmt, checkSec, buildSec, loadStart, t0 },
      { hoursList: hoursList ?? [29, 48], cpuList: cpuList ?? [1, 4], rounds: rounds ?? 5, noGpu },
    );
  } else {
    const tMeasure0 = performance.now();
    const parts = [];
    const tLoad0 = performance.now();
    const pages = await guard(Promise.all(sides.flatMap(side => DATASETS.map(async dataset => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR', reducedMotion: 'reduce' });
      const page = await context.newPage();
      page.on('pageerror', err => abort(err));
      const cdp = await context.newCDPSession(page);
      await cdp.send('Performance.enable');
      await page.goto(`${side.url}?data=${dataset}`);
      const plot = page.locator('canvas[role="img"]');
      await plot.waitFor();
      const box = await plot.boundingBox();
      if (!box) throw new Error(`${side.name}/${dataset}: plot canvas has no box`);
      return { side, dataset, context, page, cdp, box, last: { task: 0, script: 0 }, moves: [], open: null };
    }))));
    await guard(sleep(PREP_WAIT_MS));
    parts.push(`load:${((performance.now() - tLoad0) / 1000).toFixed(1)}s`);

    const bySide = new Map(sides.map(s => [s.name, pages.filter(p => p.side.name === s.name)]));
    const rows = new Map(DATASETS.flatMap(d => GESTURES.map(g => [`${d}:${g.name}`, new Map(sides.map(s => [s.name, emptyBucket()]))])));

    for (const gesture of GESTURES) {
      const tG0 = performance.now();
      if (gesture.prepare) {
        await guard(Promise.all(pages.map(p => gesture.prepare(p))));
        await guard(sleep(PREP_WAIT_MS));
      }
      for (const p of pages) p.open = null;

      // A step stays open until the same page starts its next step (or the gesture ends).
      const turn = async (p, step) => {
        const state = await guard(p.page.evaluate(() => window.timelinePair.state()));
        const tail = await mark(p);
        if (p.open) {
          const o = p.open;
          if (!gesture.check(o.state, state)) throw new Error(`${p.dataset}/${gesture.name} (${p.side.name}) step ${o.step} had no effect`);
          if (o.step >= WARMUP) {
            const bucket = rows.get(`${p.dataset}:${gesture.name}`).get(p.side.name);
            bucket.inputTask.push(o.moves.reduce((n, m) => n + m.task, 0));
            bucket.inputScript.push(o.moves.reduce((n, m) => n + m.script, 0));
            bucket.restTask.push(o.quiet.task + tail.task);
            bucket.restScript.push(o.quiet.script + tail.script);
            bucket.busiestInput.push(Math.max(...o.moves.map(m => m.task)));
            bucket.afterWait.push(tail.task);
          }
          p.open = null;
        }
        if (step === null) return;
        p.moves = [];
        await gesture.run(p, step % 2);
        p.open = { step, state, moves: p.moves, quiet: null };
      };

      for (let step = 0; step < WARMUP + STEPS; step++) {
        for (const side of sides) {
          const mine = [...bySide.get(side.name)];
          if (step % 8 >= 4) mine.reverse();
          for (const p of mine) await turn(p, step);
          await guard(sleep(WAIT_MS));
          await guard(Promise.all(mine.map(async p => { p.open.quiet = await mark(p); })));
        }
      }
      await guard(sleep(END_WAIT_MS));
      await guard(Promise.all(pages.map(p => turn(p, null))));
      parts.push(`${gesture.name}:${((performance.now() - tG0) / 1000).toFixed(1)}s`);
    }
    await guard(Promise.all(pages.map(p => p.context.close())));

    const measureSec = (performance.now() - tMeasure0) / 1000;
    const totalSec = (performance.now() - t0) / 1000, loadEnd = loadavg();
    console.log('Timeline pair — numbers belong to this machine and this run (not comparable across hosts).');
    console.log(`loadavg start: [${loadStart.map(fmt).join(' ')}]  end: [${loadEnd.map(fmt).join(' ')}]  check: ${checkSec.toFixed(1)}s  build: ${buildSec.toFixed(1)}s  measure: ${measureSec.toFixed(1)}s  total: ${totalSec.toFixed(1)}s`);
    console.log(`parts: ${parts.join('  ')}`);
    for (const gesture of GESTURES) {
      const items = DATASETS.map(d => {
        const rec = rows.get(`${d}:${gesture.name}`);
        return `${d} before=${fmt(q(rec.get('before').afterWait, 0.95))} after=${fmt(q(rec.get('after').afterWait, 0.95))}`;
      });
      console.log(`after-wait p95(ms) ${gesture.name.padEnd(6)} | ${items.join(' | ')}`);
    }
    for (const dataset of DATASETS) {
      for (const gesture of GESTURES) {
        const rec = rows.get(`${dataset}:${gesture.name}`);
        const a = rec.get('after'), b = rec.get('before');
        for (const [key, label] of METRICS) {
          console.log(reportLine(`${dataset.padEnd(4)} ${gesture.name.padEnd(6)} ${label.padEnd(17)}`, a[key], b[key]));
        }
      }
    }
  }
} catch (err) {
  abort(err);
  console.error(err instanceof Error ? err.message : String(err));
  if (signalCode === null) process.exitCode = 1;
} finally {
  await cleanup();
}
