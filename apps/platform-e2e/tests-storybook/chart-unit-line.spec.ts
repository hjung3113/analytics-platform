import { expect, test } from '../tests/origin-guard';
import { settledBox } from '../tests/support';

// #4605: jsdom lays nothing out, so only a browser says that the length of a unit and a hidden series leave the plot its height.
const STORY = `/iframe.html?id=${encodeURIComponent('데이터-시각화-chart-frame--unit-line')}&viewMode=story`;
const LAYOUTS = ['standard', 'full', 'side', 'bottom', 'row', 'own', 'heatmap'] as const;
const WIDTHS = [240, 300, 384, 480, 640];

for (const layout of LAYOUTS) test(`${layout}: a unit of any length leaves the plot the same size`, async ({ page }) => {
  await page.goto(STORY);
  const panes = page.locator(`[data-unit-layout="${layout}"]`);
  // The first page of a cold Storybook takes longer than one step may; only this load has the time for it.
  await expect(panes).toHaveCount(layout === 'heatmap' ? 2 : 3, { timeout: 15_000 });
  for (const pane of await panes.all()) await expect(pane.getByRole('img').first()).toBeVisible({ timeout: 15_000 });
  await page.evaluate(() => document.fonts.ready);
  for (const width of WIDTHS) {
    await panes.evaluateAll((elements, px) => { for (const element of elements) (element as HTMLElement).style.width = `${px}px`; }, width);
    const heights: Record<string, number> = {};
    const widths: Record<string, number> = {};
    for (const pane of await panes.all()) {
      const state = (await pane.getAttribute('data-unit-state'))!;
      await expect(pane.getByRole('img').first()).toBeVisible();
      const plot = (await settledBox(pane.getByRole('img').first()))!;
      heights[state] = plot.height;
      widths[state] = plot.width;
      const line = pane.locator('[data-chart-unit]');
      await expect(line, `${state} at ${width}px`).toHaveCount(1);
      const [row, box] = [(await settledBox(line))!, (await pane.boundingBox())!];
      expect(row.height, `${state} at ${width}px is one line`).toBeLessThan(24);
      expect(row.x + row.width, `${state} at ${width}px stays in its pane`).toBeLessThanOrEqual(box.x + box.width);
      // A hidden series keeps the row of its unit and takes its words away.
      if (layout === 'own' && state === 'hidden') await expect(line).not.toHaveAttribute('title');
      else await expect(line).toHaveAttribute('title', /wafers per hour/);
    }
    expect(heights.short, `${width}px`).toBeGreaterThan(0);
    // Beside the plot the unit would take its width.
    expect(Math.abs(widths.long! - widths.short!), `${width}px: ${JSON.stringify(widths)}`).toBeLessThanOrEqual(0.5);
    for (const [state, height] of Object.entries(heights)) expect(Math.abs(height - heights.short!), `${state} at ${width}px: ${JSON.stringify(heights)}`).toBeLessThanOrEqual(0.5);
  }
  // The long unit is cut on the page, and its line still holds all of it.
  const long = panes.and(page.locator('[data-unit-state="long"]')).locator('[data-chart-unit]');
  expect(await long.evaluate(element => element.textContent)).toBe(await long.getAttribute('title'));
});
