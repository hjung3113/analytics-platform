import type { Locator, Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { query, signInAs } from './support';

const queryPath = '/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-12-03T00:00:00&to=2026-12-11T00:00:00';
const drillPath = queryPath + '&moduleType=PM&drillMotion=Pump&drillModule=PM1';
const pins = '&pins=distribution&pins=table';
const answerIds = ['motion-breakdown', 'motion-distribution', 'motion-equipment'] as const;
const pane = (page: Page, id: string) => page.locator(`[data-dock-panel="${id}"]`);
const tab = (page: Page, id: string) => page.locator(`[data-tab-panel-id="${id}"]`);
const trend = (page: Page) => pane(page, 'default-trend');

async function visibleAnswers(page: Page) {
  for (const id of answerIds) await expect(pane(page, id)).toHaveAttribute('data-dock-visible', 'true');
}

async function expectPopulation(page: Page, panel: string, label: string) {
  const population = pane(page, panel).getByRole('group', { name: label, exact: true });
  await expect(population).toHaveText(new RegExp(`^${label}PM1 · Pump · 설비 [\\d,]+대 · [\\d,]+건$`));
  await expect(population.locator('svg[aria-hidden="true"]')).toHaveCount(1);
  expect(await population.locator('span[title]').evaluate(text => {
    const line = text.getBoundingClientRect();
    const labelBox = text.previousElementSibling!.getBoundingClientRect();
    return text.scrollWidth <= text.clientWidth && Math.abs(labelBox.top - line.top) <= 1;
  })).toBe(true);
}

async function expectTrendOrder(source: Locator, after: Locator) {
  const split = source.getByRole('radio', { name: '나눠 보기' });
  const settings = source.getByRole('button', { name: '패널 표시 설정', exact: true });
  const range = source.locator('[data-motion-range]');
  const clear = source.getByRole('button', { name: '구간 지우기', exact: true });
  const controls = split.or(settings).or(range).or(clear).or(after);
  await expect(controls).toHaveCount(5);
  expect(await controls.evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label') ?? node.textContent)))
    .toEqual(['나눠 보기', '패널 표시 설정', await range.textContent(), '구간 지우기', await after.getAttribute('aria-label') ?? await after.textContent()]);
}

async function drag(page: Page, target: Locator, from: number, to: number) {
  const box = (await target.boundingBox())!;
  const x = (fraction: number) => box.x + box.width * fraction;
  const y = box.y + box.height / 2;
  await page.mouse.move(x(from), y);
  await page.mouse.down();
  await page.mouse.move(x(to), y, { steps: 12 });
  await page.mouse.up();
}

test.beforeEach(async ({ page }) => { await signInAs(page, 'admin'); });

test('uses the accepted dock after a live drill and restores the classic panels on exit', async ({ page }) => {
  await page.goto(queryPath + pins);
  await expect(pane(page, 'current')).toBeVisible();
  expect(await pane(page, 'motion-breakdown').count()).toBe(0);
  const tree = pane(page, 'tree');
  for (const key of ['PM', 'PM/Pump', 'PM/Pump/PM1']) {
    await tree.locator(`[data-id="${key}"]`).getByText(key.split('/').at(-1)!, { exact: true }).first().click();
  }
  await visibleAnswers(page);
  await expect(pane(page, 'distribution')).toHaveCount(0);
  for (const [a, b] of [['tree', 'previous'], ['motion-breakdown', 'current'], ['motion-distribution', 'table']] as const) {
    const tabs = tab(page, a).locator('xpath=ancestor::*[@role="tablist"][1]');
    await expect(tabs.locator(tab(page, b))).toHaveCount(1);
  }
  const bottom = (await trend(page).boundingBox())!;
  const top = (await pane(page, 'motion-breakdown').boundingBox())!;
  expect(bottom.y).toBeGreaterThan(top.y + top.height);
  await page.getByRole('button', { name: '패널 추가', exact: true }).click();
  const picker = page.getByRole('dialog', { name: '패널 추가', exact: true });
  await expect(picker.getByRole('button', { name: /추세|히스토그램/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await tree.locator('[data-id="PM/Pump"]').getByText('Pump', { exact: true }).first().click();
  await expect(pane(page, 'motion-breakdown')).toHaveCount(0);
  await expect(tab(page, 'distribution')).toBeVisible();
  await expect(pane(page, 'current')).toBeVisible();
});

test('opens a deep link with local selection, preserves it in split and toggles the compact drawer layout', async ({ page }) => {
  await page.goto(drillPath + pins);
  await visibleAnswers(page);
  const source = trend(page);
  await expect(source.getByRole('radio', { name: '겹쳐 보기' })).toHaveAttribute('aria-checked', 'true');
  const rail = source.locator('[data-chart-direct-range]');
  const label = source.locator('[data-motion-range]');
  await expect(rail).toBeVisible();
  for (const id of answerIds) await expectPopulation(page, id, '전체 기간');
  await expect(pane(page, 'motion-equipment').getByRole('columnheader', { name: '건수', exact: true })).toBeVisible();
  const trendControls = source.locator('header').filter({ has: page.locator('[data-motion-range]') });
  await expectTrendOrder(source, trendControls.getByRole('button', { name: '확대', exact: true }));
  await drag(page, rail, 0.2, 0.55);
  await expect(label).toHaveText(/12-\d{2} → 12-\d{2}/);
  for (const id of answerIds) await expectPopulation(page, id, '선택 구간');
  expect(query(page).has('trendRange')).toBe(false);
  const chosen = await label.innerText();
  const end = source.getByRole('slider', { name: '구간 끝', exact: true });
  await end.press('End');
  await expect(label).toHaveText(/12-10$/);
  await end.press('ArrowLeft');
  await expect(label).toHaveText(/12-09$/);
  await source.getByRole('radio', { name: '나눠 보기' }).click();
  await expect(source.getByRole('grid')).toBeVisible();
  await expectTrendOrder(source, source.getByRole('button', { name: '표로 보기', exact: true }));
  await expect(rail).toHaveCount(0);
  await expect(label).toHaveText(/12-09$/);
  await source.getByRole('button', { name: '구간 지우기' }).click();
  await expect(label).toHaveText('전체 기간');
  expect(chosen).not.toContain('전체 기간');
  await source.getByRole('radio', { name: '겹쳐 보기' }).click();
  await drag(page, rail, 0.2, 0.55);
  await expect(label).toHaveText(/12-\d{2} → 12-\d{2}/);
  await source.locator('[data-range-grip="band"]').dblclick();
  await expect(label).toHaveText('전체 기간');

  const equipment = pane(page, 'motion-equipment');
  await equipment.getByRole('button', { name: /상세 열기$/ }).first().click();
  await expect.poll(() => query(page).has('focus')).toBe(true);
  await expect(pane(page, 'motion-distribution')).toHaveAttribute('data-dock-visible', 'false');
  await expectPopulation(page, 'motion-breakdown', '전체 기간');
  await expectPopulation(page, 'motion-equipment', '전체 기간');
  await page.getByRole('button', { name: '상세 닫기', exact: true }).click();
  await expect(pane(page, 'motion-distribution')).toHaveAttribute('data-dock-visible', 'true');
  for (const id of ['previous', 'current', 'table']) {
    await tab(page, id).click();
    await expect(pane(page, id).getByText('조회 기간 전체 · 선택 구간 미적용', { exact: true })).toBeVisible();
  }
});

test('adds three visible answers below a layout arranged before entering the drill', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('platform:workspace:v2:admin:hw-time:hw-time-v2', JSON.stringify({
      version: 2, preset: 'step', layout: { mode: 'fit', root: { type: 'branch', dir: 'row', sizes: [45, 55], children: [
        { type: 'group', panels: ['tree'], active: 'tree' },
        { type: 'group', panels: ['current', 'previous'], active: 'current' },
      ] } },
    }));
  });
  await page.goto(drillPath);
  await visibleAnswers(page);
  const current = tab(page, 'current').locator('xpath=ancestor::*[@role="tablist"][1]');
  await expect(current.locator(tab(page, 'previous'))).toHaveCount(1);
  await expect(pane(page, 'current')).toHaveAttribute('data-dock-visible', 'true');
});

test('a direct edit clears a restored Brush range and reduced motion keeps the same result', async ({ page }) => {
  const address = drillPath + '&trendRange=12-03/12-04';
  const select = async () => {
    await page.goto(address);
    const source = trend(page);
    const label = source.locator('[data-motion-range]');
    await expect(label).toHaveText('12-03 → 12-04');
    const rail = source.locator('[data-chart-direct-range]');
    await drag(page, rail, 0.35, 0.66);
    await expect.poll(() => query(page).has('trendRange')).toBe(false);
    await expect(label).toHaveText(/12-\d{2} → 12-\d{2}/);
    await expect(label).not.toHaveText('12-03 → 12-04');
    return label.innerText();
  };
  const regular = await select();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await select()).toBe(regular);
});

test.describe('overwriting an undrawable Brush', () => {
  for (const source of ['panel date filter', 'shared address'] as const) {
    test(source, async ({ page }) => {
      const hiddenByFilter = source === 'panel date filter';
      const brush = hiddenByFilter ? '12-03/12-04' : '12-01/12-02';
      await page.goto(drillPath + '&trendRange=' + brush);
      const plot = trend(page);
      const next = plot.getByRole('group', { name: '다음 분석' });
      const label = plot.locator('[data-motion-range]');
      if (hiddenByFilter) {
        await expect(next).toBeVisible();
        await plot.getByRole('button', { name: '패널 표시 설정' }).click();
        const settings = page.getByRole('dialog', { name: '패널 표시 설정' });
        await settings.getByRole('button', { name: '필터 추가' }).click();
        await page.getByRole('button', { name: '기간', exact: true }).click();
        const dates = page.getByRole('dialog', { name: '기간', exact: true });
        await dates.locator('input[type="date"]').first().fill('2026-12-05');
        await dates.getByRole('button', { name: '적용', exact: true }).click();
        await page.keyboard.press('Escape');
      }
      await expect(next).toHaveCount(0);
      expect(query(page).get('trendRange')).toBe(brush);
      await drag(page, plot.locator('[data-chart-direct-range]'), 0.41, 0.75);
      await expect.poll(() => query(page).has('trendRange')).toBe(false);
      await expect(label).toHaveText(/^12-(0[5-9]|10) → 12-(0[5-9]|10)$/);
      const population = answerIds.map(id => pane(page, id).getByRole('group', { name: '선택 구간' }));
      for (const panel of population) await expect(panel).toBeVisible();
      const [from, to] = (await label.innerText()).split(' → ').map(date => Number(date.slice(3)));
      const count = `PM1 · Pump · 설비 10대 · ${30 * (to! - from! + 1)}건`;
      for (const panel of population) {
        await expect(panel.locator('span[title]')).toHaveText(count);
        if (hiddenByFilter) await expect(panel).toHaveAccessibleDescription('조회 조건 · 동작 시간');
      }
      await expect(next).toHaveCount(0);
    });
  }
});

const layoutKey = 'platform:workspace:v2:admin:hw-time:hw-time-v2';
const layoutMenu = (page: Page) => page.getByRole('button', { name: '배치', exact: true });

test('offers one preset and preserves an edited layout through the drawer and reload', async ({ page }) => {
  await page.goto(drillPath);
  await visibleAnswers(page);
  await layoutMenu(page).click();
  const menu = page.getByRole('menu', { name: '배치', exact: true });
  await expect(menu.getByRole('menuitemradio', { name: '연결 패널', exact: true })).toHaveCount(1);
  await menu.getByRole('menuitemradio', { name: '아래로 쌓기' }).click();
  const workspace = page.locator('[data-panel-workspace]');
  await expect(workspace).toHaveAttribute('data-workspace-mode', 'stack');
  await tab(page, 'current').click();
  await expect(tab(page, 'current')).toHaveAttribute('aria-selected', 'true');
  const stored = () => page.evaluate(key => [localStorage.getItem(key), localStorage.getItem(key + ':scopes')], layoutKey);
  await expect.poll(async () => (await stored()).some(value => value?.includes('stack') && /active.{0,6}current/.test(value))).toBe(true);
  const edited = await stored();
  await pane(page, 'motion-equipment').getByRole('button', { name: /상세 열기$/ }).first().click();
  await expect(workspace).toHaveAttribute('data-workspace-compact', '');
  await page.getByRole('button', { name: '상세 닫기' }).click();
  await expect(workspace).toHaveAttribute('data-workspace-mode', 'stack');
  await expect(tab(page, 'current')).toHaveAttribute('aria-selected', 'true');
  await page.reload();
  await expect(workspace).toHaveAttribute('data-workspace-mode', 'stack');
  await expect(tab(page, 'current')).toHaveAttribute('aria-selected', 'true');
  expect(await stored()).toEqual(edited);
});
