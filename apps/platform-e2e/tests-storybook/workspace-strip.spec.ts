import type { Page } from '@playwright/test';
import { expect, test } from '../tests/origin-guard';
import { evidence, settledBox } from '../tests/support';

// #4934: the unit tests cover when the strip shows, presses and focus; this checks what only a browser lays out.
// The pane story copies the two boxes of the shell's BoardPane: Storybook cannot mount the real board, and no shipped menu declares a strip.
const HEIGHT = 40;
const port = (page: Page) => page.locator('[data-strip-port]');
const strip = (page: Page) => page.getByRole('region', { name: '조회 구간' });
const tab = (page: Page, id: string) => page.locator(`[role="tab"][data-tab-panel-id="${id}"]`);
const scrollTo = async (page: Page, top: number) => {
  // Two frames: the observer reports after the layout of the first one.
  await port(page).evaluate((element, value) => new Promise<void>(resolve => {
    element.scrollTop = value;
    requestAnimationFrame(() => { requestAnimationFrame(() => { setTimeout(resolve, 0); }); });
  }), top);
};

/** Everything in px from the top of the scroll port, read in one layout. */
const read = (page: Page) => port(page).evaluate(element => {
  const origin = element.getBoundingClientRect().top;
  const box = (target: Element) => { const { top, bottom, height } = target.getBoundingClientRect(); return { top: top - origin, bottom: bottom - origin, height }; };
  const group = (id: string) => box(element.querySelector(`[role="tab"][data-tab-panel-id="${id}"]`)!.closest('[data-dock-group]')!);
  const shown = element.querySelector('[data-workspace-primary-strip]');
  return {
    scrollTop: element.scrollTop, cover: element.querySelector('[data-page-sticky-header]')?.getBoundingClientRect().height ?? 0,
    rows: ['util', 'alarms', 'cycle', 'output'].map(group), workspace: box(element.querySelector('[data-panel-workspace]')!), strip: shown && box(shown),
  };
});

/** Opens the story and returns the scroll offset at which the strip first covers the last of the primary panel. */
async function open(page: Page, story = 'primary-strip') {
  await page.goto(`/iframe.html?id=${encodeURIComponent(`페이지·작업-영역-panelworkspace--${story}`)}&viewMode=story`);
  await expect(page.locator('[data-panel-workspace][data-workspace-mode="stack"]')).toBeVisible();
  await expect(tab(page, 'output')).toBeAttached();
  await page.evaluate(() => document.fonts.ready);
  await settledBox(tab(page, 'util'));
  const start = await read(page);
  return Math.ceil(start.scrollTop + start.rows[0]!.bottom - start.cover - HEIGHT);
}

test('crossing the edge 1px at a time moves nothing, and the strip never covers the next head as it appears', async ({ page }, testInfo) => {
  const edge = await open(page);
  const heights = (await read(page)).rows.map(row => row.height);
  await evidence(page, testInfo, 'strip-before');
  const offsets = [-3, -2, -1, 0, 1, 2, 3].map(step => edge + step);
  for (const offset of [...offsets, ...[...offsets].reverse()]) {
    await scrollTo(page, offset);
    const now = await read(page);
    expect(now.scrollTop, `offset ${offset}`).toBe(offset);
    expect(now.rows.map(row => row.height), `rows at ${offset}`).toEqual(heights);
    expect(now.strip !== null, `strip at ${offset}`).toBe(offset >= edge);
    if (!now.strip) continue;
    expect(Math.abs(now.strip.top - now.cover)).toBeLessThanOrEqual(0.5);
    expect(now.strip.height).toBe(HEIGHT);
    if (offset === edge) {
      expect(now.rows[1]!.top).toBeGreaterThanOrEqual(now.strip.bottom);
      await evidence(page, testInfo, 'strip-appears');
    }
  }
});

test('keyboard focus on the tab of a lower row leaves it uncovered', async ({ page }, testInfo) => {
  await open(page);
  const start = await read(page);
  // The head of the third row is under the strip.
  await scrollTo(page, Math.round(start.scrollTop + start.rows[2]!.top - start.cover - 4));
  await expect(strip(page)).toBeVisible();
  await tab(page, 'output').evaluate(element => { element.focus({ preventScroll: true }); });
  for (let presses = 0; presses < 300 && !(await tab(page, 'cycle').evaluate(element => element === document.activeElement)); presses += 1) await page.keyboard.press('Shift+Tab');
  await expect(tab(page, 'cycle')).toBeFocused();
  const head = (await settledBox(tab(page, 'cycle')))!;
  const cover = (await settledBox(strip(page)))!;
  await evidence(page, testInfo, 'strip-keyboard-focus');
  expect(head.y).toBeGreaterThanOrEqual(cover.y + cover.height - 1);
});

