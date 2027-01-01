import type { Locator, Page } from '@playwright/test';
import { loaded, PRODUCTIVITY } from './contract-helpers';
import { expect, test } from './origin-guard';
import { evidence, mainHeading, nextFrames, query } from './support';

// In-app tabs (#4523, ADR-0190): the browser owns what jsdom cannot see here — history, reloads, a pasted address and real widths.
const CHARTS = '/mars/chart-catalog?v=1&scopeId=MEM&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00&kind=pareto';
const SOURCE = '/mars/hw-time?v=1&scopeId=MEM&roomNames=ETCH&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00'
  + '&moduleType=PM&drillMotion=Pump&drillModule=PM1&trendRange=09-22/09-23';
const strip = (page: Page) => page.getByRole('tablist', { name: '열린 탭', exact: true });
const tabs = (page: Page) => strip(page).getByRole('tab');
const tab = (page: Page, name: string) => strip(page).getByRole('tab', { name: new RegExp(`^${name}`) });
const menu = (page: Page, name: string) => page.getByRole('navigation', { name: '주 메뉴' }).getByRole('link', { name, exact: true });
const side = (page: Page) => page.locator('[data-side-screen]');
const search = async (page: Page, name: string) => {
  await page.getByRole('navigation', { name: '시스템 레일' }).getByRole('button', { name: '메뉴 검색…', exact: true }).click();
  await page.getByRole('combobox', { name: '메뉴 검색', exact: true }).fill(name);
  await page.getByRole('option', { name: new RegExp(name) }).first().click();
};
const width = async (page: Page, selector: string) => (await page.locator(selector).boundingBox())?.width ?? 0;
const expectShown = async (page: Page, name: string, count: number) => {
  await expect(mainHeading(page)).toHaveText(name);
  await expect(tabs(page)).toHaveCount(count);
  await expect(strip(page).getByRole('tab', { selected: true })).toHaveAccessibleName(new RegExp(`^${name}`));
};

test('메뉴는 탭으로 열리고, 탭·뒤로 가기·새로 고침이 보던 조건 그대로 돌려주며, 붙여 넣은 주소는 새 탭이 된다', async ({ page }, testInfo) => {
  await page.goto(PRODUCTIVITY);
  await expect(mainHeading(page)).toHaveText('생산성 개요');
  await expect(strip(page)).toHaveCount(0);

  await menu(page, '사이클타임 상세').click();
  await expectShown(page, '사이클타임 상세', 2);
  await expect(mainHeading(page)).toBeFocused();
  await evidence(page, testInfo, '메뉴로 연 두 번째 탭');

  await menu(page, '생산성 개요').click();
  await expectShown(page, '생산성 개요', 2);
  expect(query(page).get('roomNames')).toBe('PHOTO');

  await page.goBack();
  await expectShown(page, '사이클타임 상세', 2);
  await page.goBack();
  await expectShown(page, '생산성 개요', 2);

  await page.reload();
  await expectShown(page, '생산성 개요', 2);
  expect(query(page).get('roomNames')).toBe('PHOTO');

  await page.goto(CHARTS);
  await expect(tabs(page)).toHaveCount(3);
  await expect(strip(page).getByRole('tab', { selected: true })).toHaveCount(1);
  await tab(page, '사이클타임 상세').click();
  await expectShown(page, '사이클타임 상세', 3);
});

const openBeside = async (page: Page) => {
  await page.goto(SOURCE);
  await page.getByRole('button', { name: '옆에 열기', exact: true }).first().click();
  await page.getByRole('menuitem', { name: /사이클타임 상세/ }).click();
  await expect(side(page)).toBeFocused();
};

/** Nothing in `area` is on its way any more, so a place reached now is one that lasts. */

