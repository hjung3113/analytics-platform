import { writeFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { signInAs } from './support';

const hwTime = '/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-12-03T00:00:00&to=2026-12-11T00:00:00&moduleType=PM&drillMotion=Pump&drillModule=PM1&motionEquipment=PHOTO0105';
type ScrollCall = ScrollToOptions & { time: number; before: number; after: number; route: string };
type Probe = {
  calls: ScrollCall[];
  heldEnds: number[];
  fallbackHeld?: boolean;
  reduceAt?: number;
  main?: HTMLElement;
};
declare global {
  interface Window { workspaceScrollProbe: Probe }
}

async function openStack(page: Page, reduceDuringReset = false) {
  await signInAs(page, 'admin');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.addInitScript(reduceOnReset => {
    localStorage.setItem('platform:motion', 'follow');
    const probe: Probe = window.workspaceScrollProbe = { calls: [], heldEnds: [] };
    // A smooth scroll request arms one 2000 ms fallback timer right before its `scrollTo`. Hold that timer so a slow
    // runner cannot retire the request through the fallback; every other 2000 ms timer keeps running.
    const setTimeout = window.setTimeout.bind(window);
    const clearTimeout = window.clearTimeout.bind(window);
    let fallback: number | undefined;
    window.setTimeout = ((handler: TimerHandler, delay?: number, ...rest: unknown[]) => {
      const timer = setTimeout(handler, delay, ...rest);
      if (delay === 2000) {
        fallback = timer;
        setTimeout(() => { if (fallback === timer) fallback = undefined; }, 0);
      }
      return timer;
    }) as typeof window.setTimeout;
    const motionQuery = '(prefers-reduced-motion: reduce)';
    const motionLists = new Set<MediaQueryList>();
    if (reduceOnReset) {
      const matchMedia = window.matchMedia.bind(window);
      window.matchMedia = query => {
        const list = matchMedia(query);
        if (query === motionQuery) motionLists.add(list);
        return list;
      };
    }
    const scrollTo = HTMLElement.prototype.scrollTo;
    HTMLElement.prototype.scrollTo = function (...args: [options?: ScrollToOptions] | [number, number]) {
      const before = this.scrollTop;
      Reflect.apply(scrollTo, this, args);
      if (this.id === 'platform-main' && args[0] && typeof args[0] !== 'number') {
        if (fallback !== undefined && args[0].behavior === 'smooth') {
          // Never released: the init script's own `change` listener runs before the app's subscriber.
          clearTimeout(fallback);
          fallback = undefined;
          probe.fallbackHeld = true;
        }
        probe.calls.push({ ...args[0], time: performance.now(), before, after: this.scrollTop, route: location.pathname });
        if (reduceOnReset && this === probe.main && args[0].top === 0 && location.pathname === '/mars/cycle-time') {
          // Deliver Reduce inside the reset, before React can dispose of the outgoing screen in a later commit.
          for (const list of motionLists) {
            Object.defineProperty(list, 'matches', { value: true });
            list.dispatchEvent(new MediaQueryListEvent('change', { media: motionQuery, matches: true }));
          }
        }
      }
    };
    document.addEventListener('scrollend', event => {
      // Exercise the ordering in which Reduce can arrive before this smooth request's completion.
      if (event.target === probe.main && probe.reduceAt === undefined) {
        probe.heldEnds.push(performance.now());
        event.stopImmediatePropagation();
      }
    }, true);
    matchMedia(motionQuery).addEventListener('change', event => {
      if (event.matches) probe.reduceAt = performance.now();
    });
  }, reduceDuringReset);
  await page.goto(hwTime);
  await expect(page.locator('[data-dock-panel=motion-breakdown]')).toBeVisible();
  const stack = page.locator('[data-panel-workspace][data-workspace-mode=stack]');
  if (!await stack.count()) {
    await page.getByRole('button', { name: '배치', exact: true }).click();
    await page.getByRole('menuitemradio', { name: '아래로 쌓기', exact: true }).click();
  }
  await expect(stack).toBeVisible();
}

async function beginFocusedReveal(page: Page) {
  await page.evaluate(() => {
    window.workspaceScrollProbe.main = document.getElementById('platform-main')!;
  });
  await page.getByRole('button', { name: '패널 추가', exact: true }).click();
  await page.getByRole('dialog', { name: '패널 추가', exact: true }).getByRole('option', { name: '원본 표', exact: true }).click();
  const tab = page.locator('[role=tab][data-tab-panel-id=table]');
  await expect(tab).toBeFocused();
  await page.waitForFunction(() =>
    window.workspaceScrollProbe.calls.some(call => call.behavior === 'smooth' && (call.top ?? 0) > 100)
    && window.workspaceScrollProbe.main!.scrollTop >= 100);
  return tab;
}

for (const scenario of [
  { title: 'expires on accepted route reset', navigate: true, insideReset: false },
  { title: 'expires before the outgoing screen can unmount', navigate: true, insideReset: true },
  { title: 'settles on Reduce on the same screen', navigate: false, insideReset: false },
]) {
  test(`stacked focused reveal ${scenario.title}`, async ({ page }, testInfo) => {
    const { navigate, insideReset } = scenario;
    await openStack(page, insideReset);
    const tab = await beginFocusedReveal(page);
    if (navigate) {
      await page.getByRole('button', { name: '메뉴 검색…' }).click();
      await page.getByRole('combobox', { name: '메뉴 검색' }).fill('사이클타임 상세');
      await page.getByRole('option', { name: /사이클타임 상세/ }).first().click();
      await page.waitForURL('**/mars/cycle-time**');
      await page.waitForFunction(() => {
        const { main, calls } = window.workspaceScrollProbe;
        return main === document.getElementById('platform-main')
          && calls.some(call => call.top === 0 && call.after === 0 && call.route === '/mars/cycle-time');
      });
    }
    const before = await page.locator('#platform-main').evaluate(main => ({
      position: main.scrollTop, maximum: main.scrollHeight - main.clientHeight,
    }));
    if (!insideReset) await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(() => window.workspaceScrollProbe.reduceAt !== undefined);
    if (navigate) {
      await expect(page.getByRole('heading', { name: '사이클타임 상세', exact: true })).toBeVisible();
      await page.waitForFunction(() => {
        const main = document.getElementById('platform-main')!;
        return main.scrollHeight > main.clientHeight + 100;
      });
    }
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const settled = await page.locator('#platform-main').evaluate(main => {
      const { calls, heldEnds, fallbackHeld, reduceAt } = window.workspaceScrollProbe;
      const rect = main.getBoundingClientRect();
      const focus = document.activeElement?.getBoundingClientRect();
      return {
        calls, heldEnds, fallbackHeld, reduceAt, position: main.scrollTop, maximum: main.scrollHeight - main.clientHeight,
        viewport: { top: rect.top, bottom: rect.bottom }, focus: focus ? { top: focus.top, bottom: focus.bottom } : null,
      };
    });
    await writeFile(testInfo.outputPath('samples.json'), JSON.stringify({ before, ...settled }, null, 2));
    await page.screenshot({ path: testInfo.outputPath('settled.png') });
    const smooth = settled.calls.find(call => call.behavior === 'smooth')!;
    // The fallback would expire the request and hide a replay if the fixture reached Reduce too late.
    expect(settled.fallbackHeld).toBe(true);
    if (navigate) {
      expect(before.position).toBe(0);
      expect(settled.position).toBe(0);
      expect(settled.calls.filter(call => call.behavior === 'auto')).toEqual([]);
    } else {
      expect(settled.calls.at(-1)).toMatchObject({ top: smooth.top, behavior: 'auto' });
      expect(settled.position).toBeCloseTo(Math.min(smooth.top!, settled.maximum), 0);
      await expect(tab).toBeFocused();
    }
  });
}

test('Shift+Tab from a placed row keeps the preceding dock focus in view', async ({ page }, testInfo) => {
  await openStack(page);
  // Give the last row enough trailing scroll range to align fully under sticky chrome.
  await page.addStyleTag({ content: '#platform-main { padding-bottom: 240px }' });
  const tab = page.locator('[role=tab][data-tab-panel-id=tree]');
  const group = page.locator('.dv-groupview', { has: tab });
  await group.locator('[data-dock-group-menu]').click();
  const item = page.getByRole('menuitem', { name: '아래 새 줄로 옮기기', exact: true });
  await expect(item).toBeVisible();
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  // Trigger the real menu handler and step Dockview through the first placement and focus return.
  await item.evaluate(element => (element as HTMLElement).click());
  await page.clock.runFor(75);
  await expect(tab).toBeFocused();
  const placed = await tab.evaluate(element => ({ top: element.getBoundingClientRect().top, y: document.getElementById('platform-main')!.scrollTop }));
  await page.keyboard.press('Shift+Tab');
  async function sample() {
    return page.evaluate(() => {
      const main = document.getElementById('platform-main')!;
      const focus = document.activeElement!;
      const { top, bottom } = focus.getBoundingClientRect();
      const chrome = Array.from(main.querySelectorAll('[data-page-sticky-header], [data-query-bar][data-query-bar-collapsed]'))
        .reduce((sum, element) => sum + element.getBoundingClientRect().height, 0);
      return {
        y: main.scrollTop, top, bottom, chrome, viewportBottom: main.getBoundingClientRect().bottom,
        panel: focus.closest('[data-dock-panel]')?.getAttribute('data-dock-panel'),
        group: focus.closest('.dv-groupview')?.querySelector('[role=tab][aria-selected=true]')?.getAttribute('data-tab-panel-id'),
      };
    });
  }
  const traversed = await sample();
  await page.clock.runFor(350);
  const settled = await sample();
  await writeFile(testInfo.outputPath('samples.json'), JSON.stringify({ placed, traversed, settled }, null, 2));
  await page.screenshot({ path: testInfo.outputPath('settled.png'), timeout: 5000 });
  expect(traversed.y).toBeLessThan(placed.y);
  expect(traversed.top).toBeGreaterThanOrEqual(traversed.chrome - 1);
  expect(traversed.bottom).toBeLessThanOrEqual(traversed.viewportBottom + 1);
  expect(settled).toEqual(traversed);
});
