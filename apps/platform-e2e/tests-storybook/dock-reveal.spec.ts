import type { Page } from '@playwright/test';
import { expect, test } from '../tests/origin-guard';

// #5100: real scrolling of a dock inside a scrolling area, for panes and lines that no mock menu has.
type Size = { area: number; line: number; pane: number; boxes?: number; standalone?: boolean; tall?: boolean };

const line = (page: Page) => page.locator('[data-dock-split][data-dock-scrolls]');
const tab = (page: Page, id: string) => page.locator(`[role="tab"][data-tab-panel-id="${id}"]`);

async function open(page: Page, { area, line: width, pane, boxes = 0, standalone = false, tall = false }: Size) {
  await page.goto(`/iframe.html?id=${encodeURIComponent('페이지·작업-영역-dockreveal--in-area')}&args=area:${area};line:${width};pane:${pane};boxes:${boxes};standalone:!${standalone};tall:!${tall}&viewMode=story`);
  // The first page of a run waits for Storybook to build it.
  await expect(line(page)).toBeVisible({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
}

/** The offsets of what scrolls, and how much of the focused control and of the dock cannot be seen for the boxes around it. */
const read = (page: Page) => page.evaluate(async () => {
  const at = document.activeElement!;
  const split = document.querySelector<HTMLElement>('[data-dock-split][data-dock-scrolls]')!;
  const area = document.querySelector<HTMLElement>('[data-sample-area]');
  // Every box that is scrolled, the dock's own and the panel's, sideways and down.
  const boxes: string[] = [];
  for (let box = at.parentElement; box; box = box.parentElement) if (box !== split && box !== area && (box.scrollLeft || box.scrollTop)) boxes.push(`${Math.round(box.scrollLeft)},${Math.round(box.scrollTop)}`);
  // The browser answers what shows, for every way a box can clip.
  const seen = await new Promise<IntersectionObserverEntry>(done => {
    const observer = new IntersectionObserver(([entry]) => { observer.disconnect(); done(entry!); });
    observer.observe(at);
  });
  return {
    focus: at.getAttribute('aria-label') ?? at.textContent, part: at.getAttribute('role') === 'tab' ? 'tab' : at.closest('.dv-tabs-and-actions-container') ? 'head' : 'content',
    // The dock's own frames clip and must stay: the layout, its groups and the boxes that hold the panels.
    frames: Array.from(document.querySelectorAll('[data-dock-layout], [data-dock-group], .dv-render-overlay')).filter(frame => frame.scrollLeft || frame.scrollTop).length,
    boxes, line: Math.round(split.scrollLeft), area: Math.round(area?.scrollLeft ?? 0),
    // Offsets are whole pixels, widths are not.
    width: Math.round(seen.boundingClientRect.width), shows: seen.intersectionRect.width > 0 && seen.intersectionRect.height > 0,
    hidden: Math.floor(seen.boundingClientRect.width - seen.intersectionRect.width), low: Math.floor(seen.boundingClientRect.height - seen.intersectionRect.height),
  };
});

const setLine = (page: Page, left: number) => line(page).evaluate((element, to) => { element.scrollLeft = to; }, left);
const setArea = (page: Page, left: number) => page.evaluate(to => { const area = document.querySelector('[data-sample-area]'); if (area) area.scrollLeft = to; }, left);

/** Reads after the key went down and again after it came up. */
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
  { name: '세로로 긴 칸', area: 760, line: 340, pane: 500, tall: true },
  { name: '홀로 쓰는 도크, 넓은 칸', area: 0, line: 300, pane: 500, standalone: true },
];

for (const { name, ...size } of SIZES) {
  test(`${name}: Tab과 Shift+Tab으로 옮긴 포커스가 줄과 영역에서 보인다`, async ({ page }, testInfo) => {
    await open(page, size);
    const steps: { step: string; down: Awaited<ReturnType<typeof read>>; up: Awaited<ReturnType<typeof read>> }[] = [];
    const go = async (key: 'Tab' | 'Shift+Tab') => {
      const { down, up } = await press(page, key);
      steps.push({ step: `${steps.length + 1} ${key} → ${up.focus}`, down, up });
      return up.focus;
    };
    // Back from the tab of the next pane, with the line at its end: the last button of the wide pane is already in view.
    await tab(page, 'next').evaluate(element => { element.focus({ preventScroll: true }); });
    await setLine(page, 99_999);
    expect(await go('Shift+Tab')).toBe('끝');
    // Through every stop to the tab of the wide pane, and forward again to the tab of the next one.
    for (let i = 0; i < 8 && steps.at(-1)!.up.part !== 'tab'; i++) await go('Shift+Tab');
    expect(steps.map(({ up }) => up.focus)).toEqual(expect.arrayContaining(['중간', '처음', '넓은 칸']));
    expect(steps.map(({ up }) => up.part)).toContain('head');
    await go('Tab');
    for (let i = 0; i < 8 && steps.at(-1)!.up.part !== 'tab'; i++) await go('Tab');
    expect(steps.at(-1)!.up.focus).toBe('옆 칸');
    // Back again, from places where the button is out of sight.
    await setLine(page, 0);
    await setArea(page, 0);
    expect(await go('Shift+Tab')).toBe('끝');
    const table = steps.map(({ step, down, up }) => `${step} | 상자 ${down.boxes.join(' ')}→${up.boxes.join(' ')} | 줄 ${down.line}→${up.line} | 영역 ${down.area}→${up.area} | 가림 ${down.hidden}→${up.hidden}/${up.width} | 세로 ${down.low}→${up.low}`).join('\n');
    await testInfo.attach('steps', { body: table, contentType: 'text/plain' });
    if (process.env.DOCK_REVEAL_LOG) console.log(`## ${name}\n${table}`);
    for (const [i, { step, down, up }] of steps.entries()) {
      // The dock takes the steps between a tab, the head and the content of a pane, and shows all of the control. Inside one part the browser takes them,
      // and leaves a control alone that shows a little. The first step and the last start on a tab.
      const byDock = down.part === 'tab' || down.part !== (steps[i - 1]?.up.part ?? 'tab');
      expect.soft(byDock ? [down.hidden, down.low] : down.shows, step).toEqual(byDock ? [0, 0] : true);
      expect.soft(up, `${step}, as the key comes up`).toEqual(down);
      expect.soft(down.frames, `${step}, frames that moved`).toBe(0);
    }
  });
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
/** Scrolls the closest box that scrolls sideways until 2px of the control show at its right end. */
const showEdge = (page: Page, name: string) => button(page, name).evaluate(element => {
  let box = element.parentElement!;
  while (!(box.scrollWidth > box.clientWidth && ['auto', 'scroll'].includes(getComputedStyle(box).overflowX))) box = box.parentElement!;
  box.scrollLeft += element.getBoundingClientRect().left - box.getBoundingClientRect().right + 2;
});

test('칸 안 상자의 끝에 2px만 걸친 단추로 도크가 옮긴 포커스가 모두 보인다', async ({ page }) => {
  await open(page, { area: 760, line: 340, pane: 260, boxes: 1 });
  await showEdge(page, '끝');
  await tab(page, 'next').evaluate(element => { element.focus({ preventScroll: true }); });
  const back = await press(page, 'Shift+Tab');
  expect(back.down).toMatchObject({ focus: '끝', hidden: 0, low: 0 });
  expect(back.up).toEqual(back.down);
});

test('칸 안에서 브라우저가 옮긴 포커스는 줄이나 상자의 끝에 걸쳐 있어도 완전히 가려지지 않는다', async ({ page }) => {
  for (const size of [{ area: 760, line: 340, pane: 1320 }, { area: 760, line: 340, pane: 260, boxes: 1 }]) {
    await open(page, size);
    await button(page, '처음').evaluate(element => { element.focus({ preventScroll: true }); });
    await showEdge(page, '중간');
    const { down, up } = await press(page, 'Tab');
    expect(down).toMatchObject({ focus: '중간', shows: true });
    expect(up).toEqual(down);
  }
});

test('줄에 꼭 맞는 칸의 끝 단추로 가도 칸 전체가 보인다', async ({ page }) => {
  await open(page, { area: 760, line: 340, pane: 340 });
  await tab(page, 'next').evaluate(element => { element.focus({ preventScroll: true }); });
  await setLine(page, 99_999);
  const { down, up } = await press(page, 'Shift+Tab');
  expect(down).toMatchObject({ focus: '끝', hidden: 0 });
  expect(up).toEqual(down);
  const cut = await tab(page, 'wide').evaluate(element => {
    const pane = element.closest('[data-dock-group]')!.getBoundingClientRect();
    const view = element.closest('[data-dock-scrolls]')!.getBoundingClientRect();
    return Math.max(view.left - pane.left, pane.right - view.right);
  });
  expect(cut).toBeLessThanOrEqual(1);
});

test('머리의 단추가 칸보다 바깥에 있어도 포커스가 칸의 틀을 스크롤하지 않는다', async ({ page }) => {
  await open(page, { area: 760, line: 340, pane: 260 });
  // A host's slot can ask for more than the pane has.
  await page.addStyleTag({ content: '[data-dock-group] .dv-right-actions-container { min-width: 600px; justify-content: flex-end; }' });
  await button(page, '처음').evaluate(element => { element.focus({ preventScroll: true }); });
  for (const key of ['Shift+Tab', 'Shift+Tab', 'Tab', 'Tab'] as const) {
    const { down, up } = await press(page, key);
    expect([down.frames, up.frames]).toEqual([0, 0]);
  }
});
