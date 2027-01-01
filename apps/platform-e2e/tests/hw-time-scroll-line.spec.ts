import { type Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { evidence, signInAs } from './support';

// #4753: headless Chromium hides scrollbars (--hide-scrollbars) and macOS overlays them; restore classic scrollbars so
// the bar, its height, and mouse dragging on the bar are all exercised on screen.
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

const SCREEN = '/mars/hw-time?v=1&scopeId=MEM';
const TWO_DAYS = '&from=2026-09-24T00:00:00&to=2026-09-26T00:00:00';

async function openNarrowSideModuleStep(page: Page, options?: { fit?: boolean }) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signInAs(page, 'engineer');
  await page.goto(`${SCREEN}&roomNames=PHOTO${TWO_DAYS}&moduleType=PM&drillMotion=Pump&drillModule=PM1&trendRange=09-24/09-25`);
  // Force classic scrollbar geometry even on platforms with overlay scrollbars.
  await page.addStyleTag({ content: '::-webkit-scrollbar { width: 12px; height: 12px; }' });

  const openBeside = page.getByRole('button', { name: '옆에 열기', exact: true }).first();
  await expect(openBeside).toBeVisible();
  if (options?.fit) {
    await page.getByRole('button', { name: '배치', exact: true }).click();
    await page.getByRole('menuitemradio', { name: '화면 맞춤' }).click();
  }
  await openBeside.click();
  await page.getByRole('menuitem', { name: /HW Time/ }).click();

  const side = page.locator('[data-side-screen]');
  await expect(side).toBeVisible();
  const divider = page.getByRole('separator', { name: '두 화면 너비 조절', exact: true });
  const grip = (await divider.boundingBox())!;
  const sideBox = (await side.boundingBox())!;
  const [gx, gy] = [grip.x + grip.width / 2, grip.y + grip.height / 2];
  await page.mouse.move(gx, gy);
  await page.mouse.down();
  await page.mouse.move(gx + sideBox.width - 340, gy, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => Math.abs(((await side.boundingBox())?.width ?? 0) - 340)).toBeLessThanOrEqual(3);

  const sideWorkspace = side.getByRole('region', { name: 'HW Time 분석 영역', exact: true });
  await expect.poll(async () => (await sideWorkspace.boundingBox())?.width ?? 0).toBeLessThanOrEqual(320);

  // Drill to Module step without choosing a tab yet.
  await sideWorkspace.locator('[data-dock-panel="tree"] [role="treeitem"][data-id="PM"]').first().getByText('PM', { exact: true }).click();
  await sideWorkspace.locator('[data-dock-panel="tree"] [role="treeitem"][data-id="PM/Pump"]').first().getByText('Pump', { exact: true }).click();
  await sideWorkspace.locator('[data-dock-panel="tree"] [role="treeitem"][data-id="PM/Pump/PM1"]').first().getByText('PM1', { exact: true }).click();
  await expect(sideWorkspace.getByRole('tab', { name: '현재 단계', exact: true })).toBeVisible();

  return { side, sideWorkspace };
}

