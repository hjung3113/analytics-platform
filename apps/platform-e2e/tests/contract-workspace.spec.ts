import { storedPercent } from '../../../tooling/test-support/storedPercent'; // O-1 owner decision
import { type Locator, type Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { PERIOD, startWithQueryBarOpen } from './contract-helpers';
import { openSavedSheet, savedSheet, seedSavedSheets, sheetGroup, sheetScreen, sheetSplit, tabPane } from './saved-sheet-helpers';
import { browserPreferenceKey, chooseWorkspacePreset, evidence, expandPageHead, expectWorkspacePreset, layoutMenuClosed, pageConditions, pinQueryEditor, resetWorkspaceLayout, workspaceHeight, workspaceLayout, nextFrames, setScenario, settleOn, signInAs } from './support';

async function verticalSash(scope: Locator) {
  const sashes = scope.getByRole('separator').and(scope.locator('[aria-orientation="vertical"]'));
  const count = await sashes.count();
  let best: { sash: Locator; box: { x: number; y: number; width: number; height: number } } | undefined;
  for (let i = 0; i < count; i++) {
    const box = await sashes.nth(i).boundingBox();
    if (box && box.height > box.width && (!best || box.height > best.box.height)) best = { sash: sashes.nth(i), box };
  }
  if (!best) throw new Error('no vertical sash');
  return best;
}
/** Drags a sash like a person with a real mouse (press, stepped move, small moves, release) by `dx` px, and returns where it ended. */
async function dragSashBy(page: Page, sash: Locator, dx: number) {
  // A workspace below the fold has its sash centre off screen, where the mouse reaches nothing: bring it in and grab a visible point.
  await sash.scrollIntoViewIfNeeded();
  const box = (await sash.boundingBox())!;
  const viewport = page.viewportSize()!;
  const x = box.x + box.width / 2;
  const y = Math.min(box.y + box.height / 2, Math.max(box.y + 1, viewport.height - 20));
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 10 });
  for (let i = 0; i < 4; i++) {
    await nextFrames(page);
    await page.mouse.move(x + dx + (i % 2 === 0 ? -1 : 1), y);
  }
  await page.mouse.move(x + dx, y);
  await page.mouse.up();
  return x + dx;
}

