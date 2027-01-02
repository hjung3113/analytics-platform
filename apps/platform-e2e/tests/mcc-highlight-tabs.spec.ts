import { expect, test } from './origin-guard';
import { evidence } from './support';
import { expectNoAxeViolations } from './axe';

const SCREEN = '/mars/mcc?v=1&scopeId=MEM&selectedEquipmentIds=PHOTO0108&from=2026-12-27T00:00:00&to=2026-12-28T00:00:00';

test('MCC restores its highlight and undo after a live tab round trip', async ({ page }, testInfo) => {
  await page.goto(SCREEN);
  const help = page.getByRole('button', { name: '조작 방법', exact: true }).first();
  // The help scrolls only in a low window.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height: 480 });
  await help.hover();
  const helpRegion = page.locator('[data-scrolled-by-button]');
  await expect(helpRegion).toBeVisible();
  await expect.poll(() => helpRegion.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  await expectNoAxeViolations(page, 'scrollable-region-focusable');
  await help.focus();
  await page.keyboard.press('End');
  await expect.poll(() => helpRegion.evaluate(el => Math.ceil(el.scrollTop + el.clientHeight) >= el.scrollHeight)).toBe(true);
  await page.keyboard.press('Home');
  await expect.poll(() => helpRegion.evaluate(el => el.scrollTop)).toBe(0);
  await expect(help).toBeFocused();
  // Reading changes nothing about how the help closes: leaving it does, and so does Escape.
  await page.mouse.move(size.width - 1, 1, { steps: 10 });
  await expect(helpRegion).toBeHidden();
  await expect(help).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(helpRegion).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(helpRegion).toBeHidden();
  await expect(help).toBeFocused();
  await page.setViewportSize(size);
  const highlight = page.getByRole('button', { name: /^강조(?:\s+\d+)?$/ });
  await highlight.click();
  const search = page.getByRole('combobox', { name: '강조할 이름' });
  await search.fill('LL1');
  await page.getByRole('option', { name: /^LL1(?:\s|$)/ }).click();
  await expect(highlight).toHaveAccessibleName('강조 1');

  // The sidebar lists only the menus of this section, so go through the section button of the rail.
  await page.getByRole('navigation', { name: '시스템 레일', exact: true }).getByRole('button', { name: '동작시간분석', exact: true }).click();
  const tabs = page.getByRole('tablist', { name: '열린 탭', exact: true });
  await expect(tabs.getByRole('tab', { selected: true })).toHaveAccessibleName(/^HW Time/);
  await tabs.getByRole('tab', { name: /^MCC/ }).click();

  await expect(highlight).toHaveAccessibleName('강조 1');
  await expect(page.getByRole('status').filter({ hasText: /Module LL1 강조/ })).toBeVisible();
  await evidence(page, testInfo, 'mcc-highlight-after-tab-return');
  await page.getByRole('button', { name: '보기 되돌리기', exact: true }).click();
  await expect(highlight).toHaveAccessibleName('강조');
});
