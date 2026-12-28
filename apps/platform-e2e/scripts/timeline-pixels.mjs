/**
 * Saves the pixels of every LaneTimeline canvas, and what the pointer and the keyboard read from it, then compares two runs (#4934).
 *   node apps/platform-e2e/scripts/timeline-pixels.mjs --out=<folder> [--app=<address of a served mock app>] [--no-build]
 *   node apps/platform-e2e/scripts/timeline-pixels.mjs --compare=<folder>,<folder>
 * Text is drawn with this machine's fonts, so both runs belong to one machine and one Chromium.
 */
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const root = fileURLToPath(new URL('../../../', import.meta.url)), web = join(root, 'apps/platform-web'), dist = join(web, 'node_modules/.timeline-pixels');
const args = process.argv.slice(2), flag = name => args.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
// One rasteriser for every canvas: on its own Chromium moves a canvas that is read often off the graphics path, and edges change by a shade.
const browser = await chromium.launch({ args: ['--disable-accelerated-2d-canvas'] });

if (flag('compare')) {
  const [before, after] = flag('compare').split(','), names = [...new Set([...readdirSync(before), ...readdirSync(after)])].sort(), page = await browser.newPage();
  const read = (folder, name) => { try { return readFileSync(join(folder, name)); } catch { return null; } };
  let different = 0;
  for (const name of names) {
    const a = read(before, name), b = read(after, name);
    if (a && b && a.equals(b)) continue;
    different++;
    const pixels = a && b && name.endsWith('.png') && await page.evaluate(async images => {
      const [x, y] = await Promise.all(images.map(async src => {
        const image = new Image(); image.src = src; await image.decode();
        const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height }), context = canvas.getContext('2d');
        context.drawImage(image, 0, 0); return context.getImageData(0, 0, image.width || 1, image.height || 1);
      }));
      if (x.width !== y.width || x.height !== y.height) return `size ${x.width}x${x.height} became ${y.width}x${y.height}`;
      let count = 0; for (let i = 0; i < x.data.length; i += 4) if ([0, 1, 2, 3].some(k => x.data[i + k] !== y.data[i + k])) count++;
      return `${count} pixels`;
    }, [a, b].map(file => `data:image/png;base64,${file.toString('base64')}`));
    console.log(name, !a ? 'only in the second' : !b ? 'only in the first' : pixels || 'text differs');
  }
  console.log(`${names.length} files, ${different} different`);
  process.exitCode = different || !names.length ? 1 : 0;
} else {
  const out = flag('out'); if (!out) throw new Error('--out or --compare is needed');
  mkdirSync(out, { recursive: true }); if (readdirSync(out).length) throw new Error(`${out} is not empty`);
  if (!args.includes('--no-build')) execFileSync('pnpm', ['exec', 'vite', 'build', '--config', 'src/dev/fixtures/timeline-pixels/vite.config.ts', '--logLevel', 'error'], { cwd: web, stdio: ['ignore', 'ignore', 'inherit'] });
  const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
  const server = createServer((request, response) => {
    try { const path = normalize(new URL(request.url, 'http://x').pathname), body = readFileSync(join(dist, path)); response.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' }).end(body); } catch { response.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/index.html`;
  let files = 0;

  async function open(address, scale, width) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: scale, locale: 'ko-KR', reducedMotion: 'reduce' });
    page.on('pageerror', error => { console.error(address, error.message); process.exitCode = 1; });
    await page.goto(address); return page;
  }
  /** Drives one timeline through its moves and saves the three canvases after each and, with `reads`, the pointer's text on a grid and the summary. */
  async function record(page, name, reads = true) {
    const chart = page.locator('section:has(> div [data-lane-scroll])').last();
    await chart.locator('[data-lane-scroll]').waitFor(); await page.evaluate(() => document.fonts.ready);
    const settle = () => page.evaluate(() => new Promise(resolve => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(resolve)), 120)));
    const save = async step => {
      await settle();
      const images = await chart.locator('canvas').evaluateAll(list => list.map(canvas => canvas.width && canvas.height ? canvas.toDataURL('image/png').split(',')[1] : ''));
      if (images.length !== 3) throw new Error(`${name}: ${images.length} canvases`);
      images.forEach((image, i) => { writeFileSync(join(out, `${name}.${step}.${['axis', 'bars', 'marks'][i]}.png`), Buffer.from(image, 'base64')); files++; });
      if (!reads) return;
      const text = await chart.locator('canvas[role=img]').evaluate(async canvas => {
        const box = canvas.getBoundingClientRect(), seen = [], next = () => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve)));
        for (let y = 5; y < Math.min(box.height, 260); y += 29) for (let x = 120; x < box.width; x += 131) {
          canvas.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: box.left + x, clientY: box.top + y, pointerId: 1 })); await next();
          const tip = [...document.querySelectorAll('.pointer-events-none.fixed')].find(element => !element.hidden);
          seen.push(`${x},${y} ${tip?.textContent ?? ''}`);
        }
        canvas.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerId: 1 })); await next();
        return seen.join('\n');
      });
      writeFileSync(join(out, `${name}.${step}.txt`), `${text}\n--\n${await chart.innerText()}`); files++;
    };
    await save('open');
    await chart.focus(); for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight'); await page.keyboard.press('Enter'); await save('chosen');
    for (let i = 0; i < 9; i++) await page.keyboard.press('+'); await save('zoomed');
    const box = await chart.locator('canvas[role=img]').boundingBox();
    await page.mouse.move(box.x + 500, box.y + 60); await page.mouse.down(); await page.mouse.move(box.x + 380, box.y + 60, { steps: 4 }); await page.mouse.up(); await page.mouse.move(0, 0); await save('moved');
    await chart.locator('[data-lane-scroll]').evaluate(element => { element.scrollTop = 53; }); await save('scrolled');
    await chart.focus(); for (let i = 0; i < 14; i++) await page.keyboard.press('+'); await save('closest');
    await page.close();
  }

  const index = await open(url, 1, 1440), cases = await index.evaluate(() => window.cases); await index.close();
  const jobs = cases.flatMap(name => [[2, 1440, ''], [1, 1440, '&violet'], [1.25, 700, '']].map(([scale, width, theme]) => async () =>
    record(await open(`${url}?case=${name}${theme}`, scale, width), `${name}-${scale}x-${width}${theme && '-violet'}`, scale === 2)));
  const app = flag('app');
  if (app) {
    const PERIOD = 'v=1&scopeId=MEM&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00';
    jobs.push(async () => record(await open(`${app}/clas/operation-time?${PERIOD}&eqp=PHOTO0105`, 2, 1440), 'app-operation-time'));
    jobs.push(async () => record(await open(`${app}/mars/chart-catalog?${PERIOD}&kind=lane`, 2, 1440), 'app-chart-catalog'));
    jobs.push(async () => record(await open(`${app}/mars/configuration?${PERIOD}&roomNames=PHOTO&status=all&trendItem=cfg-000001`, 2, 1440), 'app-configuration'));
  }
  await Promise.all(Array.from({ length: 6 }, async () => { for (let job = jobs.shift(); job; job = jobs.shift()) await job(); }));
  server.close(); console.log(`${files} files in ${out}`);
}
await browser.close();
