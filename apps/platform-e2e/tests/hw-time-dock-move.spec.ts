import type { Locator, Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { evidence, nextFrames, signInAs } from './support';

const screen = '/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO';
const drillScreen = '/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO&roomNames=ETCH&roomNames=CVD&roomNames=DIFF&moduleType=PM&drillMotion=Pump&drillModule=PM1&pins=distribution&pins=table&from=2026-09-25T09:00:00&to=2026-10-03T09:00:00';
async function openTabbedFitWorkspace(page: Page, address = drillScreen) {
  // Keep the saved fit layout used to exercise drag and compression with two tabs in a strip.
  await page.addInitScript(() => {
    localStorage.setItem('platform:workspace:v2:admin:hw-time:hw-time-v2', JSON.stringify({
      version: 2, preset: 'step',
      layout: { mode: 'fit', root: { type: 'branch', dir: 'column', sizes: [60, 40], children: [
        { type: 'branch', dir: 'row', sizes: [20, 28, 23, 29], children: [
          { type: 'group', panels: ['tree', 'previous'] },
          { type: 'group', panels: ['motion-breakdown', 'current'] },
          { type: 'group', panels: ['motion-distribution', 'table'] },
          { type: 'group', panels: ['motion-equipment'] },
        ] },
        { type: 'group', panels: ['default-trend'] },
      ] } },
    }));
  });
  await page.goto(address);
}
const workspace = (page: Page) => page.locator('[data-panel-workspace][data-workspace-mode="fit"]');
const dock = (page: Page) => workspace(page).locator('[data-dock-layout]');
const tab = (page: Page, id: string) => dock(page).locator(`[role="tab"][data-tab-panel-id="${id}"]`);
const group = (page: Page, id: string) => dock(page).locator('.dv-groupview', {
  has: page.locator(`[role="tab"][data-tab-panel-id="${id}"]`),
});
const landing = (page: Page) => dock(page).locator('[data-dock-landing]');
const tabStrip = (page: Page, id: string) => group(page, id).locator('.dv-tabs-and-actions-container');
const setStripWidth = (strip: Locator, width: number) => strip.evaluate((element, px) => { element.style.width = `${px}px`; }, width);

function visibleTitleCharacters(strip: Locator) {
  return strip.locator('[data-dock-title] > span').evaluateAll(titles => titles.map(title => {
    const node = title.firstChild!;
    const text = node.textContent!;
    const room = title.getBoundingClientRect().width;
    const range = document.createRange();
    range.selectNodeContents(title);
    if (range.getBoundingClientRect().width <= room) return Array.from(text).length;
    const ellipsis = document.createElement('span');
    ellipsis.style.cssText = 'position:absolute;visibility:hidden';
    ellipsis.style.font = getComputedStyle(title).font;
    ellipsis.textContent = '…';
    document.body.append(ellipsis);
    const ellipsisWidth = ellipsis.getBoundingClientRect().width;
    ellipsis.remove();
    let offset = 0;
    let visible = 0;
    for (const char of text) {
      offset += char.length;
      range.setStart(node, 0);
      range.setEnd(node, offset);
      if (range.getBoundingClientRect().width + ellipsisWidth > room) break;
      visible++;
    }
    return visible;
  }));
}

async function pickUp(page: Page) {
  await page.goto(screen);
  await expect(dock(page).locator('[data-dock-visible="true"] canvas').first()).toBeVisible();
  const title = tab(page, 'current').locator('[data-dock-title]');
  await expect(title).toBeVisible();
  const source = (await title.boundingBox())!;
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
  await page.mouse.down();
}

type Bounds = { x: number; y: number; width: number; height: number };
function expectSameBox(actual: Bounds, expected: Bounds) {
  for (const axis of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(actual[axis] - expected[axis])).toBeLessThanOrEqual(1);
}

test.describe('fit workspace dock move', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  for (const [lang, minimum] of [
    ['ko', [2, 4, 5, 4]], // Full titles.
    ['en', [4, 7, 6, 4]], // Visible prefix lengths on main, including spaces.
  ] as const) {
    test(`200px strips keep the title characters visible on main (${lang})`, async ({ page }, testInfo) => {
      await signInAs(page, 'admin');
      await page.addInitScript(language => localStorage.setItem('platform:lang', language), lang);
      await openTabbedFitWorkspace(page, `${drillScreen}&view=steps`);
      const strips = ['tree', 'motion-distribution'].map(id => tabStrip(page, id));
      for (const strip of strips) {
        await expect(strip.getByRole('tab')).toHaveCount(2);
        await setStripWidth(strip, 200);
      }
      await page.evaluate(() => document.fonts.ready.then(() => {}));
      await expect.poll(async () => {
        const visible = (await Promise.all(strips.map(visibleTitleCharacters))).flat();
        return visible.map((count, index) => Math.min(count, minimum[index]!));
      }, { timeout: 5000 }).toEqual(minimum);
      await evidence(page, testInfo, `200px-dock-titles-${lang}`);
    });
  }

  for (const [lang, title, table] of [
    ['ko', '앞 단계', '표로 보기'],
    ['en', 'Previous step', 'Show as table'],
  ] as const) {
    test(`previous step keeps its full title before the table label after a drop (${lang})`, async ({ page }, testInfo) => {
      await signInAs(page, 'admin');
      await page.addInitScript(language => localStorage.setItem('platform:lang', language), lang);
      await openTabbedFitWorkspace(page, `${drillScreen}&view=steps`);
      const current = group(page, 'current');
      await tab(page, 'current').click();
      await tab(page, 'previous').click();
      await expect(dock(page).locator('[data-dock-panel="current"] canvas').first()).toBeVisible({ timeout: 10000 });
      await expect(dock(page).locator('[data-dock-panel="previous"] canvas').first()).toBeVisible({ timeout: 10000 });
      const original = (await current.boundingBox())!;
      await tab(page, 'previous').hover();
      await page.mouse.down();
      try {
        await page.mouse.move(original.x + original.width / 2, original.y + original.height * 0.14, { steps: 15 });
        await expect(landing(page)).toBeVisible({ timeout: 5000 });
      } finally {
        await page.mouse.up();
      }
      await expect(dock(page)).not.toHaveAttribute('data-dock-gesturing', /.+/);
      const previous = group(page, 'previous');
      const strip = previous.locator('.dv-tabs-and-actions-container');
      const button = strip.getByRole('button', { name: table, exact: true });
      await expect(button).toBeVisible({ timeout: 10000 });
      expect((await previous.boundingBox())!.y).toBeLessThan((await current.boundingBox())!.y);
      await page.evaluate(() => document.fonts.ready.then(() => {}));
      await expect(tab(page, 'previous')).toHaveAccessibleName(title);
      const measure = () => strip.evaluate(header => {
        const text = header.querySelector<HTMLElement>('[data-dock-tab="previous"] > span')!;
        const range = document.createRange();
        range.selectNodeContents(text);
        const tail = header.querySelector('[data-dock-chart-table-slot]')!;
        const live = tail.querySelector('button:not([disabled])')!;
        return {
          width: header.getBoundingClientRect().width,
          titleRoom: text.getBoundingClientRect().width,
          titleWidth: range.getBoundingClientRect().width,
          tableWidth: live.getBoundingClientRect().width,
          tableText: live.textContent?.trim(),
        };
      });
      console.log(lang, JSON.stringify(await measure()));
      await expect.poll(async () => {
        const size = await measure();
        return { fullTitle: size.titleRoom + 0.5 >= size.titleWidth, tableText: size.tableText };
      }, { timeout: 5000 }).toEqual({ fullTitle: true, tableText: '' });
      await evidence(page, testInfo, `previous-step-after-drop-${lang}`);
      if (lang === 'ko') {
        const dots = strip.locator('[data-dock-grip-icon]:visible');
        for (const [width, gripCount, tableText, fullTitle] of [
          [540, 1, table, true],
          [300, 1, '', true],
          [210, 0, '', true],
          [195, 0, '', true],
          [180, 0, '', false],
        ] as const) {
          await setStripWidth(strip, width);
          await expect(dots).toHaveCount(gripCount, { timeout: 5000 });
          await expect.poll(async () => {
            const size = await measure();
            return { tableText: size.tableText, fullTitle: size.titleRoom >= size.titleWidth };
          }, { timeout: 5000 }).toEqual({ tableText, fullTitle });
        }
      }
    });
  }

  for (const id of ['tree', 'motion-distribution'] as const) {
    test(`wide strip has both handles and compact strip keeps the drag area on ${id}`, async ({ page }, testInfo) => {
      await signInAs(page, 'admin');
      await openTabbedFitWorkspace(page, `${drillScreen}&view=steps`);
      const strip = tabStrip(page, id);
      const source = tab(page, id);
      await expect(source).toHaveAttribute('aria-selected', 'true', { timeout: 10000 });
      await setStripWidth(strip, 360);
      await expect(strip.locator('[data-dock-grip-icon]:visible')).toHaveCount(2);
      await expect.poll(() => source.evaluate(element => {
        const grip = element.querySelector('[data-dock-grip-icon]')!.getBoundingClientRect();
        return element.querySelector('[data-dock-title] > span')!.getBoundingClientRect().left - grip.right;
      })).toBeGreaterThanOrEqual(4);
      await setStripWidth(strip, 200);
      await expect(strip.locator('[data-dock-grip-icon]:visible')).toHaveCount(0);
      await expect(source).toHaveCSS('cursor', 'grab');
      await expect(source.locator('[data-dock-title]')).toBeVisible();
      expect((await strip.locator('.dv-void-container').boundingBox())!.width).toBeGreaterThanOrEqual(8);
      await evidence(page, testInfo, `compact-title-${id}`);
    });
  }

  test('a slow sash settles once per width and returns to the same fit', async ({ page }) => {
    await signInAs(page, 'admin');
    await page.addInitScript(() => localStorage.setItem('platform:lang', 'en'));
    await openTabbedFitWorkspace(page, `${drillScreen}&view=steps`);
    const strip = tabStrip(page, 'tree');
    await expect(strip.getByRole('tab')).toHaveCount(2);
    await page.evaluate(() => document.fonts.ready.then(() => {}));
    const fit = () => strip.getAttribute('data-dock-grip-fit');
    const history = await strip.evaluateHandle(element => {
      const states: (string | null)[] = [];
      const observer = new MutationObserver(records => {
        states.push(...records.slice(1).map(record => record.oldValue), element.getAttribute('data-dock-grip-fit'));
      });
      observer.observe(element, { attributeOldValue: true, attributeFilter: ['data-dock-grip-fit'] });
      return { states, stop: () => observer.disconnect() };
    });
    try {
      for (const [width, state] of [[350, null], [280, 'no-grips'], [204, 'tight'], [280, 'no-grips'], [350, null]] as const) {
        const box = (await group(page, 'tree').boundingBox())!;
        const x = box.x + box.width + 3;
        const y = box.y + box.height / 2;
        const before = await fit();
        await page.mouse.move(x, y);
        await page.mouse.down();
        try {
          await page.mouse.move(x + width - box.width, y, { steps: 20 });
          await expect(dock(page)).toHaveAttribute('data-dock-resizing', '');
          await nextFrames(page);
          expect(await fit()).toBe(before);
        } finally {
          await page.mouse.up();
        }
        await expect.poll(fit, { timeout: 5000 }).toBe(state);
        await nextFrames(page);
        expect(await fit()).toBe(state);
      }
      const states = await history.evaluate(value => value.states);
      expect(states.slice(states.indexOf('no-grips'))).toEqual(['no-grips', 'tight', 'no-grips', null]);
    } finally {
      await history.evaluate(value => value.stop());
      await history.dispose();
    }
  });

  test('moves a panel by its title without dots and fits its new single-tab strip', async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    await openTabbedFitWorkspace(page, `${drillScreen}&view=steps`);
    const strip = tabStrip(page, 'table');
    const source = tab(page, 'table').locator('[data-dock-title]');
    await expect(strip.getByRole('tab')).toHaveCount(2);
    await tab(page, 'current').click();
    await tab(page, 'previous').click();
    await expect(dock(page).locator('[data-dock-panel="previous"] canvas').first()).toBeVisible({ timeout: 10000 });
    await setStripWidth(strip, 200);
    await expect(source.locator('[data-dock-grip-icon]')).toBeHidden();
    const target = (await group(page, 'current').boundingBox())!;
    await source.hover();
    await page.mouse.down();
    try {
      await page.mouse.move(target.x + target.width / 2, target.y + target.height * 0.14, { steps: 15 });
      await expect(landing(page)).toBeVisible({ timeout: 5000 });
    } finally {
      await page.mouse.up();
    }
    const single = tabStrip(page, 'table');
    await expect(single.getByRole('tab')).toHaveCount(1);
    await setStripWidth(single, 200);
    await expect(source.locator('[data-dock-grip-icon]')).toBeVisible();
    const available = await single.evaluate(element => {
      const tab = element.querySelector('[role="tab"]')!;
      const actions = element.querySelector('.dv-right-actions-container')!;
      return Math.ceil(tab.getBoundingClientRect().width + actions.getBoundingClientRect().width
        - tab.querySelector('[data-dock-grip-icon]')!.getBoundingClientRect().width
        - Number.parseFloat(getComputedStyle(tab.querySelector('[data-dock-title]')!).columnGap));
    });
    for (const [width, fit] of [[available + 4, 'no-grips'], [available - 4, 'tight']] as const) {
      await setStripWidth(single, width);
      await expect(single).toHaveAttribute('data-dock-grip-fit', fit, { timeout: 5000 });
      await expect.poll(() => visibleTitleCharacters(single), { timeout: 5000 }).toEqual([4]);
    }
    await setStripWidth(single, available - 24);
    await expect.poll(async () => (await visibleTitleCharacters(single))[0], { timeout: 5000 }).toBeLessThan(4);
    await evidence(page, testInfo, 'handleless-title-drop-and-single-strip');
  });

  for (const action of ['click', 'drop', 'Escape'] as const) {
    // Alone: the first chart paints late when CPU is short. It took 2.9 s of the 5 s limit with one worker, and passed the limit on a busy host.
    test(`T5 leaves the expected focus after a mouse ${action}`, { lock: '-exclusive-' }, async ({ page }) => {
      await signInAs(page, 'admin');
      await openTabbedFitWorkspace(page);
      await expect(dock(page).locator('[data-dock-visible="true"] canvas').first()).toBeVisible();
      const source = tab(page, 'previous');
      const title = source.locator('[data-dock-title]');
      await title.hover({ timeout: 5000 });
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.mouse.down();
      if (action !== 'click') {
        const target = (await group(page, 'current').boundingBox())!;
        await page.mouse.move(target.x + target.width / 2, target.y + 30, { steps: 10 });
        await expect(landing(page)).toBeVisible();
        if (action === 'Escape') await page.keyboard.press('Escape');
      }
      await page.mouse.up();
      const focused = action === 'Escape' ? source : page.locator('[data-platform-page-content]');
      await expect(focused).toBeFocused({ timeout: 5000 });
      await expect.poll(() => focused.evaluate(element => element.matches(':focus-visible'))).toBe(action === 'Escape');
    });
  }

  for (const action of ['click', 'inactive click', 'drop', 'Escape', 'Reduce', 'live Reduce'] as const) {
    test(`regrab during a dock settle: ${action}`, async ({ page }, testInfo) => {
      await signInAs(page, 'admin');
      await page.addInitScript(
        pref => localStorage.setItem('platform:motion', pref),
        action === 'Reduce' ? 'reduce' : action === 'live Reduce' ? 'follow' : 'on',
      );
      await openTabbedFitWorkspace(page, `${drillScreen}&view=steps`);
      const first = tab(page, 'previous');
      const second = tab(page, 'default-trend');
      const pressedTab = action === 'inactive click' ? 'motion-distribution'
        : action === 'live Reduce' ? 'motion-breakdown' : 'default-trend';
      const chart = dock(page).locator('[data-dock-panel="default-trend"] canvas').first();
      await first.click();
      await expect(dock(page).locator('[data-dock-panel="previous"] canvas').first()).toBeVisible();
      await expect(chart).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => {}));
      const grid = (await dock(page).locator('[data-panel-workspace-renderer]').first().boundingBox())!;
      const tree = (await group(page, 'tree').boundingBox())!;
      const treeTab = (await tab(page, 'tree').boundingBox())!;
      const probe = await dock(page).evaluateHandle(root => {
        const title = (id: string) => root.querySelector<HTMLElement>(`[data-tab-panel-id="${id}"] [data-dock-title]`)!;
        const canvas = root.querySelector('[data-dock-panel="default-trend"] canvas');
        const group = (id: string) => title(id).closest('.dv-groupview')!;
        const selection = () => {
          const selected = group('previous').querySelector('[aria-selected="true"][data-tab-panel-id]')!
            .getAttribute('data-tab-panel-id');
          const overlay = root.querySelector(`[data-dock-panel="${selected}"]`)!.closest('.dv-render-overlay')!;
          const { clipPath, opacity, transform } = getComputedStyle(overlay);
          return { selected, bounds: box(overlay), clipPath, opacity, transform };
        };
        const layout = () => Array.from(root.querySelectorAll<HTMLElement>('.dv-groupview'), frame => ({
          tabs: Array.from(frame.querySelectorAll('[data-tab-panel-id]'), tab => tab.getAttribute('data-tab-panel-id')),
          box: [frame.offsetLeft, frame.offsetTop, frame.offsetWidth, frame.offsetHeight],
        }));
        const box = (element: Element): Bounds => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return { x, y, width, height };
        };
        const sample = () => {
          const ghost = root.querySelector('[data-dock-lifted-tab]');
          const currentCanvas = root.querySelector<HTMLCanvasElement>('[data-dock-panel="default-trend"] canvas')!;
          return {
            phase: root.getAttribute('data-dock-gesturing'),
            neighbor: box(group('tree')),
            source: box(group('default-trend')),
            canvas: box(currentCanvas),
            canvasReady: currentCanvas.width > 0 && currentCanvas.height > 0,
            retained: currentCanvas === canvas,
            unscaled: [group('default-trend'), currentCanvas.closest('.dv-render-overlay')!].every(element => {
              const transform = getComputedStyle(element).transform;
              if (transform === 'none') return true;
              const matrix = new DOMMatrixReadOnly(transform);
              return matrix.a === 1 && matrix.d === 1;
            }),
            ghost: ghost && { ...box(ghost), opacity: Number(getComputedStyle(ghost).opacity) },
            firstGroup: Array.from(group('previous').querySelectorAll('[data-tab-panel-id]'), tab => tab.getAttribute('data-tab-panel-id')),
          };
        };
        const originalAnimate = Element.prototype.animate;
        let holdSettle = false;
        let holdReturn = false;
        let oldSettle: Animation[] = [];
        let hit: string | null | undefined;
        let frames: ReturnType<typeof sample>[] = [];
        let release: ReturnType<typeof sample> | undefined;
        let selectionAtPress: ReturnType<typeof selection> | undefined;
        let selectionAtPaint: ReturnType<typeof selection> | undefined;
        const holdAnimate: typeof Element.prototype.animate = function (this: Element, ...args) {
          const animation = originalAnimate.apply(this, args);
          const timing = args[1];
          const duration = typeof timing === 'number' ? timing : timing?.duration;
          if (holdSettle && !(animation instanceof CSSAnimation) && duration === 440 && root.contains(this)) {
            animation.pause();
            animation.currentTime = 0;
            oldSettle.push(animation);
          }
          // The way back from the split preview: keep its first frame, so the release starts from a displaced neighbor on any host.
          if (holdReturn && !(animation instanceof CSSAnimation) && duration === 220 && this.matches('.dv-groupview')) animation.pause();
          return animation;
        };
        const restoreAnimate = () => {
          holdSettle = false;
          if (Element.prototype.animate === holdAnimate) Element.prototype.animate = originalAnimate;
        };
        Element.prototype.animate = holdAnimate;
        // This callback precedes settle playback, which is queued by the dock's release handler.
        window.addEventListener('pointerup', () => {
          holdSettle = true;
          requestAnimationFrame(() => { release = sample(); });
        }, { capture: true, once: true });
        return {
          sample,
          selection,
          selectionAtPress: () => selectionAtPress,
          selectionAtPaint: () => selectionAtPaint,
          layout,
          release: () => release,
          holdReturn() { holdReturn = true; },
          restore: restoreAnimate,
          pin() {
            restoreAnimate();
            oldSettle = oldSettle.filter(animation => animation.playState !== 'idle' && animation.playState !== 'finished');
            for (const animation of oldSettle) {
              animation.pause();
              animation.currentTime = 90;
            }
            return oldSettle.length;
          },
          resume() {
            for (const animation of root.getAnimations({ subtree: true })) {
              if (animation.playState === 'paused' && animation.effect?.getTiming().duration === 440) animation.play();
            }
          },
          pressPoint(id: string) {
            const target = title(id);
            window.addEventListener('pointerdown', event => {
              hit = (event.target as Element).closest('[data-tab-panel-id]')?.getAttribute('data-tab-panel-id');
            }, { capture: true, once: true });
            if (id === 'motion-distribution') {
              window.addEventListener('pointerdown', () => {
                selectionAtPress = selection();
                requestAnimationFrame(() => { selectionAtPaint = selection(); });
              }, { once: true });
            }
            for (const time of [90, 120, 150, 180]) {
              for (const animation of oldSettle) animation.currentTime = time;
              const { x, y, width, height } = box(target);
              for (const inset of [0.5, 0.2, 0.8]) {
                const press = { x: Math.round(x + width / 2), y: Math.round(y + height * inset) };
                if (target.contains(document.elementFromPoint(press.x, press.y))) return press;
              }
            }
            throw new Error(`The ${id} title must be a real pointer hit`);
          },
          hit: () => hit,
          recordHandoff(x: number) {
            frames = [];
            const listener = new AbortController();
            window.addEventListener('pointermove', event => {
              if (event.clientX !== x || event.buttons !== 1) return;
              frames.push(sample());
            }, { capture: true, signal: listener.signal });
            window.addEventListener('pointermove', event => {
              if (event.clientX !== x || event.buttons !== 1) return;
              listener.abort();
              // At bubble time the dock has already scheduled its first paint.
              requestAnimationFrame(() => {
                frames.push(sample());
                requestAnimationFrame(() => { frames.push(sample()); });
              });
            }, { signal: listener.signal });
          },
          frames: () => frames,
        };
      });
      try {
        const from = (await first.locator('[data-dock-title]').boundingBox())!;
        await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
        await page.mouse.down();
        if (action !== 'Reduce') {
          // Rest above the space beside the tabs, where the split preview stays, until the neighbor has moved away.
          await page.mouse.move(grid.x + grid.width / 2 - 50, grid.y + 4, { steps: 10 });
          // Wait until the drag preview displaces the neighbor enough that t=90ms of the settle remains > 10px away.
          await expect.poll(
            () => group(page, 'tree').evaluate((element, startY) => Math.abs(element.getBoundingClientRect().y - startY), tree.y),
            { timeout: 3000 },
          ).toBeGreaterThan(40);
          await probe.evaluate(probe => probe.holdReturn());
        }
        await page.mouse.move(grid.x + grid.width / 2, grid.y + 4);
        await expect(landing(page)).toBeVisible({ timeout: 3000 });
        await nextFrames(page);
        await page.mouse.up();
        await nextFrames(page);
        const release = await probe.evaluate(probe => probe.release());
        const pinned = await probe.evaluate(probe => probe.pin());
        const press = await probe.evaluate((probe, id) => probe.pressPoint(id), pressedTab);
        const before = await probe.evaluate(probe => probe.sample());
        expect(before.firstGroup).toEqual(['previous', 'motion-distribution', 'table']);
        expect(before.phase).toBe(action === 'Reduce' ? null : 'settling');
        expect(pinned > 0).toBe(action !== 'Reduce');
        expect(release?.firstGroup).toEqual(before.firstGroup);
        expect(release?.phase).toBe(before.phase);
        if (action === 'Reduce') expect(before.ghost).toBeNull();
        else {
          expect(release?.ghost?.opacity).toBeCloseTo(0.8, 2);
          expect(before.ghost?.opacity).toBeGreaterThan(0);
          expect(Math.abs(before.neighbor.y - tree.y)).toBeGreaterThan(10);
        }

        await page.mouse.move(press.x, press.y);
        if (action === 'drop' || action === 'Escape') await probe.evaluate((probe, x) => probe.recordHandoff(x), press.x + 6);
        if (action === 'inactive click') await expect(tab(page, pressedTab)).toHaveAttribute('aria-selected', 'false');
        const beforeSelection = action === 'inactive click' ? await probe.evaluate(probe => probe.selection()) : undefined;
        const beforeLayout = action === 'live Reduce' ? await probe.evaluate(probe => probe.layout()) : undefined;
        const oldGhost = action === 'live Reduce' ? await dock(page).locator('[data-dock-lifted-tab]').elementHandle() : undefined;
        await page.mouse.down();
        await nextFrames(page);
        const pressed = await probe.evaluate(probe => probe.sample());
        // The production threshold is 5px. A 2px excursion still belongs to the ordinary press.
        await page.mouse.move(press.x + 2, press.y);
        await nextFrames(page);
        const pending = await probe.evaluate(probe => probe.sample());
        expect(await probe.evaluate(probe => probe.hit())).toBe(pressedTab);
        console.log(JSON.stringify({ action, release, before, pressed, pending }));
        for (const pose of [pressed, pending]) {
          expectSameBox(pose.neighbor, before.neighbor);
          expectSameBox(pose.source, before.source);
          expect(pose.ghost).toEqual(before.ghost);
          expect(pose.phase).toBe(before.phase);
        }

        let projected: Bounds | undefined;
        if (action === 'click' || action === 'inactive click' || action === 'Reduce') {
          await page.mouse.up();
          const clicked = await probe.evaluate(probe => probe.sample());
          expectSameBox(clicked.neighbor, before.neighbor);
          expect(clicked.ghost).toEqual(before.ghost);
          expect(clicked.phase).toBe(before.phase);
          if (beforeSelection) {
            const { atPress, firstPaint } = await probe.evaluate(probe => ({
              atPress: probe.selectionAtPress(),
              firstPaint: probe.selectionAtPaint(),
            }));
            console.log(JSON.stringify({ beforeSelection, atPress, firstPaint }));
            expect(atPress?.selected).toBe(pressedTab);
            expect(firstPaint?.selected).toBe(pressedTab);
            // Dockview positions its retained overlay on the frame after activation.
            // The animation is already active in the pointer handler and must paint from the old pose.
            expect(atPress!.clipPath).toBe(beforeSelection.clipPath);
            expect(atPress!.opacity).toBe(beforeSelection.opacity);
            expectSameBox(firstPaint!.bounds, beforeSelection.bounds);
            expect(firstPaint!.clipPath).toBe(beforeSelection.clipPath);
            expect(firstPaint!.opacity).toBe(beforeSelection.opacity);
          }
          await probe.evaluate(probe => probe.resume());
          await expect(page.locator('[data-platform-page-content]')).toBeFocused();
          await expect(tab(page, pressedTab)).toHaveAttribute('aria-selected', 'true');
        } else if (action === 'live Reduce') {
          await page.mouse.move(press.x + 6, press.y);
          await expect(dock(page)).toHaveAttribute('data-dock-gesturing', 'held');
          const ghosts = dock(page).locator('[data-dock-lifted-tab]');
          const oldFlight = await oldGhost!.evaluateHandle(ghost => ({
            // Cancellation replaces Animation.finished. Observe the promises for the flights active now.
            completion: Promise.allSettled(ghost.getAnimations().map(animation => animation.finished)),
          }));
          await evidence(page, testInfo, 'dock-regrab-live-reduce-before');
          await expect(ghosts).toHaveCount(2);
          const oldGhostIsVisible = await oldGhost!.evaluate(ghost =>
            ghost.isConnected && Number(getComputedStyle(ghost).opacity) > 0,
          );
          expect(oldGhostIsVisible).toBe(true);
          await page.emulateMedia({ reducedMotion: 'reduce' });
          await expect(ghosts).toHaveCount(0, { timeout: 3000 });
          await expect(tab(page, pressedTab)).toBeFocused();
          await page.mouse.up();
          await oldFlight.evaluate(async flight => { await flight.completion; });
          await nextFrames(page);
          expect(await probe.evaluate(probe => probe.layout())).toEqual(beforeLayout);
          await expect(tab(page, pressedTab)).toBeFocused();
        } else {
          await page.mouse.move(press.x + 6, press.y);
          await nextFrames(page);
          const frames = await probe.evaluate(probe => probe.frames());
          console.log(JSON.stringify({ action, handoff: frames }));
          expect(frames).toHaveLength(3);
          expect(frames[0]!.phase).toBe('settling');
          expect(frames[1]!.phase).toBe('held');
          const firstHeld = frames[1]!;
          expectSameBox(firstHeld.neighbor, before.neighbor);
          expectSameBox(firstHeld.source, { ...before.source, x: before.source.x + 6 });
          expectSameBox(firstHeld.canvas, { ...before.canvas, x: before.canvas.x + 6 });
          expect(firstHeld.ghost).toEqual(before.ghost);
          for (const frame of frames) {
            expect(frame.canvasReady && frame.retained && frame.unscaled).toBe(true);
          }
          await probe.evaluate(probe => probe.resume());
          const drop = { x: treeTab.x + treeTab.width * 0.75, y: treeTab.y + 6 };
          expect(drop.y).toBeLessThan(firstHeld.neighbor.y);
          await page.mouse.move(drop.x, drop.y);
          await expect(landing(page)).toBeVisible({ timeout: 3000 });
          projected = (await landing(page).boundingBox())!;
          expect(projected.x).toBe(tree.x);
          expect(projected.y).toBe(tree.y);
          expect(projected.width).toBe(before.neighbor.width);
          await expect(dock(page).locator('[data-dock-lifted-tab]')).toHaveCount(0, { timeout: 2000 });
          await expect(dock(page)).toHaveAttribute('data-dock-gesturing', 'held');
          if (action === 'Escape') await page.keyboard.press('Escape');
          await page.mouse.up();
          await expect(action === 'Escape' ? second : page.locator('[data-platform-page-content]')).toBeFocused();
        }

        await expect(dock(page)).not.toHaveAttribute('data-dock-gesturing', /.+/);
        await expect(dock(page).locator('[data-dock-lifted-tab]')).toHaveCount(0);
        if (beforeSelection) {
          const settled = await probe.evaluate(probe => probe.selection());
          expect(settled.selected).toBe(pressedTab);
          expect(Math.abs(settled.bounds.y - beforeSelection.bounds.y)).toBeGreaterThan(10);
        }
        await expect(group(page, 'previous').locator('[data-tab-panel-id="motion-distribution"]')).toBeVisible();
        await expect(group(page, 'tree').locator('[data-tab-panel-id="default-trend"]')).toHaveCount(action === 'drop' ? 1 : 0);
        if (action === 'drop') expectSameBox((await group(page, 'default-trend').boundingBox())!, projected!);
        await expect(chart).toBeVisible();
        expect((await probe.evaluate(probe => probe.sample())).retained).toBe(true);
        await evidence(page, testInfo, `dock-regrab-${action}`);
      } finally {
        await probe.evaluate(probe => probe.restore());
        await probe.dispose();
      }
    });
  }

  for (const position of ['center', 'left', 'right', 'top', 'bottom', 'outer left', 'outer right', 'outer top', 'outer bottom'] as const) {
    test(`T2 previews the committed bounds for ${position}`, async ({ page }, testInfo) => {
      await pickUp(page);
      const outer = position.startsWith('outer ');
      const target = (await (outer ? dock(page).locator('[data-panel-workspace-renderer]').first() : group(page, 'tree')).boundingBox())!;
      const [x, y] = {
        center: [0.5, 0.6],
        left: [0.14, 0.6],
        right: [0.86, 0.6],
        top: [0.5, 0.22],
        bottom: [0.5, 0.86],
        'outer left': [0.006, 0.5],
        'outer right': [0.994, 0.5],
        'outer top': [0.5, 0.006],
        'outer bottom': [0.5, 0.994],
      }[position];
      await page.mouse.move(target.x + target.width * x, target.y + target.height * y, { steps: 10 });
      await expect(landing(page)).toBeVisible();
      await expect(landing(page)).toHaveText(/.+ · .+/);
      const preview = (await landing(page).boundingBox())!;
      await evidence(page, testInfo, 'named-landing');
      await page.mouse.up();
      await expect(landing(page)).toHaveCount(0);
      await expect(dock(page)).not.toHaveAttribute('data-dock-gesturing', /.+/);
      expectSameBox((await group(page, 'current').boundingBox())!, preview);
    });
  }

  test('T2 preserves the group bounds and commits the previewed tab order', async ({ page }) => {
    await pickUp(page);
    const tree = (await group(page, 'tree').boundingBox())!;
    await page.mouse.move(tree.x + tree.width / 2, tree.y + tree.height * 0.6, { steps: 10 });
    await expect(landing(page)).toBeVisible();
    await page.mouse.up();
    await expect(dock(page)).not.toHaveAttribute('data-dock-gesturing', /.+/);

    const tabs = group(page, 'tree').locator('[role="tab"][data-tab-panel-id]');
    const order = () => tabs.evaluateAll(items => items.map(item => item.getAttribute('data-tab-panel-id')));
    await expect(tabs).toHaveCount(2);
    const before = await order();
    const from = (await tabs.first().boundingBox())!;
    const to = (await tabs.last().boundingBox())!;
    const existing = (await group(page, 'tree').boundingBox())!;
    await page.mouse.move(from.x + from.width * 0.35, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width * 0.8, to.y + to.height / 2, { steps: 10 });
    await expect(landing(page)).toBeVisible();
    expectSameBox((await landing(page).boundingBox())!, existing);
    await page.mouse.up();
    await expect(dock(page)).not.toHaveAttribute('data-dock-gesturing', /.+/);
    await expect.poll(order).toEqual([...before].reverse());
    expectSameBox((await group(page, 'tree').boundingBox())!, existing);
  });

  test('T2 keeps the group with its remaining tabs when its active tab is picked up', async ({ page }) => {
    await pickUp(page);
    const tree = (await group(page, 'tree').boundingBox())!;
    await page.mouse.move(tree.x + tree.width / 2, tree.y + tree.height * 0.6, { steps: 10 });
    await expect(landing(page)).toBeVisible();
    await page.mouse.up();
    await expect(dock(page)).not.toHaveAttribute('data-dock-gesturing', /.+/);
    await tab(page, 'current').click();

    const from = (await tab(page, 'current').boundingBox())!;
    const grid = (await dock(page).locator('[data-panel-workspace-renderer]').first().boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(grid.x + grid.width / 2, grid.y + 4, { steps: 10 });
    await expect(landing(page)).toBeVisible();
    const slot = (await landing(page).boundingBox())!;
    await expect.poll(async () => (await group(page, 'tree').boundingBox())!.y).toBeGreaterThan(slot.y + slot.height - 1);
    await page.mouse.up();
    await expect(dock(page)).not.toHaveAttribute('data-dock-gesturing', /.+/);
    expectSameBox((await group(page, 'current').boundingBox())!, slot);
  });

  test('T6 renders a live, unscaled chart through the settle', async ({ page }) => {
    await pickUp(page);
    const target = (await dock(page).locator('[data-panel-workspace-renderer]').first().boundingBox())!;
    await page.mouse.move(target.x + target.width * 0.5, target.y + 4, { steps: 10 });
    await expect(landing(page)).toBeVisible();

    type Frame = { x: number; y: number; width: number; backing: number; scaled: boolean; painted: boolean; retained: boolean; bar: number; phase: string | undefined };
    await page.evaluate(() => {
      const root = document.querySelector<HTMLElement>('[data-panel-workspace] [data-dock-layout]')!;
      const panelSelector = '[data-dock-panel="current"]';
      const original = root.querySelector(`${panelSelector} canvas`);
      const frames: Frame[] = [];
      const evidenceWindow = window as Window & { dockMoveFrames?: Frame[] };
      let release = 0;
      const timeout = performance.now() + 3000;
      window.addEventListener('pointerup', () => { release = performance.now(); }, { capture: true, once: true });
      function sample() {
        const panel = root.querySelector<HTMLElement>(panelSelector);
        const canvas = panel?.querySelector('canvas');
        const phase = root.dataset.dockGesturing;
        if (panel && canvas?.width && canvas.height) {
          const { width } = canvas.getBoundingClientRect();
          const { x, y } = panel.getBoundingClientRect();
          let scaled = false;
          for (let element: HTMLElement | null = canvas; element && element !== root; element = element.parentElement) {
            const transform = getComputedStyle(element).transform;
            if (transform === 'none') continue;
            const matrix = new DOMMatrixReadOnly(transform);
            scaled ||= Math.abs(matrix.a - 1) > 0.001 || Math.abs(matrix.d - 1) > 0.001;
          }
          // Measure the colored bar pixels near the top of this HW Time plot.
          const sampleHeight = Math.min(canvas.height, Math.round(120 * devicePixelRatio));
          const pixels = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, sampleHeight).data;
          let painted = false;
          let bar = 0;
          if (pixels) {
            for (let row = 0; row < sampleHeight; row += 3) {
              let run = 0;
              for (let column = 0; column < canvas.width; column += 2) {
                const index = (row * canvas.width + column) * 4;
                painted ||= pixels[index + 3]! > 0;
                const channels = [pixels[index]!, pixels[index + 1]!, pixels[index + 2]!];
                run = Math.max(...channels) - Math.min(...channels) > 45 ? run + 2 : 0;
                bar = Math.max(bar, run);
              }
            }
          }
          frames.push({ x, y, width, backing: canvas.width / devicePixelRatio, scaled, painted,
            retained: canvas === original, bar: bar / devicePixelRatio, phase });
        } else {
          frames.push({ x: 0, y: 0, width: 0, backing: 0, scaled: false, painted: false, retained: false, bar: 0, phase });
        }
        const now = performance.now();
        if ((release && now - release > 650) || now > timeout) evidenceWindow.dockMoveFrames = frames;
        else requestAnimationFrame(sample);
      }
      sample();
    });
    await page.mouse.up();
    const frames = await page.waitForFunction(() => (window as Window & { dockMoveFrames?: Frame[] }).dockMoveFrames)
      .then(handle => handle.jsonValue());
    if (!frames) throw new Error('The frame sampler stopped without publishing its evidence');
    const lastHeld = frames.filter(sample => sample.phase === 'held').at(-1)!;
    const settling = frames.filter(sample => sample.phase === 'settling');
    console.log(JSON.stringify({ lastHeld, first: settling.slice(0, 4), end: frames.at(-1) }));
    expect(settling.length).toBeGreaterThan(1);
    expect(Math.abs(settling[0]!.x - lastHeld.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(settling[0]!.y - lastHeld.y)).toBeLessThanOrEqual(1);
    for (const frame of frames) {
      expect(frame.width).toBeGreaterThan(0);
      expect(frame.scaled).toBe(false);
      expect(frame.painted).toBe(true);
      expect(frame.retained).toBe(true);
    }
    const end = frames.at(-1)!;
    expect(Math.abs(end.width - end.backing)).toBeLessThanOrEqual(1);
    expect(Math.abs(settling.at(-1)!.width - end.width)).toBeLessThanOrEqual(1);
    expect(end.bar).toBeGreaterThan(0);
    expect(Math.abs(settling.at(-1)!.bar - end.bar)).toBeLessThanOrEqual(2);
  });
});

