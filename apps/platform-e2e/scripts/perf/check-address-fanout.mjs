// Use a production mock build with --minify false so component names survive.
// node scripts/perf/check-address-fanout.mjs /path/to/build [path/to/measured-limits.json]
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { actions } from './actions.mjs';
import { installCommitFanout } from './commit-fanout.ts';
import { serveStatic } from './serve.mjs';

const guards = [
  { id: 'manage.drawer.open', allowed: ['PlatformDataTable', 'TableBody'], confirms: page => page.getByRole('button', { name: '상세 닫기' }).waitFor() },
  { id: 'table.page.next', allowed: ['PlatformDataTable', 'TableBody', 'ActiveDataRow'], confirms: page => page.getByRole('main').getByText('2/18 페이지').waitFor() },
  { id: 'analysis.condition.granularity', confirms: page => page.getByRole('button', { name: '주', exact: true, pressed: true }).waitFor() },
];

assert(process.argv[2], 'Pass the production mock build directory');
const limits = process.argv[3] ? JSON.parse(await readFile(process.argv[3], 'utf8')) : null;
if (limits) for (const { id } of guards) {
  assert(Number.isInteger(limits[id]) && limits[id] > 0, `Missing positive update limit for ${id}`);
}
const site = await serveStatic(resolve(process.argv[2]));
let browser;
try {
  browser = await chromium.launch();
  for (const { id, confirms, allowed = [] } of guards) {
    const action = actions.find(action => action.id === id);
    assert(action, `Missing inventory action ${id}`);
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR' });
    try {
      page.setDefaultTimeout(12_000);
      await page.addInitScript(installCommitFanout);
      await page.addInitScript(() => {
        localStorage.setItem('platform:role', JSON.stringify('admin'));
        localStorage.setItem('platform:lang', 'ko');
      });
      await page.goto(site.url + action.start);
      await page.getByRole('main').getByRole('heading', { level: 1 }).first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      await action.setup?.(page, action);
      await page.waitForFunction(() => window.__screenCommitFanout.settled());
      await page.evaluate(() => window.__screenCommitFanout.arm());
      await action.input(page, action);
      await confirms(page);
      await page.waitForFunction(() => window.__screenCommitFanout.settled());
      const commits = await page.evaluate(() => window.__screenCommitFanout.read());
      const updates = commits.reduce((total, commit) => total + commit.updates, 0);
      const mounts = commits.reduce((total, commit) => total + commit.mounts, 0);
      const subtreeUpdates = new Map();
      for (const commit of commits) for (const [name, count] of Object.entries(commit.subtreeUpdates)) {
        subtreeUpdates.set(name, (subtreeUpdates.get(name) ?? 0) + count);
      }
      const subtrees = [...subtreeUpdates.keys()].sort();
      const forbidden = subtrees.filter(name => !allowed.includes(name));
      console.log(`${id}: ${updates} updates, ${mounts} mounts, ${commits.length} commits, subtree updates: ${subtrees.map(name => `${name}=${subtreeUpdates.get(name)}`).join(', ') || 'none'}`);
      if (forbidden.length) console.log(`  update roots: ${[...new Set(commits.flatMap(commit => commit.roots))].join(', ')}`);
      assert(updates > 0, `${id}: probe observed no component updates`);
      if (limits) assert(updates <= limits[id], `${id}: whole action rendered ${updates} components (limit ${limits[id]})`);
      assert.deepEqual(forbidden, [], `${id}: whole action updated a settled subtree`);
    } catch (error) {
      console.error(error);
      process.exitCode = 1;
    } finally {
      await page.context().close();
    }
  }
} finally {
  await browser?.close();
  await site.close();
}
