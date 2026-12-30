/**
 * Sweep mode for the timeline before/after tool (#5013).
 *   node apps/platform-e2e/scripts/timeline-pair/run.mjs --before=<path> --sweep [--hours=29,48] [--cpu=1,4] [--rounds=5] [--no-gpu]
 *
 * Each case runs one (hours x cpu) pair at 1440x900, DPR 2, all 344 rows in view (`rows=all`, no scatter).
 * Both builds alternate within each round with the starting build flipping each round.
 *
 * What each reported number holds:
 *   task(ms) / script(ms)  — CDP Performance.getMetrics TaskDuration / ScriptDuration deltas between one real input
 *                            and the next (after one requestAnimationFrame), per frame across a 60-frame movement.
 *   >16.7 / >50            — count of frames in that movement whose duration exceeded 16.7 ms / 50 ms.
 *   diff p95               — after p95 minus before p95 (negative means after is faster).
 *   cold                   — one 60-frame Ctrl+wheel zoom started immediately after the first picture on a fresh
 *                            page before resting, reported alone.
 *   first-picture(ms)      — time from navigation (performance.timeOrigin) to the first animation frame in which
 *                            the plot canvas shows at least one bar pixel.
 *   rest-after-first(ms)   — main-thread TaskDuration spent from first picture until rest (no main-thread task
 *                            over 2 ms for 500 ms, capped at 10 s).
 *   heap@rest / heap@end   — Runtime.getHeapUsage usedSize (JS heap) and backingStorageSize (ArrayBuffer backing
 *                            stores) after HeapProfiler.collectGarbage, once after first-picture rest and once
 *                            after all movements.
 *
 * What it leaves out:
 *   Workers, raster, GPU and compositor time, and CSS transitions (pages ask for reduced motion). It reports
 *   main-thread cost, not when a frame reached the screen. Not in CI and has no pass mark: timings depend on
 *   host CPU, thermal state and background load.
 */
import { loadavg } from 'node:os';

const SWEEP_HEIGHT = 780;
const HALF_FRAMES = 30;
const REST_POLL_MS = 50;
const REST_QUIET_MS = 500;
const REST_MAX_MS = 10_000;
const REST_TASK_LIMIT_MS = 2;
const MB = 1024 * 1024;

const installFirstPictureProbe = () => {
  const probe = document.createElement('canvas');
  probe.width = 256;
  probe.height = 256;
  const ctx = probe.getContext('2d', { willReadFrequently: true });
  let resolveReady;
  window.__timelineSweepFirstPicture = new Promise(r => { resolveReady = r; });
  const check = () => {
    const canvas = document.querySelector('canvas[role="img"]');
    if (canvas && canvas.width > 0 && canvas.height > 0 && ctx) {
      const sx = Math.floor(canvas.width * 0.25);
      const sy = Math.floor(canvas.height * 0.1);
      const sw = Math.min(256, Math.max(1, canvas.width - sx));
      const sh = Math.min(256, Math.max(1, canvas.height - sy));
      if (probe.width !== sw || probe.height !== sh) { probe.width = sw; probe.height = sh; }
      ctx.clearRect(0, 0, sw, sh);
      try {
        ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
        const { data } = ctx.getImageData(0, 0, sw, sh);
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] === 0) continue;
          const r = data[i], g = data[i + 1], b = data[i + 2];
          const hi = r > g ? (r > b ? r : b) : (g > b ? g : b);
          const lo = r < g ? (r < b ? r : b) : (g < b ? g : b);
          if (hi - lo > 20) {
            const rect = canvas.getBoundingClientRect();
            resolveReady({
              ms: performance.now(),
              box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
            });
            return;
          }
        }
      } catch {
        // Canvas not ready yet; try again next frame.
      }
    }
    requestAnimationFrame(check);
  };
  requestAnimationFrame(check);
};

const detectGpu = async (browser, guard) => {
  const context = await guard(browser.newContext({ viewport: { width: 320, height: 240 } }));
  try {
    const page = await guard(context.newPage());
    return await guard(page.evaluate(() => {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
      if (!gl) return { hardware: false, renderer: 'none' };
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const renderer = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
      const hardware = !/swiftshader|llvmpipe|software|basic render driver|mesa offscreen/i.test(renderer);
      return { hardware, renderer };
    }));
  } finally {
    await context.close().catch(() => {});
  }
};