test('본문으로 건너뛰면 배치를 불러오는 중에는 안내로, 완료되면 보이는 화면으로 간다', async ({ page }, testInfo) => {
  const panes = ['productivity-overview', 'cycle-time', 'cycle-time'].map((menuId, index) => ({
    id: `p${index}`, previous: null,
    screen: { menuId, params: {}, query: `?v=1&scopeId=MEM&roomNames=${index === 2 ? 'ETCH' : 'PHOTO'}&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00` },
  }));
  const tree = { type: 'group', panes: panes.map(pane => pane.id), active: 'p0' };
  await page.addInitScript(board => {
    const key = 'platform:board:v2:engineer';
    if (!localStorage.getItem(key)) localStorage.setItem(key, board);
  }, JSON.stringify({ v: 2, activeSheetId: 's1', sheets: [{ id: 's1', name: '점검 배치', panes, tree, selectedPaneId: 'p0' }] }));
  await page.goto(PRODUCTIVITY);
  await page.getByRole('button', { name: /^탭 배치 저장 및 열기/ }).click();
  await page.getByRole('dialog', { name: '탭 배치 저장 및 열기', exact: true })
    .getByRole('button', { name: /^점검 배치,.*새 탭에서 열기$/ }).click();
  await expect(page.locator('[data-pane-dock]').getByRole('tab')).toHaveCount(3);

  // The link moves the focus only: a step in the address of its own would carry none of the screens beside the first.
  const skip = page.getByRole('link', { name: '본문으로 건너뛰기', exact: true });
  const address = page.url();
  await skip.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#platform-main')).toBeFocused();
  expect(page.url()).toBe(address);
  await expect(page.locator('[data-pane-dock]').getByRole('tab')).toHaveCount(3);

  let releaseDock = () => {};
  const dockReady = new Promise<void>(resolve => { releaseDock = resolve; });
  let dockRequested = false;
  await page.route(/\/TabDock(?:-[^/]+\.js|\.tsx)(?:\?.*)?$/, async route => {
    dockRequested = true;
    await dockReady;
    await route.continue();
  });
  const main = page.locator('#platform-main');
  const cover = page.locator('[data-pane-loading]');
  const cdp = await page.context().newCDPSession(page);
  try {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect.poll(() => dockRequested).toBe(true);
    await expect(cover).toBeVisible();
    // The first screen is there under the notice. It has no height until its place is known, so that it does not measure itself in a place it will not have.
    await expect(main).not.toHaveAttribute('hidden');
    await expect(main).toHaveCSS('height', '0px');
    await page.keyboard.press('Tab');
    await expect(skip).toBeFocused();
    await page.keyboard.press('Enter');
    expect(await main.evaluate(element => element.contains(document.activeElement))).toBe(false);
    // Read Chromium's accessibility tree, which reflects native inert behavior.
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    expect(nodes.some(node => !node.ignored && node.role?.value === 'main')).toBe(false);
    await expect(cover).toBeFocused();
    await evidence(page, testInfo, '배치를 불러오는 중 본문으로 건너뛰기');
    // What the cover hides must not show through: taking it out of the picture changes no pixel.
    const box = (await cover.boundingBox())!;
    const covered = await page.screenshot({ clip: box, animations: 'disabled' });
    await main.evaluate(element => { element.style.visibility = 'hidden'; });
    const alone = await page.screenshot({ clip: box, animations: 'disabled' });
    await main.evaluate(element => { element.style.visibility = ''; });
    expect(covered.equals(alone)).toBe(true);
  } finally {
    releaseDock();
    await cdp.detach();
  }
  await expect(cover).toHaveCount(0);
  await expect(main).toBeFocused();
  await expect(page.locator('[data-pane-dock]').getByRole('tab')).toHaveCount(3);
});

test('나란히 본 폭은 탭마다 따로이고 새로 고침 뒤에도 남는다', async ({ page }, testInfo) => {
  await openBeside(page);
  const half = await width(page, '#platform-main');
  await page.getByRole('separator', { name: '두 화면 너비 조절', exact: true }).focus();
  for (let press = 0; press < 3; press += 1) await page.keyboard.press('ArrowLeft');
  await expect.poll(() => width(page, '#platform-main')).toBeLessThan(half - 40);
  const narrow = await width(page, '#platform-main');
  const close = (value: number) => Math.abs(value - narrow) <= 2;

  await search(page, '생산성 개요');
  await expectShown(page, '생산성 개요', 2);
  await expect(side(page)).toHaveCount(0);
  await tabs(page).first().click();
  await expect(side(page)).toBeVisible();
  await expect(side(page).getByRole('heading', { name: '사이클타임 상세', exact: true })).toBeVisible();
  await expect(tabs(page).first()).toBeFocused();
  await expect.poll(async () => close(await width(page, '#platform-main'))).toBe(true);
  await evidence(page, testInfo, '탭에 남은 나란히 폭');

  await page.reload();
  await expect(side(page)).toBeVisible();
  await expect.poll(async () => close(await width(page, '#platform-main'))).toBe(true);
});

