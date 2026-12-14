import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../tests/origin-guard';
import { evidence } from '../tests/support';

const STORY = '/iframe.html?id=platform-data-table-states--all-states&viewMode=story';
const TAB_LIMIT = 300;
const GEOMETRY_TOLERANCE = 0.5;

async function openSample(page: Page, id: string) {
  await page.goto(STORY);
  const card = page.locator(`[data-state-card="${id}"]`);
  await card.getByRole('button', { name: '예시 열기' }).click();
  return card.locator('[data-state-sample]');
}

async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  for (let index = 0; index < TAB_LIMIT; index++) {
    if (await target.evaluate(node => node === document.activeElement)) break;
    await page.keyboard.press('Tab');
  }
  await expect(target).toBeFocused();
  await expectVisibleFocus(target);
}

async function expectVisibleFocus(target: Locator) {
  await expect(target).toBeFocused();
  await expect.poll(() => target.evaluate(node => {
    const style = getComputedStyle(node);
    const channels = style.getPropertyValue('--focus-ring').trim().split(/\s+/);
    const color = `rgb(${channels.join(', ')})`;
    return node.matches(':focus-visible') && style.boxShadow.includes(color);
  })).toBe(true);
}

test('selected-hover-focus keeps the checked indicator and visible focus ring under the pointer', async ({ page }, testInfo) => {
  const sample = await openSample(page, 'selected-hover-focus');
  const box = sample.getByRole('checkbox', { name: '선택 r2' });
  await box.click();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(box).toBeFocused();
  await sample.getByRole('cell', { name: 'Beta' }).hover();
  await expectVisibleFocus(box);
  await expect(box).toBeChecked();
  await expect(box.locator('svg')).toBeVisible();
  await evidence(page, testInfo, 'selected-hover-focus');
});

test('pinned-selected-hover paints the same opaque selected surface across all three regions', async ({ page }, testInfo) => {
  const sample = await openSample(page, 'pinned-selected-hover');
  const beta = sample.locator('[data-row-id="r2"]');
  const left = beta.locator('[data-column="name"]');
  const centre = beta.locator('[data-column="quantity"]');
  const right = beta.locator('[data-column="_action"]');
  await expect(left).toHaveCSS('position', 'sticky');
  await expect(centre).toHaveCSS('position', 'relative');
  await expect(right).toHaveCSS('position', 'sticky');

  const selected = await beta.evaluate(node => {
    const channels = getComputedStyle(node).getPropertyValue('--surface-row-selected').trim().split(/\s+/);
    return `rgb(${channels.join(', ')})`;
  });
  await centre.hover();
  const unselectedHover = await centre.evaluate(node => getComputedStyle(node).backgroundColor);
  const hover = await beta.evaluate(node => {
    const channels = getComputedStyle(node).getPropertyValue('--surface-row-hover').trim().split(/\s+/);
    return `rgb(${channels.join(', ')})`;
  });
  expect(unselectedHover).toBe(hover);
  expect(hover).not.toBe(selected);

  await sample.getByRole('checkbox', { name: '선택 r2' }).click();
  await sample.getByRole('heading', { name: '설비' }).hover();
  for (const cell of [left, centre, right]) await expect(cell).toHaveCSS('background-color', selected);

  await centre.hover();
  await expect.poll(() => centre.evaluate(node => node.matches(':hover'))).toBe(true);
  await expect(beta).toHaveAttribute('aria-selected', 'true');
  for (const cell of [left, centre, right]) await expect(cell).toHaveCSS('background-color', selected);
  await evidence(page, testInfo, 'pinned-selected-hover');
});

test('grid-focus and grid-selected-focus show a visible ring independently of the selection bar', async ({ page }, testInfo) => {
  const sample = await openSample(page, 'grid-selected-focus');
  const alpha = sample.getByRole('gridcell', { name: 'Alpha' });
  const beta = sample.getByRole('gridcell', { name: 'Beta' });
  await tabTo(page, alpha);
  await page.keyboard.press('ArrowDown');
  await expect(beta).toBeFocused();
  await expect(beta).toHaveAttribute('aria-selected', 'false');
  await expectVisibleFocus(beta);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect(alpha).toBeFocused();
  await expect(alpha).toHaveAttribute('aria-selected', 'true');
  await expect(alpha.locator(':scope > .bg-border-selected')).toBeVisible();
  await expectVisibleFocus(alpha);
  await evidence(page, testInfo, 'grid-selected-focus');
});

test('grid-adjacent-selection joins marker rectangles at the shared row divider', async ({ page }, testInfo) => {
  const sample = await openSample(page, 'grid-adjacent-selection');
  const alpha = sample.getByRole('gridcell', { name: 'Alpha' });
  const beta = sample.getByRole('gridcell', { name: 'Beta' });
  await tabTo(page, alpha);
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Shift+Enter');
  await expect(alpha).toHaveAttribute('aria-selected', 'true');
  await expect(beta).toHaveAttribute('aria-selected', 'true');

  const topMarker = alpha.locator(':scope > .bg-border-selected');
  const bottomMarker = beta.locator(':scope > .bg-border-selected');
  await expect(topMarker).toBeVisible();
  await expect(bottomMarker).toBeVisible();
  const upper = (await topMarker.boundingBox())!;
  const lower = (await bottomMarker.boundingBox())!;
  const divider = (await beta.boundingBox())!.y;
  expect(Math.abs(upper.x - lower.x)).toBeLessThanOrEqual(GEOMETRY_TOLERANCE);
  expect(Math.abs(upper.width - lower.width)).toBeLessThanOrEqual(GEOMETRY_TOLERANCE);
  expect(upper.width).toBeGreaterThan(0);
  expect(upper.y + upper.height).toBeGreaterThanOrEqual(divider - GEOMETRY_TOLERANCE);
  expect(Math.abs(lower.y - divider)).toBeLessThanOrEqual(GEOMETRY_TOLERANCE);
  await evidence(page, testInfo, 'grid-adjacent-selection');
});

test('withholding-revealed clamps real scroll when replacement rows are shorter', async ({ page }, testInfo) => {
  const sample = await openSample(page, 'withholding-revealed');
  const viewport = sample.getByRole('table').locator('..');
  const body = sample.getByRole('rowgroup').nth(1);
  await expect(sample.getByText('Alpha', { exact: true })).toBeVisible();
  const height = await body.evaluate(node => node.getBoundingClientRect().height);
  await viewport.evaluate(node => { node.scrollTop = node.scrollHeight; });
  const oldOffset = await viewport.evaluate(node => node.scrollTop);
  expect(oldOffset).toBeGreaterThan(0);
  await sample.getByRole('button', { name: '다시 읽기' }).click();
  await expect.poll(async () => Math.abs(
    (await sample.locator('[data-table-held-body]').boundingBox())!.height - height,
  )).toBeLessThanOrEqual(1);
  await expect.poll(() => viewport.evaluate(node => node.scrollTop)).toBe(oldOffset);
  await sample.getByRole('button', { name: '새 행 표시' }).click();
  await expect(sample.getByRole('cell', { name: 'Epsilon' })).toBeVisible();
  await expect.poll(() => viewport.evaluate(node => ({ top: node.scrollTop, max: node.scrollHeight - node.clientHeight }))).toEqual({ top: 0, max: 0 });
  await evidence(page, testInfo, 'withholding-revealed');
});
