import { expect, test } from './origin-guard';
import { evidence, signInAs } from './support';

const screen = '/mars/rcc?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-13T09:00:00&to=2026-09-23T09:00:00';
const comparisonHead = '.dv-tabs-and-actions-container:has([data-dock-chart-head][data-dock-active="totals"])';
const settingsStrip = '[data-chart-toolbar-start]';
const iconWidth = 28;

for (const { lang, caption, mainAt400 } of [
  { lang: 'en', caption: 'Cohort median', mainAt400: 132 },
  { lang: 'ko', caption: '비교 묶음 중앙값', mainAt400: 133 },
]) {
  for (const width of [240, 400]) {
    test(`the RCC comparison head fits the title and settings at ${width}px (${lang})`, async ({ page }, testInfo) => {
      await signInAs(page, 'admin');
      await page.addInitScript(language => localStorage.setItem('platform:lang', language), lang);
      await page.goto(screen);
      const strip = page.locator(comparisonHead);
      const settings = strip.locator(settingsStrip);
      await expect(settings).toContainText(caption);
      await page.evaluate(() => document.fonts.ready.then(() => {}));
      await strip.evaluate((element, pixels) => { element.style.width = `${pixels}px`; }, width);
      if (width === 240) {
        const title = strip.locator('[data-dock-tab="totals"] > span');
        await expect.poll(() => title.evaluate(element => element.getBoundingClientRect().width), { timeout: 5000 }).toBeGreaterThan(0);
        await expect.poll(() => settings.evaluate(element => element.getBoundingClientRect().width), { timeout: 5000 }).toBeGreaterThanOrEqual(iconWidth);
      } else {
        await expect.poll(() => settings.evaluate((element, baseline) =>
          Math.abs(element.getBoundingClientRect().width - baseline), mainAt400), { timeout: 5000 }).toBeLessThanOrEqual(2);
      }
      await evidence(page, testInfo, `rcc-comparison-${width}-${lang}`);
    });
  }
}

test('a narrow single-chart head keeps settings and fixed actions reachable with a long title', async ({ page }, testInfo) => {
  await signInAs(page, 'admin');
  await page.addInitScript(() => localStorage.setItem('platform:lang', 'en'));
  await page.goto(screen);
  const strip = page.locator(comparisonHead);
  const settings = strip.locator(settingsStrip);
  await expect(settings).toContainText('Cohort median');
  const tab = strip.getByRole('tab');
  // RCC supplies the baseline caption. Add focusable settings and a longer title to exercise the slot's full contract.
  await strip.evaluate(element => {
    element.style.width = '240px';
    const title = element.querySelector<HTMLElement>('[data-dock-tab="totals"] > span')!;
    title.textContent = `Previous comparison · ${title.textContent} · Long equipment cohort title`;
    const row = element.querySelector('[data-chart-toolbar-row]')!;
    for (const [text, label] of [['Baseline', 'Baseline details'], ['Compare', 'Compare settings']] as const) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = text;
      button.setAttribute('aria-label', label);
      row.append(button);
    }
  });
  await page.evaluate(() => document.fonts.ready.then(() => {}));
  const geometry = () => strip.evaluate(element => {
    const head = element.getBoundingClientRect();
    const settings = element.querySelector<HTMLElement>('[data-chart-toolbar-start]')!;
    const title = element.querySelector<HTMLElement>('[data-dock-tab="totals"] > span')!;
    const tail = [...element.querySelectorAll('[data-chart-toolbar-tail] button:not([disabled])')];
    return {
      settings: settings.clientWidth,
      scrollable: settings.scrollWidth > settings.clientWidth,
      truncated: title.scrollWidth > title.clientWidth,
      tail: tail.map(button => {
        const box = button.getBoundingClientRect();
        return box.width > 0 && box.left >= head.left && box.right <= head.right;
      }),
    };
  });
  await expect.poll(async () => (await geometry()).settings, { timeout: 5000 }).toBeGreaterThanOrEqual(iconWidth);
  await expect.poll(geometry, { timeout: 5000 }).toMatchObject({ scrollable: true, truncated: true, tail: [true, true, true] });
  await expect(strip.getByRole('button', { name: 'Show as table', exact: true })).toBeVisible();
  await evidence(page, testInfo, 'narrow-chart-head-settings');
  await tab.focus();
  const first = settings.getByRole('button', { name: 'Baseline details' });
  for (let stop = 0; stop < 300 && !await first.evaluate(element => element === document.activeElement); stop++) {
    await page.keyboard.press('Tab');
  }
  await expect(first).toBeFocused();
  const before = await settings.evaluate(element => element.scrollLeft);
  await page.keyboard.press('Tab');
  await expect(settings.getByRole('button', { name: 'Compare settings' })).toBeFocused();
  expect(await settings.evaluate(element => element.scrollLeft)).toBeGreaterThan(before);
  await settings.evaluate(element => { element.scrollLeft = 0; });
  await settings.hover();
  await page.mouse.wheel(500, 0);
  await expect.poll(() => settings.evaluate(element => element.scrollWidth - element.clientWidth - element.scrollLeft)).toBe(0);
});
