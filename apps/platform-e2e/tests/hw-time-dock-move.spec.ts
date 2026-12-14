import type { Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { evidence, signInAs } from './support';

const screen = '/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO';
const drillScreen = '/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO&roomNames=ETCH&roomNames=CVD&roomNames=DIFF&moduleType=PM&drillMotion=Pump&drillModule=PM1&pins=distribution&pins=table&from=2026-09-25T09:00:00&to=2026-10-03T09:00:00';
const workspace = (page: Page) => page.locator('[data-panel-workspace][data-workspace-mode="fit"]');
const dock = (page: Page) => workspace(page).locator('[data-dock-layout]');
const tab = (page: Page, id: string) => dock(page).locator(`[role="tab"][data-tab-panel-id="${id}"]`);
const group = (page: Page, id: string) => dock(page).locator('.dv-groupview', {
  has: page.locator(`[role="tab"][data-tab-panel-id="${id}"]`),
});
const landing = (page: Page) => dock(page).locator('[data-dock-landing]');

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

  for (const [lang, title, table] of [
    ['ko', '앞 단계', '표로 보기'],
    ['en', 'Previous step', 'Show as table'],
  ] as const) {
    test(`previous step keeps its full title before the table label after a drop (${lang})`, async ({ page }, testInfo) => {
      await signInAs(page, 'admin');
      await page.addInitScript(language => localStorage.setItem('platform:lang', language), lang);
      await page.goto(`${drillScreen}&view=steps`);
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
    });
  }

  for (const id of ['tree', 'motion-distribution'] as const) {
    test(`compact strip preserves handle spacing and left inset on ${id}`, async ({ page }, testInfo) => {
      await signInAs(page, 'admin');
      await page.goto(`${drillScreen}&view=steps`);
      const pane = group(page, id);
      const strip = pane.locator('.dv-tabs-and-actions-container');
      const source = tab(page, id);
      await expect(source).toHaveAttribute('aria-selected', 'true', { timeout: 10000 });
      await strip.evaluate(element => { element.style.width = '360px'; });
      await expect(strip).not.toHaveAttribute('data-dock-grips-compact', '', { timeout: 5000 });
      const measure = () => source.evaluate(element => {
        const title = element.querySelector<HTMLElement>('[data-dock-title]')!;
        const grip = title.querySelector('[data-dock-grip-icon]')!.getBoundingClientRect();
        const text = title.querySelector('span')!.getBoundingClientRect();
        const header = element.closest('.dv-tabs-and-actions-container')!;
        return {
          gap: text.left - grip.right,
          inset: grip.left - element.getBoundingClientRect().left,
          titleRoom: text.width,
          tabWidth: element.getBoundingClientRect().width,
          tabsWidth: header.querySelector('.dv-scrollable')!.getBoundingClientRect().width,
          groupGrab: header.querySelector('.dv-void-container')!.getBoundingClientRect().width,
        };
      });
      const wide = await measure();
      // The 200px width exercises compact tabs with the same desktop viewport and actions.
      await strip.evaluate(element => { element.style.width = '200px'; });
      await expect(strip).toHaveAttribute('data-dock-grips-compact', '', { timeout: 5000 });
      const narrow = await measure();
      console.log(id, JSON.stringify({ wide, narrow }));
      expect(narrow.gap).toBeGreaterThanOrEqual(4);
      expect(narrow.inset).toBeCloseTo(wide.inset, 1);
      expect(narrow.groupGrab).toBeGreaterThanOrEqual(8);
      await testInfo.attach(`evidence:compact-grip-${id}`, { body: await strip.screenshot(), contentType: 'image/png' });
    });
  }

  for (const action of ['click', 'drop', 'Escape'] as const) {
    test(`T5 leaves the expected focus after a mouse ${action}`, async ({ page }) => {
      await signInAs(page, 'admin');
      await page.goto(drillScreen);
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
      await page.goto(`${drillScreen}&view=steps`);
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
      await expect(strip).not.toHaveAttribute('data-dock-grips-compact', '');
      const wide = await measure();
      await strip.evaluate(element => { element.style.width = '200px'; });
      await expect(strip).toHaveAttribute('data-dock-grips-compact', '');
      const compact = await measure();
      console.log(lang, JSON.stringify({ wide, compact }));
      expect(wide.inset).toBeGreaterThan(0);
      expect(compact.inset).toBe(wide.inset);
      expect(compact.end).toBe(0);
      expect(compact.grabWidth).toBe(8);
      await testInfo.attach(`evidence:unselected-compact-title-${lang}`, { body: await strip.screenshot({ scale: 'device' }), contentType: 'image/png' });
    });
  }
});
