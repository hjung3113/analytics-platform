import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../tests/origin-guard';
import { evidence } from '../tests/support';

const STORY = '/iframe.html?id=shell-layout-states--all-states&viewMode=story';
const SIDEBAR_WIDTH = 240;
const RAIL_WIDTH = 52;
const HEADER_HEIGHT = 50;
const SCROLL_DELTA = 10;
const UTILIZATION = '가동률';
const CYCLE = '사이클타임';
const ALARMS = '알람';
const KPI = '가동 요약';
const BREAKDOWN = '설비별 분해';

async function openSample(page: Page, id: string) {
  const card = page.locator(`[data-state-card="${id}"]`);
  await card.getByRole('button', { name: '예시 열기' }).click();
  const sample = card.locator('[data-state-sample]');
  await expect(sample).toBeAttached();
  return sample;
}

function geometry(locator: Locator) {
  return locator.evaluate(node => {
    const { x, y, width, height, right, bottom } = node.getBoundingClientRect();
    return { x, y, width, height, right, bottom };
  });
}

async function scrollBody(body: Locator, bands: Locator[]) {
  await expect(body).toHaveCSS('overflow-y', 'auto');
  await expect.poll(() => body.evaluate(node => node.scrollHeight - node.clientHeight)).toBeGreaterThan(SCROLL_DELTA);
  const originalBands = await Promise.all(bands.map(geometry));
  const top = await body.evaluate(node => node.scrollTop);
  await body.evaluate((node, delta) => node.scrollBy({ top: delta, behavior: 'instant' }), SCROLL_DELTA);
  await expect.poll(() => body.evaluate(node => node.scrollTop)).toBeGreaterThan(top);
  expect(await Promise.all(bands.map(geometry))).toEqual(originalBands);
}

const chartGrid = (sample: Locator) => sample.locator('[data-analysis-chart-grid]');
const region = (sample: Locator, name: string) => sample.getByRole('region', { name, exact: true });
const collapse = (sample: Locator, name: string) => sample.getByRole('button', { name: `${name} 접기`, exact: true });
const expand = (sample: Locator, name: string) => sample.getByRole('button', { name: `${name} 펼치기`, exact: true });
const analysisDialog = (page: Page, density: 'regular' | 'compact') =>
  page.getByRole('dialog', { name: `AnalysisLayout · ${density}`, exact: true });

async function expectColumns(sample: Locator, columns: number) {
  await expect.poll(() => chartGrid(sample).evaluate(node =>
    getComputedStyle(node).gridTemplateColumns.split(' ').length,
  )).toBe(columns);
}

async function setWidth(sample: Locator, width: number, columns: number) {
  const control = sample.getByRole('button', { name: `${width}px`, exact: true });
  await control.click();
  await expect(control).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await geometry(chartGrid(sample))).width).toBe(width);
  await expectColumns(sample, columns);
}

function widthButtonAppearance(button: Locator) {
  return button.evaluate(async node => {
    await Promise.allSettled(node.getAnimations().map(animation => animation.finished));
    const style = getComputedStyle(node);
    return { border: style.borderTopColor, background: style.backgroundColor };
  });
}

