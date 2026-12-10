import { type Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { evidence, signInAs } from './support';

// #3452: a classic 15px scrollbar took layout height in the docked chart head. Headless Chromium hides scrollbars
// (--hide-scrollbars) and macOS overlays them, so this file restores them and forces a classic width.
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

const SCREEN = '/mars/hw-time?v=1&scopeId=MEM';
const workspace = (page: Page) => page.getByRole('region', { name: 'HW Time 분석 영역', exact: true });

test.describe('HW Time narrow docked chart header with classic scrollbars', () => {
  // #3999 (owner decision 2A): the panel options left the head for the workspace actions row, so the head holds the chart tools row alone.
  test('keeps the tool row inside the narrow single-chart head', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 960, height: 900 });
    await signInAs(page, 'engineer');
    await page.goto(`${SCREEN}&roomNames=PHOTO&from=2026-09-24T09:00:00&to=2026-09-26T09:00:00&moduleType=PM`);
    await page.addStyleTag({ content: '::-webkit-scrollbar { width: 15px; height: 15px; }' });
    const strip = workspace(page).locator('.dv-tabs-and-actions-container.dv-single-tab').filter({
      has: page.locator('[data-dock-chart-head][data-dock-active="current"]'),
    });
    const rowSelector = '[data-dock-chart-tools]';
    await expect(strip.locator(rowSelector)).toHaveCount(1);
    await expect(strip.locator('[data-chart-toolbar-start]')).toHaveCount(0);
    await expect(strip).toHaveCSS('height', '36px');
    await strip.hover();
    await expect(strip.locator('[data-dock-chart-tools]')).toHaveCSS('opacity', '1');

    await expect.poll(() => strip.evaluate((element, selector) => {
      const toolRows = element.querySelectorAll<HTMLElement>(selector);
      if (toolRows.length !== 1) return ['Expected the tool row'];
      const header = element.getBoundingClientRect();
      const problems: string[] = [];
      const tolerance = 0.5;
      for (const row of toolRows) {
        const name = 'Chart tools';
        if (row.offsetHeight > header.height) problems.push(`${name} is taller than the header`);
        const buttons = row.querySelectorAll('button');
        if (buttons.length === 0) problems.push(`${name} has no buttons`);
        const initialScroll = row.scrollLeft;
        try {
          const rowLeft = row.getBoundingClientRect().left + row.clientLeft;
          const rowRight = rowLeft + row.clientWidth;
          for (const button of buttons) {
            // Each button may need horizontal scrolling. Preserve its vertical position to catch clipping.
            const before = button.getBoundingClientRect();
            if (before.left < rowLeft) row.scrollLeft += before.left - rowLeft;
            else if (before.right > rowRight) row.scrollLeft += before.right - rowRight;
            const box = button.getBoundingClientRect();
            if (box.left < header.left - tolerance || box.right > header.right + tolerance
              || box.top < header.top - tolerance || box.bottom > header.bottom + tolerance) {
              problems.push(`${name}: ${button.getAttribute('aria-label') ?? button.textContent} lies outside the header`);
            }
          }
        } finally {
          row.scrollLeft = initialScroll;
        }
      }
      return problems;
    }, rowSelector)).toEqual([]);
    await evidence(page, testInfo, 'narrow-single-chart-head-tools');
  });
});