test.describe('HW Time narrow row horizontal scroll (#4753)', () => {
  test('does not move the scrolling line while a pointer is pressed on a control in a half-visible group (#4753)', async ({ page }) => {
    test.setTimeout(60_000);
    const { sideWorkspace } = await openNarrowSideModuleStep(page);

    const scroller = sideWorkspace.locator('[data-dock-split][data-dock-scrolls]').first();
    await expect(scroller).toBeVisible();
    await scroller.evaluate(el => { el.scrollLeft = 0; });
    await expect.poll(() => scroller.evaluate(el => el.scrollLeft)).toBe(0);

    // Focus a control in the first group so pressing in the half-visible last group moves focus into it.
    const firstGroupTab = scroller.locator('[data-dock-group]:not([hidden])').first().locator('[role="tab"][aria-selected="true"]').first();
    await firstGroupTab.click();
    await scroller.evaluate(el => { el.scrollLeft = 0; });
    await expect.poll(() => scroller.evaluate(el => el.scrollLeft)).toBe(0);

    // At scrollLeft = 0, the last group in the scrolling line is half visible on the right of the 306px workspace.
    const lastGroup = scroller.locator('[data-dock-group]:not([hidden])').last();
    await expect(lastGroup).toBeVisible();
    const scrollerBox = (await scroller.boundingBox())!;
    const lastGroupBox = (await lastGroup.boundingBox())!;
    // Confirm the last group starts inside the visible view and overflows past its right edge (half visible).
    expect(lastGroupBox.x).toBeLessThan(scrollerBox.x + scrollerBox.width - 10);
    expect(lastGroupBox.x + lastGroupBox.width).toBeGreaterThan(scrollerBox.x + scrollerBox.width + 5);

    // Pick a visible clickable control inside the half-visible last group's visible slice.
    // The active tab of lastGroup is visible inside its tab strip and inside the workspace's right edge.
    const activeTabInLast = lastGroup.locator('[role="tab"][aria-selected="true"]').first();
    await expect(activeTabInLast).toBeVisible();
    const tabBox = (await activeTabInLast.boundingBox())!;
    const visibleLeft = Math.max(tabBox.x + 4, lastGroupBox.x + 4, scrollerBox.x + 4);
    const visibleRight = Math.min(tabBox.x + tabBox.width - 4, scrollerBox.x + scrollerBox.width - 4);
    expect(visibleRight).toBeGreaterThan(visibleLeft);
    const pressX = (visibleLeft + visibleRight) / 2;
    const pressY = tabBox.y + tabBox.height / 2;

    // Track whether the click event actually lands on the tab (if the line moves while down, release misses the tab).
    await activeTabInLast.evaluate(el => {
      (el as HTMLElement & { __clicked?: number }).__clicked = 0;
      el.addEventListener('click', () => { (el as HTMLElement & { __clicked?: number }).__clicked! += 1; }, { once: true });
    });

    // Press and hold: the line must not move while the mouse button is down.
    await page.mouse.move(pressX, pressY);
    await page.mouse.down();
    const scrollWhileDown = await scroller.evaluate(el => el.scrollLeft);
    expect(scrollWhileDown).toBe(0);

    // Release: click lands on the tab and choosing the tab then reveals its group.
    await page.mouse.up();
    const tabClicked = await activeTabInLast.evaluate(el => (el as HTMLElement & { __clicked?: number }).__clicked ?? 0);
    expect(tabClicked).toBe(1);
    await expect.poll(() => scroller.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);

    // Also test a non-tab focusable control inside the half-visible last group's panel body:
    // reset focus to the first group and scrollLeft to 0, then press & release the visible control in the last group.
    await firstGroupTab.click();
    await scroller.evaluate(el => { el.scrollLeft = 0; });
    await expect.poll(() => scroller.evaluate(el => el.scrollLeft)).toBe(0);
    const plot = lastGroup.locator('[data-dock-panel="previous"]').getByRole('group', { name: '차트 지점', exact: true });
    await expect(plot).toBeVisible();
    const bodyTarget = await plot.evaluate((el, bounds) => {
      const b = el.getBoundingClientRect();
      const left = Math.max(b.left + 2, bounds.left + 2);
      const right = Math.min(b.right - 2, bounds.right - 4);
      el.setAttribute('data-test-body-clicked', 'false');
      el.addEventListener('click', () => { el.setAttribute('data-test-body-clicked', 'true'); }, { once: true });
      return { x: (left + right) / 2, y: b.top + Math.min(32, b.height / 2), room: right - left };
    }, { left: lastGroupBox.x, right: scrollerBox.x + scrollerBox.width });
    expect(bodyTarget.room).toBeGreaterThan(4);
    await page.mouse.move(bodyTarget.x, bodyTarget.y);
    await page.mouse.down();
    expect(await scroller.evaluate(el => el.scrollLeft)).toBe(0);
    await page.mouse.up();
    await expect(plot).toHaveAttribute('data-test-body-clicked', 'true');
    expect(await scroller.evaluate(el => el.scrollLeft)).toBe(0);
  });

  test('selects the smaller tab on press, survives the line clamp into a drag with aligned ghost and preview, and drops where previewed (#4753)', async ({ page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInAs(page, 'engineer');
    await page.goto(`${SCREEN}&roomNames=PHOTO${TWO_DAYS}&moduleType=PM&drillMotion=Pump&drillModule=PM1&trendRange=09-24/09-25`);
    await page.addStyleTag({ content: '::-webkit-scrollbar { width: 12px; height: 12px; }' });

    const openBeside = page.getByRole('button', { name: '옆에 열기', exact: true }).first();
    await expect(openBeside).toBeVisible();
    await page.getByRole('button', { name: '배치', exact: true }).click();
    await page.getByRole('menuitemradio', { name: '화면 맞춤' }).click();
    const mainWorkspace = page.locator('#platform-main').getByRole('region', { name: 'HW Time 분석 영역', exact: true });
    await expect(mainWorkspace).toHaveAttribute('data-dock-pointer-move', '');

    // Move «현재 단계» (wider minimum) into the rightmost group alongside «설비 목록» (smaller minimum) while wide.
    const currentWide = mainWorkspace.getByRole('tab', { name: '현재 단계', exact: true });
    const equipmentWide = mainWorkspace.getByRole('tab', { name: '설비 목록', exact: true });
    const cBox = (await currentWide.boundingBox())!;
    const eBox = (await equipmentWide.boundingBox())!;
    await page.mouse.move(cBox.x + cBox.width / 2, cBox.y + cBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(eBox.x + eBox.width / 2, eBox.y + eBox.height / 2, { steps: 10 });
    await page.mouse.up();
    await expect(mainWorkspace).not.toHaveAttribute('data-dock-gesturing', /.+/);

    // Narrow the dock host to 306px while keeping Fit pointer-move active (above compactBelow on the workspace root).
    await page.locator('#platform-main [data-workspace-dock]').evaluate((el: HTMLElement) => { el.style.width = '306px'; });
    await expect.poll(async () => (await mainWorkspace.boundingBox())?.width ?? 0).toBeLessThanOrEqual(310);

    const line = mainWorkspace.locator('[data-dock-split][data-dock-scrolls]').first();
    await expect(line).toBeVisible();
    const current = line.getByRole('tab', { name: '현재 단계', exact: true });
    const smaller = line.getByRole('tab', { name: '설비 목록', exact: true });
    await expect(current).toHaveAttribute('aria-selected', 'true');
    const startScroll = await line.evaluate(el => {
      el.scrollLeft = el.scrollWidth;
      return el.scrollLeft;
    });
    expect(startScroll).toBeGreaterThan(100);
    await expect(smaller).toBeVisible();
    const tabBefore = (await smaller.boundingBox())!;
    const stripBox = (await smaller.locator('xpath=ancestor::*[@role="tablist"][1]').boundingBox())!;
    const view = (await line.boundingBox())!;
    const leftEdge = Math.max(tabBefore.x, stripBox.x, view.x);
    const rightEdge = Math.min(tabBefore.x + tabBefore.width, stripBox.x + stripBox.width, view.x + view.width);
    const pressX = (leftEdge + rightEdge) / 2;
    const pressY = tabBefore.y + tabBefore.height / 2;
    const hit = await smaller.evaluate((el, p) => {
      const target = document.elementFromPoint(p.x, p.y);
      return { ok: el.contains(target), tag: target?.tagName, cls: target?.className };
    }, { x: pressX, y: pressY });
    expect(hit).toMatchObject({ ok: true });

    // Press the smaller tab at the right end: it selects at once and the line clamps (~140px).
    await page.mouse.move(pressX, pressY);
    await page.mouse.down();
    await expect(smaller).toHaveAttribute('aria-selected', 'true');
    const scrollAfterDown = await line.evaluate(el => el.scrollLeft);
    const clampDelta = startScroll - scrollAfterDown;
    expect(clampDelta).toBeGreaterThanOrEqual(80);

    // Keep holding and drag into the visible center of the neighbor group (past the dock's outer edge band).
    const neighborGroup = line.locator('[data-dock-group]:not([hidden])').nth(-2);
    const neighborGroupBox = (await neighborGroup.boundingBox())!;
    const visibleLeft = Math.max(neighborGroupBox.x + 28, view.x + 36);
    const visibleRight = Math.min(neighborGroupBox.x + neighborGroupBox.width - 28, view.x + view.width - 36);
    const dropX = (visibleLeft + visibleRight) / 2;
    const dropY = neighborGroupBox.y + neighborGroupBox.height / 2;
    await page.mouse.move(dropX, dropY, { steps: 14 });

    // Wait a couple of frames so any delayed clamp scroll event has fired and the preview is painted.
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

    const ghost = mainWorkspace.locator('[data-dock-lifted-tab]');
    const landing = mainWorkspace.locator('[data-dock-landing]');
    await expect(mainWorkspace).toHaveAttribute('data-dock-gesturing', 'held');
    await expect(ghost).toBeVisible();
    await expect(landing).toBeVisible();

    const ghostBox = (await ghost.boundingBox())!;
    const landingBox = (await landing.boundingBox())!;
    // Ghost tracks under the pointer despite the line clamp on pointerdown.
    expect(ghostBox.x).toBeLessThanOrEqual(dropX + 2);
    expect(ghostBox.x + ghostBox.width).toBeGreaterThanOrEqual(dropX - 2);
    expect(ghostBox.y).toBeLessThanOrEqual(dropY + 2);
    expect(ghostBox.y + ghostBox.height).toBeGreaterThanOrEqual(dropY - 2);

    // Release and confirm the tab landed in the previewed group.
    await page.mouse.up();
    await expect(mainWorkspace).not.toHaveAttribute('data-dock-gesturing', /.+/);
    const settledGroup = smaller.locator('xpath=ancestor::*[@data-dock-group][1]');
    await expect(settledGroup.getByRole('tab', { name: '구간 분포', exact: true })).toBeVisible();
    await expect(smaller).toHaveAttribute('aria-selected', 'true');
    const scrollAfterDrop = await line.evaluate(el => el.scrollLeft);
    const settledBox = (await settledGroup.boundingBox())!;
    // Accounting for the post-drop reveal scroll, the settled group sits where the preview was.
    const revealDelta = scrollAfterDown - scrollAfterDrop;
    expect(Math.abs(landingBox.y - neighborGroupBox.y)).toBeLessThanOrEqual(2);
    expect(Math.abs(landingBox.height - neighborGroupBox.height)).toBeLessThanOrEqual(2);
    expect(Math.abs(settledBox.x - (landingBox.x + revealDelta))).toBeLessThanOrEqual(2);
    expect(Math.abs(settledBox.y - landingBox.y)).toBeLessThanOrEqual(2);
    expect(Math.abs(settledBox.width - landingBox.width)).toBeLessThanOrEqual(2);
    expect(Math.abs(settledBox.height - landingBox.height)).toBeLessThanOrEqual(2);
  });

  test('drags the whole scrollbar and still resizes the last Stack row (#4753)', async ({ page }, testInfo) => {
    test.setTimeout(60_000);
    await signInAs(page, 'engineer');
    await page.goto(`${SCREEN}&roomNames=PHOTO${TWO_DAYS}&moduleType=PM&drillMotion=Pump&drillModule=PM1&trendRange=09-24/09-25`);
    await page.addStyleTag({ content: '::-webkit-scrollbar { width: 12px; height: 12px; }' });
    const workspace = page.locator('#platform-main').getByRole('region', { name: 'HW Time 분석 영역', exact: true });
    await page.getByRole('button', { name: '배치', exact: true }).click();
    await page.getByRole('menuitemradio', { name: '아래로 쌓기' }).click();
    await expect(workspace.locator('[data-dock-rows]')).toBeVisible();
    const equipment = workspace.getByRole('tab', { name: '설비 목록', exact: true });
    const trendGroup = workspace.getByRole('tab', { name: 'HTM 추세', exact: true }).locator('xpath=ancestor::*[@data-dock-group][1]');
    const trend = trendGroup.locator('.dv-content-container');
    await expect(trend).toBeVisible();
    // Arrange the last row through the native drop handler without auto-scrolling between the two rows.
    await equipment.dispatchEvent('dragstart');
    await trend.evaluate(el => {
      const { left, top, width, height } = el.getBoundingClientRect();
      el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: left + width / 8, clientY: top + height / 2 }));
    });
    const line = trendGroup.locator('xpath=ancestor::*[@data-dock-split][1]');
    await expect(line.getByRole('tab', { name: '설비 목록', exact: true })).toBeVisible({ timeout: 5000 });
    await page.locator('#platform-main [data-workspace-dock]').evaluate(el => { el.style.width = '306px'; });
    await expect(line).toHaveAttribute('data-dock-scrolls', '');
    const sash = workspace.locator('[data-dock-row-separator]').last();
    await expect(sash).toBeVisible();
    await sash.scrollIntoViewIfNeeded();
    const bounds = (await line.boundingBox())!;
    const bar = await line.evaluate((el: HTMLElement) => ({
      height: el.offsetHeight - el.clientHeight, travel: el.scrollWidth - el.clientWidth,
    }));
    expect(bar.height).toBeGreaterThan(2);
    expect(bar.travel).toBeGreaterThan(0);
    for (const offset of [1, bar.height / 2, bar.height - 1]) {
      await line.evaluate(el => { el.scrollLeft = 0; });
      const y = bounds.y + bounds.height - offset;
      await page.mouse.move(bounds.x + 20, y);
      await page.mouse.down();
      await page.mouse.move(bounds.x + bounds.width - 8, y, { steps: 10 });
      await page.mouse.up();
      await expect.poll(() => line.evaluate(el => el.scrollLeft), { timeout: 3000 }).toBe(bar.travel);
    }
    const handle = (await sash.boundingBox())!;
    expect(handle.y).toBeGreaterThanOrEqual(bounds.y + bounds.height - 1);
    const start = Number(await sash.getAttribute('aria-valuenow'));
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2 + 36, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => Number(await sash.getAttribute('aria-valuenow'))).toBeGreaterThan(start);
    console.log('Last-row scrollbar and sash', { ...bar, rowHeight: start, resized: await sash.getAttribute('aria-valuenow') });
    await evidence(page, testInfo, 'last-stack-row-scrollbar-and-sash');
  });

  test('shows a real scrollbar only when overflowing, drags to the last panel, aligns height without jitter, and reaches by wheel and keyboard (#4753)', async ({ page }, testInfo) => {
    test.setTimeout(60_000);
    const { sideWorkspace } = await openNarrowSideModuleStep(page);

    // Fitting workspace (the wide main screen) has no horizontal dock scrollbar.
    const mainWorkspace = page.locator('#platform-main').getByRole('region', { name: 'HW Time 분석 영역', exact: true });
    await expect(mainWorkspace.locator('[data-dock-split][data-dock-scrolls]')).toHaveCount(0);

    const beforeDir = process.env.AP_CAPTURE_4753_BEFORE;
    if (beforeDir) {
      await page.screenshot({ path: `${beforeDir}/rest.png` });
      return;
    }

    const scroller = sideWorkspace.locator('[data-dock-split][data-dock-scrolls]').first();
    await expect(scroller).toBeVisible();
    await scroller.evaluate(el => { el.scrollLeft = 0; });
    await expect.poll(() => scroller.evaluate(el => el.scrollLeft)).toBe(0);

    const afterDir = process.env.AP_CAPTURE_4753_AFTER;
    if (afterDir) {
      await page.screenshot({ path: `${afterDir}/rest.png` });
    }

    // Selecting on press can shift the strip. Click the already-selected tab to test a click on the tab itself.
    const currentTab = sideWorkspace.getByRole('tab', { name: '현재 단계', exact: true });
    await currentTab.click();
    await expect(currentTab).toHaveAttribute('aria-selected', 'true');
    await scroller.evaluate(el => { el.scrollLeft = 0; });
    await currentTab.click();
    await expect.poll(() => scroller.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);

    if (afterDir) {
      await page.screenshot({ path: `${afterDir}/last-tab.png` });
    }

    const lastGroup = scroller.locator('[data-dock-group]:not([hidden])').last();
    const lastTab = lastGroup.locator('[role="tab"][aria-selected="true"]').first();
    await expect(lastTab).toBeVisible();

    const lastRightPastWorkspace = async () => {
      const [ws, group] = [(await sideWorkspace.boundingBox())!, (await lastGroup.boundingBox())!];
      return group.x + group.width - (ws.x + ws.width);
    };
    const scrollerScrollLeft = () => scroller.evaluate(el => el.scrollLeft);

    // Real visible scrollbar exists and takes layout height (> 0).
    const barMetrics = await scroller.evaluate((el: HTMLElement) => ({
      barHeight: el.offsetHeight - el.clientHeight,
      overflowX: el.scrollWidth - el.clientWidth,
      offsetHeight: el.offsetHeight,
      clientHeight: el.clientHeight,
      overflowY: el.scrollHeight - el.clientHeight,
    }));
    expect(barMetrics.barHeight).toBeGreaterThan(0);
    expect(barMetrics.overflowX).toBeGreaterThan(0);
    expect(barMetrics.overflowY).toBeLessThanOrEqual(1);

    // Bar covers no panel content; drawn groups and vertical separators agree with clientHeight (height minus bar).
    const columnSeparator = scroller.getByRole('separator', { name: '설비별 평균 · 설비 목록 사이 너비', exact: true });
    await expect(columnSeparator).toBeVisible();
    const geometryCheck = await scroller.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const visibleBottom = rect.top + el.clientHeight;
      const groups = [...el.querySelectorAll<HTMLElement>(':scope > [data-dock-group]:not([hidden])')].map(g => {
        const b = g.getBoundingClientRect();
        return { bottomDelta: b.bottom - visibleBottom, heightDelta: b.height - el.clientHeight };
      });
      return { groups, visibleBottom, clientHeight: el.clientHeight, rectBottom: rect.bottom };
    });
    expect(geometryCheck.groups.length).toBeGreaterThanOrEqual(2);
    for (const g of geometryCheck.groups) {
      expect(g.bottomDelta).toBeLessThanOrEqual(1);
      expect(Math.abs(g.heightDelta)).toBeLessThanOrEqual(1);
    }
    const separation = (await columnSeparator.boundingBox())!;
    expect(separation.y + separation.height - geometryCheck.visibleBottom).toBeLessThanOrEqual(1);
    expect(Math.abs(separation.height - geometryCheck.clientHeight)).toBeLessThanOrEqual(2);

    // The adjacent row boundary is centered in the gap below the scrolling split, including its bar.
    const rowSeparator = sideWorkspace.getByRole('separator', { name: '설비별 평균 · HTM 추세 사이 높이', exact: true });
    await expect(rowSeparator).toBeVisible();
    const rowBounds = (await rowSeparator.boundingBox())!;
    expect(Math.abs(rowBounds.y + rowBounds.height / 2 - geometryCheck.rectBottom - 4)).toBeLessThanOrEqual(1);

    // Height is stable over 10 consecutive animation frames (no layout jitter).
    const frameHeights = await scroller.evaluate((el: HTMLElement) => new Promise<Array<[number, number, number]>>(resolve => {
      const group = el.querySelector<HTMLElement>(':scope > [data-dock-group]:not([hidden])');
      const samples: Array<[number, number, number]> = [];
      const tick = () => {
        samples.push([el.offsetHeight, el.clientHeight, Math.round(group?.getBoundingClientRect().height ?? 0)]);
        if (samples.length >= 10) resolve(samples);
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }));
    const firstSample = frameHeights[0]!;
    for (const sample of frameHeights) {
      expect(sample).toEqual(firstSample);
    }

    // 1) Drag the scrollbar thumb with the mouse from left to right end to reach the last panel.
    await scroller.evaluate(el => { el.scrollLeft = 0; });
    await expect.poll(scrollerScrollLeft).toBe(0);
    const scrollerBox = (await scroller.boundingBox())!;
    const barY = scrollerBox.y + scrollerBox.height - barMetrics.barHeight / 2;
    const thumbStartX = scrollerBox.x + 20;
    const trackEndX = scrollerBox.x + scrollerBox.width - 8;
    await page.mouse.move(thumbStartX, barY);
    await page.mouse.down();
    await page.mouse.move(trackEndX, barY, { steps: 12 });
    await page.mouse.up();
    await expect.poll(scrollerScrollLeft).toBeGreaterThan(0);
    await expect.poll(lastRightPastWorkspace).toBeLessThanOrEqual(1);
    await evidence(page, testInfo, 'narrow-row-scrollbar-drag');

    if (afterDir) {
      await page.screenshot({ path: `${afterDir}/scrolled-end.png` });
    }

    // 2) Reset and reach the last panel by horizontal wheel.
    await scroller.evaluate(el => { el.scrollLeft = 0; });
    await expect.poll(scrollerScrollLeft).toBe(0);
    await page.mouse.move(scrollerBox.x + scrollerBox.width / 2, scrollerBox.y + scrollerBox.height / 2);
    await page.mouse.wheel(600, 0);
    await expect.poll(scrollerScrollLeft).toBeGreaterThan(0);
    await expect.poll(lastRightPastWorkspace).toBeLessThanOrEqual(1);
    await evidence(page, testInfo, 'narrow-row-scrolled-wheel');

    // 3) Reset and reach by keyboard Tab to the last panel's tab.
    await scroller.evaluate(el => { el.scrollLeft = 0; });
    await expect.poll(scrollerScrollLeft).toBe(0);
    const firstTab = scroller.locator('[data-dock-group]:not([hidden])').first().locator('[role="tab"][aria-selected="true"]').first();
    await firstTab.focus();
    for (let step = 0; step < 300; step += 1) {
      if (await lastTab.evaluate(el => el === document.activeElement)) break;
      await page.keyboard.press('Tab');
    }
    await expect(lastTab).toBeFocused();
    await expect.poll(scrollerScrollLeft).toBeGreaterThan(0);
    await expect.poll(async () => {
      const [ws, group] = [(await sideWorkspace.boundingBox())!, (await lastGroup.boundingBox())!];
      return group.width > ws.width
        ? Math.abs(group.x - ws.x) <= 1
        : group.x >= ws.x - 1 && group.x + group.width <= ws.x + ws.width + 1;
    }).toBe(true);
    await evidence(page, testInfo, 'narrow-row-keyboard-last');
  });

  test('keeps #platform-main scroll when dragging a range mark in full-screen HW Time and Back undoes the mark (#4523)', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInAs(page, 'engineer');
    await page.goto(`${SCREEN}&roomNames=PHOTO&from=2026-12-03T00:00:00&to=2026-12-11T00:00:00&moduleType=PM&drillMotion=Pump&drillModule=PM1&pins=table`);

    const main = page.locator('#platform-main');
    const trendPanel = main.locator('[data-dock-panel="default-trend"]');
    const rail = trendPanel.locator('[data-chart-direct-range]');
    const label = trendPanel.locator('[data-motion-range]');
    await expect(rail).toBeVisible();
    await expect(label).toHaveText('전체 기간');
    await expect(trendPanel.getByText(/12-03 ·/)).toBeVisible();

    // Scroll #platform-main down (the Module step's stacked rows already overflow #platform-main at 1440×900).
    await main.evaluate(el => { el.scrollTop = 160; });
    const beforeScroll = await main.evaluate(el => el.scrollTop);
    expect(beforeScroll).toBeGreaterThanOrEqual(120);

    const box = (await rail.boundingBox())!;
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width * 0.3, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.65, y, { steps: 12 });
    await page.mouse.up();

    await expect.poll(() => new URL(page.url()).searchParams.get('trendRange')).toBeTruthy();
    expect(await main.evaluate(el => el.scrollTop)).toBe(beforeScroll);
    await evidence(page, testInfo, 'hw-time-mark-keeps-scroll');

    await page.goBack();
    await expect.poll(() => new URL(page.url()).searchParams.get('trendRange')).toBeNull();
  });
});
