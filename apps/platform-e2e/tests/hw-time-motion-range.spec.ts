import type { Locator, Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { evidence, nextFrames, query, signInAs } from './support';

const queryPath = '/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-12-03T00:00:00&to=2026-12-11T00:00:00';
const drillPath = queryPath + '&moduleType=PM&drillMotion=Pump&drillModule=PM1';
const pins = '&pins=distribution&pins=table';
const answerIds = ['motion-breakdown', 'motion-distribution', 'motion-equipment'] as const;
const pane = (page: Page, id: string) => page.locator(`[data-dock-panel="${id}"]`);
const tab = (page: Page, id: string) => page.locator(`[data-tab-panel-id="${id}"]`);
const trend = (page: Page) => pane(page, 'default-trend');
const selection = (page: Page) => page.getByRole('region', { name: '분석 선택 요약' });
const exclusion = (page: Page, id: string) => pane(page, id).getByText(/^선택 미적용/);
/** Mock runs of the ten PHOTO equipment on these December days: one run every seven hours on a fixed wall-clock grid (#4865). */
const runsOn = (fromDay: number, toDay: number) => {
  const next = (day: number) => Math.ceil((Date.UTC(2026, 11, day) - Date.UTC(2026, 8, 19, 12, 30)) / (7 * 3_600_000));
  return 10 * (next(toDay + 1) - next(fromDay));
};
const detachedNotice = '선택 미적용 · 구간 분포의 연결이 해제돼 있습니다.';

test('legacy and v1 workbench addresses restore the distribution link independently of the trend range', async ({ page, context }, testInfo) => {
  const address = drillPath + '&trendRange=12-03/12-04';
  await page.goto(address);
  const comparison = (tab: Page) => tab.getByRole('region', { name: '다른 설비와 비교', exact: true });
  await expect(selection(page)).toContainText(/12-04 · [\d,]+회차/);
  await expect(exclusion(page, 'motion-distribution')).toHaveCount(0);
  await expect(comparison(page)).toHaveCount(0);
  await trend(page).getByRole('button', { name: '구간 분포 연결됨', exact: true }).click();
  await expect(exclusion(page, 'motion-distribution')).toHaveText(detachedNotice);
  await expect.poll(() => query(page).get('distributionLink')).toBe('detached');
  const detached = page.url();
  const source = 'PHOTO0103/PM/PM1/Pump';
  const active = 'PHOTO0105/PM/PM1/Pump';
  const restored = new URL(detached);
  restored.searchParams.append('compareSource', source);
  restored.searchParams.append('compareSource', active);
  restored.searchParams.set('compareActive', active);
  const arrival = await context.newPage();
  try {
    await arrival.goto(restored.href);
    await expect(exclusion(arrival, 'motion-distribution')).toHaveText(detachedNotice);
    await expect(exclusion(arrival, 'motion-breakdown')).toHaveCount(0);
    await expect(selection(arrival)).toContainText(/12-04 · [\d,]+회차/);
    const tabs = comparison(arrival).getByRole('tab');
    await expect(tabs).toHaveCount(2);
    await expect(tabs.nth(0)).toHaveAccessibleName('PHOTO0103 · PM1 · Pump');
    await expect(tabs.nth(1)).toHaveAccessibleName('PHOTO0105 · PM1 · Pump');
    await expect(comparison(arrival).getByRole('tab', { selected: true })).toHaveAccessibleName('PHOTO0105 · PM1 · Pump');
    await expect(comparison(arrival).getByRole('img', { name: '설비별 실행 시간 분포', exact: true })).toBeVisible();
    await evidence(arrival, testInfo, '4061-v1-detached-comparison');
    await trend(arrival).getByRole('button', { name: '구간 분포 연결 해제됨', exact: true }).click();
    await expect(exclusion(arrival, 'motion-distribution')).toHaveCount(0);
    expect(query(arrival).has('distributionLink')).toBe(false);
    expect(query(arrival).get('trendRange')).toBe('12-03/12-04');
  } finally {
    await arrival.close();
  }
});

async function visibleAnswers(page: Page) {
  for (const id of answerIds) await expect(pane(page, id)).toHaveAttribute('data-dock-visible', 'true');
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
  const start = (await target.boundingBox())!;
  await target.hover({ position: { x: start.width * from, y: start.height / 2 } });
  const box = (await target.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * to, y, { steps: 12 });
  await page.mouse.up();
}

test.beforeEach(async ({ page }) => { await signInAs(page, 'admin'); });

/** The address value of the days a trend control shows, as `12-03 → 12-05`. */
const rangeOf = (label: string) => { const [from, to = from] = label.split(' → '); return `${from}/${to}`; };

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
  for (const [a, b] of [['tree', 'previous'], ['motion-breakdown', 'current']] as const) {
    const tabs = tab(page, a).locator('xpath=ancestor::*[@role="tablist"][1]');
    await expect(tabs.locator(tab(page, b))).toHaveCount(1);
  }
  const bottom = (await trend(page).boundingBox())!;
  const top = (await pane(page, 'motion-breakdown').boundingBox())!;
  expect(bottom.y).toBeGreaterThan(top.y + top.height);
  await expect(pane(page, 'table')).toBeVisible();
  const table = (await pane(page, 'table').boundingBox())!;
  expect(table.y).toBeGreaterThan(bottom.y + bottom.height);
  await page.getByRole('button', { name: '패널 추가', exact: true }).click();
  const picker = page.getByRole('dialog', { name: '패널 추가', exact: true });
  await expect(picker.getByRole('option', { name: /추세|히스토그램/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await tree.locator('[data-id="PM/Pump"]').getByText('Pump', { exact: true }).first().click();
  await expect(pane(page, 'motion-breakdown')).toHaveCount(0);
  await expect(tab(page, 'distribution')).toBeVisible();
  await expect(pane(page, 'current')).toBeVisible();
});

test('opens a deep link, writes a direct selection at release, preserves it in split and toggles the compact drawer layout', async ({ page }) => {
  await page.goto(drillPath + pins);
  await visibleAnswers(page);
  const source = trend(page);
  await expect(source.getByRole('radio', { name: '겹쳐 보기' })).toHaveAttribute('aria-checked', 'true');
  const rail = source.locator('[data-chart-direct-range]');
  const label = source.locator('[data-motion-range]');
  await expect(rail).toBeVisible();
  await expect(selection(page)).toContainText(`설비 10대 · 2026-12-03 → 2026-12-10 (8일) · ${runsOn(3, 10)}회차`);
  await expect(label).toHaveText('전체 기간');
  expect(query(page).get('trendRange')).toBeNull();
  await expect(pane(page, 'motion-equipment').getByRole('columnheader', { name: '건수', exact: true })).toBeVisible();
  const trendControls = source.locator('header').filter({ has: page.locator('[data-motion-range]') });
  await expectTrendOrder(source, trendControls.getByRole('button', { name: '확대', exact: true }));
  await drag(page, rail, 0.2, 0.55);
  await expect(label).toHaveText(/12-\d{2} → 12-\d{2}/);
  await expect(selection(page)).toContainText(/2026-12-\d{2} · [\d,]+회차/);
  const chosen = await label.innerText();
  await expect.poll(() => query(page).get('trendRange')).toBe(rangeOf(chosen));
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
  await expect.poll(() => query(page).has('trendRange')).toBe(false);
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
  await expect(pane(page, 'motion-breakdown')).toHaveAttribute('data-dock-visible', 'true');
  await expect(pane(page, 'motion-equipment')).toHaveAttribute('data-dock-visible', 'true');
  await page.getByRole('button', { name: '상세 닫기', exact: true }).click();
  await expect(pane(page, 'motion-distribution')).toHaveAttribute('data-dock-visible', 'true');
  for (const id of ['previous', 'current', 'table']) {
    await tab(page, id).click();
    await expect(exclusion(page, id)).toHaveCount(0);
  }
});

test('opens the three answers at their declared places in a layout arranged before entering the drill, the breakdown in the group of the current step', async ({ page }) => {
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
  const tabsBeside = (id: string) => () => tab(page, id).locator('xpath=ancestor::*[@role="tablist"][1]').locator('[data-tab-panel-id]')
    .evaluateAll(tabs => tabs.map(each => each.getAttribute('data-tab-panel-id')));
  // The two groups of the person stay, and the breakdown leads the one of `current` (hw-time.md S6).
  await expect.poll(tabsBeside('tree')).toEqual(['tree']);
  await expect.poll(tabsBeside('current')).toEqual(['motion-breakdown', 'current', 'previous']);
  // The answers share the row of those groups: the only row below it is the trend.
  const tree = (await tab(page, 'tree').boundingBox())!;
  const trendTop = (await trend(page).boundingBox())!.y;
  for (const id of answerIds) {
    const answer = (await tab(page, id).boundingBox())!;
    expect(Math.abs(answer.y - tree.y)).toBeLessThanOrEqual(1);
    expect(answer.y).toBeLessThan(trendTop);
  }
});

test('a direct edit replaces a restored Brush range and reduced motion keeps the same result', async ({ page }) => {
  const address = drillPath + '&trendRange=12-03/12-04';
  const select = async () => {
    await page.goto(address);
    const source = trend(page);
    const label = source.locator('[data-motion-range]');
    await expect(label).toHaveText('12-03 → 12-04');
    const rail = source.locator('[data-chart-direct-range]');
    await drag(page, rail, 0.35, 0.66);
    await expect(label).not.toHaveText('12-03 → 12-04');
    await expect(label).toHaveText(/12-\d{2} → 12-\d{2}/);
    const chosen = await label.innerText();
    await expect.poll(() => query(page).get('trendRange')).toBe(rangeOf(chosen));
    return chosen;
  };
  const regular = await select();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await select()).toBe(regular);
});

test('writes a dragged range once at release and restores it after leaving the menu and going Back', async ({ page }) => {
  await page.goto(drillPath);
  await visibleAnswers(page);
  const source = trend(page);
  const rail = source.locator('[data-chart-direct-range]');
  const label = source.locator('[data-motion-range]');
  await expect(rail).toBeVisible();
  const entries = await page.evaluate(() => history.length);
  const box = (await rail.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.3, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, y, { steps: 8 });
  await expect(label).not.toHaveText('전체 기간');
  expect(query(page).has('trendRange')).toBe(false);
  await page.mouse.up();
  await expect.poll(() => query(page).has('trendRange')).toBe(true);
  expect(await page.evaluate(() => history.length)).toBe(entries + 1);
  const range = query(page).get('trendRange');
  const chosen = await label.innerText();
  expect(rangeOf(chosen)).toBe(range);
  const answer = await selection(page).innerText();

  await page.getByRole('navigation', { name: '시스템 레일' }).getByRole('button', { name: 'Configuration', exact: true }).click();
  await expect(page).toHaveURL(/\/configuration/);
  await page.goBack();
  await visibleAnswers(page);
  await expect(label).toHaveText(chosen);
  expect(query(page).get('trendRange')).toBe(range);
  await expect.poll(() => selection(page).innerText()).toBe(answer);
});

for (const [name, picked] of [
  ['a date range', '&trendRange=12-05/12-06'],
  ['an equipment', '&motionEquipment=PHOTO0105'],
  ['an equipment and a date range', '&motionEquipment=PHOTO0105&trendRange=12-05/12-06'],
] as const) {
  test(`keeps the trend dates, the reason and the next actions in view with ${name} picked`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(drillPath + picked);
    const source = trend(page);
    const plot = source.locator('canvas').first();
    await expect(plot).toBeVisible();
    await expect(exclusion(page, 'default-trend')).toBeVisible();
    const next = source.getByRole('group', { name: '다음 분석' });
    await expect(next).toHaveCount(picked.includes('trendRange') ? 1 : 0);
    const bottom = (locator: Locator) => locator.evaluate(node => node.getBoundingClientRect().bottom);
    // Every box that scrolls between the plot and the panel must already show the plot's last line, which is the dates.
    await expect.poll(() => plot.evaluate((node, pane) => {
      const end = node.getBoundingClientRect().bottom;
      const cuts: number[] = [];
      for (let box = node.parentElement; box; box = box.parentElement) {
        if (getComputedStyle(box).display !== 'contents') cuts.push(end - box.getBoundingClientRect().bottom);
        if (box.matches(pane)) break;
      }
      return Math.max(...cuts);
    }, '[data-dock-panel="default-trend"]')).toBeLessThanOrEqual(0.5);
    const panelEnd = await bottom(source);
    expect(await bottom(exclusion(page, 'default-trend'))).toBeLessThanOrEqual(panelEnd + 0.5);
    if (picked.includes('trendRange')) expect(await bottom(next)).toBeLessThanOrEqual(panelEnd + 0.5);
    await evidence(page, testInfo, `trend-in-view-${name.replaceAll(' ', '-')}`);
  });
}

