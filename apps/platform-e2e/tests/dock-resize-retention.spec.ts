import type { Locator, Page } from '@playwright/test';
import { PERIOD } from './contract-helpers';
import { expect, test } from './origin-guard';
import { nextFrames, signInAs } from './support';

async function expectResizeRetainsContent(page: Page, layout: Locator, rootSelector: string, count: number) {
  const roots = layout.locator(rootSelector);
  await expect(roots).toHaveCount(count);
  await expect(roots.first()).toBeVisible();
  await nextFrames(page);

  const probe = await layout.evaluateHandle((dock, selector) => {
    const panes = Array.from(dock.querySelectorAll(selector), root => {
      // Use the same overflow geometry for every pane, independent of its menu or query result.
      const scroll = document.createElement('div');
      scroll.style.cssText = 'position:absolute;top:0;height:60px;width:20px;overflow:auto;pointer-events:none';
      const spacer = document.createElement('div');
      spacer.style.height = '400px';
      scroll.append(spacer);
      root.append(scroll);
      scroll.scrollTop = 40;
      return { root, scroll };
    });
    const seen = new Set(dock.querySelectorAll('.dv-groupview'));
    let newGroups = 0;
    const record = (records: MutationRecord[]) => {
      for (const { addedNodes } of records) {
        for (const added of addedNodes) {
          if (!(added instanceof Element)) continue;
          const groups = [...added.querySelectorAll('.dv-groupview')];
          if (added.matches('.dv-groupview')) groups.push(added);
          for (const group of groups) {
            if (seen.has(group)) continue;
            seen.add(group);
            newGroups++;
          }
        }
      }
    };
    const observer = new MutationObserver(record);
    observer.observe(dock, { childList: true, subtree: true });
    return {
      read: () => {
        record(observer.takeRecords());
        return {
          roots: panes.map(({ root, scroll }) => ({
            connected: root.isConnected && dock.contains(root),
            scrollTop: root.contains(scroll) && scroll.isConnected ? scroll.scrollTop : null,
          })),
          newGroups,
        };
      },
      stop: () => observer.disconnect(),
    };
  }, rootSelector);

  const expected = { roots: Array.from({ length: count }, () => ({ connected: true, scrollTop: 40 })), newGroups: 0 };
  const groups = layout.locator('.dv-groupview');
  const width = () => groups.first().evaluate(group => group.getBoundingClientRect().width);
  try {
    expect(await probe.evaluate(value => value.read()), 'initial pane roots and scroll positions').toEqual(expected);
    const snapshots = [];
    for (const [viewportWidth, height] of [[1390, 850], [1340, 800], [1290, 750], [1440, 900]]) {
      const previousWidth = await width();
      await page.setViewportSize({ width: viewportWidth, height });
      await expect.poll(width).not.toBe(previousWidth);
      await nextFrames(page);
      snapshots.push(await probe.evaluate(value => value.read()));
    }
    expect(snapshots, 'pane identity, scroll and new group nodes at each resize step').toEqual(
      Array.from({ length: snapshots.length }, () => expected),
    );
  } finally {
    await probe.evaluate(value => value.stop());
    await probe.dispose();
  }
}

test('board viewport resize retains all four dock panes and their scroll positions', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signInAs(page, 'engineer');
  await page.addInitScript(period => {
    const panes = ['PHOTO', 'ETCH', 'CVD', 'DIFF'].map(room => ({
      menuId: 'productivity-overview', params: {}, query: `?v=1&scopeId=MEM&${period}&roomNames=${room}`,
    }));
    localStorage.setItem('platform:board-layout-engine', 'dock');
    localStorage.setItem('platform:board:engineer', JSON.stringify({
      v: 1, activeSheetId: 'resize',
      sheets: [{ id: 'resize', name: '크기', layout: '2x2', selected: 0, panes }],
    }));
  }, PERIOD);
  await page.goto('/board?sheet=resize');
  const layout = page.locator('[data-dock-layout]');
  await expect(layout.locator('[data-pane-body]').filter({ hasText: '물리 점유율' })).toHaveCount(4);
  await expectResizeRetainsContent(page, layout, '[data-pane-body]', 4);
});

test('HW Time viewport resize retains workspace panes and their scroll positions', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO&roomNames=ETCH&roomNames=CVD');
  const workspace = page.locator('[data-panel-workspace]');
  await expect(workspace).toHaveAttribute('data-workspace-mode', 'fit');
  await expect(workspace.locator('canvas').first()).toBeVisible();
  await expectResizeRetainsContent(page, workspace.locator('[data-dock-layout]'), '[data-dock-visible="true"] > [data-dock-panel-content]', 2);
});

// HW Time's dock changes size once while it loads; the viewport makes the same change here, in the middle of a drag and with the pointer at rest (#4429).
for (const [change, viewport] of [['taller', { width: 1440, height: 1000 }], ['narrower', { width: 1340, height: 900 }], ['wider', { width: 1540, height: 900 }]] as const) {
  test(`a panel separator stays under the pointer when the window gets ${change} during the drag`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO&roomNames=ETCH&roomNames=CVD');
    const workspace = page.locator('[data-panel-workspace]');
    await expect(workspace).toHaveAttribute('data-workspace-mode', 'fit');
    await expect(workspace.locator('canvas').first()).toBeVisible();
    await nextFrames(page);
    const dock = workspace.locator('[data-dock-layout]');
    const groups = dock.locator('.dv-groupview');
    const box = async (target: Locator) => (await target.boundingBox())!;
    const left = await box(groups.first());
    const outer = await box(dock);
    const [x, y] = [left.x + left.width + 3, left.y + left.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y, { steps: 6 });
    await expect(dock).toHaveAttribute('data-dock-resizing', '');
    const dragged = (await box(groups.first())).width;
    // The separator's distance from the resting pointer, on the screen.
    const offset = async () => { const pane = await box(groups.first()); return pane.x + pane.width - (x + 60); };
    const grabbed = await offset();
    expect(Math.abs(dragged - left.width - 60)).toBeLessThanOrEqual(2);

    await page.setViewportSize(viewport);
    await expect.poll(async () => { const now = await box(dock); return [now.width, now.height]; }).not.toEqual([outer.width, outer.height]);
    await nextFrames(page);
    await expect(dock).toHaveAttribute('data-dock-resizing', '');
    expect(Math.abs(await offset() - grabbed)).toBeLessThanOrEqual(1);

    await page.mouse.up();
    await expect(dock).not.toHaveAttribute('data-dock-resizing', '');
    // The share at release is kept in the new box.
    const share = dragged / outer.width;
    await expect.poll(async () => Math.abs((await box(groups.first())).width / (await box(dock)).width - share)).toBeLessThanOrEqual(0.01);
  });
}