test.describe('메뉴 작업 영역 (ADR-0067 3b)', () => {
  // 첫 소비자는 사이클타임 드릴다운(PanelWorkspace, persistKey `drilldown`, 프리셋 기본·집중). 각 검사는 자기 저장소로 혼자 선다.
  const CYCLE = `/mars/cycle-time?v=1&scopeId=MEM&roomNames=PHOTO&${PERIOD}`;
  const TITLES = { summary: '사이클타임 요약', trend: '사이클타임 추세', distribution: '사이클타임 분포', slow: '느린 실행' } as const;

  /** The dock region of the menu workspace; inside a board pane the board's own dock is the outer `[data-dock-layout]`. */
  const workspace = (page: Page) => page.getByRole('region', { name: '사이클타임 분석 영역', exact: true });
  /** The tab group holding a panel's tab (`has` starts below the group, at the tab). */
  const groupOf = (page: Page, title: string) => workspace(page).locator('.dv-groupview').filter({ has: page.getByRole('tab', { name: title }) });
  const trendPlot = (page: Page) => page.getByRole('img', { name: /^사이클타임 추세/ });
  const mainScrolls = (page: Page) => page.locator('#platform-main').evaluate(element => element.scrollHeight > element.clientHeight + 1);

  /** The page filter and head flags are cleared and the query bar's stored choice is set to open before every load, so the bars start expanded (an applied address would otherwise start collapsed, #1892). */
  async function expandedBarsAtLoad(page: Page) {
    await startWithQueryBarOpen(page, 'cycle-time');
    await page.addInitScript(keys => {
      localStorage.removeItem(keys[0]);
      localStorage.removeItem(keys[1]);
    }, [browserPreferenceKey('page-filter-collapsed', 'cycle-time'), browserPreferenceKey('page-head-collapsed', 'cycle-time')]);
  }
  async function collapseBars(page: Page) {
    const close = page.getByRole('button', { name: '조회 조건 접기', exact: true });
    if (await close.isVisible()) await close.click();
    await expect(page.getByRole('button', { name: '조회 조건 펼치기', exact: true })).toBeVisible();
    await expect(pageConditions(page)).toHaveAttribute('aria-expanded', 'false');
  }
  /** A fresh session starts stacked (ADR-0130); these checks are about the fitted arrangement, so `화면 맞춤` is chosen once the workspace shows. It applies the 기본 preset because the layout is still the 세로 one. */
  async function fitMode(page: Page) {
    const root = page.locator('[data-panel-workspace]');
    if ((await root.getAttribute('data-workspace-mode')) === 'fit') return;
    await workspaceHeight(page).click();
    await page.getByRole('menuitemradio', { name: '화면 맞춤' }).click();
    await expect(root).toHaveAttribute('data-workspace-mode', 'fit');
    await expectWorkspacePreset(page, '기본');
    await page.evaluate(() => new Promise(done => { requestAnimationFrame(() => { requestAnimationFrame(done); }); }));
  }
  async function workspaceReady(page: Page, { fit = true } = {}) {
    await expect(workspace(page)).toBeVisible();
    await expect(trendPlot(page)).toBeVisible();
    await expect(page.getByRole('img', { name: /^사이클타임 분포/ })).toBeVisible();
    await expect(page.getByTestId('cycle-kpi')).toBeVisible();
    if (fit) await fitMode(page);
  }
  /** Requests the cycle endpoints took, counted by the mock server's marks (export excluded). */
  const cycleRequests = (page: Page) => page.evaluate(() => performance.getEntriesByName('platform:mock-menu-query')
    .filter(entry => /^analytics\.cycle\.(kpi|trend|dist|slow)$/.test(String((entry as PerformanceMark).detail?.endpoint))).length);
  test('가장자리 접기·펼쳐 보기·Esc와 띄우기 재로드 (#2435)', async ({ page }, testInfo) => {
    await page.goto(CYCLE);
    await workspaceReady(page);
    const root = page.locator('[data-panel-workspace]');
    const summaryMenu = () => workspace(page).getByRole('button', { name: `${TITLES.summary} 동작`, exact: true });
    await summaryMenu().click();
    await page.getByRole('menuitem', { name: '왼쪽으로 접기', exact: true }).click();
    const rail = root.locator('[data-workspace-edge="left"]').getByRole('button', { name: new RegExp(`^${TITLES.summary}( ·|$)`) });
    await expect(rail).toBeVisible();
    await expect(rail.locator('svg')).toHaveCount(1);
    await expect(rail).toHaveAttribute('aria-expanded', 'false');
    await rail.click();
    const peek = workspace(page).locator('[data-dock-floating="summary"]');
    await expect(peek).toBeVisible();
    await expect(rail).toHaveAttribute('aria-expanded', 'true');
    const peekBox = () => peek.evaluate(element => element.getBoundingClientRect().toJSON() as { top: number; height: number });
    await expect.poll(async () => (await peekBox()).height).toBeGreaterThanOrEqual(200);
    const primaryHeader = groupOf(page, TITLES.trend).locator('.dv-tabs-and-actions-container');
    const header = (await primaryHeader.boundingBox())!;
    await expect.poll(async () => (await peekBox()).height).toBeLessThanOrEqual(440 + header.height);
    await expect.poll(async () => (await peekBox()).top).toBeGreaterThanOrEqual(header.y + header.height);
    await evidence(page, testInfo, 'workspace-left-peek-2435');
    await page.keyboard.press('Escape');
    await expect(peek).toHaveCount(0);
    await expect(rail).toBeFocused();
    // The collapsed panel's menu is in its peek header.
    await rail.click();
    await summaryMenu().click();
    await page.getByRole('menuitem', { name: '띄우기', exact: true }).click();
    await expect(rail).toHaveCount(0);
    await expect(peek).toBeVisible();
    await expect.poll(async () => (await page.evaluate(() => Object.entries(localStorage) // O-1 owner decision
      .filter(([key]) => /^platform:workspace:preference:v2:\["(?:[^"\\]|\\.)*","cycle-time","drilldown"\]$/.test(key)))) // O-1 owner decision
      .some(([key, value]) => storedPercent({ getItem: () => value }, key)?.floating?.some(panel => panel.panelId === 'summary'))).toBe(true); // O-1 owner decision
    await page.reload();
    await expect(workspace(page)).toBeVisible();
    await expect(peek).toBeVisible();
    await expect(peek.getByRole('button', { name: '고정해서 펼치기', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(peek).toBeVisible();
    await evidence(page, testInfo, 'workspace-float-reloaded-2435');
  });
  test('화면 맞춤에서 격자 탭을 마우스로 누르면 펼쳐 보기가 닫힌다', async ({ page }, testInfo) => {
    await page.goto(CYCLE);
    await workspaceReady(page);
    await groupOf(page, TITLES.summary).getByRole('button', { name: `${TITLES.summary} 동작`, exact: true }).click();
    await page.getByRole('menuitem', { name: '왼쪽으로 접기', exact: true }).click();
    const rail = page.locator('[data-workspace-edge="left"]').getByRole('button', { name: new RegExp(`^${TITLES.summary}( ·|$)`) });
    await rail.click();
    const peek = workspace(page).locator('[data-dock-floating="summary"]');
    await expect(peek).toBeVisible();

    await groupOf(page, TITLES.trend).getByRole('tab', { name: TITLES.trend, exact: true }).hover();
    await page.mouse.down();
    try {
      await expect(peek).toHaveCount(0);
      await expect(rail).toHaveAttribute('aria-expanded', 'false');
      await evidence(page, testInfo, 'workspace-fit-grid-tab-dismisses-peek');
    } finally {
      await page.mouse.up();
    }
  });

  const storedCyclePreference = (page: Page) => page.evaluate(() => {
    const value = Object.entries(localStorage)
      .find(([key]) => /^platform:workspace:preference:v2:\["(?:[^"\\]|\\.)*","cycle-time","drilldown"\]$/.test(key))?.[1];
    return value ? JSON.parse(value) as { layout?: { mode?: string }; panels?: Record<string, { place?: { at?: string } }> } : null;
  });

  for (const action of ['peek click', 'press', 'off-tab release', 'drop', 'Escape'] as const) {
    test(`fit grid selects an inactive tab on mouse ${action}`, async ({ page }) => {
      await page.goto(CYCLE);
      await workspaceReady(page);
      const grid = workspace(page);
      const tabs = grid.locator('[data-dock-group]:not([data-dock-floating])').getByRole('tab');
      const inactive = tabs.and(grid.locator('[aria-selected="false"]')).first();
      await expect(inactive).toBeVisible();
      const id = await inactive.getAttribute('data-tab-panel-id');
      const source = tabs.and(grid.locator(`[data-tab-panel-id="${id}"]`));
      const peek = grid.locator('[data-dock-floating="summary"]');
      if (action === 'peek click') {
        await groupOf(page, TITLES.summary).getByRole('button', { name: `${TITLES.summary} 동작`, exact: true }).click();
        await page.getByRole('menuitem', { name: '왼쪽으로 접기', exact: true }).click();
        await expect.poll(async () => (await storedCyclePreference(page))?.panels?.summary?.place?.at).toBe('edge');
        await page.locator('[data-workspace-edge="left"]').getByRole('button', { name: new RegExp(`^${TITLES.summary}( ·|$)`) }).click();
        await expect(peek).toBeVisible();
      } else {
        await expect.poll(async () => (await storedCyclePreference(page))?.layout?.mode).toBe('fit');
      }
      await expect(source).toHaveAttribute('aria-selected', 'false');
      const writes = await page.evaluateHandle(() => {
        let count = 0;
        const original = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          original.call(this, key, value);
          if (this === localStorage && /^platform:workspace:preference:v2:\["(?:[^"\\]|\\.)*","cycle-time","drilldown"\]$/.test(key)) count++;
        };
        return () => count;
      });
      const box = (await source.boundingBox())!;
      const x = box.x + box.width / 2;
      const y = action === 'off-tab release' ? box.y + box.height - 1 : box.y + box.height / 2;
      if (action === 'peek click') {
        await page.mouse.click(x, y);
        await expect(peek).toHaveCount(0);
      } else {
        await page.mouse.move(x, y);
        await page.mouse.down();
        try {
          if (action === 'press' || action === 'drop') await expect(source).toHaveAttribute('aria-selected', 'true', { timeout: 3000 });
          if (action === 'off-tab release') await page.mouse.move(x, y + 3);
          if (action === 'drop' || action === 'Escape') {
            // Let activation persist while held so it is measured separately from the drop.
            if (action === 'drop') await expect.poll(() => writes.evaluate(read => read()), { timeout: 3000 }).toBe(1);
            const target = (await groupOf(page, TITLES.trend).boundingBox())!;
            await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 10 });
            await expect(grid.locator('[data-dock-landing]')).toBeVisible({ timeout: 5000 });
            if (action === 'Escape') await page.keyboard.press('Escape');
          }
        } finally {
          await page.mouse.up();
        }
      }
      await expect(source).toHaveAttribute('aria-selected', 'true', { timeout: 3000 });
      if (action === 'drop') await expect(groupOf(page, TITLES.trend).locator(`[role="tab"][data-tab-panel-id="${id}"]`)).toHaveCount(1, { timeout: 3000 });
      await expect.poll(() => writes.evaluate(read => read()), { timeout: 3000 }).toBe(action === 'drop' ? 2 : 1);
    });
  }

  test('화면 맞춤에서 펼쳐 보기를 닫은 누름으로 격자 탭을 옮긴다', async ({ page }, testInfo) => {
    await page.goto(CYCLE);
    await workspaceReady(page);
    await groupOf(page, TITLES.summary).getByRole('button', { name: `${TITLES.summary} 동작`, exact: true }).click();
    await page.getByRole('menuitem', { name: '왼쪽으로 접기', exact: true }).click();
    await expect.poll(async () => (await storedCyclePreference(page))?.panels?.summary?.place?.at).toBe('edge');
    const rail = page.locator('[data-workspace-edge="left"]').getByRole('button', { name: new RegExp(`^${TITLES.summary}( ·|$)`) });
    await rail.click();
    const peek = workspace(page).locator('[data-dock-floating="summary"]');
    await expect(peek).toBeVisible();

    const target = groupOf(page, TITLES.distribution);
    const box = (await target.boundingBox())!;
    const writes = await page.evaluateHandle(() => {
      const writes: string[] = [];
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        original.call(this, key, value);
        if (this === localStorage && /^platform:workspace:preference:v2:\["(?:[^"\\]|\\.)*","cycle-time","drilldown"\]$/.test(key)) writes.push(value);
      };
      return writes;
    });
    await groupOf(page, TITLES.trend).getByRole('tab', { name: TITLES.trend, exact: true }).hover();
    await page.mouse.down();
    try {
      await expect(peek).toHaveCount(0);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 15 });
      await expect(workspace(page).locator('[data-dock-landing]')).toBeVisible({ timeout: 5000 });
      await evidence(page, testInfo, 'workspace-fit-grid-tab-moves-after-dismissing-peek');
    } finally {
      await page.mouse.up();
    }
    await expect(target.getByRole('tab', { name: TITLES.trend, exact: true })).toHaveCount(1);
    await expect.poll(() => writes.evaluate(record => record.length)).toBe(1);
  });

  test('좁은 탭 줄의 빈 곳을 끌면 묶음 전체가 이동한다', async ({ page }, testInfo) => {
    await page.goto(CYCLE);
    await workspaceReady(page);
    const source = groupOf(page, TITLES.distribution);
    const header = source.locator('.dv-tabs-and-actions-container');
    await expect(source.getByRole('tab')).toHaveCount(2);
    await header.evaluate(element => { element.style.width = '200px'; });
    await expect(header.locator('[data-dock-grip-icon]:visible')).toHaveCount(0, { timeout: 5000 });
    const strip = header.locator('.dv-void-container');
    const hit = await strip.evaluate(element => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return {
        width,
        mark: getComputedStyle(element, '::before').content,
        hittable: document.elementFromPoint(x + width / 2, y + height / 2) === element,
      };
    });
    expect(hit.width).toBeGreaterThan(0);
    expect(hit.mark).toBe('none');
    expect(hit.hittable).toBe(true);
    await evidence(page, testInfo, 'compact-group-move-hit-area');
    const from = (await strip.boundingBox())!;
    const target = groupOf(page, TITLES.trend);
    const to = (await target.boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 15 });
    await page.mouse.up();
    await expect(target.getByRole('tab')).toHaveCount(3);
    await expect(target.getByRole('tab', { name: TITLES.distribution })).toHaveCount(1);
    await expect(target.getByRole('tab', { name: TITLES.slow })).toHaveCount(1);
  });

  /** The plot the user sees: the canvas box clipped by every scrolling or clipping ancestor (a canvas can be taller than the window it sits in). */
  const visiblePlotBox = (page: Page) => workspace(page).getByRole('region', { name: TITLES.trend, exact: true }).locator('canvas').first().evaluate(canvas => {
    const box = canvas.getBoundingClientRect();
    let left = box.left; let right = box.right; let top = box.top; let bottom = box.bottom;
    for (let element = canvas.parentElement; element; element = element.parentElement) {
      const style = getComputedStyle(element);
      const clip = element.getBoundingClientRect();
      if (style.overflowX !== 'visible') { left = Math.max(left, clip.left); right = Math.min(right, clip.right); }
      if (style.overflowY !== 'visible') { top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom); }
    }
    return { width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
  });
  const visiblePlotHeight = async (page: Page) => (await visiblePlotBox(page)).height;

  test('기본 배치: 추세가 높이의 55% 이상(320px 이상)·가장 넓고 보이는 그림이 300px 이상이며, 막대를 펼치면 작업 영역이 520px 아래로 찌그러지지 않는다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await expandedBarsAtLoad(page);
    await page.goto(CYCLE);
    await workspaceReady(page);
    await collapseBars(page);

    const region = (await workspace(page).boundingBox())!;
    const trend = (await groupOf(page, TITLES.trend).boundingBox())!;
    expect(trend.height / region.height).toBeGreaterThanOrEqual(0.55);
    expect(trend.height).toBeGreaterThanOrEqual(320);
    // The trend takes the full workspace height and the widest column; the others stack in the narrower column beside it.
    for (const title of [TITLES.summary, TITLES.distribution]) expect(trend.width).toBeGreaterThan((await groupOf(page, title).boundingBox())!.width);
    expect(await visiblePlotHeight(page)).toBeGreaterThanOrEqual(300);
    expect(await mainScrolls(page)).toBe(false);
    await evidence(page, testInfo, 'workspace-balanced-1440x900');

    // The trend declares a 480 px minimum: Home on the separator beside it stops there, not at the global 240 px.
    const sideSeparator = workspace(page).getByRole('separator', { name: /^사이클타임 추세 · .+ 사이 너비$/ });
    await sideSeparator.focus();
    await page.keyboard.press('Home');
    await expect.poll(async () => (await groupOf(page, TITLES.trend).boundingBox())!.width).toBeGreaterThanOrEqual(479);

    await pinQueryEditor(page);
    await expandPageHead(page);
    const editor = page.getByRole('dialog', { name: '페이지 조건', exact: true });
    await expect(editor.getByTestId('page-filter-bar')).toBeVisible();
    await editor.getByRole('button', { name: '편집기 고정', exact: true }).click();
    // The fill body keeps 520 px (toolbar included): the page scrolls instead of crushing the workspace.
    await expect.poll(async () => (await page.locator('[data-panel-workspace]').boundingBox())!.height).toBeGreaterThanOrEqual(519.5);
    expect(await mainScrolls(page)).toBe(true);
    await evidence(page, testInfo, 'workspace-min-height-expanded-bars');
  });

  test('프리셋 전환·기본 배치·숨김·최대화는 조회를 다시 보내지 않는다', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(CYCLE);
    await workspaceReady(page);
    // Every query has answered once no status region is busy, so the request count read next is the settled baseline.
    await expect(page.locator('[role="status"][aria-busy="true"]')).toHaveCount(0);
    const before = await cycleRequests(page);
    expect(before).toBeGreaterThanOrEqual(3);

    await chooseWorkspacePreset(page, '집중');
    await expectWorkspacePreset(page, '집중');
    await chooseWorkspacePreset(page, '기본');
    await expectWorkspacePreset(page, '기본');
    await resetWorkspaceLayout(page);
    await page.getByRole('button', { name: `${TITLES.distribution} 동작` }).click();
    await page.getByRole('menuitem', { name: '숨기기' }).click();
    await expect(page.getByRole('tab', { name: TITLES.distribution })).toHaveCount(0);
    await page.getByRole('button', { name: '숨긴 패널 1' }).click();
    await page.getByRole('menuitem', { name: `${TITLES.distribution} 다시 보기` }).click();
    await expect(page.getByRole('tab', { name: TITLES.distribution })).toBeVisible();
    // Showing the panel again can leave another tab active in the trend's group; the maximize toggle belongs to the active tab.
    await groupOf(page, TITLES.trend).getByRole('tab', { name: TITLES.trend }).click();
    await groupOf(page, TITLES.trend).getByRole('button', { name: `${TITLES.trend} 최대화` }).click();
    await groupOf(page, TITLES.trend).getByRole('button', { name: '원래 크기로' }).click();
    await expect(groupOf(page, TITLES.trend).getByRole('button', { name: `${TITLES.trend} 최대화` })).toBeVisible();

    // Nothing happens: a wrongly sent query would show up as a new request, so give it time to arrive.
    await page.waitForTimeout(500);
    expect(await cycleRequests(page)).toBe(before);
  });

  test('추세 차트는 컨테이너를 따른다: 최대화하면 넓어지고 복원하면 원래 크기로 돌아온다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await expandedBarsAtLoad(page);
    await page.goto(CYCLE);
    await workspaceReady(page);
    await collapseBars(page);
    // Read the original only once the layout has settled after the bars collapse (the first ≥ 300 reading can still be growing).
    let original = { width: -1, height: -1 };
    await expect.poll(async () => {
      const previous = original;
      original = await visiblePlotBox(page);
      return original.height >= 300 && original.width > 0 && Math.abs(original.height - previous.height) < 0.5 && Math.abs(original.width - previous.width) < 0.5;
    }, { intervals: [200] }).toBe(true);

    await groupOf(page, TITLES.trend).getByRole('button', { name: `${TITLES.trend} 최대화` }).click();
    // One-row panel chrome already fills the workspace height, so maximize must grow width without shrinking height.
    await expect.poll(async () => (await visiblePlotBox(page)).width).toBeGreaterThan(original.width + 4);
    await expect.poll(async () => (await visiblePlotBox(page)).height).toBeGreaterThanOrEqual(original.height - 1);
    await evidence(page, testInfo, 'workspace-trend-maximized');
    await groupOf(page, TITLES.trend).getByRole('button', { name: '원래 크기로' }).click();
    await expect.poll(async () => {
      const restored = await visiblePlotBox(page);
      return Math.max(Math.abs(restored.width - original.width), Math.abs(restored.height - original.height));
    }).toBeLessThanOrEqual(4);
  });

  test('응답 배너가 떠도 작업 영역은 페이지 본문 안에 머물고 520px을 지킨다(배너 전후에는 main이 스크롤되지 않는다)', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await expandedBarsAtLoad(page);
    await page.goto(CYCLE);
    await workspaceReady(page);
    await collapseBars(page);
    const insideBody = async () => {
      const body = (await page.locator('[data-platform-page-content]').boundingBox())!;
      const box = (await page.locator('[data-panel-workspace]').boundingBox())!;
      return box.y >= body.y - 1 && box.y + box.height <= body.y + body.height + 1;
    };
    expect(await insideBody()).toBe(true);
    expect(await mainScrolls(page)).toBe(false);

    await setScenario(page, '서버 오류 (error)');
    await expect(page.getByRole('main').locator('[data-outcome-banner]')).toHaveCount(1);
    await expect.poll(() => insideBody()).toBe(true);
    // The banner is the thin strip on a fill page (#680), so the page does not scroll here either; the workspace must not shrink.
    // Measured on the fill root (toolbar + dock), the element the minimum applies to; the named dock region excludes the toolbar.
    expect((await page.locator('[data-panel-workspace]').boundingBox())!.height).toBeGreaterThanOrEqual(519.5);
    await evidence(page, testInfo, 'workspace-with-banner');

    await setScenario(page, '정상');
    await expect(page.getByRole('main').locator('[data-outcome-banner]')).toHaveCount(0);
    await expect.poll(() => insideBody()).toBe(true);
    expect(await mainScrolls(page)).toBe(false);
  });

  test('겹친 두 팝업은 Esc 한 번에 맨 위 하나만 닫힌다 (#4835)', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await expandedBarsAtLoad(page);
    await page.goto(CYCLE);
    await workspaceReady(page);
    await collapseBars(page);
    const trigger = page.getByRole('button', { name: '응답 시나리오', exact: true });
    const query = page.getByRole('dialog', { name: '조회 조건', exact: true });
    await trigger.click();
    const choice = page.getByRole('radio', { name: '서버 오류 (error)' });
    await choice.click();
    // The switch rebuilds the screen, and the editor whose stored choice is open comes back above the scenario popover.
    await expect(query).toBeVisible();
    await expect(choice).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(query).toHaveCount(0);
    await nextFrames(page);
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(choice).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(trigger).toBeFocused();
  });

  test('마우스로 끈 패널 경계 크기는 저장되고 새로고침 뒤에도 남는다 (#754)', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(CYCLE);
    const stored = async () => (await page.evaluate(() => Object.entries(localStorage) // O-1 owner decision
      .filter(([key]) => /^platform:workspace:preference:v2:\["(?:[^"\\]|\\.)*","cycle-time","drilldown"\]$/.test(key)))) // O-1 owner decision
      .map(([key, value]) => storedPercent({ getItem: () => value }, key)!); // O-1 owner decision
    await workspaceReady(page);
    // workspaceReady switches the fresh (stacked) workspace to fit; the preference is written 300 ms after each change while the
    // layout settles. Clearing before the last write let it land after the clear on a slow runner, so the empty check saw it:
    // clear only once the stored value has held for longer than one write delay.
    let last = '';
    await expect.poll(async () => {
      const now = JSON.stringify(await stored());
      const settled = now === last && now !== '[]';
      last = now;
      return settled;
    }, { message: 'the fit-mode preference stops changing before the clear', intervals: [400], timeout: 10_000 }).toBe(true);
    await page.evaluate(() => { Object.keys(localStorage).filter(key => key.startsWith('platform:workspace:preference:v2:')).forEach(key => { localStorage.removeItem(key); }); }); // O-1 owner decision
    expect(await stored()).toEqual([]);
    const before = await verticalSash(workspace(page));
    await dragSashBy(page, before.sash, 120);
    // The engine places the sash by its minimum sizes and px rounding, not exactly under the pointer: compare with where it landed.
    const dragged = (await before.sash.boundingBox())!;
    expect(dragged.x - before.box.x).toBeGreaterThan(60);
    // The preference is written 300 ms after the change.
    await expect.poll(async () => (await stored()).length).toBe(1);
    expect(JSON.stringify((await stored())[0]!.layout)).toContain('sizes');
    await page.reload();
    await workspaceReady(page);
    const after = await verticalSash(workspace(page));
    expect(Math.abs(after.box.x - dragged.x)).toBeLessThanOrEqual(8);
  });

  test('프리셋과 숨긴 패널은 브라우저에 기억되어 새로고침 뒤에도 같다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(CYCLE);
    await workspaceReady(page);
    await chooseWorkspacePreset(page, '집중');
    // `집중` puts summary, distribution and slow in one tab group; the group's menu acts on its active tab.
    await page.getByRole('tab', { name: TITLES.distribution }).click();
    await page.getByRole('button', { name: `${TITLES.distribution} 동작` }).click();
    await page.getByRole('menuitem', { name: '숨기기' }).click();
    await expect(page.getByRole('button', { name: '숨긴 패널 1' })).toBeEnabled();
    const stored = async () => (await page.evaluate(() => Object.entries(localStorage) // O-1 owner decision
      .filter(([key]) => /^platform:workspace:preference:v2:\["(?:[^"\\]|\\.)*","cycle-time","drilldown"\]$/.test(key)))) // O-1 owner decision
      .map(([key, value]) => storedPercent({ getItem: () => value }, key)!); // O-1 owner decision
    // The preference is written 300 ms after the change.
    await expect.poll(stored).toMatchObject([{ preset: 'focus', hidden: ['distribution'] }]);

    await page.reload();
    await expect(workspace(page)).toBeVisible();
    await expectWorkspacePreset(page, '집중');
    await expect(page.getByRole('button', { name: '숨긴 패널 1' })).toBeEnabled();
    await expect(page.getByRole('tab', { name: TITLES.distribution })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: TITLES.slow })).toBeVisible();
    expect(await stored()).toMatchObject([{ preset: 'focus', hidden: ['distribution'] }]);
    await evidence(page, testInfo, 'workspace-preference-restored');
  });

  const cyclePane = () => sheetScreen('cycle-time', `v=1&scopeId=MEM&roomNames=PHOTO&${PERIOD}`);
  const productivityPane = () => sheetScreen('productivity-overview', `v=1&scopeId=MEM&roomNames=ETCH&${PERIOD}`);
  async function seedTabDockWorkspace(page: Page) {
    await page.addInitScript(filterKey => { localStorage.setItem(filterKey, 'true'); }, browserPreferenceKey('page-filter-collapsed', 'cycle-time'));
    await seedSavedSheets(page, [savedSheet('ws', '작업 영역', [
      cyclePane(),
      productivityPane(),
      sheetScreen('equipment-master', `v=1&scopeId=MEM&${PERIOD}`),
    ], {
      tree: sheetSplit('row', [sheetGroup('p0'), sheetSplit('column', [sheetGroup('p1'), sheetGroup('p2')])]),
    })]);
  }

  /** Drags like a person (press, stepped move, small moves over the target, release); the board's `dragTab` takes board tabs only. */
  async function dragLike(page: Page, source: Locator, target: Locator, position: { x: number; y: number }) {
    await holdDragOver(page, source, target, position);
    await page.mouse.up();
  }

  async function holdDragOver(page: Page, source: Locator, target: Locator, position: { x: number; y: number }) {
    await source.scrollIntoViewIfNeeded();
    const from = (await source.boundingBox())!;
    const box = (await target.boundingBox())!;
    const x = box.x + position.x;
    const y = box.y + position.y;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 8 });
    for (let i = 0; i < 6; i++) {
      await nextFrames(page);
      await page.mouse.move(x + (i % 2 === 0 ? -2 : 2), y);
    }
  }

  const nativeOverlay = (page: Page) => workspace(page).locator('[data-dock-native-target]:not([hidden])');

  test('화면 맞춤에서 빈 머리 영역을 끌면 묶음 전체가 옮겨지고 새로고침 뒤에도 남는다', async ({ page }, testInfo) => {
    await page.goto(CYCLE);
    await workspaceReady(page);
    const source = groupOf(page, TITLES.distribution);
    const target = groupOf(page, TITLES.trend);
    const body = target.locator('.dv-content-container');
    const grip = source.locator('.dv-void-container');
    await expect(source.getByRole('tab')).toHaveCount(2);
    await expect(target.getByRole('tab')).toHaveCount(1);
    await expect.poll(() => grip.evaluate(element => getComputedStyle(element, '::before').content)).toBe('""');
    const bounds = (await body.boundingBox())!;
    await dragLike(page, grip, body, { x: bounds.width / 2, y: bounds.height / 2 });
    const expectMerged = async () => {
      await expect(target.getByRole('tab', { name: TITLES.distribution, exact: true })).toBeVisible();
      await expect(target.getByRole('tab', { name: TITLES.slow, exact: true })).toBeVisible();
    };
    await expectMerged();
    const stored = () => page.evaluate(() => {
      const value = Object.entries(localStorage).find(([key]) => /^platform:workspace:preference:v2:\["(?:[^"\\]|\\.)*","cycle-time","drilldown"\]$/.test(key))?.[1];
      return value ? JSON.parse(value).layout : null;
    });
    await expect.poll(stored).toMatchObject({
      mode: 'fit',
      root: { children: expect.arrayContaining([{ type: 'group', panels: ['trend', 'distribution', 'slow'], active: expect.any(String) }]) },
    });
    await page.reload();
    await expect(page.locator('[data-panel-workspace]')).toHaveAttribute('data-workspace-mode', 'fit');
    await expectMerged();
    await evidence(page, testInfo, 'workspace-fit-group-drag-reloaded');
  });

  test('화면 맞춤에서 묶음 끌기를 취소하면(Esc) 엔진 미리보기가 사라진다', async ({ page }) => {
    await page.goto(CYCLE);
    await workspaceReady(page);
    const source = groupOf(page, TITLES.distribution);
    const target = groupOf(page, TITLES.trend);
    const body = target.locator('.dv-content-container');
    await expect(source.getByRole('tab')).toHaveCount(2);
    const bounds = (await body.boundingBox())!;
    await holdDragOver(page, source.locator('.dv-void-container'), body, { x: bounds.width / 2, y: bounds.height / 2 });
    await expect(nativeOverlay(page)).toBeVisible();
    await expect(workspace(page).locator('[data-dock-landing]')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(nativeOverlay(page)).toHaveCount(0);
    await page.mouse.up();
    await expect(source.getByRole('tab')).toHaveCount(2);
    await expect(target.getByRole('tab')).toHaveCount(1);
  });

  test('화면 맞춤에서 띄운 패널의 탭을 격자로 끌어 놓을 수 있다', async ({ page }, testInfo) => {
    await page.goto(CYCLE);
    await workspaceReady(page);
    await groupOf(page, TITLES.summary).getByRole('button', { name: `${TITLES.summary} 동작`, exact: true }).click();
    await page.getByRole('menuitem', { name: '띄우기', exact: true }).click();
    const floating = workspace(page).locator('[data-dock-floating="summary"]');
    const tab = groupOf(page, TITLES.summary).getByRole('tab', { name: TITLES.summary, exact: true });
    // The float opens over the left-hand group. The right-hand body also clears the dock's outer-edge drop zone.
    const target = groupOf(page, TITLES.distribution);
    const body = target.locator('.dv-content-container');
    const bounds = (await body.boundingBox())!;
    await expect(floating).toBeVisible();
    await dragLike(page, tab, body, { x: bounds.width / 2, y: bounds.height / 2 });
    await expect(floating).toHaveCount(0);
    await expect(target.getByRole('tab', { name: TITLES.summary, exact: true })).toBeVisible();
    await evidence(page, testInfo, 'workspace-fit-floating-tab-redocked');
  });

  test('화면 맞춤에서 격자 탭을 끌면 포인터 미리보기만 나타난다', async ({ page }) => {
    await page.goto(CYCLE);
    await workspaceReady(page);
    const target = groupOf(page, TITLES.trend);
    const body = target.locator('.dv-content-container');
    const bounds = (await body.boundingBox())!;
    const source = workspace(page).getByRole('tab', { name: TITLES.distribution, exact: true });
    await holdDragOver(page, source, body, { x: bounds.width / 2, y: bounds.height / 2 });
    await expect(workspace(page).locator('[data-dock-landing]')).toBeVisible();
    await expect(nativeOverlay(page)).toHaveCount(0);
    await page.mouse.up();
    await expect(target.getByRole('tab', { name: TITLES.distribution, exact: true })).toBeVisible();
    await expect(target.getByRole('tab', { name: TITLES.slow, exact: true })).toHaveCount(0);
  });

  test('끌기를 취소하면(Esc) 놓을 자리 미리보기가 바로 사라지고 배치는 그대로다 (#1158)', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto(CYCLE);
    await workspaceReady(page);
    const overlay = workspace(page).locator('[data-dock-landing]');
    const tabs = () => workspace(page).getByRole('tab').evaluateAll(items => items.map(item => item.textContent?.trim()));
    const before = await tabs();
    const source = page.getByRole('tab', { name: TITLES.slow });
    const target = groupOf(page, TITLES.trend);
    await source.scrollIntoViewIfNeeded();
    const from = (await source.boundingBox())!;
    const body = (await target.locator('.dv-content-container').boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(body.x + body.width / 2, body.y + body.height / 2, { steps: 8 });
    await expect(overlay).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(overlay).toHaveCount(0);
    await page.mouse.up();
    await expect(workspace(page).locator('[data-dock-gesturing]')).toHaveCount(0);
    await expect(nativeOverlay(page)).toHaveCount(0);
    expect(await tabs()).toEqual(before);
  });

  test('중첩 끌기는 거절된다: 칸 안 작업 영역의 탭은 탭 dock 띠나 다른 칸으로 옮겨지지 않는다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await seedTabDockWorkspace(page);
    await openSavedSheet(page, 'ws', trendPlot(page));
    await expect(workspace(page)).toBeVisible();

    const outerDock = page.locator('[data-pane-dock]');
    const outerTab = (id: string) => outerDock.locator(`[role="tab"][data-tab-panel-id="${id}"]`);
    const outerGroup = (id: string) => outerDock.locator('.dv-groupview').filter({ has: page.locator(`[role="tab"][data-tab-panel-id="${id}"]`) });
    const outerTabIds = () => outerDock.locator('[role="tab"][data-tab-panel-id]').evaluateAll(tabs => tabs.map(tab => tab.getAttribute('data-tab-panel-id')));
    const innerTabLabels = () => workspace(page).getByRole('tab').evaluateAll(tabs => tabs.map(tab => tab.textContent?.trim()));
    const stored = () => page.evaluate(() => JSON.stringify(Object.entries(localStorage)
      .filter(([key]) => key.startsWith('platform:board:v2:') || key.startsWith('platform:workspace:preference:v2:')).sort(([a], [b]) => a.localeCompare(b)))); // O-1 owner decision
    await expect(outerTab('p0')).toBeAttached();
    await expect(outerTab('p1')).toBeAttached();
    // Nothing happens: let the debounced layout saves (300 ms) land, so the snapshot holds the settled state.
    await page.waitForTimeout(600);
    const snapshot = { stored: await stored(), outer: await outerTabIds(), inner: await innerTabLabels() };
    expect(snapshot.outer).toHaveLength(3);
    expect(snapshot.inner.length).toBeGreaterThanOrEqual(2);
    await expect(outerGroup('p0')).toHaveCount(1);
    await expect(outerGroup('p1')).toHaveCount(1);

    const innerTab = workspace(page).getByRole('tab', { name: TITLES.trend });
    const sideCard = tabPane(page, 1);
    const sideBox = (await sideCard.boundingBox())!;
    // onto the other pane's tab, onto the middle and the right edge of the other pane, onto this pane's own outer tab
    await dragLike(page, innerTab, outerTab('p1'), { x: 10, y: 10 });
    await dragLike(page, innerTab, sideCard, { x: sideBox.width / 2, y: sideBox.height / 2 });
    await dragLike(page, innerTab, sideCard, { x: sideBox.width - 6, y: sideBox.height / 2 });
    await dragLike(page, innerTab, outerTab('p0'), { x: 10, y: 10 });
    // Nothing happens: the refused drops change no state, so there is nothing to poll for; give a wrongly accepted one time to show.
    await page.waitForTimeout(600);

    expect(await outerTabIds()).toEqual(snapshot.outer);
    expect(await innerTabLabels()).toEqual(snapshot.inner);
    expect(await stored()).toBe(snapshot.stored);
    await expect(outerGroup('p0')).toHaveCount(1);
    await expect(outerGroup('p1')).toHaveCount(1);
    await expect(workspace(page)).toHaveCount(1);
    await evidence(page, testInfo, 'tab-dock-nested-drag-refused');
  });
});

