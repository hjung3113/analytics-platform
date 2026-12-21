import type { Locator, Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { signInAs } from './support';

/**
 * #4493 baseline of `main`: what HW Time renders today on the linked Module, for the geometry a component test cannot
 * observe.
 * - M02 (historical/legacy control): both automatic arrangements below, including the 60:40 split, are released geometry
 *   that W-4493-DESIGN-2 §3 and §8 allow the owner to replace at HW cutover (recorded alongside the legacy T42 case).
 * - M10: sticky equipment-list header measured against real scroll positions.
 */

const queryPath = '/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-12-03T00:00:00&to=2026-12-11T00:00:00';
const drillPath = queryPath + '&moduleType=PM&drillMotion=Pump&drillModule=PM1';
const pane = (page: Page, id: string) => page.locator(`[data-dock-panel="${id}"]`);
const tab = (page: Page, id: string) => page.locator(`[data-tab-panel-id="${id}"]`);
const group = (page: Page, id: string) => tab(page, id).locator('xpath=ancestor::*[@role="tablist"][1]');
const groupPanels = (group: Locator) => group.locator('[role="tab"]').evaluateAll(nodes =>
  nodes.map(node => node.getAttribute('data-tab-panel-id')));
const workspace = (page: Page) => page.locator('[data-panel-workspace]');

test.beforeEach(async ({ page }) => { await signInAs(page, 'admin'); });

test('M02 (legacy control) lays the linked Module out in four 20/25/23/32 columns above a full-width trend at 1440×900', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(drillPath);
  const list = pane(page, 'motion-equipment');
  await expect(list.getByRole('table')).toBeVisible();

  await expect(workspace(page)).toHaveAttribute('data-workspace-mode', 'fit');
  await expect(workspace(page)).not.toHaveAttribute('data-workspace-compact', /.*/);
  await expect(workspace(page).locator('[data-workspace-primary]')).toHaveAttribute('data-dock-panel', 'motion-breakdown');

  // Column groups, left to right. A group's box is read from its first panel: tabs of one group share it.
  const columns = [['tree', 'previous'], ['motion-breakdown', 'current'], ['motion-distribution'], ['motion-equipment']];
  const boxes: { x: number; y: number; width: number; height: number }[] = [];
  for (const [lead, ...rest] of columns) {
    expect(await groupPanels(group(page, lead!))).toEqual([lead, ...rest]);
    boxes.push((await pane(page, lead!).boundingBox())!);
  }
  for (let index = 1; index < boxes.length; index++) expect(boxes[index]!.x).toBeGreaterThanOrEqual(boxes[index - 1]!.x + boxes[index - 1]!.width - 1);

  // 20 / 25 / 23 / 32 of the width the four columns share (separators excluded).
  const shared = boxes.reduce((sum, box) => sum + box.width, 0);
  [0.2, 0.25, 0.23, 0.32].forEach((share, index) => expect(Math.abs(boxes[index]!.width - share * shared)).toBeLessThanOrEqual(3));
  const width = (await workspace(page).boundingBox())!.width;

  // Trend alone spans the whole row below the columns, with a 60 / 40 vertical split.
  const trend = (await pane(page, 'default-trend').boundingBox())!;
  const top = boxes[0]!;
  expect(trend.y).toBeGreaterThan(top.y);
  expect(Math.abs(trend.x - top.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(trend.width - width)).toBeLessThanOrEqual(2);
  // The split is between whole groups, tab strips included.
  const groupHeight = (id: string) => page.locator('.dv-groupview', { has: tab(page, id) }).evaluate(node => node.getBoundingClientRect().height);
  const topHeight = await groupHeight('motion-breakdown');
  const trendHeight = await groupHeight('default-trend');
  const sharedHeight = topHeight + trendHeight;
  expect(Math.abs(topHeight - 0.6 * sharedHeight)).toBeLessThanOrEqual(3);
  expect(Math.abs(trendHeight - 0.4 * sharedHeight)).toBeLessThanOrEqual(3);
});

test('M02 (legacy control) shows two 49/51 tab columns with the trend below while the equipment detail is open', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(drillPath);
  await expect(pane(page, 'motion-equipment').getByRole('table')).toBeVisible();
  await pane(page, 'motion-equipment').locator('tbody tr button').first().click();

  await expect(workspace(page)).toHaveAttribute('data-workspace-compact', '');
  expect(await groupPanels(group(page, 'motion-breakdown'))).toEqual(['motion-breakdown', 'motion-distribution', 'tree']);
  expect(await groupPanels(group(page, 'motion-equipment'))).toEqual(['motion-equipment', 'previous', 'current']);
  const left = (await pane(page, 'motion-breakdown').boundingBox())!;
  const right = (await pane(page, 'motion-equipment').boundingBox())!;
  expect(right.x).toBeGreaterThanOrEqual(left.x + left.width - 1);
  const shared = left.width + right.width;
  expect(Math.abs(left.width - 0.49 * shared)).toBeLessThanOrEqual(3);
  const trend = (await pane(page, 'default-trend').boundingBox())!;
  expect(trend.y).toBeGreaterThan(left.y + left.height - 1);
  expect(Math.abs(trend.width - (await workspace(page).boundingBox())!.width)).toBeLessThanOrEqual(2);
});

