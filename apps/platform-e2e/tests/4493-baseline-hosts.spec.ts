// #4493 baseline hosts: what main does today where a component test cannot look (geometry, real focus, real drag, reload).
// Rows C03, C12, G01, G12, R01, R05 of the #4493 requirement inventory. Synthetic data only.
import type { Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { evidence, signInAs } from './support';

const CYCLE = '/mars/cycle-time?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-26T00:00:00&to=2026-09-26T09:00:00';
const CONFIGURATION = '/mars/configuration?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00&status=all&trendItem=cfg-000000';
const RCC = '/mars/rcc?v=1&scopeId=MEM&from=2026-09-19T00:00:00&to=2026-09-25T00:00:00';

const workspace = (page: Page) => page.locator('[data-panel-workspace]').first();
const panel = (page: Page, id: string) => page.locator(`[data-dock-panel="${id}"]`);
const groupOf = (page: Page, id: string) => page.locator('.dv-groupview', { has: page.locator(`[role="tab"][data-tab-panel-id="${id}"]`) });
const groupBox = (page: Page, id: string) => groupOf(page, id).evaluate(node => {
  const { x, y, width, height } = node.getBoundingClientRect();
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
});
const openLayoutMenu = (page: Page) => page.getByRole('button', { name: '배치', exact: true }).click();
const choose = async (page: Page, name: string) => {
  await openLayoutMenu(page);
  await page.getByRole('menuitemradio', { name, exact: true }).click();
};
const expectChosen = async (page: Page, ...names: string[]) => {
  await openLayoutMenu(page);
  await expect(page.getByRole('menu').locator('[aria-checked="true"]')).toHaveText(names);
  await page.keyboard.press('Escape');
};
const dragBy = async (page: Page, name: string, dx: number) => {
  const box = (await page.getByRole('separator', { name, exact: true }).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
};

test.describe('4493 baseline hosts', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInAs(page, 'engineer');
  });

  test('C03 Cycle Time: Stack rows take the declared heights; Fit puts the trend beside the rest; a workspace under 900px is one group', async ({ page }, testInfo) => {
    await page.goto(CYCLE);
    await expect(panel(page, 'slow')).toBeVisible();
    await expect(workspace(page)).toHaveAttribute('data-workspace-mode', 'stack');
    const rows = async () => Promise.all(['trend', 'summary', 'distribution', 'slow'].map(async id => (await groupBox(page, id)).height));
    await expect.poll(rows).toEqual([460, 480, 480, 460]);
    await expectChosen(page, '세로', '아래로 쌓기');
    await evidence(page, testInfo, 'c03-stack-1440');

    // The workspace is the viewport minus 324px of shell; its own width decides the compact form.
    await page.setViewportSize({ width: 1224, height: 900 });
    await expect(page.locator('.dv-groupview')).toHaveCount(4);
    await page.setViewportSize({ width: 1223, height: 900 });
    await expect(workspace(page)).toHaveAttribute('data-workspace-mode', 'fit');
    await expect(page.locator('.dv-groupview')).toHaveCount(1);
    await expectChosen(page, '세로', '아래로 쌓기');
    await page.setViewportSize({ width: 1224, height: 900 });
    await expect(workspace(page)).toHaveAttribute('data-workspace-mode', 'stack');
    await expect(page.locator('.dv-groupview')).toHaveCount(4);
    await page.setViewportSize({ width: 1440, height: 900 });

    await choose(page, '화면 맞춤');
    await expect(workspace(page)).toHaveAttribute('data-workspace-mode', 'fit');
    await expectChosen(page, '기본', '화면 맞춤');
    await expect.poll(async () => (await groupBox(page, 'trend')).width).toBe(755);
    await expect.poll(async () => (await groupBox(page, 'summary')).height).toBe(293);
    expect(await groupBox(page, 'distribution')).toEqual(await groupBox(page, 'slow'));
    expect((await groupBox(page, 'distribution')).height).toBe(480);
    await evidence(page, testInfo, 'c03-fit-1440');
  });

  test('C12 Cycle Time: a Fit edit survives the switch to Stack as hidden panels only; 기본 배치 restores them across reload', async ({ page }, testInfo) => {
    await page.goto(CYCLE);
    await expect(panel(page, 'slow')).toBeVisible();
    await choose(page, '화면 맞춤');
    await choose(page, '집중');
    await expect.poll(async () => (await groupBox(page, 'summary')).height).toBe(781);
    await page.getByRole('button', { name: '사이클타임 요약 동작', exact: true }).click();
    await page.getByRole('menuitem', { name: '숨기기', exact: true }).click();
    await expect(panel(page, 'summary')).toHaveCount(0);
    const before = (await groupBox(page, 'trend')).width;
    await dragBy(page, '사이클타임 추세 · 사이클타임 분포 사이 너비', -160);
    await expect.poll(async () => (await groupBox(page, 'trend')).width).toBe(before - 160);
    await evidence(page, testInfo, 'c12-fit-edited');

    await choose(page, '아래로 쌓기');
    await expect(workspace(page)).toHaveAttribute('data-workspace-mode', 'stack');
    await expect(panel(page, 'summary')).toHaveCount(0);
    await expectChosen(page, '세로', '아래로 쌓기');
    await expect.poll(async () => (await groupBox(page, 'trend')).width).toBe(1116);
    await evidence(page, testInfo, 'c12-stack-after-fit-edits');

    await choose(page, '화면 맞춤');
    await expectChosen(page, '기본', '화면 맞춤');
    await expect(panel(page, 'summary')).toHaveCount(0);
    await expect.poll(async () => (await groupBox(page, 'trend')).width).toBe(755);
    await openLayoutMenu(page);
    await page.getByRole('menuitem', { name: '기본 배치', exact: true }).click();
    await expect(panel(page, 'summary')).toBeVisible();
    await page.reload();
    await expect(panel(page, 'summary')).toBeVisible();
    await expect(workspace(page)).toHaveAttribute('data-workspace-mode', 'fit');
    await expectChosen(page, '기본', '화면 맞춤');
    await evidence(page, testInfo, 'c12-reset-reloaded');
  });

  test('G01 Configuration: the trends share one row; the held copy takes a full-width row at 460; a narrow workspace does not compact', async ({ page }, testInfo) => {
    await page.goto(CONFIGURATION);
    await expect(panel(page, 'hw-time-trend')).toBeVisible();
    await expect(workspace(page)).toHaveAttribute('data-workspace-mode', 'stack');
    await expect(panel(page, 'matrix')).toHaveAttribute('data-workspace-primary');
    // Two rows split the viewport until a third one overflows it.
    await expect.poll(async () => [(await groupBox(page, 'matrix')).height, (await groupBox(page, 'trend')).height, (await groupBox(page, 'hw-time-trend')).height]).toEqual([388, 387, 387]);
    expect((await groupBox(page, 'trend')).y).toBe((await groupBox(page, 'hw-time-trend')).y);

    await page.getByRole('button', { name: '새 패널', exact: true }).dispatchEvent('keydown', { key: 'ArrowDown' });
    await page.getByRole('menuitem', { name: 'HW Time · 붙잡기' }).click();
    await expect(panel(page, 'hw-time-trend-comparison')).toBeVisible();
    await expect.poll(async () => [(await groupBox(page, 'matrix')).height, (await groupBox(page, 'trend')).height, (await groupBox(page, 'hw-time-trend')).height, (await groupBox(page, 'hw-time-trend-comparison')).height]).toEqual([360, 460, 460, 460]);
    expect((await groupBox(page, 'hw-time-trend-comparison')).width).toBe(1116);
    await evidence(page, testInfo, 'g01-wide');

    await page.setViewportSize({ width: 1000, height: 900 });
    await expect.poll(async () => (await groupBox(page, 'hw-time-trend-comparison')).width).toBe(676);
    await expect(workspace(page)).toHaveAttribute('data-workspace-mode', 'stack');
    expect((await groupBox(page, 'trend')).y).toBe((await groupBox(page, 'hw-time-trend')).y);
    expect((await groupBox(page, 'trend')).width).toBe(334);
    await evidence(page, testInfo, 'g01-narrow');
  });

  test('G12 Configuration: hovering the HW Time days chip outlines the original trend only, never the held copy', async ({ page }, testInfo) => {
    await page.goto(CONFIGURATION);
    await expect(panel(page, 'hw-time-trend').getByRole('link', { name: 'HW Time에서 열기', exact: true })).toHaveAttribute('href', /\/mars\/hw-time/);
    // The group toolbar overlaps the range button for a pointer, so the keyboard opens the range popover.
    await groupOf(page, 'hw-time-trend').getByRole('button', { name: '구간 선택', exact: true }).press('Enter');
    await page.getByRole('dialog').getByRole('button', { name: '선택', exact: true }).click();
    await expect(page).toHaveURL(/hwDays=/);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '새 패널', exact: true }).dispatchEvent('keydown', { key: 'ArrowDown' });
    await page.getByRole('menuitem', { name: 'HW Time · 붙잡기' }).click();
    await expect(panel(page, 'hw-time-trend-comparison')).toBeVisible();
    await expect(page.locator('[data-analysis-source-highlighted]')).toHaveCount(0);
    await page.locator('[data-analysis-chip-edit="hwDays"]').hover();
    await expect(page.locator('[data-dock-panel][data-analysis-source-highlighted]')).toHaveCount(1);
    await expect(panel(page, 'hw-time-trend')).toHaveAttribute('data-analysis-source-highlighted', '');
    await evidence(page, testInfo, 'g12-chip-hover');
  });

  test('R01 RCC: arrangements are kept per depth; Back, Forward and reload restore each; maximize is not kept', async ({ page }, testInfo) => {
    await page.goto(RCC);
    await expect(panel(page, 'totals')).toBeVisible();
    await expect(workspace(page)).toHaveAttribute('data-workspace-mode', 'stack');
    const treeWidth = async () => (await groupBox(page, 'tree')).width;
    await expect.poll(treeWidth).toBe(236);
    await page.getByRole('button', { name: 'PPID-204 · L2 · RCP-042 단계로 이동', exact: true }).click();
    await expect(page).toHaveURL(/unit=204-2-042/);
    await expect(panel(page, 'layers')).toBeVisible();
    await dragBy(page, 'Layer · 설비별 Layer 시간 사이 너비', 120);
    await expect.poll(treeWidth).toBe(356);

    await page.goBack();
    await expect(panel(page, 'layers')).toHaveCount(0);
    await expect.poll(treeWidth).toBe(236);
    await page.goForward();
    await expect.poll(treeWidth).toBe(356);
    await page.reload();
    await expect(panel(page, 'layers')).toBeVisible();
    await expect.poll(treeWidth).toBe(356);

    await page.getByRole('button', { name: '설비별 Layer 시간 최대화', exact: true }).click();
    await expect(page.getByRole('button', { name: '원래 크기로', exact: true })).toBeVisible();
    await page.goBack();
    await expect(panel(page, 'layers')).toHaveCount(0);
    await page.goForward();
    await expect(panel(page, 'layers')).toBeVisible();
    await expect(page.getByRole('button', { name: '원래 크기로', exact: true })).toHaveCount(0);
    await evidence(page, testInfo, 'r01-depth1-restored');
  });

  test('R05 RCC: a keyboard tree drill keeps the equipment and names the current step; a structure change clears drill and baseline', async ({ page }, testInfo) => {
    await page.goto(`${RCC}&unit=204-2-042&layer=204-2-042&equipment=EQ009`);
    const tree = page.getByRole('tree').first();
    await tree.getByRole('treeitem').first().focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/step=/);
    expect(new URL(page.url()).searchParams.get('equipment')).toBe('EQ009');
    await expect(page.locator(':focus')).toHaveAttribute('aria-current', 'step');

    await page.getByRole('button', { name: '비교 묶음 펼치기', exact: true }).click();
    await page.getByTestId('rcc-baseline').click();
    // Held equipment (EQ010–EQ012 in structure A) is not a baseline choice.
    await expect(page.getByRole('option')).toHaveText(['비교 묶음 중앙값', 'EQ001', 'EQ002', 'EQ003', 'EQ004', 'EQ005', 'EQ006', 'EQ007', 'EQ008', 'EQ009']);
    await page.getByRole('option', { name: 'EQ002', exact: true }).click();
    await expect(page).toHaveURL(/baseline=EQ002/);
    await page.getByTestId('rcc-structure').click();
    await page.getByRole('option', { name: 'B · 3대', exact: true }).click();
    await expect(page).toHaveURL(/structure=B/);
    for (const key of ['unit', 'layer', 'step', 'equipment', 'baseline']) expect(new URL(page.url()).searchParams.get(key)).toBeNull();
    await evidence(page, testInfo, 'r05-structure-baseline');
  });
});
