import type { Page } from '@playwright/test';
import { expect, test } from '../tests/origin-guard';
import { evidence, nextFrames, settledBox } from '../tests/support';

// #4934: the unit tests cover every state with a stand-in observer; this checks real geometry, and that a panel keeps what a person left in it.
const PRESSES = 12;
const panel = (page: Page, id: string) => page.locator(`[data-resting-panel="${id}"]`);
const body = (page: Page, id: string) => page.locator(`[data-dock-panel="${id}"]`);
const state = (page: Page) => page.locator('[data-resting-port]').evaluate(port => {
  const view = port.getBoundingClientRect();
  return [...port.querySelectorAll<HTMLElement>('[data-resting-panel]')].map(element => {
    const box = element.closest('[data-dock-panel]')!.getBoundingClientRect();
    return { id: element.dataset.restingPanel!, input: Number(element.dataset.input), computed: Number(element.dataset.computed),
      /** px between the panel and the visible area, 0 when some of it shows, in parts of the visible height. */
      away: Math.max(0, view.top - box.bottom, box.top - view.bottom) / view.height };
  });
});
const byId = async (page: Page) => new Map((await state(page)).map(each => [each.id, each]));
const change = async (page: Page, times: number) => {
  for (let press = 0; press < times; press += 1) await page.getByRole('button', { name: '입력 바꾸기' }).click();
};

test.beforeEach(async ({ page }) => {
  await page.goto(`/iframe.html?id=${encodeURIComponent('페이지·작업-영역-panelworkspace--resting-panels')}&viewMode=story`);
  await expect(page.locator('[data-panel-workspace][data-workspace-mode="stack"]')).toBeVisible();
  await expect(page.locator('[data-resting-panel]')).toHaveCount(8);
  await page.evaluate(() => document.fonts.ready);
  await settledBox(body(page, 'r1'));
  await nextFrames(page);
});

test('only the panels near the screen compute, and the last one shows the newest input after one computation', async ({ page }, testInfo) => {
  const before = await byId(page);
  await change(page, PRESSES);
  await expect(panel(page, 'r1')).toHaveAttribute('data-input', String(PRESSES));
  await nextFrames(page);
  const after = await byId(page);
  expect([...after.values()].filter(each => each.away > 0.26).length).toBeGreaterThan(3);
  for (const [id, each] of after) {
    // A panel right at the quarter may be on either side of it.
    if (each.away > 0.24 && each.away < 0.26) continue;
    const awake = each.away <= 0.24;
    expect(each.computed - before.get(id)!.computed, id).toBe(awake ? PRESSES : 0);
    expect(each.input, id).toBe(awake ? PRESSES : 0);
  }
  await evidence(page, testInfo, 'resting-before-scroll');
  await body(page, 'r8').evaluate(element => { element.scrollIntoView({ block: 'end' }); });
  await expect(panel(page, 'r8')).toHaveAttribute('data-input', String(PRESSES));
  await nextFrames(page);
  expect((await byId(page)).get('r8')!.computed - before.get('r8')!.computed).toBe(1);
  await evidence(page, testInfo, 'resting-last-panel');
});

test('typed text and the inner scroll of a panel survive the trip', async ({ page }, testInfo) => {
  const memo = page.getByRole('textbox', { name: '메모 r1' });
  await memo.fill('확인 필요');
  await body(page, 'r1').evaluate(element => { element.scrollTop = 120; });
  expect(await body(page, 'r1').evaluate(element => element.scrollTop)).toBe(120);
  // Focus would keep the panel awake.
  await page.getByRole('button', { name: '입력 바꾸기' }).focus();
  await body(page, 'r8').evaluate(element => { element.scrollIntoView({ block: 'end' }); });
  await expect.poll(async () => (await byId(page)).get('r1')!.away).toBeGreaterThan(0.26);
  await nextFrames(page);
  const held = await panel(page, 'r1').getAttribute('data-input');
  await change(page, 3);
  await expect(panel(page, 'r8')).toHaveAttribute('data-input', '3');
  await expect(panel(page, 'r1')).toHaveAttribute('data-input', held!);
  await page.locator('[data-resting-port]').evaluate(element => { element.scrollTop = 0; });
  await expect(panel(page, 'r1')).toHaveAttribute('data-input', '3');
  await expect(memo).toHaveValue('확인 필요');
  expect(await body(page, 'r1').evaluate(element => element.scrollTop)).toBe(120);
  await evidence(page, testInfo, 'resting-return');
});
