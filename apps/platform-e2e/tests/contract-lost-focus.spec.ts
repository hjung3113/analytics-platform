import type { Page } from '@playwright/test';
import { PRODUCTIVITY } from './contract-helpers';
import { expect, test } from './origin-guard';
import { mainHeading } from './support';

// #5033: lost focus when a focused control disappears or a closing dialog returns focus to a hidden card.
type Node = { type: 'group'; panes: string[]; active: string } | { type: 'branch'; dir: 'row' | 'column'; sizes: number[]; children: Node[] };
const PERIOD = 'from=2026-09-25T09:00:00&to=2026-09-26T09:00:00';
const SOURCE = '/mars/hw-time?v=1&scopeId=MEM&roomNames=ETCH&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00'
  + '&moduleType=PM&drillMotion=Pump&drillModule=PM1&trendRange=09-22/09-23';

const card = (page: Page, id: string) => page.locator(id === '' ? '#platform-main' : `#platform-side-${id}`);
const dock = (page: Page) => page.locator('[data-pane-dock]');
const paneTab = (page: Page, id: string) => dock(page).locator(`[role="tab"][data-tab-panel-id="${id}"]`);
const side = (page: Page) => page.locator('[data-side-screen]');

const focusState = (page: Page) => page.evaluate(() => {
  const active = document.activeElement;
  const host = active?.closest('#platform-main, [data-side-screen]') as HTMLElement | null;
  return {
    onBody: active === null || active === document.body,
    inVisibleCard: Boolean(host && !host.hidden && !host.hasAttribute('inert')),
  };
});

async function openGroupedPair(page: Page) {
  const panes = [
    { id: 'p0', previous: null, screen: { menuId: 'productivity-overview', params: {}, query: `?v=1&scopeId=MEM&roomNames=PHOTO&${PERIOD}` } },
    { id: 'p1', previous: null, screen: { menuId: 'cycle-time', params: {}, query: `?v=1&scopeId=MEM&roomNames=PHOTO&${PERIOD}` } },
  ];
  const tree: Node = { type: 'group', panes: ['p0', 'p1'], active: 'p1' };
  await page.addInitScript(board => {
    if (!localStorage.getItem('platform:board:v2:engineer')) localStorage.setItem('platform:board:v2:engineer', board);
  }, JSON.stringify({ v: 2, activeSheetId: 's1', sheets: [{ id: 's1', name: '묶음 점검', panes, selectedPaneId: 'p1', tree }] }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(PRODUCTIVITY);
  await expect(mainHeading(page)).toHaveText('생산성 개요');
  await page.getByRole('button', { name: /^탭 배치 저장 및 열기/ }).click();
  await page.getByRole('dialog', { name: '탭 배치 저장 및 열기', exact: true }).getByRole('button', { name: /^묶음 점검,.*새 탭에서 열기$/ }).click();
  await expect(paneTab(page, 'p1')).toBeAttached();
  await expect(card(page, 'p1')).toBeVisible();
  await expect(card(page, '')).toBeHidden();
}

test('메뉴 검색 중 뒤로 가기로 여는 쪽 카드가 가려진 뒤 Esc로 닫아도 포커스가 보이는 카드에 남는다 (E2-2)', async ({ page }) => {
  await openGroupedPair(page);

  await card(page, 'p1').getByRole('button', { name: '옆 화면 닫기', exact: true }).click();
  await expect(card(page, 'p1')).toHaveCount(0);
  await expect(card(page, '')).toBeVisible();

  const opener = card(page, '').locator('[data-platform-page-content] button:visible:not([disabled])').first();
  await opener.focus();
  await expect(opener).toBeFocused();

  await page.keyboard.press('ControlOrMeta+k');
  const search = page.getByRole('combobox', { name: '메뉴 검색', exact: true });
  await expect(search).toBeFocused();

  await page.goBack();
  await expect(paneTab(page, 'p1')).toBeAttached();
  await expect(card(page, 'p1')).toBeVisible();
  await expect(card(page, '')).toBeHidden();

  await page.keyboard.press('Escape');
  await expect(search).toHaveCount(0);

  await expect.poll(() => focusState(page)).toEqual({ onBody: false, inVisibleCard: true });
});

test('나란히 둔 두 화면의 너비 조절 손잡이에 포커스를 둔 채 창을 좁혀 쌓여도 포커스가 보이는 카드에 남는다 (E2-3)', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(SOURCE);
  await page.getByRole('button', { name: '옆에 열기', exact: true }).first().click();
  await page.getByRole('menuitem', { name: /사이클타임 상세/ }).click();
  await expect(side(page)).toBeFocused();

  const divider = page.getByRole('separator', { name: '두 화면 너비 조절', exact: true });
  await expect(divider).toBeVisible();
  await divider.focus();
  await expect(divider).toBeFocused();

  await page.setViewportSize({ width: 740, height: 900 });
  await expect(divider).toHaveCount(0);

  await expect.poll(() => focusState(page)).toEqual({ onBody: false, inVisibleCard: true });
});