const openPage = async (side, hours, cpu, { browser, guard, abort, readMetrics }) => {
  const context = await guard(browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    locale: 'ko-KR',
    reducedMotion: 'reduce',
  }));
  const page = await guard(context.newPage());
  page.on('pageerror', err => abort(err));
  await guard(page.addInitScript(installFirstPictureProbe));
  const cdp = await guard(context.newCDPSession(page));
  await guard(cdp.send('Performance.enable'));
  if (cpu > 1) await guard(cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu }));
  const url = `${side.url}?data=fab&hours=${hours}&height=${SWEEP_HEIGHT}&rows=all&scatter=0`;
  await guard(page.goto(url, { waitUntil: 'domcontentloaded' }));
  const first = await guard(page.evaluate(() => window.__timelineSweepFirstPicture));
  const info = await guard(page.evaluate(() => ({ domain: window.timelinePair.domain, barCount: window.timelinePair.barCount })));
  const last = await guard(readMetrics(cdp));
  return { side, context, page, cdp, box: first.box, firstPictureMs: first.ms, domain: info.domain, barCount: info.barCount, last };
};

const waitForRest = async (p, { guard, sleep, readMetrics }) => {
  const start = performance.now();
  let prev = await guard(readMetrics(p.cdp));
  let quietSince = start;
  while (performance.now() - start < REST_MAX_MS) {
    await guard(sleep(REST_POLL_MS));
    const now = performance.now();
    const cur = await guard(readMetrics(p.cdp));
    const deltaTask = cur.task - prev.task;
    prev = cur;
    if (deltaTask > REST_TASK_LIMIT_MS) quietSince = now;
    else if (now - quietSince >= REST_QUIET_MS) break;
  }
  p.last = prev;
  return prev;
};

const measureHeap = async (p, guard) => {
  await guard(p.cdp.send('HeapProfiler.collectGarbage'));
  const usage = await guard(p.cdp.send('Runtime.getHeapUsage'));
  return { js: usage.usedSize ?? 0, buf: usage.backingStorageSize ?? 0 };
};

const stepFrame = async (p, send, wantState, { guard, readMetrics }) => {
  await guard(send());
  const state = await guard(p.page.evaluate(want => new Promise(r => {
    requestAnimationFrame(() => r(want ? window.timelinePair.state() : null));
  }), wantState));
  const m = await guard(readMetrics(p.cdp));
  const delta = { task: m.task - p.last.task, script: m.script - p.last.script };
  p.last = m;
  return { delta, state };
};

const runZoom = async (p, label, ctx) => {
  const { guard, readMetrics, span } = ctx;
  const x = p.box.x + Math.round(p.box.width * 0.55);
  const y = p.box.y + Math.round(p.box.height * 0.5);
  const before = await guard(p.page.evaluate(() => window.timelinePair.state()));
  await guard(p.page.mouse.move(x, y));
  await guard(p.page.keyboard.down('Control'));
  p.last = await guard(readMetrics(p.cdp));
  const frames = [];
  let mid = null, end = null;
  try {
    for (let i = 0; i < HALF_FRAMES; i++) {
      const res = await stepFrame(p, () => p.page.mouse.wheel(0, -120), i === HALF_FRAMES - 1, ctx);
      frames.push(res.delta);
      if (i === HALF_FRAMES - 1) mid = res.state;
    }
    for (let i = 0; i < HALF_FRAMES; i++) {
      const res = await stepFrame(p, () => p.page.mouse.wheel(0, 120), i === HALF_FRAMES - 1, ctx);
      frames.push(res.delta);
      if (i === HALF_FRAMES - 1) end = res.state;
    }
  } finally {
    await p.page.keyboard.up('Control').catch(() => {});
  }
  const startSpan = before.time ? span(before.time) : span(p.domain);
  if (!mid?.time || !end?.time || !(span(mid.time) < startSpan - 1) || !(span(end.time) > span(mid.time) + 1)) {
    throw new Error(`${label} (${p.side.name}): zoom did not change view`);
  }
  return frames;
};

