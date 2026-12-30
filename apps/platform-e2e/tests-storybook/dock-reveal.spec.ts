import type { Page } from '@playwright/test';
import { expect, test } from '../tests/origin-guard';

// #5100: real scrolling of a dock inside a scrolling area, for panes and lines that no mock menu has.
type Size = { area: number; line: number; pane: number; boxes?: number; standalone?: boolean };

const line = (page: Page) => page.locator('[data-dock-split][data-dock-scrolls]');
const tab = (page: Page, id: string) => page.locator(`[role="tab"][data-tab-panel-id="${id}"]`);

async function open(page: Page, { area, line: width, pane, boxes = 0, standalone = false }: Size) {
  await page.goto(`/iframe.html?id=${encodeURIComponent('페이지·작업-영역-dockreveal--in-area')}&args=area:${area};line:${width};pane:${pane};boxes:${boxes};standalone:!${standalone}&viewMode=story`);
  // The first page of a run waits for Storybook to build it.
  await expect(line(page)).toBeVisible({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
}

/** The offsets of what scrolls, and how much of the focused control and of the dock cannot be seen for the boxes around it. */
const read = (page: Page) => page.evaluate(() => {
  const at = document.activeElement!;
  const split = document.querySelector<HTMLElement>('[data-dock-split][data-dock-scrolls]')!;
  const area = document.querySelector<HTMLElement>('[data-sample-area]');
  const own = at.getBoundingClientRect();
  let { left, right } = own;
  const inside: number[] = [];
  for (let box = at.parentElement; box; box = box.parentElement) {
    if (getComputedStyle(box).overflowX === 'visible') continue;
    const start = box.getBoundingClientRect().left + box.clientLeft;
    [left, right] = [Math.max(left, start), Math.min(right, start + box.clientWidth)];
    if (split.contains(box) && box !== split && box.scrollWidth > box.clientWidth) inside.push(Math.round(box.scrollLeft));
  }
  return {
    focus: at.getAttribute('aria-label') ?? at.textContent, tab: at.getAttribute('role') === 'tab',
    boxes: inside, line: Math.round(split.scrollLeft), area: Math.round(area?.scrollLeft ?? 0),
    // Offsets are whole pixels, widths are not.
    hidden: Math.max(0, Math.floor(own.width - Math.max(0, right - left))),
  };
});

const setLine = (page: Page, left: number) => line(page).evaluate((element, to) => { element.scrollLeft = to; }, left);
const setArea = (page: Page, left: number) => page.evaluate(to => { const area = document.querySelector('[data-sample-area]'); if (area) area.scrollLeft = to; }, left);

/** Reads after the key went down and again after it came up: both must leave the focus where it shows. */
async function press(page: Page, key: 'Tab' | 'Shift+Tab') {
  if (key === 'Shift+Tab') await page.keyboard.down('Shift');
  await page.keyboard.down('Tab');
  await page.evaluate(() => new Promise(done => { requestAnimationFrame(() => { requestAnimationFrame(done); }); }));
  const down = await read(page);
  await page.keyboard.up('Tab');
  if (key === 'Shift+Tab') await page.keyboard.up('Shift');
  await page.evaluate(() => new Promise(done => { requestAnimationFrame(() => { requestAnimationFrame(done); }); }));
  return { down, up: await read(page) };
}

const SIZES: (Size & { name: string })[] = [
  { name: '줄보다 좁은 칸', area: 760, line: 340, pane: 260 },
  { name: '줄과 같은 칸', area: 760, line: 340, pane: 340 },
  { name: '줄보다 넓은 칸', area: 760, line: 340, pane: 500 },
  { name: '줄보다 훨씬 넓은 칸', area: 760, line: 340, pane: 1320 },
  { name: '영역보다 넓은 줄, 좁은 칸', area: 760, line: 900, pane: 800 },
  { name: '영역보다 넓은 줄, 같은 칸', area: 760, line: 900, pane: 900 },
  { name: '영역보다 넓은 줄, 넓은 칸', area: 760, line: 900, pane: 1320 },
  { name: '줄보다 좁은 칸, 상자 한 겹', area: 760, line: 340, pane: 260, boxes: 1 },
  { name: '줄보다 넓은 칸, 상자 한 겹', area: 760, line: 340, pane: 1320, boxes: 1 },
  { name: '줄보다 넓은 칸, 상자 두 겹', area: 760, line: 340, pane: 1320, boxes: 2 },
  { name: '영역보다 넓은 줄, 상자 두 겹', area: 760, line: 900, pane: 1320, boxes: 2 },
  { name: '홀로 쓰는 도크, 상자 한 겹', area: 0, line: 300, pane: 500, boxes: 1, standalone: true },
  { name: '홀로 쓰는 도크, 넓은 칸', area: 0, line: 300, pane: 500, standalone: true },
];

for (const { name, ...size } of SIZES) {
  test(`${name}: Tab과 Shift+Tab으로 옮긴 포커스가 줄과 영역에서 모두 보인다`, async ({ page }, testInfo) => {
    await open(page, size);
    const steps: { step: string; dock: boolean; down: Awaited<ReturnType<typeof read>>; up: Awaited<ReturnType<typeof read>> }[] = [];
    const go = async (key: 'Tab' | 'Shift+Tab') => {
      // Between two buttons of a pane the step is the browser's, all others are the dock's.
      const button = () => page.evaluate(() => ['처음', '중간', '끝'].includes(document.activeElement!.textContent));
      const before = await button();
      const { down, up } = await press(page, key);
      steps.push({ step: `${steps.length + 1} ${key} → ${up.focus}`, dock: !(before && await button()), down, up });
      return up.focus;
    };
    // Back from the tab of the next pane, with the line at its end: the last button of the wide pane is already in view.
    await tab(page, 'next').evaluate(element => { element.focus({ preventScroll: true }); });
    await setLine(page, 99_999);
    const start = await line(page).evaluate(element => Math.round(element.scrollLeft));
    expect(await go('Shift+Tab')).toBe('끝');
    if (!size.boxes) expect.soft(steps[0]!.up, 'a control that shows moves nothing').toMatchObject({ line: start, area: 0 });
    // Through every stop to the tab of the wide pane, and forward again to the tab of the next one.
    for (let i = 0; i < 8 && !steps.at(-1)!.up.tab; i++) await go('Shift+Tab');
    expect(steps.map(({ up }) => up.focus)).toEqual(expect.arrayContaining(['중간', '처음', '넓은 칸']));
    await go('Tab');
    for (let i = 0; i < 8 && !steps.at(-1)!.up.tab; i++) await go('Tab');
    expect(steps.at(-1)!.up.focus).toBe('옆 칸');
    // Back again, from places where the button is out of sight.
    await setLine(page, 0);
    await setArea(page, 0);
    expect(await go('Shift+Tab')).toBe('끝');
    const table = steps.map(({ step, down, up }) => `${step} | 상자 ${down.boxes.join(',')}→${up.boxes.join(',')} | 줄 ${down.line}→${up.line} | 영역 ${down.area}→${up.area} | 가림 ${down.hidden}→${up.hidden}`).join('\n');
    await testInfo.attach('steps', { body: table, contentType: 'text/plain' });
    if (process.env.DOCK_REVEAL_LOG) console.log(`## ${name}\n${table}`);
    for (const { step, dock, down, up } of steps) {
      expect.soft(up.hidden, step).toBe(0);
      // Where the dock moves the focus inside an area, it shows at once and the key coming up moves nothing. A dock on its own shows it as the
      // key comes up, and so does the dock for a control that the browser's own step left partly out.
      if (dock && !size.standalone) expect.soft(down.hidden, `${step}, as the key goes down`).toBe(0);
      if (down.hidden === 0 && !(size.standalone && up.tab)) expect.soft(up, step).toEqual(down);
    }
  });
}
