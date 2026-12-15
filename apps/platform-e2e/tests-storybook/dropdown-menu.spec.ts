import type { Locator } from '@playwright/test';
import { expect, test } from '../tests/origin-guard';
import { evidence, waitForFiniteAnimations } from '../tests/support';

const STORY = '/iframe.html?id=떠-있는-표면-dropdownmenu';

async function expectReadableReason(item: Locator, menu: Locator) {
  await expect(item).toBeVisible();
  await expect(item).toBeDisabled();
  await waitForFiniteAnimations(menu);
  await expect(item).toHaveCSS('opacity', '1');
  await expect(item).toHaveCSS('pointer-events', 'none');
  const ratio = await item.evaluate(node => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d')!;
    function luminance(color: string) {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data;
      if (alpha !== 255) throw new Error('Expected an opaque menu color');
      const [r, g, b] = [red, green, blue].map(component => {
        const value = component / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
    const text = luminance(getComputedStyle(node).color);
    const surface = luminance(getComputedStyle(node.closest('[role="menu"]')!).backgroundColor);
    return (Math.max(text, surface) + 0.05) / (Math.min(text, surface) + 0.05);
  });
  expect(ratio).toBeGreaterThanOrEqual(4.5);
}

test('keeps the disabled menu item reason visible without fading the row', async ({ page }, testInfo) => {
  await page.goto(`${STORY}--open&viewMode=story`);
  const menu = page.getByRole('menu');
  const item = menu.getByRole('menuitem', { name: 'PDF로 내보내기(권한 없음)' });
  await expectReadableReason(item, menu);

  await page.keyboard.press('Home');
  await expect(menu.getByRole('menuitem', { name: 'CSV로 내보내기' })).toBeFocused();
  await page.keyboard.press('End');
  await expect(menu.getByRole('menuitem', { name: 'Excel로 내보내기' })).toBeFocused();
  await evidence(page, testInfo, 'disabled-menu-item-reason');

  await page.goto(`${STORY}--disabled-choices&viewMode=story`);
  await expectReadableReason(menu.getByRole('menuitemcheckbox', { name: '알람(권한 없음)' }), menu);
  await expectReadableReason(menu.getByRole('menuitemradio', { name: '주별(데이터 없음)' }), menu);
});