test.describe('unselected compact dock titles', () => {
  test.use({ deviceScaleFactor: 3 });

  for (const lang of ['ko', 'en'] as const) {
    test(`unselected title keeps its inner start padding in a compact strip (${lang})`, async ({ page }, testInfo) => {
      await signInAs(page, 'admin');
      await page.addInitScript(language => localStorage.setItem('platform:lang', language), lang);
      await openTabbedFitWorkspace(page, `${drillScreen}&view=steps`);
      const source = tab(page, 'table');
      const strip = group(page, 'table').locator('.dv-tabs-and-actions-container');
      await expect(source).toHaveAttribute('aria-selected', 'false');
      await page.evaluate(() => document.fonts.ready.then(() => {}));
      const measure = () => source.evaluate(element => {
        const title = element.querySelector<HTMLElement>('[data-dock-title]')!;
        const text = title.querySelector('span')!.getBoundingClientRect();
        const header = element.closest('.dv-tabs-and-actions-container')!;
        const style = getComputedStyle(title);
        return {
          inset: Number.parseFloat(style.paddingInlineStart),
          end: Number.parseFloat(style.paddingInlineEnd),
          textWidth: text.width,
          grabWidth: header.querySelector('.dv-void-container')!.getBoundingClientRect().width,
        };
      });
      await strip.evaluate(element => { element.style.width = '360px'; });
      await expect(strip.locator('[data-dock-grip-icon]:visible')).toHaveCount(2);
      const wide = await measure();
      await setStripWidth(strip, 170);
      await expect(strip).toHaveAttribute('data-dock-grip-fit', 'tight');
      const compact = await measure();
      console.log(lang, JSON.stringify({ wide, compact }));
      expect(wide.inset).toBeGreaterThan(0);
      expect(compact.inset).toBe(wide.inset);
      expect(compact.end).toBe(0);
      expect(compact.grabWidth).toBeGreaterThanOrEqual(8);
      await testInfo.attach(`evidence:unselected-compact-title-${lang}`, { body: await strip.screenshot({ scale: 'device' }), contentType: 'image/png' });
    });
  }
});

