import type { Page } from '@playwright/test';
import { expect, test } from '../tests/origin-guard';
import { evidence, settledBox } from '../tests/support';

// #4934: no shipped menu enables the right and bottom edges. The unit tests cover state, menus and focus; this checks what only a browser lays out.
const port = (page: Page) => page.locator('[data-edges-port]');
const chip = (page: Page, id: string) => page.locator(`[data-workspace-edge-panel="${id}"]`);
const chipRow = (page: Page) => page.locator('[data-workspace-edge-row="bottom"]');
const primary = (page: Page) => page.locator('[data-dock-panel="util"]');
const scrollTop = (page: Page) => port(page).evaluate(element => element.scrollTop);

async function open(page: Page) {
  await page.goto(`/iframe.html?id=${encodeURIComponent('페이지·작업-영역-panelworkspace--four-edges')}&viewMode=story`);
  await expect(page.locator('[data-panel-workspace][data-workspace-mode="stack"]')).toBeVisible();
  await expect(page.locator('[data-dock-row-separator]')).toHaveCount(2);
  await page.evaluate(() => document.fonts.ready);
}

async function fit(page: Page) {
  await page.getByRole('button', { name: '높이 방식' }).click();
  await page.getByRole('menuitemradio', { name: '화면 맞춤' }).click();
  await expect(page.locator('[data-panel-workspace][data-workspace-mode="fit"]')).toBeVisible();
}

