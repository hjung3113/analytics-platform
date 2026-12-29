import type { Page } from '@playwright/test';
import { expect, test } from '../tests/origin-guard';

// #5100: real scrolling of a dock inside a scrolling area, for panes and lines that no mock menu has.
type Size = { area: number; line: number; pane: number; standalone?: boolean };

const line = (page: Page) => page.locator('[data-dock-split][data-dock-scrolls]');
const tab = (page: Page, id: string) => page.locator(`[role="tab"][data-tab-panel-id="${id}"]`);

async function open(page: Page, { area, line: width, pane, standalone = false }: Size) {
  await page.goto(`/iframe.html?id=${encodeURIComponent('페이지·작업-영역-dockreveal--in-area')}&args=area:${area};line:${width};pane:${pane};standalone:${standalone}&viewMode=story`);
  // The first page of a run waits for Storybook to build it.
  await expect(line(page)).toBeVisible({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
}

/** The scroll offsets, and how much of the focused control the line and the area cut off at their sides. */
const read = (page: Page) => page.evaluate(() => {
  const own = document.activeElement!.getBoundingClientRect();
  const split = document.querySelector<HTMLElement>('[data-dock-split][data-dock-scrolls]')!;
  const area = document.querySelector<HTMLElement>('[data-sample-area]');
  const cut = (box: Element | null) => {
    if (!box) return 0;
    const { left } = box.getBoundingClientRect();
    return Math.round(Math.max(0, left - own.left, own.right - left - box.clientWidth));
  };
  const at = document.activeElement!;
  return { focus: at.getAttribute('aria-label') ?? at.textContent, tab: at.getAttribute('role') === 'tab', line: Math.round(split.scrollLeft), area: Math.round(area?.scrollLeft ?? 0), cut: [cut(split), cut(area)] };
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
  { name: '홀로 쓰는 도크, 넓은 칸', area: 0, line: 300, pane: 500, standalone: true },
];

for (const { name, ...size } of SIZES) {
  test(`${name}: Tab과 Shift+Tab으로 옮긴 포커스가 줄과 영역에서 모두 보인다`, async ({ page }, testInfo) => {
    await open(page, size);
    const steps: { step: string; tab: boolean; down: Awaited<ReturnType<typeof read>>; up: Awaited<ReturnType<typeof read>> }[] = [];
    const go = async (key: 'Tab' | 'Shift+Tab') => {
      const { down, up } = await press(page, key);
      steps.push({ step: `${steps.length + 1} ${key} → ${up.focus}`, tab: up.tab, down, up });
      return up.focus;
    };
    // Back from the tab of the next pane, with the line at its end: the last button of the wide pane is already in view.
    await tab(page, 'next').evaluate(element => { element.focus({ preventScroll: true }); });
    await setLine(page, 99_999);
    const start = await line(page).evaluate(element => Math.round(element.scrollLeft));
    expect(await go('Shift+Tab')).toBe('끝');
    expect.soft(steps[0]!.up, 'a control that shows moves nothing').toMatchObject({ line: start, area: 0 });
    // Through every stop to the tab of the wide pane, and forward again to the tab of the next one.
    for (let i = 0; i < 8 && !steps.at(-1)!.tab; i++) await go('Shift+Tab');
    expect(steps.map(({ up }) => up.focus)).toEqual(expect.arrayContaining(['중간', '처음', '넓은 칸']));
    await go('Tab');
    for (let i = 0; i < 8 && !steps.at(-1)!.tab; i++) await go('Tab');
    expect(steps.at(-1)!.up.focus).toBe('옆 칸');
    // Back again, from places where the button is out of sight.
    await setLine(page, 0);
    await setArea(page, 0);
    expect(await go('Shift+Tab')).toBe('끝');
    const table = steps.map(({ step, down, up }) => `${step} | 줄 ${down.line}→${up.line} | 영역 ${down.area}→${up.area} | 가림 ${down.cut.join(',')}→${up.cut.join(',')}`).join('\n');
    await testInfo.attach('steps', { body: table, contentType: 'text/plain' });
    if (process.env.DOCK_REVEAL_LOG) console.log(`## ${name}\n${table}`);
    for (const { step, tab: onTab, down, up } of steps) {
      expect.soft(up.cut, step).toEqual([0, 0]);
      // A control that shows as the key goes down stays where it is as the key comes up. A tab brings its pane; a dock on its own does that then.
      if (down.cut.every(cut => cut === 0) && !(size.standalone && onTab)) expect.soft(up, step).toEqual(down);
    }
  });
}