const runPan = async (p, label, fraction, ctx) => {
  const { guard, readMetrics, span } = ctx;
  const dx = Math.round(p.box.width * (fraction >= 0.5 ? 0.035 : 0.25));
  const x0 = p.box.x + Math.round(p.box.width * 0.45);
  const y = p.box.y + Math.round(p.box.height * 0.5);
  const before = await guard(p.page.evaluate(() => window.timelinePair.state()));
  await guard(p.page.mouse.move(x0, y));
  await guard(p.page.keyboard.down('Shift'));
  await guard(p.page.mouse.down());
  await guard(p.page.evaluate(() => new Promise(r => { requestAnimationFrame(r); })));
  p.last = await guard(readMetrics(p.cdp));
  const frames = [];
  let mid = null, end = null;
  try {
    for (let i = 1; i <= HALF_FRAMES; i++) {
      const res = await stepFrame(p, () => p.page.mouse.move(x0 + (dx * i) / HALF_FRAMES, y), i === HALF_FRAMES, ctx);
      frames.push(res.delta);
      if (i === HALF_FRAMES) mid = res.state;
    }
    for (let i = 1; i <= HALF_FRAMES; i++) {
      const res = await stepFrame(p, () => p.page.mouse.move(x0 + dx - (dx * i) / HALF_FRAMES, y), i === HALF_FRAMES, ctx);
      frames.push(res.delta);
      if (i === HALF_FRAMES) end = res.state;
    }
  } finally {
    await p.page.mouse.up().catch(() => {});
    await p.page.keyboard.up('Shift').catch(() => {});
  }
  const movedThere = Boolean(before.time && mid?.time && Math.abs(mid.time[0] - before.time[0]) > 1 && Math.abs(span(mid.time) - span(before.time)) < 1000);
  const movedBack = Boolean(mid?.time && end?.time && Math.abs(end.time[0] - mid.time[0]) > 1 && Math.abs(span(end.time) - span(mid.time)) < 1000);
  if (!movedThere || !movedBack) {
    throw new Error(`${label} (${p.side.name}): pan did not move view within domain`);
  }
  return frames;
};

const SWEEP_GESTURES = [
  {
    name: 'zoom',
    prepare: p => p.page.evaluate(() => window.timelinePair.setView(null)),
    run: (p, label, ctx) => runZoom(p, label, ctx),
  },
  {
    name: 'pan',
    prepare: p => p.page.evaluate(() => {
      const [s, e] = window.timelinePair.domain, l = e - s;
      window.timelinePair.setView([s + l * 0.05, s + l * 0.95]);
    }),
    run: (p, label, ctx) => runPan(p, label, 0.9, ctx),
  },
  {
    name: 'pan-in',
    prepare: p => p.page.evaluate(() => {
      const [s, e] = window.timelinePair.domain, l = e - s;
      window.timelinePair.setView([s + l * 0.375, s + l * 0.625]);
    }),
    run: (p, label, ctx) => runPan(p, label, 0.25, ctx),
  },
];

const statsOf = (values, q) => {
  let max = 0, over16 = 0, over50 = 0;
  for (const v of values) {
    if (v > max) max = v;
    if (v > 16.7) over16++;
    if (v > 50) over50++;
  }
  return { p50: q(values, 0.5), p95: q(values, 0.95), max, over16, over50 };
};

const fmtMb = bytes => `${(bytes / MB).toFixed(1)}MB`;

const formatMetricLine = (gesture, metric, beforeVals, afterVals, { q, fmt }) => {
  const b = statsOf(beforeVals, q), a = statsOf(afterVals, q);
  const diffP95 = a.p95 - b.p95;
  const sign = diffP95 >= 0 ? '+' : '';
  return `  ${gesture.padEnd(6)} ${metric.padEnd(10)} n=${String(afterVals.length).padEnd(3)} | `
    + `before p50=${fmt(b.p50)} p95=${fmt(b.p95)} max=${fmt(b.max)} >16.7=${b.over16} >50=${b.over50} | `
    + `after p50=${fmt(a.p50)} p95=${fmt(a.p95)} max=${fmt(a.max)} >16.7=${a.over16} >50=${a.over50} | `
    + `diff p95=${sign}${fmt(diffP95)}`;
};

