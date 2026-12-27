// Measurement for #4819, not a passing contract: on main focus goes to the selected tab at the first content change; on this branch it stays on BODY.
import { expect, test } from './origin-guard';

test('disabled then removed', async ({ page }) => {
  await page.goto('/mars/equipment-master?v=1&scopeId=MEM');
  await page.getByRole('row').getByRole('button', { name: /보기$/ }).first().click();
  const drawer = page.getByRole('complementary', { name: '상세 패널' }).getByRole('dialog');
  const tabs = drawer.getByRole('tab');
  await expect(tabs.nth(1)).toBeVisible();
  await expect(drawer.locator('[aria-busy="true"]')).toHaveCount(0);
  await tabs.nth(1).click();
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  const result = await page.evaluate(async () => {
    const wait = () => new Promise(done => setTimeout(done, 400));
    const dialog = document.querySelector<HTMLElement>('[aria-label="상세 패널"] [role="dialog"]')!;
    const panel = dialog.querySelector('[role="tabpanel"]:not([hidden])')!;
    const seen = () => { const a = document.activeElement; return a === document.body ? 'BODY' : `${a?.tagName}:${a?.getAttribute('role') ?? ''}`; };
    const button = document.createElement('button');
    button.textContent = 'save';
    panel.append(button);
    button.focus();
    const log: Record<string, string> = { start: seen() };
    await wait();
    button.disabled = true; await wait(); log.disabled = seen();
    panel.append(document.createElement('span')); await wait(); log.contentWhileDisabled = seen();
    button.disabled = false; panel.append(document.createElement('span')); await wait(); log.enabledAgain = seen();
    button.remove(); await wait(); log.removed = seen();
    panel.append(document.createElement('span')); await wait(); log.laterChange = seen();
    return log;
  });
  console.log(`ZZ ${JSON.stringify(result)}`);
});