async function collapse(page: Page, title: string, item: string) {
  await page.getByRole('button', { name: `${title} 동작`, exact: true }).click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

test('the primary panel takes the room that right and bottom collapses free', async ({ page }, testInfo) => {
  await open(page);
  await fit(page);
  await evidence(page, testInfo, 'edges-fit-start');
  const start = (await settledBox(primary(page)))!;

  await collapse(page, '설비별 알람', '오른쪽으로 접기');
  await expect(chip(page, 'alarms')).toBeFocused();
  const right = (await settledBox(primary(page)))!;
  await evidence(page, testInfo, 'edges-fit-collapsed-right');
  expect(right.width).toBeGreaterThan(start.width + 50);
  const rail = (await settledBox(page.locator('[data-workspace-edge="right"]')))!;
  expect(rail.width).toBeCloseTo(36, 0);
  expect(rail.x).toBeGreaterThanOrEqual(right.x + right.width - 1);

  await collapse(page, '공정별 사이클타임', '아래로 접기');
  await expect(chip(page, 'cycle')).toBeFocused();
  const both = (await settledBox(primary(page)))!;
  await evidence(page, testInfo, 'edges-fit-collapsed-bottom');
  expect(both.height).toBeGreaterThan(right.height + 50);
  const row = (await settledBox(chipRow(page)))!;
  expect(both.y + both.height).toBeLessThanOrEqual(row.y + 1);

  await chip(page, 'alarms').click();
  const peek = page.locator('[data-dock-floating="alarms"]');
  await expect(peek).toBeVisible();
  const box = (await settledBox(peek))!;
  await evidence(page, testInfo, 'edges-fit-peek-right');
  expect(Math.abs(box.x + box.width - rail.x)).toBeLessThanOrEqual(12);
});

test('collapsing down in Stack leaves the page where it is, and the peek stays above the chips while it scrolls', async ({ page }, testInfo) => {
  await open(page);
  await port(page).evaluate(element => { element.scrollTop = 30; });
  await page.getByRole('button', { name: '설비별 알람 동작', exact: true }).click();
  const item = page.getByRole('menuitem', { name: '아래로 접기', exact: true });
  await expect(item).toBeVisible();
  const before = await scrollTop(page);
  expect(before).toBeGreaterThan(0);
  await item.click();
  await expect(chip(page, 'alarms')).toBeFocused();
  await expect(chip(page, 'alarms')).toBeInViewport({ ratio: 1 });
  await evidence(page, testInfo, 'edges-stack-collapsed-bottom');
  expect(await scrollTop(page)).toBe(before);

  const view = (await settledBox(port(page)))!;
  const row = (await settledBox(chipRow(page)))!;
  expect(Math.abs(row.y + row.height - (view.y + view.height))).toBeLessThanOrEqual(1);

  await chip(page, 'alarms').click();
  const peek = page.locator('[data-dock-floating="alarms"]');
  await expect(peek).toBeVisible();
  const above = async () => {
    const [box, chips] = [(await settledBox(peek))!, (await settledBox(chipRow(page)))!];
    return chips.y - (box.y + box.height);
  };
  const gap = await above();
  await evidence(page, testInfo, 'edges-stack-peek-bottom');
  expect(gap).toBeGreaterThanOrEqual(-1);
  expect(gap).toBeLessThanOrEqual(12);
  const [box, trigger] = [(await settledBox(peek))!, (await settledBox(chip(page, 'alarms')))!];
  expect(Math.abs(box.x - trigger.x)).toBeLessThanOrEqual(8);
  await port(page).evaluate(element => { element.scrollTop += 60; });
  await expect.poll(() => scrollTop(page)).toBe(before + 60);
  const scrolled = await above();
  await evidence(page, testInfo, 'edges-stack-peek-bottom-scrolled');
  expect(Math.abs(scrolled - gap)).toBeLessThanOrEqual(1);
});

test('in Fit the bottom peek and its chips scroll together', async ({ page }, testInfo) => {
  await open(page);
  await fit(page);
  // A fitted workspace that is taller than what the page shows of it.
  await page.locator('[data-panel-workspace]').evaluate(element => { element.style.flex = 'none'; element.style.height = '800px'; });
  await collapse(page, '설비별 알람', '아래로 접기');
  await expect(chip(page, 'alarms')).toBeFocused();
  await chip(page, 'alarms').click();
  const peek = page.locator('[data-dock-floating="alarms"]');
  await expect(peek).toBeVisible();
  const at = async (offset: number, name: string) => {
    await port(page).evaluate((element, top) => { element.scrollTop = top; }, offset);
    await expect.poll(() => scrollTop(page)).toBe(offset);
    const [box, chips] = [(await settledBox(peek))!, (await settledBox(chipRow(page)))!];
    await evidence(page, testInfo, name);
    return { gap: chips.y - (box.y + box.height), chips: chips.y };
  };
  const first = await at(200, 'edges-fit-peek-bottom');
  const second = await at(140, 'edges-fit-peek-bottom-scrolled');
  expect(first.gap).toBeGreaterThanOrEqual(-1);
  expect(first.gap).toBeLessThanOrEqual(12);
  expect(Math.abs(second.gap - first.gap)).toBeLessThanOrEqual(1);
  expect(Math.abs(second.chips - first.chips - 60)).toBeLessThanOrEqual(1);
});

test('the new-row band shows above the bottom chips', async ({ page }, testInfo) => {
  await open(page);
  await collapse(page, '설비별 알람', '아래로 접기');
  await expect(chip(page, 'alarms')).toBeFocused();
  const tab = page.getByRole('tab', { name: '공정별 사이클타임' });
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  try {
    await tab.dispatchEvent('dragstart', { dataTransfer: transfer });
    const band = page.locator('[data-dock-drop-below]');
    await expect(band).toBeVisible();
    const [box, row] = [(await settledBox(band))!, (await settledBox(chipRow(page)))!];
    await evidence(page, testInfo, 'edges-stack-drop-band');
    expect(box.y + box.height).toBeLessThanOrEqual(row.y + 1);
  } finally {
    await tab.dispatchEvent('dragend', { dataTransfer: transfer });
    await transfer.dispose();
  }
});

// The accent lies on the side of the dock.
for (const [item, name, accent] of [['왼쪽으로 접기', 'left', '-2px 0px'], ['위로 접기', 'top', '0px -2px'], ['오른쪽으로 접기', 'right', '2px 0px'], ['아래로 접기', 'bottom', '0px 2px']] as const) {
  test(`on the ${name} edge the focus outline stays inside the chip and an open peek shows on it under the pointer`, async ({ page }, testInfo) => {
    const look = (id: string) => chip(page, id).evaluate(element => {
      const style = getComputedStyle(element);
      return { outline: style.outlineStyle, width: parseFloat(style.outlineWidth), offset: parseFloat(style.outlineOffset), background: style.backgroundColor, shadow: style.boxShadow };
    });
    await open(page);
    await collapse(page, '설비별 알람', item);
    await expect(chip(page, 'alarms')).toBeFocused();
    // The keyboard is what shows the outline.
    await page.keyboard.press('Home');
    await evidence(page, testInfo, `edges-focus-${name}`);
    const focused = await look('alarms');
    expect(focused.outline).toBe('solid');
    expect(focused.width).toBe(2);
    expect(focused.width + focused.offset).toBeLessThanOrEqual(0);

    await chip(page, 'alarms').hover();
    const hovered = await look('alarms');
    await chip(page, 'alarms').click();
    await expect(page.locator('[data-dock-floating="alarms"]')).toBeVisible();
    await expect(chip(page, 'alarms')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => (await look('alarms')).background).toBe(await page.evaluate(() => {
      const probe = document.createElement('i');
      probe.className = 'bg-surface-row-selected';
      document.body.append(probe);
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    }));
    const opened = await look('alarms');
    await evidence(page, testInfo, `edges-open-hovered-${name}`);
    expect(opened.background, name).not.toBe(hovered.background);
    expect(opened.shadow).toContain(`) ${accent} 0px 0px inset`);
    await page.keyboard.press('Escape');
  });
}

for (const [item, name] of [['위로 접기', 'top'], ['아래로 접기', 'bottom']] as const) {
  test(`larger text keeps the ${name} chip and its focus outline inside the 36px row`, async ({ page }, testInfo) => {
    await open(page);
    await collapse(page, '설비별 알람', item);
    await expect(chip(page, 'alarms')).toBeFocused();
    for (const size of ['16px', '20px']) {
      await page.evaluate(value => { document.documentElement.style.fontSize = value; }, size);
      const row = (await settledBox(page.locator(`[data-workspace-edge="${name}"]`)))!;
      const box = (await settledBox(chip(page, 'alarms')))!;
      await evidence(page, testInfo, `edges-text-${size}-${name}`);
      expect(row.height).toBe(36);
      expect(box.y).toBeGreaterThanOrEqual(row.y);
      expect(box.y + box.height).toBeLessThanOrEqual(row.y + row.height);
    }
  });
}