// #686 (ADR-0077, 06 §12.8): the workspace's second height mode. Written by the worker, who cannot run E2E: the host runs it first and derives the
// numeric tolerances from browser measurements (`ROUNDING` is a placeholder for the engine's pixel rounding, not a measurement).
test.describe('작업 영역 아래로 쌓기 (#686, 06 §12.8)', () => {

  const CYCLE = `/mars/cycle-time?v=1&scopeId=MEM&roomNames=PHOTO&${PERIOD}`;
  const STORE = /^platform:workspace:preference:v2:\["(?:[^"\\]|\\.)*","cycle-time","drilldown"\]$/; // O-1 owner decision
  const TITLES = { summary: '사이클타임 요약', trend: '사이클타임 추세', distribution: '사이클타임 분포', slow: '느린 실행' } as const;
  const ROUNDING = 2;
  /** A row created from a panel takes that panel's `preferredHeight` plus the 40px strip (ADR-0130, cycle time's declarations). */
  const NEW_ROW = { summary: 400, distribution: 480 } as const;
  const STEP = 24;
  /** The engine's gap between two top-level rows; the workspace box is the rows' px plus one gap per boundary, so a row added or removed moves the height by its px and one gap. */
  const GAP = 6;

  const workspace = (page: Page) => page.getByRole('region', { name: '사이클타임 분석 영역', exact: true });
  const groupOf = (page: Page, title: string) => workspace(page).locator('.dv-groupview').filter({ has: page.getByRole('tab', { name: title }) });
  const rowSeparators = (page: Page) => workspace(page).locator('[data-dock-row-separator]');
  const dropStrip = (page: Page) => workspace(page).locator('[data-dock-drop-below]');
  const root = (page: Page) => page.locator('[data-panel-workspace]');
  /** The height mode lives in the toolbar's `⋯` menu (ADR-0130): the item of the open menu. */
  const modeRadio = (page: Page, name: '화면 맞춤' | '아래로 쌓기') => page.getByRole('menuitemradio', { name });
  const modeMenu = (page: Page) => workspaceHeight(page);
  /** Opens the menu if it is not open and returns the item. */
  async function modeItem(page: Page, name: '화면 맞춤' | '아래로 쌓기') {
    if (!(await modeRadio(page, name).isVisible())) await modeMenu(page).click();
    return modeRadio(page, name);
  }
  async function chooseMode(page: Page, name: '화면 맞춤' | '아래로 쌓기') {
    await (await modeItem(page, name)).click();
    await layoutMenuClosed(page);
  }
  const mainScrolls = (page: Page) => page.locator('#platform-main').evaluate(element => element.scrollHeight > element.clientHeight + 1);
  const heightOf = async (locator: Locator) => (await locator.boundingBox())!.height;
  const rowPx = (page: Page) => rowSeparators(page).evaluateAll(items => items.map(item => Number(item.getAttribute('aria-valuenow'))));
  const bound = (page: Page, index: number, name: 'aria-valuemin' | 'aria-valuemax') => rowSeparators(page).nth(index).getAttribute(name).then(Number);
  const stored = async (page: Page) => (await page.evaluate(pattern => Object.entries(localStorage).filter(([key]) => new RegExp(pattern).test(key)), STORE.source)) // O-1 owner decision
    .map(([key, value]) => storedPercent({ getItem: () => value }, key)!); // O-1 owner decision
  /**
   * The stored row heights inside each separator's range. A height the person did not drag is stored whole and drawn no higher than the
   * visible area (06 §12.8, #3660), so the stored number can be higher than the drawn one.
   */
  const storedInRange = async (page: Page) => {
    const ranges = await rowSeparators(page).evaluateAll(items => items.map(item => [Number(item.getAttribute('aria-valuemin')), Number(item.getAttribute('aria-valuemax'))] as const));
    const rows: number[] | undefined = (await stored(page))[0]?.rows;
    return rows?.map((px, index) => Math.max(ranges[index]![0], Math.min(px, ranges[index]![1])));
  };
  const cycleRequests = (page: Page) => page.evaluate(() => performance.getEntriesByName('platform:mock-menu-query')
    .filter(entry => /^analytics\.cycle\.(kpi|trend|dist|slow)$/.test(String((entry as PerformanceMark).detail?.endpoint))).length);
  const near = (actual: number, expected: number, tolerance = ROUNDING) => Math.abs(actual - expected) <= tolerance;

  /** `inPane`: a board pane is too narrow for the KPI strip to show, so readiness rests on the workspace and the trend chart. */
  async function ready(page: Page, { inPane = false } = {}) {
    await expect(workspace(page)).toBeVisible();
    if (!inPane) await expect(page.getByTestId('cycle-kpi')).toBeVisible();
    await expect(page.getByRole('img', { name: /^사이클타임 추세/ })).toBeVisible();
  }
  /** The `세로` preset first (one question per row), then the mode: multi-row assertions never depend on a default preset. */
  async function openStack(page: Page, preset: '세로' | '기본' | '집중' = '세로') {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(CYCLE);
    await ready(page);
    await chooseWorkspacePreset(page, preset);
    await chooseMode(page, '아래로 쌓기');
    await expect(root(page)).toHaveAttribute('data-workspace-mode', 'stack');
    await expect(rowSeparators(page).first()).toBeVisible();
  }
  async function startMouseDrag(page: Page, source: Locator) {
    await source.scrollIntoViewIfNeeded();
    await source.evaluate(element => {
      element.ownerDocument.addEventListener('dragstart', () => {
        element.setAttribute('data-test-drag-started', '');
      }, { capture: true, once: true });
    });
    const from = (await source.boundingBox())!;
    const x = from.x + from.width / 2;
    const y = from.y + from.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 30, y + 30, { steps: 6 });
    await expect(source).toHaveAttribute('data-test-drag-started', '');
  }
  /** Drags like a person (press, stepped move, small moves over the target, release). */
  async function dragLike(page: Page, source: Locator, target: Locator, position: { x: number; y: number }) {
    await target.scrollIntoViewIfNeeded();
    await source.scrollIntoViewIfNeeded();
    const from = (await source.boundingBox())!;
    const box = (await target.boundingBox())!;
    const x = box.x + position.x;
    const y = box.y + position.y;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 8 });
    for (let i = 0; i < 6; i++) {
      await nextFrames(page);
      await page.mouse.move(x + (i % 2 === 0 ? -2 : 2), y);
    }
    await page.mouse.up();
  }

  test('아래로 쌓기로 바꾸면 줄이 px 높이를 갖고 페이지가 스크롤되며, 화면 맞춤으로 돌아오면 고정 높이로 돌아온다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(CYCLE);
    await ready(page);
    await chooseWorkspacePreset(page, '세로');
    // A fresh session starts stacked (ADR-0130): fit first.
    await chooseMode(page, '화면 맞춤');
    await expect(root(page)).toHaveAttribute('data-workspace-mode', 'fit');
    await expect(page.locator('[data-platform-page]')).toHaveClass(/(^|\s)h-full(\s|$)/);
    const requests = await cycleRequests(page);
    const fitHeight = await heightOf(root(page));

    await chooseMode(page, '아래로 쌓기');
    await expect(root(page)).toHaveAttribute('data-workspace-mode', 'stack');
    await expect(page.locator('[data-platform-page]')).not.toHaveClass(/(^|\s)h-full(\s|$)/);
    await expect(rowSeparators(page)).toHaveCount(3);
    const rows = await rowPx(page);
    expect(rows.every(px => px >= 200)).toBe(true);
    // Natural flow: the main area scrolls by itself, with nothing injected to make room.
    expect(await mainScrolls(page)).toBe(true);
    expect(await heightOf(root(page))).toBeGreaterThan(fitHeight);
    await expect(dropStrip(page)).toHaveCount(0);
    await evidence(page, testInfo, 'workspace-stack-scrolls');

    await chooseMode(page, '화면 맞춤');
    await expect(root(page)).toHaveAttribute('data-workspace-mode', 'fit');
    await expect(page.locator('[data-platform-page]')).toHaveClass(/(^|\s)h-full(\s|$)/);
    await expect(rowSeparators(page)).toHaveCount(0);
    await expect(dropStrip(page)).toHaveCount(0);
    // Nothing happens: switching the height mode must not re-query; give a wrongly sent query time to arrive.
    await page.waitForTimeout(500);
    expect(await cycleRequests(page)).toBe(requests);
  });

  test('쌓기에서도 페이지 머리 접기와 얇은 응답 띠는 그대로다(#680)', async ({ page }) => {
    await openStack(page);
    await expect(pageConditions(page)).toHaveCount(1);
    await expandPageHead(page);
    await expect(pageConditions(page)).toHaveAttribute('aria-expanded', 'true');
    await setScenario(page, '서버 오류 (error)');
    const strip = page.getByRole('main').getByRole('group', { name: '위젯 상태 요약' });
    await expect(strip).toHaveAttribute('data-outcome-compact', 'true');
    await expect(strip.getByText('서버 오류 ·', { exact: true })).toBeVisible();
    await expect(root(page)).toHaveAttribute('data-workspace-mode', 'stack');
  });

  test('경계를 끌면 위 줄만 바뀐다: 아래 줄은 px를 지키고(끄는 도중에도) 작업 영역이 같은 만큼 늘어난다', async ({ page }, testInfo) => {
    await openStack(page);
    const before = await rowPx(page);
    const total = await heightOf(root(page));
    const lower = [groupOf(page, TITLES.summary), groupOf(page, TITLES.slow)];
    const lowerBefore = await Promise.all(lower.map(heightOf));
    // Centre the boundary in the viewport first: the query bar starts expanded, so the workspace begins below the fold.
    await rowSeparators(page).first().evaluate(element => element.scrollIntoView({ block: 'center' }));
    const sample = (await rowSeparators(page).first().boundingBox())!;
    const x = sample.x + sample.width / 2;
    const y = sample.y + sample.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    // Every pointer step, not only the release: the rows the user did not touch never dip while the engine catches up (no 6–9 px wobble). The
    // rendered `.dv-groupview` heights are sampled, not only the separators' px: the engine's own gap between rows once moved them by 2–5 px (UX-2).
    // Failures name the step, the baseline and every sample so far (#723): a flake here shows the heights instead of `expected true`.
    const samples: { step: number; heights: number[] }[] = [];
    for (let step = 1; step <= 12; step++) {
      await page.mouse.move(x, y + step * 10);
      const heights = await Promise.all(lower.map(heightOf));
      samples.push({ step, heights });
      heights.forEach((height, index) => {
        expect(near(height, lowerBefore[index]!, 1), `step ${step} index ${index}: ${height} vs ${lowerBefore[index]} (baseline ${JSON.stringify(lowerBefore)}, samples ${JSON.stringify(samples)})`).toBe(true);
      });
    }
    await page.mouse.up();
    await expect.poll(async () => (await rowPx(page))[0]).toBeGreaterThan(before[0]! + 100);
    const after = await rowPx(page);
    expect(near(after[0]!, before[0]! + 120, 3)).toBe(true);
    expect(after.slice(1)).toEqual(before.slice(1));
    expect(near(await heightOf(root(page)), total + (after[0]! - before[0]!), 3)).toBe(true);
    // And after the release, once the engine has settled on the final shares.
    await expect.poll(async () => (await Promise.all(lower.map(heightOf))).every((height, index) => near(height, lowerBefore[index]!, 1))).toBe(true);
    await evidence(page, testInfo, 'workspace-stack-resized');

    // The minimum stops the drag upward.
    const min = await bound(page, 0, 'aria-valuemin');
    await rowSeparators(page).first().evaluate(element => element.scrollIntoView({ block: 'center' }));
    const box = (await rowSeparators(page).first().boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y - 900, { steps: 12 });
    await page.mouse.up();
    await expect.poll(async () => (await rowPx(page))[0]).toBe(min);
  });

  test('키보드: 방향키 ±24px, Home은 최소, End는 최대이고 aria-valuenow는 px이다. 마지막 줄 아래 경계도 같다', async ({ page }) => {
    await openStack(page);
    const separators = rowSeparators(page);
    await expect(separators).toHaveCount(3);
    for (const index of [0, 2]) {
      const separator = separators.nth(index);
      await expect(separator).toHaveAttribute('aria-orientation', 'horizontal');
      const start = (await rowPx(page))[index]!;
      await separator.focus();
      await page.keyboard.press('ArrowDown');
      await expect.poll(async () => (await rowPx(page))[index]).toBe(start + STEP);
      await page.keyboard.press('ArrowUp');
      await expect.poll(async () => (await rowPx(page))[index]).toBe(start);
      await page.keyboard.press('Home');
      await expect.poll(async () => (await rowPx(page))[index]).toBe(await bound(page, index, 'aria-valuemin'));
      await page.keyboard.press('End');
      const max = await bound(page, index, 'aria-valuemax');
      await expect.poll(async () => (await rowPx(page))[index]).toBe(max);
      // The maximum is one screen of the main area less the sticky page head, never the percent range.
      expect(max).toBeLessThanOrEqual(900);
      expect(max).toBeGreaterThan(300);
    }
  });

  test('줄이 하나뿐이어도 그 줄 아래 경계가 있고 같은 방식으로 움직인다(집중 프리셋)', async ({ page }) => {
    await openStack(page, '집중');
    await expect(rowSeparators(page)).toHaveCount(1);
    const start = (await rowPx(page))[0]!;
    await rowSeparators(page).first().focus();
    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await rowPx(page))[0]).toBe(start + STEP);
  });

  test('아래 새 줄로 옮기기: 줄이 하나 늘고 작업 영역이 패널 선호 높이만큼 자라며 다른 줄은 그대로다. 마지막 줄에 혼자 있으면 항목이 없다', async ({ page }) => {
    await openStack(page);
    const before = await rowPx(page);
    const total = await heightOf(root(page));
    await groupOf(page, TITLES.summary).getByRole('button', { name: `${TITLES.summary} 동작` }).click();
    await page.getByRole('menuitem', { name: '아래 새 줄로 옮기기' }).click();
    await expect(rowSeparators(page)).toHaveCount(4);
    const after = await rowPx(page);
    expect(after.slice(0, 3)).toEqual(before);
    expect(near(after[3]!, NEW_ROW.summary, 1)).toBe(true);
    expect(near(await heightOf(root(page)), total + after[3]! + GAP, 3)).toBe(true);
    await groupOf(page, TITLES.summary).getByRole('button', { name: `${TITLES.summary} 동작` }).click();
    await expect(page.getByRole('menuitem', { name: '숨기기' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: '아래 새 줄로 옮기기' })).toHaveCount(0);
  });

  test('숨기면 그 줄이 사라지고 작업 영역이 그 px만큼 줄며 다른 줄은 그대로다', async ({ page }) => {
    await openStack(page);
    const before = await rowPx(page);
    const total = await heightOf(root(page));
    await groupOf(page, TITLES.slow).getByRole('button', { name: `${TITLES.slow} 동작` }).click();
    await page.getByRole('menuitem', { name: '숨기기' }).click();
    await expect(rowSeparators(page)).toHaveCount(2);
    const after = await rowPx(page);
    expect(after).toEqual(before.slice(0, 2));
    expect(near(await heightOf(root(page)), total - before[2]! - GAP, 3)).toBe(true);
  });

  test('탭을 끌 때만 아래 띠가 나타나고, 놓으면 새 마지막 줄이 된다', async ({ page }, testInfo) => {
    await openStack(page);
    const before = await rowPx(page);
    // Nothing happens: `openStack` chose the preset and the mode already in use, which is no edit (#3660). Give a wrongly made 300 ms save time to land.
    await page.waitForTimeout(600);
    expect(await stored(page)).toEqual([]);
    const storedBefore = JSON.stringify(await stored(page));
    const total = await heightOf(root(page));
    await expect(dropStrip(page)).toHaveCount(0);

    // A single tab of this workspace: a real drag.
    // The page is taller than the screen, so the strip comes to the pointer: it sticks to the bottom of the visible area while a tab is dragged.
    const tab = workspace(page).getByRole('tab', { name: TITLES.distribution });
    await startMouseDrag(page, tab);
    await expect(dropStrip(page)).toBeVisible();
    await expect(dropStrip(page)).toHaveText('여기에 놓으면 아래에 새 줄');
    await expect(dropStrip(page)).toHaveClass(/sticky/);
    // #2508 C2: the strip overlays the box bottom and adds no flow height.
    expect(near(await heightOf(root(page)), total, ROUNDING)).toBe(true);
    const zone = (await dropStrip(page).boundingBox())!;
    await page.mouse.move(zone.x + 40, zone.y + 30, { steps: 8 });
    for (let i = 0; i < 6; i++) {
      await nextFrames(page);
      await page.mouse.move(zone.x + 40 + (i % 2 === 0 ? -2 : 2), zone.y + 30);
    }
    await page.mouse.up();
    await expect(dropStrip(page)).toHaveCount(0);
    await expect(rowSeparators(page)).toHaveCount(4);
    const after = await rowPx(page);
    expect(after.slice(0, 3)).toEqual(before);
    expect(near(after[3]!, NEW_ROW.distribution, 1)).toBe(true);
    expect(near(await heightOf(root(page)), total + after[3]! + GAP, 3)).toBe(true);
    await expect(workspace(page).getByRole('separator', { name: `${TITLES.distribution} 아래 높이` })).toBeVisible();
    await expect.poll(async () => JSON.stringify(await stored(page))).not.toBe(storedBefore);
    await expect.poll(() => stored(page)).toMatchObject([{ mode: 'stack', rows: after }]);
    await evidence(page, testInfo, 'workspace-stack-drop-below');
  });

  test('엔진 끌기로 탭을 첫 줄 위쪽 가장자리에 놓으면 새 첫 줄이 패널 선호 높이이고 나머지 줄은 px를 지킨다', async ({ page }) => {
    await openStack(page);
    // The default arrangement is not stored until an edit; an edited height also shows that the rows keep the user's px.
    await resizeFirstRow(page);
    await page.locator('#platform-main').evaluate(element => { element.scrollTo(0, 0); });
    const before = await rowPx(page);
    await expect.poll(() => stored(page)).toMatchObject([{ mode: 'stack', rows: before }]);
    // `세로`: rows [추세], [요약 | 분포], [느린 실행]. 요약 leaves a shared row, so that row stays (분포 alone) and keeps its px.
    const source = groupOf(page, TITLES.summary);
    await expect(source.getByRole('tab')).toHaveCount(1);
    const expected = [NEW_ROW.summary, ...before];
    const first = groupOf(page, TITLES.trend);
    // Both ends of the drag on screen, the target's top clear of the sticky page head.
    await page.locator('#platform-main').evaluate((element, delta) => { element.scrollTop += delta; }, (await first.boundingBox())!.y - 180);
    // The top edge of the first group's content area, just under its 40px tab strip.
    await dragLike(page, source.getByRole('tab'), first, { x: (await first.boundingBox())!.width / 2, y: 52 });
    await expect(rowSeparators(page)).toHaveCount(expected.length);
    const after = await rowPx(page);
    expect(after.length).toBe(expected.length);
    after.forEach((px, index) => { expect(near(px, expected[index]!, 1)).toBe(true); });
    await expect.poll(async () => (await stored(page))[0]?.rows).toEqual(after);
  });

  test('묶음 전체를 끌 때는 아래 띠가 나타나지 않는다(여러 탭 묶음의 빈 머리 영역)', async ({ page }) => {
    await openStack(page, '기본');
    const group = groupOf(page, TITLES.distribution);
    await expect(group.getByRole('tab')).toHaveCount(2);
    const rows = await rowPx(page);
    // Let the 300 ms layout save flush first, so the snapshot holds the stack state rather than the value before it.
    await expect.poll(() => stored(page)).toMatchObject([{ mode: 'stack' }]);
    await expect.poll(() => storedInRange(page)).toEqual(rows);
    const snapshot = JSON.stringify(await stored(page));
    await startMouseDrag(page, group.locator('.dv-void-container'));
    await expect(dropStrip(page)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    expect(await rowPx(page)).toEqual(rows);
    await expect(group.getByRole('tab')).toHaveCount(2);
    expect(JSON.stringify(await stored(page))).toBe(snapshot);
  });

  /** Grows the first row by two keyboard steps and waits for the debounced save. */
  async function resizeFirstRow(page: Page) {
    await rowSeparators(page).first().focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    const resized = await rowPx(page);
    await expect.poll(() => stored(page)).toMatchObject([{ mode: 'stack', preset: 'column', rows: resized }]);
    return resized;
  }

  // Four tests, not one: as one test they took 17 s of CI's 30 s budget and ran out of it on a slower runner (#3191). Check a change here with CI=1 and
  // `Emulation.setCPUThrottlingRate` 3: the single test failed 3 of 3 runs at 30 s, these stay under 19 s.
  test('저장: 새로고침 뒤에도 모드와 줄 높이가 같다', async ({ page }) => {
    await openStack(page);
    const resized = await resizeFirstRow(page);
    await page.reload();
    await ready(page);
    await expect(root(page)).toHaveAttribute('data-workspace-mode', 'stack');
    await expect(await modeItem(page, '아래로 쌓기')).toBeChecked();
    await page.keyboard.press('Escape');
    expect(await rowPx(page)).toEqual(resized);
  });

  test('기본 배치는 몇 번을 눌러도 높이가 쌓이지 않는다', async ({ page }) => {
    await openStack(page);
    const resized = await resizeFirstRow(page);
    await resetWorkspaceLayout(page);
    await expect.poll(async () => (await rowPx(page)).join()).not.toBe(resized.join());
    const reset = await rowPx(page);
    await resetWorkspaceLayout(page);
    await resetWorkspaceLayout(page);
    // Repeating the default layout must preserve the measured row heights.
    await expect.poll(() => rowPx(page)).toEqual(reset);
  });

  test('모드를 오가도 줄 높이가 같고 조회·마운트가 늘지 않는다', async ({ page }) => {
    await openStack(page);
    const before = await rowPx(page);
    const requests = await cycleRequests(page);
    await chooseMode(page, '화면 맞춤');
    await chooseMode(page, '아래로 쌓기');
    await chooseMode(page, '화면 맞춤');
    await chooseMode(page, '아래로 쌓기');
    await expect(root(page)).toHaveAttribute('data-workspace-mode', 'stack');
    await settleOn(() => rowPx(page), 'row heights settle after the mode round trip');
    const roundTrip = await rowPx(page);
    roundTrip.forEach((px, index) => { expect(near(px, before[index]!, 3)).toBe(true); });
    // Nothing happens: switching modes must not re-query; give a wrongly sent query time to arrive.
    await page.waitForTimeout(500);
    expect(await cycleRequests(page)).toBe(requests);
  });

  test('쌓기 중에 프리셋을 바꾸면 모드와 함께 저장된다', async ({ page }) => {
    await openStack(page);
    await chooseWorkspacePreset(page, '집중');
    await expect(rowSeparators(page)).toHaveCount(1);
    await expect.poll(() => stored(page)).toMatchObject([{ mode: 'stack', preset: 'focus' }]);
  });

  test('좁은 폭에서는 쌓기가 꺼지고(모드 라디오는 이유와 함께 비활성) 저장값은 그대로이며, 넓히면 돌아온다', async ({ page }) => {
    await openStack(page);
    // The default arrangement is not stored until an edit, and the narrow display must keep a stored value.
    const rows = await resizeFirstRow(page);
    await expect.poll(() => stored(page)).toMatchObject([{ mode: 'stack', rows }]);
    const snapshot = JSON.stringify(await stored(page));
    await page.setViewportSize({ width: 800, height: 900 });
    await expect(root(page)).toHaveAttribute('data-workspace-mode', 'fit');
    await expect(rowSeparators(page)).toHaveCount(0);
    await expect(await modeItem(page, '아래로 쌓기')).toHaveAttribute('aria-disabled', 'true');
    await expect(page.getByRole('menu').getByRole('group').filter({ has: modeRadio(page, '아래로 쌓기') })).toHaveAccessibleDescription('좁은 폭에서는 화면 맞춤으로 보입니다');
    await page.keyboard.press('Escape');
    // Nothing happens (kept wait): the narrow display must write nothing, so there is no state to poll for.
    await page.waitForTimeout(600);
    expect(JSON.stringify(await stored(page))).toBe(snapshot);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(root(page)).toHaveAttribute('data-workspace-mode', 'stack');
    expect(await rowPx(page)).toEqual(rows);
  });

  test('옆 화면과 함께 둘 때: 칸 본문이 스크롤되고 바깥 배치와 경계(퍼센트)는 그대로이며, 안쪽 끌기는 바깥 배치를 바꾸지 않는다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.addInitScript(filterKey => { localStorage.setItem(filterKey, 'true'); }, browserPreferenceKey('page-filter-collapsed', 'cycle-time'));
    const { key: boardStorageKey } = await seedSavedSheets(page, [savedSheet('ws', '작업 영역', [
      sheetScreen('cycle-time', `v=1&scopeId=MEM&roomNames=PHOTO&${PERIOD}`),
      sheetScreen('productivity-overview', `v=1&scopeId=MEM&roomNames=ETCH&${PERIOD}`),
      sheetScreen('equipment-master', `v=1&scopeId=MEM&${PERIOD}`),
    ], {
      tree: sheetSplit('row', [sheetSplit('column', [sheetGroup('p0'), sheetGroup('p1')]), sheetGroup('p2')], [65, 35]),
    })]);
    await openSavedSheet(page, 'ws', page.getByRole('img', { name: /^사이클타임 추세/ }));
    await ready(page, { inPane: true });
    const outerDock = page.locator('[data-pane-dock]');
    const boardKey = () => page.evaluate(storageKey => localStorage.getItem(storageKey), boardStorageKey);
    const outerTabIds = () => outerDock.locator('[role="tab"][data-tab-panel-id]').evaluateAll(tabs => tabs.map(tab => tab.getAttribute('data-tab-panel-id')));
    // The outer tab dock's own separators: those outside the workspace (the workspace's are row separators and its nested percent ones).
    const outerSeparators = () => outerDock.locator('[data-dock-separator]').evaluateAll(items => items
      .map(item => [item.getAttribute('aria-orientation'), item.getAttribute('aria-valuenow'), item.getAttribute('aria-valuemax')]));
    const outerBefore = await outerSeparators();
    expect(outerBefore.length).toBeGreaterThan(0);

    await tabPane(page, 0).getByRole('button', { name: '더보기', exact: true }).click();
    for (const name of ['세로', '아래로 쌓기']) {
      await page.getByRole('button', { name: '배치', exact: true }).click();
      const item = page.getByRole('menuitemradio', { name, exact: true });
      if ((await item.getAttribute('aria-checked')) !== 'true') await item.click();
      else await page.keyboard.press('Escape');
    }
    await page.keyboard.press('Escape');
    await expect(root(page)).toHaveAttribute('data-workspace-mode', 'stack');
    await expect(rowSeparators(page)).toHaveCount(3);
    expect(await mainScrolls(page)).toBe(true);
    const labels = await outerTabIds();
    const board = await boardKey();
    // A pane body is shorter than a row minimum, so a row may be pinned (06 §12.8: the minimum wins); press a key on the first separator
    // that still has a range, or on the first one when none does.
    const ranges = await rowSeparators(page).evaluateAll(items => items.map(item => Number(item.getAttribute('aria-valuemax')) - Number(item.getAttribute('aria-valuemin'))));
    const movable = Math.max(0, ranges.findIndex(range => range > 0));
    // Nobody moved anything yet, so nothing is stored.
    expect(await stored(page)).toEqual([]);
    await rowSeparators(page).nth(movable).focus();
    const key = await rowSeparators(page).nth(movable).evaluate(item =>
      Number(item.getAttribute('aria-valuenow')) > Number(item.getAttribute('aria-valuemin')) ? 'ArrowUp' : 'ArrowDown');
    await page.keyboard.press(key);
    // The moved row is stored as drawn; the others keep their exact declared height (preferredHeight + 40px strip: trend 460, summary/distribution 480, slow 460).
    const declaredRows = [460, 480, 460];
    await expect.poll(async () => (await stored(page))[0]?.rows?.[movable]).toBe((await rowPx(page))[movable]);
    // This pane is too short for the heights the other rows ask for: they keep their exact declared height in storage while drawn lower.
    const drawn = await rowPx(page);
    const expectedStored = declaredRows.map((px, index) => (index === movable ? drawn[index]! : px));
    expect((await stored(page))[0]?.rows).toEqual(expectedStored);
    const lowered = expectedStored.map((px, index) => index !== movable && px > drawn[index]!);
    expect(lowered).toEqual(drawn.map((_, index) => index !== movable));
    expect(await storedInRange(page)).toEqual(await rowPx(page));
    expect(await outerTabIds()).toEqual(labels);
    expect(await boardKey()).toBe(board);
    // The outer dock's own boundaries keep their percent contract: same values, never a px range.
    expect(await outerSeparators()).toEqual(outerBefore);
    outerBefore.forEach(([, , max]) => { expect(Number(max)).toBeLessThanOrEqual(100); });
    await evidence(page, testInfo, 'tab-pane-stack');

    // Dragging an outer tab dock tab never reveals the inner workspace's strip.
    const outerTab = outerDock.locator('[role="tab"][data-tab-panel-id="p1"]');
    const rowsOnStrip = await rowPx(page);
    const storedOnStrip = JSON.stringify(await stored(page));
    const boardOnStrip = await boardKey();
    const outerOnStrip = await outerSeparators();
    await startMouseDrag(page, outerTab);
    await expect(dropStrip(page)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    expect(await rowPx(page)).toEqual(rowsOnStrip);
    expect(JSON.stringify(await stored(page))).toBe(storedOnStrip);
    expect(await outerTabIds()).toEqual(labels);
    expect(await boardKey()).toBe(boardOnStrip);
    expect(await outerSeparators()).toEqual(outerOnStrip);
  });
});