test('shell and layout follow their public layout contracts', async ({ page }, testInfo) => {
  testInfo.annotations.push(
    { type: 'AppShell.test.tsx', description: 'hands focus to the rail button that reopens the sidebar when «사이드바 접기» closes it (#2727)' },
    { type: 'ListShell.test.tsx', description: 'marks the toolbar and the tab row, not a drawer header' },
    { type: 'AnalysisLayout.test.tsx', description: 'collapses, persists by menu, reflows and restores in original order with focus' },
  );
  await page.goto(STORY);
  expect(page.viewportSize()).toEqual({ width: 1440, height: 900 });

  await test.step('AppShell sidebar expands and collapses', async () => {
    const sample = await openSample(page, 'app-shell-sidebar');
    const rail = sample.getByRole('navigation', { name: '시스템 레일' });
    const active = rail.getByRole('button', { name: '분석', exact: true });
    const sidebar = sample.locator('#platform-sidebar');
    const menu = sample.getByRole('navigation', { name: '주 메뉴' });
    const main = sample.getByRole('main');
    const content = main.getByRole('heading', { name: '설비 가동 현황' });

    await expect(active).toHaveAttribute('aria-current', 'true');
    await expect(active).toHaveAttribute('aria-expanded', 'true');
    await expect(active).toHaveAttribute('aria-controls', 'platform-sidebar');
    await expect(menu).toBeVisible();
    await expect(content).toBeVisible();
    const expanded = await geometry(main);
    const sidebarBox = await geometry(sidebar);
    const railBox = await geometry(rail);
    expect(sidebarBox.width).toBe(SIDEBAR_WIDTH);
    expect(railBox.width).toBe(RAIL_WIDTH);
    expect(sidebarBox.x).toBe(railBox.right);
    expect(expanded.x).toBe(sidebarBox.right);
    await sample.evaluate(node => node.scrollIntoView({ block: 'center' }));
    await evidence(page, testInfo, 'app-shell-sidebar-expanded');

    await sidebar.getByRole('button', { name: '사이드바 접기' }).press('Enter');
    await expect(active).toBeFocused();
    await expect(active).toHaveAttribute('aria-current', 'true');
    await expect(active).toHaveAttribute('aria-expanded', 'false');
    await expect(active).not.toHaveAttribute('aria-controls', 'platform-sidebar');
    await expect(sidebar).toHaveCount(0);
    await expect(menu).toHaveCount(0);
    await expect(content).toBeVisible();
    const collapsed = await geometry(main);
    expect(collapsed.x).toBe(railBox.right);
    expect(collapsed.width).toBe(expanded.width + SIDEBAR_WIDTH);
    await evidence(page, testInfo, 'app-shell-sidebar-collapsed');

    await active.press('Enter');
    await expect(active).toHaveAttribute('aria-expanded', 'true');
    await expect(active).toHaveAttribute('aria-controls', 'platform-sidebar');
    await expect(menu).toBeVisible();
    await expect(content).toBeVisible();
    expect(await geometry(main)).toMatchObject({ x: expanded.x, width: expanded.width });

    await sidebar.getByRole('button', { name: '사이드바 접기' }).press('Enter');
    await openSample(page, 'app-shell-sidebar');
    await expect(active).toHaveAttribute('aria-expanded', 'true');
    await expect(menu).toBeVisible();
  });

  await test.step('PageShell, ListShell and WorkbenchShell keep their layout', async () => {
    const sample = await openSample(page, 'page-list-workbench-shells');
    await sample.evaluate(node => node.scrollIntoView({ block: 'center' }));
    for (const name of ['page', 'list', 'workbench']) {
      const shell = sample.locator(`[data-shell="${name}"]`);
      const header = shell.locator(':scope > header');
      const body = shell.locator(':scope > :last-child');
      expect((await geometry(header)).height, name).toBe(HEADER_HEIGHT);
      if (name === 'workbench') {
        const child = body.locator(':scope > div');
        await expect(child.getByRole('heading', { name: '식각' })).toBeVisible();
        const workspace = await geometry(child);
        expect(workspace.y).toBe((await geometry(header)).bottom);
        expect(workspace.bottom).toBe((await geometry(shell)).bottom);
        expect(workspace.height).toBeGreaterThan(0);
        await expect(body).toHaveCSS('overflow-y', 'hidden');
      } else if (name === 'list') {
        const tabs = shell.getByRole('tablist', { name: '설비 구분' });
        await expect(tabs).toBeVisible();
        expect((await geometry(tabs)).bottom).toBeLessThanOrEqual((await geometry(body)).y);
        await scrollBody(body, [header, tabs]);
      } else {
        await scrollBody(body, [header]);
      }
    }
    await evidence(page, testInfo, 'page-list-workbench-shells');
  });

  await test.step('AnalysisLayout regular reflows by container width', async () => {
    await openSample(page, 'analysis-layout-regular');
    const sample = analysisDialog(page, 'regular');
    await setWidth(sample, 959, 1);
    const first = region(sample, UTILIZATION);
    const second = region(sample, CYCLE);
    const last = region(sample, ALARMS);
    expect((await geometry(first)).width).toBe(959);
    expect((await geometry(second)).y).toBeGreaterThan((await geometry(first)).y);

    await setWidth(sample, 960, 2);
    const paired = await geometry(first);
    expect(paired.width).toBeLessThan(960);
    expect((await geometry(second)).y).toBe(paired.y);
    expect((await geometry(second)).x).toBeGreaterThan(paired.right);
    expect((await geometry(last)).y).toBeGreaterThan(paired.y);
    expect((await geometry(last)).width).toBe(960);
    const close = sample.getByRole('button', { name: '예시 닫기' });
    await close.hover();
    await close.focus();
    await expect(close).toBeFocused();
    const unselected = sample.getByRole('button', { name: '959px', exact: true });
    const selected = sample.getByRole('button', { name: '960px', exact: true });
    await expect(unselected).toHaveAttribute('aria-pressed', 'false');
    await expect(selected).toHaveAttribute('aria-pressed', 'true');
    const [pressed, unpressed] = await Promise.all([widthButtonAppearance(selected), widthButtonAppearance(unselected)]);
    expect(pressed.border).not.toBe(unpressed.border);
    expect(pressed.background).not.toBe(unpressed.background);
    await evidence(page, testInfo, 'analysis-layout-regular-odd-last');

    await collapse(sample, ALARMS).press('Enter');
    await collapse(sample, CYCLE).press('Enter');
    await expect(region(sample, ALARMS)).toHaveCount(0);
    await expect(region(sample, CYCLE)).toHaveCount(0);
    await expectColumns(sample, 1);
    expect((await geometry(first)).width).toBe(960);
    await expand(sample, CYCLE).press('Enter');
    await expand(sample, ALARMS).press('Enter');
    await expectColumns(sample, 2);
  });

  await test.step('AnalysisLayout restores collapsed sections and focus', async () => {
    const sample = analysisDialog(page, 'regular');
    const chips = sample.getByRole('group', { name: '접힌 항목' });
    for (const name of [BREAKDOWN, UTILIZATION, KPI]) {
      await collapse(sample, name).press('Enter');
      await expect(region(sample, name)).toHaveCount(0);
      await expect(expand(sample, name)).toBeFocused();
      await expect(expand(sample, name)).toHaveAttribute('aria-expanded', 'false');
    }
    await expect(chips.getByRole('button')).toHaveText([KPI, UTILIZATION, BREAKDOWN]);
    await evidence(page, testInfo, 'analysis-layout-collapsed-sections');

    for (const name of [UTILIZATION, BREAKDOWN, KPI]) {
      await expand(sample, name).press('Enter');
      await expect(region(sample, name)).toBeVisible();
      await expect(collapse(sample, name)).toBeFocused();
      await expect(collapse(sample, name)).toHaveAttribute('aria-expanded', 'true');
    }
    await expect(chips).toHaveCount(0);
    await expect(region(sample, BREAKDOWN).getByRole('heading', { name: BREAKDOWN })).toBeVisible();
    expect(await sample.getByRole('region').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label'))))
      .toEqual([KPI, UTILIZATION, CYCLE, ALARMS, BREAKDOWN]);
    await evidence(page, testInfo, 'analysis-layout-restored-sections');
    await collapse(sample, UTILIZATION).press('Enter');
    await sample.getByRole('button', { name: '예시 닫기' }).click();
  });

  await test.step('AnalysisLayout compact keeps explicit full spans', async () => {
    await openSample(page, 'analysis-layout-compact');
    const sample = analysisDialog(page, 'compact');
    const first = region(sample, UTILIZATION);
    const odd = region(sample, ALARMS);
    const full = region(sample, '공정 비교');
    await expect(sample.getByRole('button', { name: '639px', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(sample.getByRole('group', { name: '접힌 항목' })).toHaveCount(0);
    await expect(first).toBeVisible();
    for (const [width, columns] of [[639, 1], [640, 2], [959, 2], [960, 3], [1279, 3], [1280, 4]] as const) {
      await setWidth(sample, width, columns);
      // Fractional CSS grid tracks can round differently by a fraction of a pixel.
      expect(Math.abs((await geometry(full)).width - width)).toBeLessThan(1);
      expect(Math.abs((await geometry(odd)).width - (await geometry(first)).width)).toBeLessThan(1);
    }
    expect((await geometry(odd)).width).toBeLessThan(1280);
    expect((await geometry(full)).y).toBeGreaterThan((await geometry(odd)).y);
    expect(await page.evaluate(() => window.innerWidth)).toBe(1440);
    await evidence(page, testInfo, 'analysis-layout-compact-full-span');
  });
});
