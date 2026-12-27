import { type Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { evidence, signInAs } from './support';

// #4753: headless Chromium hides scrollbars (--hide-scrollbars) and macOS overlays them; restore classic scrollbars so
// the bar, its height, and mouse dragging on the bar are all exercised on screen.
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

const SCREEN = '/mars/hw-time?v=1&scopeId=MEM';
const TWO_DAYS = '&from=2026-09-24T00:00:00&to=2026-09-26T00:00:00';

async function openNarrowSideModuleStep(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signInAs(page, 'engineer');
  await page.goto(`${SCREEN}&roomNames=PHOTO${TWO_DAYS}&moduleType=PM&drillMotion=Pump&drillModule=PM1&trendRange=09-24/09-25`);
  // Force classic scrollbar geometry even on platforms with overlay scrollbars.
  await page.addStyleTag({ content: '::-webkit-scrollbar { width: 12px; height: 12px; }' });

  const openBeside = page.getByRole('button', { name: '옆에 열기', exact: true }).first();
  await expect(openBeside).toBeVisible();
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
    const bodyTarget = await lastGroup.evaluate((group, bounds) => {
      const candidates = [...group.querySelectorAll<HTMLElement>('[data-dock-panel] button:not([disabled]), [data-dock-panel] [role="treeitem"], [data-dock-panel] [tabindex="0"]')];
      for (const el of candidates) {
        const b = el.getBoundingClientRect();
        const left = Math.max(b.left + 2, bounds.left + 2);
        const right = Math.min(b.right - 2, bounds.right - 4);
        if (b.width > 4 && b.height > 4 && right > left + 4) {
          (el as HTMLElement & { __bodyClicked?: number }).__bodyClicked = 0;
          el.addEventListener('click', () => { (el as HTMLElement & { __bodyClicked?: number }).__bodyClicked! += 1; }, { once: true });
          el.setAttribute('data-test-body-target', '1');
          return { x: (left + right) / 2, y: b.top + b.height / 2, hasClick: true };
        }
      }
      const panel = group.querySelector<HTMLElement>('[data-dock-panel]');
      if (!panel) return null;
      const b = panel.getBoundingClientRect();
      const left = Math.max(b.left + 4, bounds.left + 4);
      const right = Math.min(b.right - 4, bounds.right - 4);
      return { x: (left + right) / 2, y: b.top + Math.min(b.height / 2, 80), hasClick: false };
    }, { left: lastGroupBox.x, right: scrollerBox.x + scrollerBox.width });
    expect(bodyTarget).not.toBeNull();
    await page.mouse.move(bodyTarget!.x, bodyTarget!.y);
    await page.mouse.down();
    expect(await scroller.evaluate(el => el.scrollLeft)).toBe(0);
    await page.mouse.up();
    if (bodyTarget!.hasClick) {
      const bodyClicked = await lastGroup.locator('[data-test-body-target="1"]').evaluate(
        el => (el as HTMLElement & { __bodyClicked?: number }).__bodyClicked ?? 0,
      );
      expect(bodyClicked).toBe(1);
    }
    expect(await scroller.evaluate(el => el.scrollLeft)).toBe(0);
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

    // Choose «현재 단계» and confirm it is revealed.
    const currentTab = sideWorkspace.getByRole('tab', { name: '현재 단계', exact: true });
    await currentTab.click();
    await expect(currentTab).toHaveAttribute('aria-selected', 'true');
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
    }));
    expect(barMetrics.barHeight).toBeGreaterThan(0);
    expect(barMetrics.overflowX).toBeGreaterThan(0);

    // Bar covers no panel content; drawn groups and vertical separators agree with clientHeight (height minus bar).
    const geometryCheck = await scroller.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const visibleBottom = rect.top + el.clientHeight;
      const groups = [...el.querySelectorAll<HTMLElement>(':scope > [data-dock-group]:not([hidden])')].map(g => {
        const b = g.getBoundingClientRect();
        return { bottomDelta: b.bottom - visibleBottom, heightDelta: b.height - el.clientHeight };
      });
      const seps = [...el.querySelectorAll<HTMLElement>(':scope > [role="separator"]')].map(s => {
        const b = s.getBoundingClientRect();
        return { bottomDelta: b.bottom - visibleBottom, heightDelta: b.height - el.clientHeight };
      });
      return { groups, seps, rectBottom: rect.bottom };
    });
    expect(geometryCheck.groups.length).toBeGreaterThanOrEqual(2);
    for (const g of geometryCheck.groups) {
      expect(g.bottomDelta).toBeLessThanOrEqual(1);
      expect(Math.abs(g.heightDelta)).toBeLessThanOrEqual(1);
    }
    for (const s of geometryCheck.seps) {
      expect(s.bottomDelta).toBeLessThanOrEqual(1);
      expect(Math.abs(s.heightDelta)).toBeLessThanOrEqual(2);
    }

    // Row separator below the scrolling line (if any) is centered in the 8px gap below the full split (including scrollbar).
    const rowSepBelow = await sideWorkspace.evaluate((ws, splitBottom) => {
      const seps = [...ws.querySelectorAll<HTMLElement>('[role="separator"][aria-orientation="horizontal"]')];
      return seps
        .map(s => s.getBoundingClientRect())
        .filter(b => (b.top + b.bottom) / 2 >= splitBottom)
        .map(b => (b.top + b.bottom) / 2 - (splitBottom + 4));
    }, geometryCheck.rectBottom);
    for (const centerDelta of rowSepBelow) {
      expect(Math.abs(centerDelta)).toBeLessThanOrEqual(1);
    }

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
});
