/**
 * Timeline measurements for #4934 stage 0. Synthetic bars only (seed 4934). Rerun:
 *   node apps/platform-e2e/scripts/timeline-bench/run.mjs [draw|workspace|worker] [--hours=2,24,48] [--cpu=1,4] [--gpu] [--no-build] [--timelines=new,current] [--panels=interval,view] [--painters=scan,strip,gl] [--moves=zoom,pan,scroll,dense,fit] [--scales=2,1]
 * `--no-build` reuses a build of the same source only. `--scales` is the canvas px per CSS px of `draw`: 1 is a blurred frame of a move.
 * `--panels=view` goes with the new timeline only: today's one does not tell its panels what it shows. `openMs` is taken at the row's own CPU rate.
 * 1440×900 at scale 2 on a production build. `--gpu` opens a visible browser on the machine's graphics card; without it Chromium draws
 * on the CPU, like a PC without one. `BENCH_CHROME` names another Chromium for `--gpu` when Playwright's full build is not installed. The browser's frame limit is off: a frame time is what one frame costs, not the display's 16.7 ms.
 */
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { checkData } from './data-check.mjs';

const root = fileURLToPath(new URL('../../../../', import.meta.url)), web = join(root, 'apps/platform-web'), dist = join(web, 'node_modules/.timeline-bench');
const args = process.argv.slice(2), flag = (name, fallback) => (args.find(a => a.startsWith(`--${name}=`))?.split('=')[1] ?? fallback).split(',');
const part = args.find(a => !a.startsWith('--')) ?? 'draw', gpu = args.includes('--gpu'), hours = flag('hours', '2,24,48').map(Number), rates = flag('cpu', '1,4').map(Number);
const PARTS = ['draw', 'workspace', 'worker'], KNOWN = { hours: ['2', '24', '48'], cpu: null, timelines: ['new', 'current'], panels: ['interval', 'view'], painters: ['scan', 'strip', 'gl'], moves: ['zoom', 'pan', 'scroll', 'dense', 'fit'], scales: ['1', '2'] };
for (const arg of args) {
  const [, name, values] = arg.match(/^--([a-z]+)=(.+)$/) ?? [];
  const wrong = name ? !(name in KNOWN) || values.split(',').some(v => KNOWN[name] ? !KNOWN[name].includes(v) : !(Number(v) >= 1)) : ![...PARTS, '--gpu', '--no-build', '--shot'].includes(arg);
  if (wrong) throw new Error(`unknown argument ${arg}`);
}
checkData();
/** What the pages are built from: a build of other source would give its own numbers under this one's name. */
const git = (...line) => execFileSync('git', line, { cwd: root, maxBuffer: 1 << 28 }), source = createHash('sha1');
// Vite and React take their production code from NODE_ENV: whatever the shell has set, these pages are built as they ship.
const BUILT_AS = { NODE_ENV: 'production' };
source.update(JSON.stringify(BUILT_AS));
for (const line of [['rev-parse', 'HEAD:packages', 'HEAD:apps/platform-web', 'HEAD:pnpm-lock.yaml'], ['diff', 'HEAD', '--', 'packages', 'apps/platform-web']]) source.update(git(...line));
for (const file of String(git('ls-files', '-oz', '--exclude-standard', 'packages', 'apps/platform-web')).split('\0').filter(Boolean)) source.update(file).update(readFileSync(join(root, file)));
const fingerprint = source.digest('hex'), stamp = join(dist, 'source.txt');
const out = [], say = row => { out.push(row); console.log(JSON.stringify(row)); };

if (!args.includes('--no-build')) execFileSync('pnpm', ['exec', 'vite', 'build', '--config', 'src/dev/fixtures/timeline-bench/vite.config.ts', '--logLevel', 'error'], { cwd: web, env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('VITE_'))), ...BUILT_AS }, stdio: ['ignore', 'ignore', 'inherit'] }), writeFileSync(stamp, fingerprint);
else if (!existsSync(stamp) || readFileSync(stamp, 'utf8') !== fingerprint) throw new Error('--no-build: the kept build is of other source; run once without it');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const serve = headers => new Promise(resolve => {
  const server = createServer((request, response) => {
    try { const path = normalize(new URL(request.url, 'http://x').pathname), body = readFileSync(join(dist, path)); response.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream', ...headers }).end(body); } catch { response.writeHead(404).end(); }
  }).listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }));
});
const launch = () => chromium.launch({
  headless: !gpu, ...(gpu && process.env.BENCH_CHROME && { executablePath: process.env.BENCH_CHROME }), args: ['--disable-frame-rate-limit', '--disable-gpu-vsync', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', ...(gpu ? ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist'] : [])],
  ...(gpu && { env: { ...process.env, GALLIUM_DRIVER: 'd3d12', LD_LIBRARY_PATH: '/usr/lib/wsl/lib' } }),
});
/** Runs `work` with a way to hold things that must be closed; closes them, last first, also when a later one failed to start or a close fails. The first failure is the one reported. */
async function holding(work) {
  const held = [], hold = (thing, close) => { held.push(close); return thing; };
  const failures = [];
  try { await work(hold); } catch (error) { failures.push(error); }
  for (const close of held.reverse()) try { await close(); } catch (error) { failures.push(error); }
  if (failures.length > 1) console.error('also failed:', ...failures.slice(1));
  if (failures.length) throw failures[0];
}
const site = async (hold, headers = {}) => { const server = await serve(headers); return hold(server, server.close); };
const browserFor = async hold => { const browser = await launch(); return hold(browser, () => browser.close()); };
/** A page that runs at `rate` from its first byte. */
async function open(browser, url, rate) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: 'ko-KR' });
  page.on('pageerror', error => { console.error('page error', error.message); process.exitCode = 1; });
  const session = await page.context().newCDPSession(page); await session.send('Emulation.setCPUThrottlingRate', { rate });
  await page.goto(url, { timeout: 60_000 }); await page.waitForFunction(() => 'bench' in window || 'workers' in window, null, { timeout: 60_000 });
  return { page, session };
}

