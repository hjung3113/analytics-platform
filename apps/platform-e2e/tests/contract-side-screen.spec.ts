import type { Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { evidence } from './support';

// «옆에 열기» (#4523, 07 «옆 화면이 있을 때»): the browser owns what jsdom cannot see here — real halves, the address bar and history.
const SOURCE = '/mars/hw-time?v=1&scopeId=MEM&roomNames=ETCH&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00'
  + '&moduleType=PM&drillMotion=Pump&drillModule=PM1&trendRange=09-22/09-23';
const side = (page: Page) => page.locator('[data-side-screen]');
const clearRange = (page: Page) => side(page).getByRole('button', { name: '선택 구간 지우기', exact: true });
const width = async (page: Page, selector: string) => (await page.locator(selector).boundingBox())?.width ?? 0;

test('차트에서 고른 구간으로 연 옆 화면은 반을 쓰고, 주소는 첫 화면에 남고, 지우기와 닫기를 뒤로 가기가 되돌린다', async ({ page }, testInfo) => {
  await page.goto(SOURCE);
  const open = page.getByRole('button', { name: '옆에 열기', exact: true }).first();
  await expect(open).toBeVisible();
  const address = page.url();
  await open.click();
  await page.getByRole('menuitem', { name: /사이클타임 상세/ }).click();

  await expect(side(page).getByRole('heading', { name: '사이클타임 상세', exact: true })).toBeVisible();
  await expect(side(page)).toBeFocused();
  await expect(clearRange(page)).toBeVisible();
  expect(page.url()).toBe(address);
  expect(Math.abs(await width(page, '[data-side-screen]') - await width(page, '#platform-main'))).toBeLessThanOrEqual(2);
  await evidence(page, testInfo, '옆에 열기');

  await clearRange(page).click();
  await expect(clearRange(page)).toHaveCount(0);
  await page.goBack();
  await expect(clearRange(page)).toBeVisible();

  await side(page).getByRole('button', { name: '옆 화면 닫기', exact: true }).click();
  await expect(side(page)).toHaveCount(0);
  await page.goBack();
  await expect(clearRange(page)).toBeVisible();
  await page.reload();
  await expect(clearRange(page)).toBeVisible();
  expect(page.url()).toBe(address);
});

test('옆 화면의 «조건 초기화»가 페이지와 함께 사라져도 포커스는 옆 화면에 남는다', async ({ page }) => {
  await page.goto(SOURCE);
  await page.getByRole('button', { name: '옆에 열기', exact: true }).first().click();
  await page.getByRole('menuitem', { name: /사이클타임 상세/ }).click();
  await expect(side(page)).toBeFocused();
  // The side screen lives in the history entry, so a broken address of it comes only from there.
  await page.evaluate(() => {
    const state = window.history.state as { apTab: { side: { query: string }[] } };
    for (const screen of state.apTab.side) screen.query = screen.query.replace(/from=[^&]*/, 'from=broken');
    window.history.replaceState(state, '');
  });
  await page.reload();
  const rejected = side(page).getByRole('alert');
  await rejected.getByRole('button', { name: '조건 초기화', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(side(page).getByRole('heading', { name: '사이클타임 상세', exact: true })).toBeVisible();
  await expect(rejected).toHaveCount(0);
  await expect(side(page)).toBeFocused();
});
