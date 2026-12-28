import { expect, test } from './origin-guard';
import { evidence, signInAs } from './support';

type Held = { held: (() => void)[]; release: () => number };

/** jsdom keeps focus on a disabled button, so only a browser shows where it goes (#4968, docs §26). */
test('서랍에서 연 확인 대화상자는 버튼이 처리 중이고 뒤의 서랍 내용이 바뀌어도 초점을 가진다', async ({ page }, testInfo) => {
  await signInAs(page, 'admin');
  await page.goto('/log-dev/log-model-round/14470000-0000-4000-8000-000000000101/14470000-0000-4000-8000-000000000201');
  await page.getByRole('region', { name: '사람 등록 항목' }).getByRole('button', { name: '종료 이벤트 순서 확인 필요' }).click();
  const drawer = page.getByRole('dialog', { name: /VI-1.*종료 이벤트 순서 확인 필요/ });
  const files = drawer.getByRole('region', { name: '첨부', exact: true });
  const activity = drawer.getByRole('region', { name: '대화', exact: true });
  const remove = files.getByRole('button', { name: 'synthetic-sample-01.log 삭제' });
  await expect(remove).toBeEnabled();
  await expect(drawer.locator('[aria-busy="true"]')).toHaveCount(0);

  // The mock answers after 80 to 200 ms: keep its answers until the test lets them arrive, in the order they were asked for.
  await page.evaluate(() => {
    const real = window.setTimeout.bind(window);
    const state: Held = { held: [], release: () => { const now = state.held.splice(0); for (const answer of now) answer(); return now.length; } };
    Object.assign(window, { __answers: state });
    window.setTimeout = ((handler: () => void, delay?: number, ...rest: unknown[]) => {
      if (delay === undefined || delay < 80 || delay > 200) return real(handler, delay, ...rest);
      state.held.push(handler);
      return 0;
    }) as typeof window.setTimeout;
  });
  const answers = () => page.evaluate(() => (window as unknown as { __answers: Held }).__answers.held.length);

  await activity.getByRole('radio').nth(1).click();
  await expect.poll(answers).toBeGreaterThan(0);
  await remove.click();
  const dialog = page.getByRole('dialog', { name: '파일 삭제' });
  await dialog.getByRole('textbox', { name: /^사유/ }).fill('다른 항목');
  const list = await page.evaluateHandle(() => (window as unknown as { __answers: Held }).__answers.held.splice(0));
  const confirm = dialog.getByRole('button', { name: '삭제', exact: true });
  await confirm.press('Enter');
  await expect(confirm).toBeDisabled();
  const inDialog = () => dialog.evaluate(node => node.contains(document.activeElement));
  await expect.poll(inDialog).toBe(true);

  const text = await drawer.textContent();
  await list.evaluate(asked => { for (const answer of asked) answer(); });
  await expect.poll(() => drawer.textContent()).not.toBe(text);
  await expect(dialog).toBeVisible();
  expect(await inDialog()).toBe(true);
  await evidence(page, testInfo, 'dialog-focus-pending');

  await page.evaluate(() => (window as unknown as { __answers: Held }).__answers.release());
  await expect.poll(async () => { await page.evaluate(() => (window as unknown as { __answers: Held }).__answers.release()); return dialog.count(); }).toBe(0);
  await expect.poll(() => drawer.evaluate(node => node.contains(document.activeElement))).toBe(true);
});
