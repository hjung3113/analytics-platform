import { expect, test } from './origin-guard';
import { evidence, switchScope } from './support';

/** The conditions line of an apply page leaves with its workspace; focus on a chip or in the `+n` list goes to the query bar (#4819, docs §26). */
for (const from of ['chip', 'list'] as const) {
  test(`조건 줄이 사라지면 ${from === 'chip' ? '조건 칩' : '열린 나머지 조건 목록'}의 초점을 조회 조건 버튼이 받는다`, async ({ page }, testInfo) => {
    await page.goto('/mars/cycle-time?v=1&scopeId=MEM&roomNames=PHOTO');
    await page.getByRole('button', { name: '적용', exact: true }).first().click();
    const lane = page.locator('[data-context-chip-lane]');
    await expect(lane).toBeVisible();
    if (from === 'chip') {
      const chip = lane.locator('[data-context-chip]').first();
      await chip.focus();
      await expect(chip).toBeFocused();
    } else {
      await lane.getByRole('button', { name: /^\+\d+$/ }).press('Enter');
      await expect(page.getByRole('dialog', { name: '나머지 조건' })).toBeFocused();
    }
    await page.goBack();
    await expect(lane).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^조회 조건 (펼치기|접기)$/ })).toBeFocused();
    await evidence(page, testInfo, `conditions-line-focus-${from}`);
  });
}

/** A live page draws a new line for each Scope, so going back over a Scope change replaces the line that holds the focus. */
test('뒤로 가기로 조건 줄이 다른 Scope의 줄로 바뀌면 조건 칩의 초점을 새 줄의 조회 조건 버튼이 받는다', async ({ page }, testInfo) => {
  await page.goto('/mars/equipment-master?v=1&scopeId=MEM&roomNames=PHOTO');
  const chips = page.locator('[data-live-context-line] [data-context-chip]');
  await expect(chips.first()).toBeVisible();
  await switchScope(page, 'FDRY');
  await expect(chips.first()).toBeVisible();
  await chips.first().focus();
  await expect(chips.first()).toBeFocused();
  await page.goBack();
  await expect.poll(() => new URL(page.url()).searchParams.get('scopeId')).toBe('MEM');
  await expect(page.locator('[data-live-context-line]').getByRole('button', { name: '조회 조건 펼치기' })).toBeFocused();
  await evidence(page, testInfo, 'conditions-line-focus-live');
});