// On `main`, EquipmentList (MotionRangePanels.tsx:173) wraps Table in `overflow-auto` without `h-full`, so the outer
// dock panel body scrolls while the inner wrapper traps `position: sticky` and the header scrolls off by `scrollTop`.
test('M10 keeps the equipment list header sticky at the scrollport top while body rows scroll', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 600 });
  await page.goto('/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO&roomNames=ETCH&roomNames=CVD&from=2026-12-03T00:00:00&to=2026-12-11T00:00:00&moduleType=PM&drillMotion=Pump&drillModule=PM1');
  const list = pane(page, 'motion-equipment');
  const table = list.getByRole('table');
  await expect(table).toBeVisible();
  await expect(table.locator('thead')).toBeVisible();
  await expect(table.locator('tbody tr').first()).toBeVisible();
  const measured = await list.evaluate(root => {
    const tableEl = root.querySelector('table');
    const thead = tableEl?.querySelector('thead');
    const firstRow = tableEl?.querySelector('tbody tr');
    if (!tableEl || !thead || !firstRow) return { hasParts: false as const, scrollable: false as const };
    const isScrollable = (el: HTMLElement) =>
      el.scrollHeight > el.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(el).overflowY);
    let scroller: HTMLElement | null = tableEl.parentElement;
    while (scroller && !isScrollable(scroller)) {
      scroller = scroller === root ? null : scroller.parentElement;
    }
    if (!scroller) return { hasParts: true as const, scrollable: false as const, scrollHeight: tableEl.parentElement?.scrollHeight ?? 0, clientHeight: tableEl.parentElement?.clientHeight ?? 0 };
    const scrollerTop = scroller.getBoundingClientRect().top;
    const headerBefore = thead.getBoundingClientRect().top;
    const rowBefore = firstRow.getBoundingClientRect().top;
    scroller.scrollTop = Math.min(120, scroller.scrollHeight - scroller.clientHeight);
    return {
      hasParts: true as const,
      scrollable: true as const,
      scrollTop: scroller.scrollTop,
      scrollerTop,
      headerBefore,
      headerAfter: thead.getBoundingClientRect().top,
      rowBefore,
      rowAfter: firstRow.getBoundingClientRect().top,
    };
  });
  expect(measured.hasParts).toBe(true);
  expect(measured.scrollable).toBe(true);
  if (!measured.scrollable) return;
  expect(measured.scrollTop).toBeGreaterThan(0);
  expect(measured.rowAfter).toBeLessThan(measured.rowBefore - 20);
  test.fail();
  expect(Math.abs(measured.headerAfter - measured.scrollerTop)).toBeLessThanOrEqual(1);
});