test('keeps a panel body inside the panel under the reason it ignores the selection', async ({ page }, testInfo) => {
  await page.goto(drillPath + '&motionEquipment=PHOTO0105&distributionLink=detached');
  for (const id of ['previous', 'current', 'motion-distribution']) {
    await tab(page, id).click();
    const body = pane(page, id);
    await expect(exclusion(page, id)).toBeVisible();
    await expect(body.locator('canvas').first()).toBeVisible();
    // The pane scrolls. A full-height body under the reason overflows it by the height of the reason.
    await expect.poll(() => body.evaluate(node => {
      const scroller = node.closest('.scrollbar-panel') ?? node.querySelector('.scrollbar-panel')!;
      return scroller.scrollHeight - scroller.clientHeight;
    }), id).toBeLessThanOrEqual(1);
    await evidence(page, testInfo, `reason-above-${id}`);
  }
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
        await expect(plot.getByRole('button', { name: '구간 분포 연결됨', exact: true })).toBeVisible();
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
      await expect(label).toHaveText(/^12-(0[5-9]|10) → 12-(0[5-9]|10)$/);
      await expect.poll(async () => query(page).get('trendRange') === rangeOf(await label.innerText())).toBe(true);
      await visibleAnswers(page);
      const [from, to] = (await label.innerText()).split(' → ').map(date => Number(date.slice(3)));
      await expect(selection(page)).toContainText(`· ${runsOn(from!, to!)}회차`);
      for (const id of answerIds) await expect(exclusion(page, id)).toHaveCount(0);
      await expect(next).toBeVisible();
    });
  }
});

