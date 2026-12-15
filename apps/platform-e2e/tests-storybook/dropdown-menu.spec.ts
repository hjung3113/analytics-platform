import { expect, test } from '../tests/origin-guard';
import { evidence, waitForFiniteAnimations } from '../tests/support';

const STORY = '/iframe.html?id=떠-있는-표면-dropdownmenu--open&viewMode=story';

test('keeps the disabled menu item reason visible without fading the row', async ({ page }, testInfo) => {
  await page.goto(STORY);
  const menu = page.getByRole('menu');
  const item = menu.getByRole('menuitem', { name: 'PDF로 내보내기(권한 없음)' });
  await expect(item).toBeVisible();
  await expect(item).toBeDisabled();
  await waitForFiniteAnimations(menu);
  await expect(item).toHaveCSS('opacity', '1');
  await expect(item).toHaveCSS('pointer-events', 'none');

  await page.keyboard.press('Home');
  await expect(menu.getByRole('menuitem', { name: 'CSV로 내보내기' })).toBeFocused();
  await page.keyboard.press('End');
  await expect(menu.getByRole('menuitem', { name: 'Excel로 내보내기' })).toBeFocused();
  await evidence(page, testInfo, 'disabled-menu-item-reason');
});
