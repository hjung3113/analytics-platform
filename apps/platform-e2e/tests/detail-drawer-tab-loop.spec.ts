import { expect, test } from './origin-guard';
import { evidence } from './support';

test.describe('상세 서랍 Tab 순서 (06 §13, #3991)', () => {
  test('툴팁이 사라져도 Tab 순서가 이어진다', async ({ page }, testInfo) => {
    await page.goto('/mars/equipment-master?v=1&scopeId=MEM');
    const opener = page.getByRole('row').filter({ has: page.getByRole('button', { name: /보기$/ }) }).first().getByRole('button', { name: /보기$/ });
    await expect(opener).toBeVisible();
    // Open the detail by keyboard only, so no pointer ever touched the drawer.
    for (let attempt = 0; attempt < 100 && !(await opener.evaluate(node => node === document.activeElement)); attempt++) await page.keyboard.press('Tab');
    await expect(opener).toBeFocused();
    await page.keyboard.press('Enter');
    const drawer = page.getByRole('complementary', { name: '상세 패널' }).getByRole('dialog');
    await expect(drawer).toBeVisible();
    // Wait for the body to load before counting focus stops.
    await expect(drawer.getByRole('tab').first()).toBeVisible();
    await expect(drawer.locator('[aria-busy="true"]')).toHaveCount(0);
    const action = (name: string) => drawer.getByRole('button', { name, exact: true });
    await expect(action('상세 닫기')).toBeFocused();

    // The header actions sit before «상세 닫기», where the drawer opens: walk back, then forward past it into the body.
    // «링크 복사» and «크게 보기» show an inline tooltip while focused, and each step away removes it.
    const steps = [
      ['Shift+Tab', action('크게 보기')],
      ['Shift+Tab', action('링크 복사')],
      ['Tab', action('크게 보기')],
      ['Tab', action('상세 닫기')],
      ['Tab', drawer.getByRole('tab', { selected: true })],
    ] as const;
    for (const [key, stop] of steps) {
      await page.keyboard.press(key);
      await expect(stop).toBeFocused();
    }
    await evidence(page, testInfo, 'detail-drawer-tab-loop-walk');
  });
});
