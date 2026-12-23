import type { Page } from '@playwright/test';
import { PRODUCTIVITY } from './contract-helpers';
import { expect, test } from './origin-guard';
import { evidence, mainHeading, query } from './support';

// In-app tabs (#4523, ADR-0190): the browser owns what jsdom cannot see here — history, reloads, a pasted address and real widths.
const CHARTS = '/mars/chart-catalog?v=1&scopeId=MEM&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00&kind=pareto';
const SOURCE = '/mars/hw-time?v=1&scopeId=MEM&roomNames=ETCH&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00'
  + '&moduleType=PM&drillMotion=Pump&drillModule=PM1&trendRange=09-22/09-23';
const strip = (page: Page) => page.getByRole('tablist', { name: '열린 탭', exact: true });
const tabs = (page: Page) => strip(page).getByRole('tab');
const tab = (page: Page, name: string) => strip(page).getByRole('tab', { name: new RegExp(`^${name}`) });
const menu = (page: Page, name: string) => page.getByRole('navigation', { name: '주 메뉴' }).getByRole('link', { name, exact: true });
const side = (page: Page) => page.locator('[data-side-screen]');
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

test('나란히 본 폭은 탭마다 따로이고 새로 고침 뒤에도 남는다', async ({ page }, testInfo) => {
  await page.goto(SOURCE);
  await page.getByRole('button', { name: '옆에 열기', exact: true }).first().click();
  await page.getByRole('menuitem', { name: /사이클타임 상세/ }).click();
  await expect(side(page)).toBeFocused();
  const half = await width(page, '#platform-main');
  await page.getByRole('separator', { name: '두 화면 너비 조절', exact: true }).focus();
  for (let press = 0; press < 3; press += 1) await page.keyboard.press('ArrowLeft');
  await expect.poll(() => width(page, '#platform-main')).toBeLessThan(half - 40);
  const narrow = await width(page, '#platform-main');
  const close = (value: number) => Math.abs(value - narrow) <= 2;

  await page.getByRole('navigation', { name: '시스템 레일' }).getByRole('button', { name: '메뉴 검색…', exact: true }).click();
  await page.getByRole('combobox', { name: '메뉴 검색', exact: true }).fill('생산성 개요');
  await page.getByRole('option', { name: /생산성 개요/ }).click();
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

test('탭은 떠날 때의 스크롤 위치로 돌아오고 여러 번 오가도 밀리지 않는다', async ({ page }) => {
  await page.goto(PRODUCTIVITY);
  await expect(mainHeading(page)).toHaveText('생산성 개요');
  const main = page.locator('#platform-main');
  const top = () => main.evaluate(element => element.scrollTop);
  const scrollTo = async (value: number) => {
    await expect.poll(() => main.evaluate(element => element.scrollHeight - element.clientHeight)).toBeGreaterThanOrEqual(value);
    await main.evaluate((element, to) => { element.scrollTop = to; }, value);
    await expect.poll(top).toBe(value);
  };
  await menu(page, '사이클타임 상세').click();
  await expectShown(page, '사이클타임 상세', 2);
  await scrollTo(300);
  await tabs(page).first().click();
  await expectShown(page, '생산성 개요', 2);
  await expect.poll(top).toBe(0);
  await scrollTo(100);
  for (const [name, at] of [['사이클타임 상세', 300], ['생산성 개요', 100], ['사이클타임 상세', 300], ['생산성 개요', 100]] as const) {
    await tab(page, name).click();
    await expectShown(page, name, 2);
    await expect.poll(top).toBe(at);
  }
  await page.goBack();
  await expectShown(page, '사이클타임 상세', 2);
  await expect.poll(top).toBe(300);
});