test('a fractional sash keeps its hit lane and chart body aligned through a live container resize', async ({ page }) => {
  await signInAs(page, 'admin');
  await openTabbedFitWorkspace(page);
  const region = dock(page);
  const frames = region.locator('[data-dock-group]:not([data-dock-floating])');
  await expect(frames).toHaveCount(5);
  const sash = region.locator('[data-dock-separator][aria-orientation="vertical"]').first();
  await expect(sash).toBeVisible();
  await region.evaluate(element => { element.style.width = 'calc(100% - 0.375px)'; });
  await nextFrames(page);
  const first = frames.first();
  const body = first.locator('[data-dock-visible="true"] [data-dock-panel-content]');
  const initial = (await first.boundingBox())!;
  const bodyWidth = (await body.boundingBox())!.width;
  const lane = (await sash.boundingBox())!;
  const x = lane.x + lane.width / 2;
  const y = lane.y + lane.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  try {
    await page.mouse.move(x + 48, y, { steps: 6 });
    await expect.poll(async () => (await first.boundingBox())!.width).toBeGreaterThan(initial.width + 20);
    await region.evaluate(element => { element.style.width = 'calc(100% - 60.375px)'; });
    await nextFrames(page);
    const gap = async () => {
      const [a, b, handle] = await Promise.all([first.boundingBox(), frames.nth(1).boundingBox(), sash.boundingBox()]);
      return Math.abs(handle!.x + handle!.width / 2 - (a!.x + a!.width + b!.x) / 2);
    };
    expect(await gap()).toBeLessThanOrEqual(1);
    expect((await body.boundingBox())!.width).toBeCloseTo(bodyWidth, 0);
  } finally {
    await page.mouse.up();
  }
  await expect(region).not.toHaveAttribute('data-dock-resizing', '');
  await expect.poll(async () => (await body.boundingBox())!.width).toBeGreaterThan(bodyWidth);
});

