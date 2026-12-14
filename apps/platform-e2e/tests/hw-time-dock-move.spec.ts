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
    test(`T5 leaves the expected focus after a mouse ${action}`, async ({ page }) => {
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

  for (const position of ['center', 'left', 'right', 'top', 'bottom', 'outer left', 'outer right', 'outer top', 'outer bottom'] as const) {
    test(`T2 previews the committed bounds for ${position}`, async ({ page }, testInfo) => {
      await pickUp(page);
      const outer = position.startsWith('outer ');
      const target = (await (outer ? dock(page).locator('.dv-grid-view').first() : group(page, 'tree')).boundingBox())!;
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
    const grid = (await dock(page).locator('.dv-grid-view').first().boundingBox())!;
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
    const target = (await dock(page).locator('.dv-grid-view').first().boundingBox())!;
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
