// Run against a production mock build with --minify false, so the settled subtree names are available.
// node scripts/perf/check-address-fanout.mjs /path/to/built-app
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { actions } from './actions.mjs';
import { serveStatic } from './serve.mjs';

const guards = [
  { id: 'manage.drawer.open', maxRenders: 10 },
  { id: 'table.page.next', maxRenders: 10 },
  { id: 'analysis.condition.granularity', maxRenders: 80, draftChange: ['granularity', 'week'] },
];

function installAddressProbe() {
  let previous = new WeakSet();
  let first = null;
  let before = null;
  let draftChange = null;
  let lastCommit = performance.now();
  const address = () => location.href + JSON.stringify(history.state);
  window.__addressFanout = {
    arm(nextDraftChange) {
      before = address();
      draftChange = nextDraftChange;
      first = null;
    },
    first: () => first,
    settled: () => performance.now() - lastCommit >= 400,
  };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    inject: () => 1,
    onCommitFiberUnmount() {},
    onCommitFiberRoot(_renderer, root) {
      lastCommit = performance.now();
      const next = new WeakSet();
      const recording = before !== null && first === null;
      let draftChanged = false;
      let renders = 0;
      const settled = new Set();
      function visit(start, owner) {
        for (let fiber = start; fiber; fiber = fiber.sibling) {
          next.add(fiber);
          const name = fiber.type?.displayName ?? fiber.type?.name ?? fiber.type?.render?.name;
          const subtree = /^(AppRail(Body)?|AppSidebar(Body)?|PlatformDataTable|TableBody)$/.test(name) ? name : owner;
          const component = [0, 1, 11, 15, 16].includes(fiber.tag);
          if (recording && component && !previous.has(fiber) && (fiber.flags & 1)) {
            renders++;
            if (draftChange && name === 'PlatformSubscriptionSource' && fiber.memoizedProps.mode === 'main') {
              const page = fiber.memoizedProps.snapshot.queryDraft.draft.page;
              draftChanged = page.some(([key, value]) => key === draftChange[0] && value === draftChange[1]);
            }
            if (subtree) settled.add(subtree);
          }
          visit(fiber.child, subtree);
        }
      }
      visit(root.current);
      previous = next;
      // Draft conditions update the main screen owner without writing browser history.
      if (recording && (draftChange ? draftChanged : address() !== before)) {
        first = { renders, settled: Array.from(settled) };
      }
    },
  };
}

assert(process.argv[2], 'Pass the production mock build directory');
const site = await serveStatic(resolve(process.argv[2]));
let browser;
try {
  browser = await chromium.launch();
  for (const { id, maxRenders, draftChange = null } of guards) {
    const action = actions.find(action => action.id === id);
    assert(action, `Missing inventory action ${id}`);
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR' });
    try {
      page.setDefaultTimeout(12_000);
      await page.addInitScript(installAddressProbe);
      await page.addInitScript(() => {
        localStorage.setItem('platform:role', JSON.stringify('admin'));
        localStorage.setItem('platform:lang', 'ko');
      });
      await page.goto(site.url + action.start);
      await page.getByRole('main').getByRole('heading', { level: 1 }).first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      await action.setup?.(page, action);
      // Let deferred chart and popover setup commits finish before sampling the input.
      await page.waitForFunction(() => window.__addressFanout.settled());
      await page.evaluate(change => window.__addressFanout.arm(change), draftChange);
      await action.input(page, action);
      await page.waitForFunction(() => window.__addressFanout.first() !== null, undefined, { timeout: 12_000 });
      if (draftChange) {
        await page.getByRole('button', { name: '주', exact: true, pressed: true }).waitFor();
      }
      const { renders, settled } = await page.evaluate(() => window.__addressFanout.first());
      console.log(`${id}: ${renders} renders, settled subtree updates: ${settled.join(', ') || 'none'}`);
      assert(renders <= maxRenders, `${id}: first address commit rendered ${renders} components (limit ${maxRenders})`);
      assert.deepEqual(settled, [], `${id}: first address commit rendered a settled subtree`);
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
