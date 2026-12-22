import { expect, test } from '../tests/origin-guard';

// #4522: a compact KPI card's note wraps in a narrow card instead of being cut.
test('a narrow StatCard shows its whole footnote inside the card', async ({ page }) => {
  await page.goto('/iframe.html?id=%ED%91%9C%EC%8B%9C-statcard--narrow-footnote&viewMode=story');
  const note = page.getByText('완료 시각 기준이며', { exact: false });
  await expect(note).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const overflow = await note.evaluate(element => element.scrollWidth - element.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const card = (await note.locator('xpath=../..').boundingBox())!;
  const box = (await note.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width);
  expect(box.y + box.height).toBeLessThanOrEqual(card.y + card.height);
});
