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

const open = async (page: Page, story: string, content: string) => {
  await page.goto(`/iframe.html?id=${encodeURIComponent(`페이지·작업-영역-panelworkspace--${story}`)}&viewMode=story`);
  await expect(page.locator('[data-panel-workspace][data-workspace-mode="stack"]')).toBeVisible();
  await expect(page.locator(content)).toHaveCount(8);
  await page.evaluate(() => document.fonts.ready);
  await settledBox(body(page, 'r1'));
  await nextFrames(page);
};

test('only the panels near the screen compute, and the last one shows the newest input after one computation', async ({ page }, testInfo) => {
  await open(page, 'resting-panels', '[data-resting-panel]');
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
  await open(page, 'resting-panels', '[data-resting-panel]');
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

/** What the engine of a chart was last given, and whether the first bar is drawn up to its newest height. */
type Drawn = { input: string; full: boolean; inView: boolean };

test('a jump of the scroll offset never shows an older drawing of a chart, not for one frame', async ({ page }, testInfo) => {
  await open(page, 'resting-charts', '[data-resting-chart] canvas');
  const read = () => page.locator('[data-resting-port]').evaluate(async port => {
    type Engine = { getOption: () => { series: { name: string }[] }; convertToPixel: (finder: string, value: number[]) => number[] };
    const host = port.querySelector<HTMLElement & { chart?: Engine }>('[data-resting-chart="r8"]')!;
    const draw = () => {
      const chart = host.chart!;
      const canvas = host.querySelector('canvas')!;
      const scale = canvas.width / canvas.clientWidth;
      const [x = 0, y = 0] = chart.convertToPixel('grid', [0, 7]);
      const [, , , alpha = 0] = canvas.getContext('2d')!.getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1).data;
      const [view, box] = [port.getBoundingClientRect(), host.getBoundingClientRect()];
      return { input: chart.getOption().series[0]!.name, full: alpha > 0, inView: box.top < view.bottom && box.bottom > view.top };
    };
    const before = draw();
    port.scrollTop = port.scrollHeight;
    const frames: ReturnType<typeof draw>[] = [];
    // Longer than the update animation of a chart, so a later redraw would show too.
    for (let frame = 0; frame < 60; frame += 1) {
      await new Promise<void>(resolve => { requestAnimationFrame(() => { resolve(); }); });
      frames.push(draw());
    }
    return { before, frames };
  });
  await change(page, PRESSES);
  await nextFrames(page);
  const { before, frames } = await read();
  expect(before).toEqual({ input: '입력 0', full: false, inView: false } satisfies Drawn);
  const newest: Drawn = { input: `입력 ${PRESSES}`, full: true, inView: true };
  // The first callback runs before the frame that first shows the new offset is painted.
  expect(frames[0]).toEqual(newest);
  expect(frames.filter(frame => JSON.stringify(frame) !== JSON.stringify(newest))).toEqual([]);
  await evidence(page, testInfo, 'resting-chart-jump');
});

test('a page that is printed has the newest drawing of a chart far away', async ({ page }) => {
  await open(page, 'resting-charts', '[data-resting-chart] canvas');
  await change(page, PRESSES);
  await nextFrames(page);
  const drawn = await page.locator('[data-resting-chart="r8"]').evaluate(element => {
    const host = element as HTMLElement & { chart?: { getOption: () => { series: { name: string }[] }; convertToPixel: (finder: string, value: number[]) => number[] } };
    const draw = () => {
      const canvas = host.querySelector('canvas')!;
      const scale = canvas.width / canvas.clientWidth;
      const [x = 0, y = 0] = host.chart!.convertToPixel('grid', [0, 7]);
      return { input: host.chart!.getOption().series[0]!.name, full: canvas.getContext('2d')!.getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1).data[3]! > 0 };
    };
    const before = draw();
    // The browser takes the page right after this event.
    window.dispatchEvent(new Event('beforeprint'));
    return { before, printed: draw() };
  });
  expect(drawn).toEqual({ before: { input: '입력 0', full: false }, printed: { input: `입력 ${PRESSES}`, full: true } });
});

for (const how of ['a jump of the scroll offset', 'printing'] as const) {
  test(`bars that move between values are at their newest place at once after ${how}`, async ({ page }) => {
    await open(page, 'resting-charts', '[data-resting-chart] canvas');
    await change(page, PRESSES);
    await nextFrames(page);
    const seen = await page.locator('[data-resting-port]').evaluate(async (port, prints) => {
      const host = port.querySelector<HTMLElement>('[data-resting-chart="r7"]')!;
      const picture = () => host.querySelector('canvas')!.toDataURL();
      const frame = () => new Promise<void>(resolve => { requestAnimationFrame(() => { resolve(); }); });
      const before = picture();
      if (prints) window.dispatchEvent(new Event('beforeprint'));
      else {
        port.scrollTop = port.scrollHeight;
        await frame();
      }
      const first = picture();
      // Longer than the bars take to move.
      for (let count = 0; count < 90; count += 1) await frame();
      const settled = picture();
      return { changed: settled !== before, atOnce: first === settled };
    }, how === 'printing');
    expect(seen).toEqual({ changed: true, atOnce: true });
  });
}