test('the strip leaves with the workspace and never hangs below it', async ({ page }, testInfo) => {
  await open(page);
  const start = await read(page);
  const end = Math.round(start.scrollTop + start.workspace.bottom - start.cover);
  for (const left of [HEIGHT + 20, HEIGHT, HEIGHT / 2, 2, -2, -20]) {
    await scrollTo(page, end - left);
    const now = await read(page);
    expect(now.scrollTop).toBe(end - left);
    expect(now.strip !== null, `${left}px of the workspace left`).toBe(left > 0);
    if (now.strip) expect(now.strip.bottom, `${left}px of the workspace left`).toBeLessThanOrEqual(now.workspace.bottom + 0.5);
    if (left === HEIGHT / 2) await evidence(page, testInfo, 'strip-leaves');
  }
  // Focus inside the strip as the workspace ends: it goes to the tab of the primary, and the page stays where the reader put it.
  await scrollTo(page, end - 2);
  await strip(page).getByRole('button').evaluate(element => { element.focus({ preventScroll: true }); });
  await scrollTo(page, end + 2);
  await expect(tab(page, 'util')).toBeFocused();
  expect((await read(page)).scrollTop).toBe(end + 2);
});

test('focus moving into the strip leaves the page where it is', async ({ page }) => {
  const edge = await open(page);
  await scrollTo(page, edge + 5);
  const button = strip(page).getByRole('button');
  // Not a click: a press focuses without scrolling, keyboard and assistive technology do not.
  await button.evaluate(element => { element.focus(); });
  await expect(button).toBeFocused();
  await scrollTo(page, (await read(page)).scrollTop);
  expect((await read(page)).scrollTop).toBe(edge + 5);
  // Another workspace in the same container with a higher strip: both values are what `claimScrollPadding` writes then (unit test).
  await button.evaluate(element => { element.blur(); });
  await port(page).evaluate(element => { element.style.scrollPaddingTop = '248px'; element.style.setProperty('--workspace-scroll-padding', '248px'); });
  await button.evaluate(element => { element.focus(); });
  await scrollTo(page, (await read(page)).scrollTop);
  expect((await read(page)).scrollTop).toBe(edge + 5);
});

test('a press held past the end of the workspace does not keep the strip', async ({ page }) => {
  await open(page);
  const start = await read(page);
  const end = Math.round(start.scrollTop + start.workspace.bottom - start.cover);
  await scrollTo(page, end - HEIGHT - 20);
  await strip(page).getByRole('button').hover();
  await page.mouse.down();
  await expect(strip(page).getByRole('button')).toBeFocused();
  await page.mouse.wheel(0, HEIGHT + 40);
  await expect.poll(async () => (await read(page)).scrollTop).toBe(end + 20);
  // The button is still down.
  await expect(strip(page)).toHaveCount(0);
  await expect(tab(page, 'util')).toBeFocused();
  expect((await read(page)).scrollTop).toBe(end + 20);
  await page.mouse.up();
});

test('a second mouse button ends the hold of a press whose pointerdown the content cancels', async ({ page }) => {
  const edge = await open(page);
  await scrollTo(page, edge + 5);
  const button = strip(page).getByRole('button');
  // Without the mouse events a browser derives from the press.
  await button.evaluate(element => { element.addEventListener('pointerdown', event => { event.preventDefault(); }); });
  await button.hover();
  await page.mouse.down();
  await page.mouse.wheel(0, -100);
  await expect.poll(async () => (await read(page)).scrollTop).toBe(edge - 95);
  await scrollTo(page, edge - 95);
  await expect(strip(page)).toBeVisible();
  await page.mouse.down({ button: 'right' });
  await expect(strip(page)).toHaveCount(0);
  await page.mouse.up({ button: 'right' });
  await page.mouse.up();
});

