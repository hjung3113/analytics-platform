import { expect, test } from '@playwright/test';
import { signInAs } from './support';

// Headless Linux rounds every glyph advance to a whole pixel, macOS does not. The audit time fitted its column with no
// slack on CI and ran 7px past it on a Mac, so this file measures with unrounded advances (#4039).
test.use({ launchOptions: { args: ['--font-render-hinting=none'] } });

test('1440 변경 감사의 시각은 글자 폭을 반올림하지 않아도 칸 안에 든다', async ({ page }) => {
  await signInAs(page, 'admin');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/operations/admin-audit?v=1');
  const times = page.locator('[role="row"][data-row-id] time');
  await expect(times.first()).toBeVisible();
  await page.evaluate(async () => { await document.fonts.ready; });
  const overflow = await times.evaluateAll(nodes => nodes.map(node => {
    const cell = node.closest<HTMLElement>('[role="cell"], [role="gridcell"], td')!;
    const style = getComputedStyle(cell);
    return node.getBoundingClientRect().right - (cell.getBoundingClientRect().right - parseFloat(style.paddingRight));
  }));
  expect(Math.max(...overflow)).toBeLessThanOrEqual(0.5);
});
