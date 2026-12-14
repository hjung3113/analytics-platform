import type { Locator, Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { evidence } from './support';

const FIXTURE = '/src/dev/fixtures/held-table/index.html';

type GeometrySample = {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  sectionHeight: number;
};

async function sample(scroller: Locator, section: Locator): Promise<GeometrySample> {
  const [scroll, sectionHeight] = await Promise.all([
    scroller.evaluate(el => ({ scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight })),
    section.evaluate(el => el.getBoundingClientRect().height),
  ]);
  return { ...scroll, sectionHeight };
}

function assertWithin1Px(before: GeometrySample, held: GeometrySample, label: string) {
  expect(Math.abs(held.scrollTop - before.scrollTop), `${label}: scrollTop drifted (${before.scrollTop} -> ${held.scrollTop})`).toBeLessThanOrEqual(1);
  expect(Math.abs(held.scrollHeight - before.scrollHeight), `${label}: scrollHeight drifted (${before.scrollHeight} -> ${held.scrollHeight})`).toBeLessThanOrEqual(1);
  expect(Math.abs(held.sectionHeight - before.sectionHeight), `${label}: sectionHeight drifted (${before.sectionHeight} -> ${held.sectionHeight})`).toBeLessThanOrEqual(1);
}

function assertRestoredOrClamped(before: GeometrySample, after: GeometrySample, label: string) {
  const maxAfter = Math.max(0, after.scrollHeight - after.clientHeight);
  const expected = after.scrollHeight < before.scrollHeight ? Math.min(before.scrollTop, maxAfter) : before.scrollTop;
  expect(Math.abs(after.scrollTop - expected), `${label}: after scrollTop mismatch (before=${before.scrollTop}, after=${after.scrollTop}, expected=${expected})`).toBeLessThanOrEqual(1);
}

async function waitFrames(page: Page) {
  await page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
}

async function barsIntersectViewport(bars: Locator, viewport: Locator) {
  const bounds = await viewport.boundingBox();
  if (!bounds) return false;
  return bars.evaluateAll((elements, rect) => elements.some(element => {
    const bar = element.getBoundingClientRect();
    return bar.width > 0 && bar.height > 0
      && bar.right > rect.x && bar.left < rect.x + rect.width
      && bar.bottom > rect.y && bar.top < rect.y + rect.height;
  }), bounds);
}

test.describe('SDK held table — natural-content geometry', () => {
  test('PlatformDataTable holds columns, pinned and body row height, and scroll while loading bars stay in view', async ({ page }, testInfo) => {
    await page.goto(FIXTURE);

    const table = page.getByRole('table', { name: '보류된 표' });
    const pinnedRow = table.getByRole('row').filter({ hasText: 'SNTL-TBL-ITEM-01' });
    await expect(pinnedRow).toBeVisible();
    const viewport = page.getByLabel('스크롤 가능한 행 영역');
    const tableSection = page.locator('section[data-table-size]');
    const codeHeader = page.getByRole('columnheader', { name: '코드' });

    await expect.poll(() => viewport.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(200);
    const headerWidthBefore = await codeHeader.evaluate(el => el.getBoundingClientRect().width);

    for (const pos of ['top', 'middle', 'bottom'] as const) {
      await viewport.evaluate((el, p) => {
        const max = Math.max(0, el.scrollHeight - el.clientHeight);
        el.scrollTop = p === 'top' ? 0 : p === 'middle' ? Math.round(max / 2) : max;
      }, pos);
      await waitFrames(page);
      const before = await sample(viewport, tableSection);
      if (pos !== 'top') expect(before.scrollTop).toBeGreaterThan(80);

      await page.getByRole('button', { name: '행 조회 시작' }).click();
      await expect(page.locator('[data-table-held-body]')).toBeVisible();
      await waitFrames(page);
      const held = await sample(viewport, tableSection);

      assertWithin1Px(before, held, `table-${pos}`);
      expect(Math.abs((await codeHeader.evaluate(el => el.getBoundingClientRect().width)) - headerWidthBefore)).toBeLessThanOrEqual(1);
      await expect(page.getByText('SNTL-TBL-ITEM-01')).toHaveCount(0);
      await expect(page.getByText('SNTL-TBL-ITEM-16')).toHaveCount(0);
      await expect.poll(() => barsIntersectViewport(page.locator('[data-table-held-loader] > *'), viewport)).toBe(true);
      if (pos === 'middle') await evidence(page, testInfo, 'held-table-mid-scroll');

      // Restore with same natural row count.
      await page.getByRole('button', { name: '행 조회 완료' }).click();
      await expect(page.locator('[data-table-held-body]')).toHaveCount(0);
      await waitFrames(page);
      const after = await sample(viewport, tableSection);
      assertRestoredOrClamped(before, after, `table-${pos}-same`);
    }

    // Bottom scroll -> withhold -> return shorter content (4 rows) -> clamps cleanly.
    await viewport.evaluate(el => { el.scrollTop = el.scrollHeight - el.clientHeight; });
    await waitFrames(page);
    const beforeShort = await sample(viewport, tableSection);
    expect(beforeShort.scrollTop).toBeGreaterThan(100);

    await page.getByRole('button', { name: '행 조회 시작' }).click();
    await expect(page.locator('[data-table-held-body]')).toBeVisible();
    await waitFrames(page);
    const heldShort = await sample(viewport, tableSection);
    assertWithin1Px(beforeShort, heldShort, 'table-before-short');

    await page.getByRole('button', { name: '짧은 행 목록' }).click();
    await expect(table.getByText('SNTL-SHORT-ITEM-01')).toBeVisible();
    await waitFrames(page);
    const afterShort = await sample(viewport, tableSection);
    assertRestoredOrClamped(beforeShort, afterShort, 'table-shorter');

    // FilterKey change during withholding drops kept body size immediately.
    await page.getByRole('button', { name: '행 조회 시작' }).click();
    await expect(page.locator('[data-table-held-body]')).toBeVisible();
    await page.getByRole('button', { name: '표 필터 변경' }).click();
    await expect(page.locator('[data-table-held-body]')).toHaveCount(0);
  });
});