test('in a board pane it sticks to the top of the pane body and moves neither box', async ({ page }, testInfo) => {
  const edge = await open(page, 'primary-strip-in-pane');
  const outer = () => page.locator('[data-strip-pane]').evaluate(element => [element.scrollTop, element.scrollLeft]);
  const room = () => port(page).evaluate(element => [element.scrollHeight, element.scrollLeft]);
  const start = await read(page);
  const before = await room();
  expect(start.cover).toBe(0);
  for (const step of [-2, -1, 0, 1, 2, 1, 0, -1, -2]) {
    await scrollTo(page, edge + step);
    const now = await read(page);
    expect(now.scrollTop, `offset ${step}`).toBe(edge + step);
    expect(await outer()).toEqual([0, 0]);
    expect(await room()).toEqual(before);
    expect(now.strip !== null, `strip at ${step}`).toBe(step >= 0);
    if (now.strip) expect(Math.abs(now.strip.top)).toBeLessThanOrEqual(0.5);
    if (now.strip && step === 0) {
      expect(now.rows[1]!.top).toBeGreaterThanOrEqual(now.strip.bottom);
      await evidence(page, testInfo, 'strip-pane-appears');
    }
  }
  const end = Math.round(start.scrollTop + start.workspace.bottom);
  for (const left of [HEIGHT / 2, 2, -2]) {
    await scrollTo(page, end - left);
    const now = await read(page);
    expect(now.scrollTop).toBe(end - left);
    expect(await outer()).toEqual([0, 0]);
    expect(now.strip !== null, `${left}px of the workspace left`).toBe(left > 0);
    if (now.strip) expect(now.strip.bottom).toBeLessThanOrEqual(now.workspace.bottom + 0.5);
  }
});

test('in a short board pane the shown strip never covers a bottom peek, and Pin docks the panel back', async ({ page }, testInfo) => {
  await open(page, 'primary-strip-short-pane');
  await page.getByRole('button', { name: '설비별 알람 동작', exact: true }).click();
  const collapseDown = page.getByRole('menuitem', { name: '아래로 접기', exact: true });
  await expect(collapseDown).toBeVisible();
  await collapseDown.click();
  const chip = page.locator('[data-workspace-edge-row="bottom"] [data-workspace-edge-panel="alarms"]');
  await expect(chip).toBeVisible();

  const edge = await port(page).evaluate(element => {
    const origin = element.getBoundingClientRect().top;
    const primary = element.querySelector('[role="tab"][data-tab-panel-id="util"]')!.closest('[data-dock-group]')!;
    return Math.ceil(element.scrollTop + primary.getBoundingClientRect().bottom - origin - 60);
  });
  await scrollTo(page, edge + 20);
  await expect(strip(page)).toBeVisible();

  await chip.click();
  const peek = page.locator('[data-dock-floating="alarms"]');
  await expect(peek).toBeVisible();
  const stripBox = (await settledBox(strip(page)))!;
  const peekBox = (await settledBox(peek))!;
  await evidence(page, testInfo, 'strip-short-pane-bottom-peek');
  expect(peekBox.y).toBeGreaterThanOrEqual(stripBox.y + stripBox.height - 0.5);

  await peek.getByRole('button', { name: '고정해서 펼치기', exact: true }).click();
  await expect(peek).toHaveCount(0);
  await expect(chip).toHaveCount(0);
  await expect(page.locator('[data-dock-group]:not([data-dock-floating]) [role="tab"][data-tab-panel-id="alarms"]')).toBeAttached();
});

test('at the least height of a board pane the strip stays out and a bottom peek keeps its header and some body', async ({ page }, testInfo) => {
  await open(page, 'primary-strip-short-pane');
  await page.locator('[data-strip-pane]').evaluate((element: HTMLElement) => { element.style.setProperty('--pane-height', '120px'); });
  await page.getByRole('button', { name: '설비별 알람 동작', exact: true }).click();
  await page.getByRole('menuitem', { name: '아래로 접기', exact: true }).click();
  const bottom = await port(page).evaluate(element => {
    const primary = element.querySelector('[role="tab"][data-tab-panel-id="util"]')!.closest('[data-dock-group]')!;
    return Math.ceil(element.scrollTop + primary.getBoundingClientRect().bottom - element.getBoundingClientRect().top);
  });
  await scrollTo(page, bottom + 20);
  await expect(strip(page)).toHaveCount(0);
  await page.locator('[data-workspace-edge-row="bottom"] [data-workspace-edge-panel="alarms"]').click();
  const peek = page.locator('[data-dock-floating="alarms"]');
  await expect(peek).toBeVisible();
  const [view, box] = [(await settledBox(port(page)))!, (await settledBox(peek))!];
  await evidence(page, testInfo, 'strip-least-pane-bottom-peek');
  expect(box.y).toBeGreaterThanOrEqual(view.y - 0.5);
  expect(box.height).toBeGreaterThanOrEqual(42 + 24);
  await peek.getByRole('button', { name: '고정해서 펼치기', exact: true }).click();
  await expect(peek).toHaveCount(0);
});
