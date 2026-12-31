import type { Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { evidence } from './support';

// «옆에 열기» (#4523, 07 «옆 화면이 있을 때»): the browser owns what jsdom cannot see here — real halves, the address bar and history.
const SOURCE = '/mars/hw-time?v=1&scopeId=MEM&roomNames=ETCH&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00'
  + '&moduleType=PM&drillMotion=Pump&drillModule=PM1&trendRange=09-22/09-23';
const side = (page: Page) => page.locator('[data-side-screen]');
const clearRange = (page: Page) => side(page).getByRole('button', { name: '선택 구간 지우기', exact: true });
const openBeside = async (page: Page) => {
  await page.getByRole('button', { name: '옆에 열기', exact: true }).first().click();
  await page.getByRole('menuitem', { name: /사이클타임 상세/ }).click();
  await expect(side(page)).toBeFocused();
};
const width = async (page: Page, selector: string) => (await page.locator(selector).boundingBox())?.width ?? 0;
const workspace = (page: Page) => page.locator('#platform-main [data-panel-workspace]');

test('키보드로 숨은 탭을 옆에 놓고 뒤로 간 다음 닫은 탭을 다시 연다', async ({ page }, testInfo) => {
  await page.goto(SOURCE);
  const title = page.locator('#platform-main').getByRole('heading', { level: 1 });
  await expect(title).toBeVisible();
  const sourceTitle = (await title.innerText()).trim();
  const search = page.getByRole('button', { name: /메뉴 검색/ });
  await search.click();
  await page.getByRole('option', { name: /생산성 개요/ }).first().click();
  await expect(title).toHaveText('생산성 개요');
  const tabs = page.locator('[data-tab-strip]').getByRole('tab');
  await expect(tabs).toHaveCount(2);
  await page.locator('[data-tab-strip]').getByRole('tab', { selected: true }).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(tabs.first()).toBeFocused();
  await page.keyboard.press('Shift+F10');
  const put = page.getByRole('menuitem', { name: '지금 탭 옆에 놓기' });
  await expect(put).toBeVisible();
  await put.press('Enter');
  await expect(side(page)).toBeFocused();
  await expect(side(page).getByRole('heading', { name: sourceTitle, exact: true })).toBeVisible();
  await expect(title).toHaveText('생산성 개요');
  await evidence(page, testInfo, '지금 탭 옆에 놓기');
  await page.goBack();
  await expect(side(page)).toHaveCount(0);
  await page.getByRole('button', { name: /^최근 닫은 탭/ }).press('Enter');
  await expect(page.getByRole('group', { name: '최근 닫은 탭' }).getByRole('option')).toHaveCount(1);
  await page.getByRole('combobox', { name: '탭 찾기' }).press('Enter');
  await expect(title).toHaveText(sourceTitle);
});
/** How far the panels in view reach past either side of their workspace, px. */
const past = (page: Page) => workspace(page).evaluate(root => Math.max(...[...root.querySelectorAll('[data-dock-panel][data-dock-visible="true"]')].map(panel => {
  const [inner, outer] = [panel.getBoundingClientRect(), root.getBoundingClientRect()];
  return Math.max(inner.right - outer.right, outer.left - inner.left);
})));

test('차트에서 고른 구간으로 연 옆 화면은 반을 쓰고, 주소는 첫 화면에 남고, 지우기와 닫기를 뒤로 가기가 되돌린다', async ({ page }, testInfo) => {
  await page.goto(SOURCE);
  const open = page.getByRole('button', { name: '옆에 열기', exact: true }).first();
  await expect(open).toBeVisible();
  const address = page.url();
  await open.click();
  await page.getByRole('menuitem', { name: /사이클타임 상세/ }).click();

  await expect(side(page).getByRole('heading', { name: '사이클타임 상세', exact: true })).toBeVisible();
  await expect(side(page)).toBeFocused();
  await expect(clearRange(page)).toBeVisible();
  expect(page.url()).toBe(address);
  expect(Math.abs(await width(page, '[data-side-screen]') - await width(page, '#platform-main'))).toBeLessThanOrEqual(2);
  await evidence(page, testInfo, '옆에 열기');

  await clearRange(page).click();
  await expect(clearRange(page)).toHaveCount(0);
  await page.goBack();
  await expect(clearRange(page)).toBeVisible();

  await side(page).getByRole('button', { name: '옆 화면 닫기', exact: true }).click();
  await expect(side(page)).toHaveCount(0);
  await page.goBack();
  await expect(clearRange(page)).toBeVisible();
  await page.reload();
  await expect(clearRange(page)).toBeVisible();
  expect(page.url()).toBe(address);
});

test('옆 화면이 반을 써도 왼쪽 HW Time의 패널은 어느 단계에서나 화면 안에 있다 (#4747)', async ({ page }, testInfo) => {
  await page.goto(SOURCE);
  await openBeside(page);
  const main = page.locator('#platform-main');
  await expect(main.locator('[data-dock-panel="motion-equipment"]').getByRole('columnheader', { name: /전체 대비/ })).toBeInViewport({ ratio: 1 });
  await expect(main.locator('[data-dock-panel="motion-breakdown"]')).toHaveAttribute('data-dock-visible', 'true');
  await expect.poll(() => past(page)).toBeLessThanOrEqual(0);
  await evidence(page, testInfo, '옆 화면 옆의 모듈 단계');

  for (const step of ['Motion: Pump', 'Module 타입: PM', '전체']) {
    await main.getByRole('button', { name: step, exact: true }).click();
    await main.locator('[data-tab-panel-id="current"]').click();
    await expect(main.locator('[data-dock-panel="current"]')).toHaveAttribute('data-dock-visible', 'true');
    await expect.poll(() => past(page), step).toBeLessThanOrEqual(0);
  }
});

test('폭 740px에서 현재 단계 탭을 골라도 설비 목록의 마지막 열까지 볼 수 있다 (#4747)', async ({ page }) => {
  await page.goto(SOURCE);
  await openBeside(page);
  // Each screen has half of the window, so a workspace grows by half of what the window does.
  await expect.poll(async () => {
    const [now, view] = [await width(page, '#platform-main [data-panel-workspace]'), page.viewportSize()];
    if (now !== 740 && view) await page.setViewportSize({ ...view, width: Math.round(view.width + 2 * (740 - now)) });
    return now;
  }).toBe(740);
  await workspace(page).locator('[data-tab-panel-id="current"]').click();
  await expect(workspace(page).locator('[data-dock-panel="current"]')).toHaveAttribute('data-dock-visible', 'true');
  await expect.poll(() => past(page)).toBeLessThanOrEqual(0);
  await workspace(page).locator('[data-tab-panel-id="motion-equipment"]').click();
  await expect(workspace(page).locator('[data-dock-panel="motion-equipment"]').getByRole('columnheader', { name: /전체 대비/ })).toBeInViewport({ ratio: 1 });
  expect(await past(page)).toBeLessThanOrEqual(0);
});

test('옆 화면이 있을 때 현재 단계의 «원본 행» 서랍은 열린 채로 남고, 옆 화면을 닫으면 배치가 돌아온다 (#4747)', async ({ page }) => {
  await page.setViewportSize({ width: 2200, height: 900 });
  await page.goto('/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-12-03T00:00:00&to=2026-12-11T00:00:00'
    + '&moduleType=PM&drillMotion=Pump&drillModule=PM1&trendRange=12-05/12-06&motionEquipment=PHOTO0105');
  const arrangement = () => workspace(page).evaluate(root => [...root.querySelectorAll('[role="tablist"]')]
    .map(list => [...list.querySelectorAll('[role="tab"]')].map(tab => tab.getAttribute('data-tab-panel-id')).join('+')));
  await expect(workspace(page).locator('[data-dock-panel="motion-equipment"]')).toHaveAttribute('data-dock-visible', 'true');
  const alone = await arrangement();
  await openBeside(page);
  await expect.poll(() => width(page, '#platform-main [data-panel-workspace]')).toBeGreaterThan(936);

  await workspace(page).locator('[data-tab-panel-id="current"]').click();
  const beside = await arrangement();
  await workspace(page).locator('[data-dock-panel="current"]').getByRole('group', { name: '다음 분석', exact: true }).getByRole('button', { name: '원본 행', exact: true }).click();
  const rows = page.getByRole('dialog', { name: '원본 행', exact: true });
  await expect(rows).toContainText('PHOTO0105');
  await expect.poll(() => width(page, '#platform-main [data-panel-workspace]')).toBeLessThan(936);
  await expect(workspace(page).locator('[data-dock-panel="current"]')).toHaveAttribute('data-dock-visible', 'true');
  await expect(rows).toContainText('PHOTO0105');
  expect(await arrangement()).toEqual(beside);

  await page.keyboard.press('Escape');
  await expect(rows).toBeHidden();
  await side(page).getByRole('button', { name: '옆 화면 닫기', exact: true }).click();
  await expect(side(page)).toHaveCount(0);
  await expect.poll(arrangement).toEqual(alone);
});

test('옆 화면의 «조건 초기화»가 페이지와 함께 사라져도 포커스는 옆 화면에 남는다', async ({ page }) => {
  await page.goto(SOURCE);
  await page.getByRole('button', { name: '옆에 열기', exact: true }).first().click();
  await page.getByRole('menuitem', { name: /사이클타임 상세/ }).click();
  await expect(side(page)).toBeFocused();
  // The side screen lives in the history entry, so a broken address of it comes only from there.
  await page.evaluate(() => {
    const state = window.history.state as { apTab: { side: { query: string }[] } };
    for (const screen of state.apTab.side) screen.query = screen.query.replace(/from=[^&]*/, 'from=broken');
    window.history.replaceState(state, '');
  });
  await page.reload();
  const rejected = side(page).getByRole('alert');
  await rejected.getByRole('button', { name: '조건 초기화', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(side(page).getByRole('heading', { name: '사이클타임 상세', exact: true })).toBeVisible();
  await expect(rejected).toHaveCount(0);
  await expect(side(page)).toBeFocused();
});

/** Controls in the head of the side card that the close button covers, or that pass an edge of the card. */
const misplaced = (page: Page) => side(page).evaluate(card => {
  const closer = card.querySelector(':scope > button')!;
  const [close, edge] = [closer.getBoundingClientRect(), card.getBoundingClientRect()];
  const head = card.querySelector('[data-workspace-query-row]') ?? card.querySelector('header')!;
  return [...head.querySelectorAll('button, a, input, [tabindex="0"]')].flatMap(control => {
    const box = control.getBoundingClientRect();
    if (!box.width || !box.height || control.closest('[inert], [hidden]')) return [];
    const name = control.getAttribute('aria-label') ?? control.textContent ?? '';
    const covered = box.left < close.right && box.right > close.left && box.top < close.bottom && box.bottom > close.top;
    return [...(covered ? [`${name}: covered`] : []), ...(box.right > edge.right + 0.5 || box.left < edge.left - 0.5 ? [`${name}: cut off`] : [])];
  });
});

for (const lang of ['ko', 'en'] as const) {
  const text = {
    ko: { beside: '옆에 열기', menu: /사이클타임 상세/, title: '사이클타임 상세', divider: '두 화면 너비 조절', more: '더보기', group: '기타 페이지 동작', page: '페이지 조건', clear: '선택 구간 지우기', rest: '나머지 조건' },
    en: { beside: 'Open beside', menu: /Cycle Time/i, title: /Cycle Time/i, divider: 'Resize the two screens', more: 'More', group: 'Other page actions', page: 'Page conditions', clear: 'Clear the selected range', rest: 'Remaining conditions' },
  }[lang];
  test(`옆 화면을 가장 좁게 줄여도 머리의 컨트롤이 닫기 버튼에 가리거나 잘리지 않는다 (${lang})`, async ({ page }, testInfo) => {
    await page.addInitScript(language => localStorage.setItem('platform:lang', language), lang);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(SOURCE);
    await page.getByRole('button', { name: text.beside, exact: true }).first().click();
    await page.getByRole('menuitem', { name: text.menu }).first().click();
    await expect(side(page).getByRole('heading', { name: text.title, level: 2 })).toBeVisible();
    const divider = page.getByRole('separator', { name: text.divider, exact: true });
    const dragTo = async (card: number) => {
      const [grip, box] = [(await divider.boundingBox())!, (await side(page).boundingBox())!];
      const [x, y] = [grip.x + grip.width / 2, grip.y + grip.height / 2];
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + box.width - card, y, { steps: 8 });
      await page.mouse.up();
      await expect.poll(async () => Math.abs(await width(page, '[data-side-screen]') - Math.max(card, 340))).toBeLessThanOrEqual(3);
    };
    const more = side(page).locator('[data-workspace-query-row]').getByRole('button', { name: text.more, exact: true });
    // At the default half width, Page conditions is either on the line or already folded into the page `⋯` with wider fonts.
    await expect(side(page).getByRole('button', { name: text.page }).or(more).first()).toBeVisible();
    await expect.poll(() => misplaced(page)).toEqual([]);

    // Between, then past the minimum, where the pane's own limit holds.
    for (const card of [520, 200]) {
      await dragTo(card);
      await expect.poll(() => misplaced(page), `${card}px`).toEqual([]);
      await expect(more).toBeInViewport({ ratio: 1 });
    }
    await evidence(page, testInfo, `가장 좁은 옆 화면 ${lang}`);

    const menu = page.getByRole('group', { name: text.group, exact: true });
    await more.click();
    await expect(menu).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();
    await page.keyboard.press('Enter');
    await menu.getByRole('button', { name: text.page }).press('Enter');
    await expect(page.getByRole('dialog', { name: text.page, exact: true })).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();

    // The brought range is cleared from the rest of the conditions.
    await side(page).locator('[data-context-chip-lane]').getByRole('button', { name: /^\+\d+$/ }).click();
    await page.getByRole('dialog', { name: text.rest, exact: true }).getByRole('button', { name: text.clear, exact: true }).click();
    await expect(page.getByRole('button', { name: text.clear, exact: true })).toHaveCount(0);
    await expect.poll(() => misplaced(page)).toEqual([]);
  });

  test(`20px 기본 글꼴의 340px 옆 화면에서도 ⋯와 +n이 잘리지 않고 쓸 수 있다 (${lang})`, async ({ page }) => {
    await page.addInitScript(language => localStorage.setItem('platform:lang', language), lang);
    // The browser's own setting, as Settings → Appearance → Font size → Large.
    await (await page.context().newCDPSession(page)).send('Page.setFontSizes', { fontSizes: { standard: 20 } });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(SOURCE);
    await page.getByRole('button', { name: text.beside, exact: true }).first().click();
    await page.getByRole('menuitem', { name: text.menu }).first().click();
    await expect(side(page).getByRole('heading', { name: text.title, level: 2 })).toBeVisible();
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)).toBe('20px');
    const divider = page.getByRole('separator', { name: text.divider, exact: true });
    const [grip, box] = [(await divider.boundingBox())!, (await side(page).boundingBox())!];
    const [x, y] = [grip.x + grip.width / 2, grip.y + grip.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + box.width - 200, y, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => Math.abs(await width(page, '[data-side-screen]') - 340)).toBeLessThanOrEqual(3);

    const row = side(page).locator('[data-workspace-query-row]');
    const more = row.getByRole('button', { name: text.more, exact: true });
    const rest = side(page).locator('[data-context-chip-lane]').getByRole('button', { name: /^\+\d+$/ });
    await expect.poll(() => misplaced(page)).toEqual([]);
    await expect.poll(() => row.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    await expect(more).toBeInViewport({ ratio: 1 });
    await expect(rest).toBeInViewport({ ratio: 1 });

    await more.click();
    await expect(page.getByRole('group', { name: text.group, exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();

    await rest.click();
    await expect(page.getByRole('dialog', { name: text.rest, exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
  });
}

test('옆 화면의 안내를 연 채 창을 좁히고 넓혀도 대화가 닫히지 않고 Escape가 보이는 버튼으로 포커스를 돌려준다', async ({ page }) => {
  await page.setViewportSize({ width: 1850, height: 900 });
  await page.goto(SOURCE);
  await openBeside(page);
  const row = side(page).locator('[data-workspace-query-row]');
  const more = row.getByRole('button', { name: '더보기', exact: true });
  const notes = row.getByRole('button', { name: /^안내 \d+$/ });
  await expect(notes).toBeVisible();
  await notes.click();
  const dialog = page.getByRole('dialog', { name: /^안내 \d+$/ });
  await expect(dialog).toBeVisible();

  await page.setViewportSize({ width: 1024, height: 900 });
  await expect(notes).toHaveCount(0);
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate(node => node.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(more).toBeFocused();

  await more.click();
  await page.getByRole('group', { name: '기타 페이지 동작', exact: true }).getByRole('button', { name: /^안내 \d+$/ }).click();
  await expect(dialog).toBeVisible();
  await page.setViewportSize({ width: 1850, height: 900 });
  await expect(notes).toBeVisible();
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate(node => node.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  // The dialog is gone a moment before the button has the focus.
  await expect.poll(() => row.evaluate(node => node.contains(document.activeElement))).toBe(true);
});
