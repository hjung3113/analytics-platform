import type { Page } from '@playwright/test';
import { expect, test } from '../tests/origin-guard';
import { settledBox } from '../tests/support';

// #4934: no shipped menu enables the right and bottom edges. The unit tests cover state, menus and focus; this checks what only a browser lays out.
const port = (page: Page) => page.locator('[data-edges-port]');
const chip = (page: Page, id: string) => page.locator(`[data-workspace-edge-panel="${id}"]`);
const chipRow = (page: Page) => page.locator('[data-workspace-sticky-row]');
const primary = (page: Page) => page.locator('[data-dock-panel="util"]');
const scrollTop = (page: Page) => port(page).evaluate(element => element.scrollTop);

async function open(page: Page) {
  await page.goto(`/iframe.html?id=${encodeURIComponent('페이지·작업-영역-panelworkspace--four-edges')}&viewMode=story`);
  await expect(page.locator('[data-panel-workspace][data-workspace-mode="stack"]')).toBeVisible();
  await expect(page.locator('[data-dock-row-separator]')).toHaveCount(3);
  await page.evaluate(() => document.fonts.ready);
}

async function collapse(page: Page, title: string, item: string) {
  await page.getByRole('button', { name: `${title} 동작`, exact: true }).click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

test('the primary panel takes the room that right and bottom collapses free', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: '높이 방식' }).click();
  await page.getByRole('menuitemradio', { name: '화면 맞춤' }).click();
  await expect(page.locator('[data-panel-workspace][data-workspace-mode="fit"]')).toBeVisible();
  const start = (await settledBox(primary(page)))!;

  await collapse(page, '설비별 알람', '오른쪽으로 접기');
  await expect(chip(page, 'alarms')).toBeFocused();
  const right = (await settledBox(primary(page)))!;
  expect(right.height).toBeGreaterThan(start.height + 50);
  const rail = (await settledBox(page.locator('[data-workspace-edge="right"]')))!;
  expect(rail.width).toBeCloseTo(36, 0);
  expect(rail.x).toBeGreaterThanOrEqual(right.x + right.width - 1);

  await collapse(page, '공정별 사이클타임', '아래로 접기');
  await expect(chip(page, 'cycle')).toBeFocused();
  const both = (await settledBox(primary(page)))!;
  expect(both.height).toBeGreaterThan(right.height + 50);
  const row = (await settledBox(chipRow(page)))!;
  expect(both.y + both.height).toBeLessThanOrEqual(row.y + 1);

  await chip(page, 'alarms').click();
  const peek = page.locator('[data-dock-floating="alarms"]');
  await expect(peek).toBeVisible();
  const box = (await settledBox(peek))!;
  expect(Math.abs(box.x + box.width - rail.x)).toBeLessThanOrEqual(12);
});

test('collapsing down in Stack leaves the page where it is, and the peek stays above the chips while it scrolls', async ({ page }) => {
  await open(page);
  await port(page).evaluate(element => { element.scrollTop = 100; });
  await page.getByRole('button', { name: '설비별 알람 동작', exact: true }).click();
  const item = page.getByRole('menuitem', { name: '아래로 접기', exact: true });
  await expect(item).toBeVisible();
  const before = await scrollTop(page);
  expect(before).toBeGreaterThan(0);
  await item.click();
  await expect(chip(page, 'alarms')).toBeFocused();
  await expect(chip(page, 'alarms')).toBeInViewport({ ratio: 1 });
  expect(await scrollTop(page)).toBe(before);

  const view = (await settledBox(port(page)))!;
  const row = (await settledBox(chipRow(page)))!;
  expect(Math.abs(row.y + row.height - (view.y + view.height))).toBeLessThanOrEqual(1);

  await chip(page, 'alarms').click();
  const peek = page.locator('[data-dock-floating="alarms"]');
  await expect(peek).toBeVisible();
  const above = async () => {
    const [box, chips] = [(await settledBox(peek))!, (await settledBox(chipRow(page)))!];
    return chips.y - (box.y + box.height);
  };
  const gap = await above();
  expect(gap).toBeGreaterThanOrEqual(-1);
  expect(gap).toBeLessThanOrEqual(12);
  const [box, trigger] = [(await settledBox(peek))!, (await settledBox(chip(page, 'alarms')))!];
  expect(Math.abs(box.x - trigger.x)).toBeLessThanOrEqual(8);
  await port(page).evaluate(element => { element.scrollTop -= 60; });
  await expect.poll(() => scrollTop(page)).toBe(before - 60);
  expect(Math.abs(await above() - gap)).toBeLessThanOrEqual(1);
});

test('the new-row band shows above the bottom chips', async ({ page }) => {
  await open(page);
  await collapse(page, '설비별 알람', '아래로 접기');
  await expect(chip(page, 'alarms')).toBeFocused();
  const tab = page.getByRole('tab', { name: '공정별 사이클타임' });
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  try {
    await tab.dispatchEvent('dragstart', { dataTransfer: transfer });
    const band = page.locator('[data-dock-drop-below]');
    await expect(band).toBeVisible();
    const [box, row] = [(await settledBox(band))!, (await settledBox(chipRow(page)))!];
    expect(box.y + box.height).toBeLessThanOrEqual(row.y + 1);
  } finally {
    await tab.dispatchEvent('dragend', { dataTransfer: transfer });
    await transfer.dispose();
  }
});
