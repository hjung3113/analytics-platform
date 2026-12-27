import { expect, test } from './origin-guard';

/**
 * Real-Chrome guard for #4819 DESIGN2 probes 1 and 2 on `DetailDrawer` (`useFocusFrame`):
 * - Probe 1: React removes the focused element inside a focus frame (tab switch via history back)
 *   without reporting a React blur -> the frame recovers focus to the selected tab.
 * - Probe 2: explicit `blur()` before the same removal -> React reports the blur while the element
 *   can still hold focus, releasing the claim so focus stays on `BODY` (C14a).
 */
test.describe('포커스 프레임 브라우저 계약 (#4819, 06 §26)', () => {
  test('probe 1: React가 포커스된 탭 본문을 제거하면 선택된 탭으로 복구한다', async ({ page }) => {
    await page.goto('/mars/equipment-master?v=1&scopeId=MEM');
    const opener = page.getByRole('row').getByRole('button', { name: /보기$/ }).first();
    await expect(opener).toBeVisible();
    await opener.click();

    const drawer = page.getByRole('complementary', { name: '상세 패널' }).getByRole('dialog');
    await expect(drawer).toBeVisible();
    const tabs = drawer.getByRole('tab');
    await expect(tabs.nth(1)).toBeVisible();
    await expect(drawer.locator('[aria-busy="true"]')).toHaveCount(0);

    // Move to the second tab so history back switches back to the first tab and unmounts the second tabpanel.
    await tabs.nth(1).click();
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
    const panel = drawer.getByRole('tabpanel');
    await expect(panel).toBeVisible();
    await panel.focus();
    await expect(panel).toBeFocused();

    await page.goBack();
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
    await expect(tabs.first()).toBeFocused();
  });

  test('probe 2: blur() 직후 같은 탭 본문이 제거되면 BODY를 유지한다 (C14a)', async ({ page }) => {
    await page.goto('/mars/equipment-master?v=1&scopeId=MEM');
    const opener = page.getByRole('row').getByRole('button', { name: /보기$/ }).first();
    await expect(opener).toBeVisible();
    await opener.click();

    const drawer = page.getByRole('complementary', { name: '상세 패널' }).getByRole('dialog');
    await expect(drawer).toBeVisible();
    const tabs = drawer.getByRole('tab');
    await expect(tabs.nth(1)).toBeVisible();
    await expect(drawer.locator('[aria-busy="true"]')).toHaveCount(0);

    await tabs.nth(1).click();
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
    const panel = drawer.getByRole('tabpanel');
    await expect(panel).toBeVisible();
    await panel.focus();
    await expect(panel).toBeFocused();

    // Explicit blur() fires a React-reported blur while the element is still usable, ending the claim before removal.
    await panel.evaluate(node => {
      (node as HTMLElement).blur();
      window.history.back();
    });
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('BODY');
  });
});