test('메뉴 검색은 다른 탭의 옆 화면으로 데려가고, 위아래로 쌓인 두 화면은 떠날 때의 자리로 돌아온다', async ({ page }) => {
  await openBeside(page);
  await search(page, '생산성 개요');
  await expectShown(page, '생산성 개요', 2);
  await expect(side(page)).toHaveCount(0);
  await search(page, '사이클타임 상세');
  await expect(side(page)).toBeFocused();

  // Stacked, both screens scroll together.
  await page.setViewportSize({ width: 640, height: 640 });
  const area = page.locator('[data-board-window-area]');
  const top = () => area.evaluate(element => element.scrollTop);
  const stacks = () => expect.poll(() => area.evaluate(element => getComputedStyle(element).overflowY === 'auto' && element.scrollHeight - element.clientHeight > 150)).toBe(true);
  await stacks();
  // The browser moves the area along while its cards take their new size, so the position has to last before the tab is left.
  await expect(async () => {
    await area.evaluate(element => { element.scrollTop = 150; });
    await page.waitForTimeout(400);
    expect(await top()).toBe(150);
  }).toPass();
  await tabs(page).nth(1).click();
  await expect(side(page)).toHaveCount(0);
  await tabs(page).first().click();
  await expect(side(page)).toBeVisible();
  await stacks();
  await loaded(page.locator('[data-board-window-area]'));
  await expect.poll(top).toBe(150);
});

test('입력하던 탭을 닫으면 먼저 묻고, 머무르면 입력이 그대로 있다', async ({ page }, testInfo) => {
  await page.goto(CHARTS);
  await menu(page, '생산성 개요').click();
  await expect(tabs(page)).toHaveCount(2);
  const tools = () => page.getByRole('button', { name: '응답 시나리오', exact: true }).click();
  const simulation = page.getByTestId('edit-simulation');
  await tools();
  await simulation.getByRole('checkbox', { name: '편집 중 시뮬레이션', exact: true }).click();
  await simulation.getByRole('textbox', { name: '변경 내용', exact: true }).fill('규칙 A 수정');
  await page.keyboard.press('Escape');

  await tab(page, '생산성 개요').press('Delete');
  const question = page.getByRole('alertdialog', { name: '저장하지 않은 변경이 있습니다' });
  await expect(question).toBeVisible();
  await evidence(page, testInfo, '입력이 있는 탭 닫기');
  await question.getByRole('button', { name: '머무르기', exact: true }).click();
  await expectShown(page, '생산성 개요', 2);
  await tools();
  await expect(simulation.getByRole('textbox', { name: '변경 내용', exact: true })).toHaveValue('규칙 A 수정');
  await page.keyboard.press('Escape');

  await tab(page, '생산성 개요').press('Delete');
  await question.getByRole('button', { name: '변경 버리고 이동', exact: true }).click();
  await expect(mainHeading(page)).not.toHaveText('생산성 개요');
  await expect(strip(page)).toHaveCount(0);
});

for (const key of ['Enter', 'Escape']) {
  test(`확인 창을 ${key}로 닫으면 탭에 이름표 없이 포커스가 돌아온다`, async ({ page }, testInfo) => {
    await page.goto(CHARTS);
    await menu(page, '생산성 개요').click();
    await expectShown(page, '생산성 개요', 2);
    await page.getByRole('button', { name: '응답 시나리오', exact: true }).click();
    const simulation = page.getByTestId('edit-simulation');
    await simulation.getByRole('checkbox', { name: '편집 중 시뮬레이션', exact: true }).click();
    await simulation.getByRole('textbox', { name: '변경 내용', exact: true }).fill('규칙 A 수정');
    await page.keyboard.press('Escape');

    const activeTab = tab(page, '생산성 개요');
    await activeTab.press('Delete');
    const question = page.getByRole('alertdialog', { name: '저장하지 않은 변경이 있습니다' });
    await expect(question.getByRole('button', { name: '머무르기', exact: true })).toBeFocused();
    await page.keyboard.press(key);

    await expect(question).toBeHidden();
    await expect(activeTab).toBeFocused();
    await nextFrames(page);
    expect(await activeTab.getAttribute('data-state')).toBe('closed');
    await evidence(page, testInfo, 'tab-after-close');
  });
}