const layoutKey = 'platform:workspace:preference:v2:["admin","hw-time","hw-time-v2"]';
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

// Simulate arrival from another panel link without remounting the application.
async function replaceLink(page: Page, address: string) {
  await page.evaluate(url => {
    history.replaceState(null, '', url);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, address);
}

for (const intent of ['docked', 'hidden', 'floating'] as const) {
  test(`keeps the pinned classic distribution ${intent} across A and reload`, async ({ page }) => {
    const classic = drillPath + pins + '&trend=PM2/Pump';
    const linked = drillPath + pins;
    const floating = page.locator('[data-dock-floating="distribution"]');
    const activePins = () => page.evaluate(() => new URLSearchParams(history.state?.apHidden?.pairs).getAll('pins'));
    const dockedOrder = () => tab(page, 'distribution').locator('xpath=ancestor::*[@role="tablist"][1]')
      .locator('[data-tab-panel-id]').evaluateAll(tabs => tabs.map(tab => tab.getAttribute('data-tab-panel-id')));
    const expectClassic = async () => {
      if (intent === 'hidden') {
        await expect(tab(page, 'distribution')).toHaveCount(0);
        await page.getByRole('button', { name: /숨긴 패널 1/ }).click();
        await expect(page.getByRole('menuitem', { name: /분포.*다시 보기|다시 보기.*분포/ })).toBeVisible();
        await page.keyboard.press('Escape');
      } else {
        await expect(tab(page, 'distribution')).toBeVisible();
        await expect(floating).toHaveCount(intent === 'floating' ? 1 : 0);
      }
      expect(await activePins()).toContain('distribution');
    };

    await page.goto(classic);
    await expect(tab(page, 'distribution')).toBeVisible();
    if (intent === 'docked') {
      await layoutMenu(page).click();
      await page.getByRole('menuitemradio', { name: '화면 맞춤' }).click();
    } else {
      await tab(page, 'distribution').press('Shift+F10');
      await page.getByRole('menuitem', { name: intent === 'hidden' ? '숨기기' : '띄우기', exact: true }).click();
    }
    await expectClassic();
    const stored = () => page.evaluate(key => localStorage.getItem(key + ':scopes'), layoutKey);
    await expect.poll(stored).not.toBeNull();
    const originalOrder = intent === 'docked' ? await dockedOrder() : [];
    const expectA = async () => {
      await expect(pane(page, 'motion-equipment')).toBeVisible();
      await expect(tab(page, 'distribution')).toHaveCount(0);
      await expect(pane(page, 'distribution')).toHaveCount(0);
      await expect(floating).toHaveCount(0);
      expect(await activePins()).toContain('distribution');
      await expect(page.getByRole('menuitem', { name: /다시 보기.*분포|분포.*다시 보기/ })).toHaveCount(0);
      await page.getByRole('button', { name: '패널 추가', exact: true }).click();
      await expect(page.getByRole('dialog', { name: '패널 추가' }).getByRole('option', { name: /히스토그램/ })).toHaveCount(0);
      await page.keyboard.press('Escape');
    };
    const expectReturn = async () => {
      await expectClassic();
      if (intent === 'docked') await expect.poll(dockedOrder).toEqual(originalOrder);
    };
    await replaceLink(page, linked);
    await expectA();
    await replaceLink(page, classic);
    await expectReturn();
    await replaceLink(page, linked);
    await expectA();
    await expect.poll(stored).toContain('motion-equipment');
    await page.reload();
    await expectA();
    await replaceLink(page, classic);
    await expectReturn();
  });
}

test('adds a panel to the compact tab group after editing tabs with the drawer open', async ({ page }) => {
  await page.goto(drillPath);
  await visibleAnswers(page);
  await pane(page, 'motion-equipment').getByRole('button', { name: /상세 열기$/ }).first().click();
  await expect(page.locator('[data-panel-workspace]')).toHaveAttribute('data-workspace-compact', '');
  await tab(page, 'tree').click();
  await expect(tab(page, 'tree')).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: '패널 추가', exact: true }).click();
  await page.getByRole('dialog', { name: '패널 추가' }).getByRole('option', { name: /판정 비율 도넛/ }).click();
  const compactTabs = tab(page, 'motion-equipment').locator('xpath=ancestor::*[@role="tablist"][1]');
  await expect(compactTabs.locator(tab(page, 'donut'))).toHaveCount(1);
  await expect(tab(page, 'donut')).toHaveAttribute('aria-selected', 'true');
  await expect(tab(page, 'tree')).toHaveAttribute('aria-selected', 'true');
});

test('an in-flight range edit continues in the current answers after a verdict link', async ({ page }, testInfo) => {
  await page.goto(drillPath);
  await visibleAnswers(page);
  const source = trend(page);
  const rail = source.locator('[data-chart-direct-range]');
  const label = source.locator('[data-motion-range]');
  await expect(rail).toBeVisible();
  const box = (await rail.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.3, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.75, y, { steps: 8 });
  await expect(source.locator('[data-direct-range-moving]')).toHaveCount(1);
  await expect(label).not.toHaveText('전체 기간');
  await replaceLink(page, drillPath + '&verdict=unjudgeable');
  await expect(label).toHaveText('전체 기간');
  await page.mouse.move(box.x + box.width * 0.9, y, { steps: 8 });
  await page.mouse.up();
  await expect(source.locator('[data-direct-range-moving]')).toHaveCount(0);
  await expect(selection(page)).toContainText(/2026-12-\d{2} · [\d,]+회차/);
  await expect(label).toHaveText(/^12-\d{2} → 12-\d{2}$/);
  const selected = await label.innerText();
  const band = source.getByRole('slider', { name: '구간 이동', exact: true });
  await expect(band).toHaveAttribute('aria-valuetext', selected.replace(' → ', ' – '));
  await expect(band).toHaveAttribute('data-active', '');
  const [from, to] = selected.split(' → ').map(date => Number(date.slice(3)));
  await visibleAnswers(page);
  await expect(selection(page)).toContainText(`· ${runsOn(from!, to!)}회차`);
  await evidence(page, testInfo, 'verdict-link-current-range');

  await source.getByRole('button', { name: '구간 지우기', exact: true }).click();
  await expect(label).toHaveText('전체 기간');
  await expect(band).toHaveAttribute('tabindex', '-1');
  await expect(band).not.toHaveAttribute('data-active', '');
  await visibleAnswers(page);
  await expect(selection(page)).toContainText(`설비 10대 · 2026-12-03 → 2026-12-10 (8일) · ${runsOn(3, 10)}회차`);
  expect(query(page).get('trendRange')).toBeNull();
});