// #701 (ADR-0130): the stack default and the interaction finish. Written by the worker, who cannot run E2E: the host runs it first and derives the
// tolerances from browser measurements (`ROUNDING` is a placeholder for the engine's pixel rounding, not a measurement).
test.describe('쌓기 기본값과 상호작용 (#701)', () => {
  const CYCLE = `/mars/cycle-time?v=1&scopeId=MEM&roomNames=PHOTO&${PERIOD}`;
  const STORE = /^platform:workspace:preference:v2:\["(?:[^"\\]|\\.)*","cycle-time","drilldown"\]$/; // O-1 owner decision
  const TITLES = { summary: '사이클타임 요약', trend: '사이클타임 추세', distribution: '사이클타임 분포', slow: '느린 실행' } as const;
  const ROUNDING = 2;

  const workspace = (page: Page) => page.getByRole('region', { name: '사이클타임 분석 영역', exact: true });
  const root = (page: Page) => page.locator('[data-panel-workspace]');
  const main = (page: Page) => page.locator('#platform-main');
  const groupOf = (page: Page, title: string) => workspace(page).locator('.dv-groupview').filter({ has: page.getByRole('tab', { name: title }) });
  const rowSeparators = (page: Page) => workspace(page).locator('[data-dock-row-separator]');
  const dropStrip = (page: Page) => workspace(page).locator('[data-dock-drop-below]');
  const rowPx = (page: Page) => rowSeparators(page).evaluateAll(items => items.map(item => Number(item.getAttribute('aria-valuenow'))));
  const stored = async (page: Page) => (await page.evaluate(pattern => Object.entries(localStorage).filter(([key]) => new RegExp(pattern).test(key)), STORE.source)) // O-1 owner decision
    .map(([key, value]) => storedPercent({ getItem: () => value }, key)!); // O-1 owner decision
  const more = (page: Page) => workspaceHeight(page);
  const mode = (page: Page, name: '화면 맞춤' | '아래로 쌓기') => page.getByRole('menuitemradio', { name });
  async function chooseMode(page: Page, name: '화면 맞춤' | '아래로 쌓기') { await more(page).click(); await mode(page, name).click(); }
  const scrollTop = (page: Page) => main(page).evaluate(element => element.scrollTop);
  /** The bottom edge of everything that stays stuck over `#platform-main`, in viewport px. */
  const chromeBottom = (page: Page) => page.evaluate(() => {
    const container = document.querySelector('#platform-main')!;
    const page_ = document.querySelector('[data-platform-page]')!;
    const stuck = [page_.querySelector('[data-page-sticky-header]'), page_.querySelector('[data-query-bar][data-query-bar-collapsed]')].filter((item): item is Element => item !== null);
    return Math.max(container.getBoundingClientRect().top, ...stuck.map(item => item.getBoundingClientRect().bottom));
  });
  async function ready(page: Page) {
    await expect(workspace(page)).toBeVisible();
    await expect(page.getByTestId('cycle-kpi')).toBeVisible();
    await expect(page.getByRole('img', { name: /^사이클타임 추세/ })).toBeVisible();
  }
  async function open(page: Page) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(CYCLE);
    await ready(page);
    await expect(root(page)).toHaveAttribute('data-workspace-mode', 'stack');
    await expect(rowSeparators(page)).toHaveCount(3);
  }

  test('처음 열면 쌓기이고 세로 배치로 시작하며, 저장된 화면 맞춤은 그대로 화면 맞춤이다', async ({ page }) => {
    await open(page);
    await expectWorkspacePreset(page, '세로');
    await chooseMode(page, '화면 맞춤');
    await expect(root(page)).toHaveAttribute('data-workspace-mode', 'fit');
    await expect.poll(async () => (await stored(page))[0]?.mode).toBeUndefined();
    await expect.poll(async () => (await stored(page)).length).toBe(1);
    await page.reload();
    await expect(workspace(page)).toBeVisible();
    await expect(root(page)).toHaveAttribute('data-workspace-mode', 'fit');
    await expectWorkspacePreset(page, '기본');
  });

  test('배치 메뉴: 높이 방식을 고르면 메뉴가 닫히고 포커스는 배치로 돌아온다', async ({ page }) => {
    await open(page);
    await more(page).click();
    await expect(page.getByRole('menu').getByText('높이 방식', { exact: true })).toBeVisible();
    await expect(mode(page, '아래로 쌓기')).toBeChecked();
    await expect(mode(page, '화면 맞춤')).not.toBeChecked();
    await mode(page, '화면 맞춤').click();
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(workspaceLayout(page)).toBeFocused();
    await expect(root(page)).toHaveAttribute('data-workspace-mode', 'fit');
  });

  test('배치 전환: 화면 맞춤 ↔ 쌓기는 만지지 않은 배치만 프리셋으로 바꾸고 사용자가 고른 배치는 지킨다', async ({ page }) => {
    await open(page);
    await chooseMode(page, '화면 맞춤');
    await expectWorkspacePreset(page, '기본');
    await chooseMode(page, '아래로 쌓기');
    await expectWorkspacePreset(page, '세로');
    // A preset the user picked is theirs: neither switch replaces it.
    await chooseWorkspacePreset(page, '집중');
    await chooseMode(page, '화면 맞춤');
    await expectWorkspacePreset(page, '집중');
    await chooseMode(page, '아래로 쌓기');
    await expectWorkspacePreset(page, '집중');
    await expect.poll(() => stored(page)).toMatchObject([{ preset: 'focus', mode: 'stack' }]);
  });

  test('최대화: 도구줄 아래 보이는 영역 높이이고 복원 버튼이 화면 안에 있으며, 복원하면 스크롤 위치가 돌아오고 최대화 중에는 띠가 없다', async ({ page }, testInfo) => {
    await open(page);
    await main(page).evaluate(element => { element.scrollTop = 300; });
    const before = await scrollTop(page);
    expect(before).toBeGreaterThan(ROUNDING);
    const group = groupOf(page, TITLES.trend);
    // The trend header is above the visible area at this scroll position: a real click would first scroll it into view and move the position the restore must return to.
    // Focus it without scrolling, as a real click would, so Escape later reaches the workspace.
    const maximize = group.getByRole('button', { name: `${TITLES.trend} 최대화` });
    await maximize.evaluate(button => { (button as HTMLElement).focus({ preventScroll: true }); });
    await maximize.dispatchEvent('click');
    await expect(dropStrip(page)).toHaveCount(0);
    const restore = group.getByRole('button', { name: '원래 크기로' });
    await expect(restore).toBeVisible();
    const area = await main(page).evaluate(element => { const box = element.getBoundingClientRect(); return { top: box.top, bottom: box.top + element.clientHeight }; });
    const top = await chromeBottom(page);
    const restoreBox = (await restore.boundingBox())!;
    expect(restoreBox.y).toBeGreaterThanOrEqual(top - ROUNDING);
    expect(restoreBox.y + restoreBox.height).toBeLessThanOrEqual(area.bottom + ROUNDING);
    // The workspace top sits directly under the sticky chrome, and the maximized box ends within the visible area.
    expect(Math.abs((await root(page).boundingBox())!.y - top)).toBeLessThanOrEqual(ROUNDING + 1);
    const maximized = (await group.boundingBox())!;
    expect(maximized.y + maximized.height).toBeLessThanOrEqual(area.bottom + ROUNDING);
    await evidence(page, testInfo, 'workspace-maximized-visible-area');
    await page.keyboard.press('Escape');
    await expect(restore).toHaveCount(0);
    await expect(dropStrip(page)).toHaveCount(0);
    // The restore retries for a few frames while the page grows back: wait for the final value.
    await expect.poll(async () => Math.abs((await scrollTop(page)) - before)).toBeLessThanOrEqual(ROUNDING);
  });

  test('최대화: 긴 쌓기 맨 아래에서 최대화·복원을 두 번 반복해도 버튼·메뉴·Esc 모두 스크롤 위치가 돌아온다', async ({ page }) => {
    await open(page);
    // The last row: its button is on screen at the bottom of the page, so nothing scrolls before the maximize.
    const group = groupOf(page, TITLES.slow);
    const restore = group.getByRole('button', { name: '원래 크기로' });
    const toBottom = async () => { await main(page).evaluate(element => { element.scrollTop = element.scrollHeight; }); return scrollTop(page); };
    const restorers = [
      async () => { await restore.click(); },
      async () => { await group.getByRole('button', { name: `${TITLES.slow} 동작` }).click(); await page.getByRole('menuitem', { name: '원래 크기로' }).click(); },
      async () => { await page.keyboard.press('Escape'); },
    ];
    for (const restoreBy of restorers) {
      const bottom = await toBottom();
      // Twice per way: the second maximize starts from a workspace that already was maximized once.
      for (let round = 0; round < 2; round++) {
        await group.getByRole('button', { name: `${TITLES.slow} 최대화` }).click();
        await expect(restore).toBeVisible();
        await restoreBy();
        await expect(restore).toHaveCount(0);
        await expect.poll(async () => Math.abs((await scrollTop(page)) - bottom)).toBeLessThanOrEqual(ROUNDING);
      }
    }
  });

  test('패널 메뉴의 원래 크기로: 메뉴가 닫힌 뒤 포커스가 그 패널의 탭에 있다', async ({ page }) => {
    await open(page);
    const group = groupOf(page, TITLES.trend);
    await group.getByRole('button', { name: `${TITLES.trend} 최대화` }).focus();
    await page.keyboard.press('Enter');
    await expect(group.getByRole('button', { name: '원래 크기로' })).toBeVisible();
    await group.getByRole('tab', { name: TITLES.trend }).press('Shift+F10');
    const more = page.getByRole('dialog', { name: `${TITLES.trend} 더보기 메뉴`, exact: true });
    await more.getByRole('group', { name: '배치', exact: true }).getByRole('button', { name: '원래 크기로', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(more).toBeHidden();
    await expect(group.getByRole('button', { name: '원래 크기로' })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: TITLES.trend })).toBeFocused();
  });

  test('Tab으로 아래 줄의 패널에 닿으면 고정 머리 아래에 보이게 스크롤된다', async ({ page }) => {
    await open(page);
    await main(page).evaluate(element => { element.scrollTop = 0; });
    await page.getByRole('tab', { name: TITLES.trend }).focus();
    const slow = groupOf(page, TITLES.slow);
    let inSlow = false;
    // The bound is generous: the order of stops, not their count, decides (tab, header buttons, content stops of each group).
    for (let step = 0; step < 80 && !inSlow; step++) {
      await page.keyboard.press('Tab');
      inSlow = await page.evaluate(() => document.activeElement?.closest('[data-dock-panel="slow"]') != null || document.activeElement?.getAttribute('data-tab-panel-id') === 'slow');
    }
    expect(inSlow).toBe(true);
    const focus = await page.evaluate(() => { const box = document.activeElement!.getBoundingClientRect(); return { top: box.top, bottom: box.bottom }; });
    const area = await main(page).evaluate(element => element.getBoundingClientRect().top + element.clientHeight);
    expect(focus.top).toBeGreaterThanOrEqual((await chromeBottom(page)) - ROUNDING);
    expect(focus.bottom).toBeLessThanOrEqual(area + ROUNDING);
    // Only the page container moved: the panels' own scroll containers stayed at the top.
    expect(await slow.evaluate(group => Array.from(group.querySelectorAll('[data-dock-panel]')).every(panel => panel.scrollTop === 0))).toBe(true);
  });

  test('아래 새 줄로 옮기기 뒤 새 줄의 머리가 고정 머리 바로 아래로 스크롤된다', async ({ page }) => {
    await open(page);
    await main(page).evaluate(element => { element.scrollTop = 0; });
    // 요약 shares its row, so moving it adds a row at the end of the page. The page bottom can stop the scroll short of the sticky chrome: the row must be on screen, below the chrome.
    const group = groupOf(page, TITLES.summary);
    await group.scrollIntoViewIfNeeded();
    await group.getByRole('button', { name: `${TITLES.summary} 동작` }).click();
    await page.getByRole('menuitem', { name: '아래 새 줄로 옮기기' }).click();
    await expect(rowSeparators(page)).toHaveCount(4);
    const moved = groupOf(page, TITLES.summary);
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(0);
    await expect.poll(async () => {
      const box = (await moved.boundingBox())!;
      const area = await main(page).evaluate(element => element.getBoundingClientRect().top + element.clientHeight);
      return box.y >= (await chromeBottom(page)) - ROUNDING && box.y + box.height <= area + ROUNDING;
    }).toBe(true);
  });

  test('줄 경계를 가장자리로 끌면 페이지가 스크롤되고 손대지 않은 줄의 px는 그대로다', async ({ page }) => {
    await open(page);
    await main(page).evaluate(element => { element.scrollTop = 0; });
    const rows = await rowPx(page);
    // The second boundary: the first row starts too high under the folded query bar (#1941) to keep growing room once the pointer reaches the edge.
    const separator = rowSeparators(page).nth(1);
    // Place the boundary low on the screen, so the pointer reaches the edge zone while the row is still under its maximum.
    await main(page).evaluate((element, delta) => { element.scrollTop += delta; }, (await separator.boundingBox())!.y - 700);
    const startScroll = await scrollTop(page);
    const box = (await separator.boundingBox())!;
    const area = await main(page).evaluate(element => { const rect = element.getBoundingClientRect(); return { bottom: rect.top + element.clientHeight }; });
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, area.bottom - 10, { steps: 10 });
    await expect.poll(() => scrollTop(page), { timeout: 5000 }).toBeGreaterThan(startScroll + 40);
    const during = await rowPx(page);
    expect(during[0]).toBe(rows[0]);
    expect(during[2]).toBe(rows[2]);
    await page.mouse.up();
    const after = await rowPx(page);
    expect(after[0]).toBe(rows[0]);
    expect(after[2]).toBe(rows[2]);
    await expect.poll(async () => (await stored(page))[0]?.rows).toEqual(after);
  });

  test('탭을 끄는 동안 아래 띠가 화면 아래에 붙고, 취소하면 사라진다', async ({ page }) => {
    await open(page);
    await main(page).evaluate(element => { element.scrollTop = 0; });
    const strip = dropStrip(page);
    await expect(strip).toHaveCount(0);
    const tab = page.getByRole('tab', { name: TITLES.summary });
    await tab.scrollIntoViewIfNeeded();
    const from = (await tab.boundingBox())!;
    // #2508 C2: the strip overlays the box bottom, so the page height (and a classic scrollbar) does not change when it appears.
    const pageHeight = () => main(page).evaluate(element => element.scrollHeight);
    const box = () => workspace(page).boundingBox();
    const [heightBefore, boxBefore] = [await pageHeight(), await box()];
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2 + 30, from.y + from.height / 2 + 30, { steps: 6 });
    await expect(strip).toHaveClass(/sticky/);
    expect(await pageHeight()).toBe(heightBefore);
    expect(await box()).toEqual(boxBefore);
    const area = await main(page).evaluate(element => element.getBoundingClientRect().top + element.clientHeight);
    const stuck = (await strip.boundingBox())!;
    expect(Math.abs(stuck.y + stuck.height - area)).toBeLessThanOrEqual(ROUNDING + 2);
    // #2508 C3: Escape alone ends the drag; the release afterwards is only cleanup.
    await page.keyboard.press('Escape');
    await expect(strip).toHaveCount(0);
    await page.mouse.up();
  });

  test('사이클타임: 처음 열면 차트·요약 패널 안이 넘치지 않는다(패널 선호 높이)', async ({ page }) => {
    await open(page);
    for (const id of ['trend', 'summary', 'distribution']) {
      const panel = workspace(page).locator(`[data-dock-panel="${id}"]`);
      // A background tab (distribution shares a group with the table only in the 기본 preset) is inert; the 세로 preset shows each.
      await expect(panel).toBeVisible();
      await expect.poll(() => panel.evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1);
    }
    // The table fills its panel instead of keeping a fixed height.
    const slow = workspace(page).locator('[data-dock-panel="slow"]');
    await expect(slow).toBeVisible();
    const tableBox = (await slow.locator('section').first().boundingBox())!;
    const panelBox = (await slow.boundingBox())!;
    expect(tableBox.y + tableBox.height).toBeLessThanOrEqual(panelBox.y + panelBox.height + ROUNDING);
  });
});
