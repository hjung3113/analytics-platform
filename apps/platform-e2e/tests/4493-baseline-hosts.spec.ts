// #4493 baseline hosts: what main does today where a component test cannot look (geometry, real focus, real drag, reload).
// Rows C03, C12, G01, G12, R01, R05 of the #4493 requirement inventory. Synthetic data only.
import type { Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { evidence, layoutMenuClosed, signInAs } from './support';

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
/**
 * The conditions, the matrix, the panel of HW Time and what is in it: each is asked for only when the one before is drawn. On a CI runner all of it
 * takes about as long as one wait allows, most of it drawing, so each step has a wait of its own.
 */
const openConfiguration = async (page: Page) => {
  await page.goto(CONFIGURATION);
  await expect(page.getByRole('button', { name: '배치', exact: true })).toBeVisible();
  await expect(page.getByRole('treegrid', { name: 'Configuration', exact: true })).toHaveAttribute('aria-busy', 'false');
  await expect(panel(page, 'hw-time-trend')).toBeVisible();
};
const openLayoutMenu = (page: Page) => page.getByRole('button', { name: '배치', exact: true }).click();
const choose = async (page: Page, name: string) => {
  await openLayoutMenu(page);
  await page.getByRole('menuitemradio', { name, exact: true }).click();
  await layoutMenuClosed(page);
};
const expectChosen = async (page: Page, ...names: string[]) => {
  await openLayoutMenu(page);
  await expect(page.getByRole('menu').locator('[aria-checked="true"]')).toHaveText(names);
  await page.keyboard.press('Escape');
  await layoutMenuClosed(page);
};
const dragBy = async (page: Page, name: string, dx: number, dy = 0) => {
  const box = (await page.getByRole('separator', { name, exact: true }).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 8 });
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
    const stackTrend = await groupBox(page, 'trend');
    const stackSummary = await groupBox(page, 'summary');
    const stackDist = await groupBox(page, 'distribution');
    const stackSlow = await groupBox(page, 'slow');
    expect(stackTrend.y).toBeLessThan(stackSummary.y);
    expect(Math.abs(stackSummary.y - stackDist.y)).toBeLessThanOrEqual(1);
    expect(stackSummary.x + stackSummary.width).toBeLessThanOrEqual(stackDist.x + 1);
    expect(stackSummary.y).toBeLessThan(stackSlow.y);
    expect(Math.abs(stackSummary.width - 0.4 * (stackSummary.width + stackDist.width))).toBeLessThanOrEqual(3);
    await expectChosen(page, '세로', '아래로 쌓기');
    await evidence(page, testInfo, 'c03-stack-1440');

    // Measure the workspace's own width at both sides of the 900px compact boundary before asserting the arrangement.
    const workspaceWidth = async () => Math.round((await workspace(page).boundingBox())!.width);
    await page.setViewportSize({ width: 1224, height: 900 });
    await expect.poll(workspaceWidth).toBe(900);
    await expect(workspace(page)).toHaveAttribute('data-workspace-mode', 'stack');
    await expect(page.locator('.dv-groupview')).toHaveCount(4);
    await page.setViewportSize({ width: 1223, height: 900 });
    await expect.poll(workspaceWidth).toBe(899);
    await expect(workspace(page)).toHaveAttribute('data-workspace-mode', 'fit');
    await expect(page.locator('.dv-groupview')).toHaveCount(1);
    await expectChosen(page, '세로', '아래로 쌓기');
    await page.setViewportSize({ width: 1224, height: 900 });
    await expect.poll(workspaceWidth).toBe(900);
    await expect(workspace(page)).toHaveAttribute('data-workspace-mode', 'stack');
    await expect(page.locator('.dv-groupview')).toHaveCount(4);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(workspaceWidth).toBe(1116);

    await choose(page, '화면 맞춤');
    await expect(workspace(page)).toHaveAttribute('data-workspace-mode', 'fit');
    await expectChosen(page, '기본', '화면 맞춤');
    await expect.poll(async () => (await groupBox(page, 'trend')).width).toBe(755);
    await expect.poll(async () => (await groupBox(page, 'summary')).height).toBe(293);
    const fitTrend = await groupBox(page, 'trend');
    const fitSummary = await groupBox(page, 'summary');
    const fitDist = await groupBox(page, 'distribution');
    expect(fitTrend.width).toBeGreaterThanOrEqual(480);
    expect(Math.abs(fitTrend.width - 0.68 * (fitTrend.width + fitSummary.width))).toBeLessThanOrEqual(3);
    expect(fitSummary.height).toBeGreaterThanOrEqual(160);
    expect(Math.abs(fitSummary.height - 0.38 * (fitSummary.height + fitDist.height))).toBeLessThanOrEqual(3);
    expect(fitDist).toEqual(await groupBox(page, 'slow'));
    expect(fitDist.height).toBe(480);
    await evidence(page, testInfo, 'c03-fit-1440');

    await choose(page, '집중');
    await expectChosen(page, '집중', '화면 맞춤');
    const focusTrend = await groupBox(page, 'trend');
    const focusRight = await groupBox(page, 'summary');
    expect(focusTrend.width).toBeGreaterThanOrEqual(480);
    expect(Math.abs(focusTrend.width - 0.7 * (focusTrend.width + focusRight.width))).toBeLessThanOrEqual(3);

    // Exercise both Fit floors directly with separator drags that would cross them without the clamps.
    await choose(page, '기본');
    await expect.poll(async () => (await groupBox(page, 'trend')).width).toBe(755);
    await expect.poll(async () => (await groupBox(page, 'summary')).height).toBe(293);
    await dragBy(page, '사이클타임 추세 · 사이클타임 요약 사이 너비', -400);
    // The 8px dock gap deducts 4px from each side, so the 480px and 160px floors stop at 476px and 156px group boxes.
    await expect.poll(async () => (await groupBox(page, 'trend')).width).toBe(476);
    const horizontalSep = page.locator('[data-panel-workspace] [role="separator"][aria-orientation="horizontal"]').first();
    const hBox = (await horizontalSep.boundingBox())!;
    await page.mouse.move(hBox.x + hBox.width / 2, hBox.y + hBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(hBox.x + hBox.width / 2, hBox.y + hBox.height / 2 - 250, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => (await groupBox(page, 'summary')).height).toBe(156);
  });

  test('C12 Cycle Time: a Fit edit survives the switch to Stack and back; 기본 배치 restores hidden panels across reload', async ({ page }, testInfo) => {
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

    // #4493: the Fit arrangement left comes back with its preset and the dragged width.
    await choose(page, '화면 맞춤');
    await expectChosen(page, '집중', '화면 맞춤');
    await expect(panel(page, 'summary')).toHaveCount(0);
    await expect.poll(async () => (await groupBox(page, 'trend')).width).toBe(before - 160);
    await openLayoutMenu(page);
    await page.getByRole('menuitem', { name: '기본 배치', exact: true }).click();
    await layoutMenuClosed(page);
    await expect(panel(page, 'summary')).toBeVisible();
    await page.reload();
    await expect(panel(page, 'summary')).toBeVisible();
    await expect(workspace(page)).toHaveAttribute('data-workspace-mode', 'fit');
    await expectChosen(page, '집중', '화면 맞춤');
    await evidence(page, testInfo, 'c12-reset-reloaded');
  });

  test('G01 Configuration: the trends share one row; the held copy takes a full-width row at 460; a narrow workspace does not compact', async ({ page }, testInfo) => {
    await openConfiguration(page);
    await expect(workspace(page)).toHaveAttribute('data-workspace-mode', 'stack');
    await expect(panel(page, 'matrix')).toHaveAttribute('data-workspace-primary');
    // Two rows split the viewport, less the 8 px gap between them, until a third one overflows it.
    await expect.poll(async () => [(await groupBox(page, 'matrix')).height, (await groupBox(page, 'trend')).height, (await groupBox(page, 'hw-time-trend')).height]).toEqual([387, 386, 386]);
    const g01Matrix = await groupBox(page, 'matrix');
    const g01Trend = await groupBox(page, 'trend');
    const g01Live = await groupBox(page, 'hw-time-trend');
    expect(g01Matrix.y + g01Matrix.height).toBeLessThanOrEqual(g01Trend.y + 1);
    expect(Math.abs(g01Trend.y - g01Live.y)).toBeLessThanOrEqual(1);
    expect(g01Trend.x + g01Trend.width).toBeLessThanOrEqual(g01Live.x + 1);

    await page.getByRole('button', { name: '새 패널', exact: true }).dispatchEvent('keydown', { key: 'ArrowDown' });
    await page.getByRole('menuitem', { name: 'HW Time · 선택 유지' }).click();
    await expect(panel(page, 'hw-time-trend-comparison')).toBeVisible();
    await expect.poll(async () => [(await groupBox(page, 'matrix')).height, (await groupBox(page, 'trend')).height, (await groupBox(page, 'hw-time-trend')).height, (await groupBox(page, 'hw-time-trend-comparison')).height]).toEqual([360, 460, 460, 460]);
    const g01MatrixAfter = await groupBox(page, 'matrix');
    const g01TrendAfter = await groupBox(page, 'trend');
    const g01LiveAfter = await groupBox(page, 'hw-time-trend');
    const g01Copy = await groupBox(page, 'hw-time-trend-comparison');
    expect(g01MatrixAfter.y + g01MatrixAfter.height).toBeLessThanOrEqual(g01TrendAfter.y + 1);
    expect(g01MatrixAfter.y + g01MatrixAfter.height).toBeLessThanOrEqual(g01LiveAfter.y + 1);
    expect(Math.abs(g01TrendAfter.y - g01LiveAfter.y)).toBeLessThanOrEqual(1);
    expect(g01TrendAfter.x + g01TrendAfter.width).toBeLessThanOrEqual(g01LiveAfter.x + 1);
    expect(g01Copy.y).toBeGreaterThanOrEqual(g01TrendAfter.y + g01TrendAfter.height - 1);
    expect(g01Copy.y).toBeGreaterThanOrEqual(g01LiveAfter.y + g01LiveAfter.height - 1);
    expect(g01Copy.width).toBe(1116);
    await evidence(page, testInfo, 'g01-wide');

    await page.setViewportSize({ width: 1000, height: 900 });
    await expect.poll(async () => (await groupBox(page, 'hw-time-trend-comparison')).width).toBe(676);
    await expect(workspace(page)).toHaveAttribute('data-workspace-mode', 'stack');
    await expect(panel(page, 'matrix')).toBeVisible();
    const g01MatrixNarrow = await groupBox(page, 'matrix');
    const g01TrendNarrow = await groupBox(page, 'trend');
    const g01LiveNarrow = await groupBox(page, 'hw-time-trend');
    const g01CopyNarrow = await groupBox(page, 'hw-time-trend-comparison');
    expect(g01MatrixNarrow.y + g01MatrixNarrow.height).toBeLessThanOrEqual(g01TrendNarrow.y + 1);
    expect(g01MatrixNarrow.y + g01MatrixNarrow.height).toBeLessThanOrEqual(g01LiveNarrow.y + 1);
    expect(Math.abs(g01TrendNarrow.y - g01LiveNarrow.y)).toBeLessThanOrEqual(1);
    expect(g01TrendNarrow.x + g01TrendNarrow.width).toBeLessThanOrEqual(g01LiveNarrow.x + 1);
    expect(g01TrendNarrow.width).toBe(334);
    expect(g01CopyNarrow.y).toBeGreaterThanOrEqual(g01TrendNarrow.y + g01TrendNarrow.height - 1);
    expect(g01CopyNarrow.y).toBeGreaterThanOrEqual(g01LiveNarrow.y + g01LiveNarrow.height - 1);
    await evidence(page, testInfo, 'g01-narrow');

    // Closing the Configuration trend keeps the original HW Time slot in its own row above the held copy.
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(async () => (await groupBox(page, 'hw-time-trend-comparison')).width).toBe(1116);
    await page.getByRole('button', { name: '추세 닫기', exact: true }).click();
    await expect(panel(page, 'trend')).toHaveCount(0);
    const liveAfter = await groupBox(page, 'hw-time-trend');
    const copyAfter = await groupBox(page, 'hw-time-trend-comparison');
    const matrixAfter = await groupBox(page, 'matrix');
    expect(liveAfter.y).toBeGreaterThanOrEqual(matrixAfter.y + matrixAfter.height - 1);
    expect(copyAfter.y).toBeGreaterThanOrEqual(liveAfter.y + liveAfter.height - 1);
  });

  test('G12 Configuration: hovering the HW Time days chip outlines the original trend only, never the held copy', async ({ page }, testInfo) => {
    await openConfiguration(page);
    await expect(panel(page, 'hw-time-trend').getByRole('link', { name: 'HW Time에서 열기', exact: true })).toHaveAttribute('href', /\/mars\/hw-time/);
    // The group toolbar overlaps the range button for a pointer, so the keyboard opens the range popover.
    await groupOf(page, 'hw-time-trend').getByRole('button', { name: '구간 선택', exact: true }).press('Enter');
    await page.getByRole('dialog').getByRole('button', { name: '선택', exact: true }).click();
    await expect(page).toHaveURL(/hwDays=/);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '새 패널', exact: true }).dispatchEvent('keydown', { key: 'ArrowDown' });
    await page.getByRole('menuitem', { name: 'HW Time · 선택 유지' }).click();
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
    // Leave only after the depth's record is written: main drops a resize when Back follows the release immediately.
    await expect.poll(() => page.evaluate(() => Object.keys(localStorage).some(key => key.includes('rcc-comparison-side-1')))).toBe(true);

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

  test('R02 RCC: row alignment at depths 0–2, Stack→Fit 50:50 vs «기본 배치» 55:45 at depth 1, and Step/matrix 38:62 widths at depth 2', async ({ page }) => {
    await page.goto(RCC);
    await expect(panel(page, 'totals')).toBeVisible();
    const d0Tree = await groupBox(page, 'tree');
    const d0Totals = await groupBox(page, 'totals');
    expect(Math.abs(d0Tree.y - d0Totals.y)).toBeLessThanOrEqual(1);
    expect(d0Tree.x + d0Tree.width).toBeLessThanOrEqual(d0Totals.x + 1);

    await page.goto(`${RCC}&unit=204-2-042`);
    await expect(panel(page, 'layers')).toBeVisible();
    const d1Tree = await groupBox(page, 'tree');
    const d1Layers = await groupBox(page, 'layers');
    const d1Totals = await groupBox(page, 'totals');
    expect(Math.abs(d1Tree.y - d1Layers.y)).toBeLessThanOrEqual(1);
    expect(d1Tree.x + d1Tree.width).toBeLessThanOrEqual(d1Layers.x + 1);
    expect(d1Totals.y).toBeGreaterThanOrEqual(d1Layers.y + d1Layers.height - 1);

    await choose(page, '화면 맞춤');
    await expect(workspace(page)).toHaveAttribute('data-workspace-mode', 'fit');
    const fitLayers = await groupBox(page, 'layers');
    const fitTotals = await groupBox(page, 'totals');
    expect([fitLayers.height, fitTotals.height]).toEqual([298, 297]);
    const treeWidth = async () => (await groupBox(page, 'tree')).width;
    const fitTreeWidth = await treeWidth();
    await dragBy(page, 'Layer · 설비별 Layer 시간 사이 너비', 120);
    await expect.poll(treeWidth).toBeGreaterThan(fitTreeWidth + 20);
    await openLayoutMenu(page);
    await page.getByRole('menuitem', { name: '기본 배치', exact: true }).click();
    await layoutMenuClosed(page);
    await expect.poll(treeWidth).toBe(fitTreeWidth);
    await expect.poll(async () => [(await groupBox(page, 'layers')).height, (await groupBox(page, 'totals')).height]).toEqual([328, 267]);

    // Depth 2 at 1680×900: 18% of the ~1356px workspace exceeds tree's 240px floor, so steps/matrix render their exact 38:62 split.
    await page.setViewportSize({ width: 1680, height: 900 });
    await page.goto(`${RCC}&unit=204-2-042&layer=204-2-042`);
    await expect(panel(page, 'matrix')).toBeVisible();
    const d2Tree = await groupBox(page, 'tree');
    const d2Steps = await groupBox(page, 'steps');
    const d2Matrix = await groupBox(page, 'matrix');
    const d2Layers = await groupBox(page, 'layers');
    expect(Math.abs(d2Tree.y - d2Steps.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(d2Steps.y - d2Matrix.y)).toBeLessThanOrEqual(1);
    expect(d2Tree.x + d2Tree.width).toBeLessThanOrEqual(d2Steps.x + 1);
    expect(d2Steps.x + d2Steps.width).toBeLessThanOrEqual(d2Matrix.x + 1);
    expect(d2Layers.y).toBeGreaterThanOrEqual(d2Steps.y + d2Steps.height - 1);
    const d2Shared = d2Steps.width + d2Matrix.width;
    expect(Math.abs(d2Steps.width - 0.38 * d2Shared)).toBeLessThanOrEqual(3);
    expect(Math.abs(d2Matrix.width - 0.62 * d2Shared)).toBeLessThanOrEqual(3);
  });
});