export async function runSweep(ctx, options) {
  const { browser, sides, guard, checkSec, buildSec, loadStart, t0, fmt } = ctx;
  const { hoursList, cpuList, rounds, noGpu } = options;
  const tMeasure0 = performance.now();
  const gpu = await detectGpu(browser, guard);
  const results = [];

  for (const hours of hoursList) {
    for (const cpu of cpuList) {
      const caseLabel = `${hours}h cpu=${cpu}`;
      const caseRec = {
        hours, cpu, barCount: 0,
        cold: { before: [], after: [] },
        gestures: new Map(SWEEP_GESTURES.map(g => [g.name, { before: [], after: [] }])),
        summary: new Map(),
      };

      // Cold zoom: fresh page per build, started immediately after first picture without resting.
      for (const side of sides) {
        const p = await openPage(side, hours, cpu, ctx);
        try {
          caseRec.barCount = p.barCount;
          const frames = await runZoom(p, `${caseLabel} cold`, ctx);
          caseRec.cold[side.name].push(...frames);
        } finally {
          await p.context.close().catch(() => {});
        }
      }

      // Main sweep: one page per build, measure first picture -> rest -> heap@rest -> alternating rounds -> heap@end.
      const pages = new Map();
      try {
        for (const side of sides) {
          const p = await openPage(side, hours, cpu, ctx);
          pages.set(side.name, p);
          caseRec.barCount = p.barCount;
          const mBeforeRest = p.last;
          const mAfterRest = await waitForRest(p, ctx);
          const restAfterFirstMs = mAfterRest.task - mBeforeRest.task;
          const heapAtRest = await measureHeap(p, guard);
          caseRec.summary.set(side.name, {
            firstPictureMs: p.firstPictureMs,
            restAfterFirstMs,
            heapAtRest,
            heapAtEnd: null,
          });
        }

        for (let round = 0; round < rounds; round++) {
          const order = round % 2 === 0 ? sides : [...sides].reverse();
          for (const side of order) {
            const p = pages.get(side.name);
            for (const gesture of SWEEP_GESTURES) {
              await guard(gesture.prepare(p));
              await waitForRest(p, ctx);
              const frames = await gesture.run(p, `${caseLabel} r${round + 1} ${gesture.name}`, ctx);
              caseRec.gestures.get(gesture.name)[side.name].push(...frames);
            }
          }
        }

        for (const side of sides) {
          const p = pages.get(side.name);
          await waitForRest(p, ctx);
          caseRec.summary.get(side.name).heapAtEnd = await measureHeap(p, guard);
        }
      } finally {
        await Promise.all([...pages.values()].map(p => p.context.close().catch(() => {})));
      }

      results.push(caseRec);
    }
  }

  const measureSec = (performance.now() - tMeasure0) / 1000;
  const totalSec = (performance.now() - t0) / 1000;
  const loadEnd = loadavg();

  console.log('Timeline pair sweep — numbers belong to this machine and this run (not comparable across hosts).');
  console.log(`gpu: ${gpu.hardware ? 'yes' : 'no'} (${gpu.renderer})${noGpu ? ' [--no-gpu]' : ''}`);
  console.log(`viewport: 1440x900 dpr=2 height=${SWEEP_HEIGHT} rows=all scatter=0 rounds=${rounds}`);
  console.log(`loadavg start: [${loadStart.map(fmt).join(' ')}]  end: [${loadEnd.map(fmt).join(' ')}]  check: ${checkSec.toFixed(1)}s  build: ${buildSec.toFixed(1)}s  measure: ${measureSec.toFixed(1)}s  total: ${totalSec.toFixed(1)}s`);

  for (const r of results) {
    console.log(`\ncase: ${r.hours}h (${r.barCount.toLocaleString('en-US')} bars, 344 rows) cpu=${r.cpu}`);
    for (const side of sides) {
      const s = r.summary.get(side.name);
      console.log(
        `  ${side.name.padEnd(6)} first-picture=${fmt(s.firstPictureMs)}ms  rest-after-first=${fmt(s.restAfterFirstMs)}ms  `
        + `heap@rest js=${fmtMb(s.heapAtRest.js)} buf=${fmtMb(s.heapAtRest.buf)}  `
        + `heap@end js=${fmtMb(s.heapAtEnd.js)} buf=${fmtMb(s.heapAtEnd.buf)}`,
      );
    }
    for (const [metric, key] of [['task(ms)', 'task'], ['script(ms)', 'script']]) {
      console.log(formatMetricLine('cold', metric, r.cold.before.map(f => f[key]), r.cold.after.map(f => f[key]), ctx));
    }
    for (const gesture of SWEEP_GESTURES) {
      const rec = r.gestures.get(gesture.name);
      for (const [metric, key] of [['task(ms)', 'task'], ['script(ms)', 'script']]) {
        console.log(formatMetricLine(gesture.name, metric, rec.before.map(f => f[key]), rec.after.map(f => f[key]), ctx));
      }
    }
  }
}