test('a native tab drag accents the bottom-row target and a whole-group drag clears it', async ({ page }) => {
  await signInAs(page, 'admin');
  await page.goto('/mars/cycle-time?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00');
  const workspace = page.locator('[data-panel-workspace][data-workspace-mode="stack"]');
  const rows = workspace.locator('[data-dock-row-separator]');
  const tab = workspace.getByRole('tab', { name: '사이클타임 추세' });
  await expect(tab).toBeVisible();
  await expect(rows).toHaveCount(3);
  await workspace.getByRole('button', { name: '사이클타임 요약 동작' }).click();
  await page.getByRole('menuitem', { name: '아래 새 줄로 옮기기' }).click();
  await expect(rows).toHaveCount(4);
  const rowBoxes = await rows.evaluateAll(separators => separators.map(separator => separator.getBoundingClientRect().top));
  expect(rowBoxes.every((top, index) => index === 0 || top > rowBoxes[index - 1]!)).toBe(true);
  const grip = workspace.locator('.dv-void-container[draggable="true"]').first();
  const strip = workspace.locator('[data-dock-drop-below]');
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  try {
    await tab.dispatchEvent('dragstart', { dataTransfer: transfer });
    await expect(strip).toBeVisible();
    const idle = await strip.evaluate(element => getComputedStyle(element).borderTopColor);
    await strip.dispatchEvent('dragover', { dataTransfer: transfer });
    await expect.poll(() => strip.evaluate(element => getComputedStyle(element).borderTopColor)).not.toBe(idle);
    await grip.dispatchEvent('dragstart', { dataTransfer: transfer });
    await strip.dispatchEvent('dragover', { dataTransfer: transfer });
    await expect(strip).toHaveCSS('border-top-color', idle);
    await strip.dispatchEvent('drop', { dataTransfer: transfer });
    await expect(rows).toHaveCount(4);
    await expect(strip).toBeHidden();
  } finally {
    await tab.dispatchEvent('dragend', { dataTransfer: transfer });
    await transfer.dispose();
  }
});
