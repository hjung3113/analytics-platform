import { expect, test } from './origin-guard';
import { PERIOD, PRODUCTIVITY } from './contract-helpers';
import { savedSheet, seedSavedSheets, sheetScreen, tabPane, twoByTwoTree } from './saved-sheet-helpers';
import { evidence, mainHeading, signInAs } from './support';

/**
 * Legacy `/board` and `/board?sheet=<id>` redirect contract (#4523):
 * opens the named saved layout as a tab (or active/first openable sheet), or falls back to platform home by `replace`,
 * without mutating the stored layout string and without leaving `/board` in browser history.
 */
test.describe('예전 /board 주소 리다이렉트 (#4523)', () => {
  const screen = (menuId: string, room = 'PHOTO') =>
    sheetScreen(menuId, `v=1&scopeId=MEM&${PERIOD}&roomNames=${room}`);

  test('2개 화면 시트 주소는 두 화면 탭으로 replace되고 Back이 /board로 돌아가지 않으며 저장 문자열을 건드리지 않는다', async ({ page }, testInfo) => {
    const { key, value } = await seedSavedSheets(page, [
      savedSheet('other', '다른 배치', [screen('equipment-master')]),
      savedSheet('pair', '두 화면', [screen('productivity-overview', 'PHOTO'), screen('cycle-time', 'ETCH')]),
    ], { activeSheetId: 'other' });

    await page.goto('/mars/equipment-master?v=1&scopeId=MEM');
    await expect(mainHeading(page)).toHaveText('설비 마스터');
    await page.goto('/board?sheet=pair');

    await expect(page).toHaveURL(/\/mars\/productivity-overview/);
    await expect(mainHeading(page)).toHaveText('생산성 개요');
    await expect(tabPane(page, 1)).toBeVisible();
    await expect(tabPane(page, 1).getByRole('heading', { name: '사이클타임 상세' })).toBeVisible();
    await expect(page.getByRole('heading', { name: '분석 보드' })).toHaveCount(0);
    expect(await page.evaluate(storageKey => localStorage.getItem(storageKey), key)).toBe(value);
    await evidence(page, testInfo, 'board-redirect-two-panes');

    await page.goBack();
    await expect(page).toHaveURL(/\/mars\/equipment-master/);
    expect(new URL(page.url()).pathname).not.toBe('/board');
  });

  test('4개 화면 시트 주소는 4화면 탭 dock으로 replace되고 Back이 /board로 돌아가지 않으며 저장 문자열을 건드리지 않는다', async ({ page }, testInfo) => {
    const { key, value } = await seedSavedSheets(page, [
      savedSheet('quad', '네 화면', [
        screen('productivity-overview', 'PHOTO'),
        screen('cycle-time', 'ETCH'),
        screen('productivity-overview', 'CVD'),
        screen('equipment-master', 'PHOTO'),
      ], { tree: twoByTwoTree() }),
    ]);

    await page.goto(PRODUCTIVITY);
    await expect(mainHeading(page)).toHaveText('생산성 개요');
    await page.goto('/board?sheet=quad');

    await expect(page).toHaveURL(/\/mars\/productivity-overview/);
    await expect(page.locator('[data-pane-dock] [role="tab"][data-tab-panel-id]')).toHaveCount(4);
    for (const index of [0, 1, 2, 3]) await expect(tabPane(page, index)).toBeVisible();
    expect(await page.evaluate(storageKey => localStorage.getItem(storageKey), key)).toBe(value);
    await evidence(page, testInfo, 'board-redirect-four-panes');

    await page.goBack();
    expect(new URL(page.url()).pathname).not.toBe('/board');
  });

  test('은퇴 메뉴(hw-time-steps)가 든 시트는 후속 메뉴(hw-time)로 열고 저장 문자열은 건드리지 않는다', async ({ page }, testInfo) => {
    const { key, value } = await seedSavedSheets(page, [
      savedSheet('retired', '예전 HW Time', [
        sheetScreen('hw-time-steps', `v=1&scopeId=MEM&roomNames=PHOTO&${PERIOD}&view=steps&moduleType=PM&drillMotion=Chuck&drillModule=PM1`),
      ]),
    ]);

    await page.goto('/mars/equipment-master?v=1&scopeId=MEM');
    await expect(mainHeading(page)).toHaveText('설비 마스터');
    await page.goto('/board?sheet=retired');

    await expect(page).toHaveURL(/\/mars\/hw-time/);
    await expect(mainHeading(page)).toHaveText('HW Time');
    expect(await page.evaluate(storageKey => localStorage.getItem(storageKey), key)).toBe(value);
    await evidence(page, testInfo, 'board-redirect-retired-menu');

    await page.goBack();
    await expect(page).toHaveURL(/\/mars\/equipment-master/);
    expect(new URL(page.url()).pathname).not.toBe('/board');
  });

  test('사라진 시트 id는 활성 저장 시트로 열고 저장 문자열은 건드리지 않는다', async ({ page }) => {
    const { key, value } = await seedSavedSheets(page, [
      savedSheet('first', '첫째', [screen('equipment-master')]),
      savedSheet('active', '활성', [screen('cycle-time', 'PHOTO'), screen('productivity-overview', 'ETCH')]),
    ], { activeSheetId: 'active' });

    await page.goto('/mars/equipment-master?v=1&scopeId=MEM');
    await expect(mainHeading(page)).toHaveText('설비 마스터');
    await page.goto('/board?sheet=gone');

    await expect(page).toHaveURL(/\/mars\/cycle-time/);
    await expect(mainHeading(page)).toHaveText('사이클타임 상세');
    await expect(tabPane(page, 1)).toBeVisible();
    expect(await page.evaluate(storageKey => localStorage.getItem(storageKey), key)).toBe(value);

    await page.goBack();
    await expect(page).toHaveURL(/\/mars\/equipment-master/);
    expect(new URL(page.url()).pathname).not.toBe('/board');
  });

  for (const address of ['/board', '/board?sheet=gone'] as const) {
    test(`저장된 보드가 없으면 ${address}는 플랫폼 홈으로 replace되고 Back이 /board로 돌아가지 않는다`, async ({ page }) => {
      await signInAs(page, 'engineer');
      await page.goto(PRODUCTIVITY);
      await expect(mainHeading(page)).toHaveText('생산성 개요');
      await page.goto(address);

      await expect(page).toHaveURL(/\/home(?:\?|$)/);
      await expect(page.locator('[data-toast-item]')).toHaveCount(0);

      await page.goBack();
      await expect(page).toHaveURL(/\/mars\/productivity-overview/);
      expect(new URL(page.url()).pathname).not.toBe('/board');
    });
  }
});