const draw = () => holding(async hold => {
  const { url } = await site(hold), browser = await browserFor(hold);
  for (const h of hours) for (const rate of rates) {
    const { page } = await open(browser, `${url}/draw.html`, rate);
    await page.evaluate(value => window.bench.prepare(value), h);
    if (h === hours[0] && rate === rates[0]) say({ renderer: await page.evaluate(() => window.bench.renderer()), cpu: cpus()[0].model });
    if (rate === rates[0]) for (const scale of flag('scales', '2').map(Number)) say({ hours: h, scale, 'percent of pixels that differ, scan and strip': await page.evaluate(([v, s]) => window.bench.differs('scan', 'strip', v, s), [h, scale]) });
    for (const painter of flag('painters', 'scan,strip,gl')) for (const move of flag('moves', 'zoom,pan,scroll,dense,fit')) for (const scale of flag('scales', '2').map(Number)) say({ cpu: rate, ...await page.evaluate(([p, v, m, s]) => window.bench.run(p, v, m, 60, s), [painter, h, move, scale]) });
    await page.close();
  }
});
const workspace = () => holding(async hold => {
  const { url } = await site(hold), browser = await browserFor(hold);
  for (const h of hours) for (const timeline of flag('timelines', 'new,current')) for (const panels of flag('panels', 'interval,view')) for (const rate of rates) {
    const base = { cpu: rate, hours: h, timeline, panels };
    if (timeline === 'current' && panels === 'view') { say({ ...base, skipped: 'the current timeline does not tell its panels what it shows' }); continue; }
    const { page, session } = await open(browser, `${url}/index.html?hours=${h}&timeline=${timeline}&panels=${panels}`, rate);
    await page.waitForSelector('[data-timeline] canvas'); const openMs = await page.evaluate(() => window.bench.opened());
    if (args.includes('--shot')) await page.screenshot({ path: join(dist, `${timeline}-${h}.png`) });
    for (const move of timeline === 'new' ? ['zoom', 'pan', 'scroll'] : ['zoom', 'scroll']) say({ ...base, move, ...await page.evaluate(m => window.bench.wheel(m), move) });
    if (panels === 'interval') {
      say({ ...base, move: 'interval drag, frames', ...await page.evaluate(() => window.bench.drag()) });
      say({ ...base, move: 'interval release until all three panels show it', ...await page.evaluate(() => window.bench.release()) });
    }
    await session.send('HeapProfiler.collectGarbage'); say({ ...base, openMs, heapMb: Math.round((await session.send('Runtime.getHeapUsage')).usedSize / 1e6) });
    await page.close();
  }
});
/** The Worker page behind the platform server's own transport, then under the header nginx sends with documents. */
const worker = () => holding(async hold => {
  if (!args.includes('--no-build')) execFileSync('pnpm', ['run', 'build:schemas'], { cwd: join(root, 'apps/platform-api'), stdio: 'ignore' });
  const nginx = readFileSync(join(root, 'ops/platform-api/edge/nginx.conf'), 'utf8').match(/set \$document_csp "([^"]+)"/)[1].replaceAll('${PUBLIC_ATTACHMENT_ORIGIN}', "'self'");
  // This page is plain http on the loopback address, so the one directive about https is left out.
  const edge = await site(hold, { 'content-security-policy': nginx.replace(/;\s*upgrade-insecure-requests/, '') }), browser = await browserFor(hold);
  const child = spawn('pnpm', ['exec', 'tsx', fileURLToPath(new URL('./csp-server.ts', import.meta.url)), dist, '47931'], { cwd: join(root, 'apps/platform-api'), stdio: ['ignore', 'pipe', 'inherit'], detached: true });
  const ended = new Promise(resolve => { child.on('close', resolve); child.on('error', resolve); });
  hold(child, async () => {
    // The group can be gone already, also when pnpm itself was ended by a signal. A stopped one does not hear SIGTERM, and must not keep the rest open.
    for (const signal of ['SIGTERM', 'SIGKILL']) {
      try { if (child.pid) process.kill(-child.pid, signal); } catch (error) { if (error.code !== 'ESRCH') throw error; }
      if (await Promise.race([ended.then(() => true), new Promise(resolve => { setTimeout(resolve, 5000, false).unref(); })])) return;
    }
    throw new Error(`the server group ${child.pid} did not end`);
  });
  await new Promise((resolve, reject) => { child.stdout.on('data', text => String(text).includes('ready') && resolve()); child.on('error', reject); child.on('exit', code => reject(Error(`server ended: ${code}`))); setTimeout(() => reject(Error('server did not start')), 40_000).unref(); });
  for (const [name, url] of [['platform server', 'http://127.0.0.1:47931'], ['edge nginx header', edge.url]]) {
    const page = await browser.newPage(), response = await page.goto(`${url}/worker.html`);
    await page.waitForFunction(() => 'workers' in window);
    say({ under: name, csp: response.headers()['content-security-policy'], ...await page.evaluate(() => window.workers()) });
  }
});
await { draw, workspace, worker }[part]();
writeFileSync(join(dist, `${part}${gpu ? '-gpu' : ''}.json`), JSON.stringify(out, null, 1));