test('메뉴와 목록에서 고른 탭은 그것이 닫힌 뒤 한 번만 포커스를 받는다', async ({ page }) => {
  await page.goto(PRODUCTIVITY);
  await expect(mainHeading(page)).toHaveText('생산성 개요');
  await page.getByRole('button', { name: '생산성 개요 메뉴 동작', exact: true }).press('Enter');
  await page.getByRole('menuitem', { name: '새 탭으로 열기', exact: true }).press('Enter');
  await expectShown(page, '생산성 개요', 2);
  await expect(mainHeading(page)).toBeFocused();

  await tabs(page).nth(1).press('Delete');
  await expect(strip(page)).toHaveCount(0);
  await expect(mainHeading(page)).toBeFocused();

  await page.getByRole('button', { name: '최근 닫은 탭', exact: true }).press('Enter');
  await page.getByRole('option').first().click();
  await expect(tabs(page)).toHaveCount(2);
  await expect(strip(page).getByRole('tab', { selected: true })).toBeFocused();
});

test('다른 탭으로 가면 탭으로도 뒤로 가기로도 떠날 때의 자리로 돌아오고, 처음 여는 탭은 맨 위에서 시작한다', async ({ page }) => {
  await page.goto(PRODUCTIVITY);
  await expect(mainHeading(page)).toHaveText('생산성 개요');
  const main = page.locator('#platform-main');
  const top = () => main.evaluate(element => element.scrollTop);
  const scrollTo = async (value: number) => {
    await loaded(main);
    await expect.poll(() => main.evaluate(element => element.scrollHeight - element.clientHeight)).toBeGreaterThanOrEqual(value);
    // The browser can move the page along while it settles, so the position has to last before the tab is left.
    await expect(async () => {
      await main.evaluate((element, to) => { element.scrollTop = to; }, value);
      await page.waitForTimeout(400);
      expect(await top()).toBe(value);
    }).toPass();
  };
  const expectAt = async (value: number) => {
    await loaded(main);
    await expect.poll(top).toBe(value);
  };
  await scrollTo(100);
  await menu(page, '사이클타임 상세').click();
  await expectShown(page, '사이클타임 상세', 2);
  await expectAt(0);
  await scrollTo(300);

  await tabs(page).first().click();
  await expectShown(page, '생산성 개요', 2);
  await expectAt(100);
  await tabs(page).nth(1).click();
  await expectShown(page, '사이클타임 상세', 2);
  await expectAt(300);

  await page.goBack();
  await expectShown(page, '생산성 개요', 2);
  await expectAt(100);
  await page.goBack();
  await expectShown(page, '사이클타임 상세', 2);
  await expectAt(300);
});

test('저장한 탭 배치는 새로 고친 뒤에도 표시와 함께 남고, 목록에서 저장한 조건으로 열리며, 뒤로 가기 한 번으로 돌아온다', async ({ page }, testInfo) => {
  const layouts = page.getByRole('button', { name: /^탭 배치 저장 및 열기/ });
  const panel = page.getByRole('dialog', { name: '탭 배치 저장 및 열기', exact: true });
  await openBeside(page);
  await layouts.click();
  await expect(panel.getByRole('textbox', { name: '배치 이름', exact: true })).toBeFocused();
  await panel.getByRole('textbox', { name: '배치 이름', exact: true }).fill('펌프 점검');
  await page.keyboard.press('Enter');
  await expect(panel).toHaveCount(0);
  await expect(layouts).toHaveAccessibleName(/저장한 배치 «펌프 점검»$/);

  await search(page, '생산성 개요');
  await expectShown(page, '생산성 개요', 2);
  await expect(tabs(page).first()).toHaveAccessibleName(/저장한 배치 «펌프 점검»$/);
  await tabs(page).first().click();
  await expect(side(page)).toBeVisible();
  await side(page).getByRole('button', { name: '옆 화면 닫기', exact: true }).click();
  await expect(side(page)).toHaveCount(0);
  await expect(tabs(page).first()).toHaveAccessibleName(/수정됨$/);

  await page.reload();
  await expect(tabs(page).first()).toHaveAccessibleName(/수정됨$/);
  await evidence(page, testInfo, '저장한 뒤 바뀐 탭');

  await tabs(page).first().press('Delete');
  await expect(strip(page)).toHaveCount(0);
  await expect(mainHeading(page)).toHaveText('생산성 개요');
  await layouts.click();
  await panel.getByRole('button', { name: /^펌프 점검,.*새 탭에서 열기$/ }).click();
  await expect(tabs(page)).toHaveCount(2);
  await expect(side(page).getByRole('heading', { name: '사이클타임 상세', exact: true })).toBeVisible();
  await loaded(page.locator('#platform-main'));
  await loaded(side(page));
  await expect(strip(page).getByRole('tab', { selected: true })).toHaveAccessibleName(/저장한 배치 «펌프 점검»$/);

  await page.goBack();
  await expectShown(page, '생산성 개요', 2);
});