test.describe('raw table placement and reveal', () => {
  const raw = (page: Page) => pane(page, 'table');
  const rawTab = (page: Page) => tab(page, 'table');
  const main = (page: Page) => page.locator('#platform-main');
  const scrollTop = (page: Page) => main(page).evaluate(node => node.scrollTop);
  const add = (page: Page) => page.getByRole('button', { name: '패널 추가', exact: true });
  const choice = (page: Page) => page.getByRole('dialog', { name: '패널 추가' }).getByRole('option', { name: '원본 표', exact: true });

  const outerHeight = (page: Page, id: string) => tab(page, id).evaluate(node => Math.round(node.closest('.dv-groupview')!.getBoundingClientRect().height));

  test('uses the picked outer height for the raw table at 1280 pixels', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(drillPath + pins);
    await expect(raw(page).getByRole('columnheader').last()).toBeVisible();
    await expect.poll(() => outerHeight(page, 'table'), { timeout: 5000 }).toBe(570);
  });

  test('uses the pre-table outer row heights when stacked with the raw table closed', async ({ page }) => {
    await page.goto(drillPath);
    await visibleAnswers(page);
    await expect(raw(page)).toHaveCount(0);
    await layoutMenu(page).click();
    await page.getByRole('menu', { name: '배치', exact: true }).getByRole('menuitemradio', { name: '아래로 쌓기' }).click();
    await expect(page.locator('[data-panel-workspace]')).toHaveAttribute('data-workspace-mode', 'stack');
    await expect.poll(() => Promise.all(['motion-breakdown', 'default-trend'].map(id => outerHeight(page, id))), { timeout: 5000 })
      .toEqual([680, 400]);
  });

  test('keeps the stored outer height of the raw table row', async ({ page }) => {
    await page.addInitScript(key => {
      localStorage.setItem(key, JSON.stringify({
        version: 2, preset: 'step',
        layout: { mode: 'stack', rows: [
          { px: 445, node: { type: 'branch', dir: 'row', sizes: [21, 27, 21, 31], children: [
            { type: 'group', panels: ['tree', 'previous'] },
            { type: 'group', panels: ['motion-breakdown', 'current'] },
            { type: 'group', panels: ['motion-distribution'] },
            { type: 'group', panels: ['motion-equipment'] },
          ] } },
          { px: 295, node: { type: 'group', panels: ['default-trend'] } },
          { px: 480, node: { type: 'group', panels: ['table'] } },
        ] },
      }));
    }, layoutKey);
    await page.goto(drillPath + pins);
    await expect(raw(page).getByRole('columnheader').last()).toBeVisible();
    await expect.poll(() => outerHeight(page, 'table'), { timeout: 5000 }).toBe(480);
  });

  test('keeps saved chart and table heights through a load and close', async ({ page }) => {
    await page.addInitScript(key => {
      localStorage.setItem(key, JSON.stringify({
        version: 2, preset: 'step',
        preferredSeen: {
          tree: 405, previous: 405, current: 405, 'default-trend': 255, table: 530,
          'motion-breakdown': 390, 'motion-distribution': 390, 'motion-equipment': 390,
        },
        layout: { mode: 'stack', rows: [
          { px: 420, node: { type: 'branch', dir: 'row', sizes: [21, 27, 21, 31], children: [
            { type: 'group', panels: ['tree', 'previous'] },
            { type: 'group', panels: ['motion-breakdown', 'current'] },
            { type: 'group', panels: ['motion-distribution'] },
            { type: 'group', panels: ['motion-equipment'] },
          ] } },
          { px: 270, node: { type: 'group', panels: ['default-trend'] } },
          { px: 480, node: { type: 'group', panels: ['table'] } },
        ] },
      }));
    }, layoutKey);
    await page.goto(drillPath + pins);
    await expect(raw(page).getByRole('columnheader').last()).toBeVisible();
    // Dockview distributes sub-pixel track sizes when the number of rows changes.
    const chartHeightError = async () => Math.max(
      Math.abs(await outerHeight(page, 'motion-breakdown') - 420),
      Math.abs(await outerHeight(page, 'default-trend') - 270),
    );
    await expect.poll(() => outerHeight(page, 'table')).toBe(480);
    await expect.poll(chartHeightError, { timeout: 5000 }).toBeLessThanOrEqual(1);
    // The linked pin is materialized as a local instance when unpinned, so the panel can be deleted.
    await page.getByRole('button', { name: '원본 표 고정', exact: true }).click();
    await rawTab(page).press('Shift+F10');
    await page.getByRole('menuitem', { name: '삭제', exact: true }).click({ timeout: 5000 });
    await expect(rawTab(page)).toHaveCount(0);
    await expect.poll(chartHeightError, { timeout: 5000 }).toBeLessThanOrEqual(1);
  });

  async function expectRow(page: Page) {
    const tableBox = (await raw(page).boundingBox())!;
    const trendBox = (await trend(page).boundingBox())!;
    expect(tableBox.y).toBeGreaterThan(trendBox.y + trendBox.height - 1);
    expect(tableBox.x).toBeCloseTo(trendBox.x, 0);
    expect(tableBox.width).toBeCloseTo(trendBox.width, 0);
  }

  test('opens an existing pin link in a full-width row without moving focus or scrolling on load or reload', async ({ page }) => {
    await page.goto(drillPath + pins);
    for (const load of ['initial', 'reload'] as const) {
      if (load === 'reload') await page.reload();
      await visibleAnswers(page);
      await expect(raw(page)).toBeVisible();
      await expectRow(page);
      await nextFrames(page);
      expect(await scrollTop(page)).toBe(0);
      await expect(rawTab(page)).not.toBeFocused();
    }
  });

  function observeRawTableReveal(page: Page, trackScrollCalls = false) {
    return main(page).evaluateHandle((node, trackScrollCalls) => {
      const clampTop = (top: number) => Math.max(0, Math.min(node.scrollHeight - node.clientHeight, top));
      const alignment = () => {
        const row = node.querySelector('[data-tab-panel-id="table"]')?.closest('.dv-groupview');
        if (!row) return null;
        const page = row.closest('[data-platform-page]');
        const chrome = ['[data-page-sticky-header]', '[data-query-bar][data-query-bar-collapsed]']
          .reduce((height, selector) => height + (page?.querySelector(selector)?.getBoundingClientRect().height ?? 0), 0);
        const top = node.scrollTop;
        const underChrome = node.getBoundingClientRect().top + chrome;
        const target = clampTop(top + row.getBoundingClientRect().top - underChrome);
        return { top, target };
      };
      const attempts: { call: number; from: number; target: number; destination: number; immediate: number; positions: number[] }[] = [];
      let calls = 0;
      if (trackScrollCalls) {
        const scroll = node.scrollTo;
        node.addEventListener('scroll', () => {
          const last = attempts.at(-1);
          if (last?.call === calls) last.positions.push(node.scrollTop);
        });
        node.scrollTo = (...args: [options?: ScrollToOptions] | [x: number, y: number]) => {
          // A new call can cancel the previous animation even if there is no row to measure or no immediate delta.
          const call = ++calls;
          const before = alignment();
          const requestedTop = typeof args[0] === 'number' ? args[1] : args[0]?.top;
          const destination = clampTop(requestedTop ?? node.scrollTop);
          Reflect.apply(scroll, node, args);
          // Read in the scroll call's own stack so a later frame cannot hide an animation in Reduce.
          if (before) attempts.push({ call, from: before.top, target: before.target, destination, immediate: node.scrollTop, positions: [] });
        };
      }
      return { alignment, observe: () => ({ final: alignment(), calls, attempts }) };
    }, trackScrollCalls);
  }

  // The browser can round scroll offsets while Dockview positions rows at fractional pixels.
  const tolerance = 1;

  async function expectRawTableReveal(reveal: Awaited<ReturnType<typeof observeRawTableReveal>>) {
    await expect.poll(() => reveal.evaluate(({ alignment }) => {
      const current = alignment();
      return current && current.top > 0 ? Math.abs(current.top - current.target) : Infinity;
    }), { message: 'the raw-table reveal scrolls the row under the sticky chrome within the available scroll range' }).toBeLessThanOrEqual(tolerance);
  }

  for (const input of ['mouse', 'keyboard'] as const) {
    test(`reveals a newly added table by ${input}`, async ({ page }, testInfo) => {
      await page.emulateMedia({ reducedMotion: input === 'keyboard' ? 'reduce' : 'no-preference' });
      await page.goto(drillPath);
      await visibleAnswers(page);
      await add(page).click();
      const reveal = await observeRawTableReveal(page, true);
      if (input === 'mouse') await choice(page).click();
      else {
        const search = page.getByRole('dialog', { name: '패널 추가' }).getByRole('combobox');
        await expect(search).toBeFocused();
        await page.keyboard.type('원본 표');
        await expect(choice(page)).toHaveAttribute('aria-selected', 'true');
        await page.keyboard.press('Enter');
      }
      await expect(rawTab(page)).toBeFocused();
      await expectRow(page);
      await expectRawTableReveal(reveal);
      await expect(rawTab(page)).toBeInViewport();
      const observed = await reveal.evaluate(({ observe }) => observe());
      await testInfo.attach('raw-table-reveal-scroll', { body: JSON.stringify(observed), contentType: 'application/json' });
      const movements = observed.attempts.filter(({ from, target }) => Math.abs(from - target) > tolerance);
      expect(movements, 'the reveal has a scroll destination away from its starting position').not.toHaveLength(0);
      if (input === 'keyboard') {
        for (const { target, immediate } of movements) {
          expect(Math.abs(immediate - target), 'the Reduce reveal reaches its destination synchronously').toBeLessThanOrEqual(tolerance);
        }
      } else {
        const attempt = movements.at(-1);
        const final = observed.final;
        // Scroll notifications can coalesce. Compare the same-stack read with the later aligned offset.
        const arrivedLater = !!attempt && !!final
          && attempt.call === observed.calls
          && Math.abs(attempt.immediate - attempt.from) <= tolerance
          && Math.abs(attempt.immediate - attempt.destination) > tolerance
          && Math.abs(attempt.immediate - final.top) > tolerance
          && Math.abs(attempt.destination - final.top) <= tolerance
          && Math.abs(attempt.destination - final.target) <= tolerance
          && Math.abs(final.top - final.target) <= tolerance;
        expect(arrivedLater, 'the last mouse reveal scroll reaches the aligned destination after its call returns').toBe(true);
      }
      await evidence(page, testInfo, `raw-table-open-${input}`);
    });
  }

  test('opens the same row from a chart selection action', async ({ page }) => {
    await page.goto(drillPath + '&motionEquipment=PHOTO0105');
    await visibleAnswers(page);
    await tab(page, 'current').click();
    await page.getByRole('group', { name: '다음 분석' }).getByRole('button', { name: '새 패널', exact: true }).click();
    await page.getByRole('dialog', { name: '새 패널', exact: true }).getByRole('option', { name: '원본 표', exact: true }).click();
    await expect(rawTab(page)).toBeFocused();
    await expectRow(page);
  });

  test('keeps an older stored layout with the raw table tabbed above the trend', async ({ page }) => {
    await page.addInitScript(key => {
      localStorage.setItem(key, JSON.stringify({
        version: 2, preset: 'step',
        layout: { mode: 'fit', root: { type: 'branch', dir: 'column', sizes: [60, 40], children: [
          { type: 'branch', dir: 'row', sizes: [20, 28, 23, 29], children: [
            { type: 'group', panels: ['tree', 'previous'] },
            { type: 'group', panels: ['motion-breakdown', 'current'] },
            { type: 'group', panels: ['motion-distribution', 'table'], active: 'table' },
            { type: 'group', panels: ['motion-equipment'] },
          ] },
          { type: 'group', panels: ['default-trend'] },
        ] } },
      }));
    }, layoutKey);
    await page.goto(drillPath + pins);
    await expect(raw(page)).toBeVisible();
    const tableBox = (await raw(page).boundingBox())!;
    const trendBox = (await trend(page).boundingBox())!;
    expect(tableBox.y + tableBox.height).toBeLessThan(trendBox.y);
    await expect(rawTab(page)).not.toBeFocused();
    expect(await scrollTop(page)).toBe(0);
  });

  test('fits the last equipment-list column at 1280 pixels', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(drillPath);
    const equipment = pane(page, 'motion-equipment').getByRole('table');
    await expect(equipment).toBeVisible();
    await expect.poll(() => equipment.evaluate(table => table.parentElement!.scrollWidth - table.parentElement!.clientWidth)).toBe(0);
  });

  test('shows the raw-table overflow cue only while more columns remain to the right', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(drillPath + pins);
    await rawTab(page).click();
    const viewport = raw(page).getByLabel('스크롤 가능한 행 영역');
    await expect(viewport.getByRole('columnheader').last()).toBeVisible();
    // Widen two columns through the table's resize handles to force overflow in a full-width row.
    for (const index of [1, 2]) {
      const resize = viewport.locator('[data-column-resizer]').nth(index);
      await resize.scrollIntoViewIfNeeded();
      const handle = (await resize.boundingBox())!;
      const x = handle.x + handle.width - 2;
      const y = handle.y + handle.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(1160, y, { steps: 8 });
      await page.mouse.up();
    }
    await viewport.evaluate(node => { node.scrollLeft = 0; });
    await expect.poll(() => viewport.evaluate(node => node.scrollWidth - node.clientWidth)).toBeGreaterThan(0);
    const cue = raw(page).locator('[data-table-more-right]');
    await expect(cue).toBeVisible();
    await viewport.evaluate(node => { node.scrollLeft = node.scrollWidth; });
    await expect(cue).toHaveCount(0);
  });

  const maxHeightError = async (page: Page, expected: readonly (readonly [string, number])[]) => {
    const diffs = await Promise.all(expected.map(async ([id, px]) => Math.abs(await outerHeight(page, id) - px)));
    return Math.max(...diffs);
  };
  const hideRawTable = async (page: Page) => {
    await rawTab(page).press('Shift+F10');
    await page.getByRole('menuitem', { name: '숨기기', exact: true }).click({ timeout: 5000 });
    await expect(rawTab(page)).toHaveCount(0);
  };
  const reopenFromHidden = async (page: Page) => {
    await page.getByRole('button', { name: '숨긴 패널 1', exact: true }).click();
    await page.getByRole('menuitem', { name: '원본 표 다시 보기', exact: true }).click();
  };
  const deleteRawTable = async (page: Page) => {
    const pinButton = page.getByRole('button', { name: '원본 표 고정', exact: true });
    if ((await pinButton.getAttribute('aria-pressed')) === 'true') await pinButton.click();
    await rawTab(page).press('Shift+F10');
    await page.getByRole('menuitem', { name: '삭제', exact: true }).click({ timeout: 5000 });
    await expect(rawTab(page)).toHaveCount(0);
  };

  test('reopens a hidden raw table in a saved fit tab group as selected and focused (L5, C6)', async ({ page }) => {
    await page.addInitScript(key => {
      localStorage.setItem(key, JSON.stringify({
        version: 2, preset: 'step',
        layout: { mode: 'fit', root: { type: 'branch', dir: 'column', sizes: [60, 40], children: [
          { type: 'branch', dir: 'row', sizes: [20, 28, 23, 29], children: [
            { type: 'group', panels: ['tree', 'previous'] },
            { type: 'group', panels: ['motion-breakdown', 'current'] },
            { type: 'group', panels: ['motion-distribution', 'table'], active: 'motion-distribution' },
            { type: 'group', panels: ['motion-equipment'] },
          ] },
          { type: 'group', panels: ['default-trend'] },
        ] } },
      }));
    }, layoutKey);
    await page.goto(drillPath + pins);
    await visibleAnswers(page);
    await expect(rawTab(page)).toHaveAttribute('aria-selected', 'false');
    await expect(rawTab(page)).not.toBeFocused();
    expect(await scrollTop(page)).toBe(0);

    await rawTab(page).click();
    await expect(rawTab(page)).toHaveAttribute('aria-selected', 'true');
    await hideRawTable(page);
    await expect(tab(page, 'motion-distribution')).toHaveAttribute('aria-selected', 'true');

    await reopenFromHidden(page);
    await expect(rawTab(page)).toHaveAttribute('aria-selected', 'true');
    await expect(rawTab(page)).toBeFocused();
    await expect(raw(page)).toBeVisible();
    const tableBox = (await raw(page).boundingBox())!;
    const trendBox = (await trend(page).boundingBox())!;
    expect(tableBox.y + tableBox.height).toBeLessThan(trendBox.y);
    expect(await scrollTop(page)).toBe(0);
  });

  test('reopens a hidden raw table in a saved fit tab group when it was active before hiding (L4)', async ({ page }) => {
    await page.addInitScript(key => {
      localStorage.setItem(key, JSON.stringify({
        version: 2, preset: 'step',
        layout: { mode: 'fit', root: { type: 'branch', dir: 'column', sizes: [60, 40], children: [
          { type: 'branch', dir: 'row', sizes: [20, 28, 23, 29], children: [
            { type: 'group', panels: ['tree', 'previous'] },
            { type: 'group', panels: ['motion-breakdown', 'current'] },
            { type: 'group', panels: ['motion-distribution', 'table'], active: 'table' },
            { type: 'group', panels: ['motion-equipment'] },
          ] },
          { type: 'group', panels: ['default-trend'] },
        ] } },
      }));
    }, layoutKey);
    await page.goto(drillPath + pins);
    await expect(raw(page)).toBeVisible();
    await hideRawTable(page);
    await reopenFromHidden(page);
    await expect(rawTab(page)).toHaveAttribute('aria-selected', 'true');
    await expect(rawTab(page)).toBeFocused();
    const tableBox = (await raw(page).boundingBox())!;
    const trendBox = (await trend(page).boundingBox())!;
    expect(tableBox.y + tableBox.height).toBeLessThan(trendBox.y);
    expect(await scrollTop(page)).toBe(0);
  });

  test('preserves L1 default chart and table row heights across load, close and reopen', async ({ page }) => {
    await page.goto(drillPath + pins);
    await visibleAnswers(page);
    await expect(raw(page).getByRole('columnheader').last()).toBeVisible();
    await expect(page.locator('[data-panel-workspace]')).toHaveAttribute('data-workspace-mode', 'stack');
    await expect.poll(() => maxHeightError(page, [['motion-breakdown', 445], ['default-trend', 295], ['table', 570]]), { timeout: 5000 }).toBeLessThanOrEqual(1);
    await expectRow(page);
    expect(await scrollTop(page)).toBe(0);
    await expect(rawTab(page)).not.toBeFocused();

    // Close (unpin + delete) returns the untouched workspace to fit mode.
    await deleteRawTable(page);
    await expect(page.locator('[data-panel-workspace]')).toHaveAttribute('data-workspace-mode', 'fit');

    // Reopen via Panel Add returns to stack with default 445 / 295 / 570 px heights, focus and scroll.
    await add(page).click();
    await choice(page).click();
    await expect(rawTab(page)).toHaveAttribute('aria-selected', 'true');
    await expect(rawTab(page)).toBeFocused();
    await expect(page.locator('[data-panel-workspace]')).toHaveAttribute('data-workspace-mode', 'stack');
    await expect.poll(() => maxHeightError(page, [['motion-breakdown', 445], ['default-trend', 295], ['table', 570]]), { timeout: 5000 }).toBeLessThanOrEqual(1);
    await expectRow(page);
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(0);
  });

  test('preserves L2 stored standalone row heights across load, hide and reopen (the marked row, Hidden Panels and Panel Add)', async ({ page }, testInfo) => {
    await page.addInitScript(key => {
      localStorage.setItem(key, JSON.stringify({
        version: 2, preset: 'step',
        preferredSeen: {
          tree: 405, previous: 405, current: 405, 'default-trend': 255, table: 530,
          'motion-breakdown': 390, 'motion-distribution': 390, 'motion-equipment': 390,
        },
        layout: { mode: 'stack', rows: [
          { px: 420, node: { type: 'branch', dir: 'row', sizes: [21, 27, 21, 31], children: [
            { type: 'group', panels: ['tree', 'previous'] },
            { type: 'group', panels: ['motion-breakdown', 'current'] },
            { type: 'group', panels: ['motion-distribution'] },
            { type: 'group', panels: ['motion-equipment'] },
          ] } },
          { px: 270, node: { type: 'group', panels: ['default-trend'] } },
          { px: 480, node: { type: 'group', panels: ['table'] } },
        ] },
      }));
    }, layoutKey);
    await page.goto(drillPath + pins);
    await expect(raw(page).getByRole('columnheader').last()).toBeVisible();
    await expect.poll(() => maxHeightError(page, [['motion-breakdown', 420], ['default-trend', 270], ['table', 480]]), { timeout: 5000 }).toBeLessThanOrEqual(1);
    await expectRow(page);
    expect(await scrollTop(page)).toBe(0);
    await expect(rawTab(page)).not.toBeFocused();

    // Hide keeps chart rows at 420 / 270 px; Panel Add marks a hidden panel as already present.
    await hideRawTable(page);
    await expect.poll(() => maxHeightError(page, [['motion-breakdown', 420], ['default-trend', 270]]), { timeout: 5000 }).toBeLessThanOrEqual(1);
    const reveal = await observeRawTableReveal(page);
    await add(page).click();
    await expect(choice(page)).toContainText('이미 있음');
    await expect(choice(page)).toBeEnabled();

    // One press on the marked row shows the hidden panel again: 480 px row height, focus and scroll.
    await choice(page).click();
    await expect(rawTab(page)).toHaveAttribute('aria-selected', 'true');
    await expect(rawTab(page)).toBeFocused();
    await expect.poll(() => maxHeightError(page, [['motion-breakdown', 420], ['default-trend', 270], ['table', 480]]), { timeout: 5000 }).toBeLessThanOrEqual(1);
    await expectRow(page);
    await expectRawTableReveal(reveal);
    await expect(rawTab(page)).toBeInViewport();
    await evidence(page, testInfo, 'l2-reopen-already-shown');

    // Reopen from Hidden Panels restores the same.
    await hideRawTable(page);
    await expect.poll(() => maxHeightError(page, [['motion-breakdown', 420], ['default-trend', 270]]), { timeout: 5000 }).toBeLessThanOrEqual(1);
    await main(page).evaluate(node => { node.scrollTop = 0; });
    await reopenFromHidden(page);
    await expect(rawTab(page)).toHaveAttribute('aria-selected', 'true');
    await expect(rawTab(page)).toBeFocused();
    await expect.poll(() => maxHeightError(page, [['motion-breakdown', 420], ['default-trend', 270], ['table', 480]]), { timeout: 5000 }).toBeLessThanOrEqual(1);
    await expectRow(page);
    await expectRawTableReveal(reveal);
    await expect(rawTab(page)).toBeInViewport();
    await evidence(page, testInfo, 'l2-reopen-hidden-panels');

    // Delete (unpin + delete), scroll back to top, then reopen via Panel Add (new row gets 570 px while saved chart rows stay 420 / 270 px).
    await deleteRawTable(page);
    await expect.poll(() => maxHeightError(page, [['motion-breakdown', 420], ['default-trend', 270]]), { timeout: 5000 }).toBeLessThanOrEqual(1);
    await main(page).evaluate(node => { node.scrollTop = 0; });
    await add(page).click();
    await choice(page).click();
    await expect(rawTab(page)).toHaveAttribute('aria-selected', 'true');
    await expect(rawTab(page)).toBeFocused();
    await expect.poll(() => maxHeightError(page, [['motion-breakdown', 420], ['default-trend', 270], ['table', 570]]), { timeout: 5000 }).toBeLessThanOrEqual(1);
    await expectRow(page);
    await expectRawTableReveal(reveal);
    await expect(rawTab(page)).toBeInViewport();
    await evidence(page, testInfo, 'l2-reopen-panel-add');
  });

  test('preserves L3 stored closed-stack chart heights across load, open, close and reopen', async ({ page }) => {
    await page.addInitScript(key => {
      localStorage.setItem(key, JSON.stringify({
        version: 2, preset: 'step',
        preferredSeen: {
          tree: 640, previous: 640, current: 640, 'default-trend': 360,
          'motion-breakdown': 390, 'motion-distribution': 390, 'motion-equipment': 390,
        },
        layout: { mode: 'stack', rows: [
          { px: 420, node: { type: 'branch', dir: 'row', sizes: [21, 27, 21, 31], children: [
            { type: 'group', panels: ['tree', 'previous'] },
            { type: 'group', panels: ['motion-breakdown', 'current'] },
            { type: 'group', panels: ['motion-distribution'] },
            { type: 'group', panels: ['motion-equipment'] },
          ] } },
          { px: 270, node: { type: 'group', panels: ['default-trend'] } },
        ] },
      }));
    }, layoutKey);
    await page.goto(drillPath + '&motionEquipment=PHOTO0105');
    await visibleAnswers(page);
    await expect(rawTab(page)).toHaveCount(0);
    await expect.poll(() => maxHeightError(page, [['motion-breakdown', 420], ['default-trend', 270]]), { timeout: 5000 }).toBeLessThanOrEqual(1);
    expect(await scrollTop(page)).toBe(0);

    // Open via chart selection action ("새 패널" -> "원본 표"): keeps 420 / 270 and opens new table row at 570 px.
    await tab(page, 'current').click();
    await page.getByRole('group', { name: '다음 분석' }).getByRole('button', { name: '새 패널', exact: true }).click();
    await page.getByRole('dialog', { name: '새 패널', exact: true }).getByRole('option', { name: '원본 표', exact: true }).click();
    await expect(rawTab(page)).toHaveAttribute('aria-selected', 'true');
    await expect(rawTab(page)).toBeFocused();
    await expect.poll(() => maxHeightError(page, [['motion-breakdown', 420], ['default-trend', 270], ['table', 570]]), { timeout: 5000 }).toBeLessThanOrEqual(1);
    await expectRow(page);
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(0);

    // Close (unpin + delete): chart rows stay 420 / 270 px.
    await deleteRawTable(page);
    await expect.poll(() => maxHeightError(page, [['motion-breakdown', 420], ['default-trend', 270]]), { timeout: 5000 }).toBeLessThanOrEqual(1);

    // Reopen via Panel Add: chart rows stay 420 / 270 px and table returns at 570 px with focus and scroll.
    await main(page).evaluate(node => { node.scrollTop = 0; });
    await add(page).click();
    await choice(page).click();
    await expect(rawTab(page)).toHaveAttribute('aria-selected', 'true');
    await expect(rawTab(page)).toBeFocused();
    await expect.poll(() => maxHeightError(page, [['motion-breakdown', 420], ['default-trend', 270], ['table', 570]]), { timeout: 5000 }).toBeLessThanOrEqual(1);
    await expectRow(page);
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(0);
  });

  test('preserves L6 stored stack shared-tab-group heights, position and focus across load, hide, delete and reopen', async ({ page }) => {
    await page.addInitScript(key => {
      localStorage.setItem(key, JSON.stringify({
        version: 2, preset: 'step',
        preferredSeen: {
          tree: 405, previous: 405, current: 405, 'default-trend': 255, table: 530,
          'motion-breakdown': 390, 'motion-distribution': 390, 'motion-equipment': 390,
        },
        layout: { mode: 'stack', rows: [
          { px: 420, node: { type: 'branch', dir: 'row', sizes: [21, 27, 21, 31], children: [
            { type: 'group', panels: ['tree', 'previous'] },
            { type: 'group', panels: ['motion-breakdown', 'current'] },
            { type: 'group', panels: ['motion-distribution', 'table'], active: 'motion-distribution' },
            { type: 'group', panels: ['motion-equipment'] },
          ] } },
          { px: 270, node: { type: 'group', panels: ['default-trend'] } },
        ] },
      }));
    }, layoutKey);
    await page.goto(drillPath + pins);
    await visibleAnswers(page);
    await expect(rawTab(page)).toHaveAttribute('aria-selected', 'false');
    await expect(rawTab(page)).not.toBeFocused();
    expect(await scrollTop(page)).toBe(0);
    await expect.poll(() => maxHeightError(page, [['motion-breakdown', 420], ['default-trend', 270]]), { timeout: 5000 }).toBeLessThanOrEqual(1);

    // Hide raw table from shared tab group -> chart rows keep 420 / 270 px.
    await rawTab(page).click();
    await expect(rawTab(page)).toHaveAttribute('aria-selected', 'true');
    await hideRawTable(page);
    await expect.poll(() => maxHeightError(page, [['motion-breakdown', 420], ['default-trend', 270]]), { timeout: 5000 }).toBeLessThanOrEqual(1);

    // Reopen from Hidden Panels -> returns selected & focused in the saved shared group above trend, heights unchanged.
    await reopenFromHidden(page);
    await expect(rawTab(page)).toHaveAttribute('aria-selected', 'true');
    await expect(rawTab(page)).toBeFocused();
    await expect.poll(() => maxHeightError(page, [['motion-breakdown', 420], ['default-trend', 270]]), { timeout: 5000 }).toBeLessThanOrEqual(1);
    const tableBox = (await raw(page).boundingBox())!;
    const trendBox = (await trend(page).boundingBox())!;
    expect(tableBox.y + tableBox.height).toBeLessThan(trendBox.y);

    // Permanent close (unpin + delete) keeps 420 / 270 px, then Panel Add opens a fresh 570 px row below trend.
    await deleteRawTable(page);
    await expect.poll(() => maxHeightError(page, [['motion-breakdown', 420], ['default-trend', 270]]), { timeout: 5000 }).toBeLessThanOrEqual(1);
    await add(page).click();
    await choice(page).click();
    await expect(rawTab(page)).toHaveAttribute('aria-selected', 'true');
    await expect(rawTab(page)).toBeFocused();
    await expect.poll(() => maxHeightError(page, [['motion-breakdown', 420], ['default-trend', 270], ['table', 570]]), { timeout: 5000 }).toBeLessThanOrEqual(1);
    await expectRow(page);
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(0);
  });

  test('uses non-linked step-4 stack heights when the trend target differs from the drill', async ({ page }) => {
    await page.goto(drillPath + pins + '&trend=PM1/Chuck');
    await expect(raw(page).getByRole('columnheader').last()).toBeVisible();
    await expect(page.locator('[data-panel-workspace]')).toHaveAttribute('data-workspace-mode', 'stack');
    await expect.poll(() => maxHeightError(page, [['current', 680], ['default-trend', 400], ['table', 570]]), { timeout: 5000 }).toBeLessThanOrEqual(1);
    await expectRow(page);
  });

  test('renders non-null PHOTO root PM bars and PM4 heatmap totals from the real mock hierarchy (C5)', async ({ page }) => {
    await page.goto('/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00&moduleType=PM&pins=heatmap');
    // Previous step panel shows the root Module-type bars; switch to table view from its merged dock header.
    const previous = pane(page, 'previous');
    await expect(previous.locator('canvas').first()).toBeVisible();
    const previousGroup = tab(page, 'previous').locator('xpath=ancestor::div[contains(@class,"dv-groupview")]');
    await previousGroup.getByRole('button', { name: '표로 보기', exact: true }).click();
    const rootTable = previous.getByRole('table');
    await expect(rootTable).toBeVisible();
    const pmValues = await rootTable.evaluate(table => {
      const headers = [...table.querySelectorAll('thead th')];
      const pmIndex = headers.findIndex(th => /^PM\b/.test(th.textContent?.trim() ?? ''));
      return [...table.querySelectorAll<HTMLTableRowElement>('tbody tr')].map(tr => ({
        eq: tr.cells[0]?.textContent?.trim(),
        pm: tr.cells[pmIndex]?.textContent?.trim(),
      }));
    });
    expect(pmValues).toHaveLength(10);
    for (const row of pmValues) {
      expect(row.pm).not.toBe('—');
      expect(Number.parseFloat(row.pm ?? '')).toBeGreaterThan(0);
    }

    // Activate the pinned heatmap tab and verify non-null PM4 totals (~20.54 s for PHOTO0103) match the matrix total.
    await tab(page, 'heatmap').click();
    const heatmap = pane(page, 'heatmap');
    await expect(heatmap.locator('canvas').first()).toBeVisible();
    await heatmap.getByRole('button', { name: '표로 보기', exact: true }).click();
    const heatmapTable = heatmap.getByRole('table');
    await expect(heatmapTable).toBeVisible();
    const pm4RowText = await heatmapTable.getByRole('row', { name: /PHOTO0103.*PM4|PM4.*PHOTO0103/ }).textContent();
    expect(pm4RowText).toContain('20.54');
  });
});
