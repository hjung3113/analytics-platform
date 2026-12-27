import { type Locator, type Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { queryEditor, shareQueryConditions, evidence, expectScopeValid, expandQueryBar, forceEndpointOutcome, query, queryBar, signInAs, waitForFiniteAnimations } from './support';

const SCREEN = '/mars/hw-time?v=1&scopeId=MEM';
const TARGETED_SCREEN = `${SCREEN}&roomNames=PHOTO&roomNames=ETCH&roomNames=CVD`;
// The daily trend needs at least two calendar days; the first-visit default is one day (#2586).
const TWO_DAYS = '&from=2026-09-24T00:00:00&to=2026-09-26T00:00:00';
const MOTION_ROW = 'PHOTO0103 · PM1';
const workspace = (page: Page) => page.getByRole('region', { name: 'HW Time 분석 영역', exact: true });
const panel = (page: Page, id: string) => workspace(page).locator(`[data-dock-panel="${id}"]`);
// The linked Motion drill starts in «겹쳐 보기». Other trend contexts retain their existing view.
const defaultTrend = (page: Page) => panel(page, 'default-trend');
const trendGrid = (page: Page) => defaultTrend(page).getByRole('grid');
const showSplit = (page: Page) => defaultTrend(page).getByRole('radio', { name: '나눠 보기', exact: true }).click();
const showOverlay = (page: Page) => defaultTrend(page).getByRole('radio', { name: '겹쳐 보기', exact: true }).click();
const chartMore = (page: Page, id: string) => {
  const head = workspace(page).locator(`[data-dock-group-actions][data-dock-active="${id}"]`);
  return head.or(panel(page, id)).getByRole('button', { name: / 더보기$/ });
};
const node = (page: Page, id: string) => panel(page, 'tree').locator(`[role="treeitem"][data-id="${id}"]`).first();
async function drill(page: Page, id: string) {
  await node(page, id).getByText(id.split('/').at(-1)!, { exact: true }).click();
}
async function add(page: Page, title: string) {
  await page.getByRole('button', { name: '패널 추가', exact: true }).click();
  await page.getByRole('dialog', { name: '패널 추가' }).getByRole('option', { name: title, exact: true }).click();
}
async function selectPoint(page: Page, row: string, panelId = 'current') {
  await chartMore(page, panelId).click();
  const tools = page.getByRole('dialog', { name: / 더보기 메뉴$/ });
  const picker = tools.getByRole('combobox', { name: '차트 지점 선택' });
  const option = picker.locator('option').filter({ hasText: row }).first();
  await picker.selectOption({ value: (await option.getAttribute('value'))! });
  return tools;
}
/** The closed ⋯ menu gives focus back to its button a moment later. A key sent to the plot before that goes to the button. */
async function closeTools(page: Page, tools: Locator, panelId = 'current') {
  await page.keyboard.press('Escape');
  await expect(tools).toBeHidden();
  await expect(chartMore(page, panelId)).toBeFocused();
}

test.describe('HW Time workspace layout (#701, #690k)', () => {
  test('HW Time 열기: Scope를 확인하는 동안과 끝난 직후에 접힌 조회 막대가 본문을 밀지 않는다 (#4443)', async ({ page }) => {
    // The in-process mock has no hook that holds its replies. Hold the Scope check and the screen's reads through the mock assembly's
    // adapter seam, so the folded bar is measured in both Scope states however fast the screen loads.
    await page.addInitScript(() => {
      const gate = () => { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; };
      const heldReplies = { scope: gate(), reads: gate() };
      const holding: string[] = [];
      type Call = (...args: unknown[]) => Promise<unknown>;
      const hold = (call: Call, name: 'scope' | 'reads'): Call => async (...args) => { const reply = await call(...args); holding.push(name); await heldReplies[name].promise; return reply; };
      Object.assign(window, { heldReplies, holding, __apE2E: { adapter: (inner: { validateScope: Call; menuQuery: Call }) => ({
        ...inner,
        validateScope: hold(inner.validateScope, 'scope'),
        menuQuery: hold(inner.menuQuery, 'reads'),
      }) } });
    });
    const release = (gate: 'scope' | 'reads') => page.evaluate(name =>
      (window as unknown as { heldReplies: Record<string, { release(): void }> }).heldReplies[name].release(), gate);
    // A missing hold would let this pass on timing alone, so each state first waits until the app's reply is really held.
    const isHeld = (gate: 'scope' | 'reads') => expect.poll(() => page.evaluate(name => (window as unknown as { holding: string[] }).holding.includes(name), gate)).toBe(true);
    const bar = queryBar(page);
    const height = () => bar.evaluate(element => element.getBoundingClientRect().height);
    const checking = bar.getByText('Scope 권한을 확인하고 있습니다.', { exact: true });

    await page.goto(`${TARGETED_SCREEN}${TWO_DAYS}`);
    await expect(bar.getByRole('button', { name: '조회 조건 펼치기' })).toBeVisible();
    await expect(checking.first()).toBeAttached();
    await isHeld('scope');
    const during = await height();

    await release('scope');
    await expect(checking).toHaveCount(0);
    await expect(workspace(page)).toHaveCount(0);
    expect(await height()).toBe(during);

    await isHeld('reads');
    await release('reads');
    await expect(workspace(page)).toBeVisible();
  });

  test('HW Time 단계 패널: 맞춤으로 시작하고 첫 줄 패널 안이 넘치지 않는다', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(TARGETED_SCREEN);
    const root = page.locator('[data-panel-workspace]');
    await expect(root).toHaveAttribute('data-workspace-mode', 'fit');
    await expect(root.locator('canvas')).not.toHaveCount(0);
    for (const id of ['tree', 'current']) {
      const panel = root.locator(`[data-dock-panel="${id}"]`);
      await expect(panel).toBeVisible();
      await expect.poll(() => panel.evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1);
    }
  });

  test('1440×900 HW Time 원시 표의 행 영역이 패널 아래 끝에서 120px 안까지 닿는다', async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    await page.goto(`${TARGETED_SCREEN}&pins=table`);
    await workspace(page).getByRole('tab', { name: '원본 표', exact: true }).click();
    const tablePanel = page.locator('[data-dock-panel="table"]');
    const rows = tablePanel.getByLabel('스크롤 가능한 행 영역');
    await expect(rows).toBeVisible();
    await expect(rows.getByRole('row').nth(2)).toBeVisible();
    const slot = tablePanel;
    // The cap follows layout (observers), so poll until it has grown past the unmeasured fallback.
    await expect.poll(async () => {
      const rowsBox = (await rows.boundingBox())!;
      const slotBox = (await slot.boundingBox())!;
      return slotBox.y + slotBox.height - (rowsBox.y + rowsBox.height);
    }).toBeLessThanOrEqual(120);
    // Filling must not overshoot its panel (the stacked page itself scrolls by design).
    await expect.poll(() => tablePanel.evaluate(panel => panel.scrollHeight - panel.clientHeight)).toBeLessThanOrEqual(1);
    await evidence(page, testInfo, 'hw-time-table-fill');
  });

  test('1440×900 HW Time 원본 표에 빈 단계 요약과 조회 행이 함께 보인다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInAs(page, 'admin');
    await page.goto(`${TARGETED_SCREEN}&pins=table`);
    await workspace(page).getByRole('tab', { name: '원본 표', exact: true }).click();
    const tablePanel = panel(page, 'table');
    await forceEndpointOutcome(page, 'hwTime.levelRows', 'empty');

    const notice = tablePanel.getByRole('group', { name: '단계 요약', exact: true });
    await expect(notice.getByText('조건에 맞는 결과가 없습니다', { exact: true })).toBeVisible();
    // The notice's name sits inside the panel like the table toolbar, not on the panel's left edge.
    const panelX = (await tablePanel.boundingBox())!.x;
    const nameX = (await notice.getByText('단계 요약', { exact: true }).boundingBox())!.x;
    expect(nameX - panelX).toBeGreaterThanOrEqual(8);
    // The selection summary line above the panels (#4390) leaves room for the first data row beside this notice.
    await expect(tablePanel.getByLabel('스크롤 가능한 행 영역').getByRole('row').nth(1)).toBeInViewport();
    const table = tablePanel.getByRole('region', { name: 'HW Time 동작시간 표', exact: true });
    await expect.poll(async () => {
      const noticeBox = (await notice.boundingBox())!;
      const tableBox = (await table.boundingBox())!;
      return tableBox.y - (noticeBox.y + noticeBox.height);
    }).toBeGreaterThanOrEqual(0);
    await expect.poll(() => tablePanel.evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1);
    await evidence(page, testInfo, 'hw-time-table-empty-level-summary');
  });
});

test.describe('HW Time narrow workspace query line', () => {
  test('keeps query controls separate and clear-all keyboard reachable with panel settings open', async ({ page }, testInfo) => {
    // Narrow enough that the selection group folds its clear-all once panel settings are open (the shorter IDs of #3448 need 48px less than 1440;
    // the workspace «보기» of #3999 2A takes 64px back).
    await page.setViewportSize({ width: 1456, height: 900 });
    await signInAs(page, 'engineer');
    await page.goto(`${SCREEN}&roomNames=PHOTO&from=2026-09-24T09:00:00&to=2026-09-26T09:00:00&moduleType=PM&drillMotion=Pump&drillModule=PM1&pins=table&motionEquipment=PHOTO0103&motionEquipment=PHOTO0105`);
    const row = page.locator('[data-workspace-query-row]').filter({ has: page.locator('[data-context-chip-lane]') });
    const selection = row.getByRole('group', { name: '분석 선택', exact: true });
    const clearAll = { name: '모두 지우기', exact: true };
    const pageActions = ['배치', '패널 추가', '조회 조건 동작'];
    const expectPageActions = async () => {
      for (const name of pageActions) await expect(row.getByRole('button', { name, exact: true })).toBeVisible();
      await expect(row.getByRole('button', { name: '배치', exact: true })).toHaveText('연결 패널');
    };
    await expect(selection.getByRole('button', clearAll)).toBeVisible();
    await expectPageActions();
    await evidence(page, testInfo, 'query-line-wide');

    await workspace(page).getByRole('tab', { name: '원본 표', exact: true }).click();
    await workspace(page).getByRole('button', { name: '원본 표 동작', exact: true }).click();
    await page.getByRole('menuitem', { name: '패널 설정', exact: true }).click();
    const settings = page.getByRole('dialog', { name: '원본 표', exact: true });
    await expect(settings).toBeVisible();
    await expect(row.getByRole('button', { name: /^\+\d+$/ })).toBeVisible();
    await expectPageActions();

    await waitForFiniteAnimations(settings);
    await expect.poll(() => row.evaluate(line => {
      const bounds = line.getBoundingClientRect();
      const controls = Array.from(line.querySelectorAll<HTMLElement>('button, a[href]'))
        .filter(control => !control.closest('[inert]') && control.getClientRects().length > 0)
        .map(control => ({ name: control.getAttribute('aria-label') ?? control.textContent, rect: control.getBoundingClientRect() }));
      const collisions = controls.flatMap(({ name, rect }, index) => controls.slice(index + 1)
        .filter(other => rect.right > other.rect.left && rect.left < other.rect.right
          && rect.bottom > other.rect.top && rect.top < other.rect.bottom)
        .map(other => [name, other.name]));
      return {
        scrollOverflow: Math.max(0, line.scrollWidth - line.clientWidth),
        clipped: controls.filter(({ rect }) => rect.left < bounds.left || rect.right > bounds.right).map(({ name }) => name),
        collisions,
      };
    })).toEqual({ scrollOverflow: 0, clipped: [], collisions: [] });
    await evidence(page, testInfo, 'query-line-with-panel-settings');

    await expect(selection.getByRole('button', clearAll)).toHaveCount(0);
    const more = selection.getByRole('button', { name: /^\+\d+ ›$/ });
    const chipActions = selection.getByRole('button', { name: '설비 PHOTO0103 외 1 동작', exact: true });
    // The chip fits the width left after the conditions fold to +n, so it must not fold too.
    await expect(chipActions).toBeVisible();
    await expect(more).toHaveCount(0);
    await more.or(chipActions).press('Enter');
    const list = page.getByRole('dialog', { name: '분석 선택', exact: true });
    const clear = list.getByRole('button', clearAll).or(page.getByRole('menuitem', clearAll));
    await expect(clear).toBeVisible();
    await clear.press('Enter');
    await expect.poll(() => query(page).getAll('motionEquipment')).toEqual([]);
  });
});

test.describe('HW Time narrow docked chart header', () => {
  test('keeps the tab title and controls apart with the panel settings drawer open', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInAs(page, 'engineer');
    await page.goto(`${SCREEN}&roomNames=PHOTO&from=2026-09-24T09:00:00&to=2026-09-26T09:00:00&moduleType=PM&drillMotion=Pump&drillModule=PM1&trend=PM2/Pump&pins=table&motionEquipment=PHOTO0103&motionEquipment=PHOTO0105`);
    await workspace(page).getByRole('tab', { name: '원본 표', exact: true }).click();
    await workspace(page).getByRole('button', { name: '원본 표 동작', exact: true }).click();
    await page.getByRole('menuitem', { name: '패널 설정', exact: true }).click();
    const drawer = page.getByRole('dialog', { name: '원본 표', exact: true });
    await expect(drawer).toBeVisible();
    await drawer.hover();

    const strip = workspace(page).locator('.dv-tabs-and-actions-container').filter({
      has: page.locator('[data-dock-chart-head][data-dock-active="previous"]'),
    });
    await expect(strip.getByRole('tab')).toBeVisible();
    await expect(strip.getByRole('button', { name: '표로 보기', exact: true })).toBeVisible();
    await expect(strip.getByRole('button', { name: /최대화$/ })).toBeVisible();
    await expect(strip.getByRole('button', { name: / · 앞 단계 더보기$/ })).toBeVisible();

    await expect.poll(() => strip.evaluate(header => {
      const title = header.querySelector('[data-dock-tab="previous"]')!.getBoundingClientRect();
      const bounds = header.getBoundingClientRect();
      const tolerance = 0.5;
      const problems: string[] = [];
      for (const control of header.querySelectorAll('button')) {
        if (control.closest('[inert]') || !control.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        const box = control.getBoundingClientRect();
        const name = control.getAttribute('aria-label') ?? control.textContent;
        const intersects = title.left < box.right - tolerance && box.left < title.right - tolerance
          && title.top < box.bottom - tolerance && box.top < title.bottom - tolerance;
        if (intersects) problems.push(`${name} overlaps the tab title`);
        if (box.left < bounds.left - tolerance || box.right > bounds.right + tolerance
          || box.top < bounds.top - tolerance || box.bottom > bounds.bottom + tolerance) {
          problems.push(`${name} lies outside the header strip`);
        }
      }
      return problems;
    })).toEqual([]);
    await evidence(page, testInfo, 'narrow-docked-chart-header');
  });

  // #3312 kept the inline panel options on one line inside the head strip. #3999 (owner decision 2A) moved them out of every
  // panel head into the workspace actions row, folded into one «보기 ▾» menu.
  test('keeps the panel options out of the head strip, folded into «보기» in the workspace actions row', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInAs(page, 'engineer');
    await page.goto(`${SCREEN}&roomNames=PHOTO&from=2026-09-24T09:00:00&to=2026-09-26T09:00:00&moduleType=PM`);
    const strip = workspace(page).locator('.dv-tabs-and-actions-container').filter({
      has: page.locator('[data-dock-chart-head][data-dock-active="current"]'),
    });
    await expect(strip).toHaveCount(1);
    await expect(workspace(page).locator('[data-dock-chart-head] [data-panel-options]')).toHaveCount(0);
    const actions = page.locator('[data-workspace-query-row] [data-workspace-actions]');
    const view = actions.getByRole('button', { name: '보기', exact: true });
    const add = actions.getByRole('button', { name: '패널 추가', exact: true });
    await expect(view).toBeVisible();
    await expect(add).toBeVisible();
    const buttons = actions.getByRole('button', { name: /^(보기|패널 추가)$/ });
    await expect(buttons.nth(0)).toHaveAccessibleName('보기');
    await expect(buttons.nth(1)).toHaveAccessibleName('패널 추가');
    await view.click();
    const menu = page.getByRole('menu').filter({ has: page.getByRole('menuitemradio', { name: '합 큰 순', exact: true }) });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitemcheckbox', { name: '시작 맞춤: 끔', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await evidence(page, testInfo, 'wide-docked-chart-head-options');
  });
});

test.describe('HW Time charts behind a tab (#4124)', () => {
  // A hidden chart is not painted until its tab opens, so opening it has to draw it. The depth test waits for shown charts only.
  test('draws the chart of each step tab when the tab opens', async ({ page }, testInfo) => {
    await signInAs(page, 'engineer');
    await page.goto(`${SCREEN}&roomNames=PHOTO${TWO_DAYS}&moduleType=PM&drillMotion=Chuck&drillModule=PM1`);
    // Docked content is not a DOM child of its tabpanel, so each chart is found by its own name, shown or not.
    const chartNamed = (name: string) => workspace(page).getByRole('img', { name, exact: true, includeHidden: true });
    const previous = chartNamed('PM · Chuck · 설비–Module별 · 앞 단계: Chuck');
    const current = chartNamed('PM1 · Chuck · 설비별: Chuck');
    // «앞 단계» mounts behind the tree. Wait for it there, still unpainted, so that opening its tab is its first draw.
    // The screen and its chart each get their own wait: a cold server can spend one on the route alone.
    await expect(workspace(page).getByRole('tab', { name: '앞 단계', exact: true })).toHaveAttribute('aria-selected', 'false');
    await expect(previous).toBeAttached();
    await expect(previous).toBeHidden();
    await expect(previous.locator('canvas')).toHaveCount(0);
    for (const [name, chart, shot] of [['앞 단계', previous, 'previous-step-tab'], ['현재 단계', current, 'current-step-tab']] as const) {
      const tab = workspace(page).getByRole('tab', { name, exact: true });
      await expect(tab).toHaveAttribute('aria-selected', 'false');
      await tab.click();
      await expect(chart).toBeVisible();
      await expect.poll(() => chart.locator('canvas').evaluateAll(canvases => canvases.some(canvas => {
        const { width, height } = canvas as HTMLCanvasElement;
        if (!width || !height) return false;
        const pixels = (canvas as HTMLCanvasElement).getContext('2d')?.getImageData(0, 0, width, height).data;
        return pixels?.some((value, index) => index % 4 === 3 && value > 0) ?? false;
      })), { message: `«${name}» chart painted after its tab opened` }).toBe(true);
      await evidence(page, testInfo, shot);
    }
  });
});

test.describe('HW Time analysis selection', () => {
  test('edits motionEquipment through the analysis selection chip', async ({ page }, testInfo) => {
    await signInAs(page, 'engineer');
    await page.goto(`${TARGETED_SCREEN}${TWO_DAYS}&moduleType=PM&drillMotion=Pump&drillModule=PM1&pins=moduleMotions&motionEquipment=PHOTO0105`);
    // The compact row replaces the initial query bar when the workspace registers.
    const contextLine = page.locator('[data-workspace-query-row]').filter({ has: page.locator('[data-context-chip-lane]') });
    const chip = contextLine.getByRole('button', { name: '설비 PHOTO0105', exact: true });
    await chip.press('Enter');
    const dialog = page.getByRole('dialog', { name: '설비 PHOTO0105', exact: true });
    await expect(dialog.getByRole('checkbox', { name: 'PHOTO0105', exact: true })).toBeChecked();
    await dialog.getByRole('checkbox', { name: 'PHOTO0103', exact: true }).check();
    await evidence(page, testInfo, 'analysis-selection-chip-edit');
    await dialog.getByRole('button', { name: '적용', exact: true }).click();
    await expect.poll(() => query(page).getAll('motionEquipment')).toEqual(['PHOTO0105', 'PHOTO0103']);
  });

  test('filters the source table and restores the selection through Back and a shared URL', async ({ context, page }, testInfo) => {
    await signInAs(page, 'engineer');
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto(`${TARGETED_SCREEN}${TWO_DAYS}&moduleType=PM&drillMotion=Pump&drillModule=PM1&pins=moduleMotions&pins=table`);
    const tableTab = workspace(page).getByRole('tab', { name: '원본 표', exact: true });
    const table = panel(page, 'table').getByRole('table', { name: 'HW Time 동작시간 표' });
    const unselectedRow = table.getByRole('cell', { name: 'PHOTO0103', exact: true });
    const selectedRow = table.getByRole('cell', { name: 'PHOTO0105', exact: true });
    // The rows are virtualized and a narrow panel keeps only a few of them: the total comes from the table's
    // row count (24 rows and the header), and a row further down is scrolled to before it is read.
    const expectAllRows = async () => {
      await expect(table).toHaveAttribute('aria-rowcount', '25');
      await expect.poll(async () => {
        if (await unselectedRow.count() > 0) return true;
        await table.evaluate(element => {
          for (let box: Element | null = element; box; box = box.parentElement) {
            if (box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY)) return box.scrollBy(0, box.clientHeight / 2);
          }
        });
        return false;
      }).toBe(true);
      await unselectedRow.scrollIntoViewIfNeeded();
      await expect(unselectedRow).toBeVisible();
    };
    const expectOnlySelectedRow = async () => {
      await expect(table).toHaveAttribute('aria-rowcount', '2');
      await expect(unselectedRow).toHaveCount(0);
    };
    await tableTab.click();
    await expectAllRows();
    await expect(tableTab).not.toHaveAttribute('aria-description', /필터됨/);

    const chartTab = workspace(page).getByRole('tab', { name: 'PM1 · Motion별', exact: true });
    const more = chartMore(page, 'moduleMotions');
    await chartTab.click();
    await more.press('Enter');
    const tools = page.getByRole('dialog', { name: 'PM1 · Motion별 더보기 메뉴', exact: true });
    const picker = tools.getByRole('combobox', { name: '차트 지점 선택' });
    const addPoint = tools.getByRole('button', { name: '선택에 지점 추가', exact: true });
    const removePoint = tools.getByRole('button', { name: '선택에서 지점 빼기', exact: true });
    const option = picker.locator('option').filter({ hasText: /^PHOTO0105 ·/ }).first();
    await picker.selectOption({ value: (await option.getAttribute('value'))! });
    await expect.poll(() => query(page).get('row')).toBe('PHOTO0105');
    expect(query(page).has('motionEquipment')).toBe(false);
    await expect(addPoint).toBeEnabled();
    await addPoint.press('Enter');
    if (await tools.isVisible()) await page.keyboard.press('Escape');
    await expect.poll(() => query(page).getAll('motionEquipment')).toEqual(['PHOTO0105']);
    await tableTab.click();
    await expect(selectedRow).toBeVisible();
    await expectOnlySelectedRow();
    await expect(tableTab).toHaveAttribute('aria-description', '필터됨 · 1 · 선택 적용');
    await evidence(page, testInfo, 'analysis-selection-filtered');

    await shareQueryConditions(page);
    const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
    await expect.poll(clipboard).toContain('motionEquipment=PHOTO0105');
    const sharedUrl = await clipboard();

    await page.goBack();
    await expect.poll(() => query(page).has('motionEquipment')).toBe(false);
    expect(query(page).get('row')).toBe('PHOTO0105');
    await tableTab.click();
    await expectAllRows();
    await expect(tableTab).not.toHaveAttribute('aria-description', /필터됨/);

    await page.goto(sharedUrl);
    await page.reload();
    await tableTab.click();
    await expect(selectedRow).toBeVisible();
    await expectOnlySelectedRow();
    await expect(tableTab).toHaveAttribute('aria-description', '필터됨 · 1 · 선택 적용');
    await chartTab.click();
    await more.press('Enter');
    await expect(picker.locator('option:checked')).toHaveText(/^PHOTO0105 ·/);
    await expect(removePoint).toBeEnabled();
    await removePoint.press('Enter');
    if (await tools.isVisible()) await page.keyboard.press('Escape');
    await expect.poll(() => query(page).has('motionEquipment')).toBe(false);
    expect(query(page).get('row')).toBe('PHOTO0105');
    await tableTab.click();
    await expectAllRows();
    await expect(tableTab).not.toHaveAttribute('aria-description', /필터됨/);
  });
});

test.describe('분석 선택 메뉴 간 링크 (#2735)', () => {
  const returnRow = (page: Page) => page.getByRole('main').locator('[data-return-row]');

  test('carries the trend range to CLAS, returns with it, and clears the received range', async ({ page }, testInfo) => {
    await signInAs(page, 'engineer');
    await page.goto(`${TARGETED_SCREEN}${TWO_DAYS}&moduleType=PM&drillMotion=Pump&drillModule=PM1&pins=moduleMotions`);
    await showOverlay(page);
    const trend = defaultTrend(page).getByRole('region', { name: '추세', exact: true });
    await expect(trend.getByRole('img', { name: /^추세:/ })).toBeVisible();
    await trend.getByRole('button', { name: '추세 더보기', exact: true }).press('Enter');
    await page.getByRole('dialog', { name: '추세 더보기 메뉴', exact: true }).getByRole('button', { name: '구간 선택', exact: true }).press('Enter');
    const rangeForm = page.getByRole('dialog', { name: '시작과 끝으로 구간 선택', exact: true });
    await rangeForm.getByRole('combobox', { name: '구간 끝' }).click();
    await page.getByRole('option', { name: '09-24', exact: true }).click();
    await rangeForm.getByRole('button', { name: '선택', exact: true }).click();
    await expect.poll(() => query(page).get('trendRange')).toMatch(/^\d{2}-\d{2}\/\d{2}-\d{2}$/);
    const range = query(page).get('trendRange');
    expect(range).toBe('09-24/09-24');

    const matrixTab = workspace(page).getByRole('tab', { name: 'PM1 · Motion별', exact: true });
    await matrixTab.click();
    const matrix = panel(page, 'moduleMotions');
    await chartMore(page, 'moduleMotions').press('Enter');
    const tools = page.getByRole('dialog', { name: 'PM1 · Motion별 더보기 메뉴', exact: true });
    const picker = tools.getByRole('combobox', { name: '차트 지점 선택' });
    // The equipment ids depend on the mock assembly (for example PHOTO0103), so take the first point and read its id.
    const option = picker.locator('option').first();
    const equipment = (await option.textContent())!.split(' · ')[0]!;
    await picker.selectOption({ value: (await option.getAttribute('value'))! });
    await tools.getByRole('button', { name: '선택에 지점 추가', exact: true }).press('Enter');
    if (await tools.isVisible()) await page.keyboard.press('Escape');
    await expect.poll(() => query(page).getAll('motionEquipment')).toEqual([equipment]);

    const openClas = async () => {
      await matrixTab.click();
      await matrix.getByRole('button', { name: '다른 분석', exact: true }).click();
      await page.getByRole('menuitem', { name: 'CLAS', exact: true }).click();
      await expect(page).toHaveURL(/\/clas\/operation-time\?/);
      await expect.poll(() => query(page).get('days')).toBe(range);
    };
    await openClas();
    const ranking = page.getByRole('region', { name: '설비별 동작시간', exact: true });
    await expect(ranking.getByText(/^합성 데이터 · 2026-09-24 00:00:00 – 2026-09-25 00:00:00/)).toBeVisible();
    const chips = queryBar(page).getByRole('group', { name: '분석 선택' });
    await expect(chips.getByText('HW Time에서:', { exact: true })).toBeVisible();
    // A recorded navigation names the origin and keeps its drill trail («(PM › Pump › PM1)»).
    await expect(returnRow(page).getByRole('link', { name: /^← HW Time로 돌아가기 \(/ })).toBeVisible();
    await evidence(page, testInfo, 'analysis-selection-arrival');
    await chips.getByRole('link', { name: 'HW Time로 돌아가기 (선택 유지)' }).click();
    await expect(page).toHaveURL(/\/mars\/hw-time\?/);
    await expect.poll(() => query(page).get('trendRange')).toBe(range);

    await openClas();
    const origin = query(page).get('returnTo');
    await chips.getByRole('button', { name: '날짜 선택 지우기' }).click();
    await expect.poll(() => query(page).has('days')).toBe(false);
    expect(query(page).get('returnTo')).toBe(origin);
  });

  test('uses neutral wording when the CLAS arrival URL is opened directly', async ({ page }) => {
    await signInAs(page, 'engineer');
    const origin = `${TARGETED_SCREEN}${TWO_DAYS}&trendRange=09-24/09-24`;
    await page.goto(`/clas/operation-time?v=1&scopeId=MEM${TWO_DAYS}&eqp=PHOTO0103&days=09-24/09-24&returnTo=${encodeURIComponent(origin)}`);
    await expect(returnRow(page).getByRole('link', { name: '← 이전 화면으로 돌아가기', exact: true })).toBeVisible();
    await expect(queryBar(page).getByRole('group', { name: '분석 선택' }).getByText('이전 화면에서:', { exact: true })).toBeVisible();
  });
});

test.describe('HW Time cross-menu return (#4061)', () => {
  const returnRow = (page: Page) => page.getByRole('main').locator('[data-return-row]');

  test('HW Time returns to the explicit source with its original conditions', async ({ page }, testInfo) => {
    await signInAs(page, 'engineer');
    const source = `/clas/operation-time?v=1&scopeId=MEM${TWO_DAYS}&roomNames=PHOTO&eqp=PHOTO0103&days=09-24/09-24`;
    await page.goto(source);
    const ranking = page.getByRole('region', { name: '설비별 동작시간', exact: true });
    await expect(ranking.getByText(/^합성 데이터 · 2026-09-24 00:00:00 – 2026-09-25 00:00:00/)).toBeVisible();
    const original = new URL(page.url());
    // Direct arrivals have the same safe return target but no in-tab source record.
    await page.goto(`${TARGETED_SCREEN}${TWO_DAYS}&returnTo=${encodeURIComponent(original.pathname + original.search)}`);
    await expect(panel(page, 'current').getByRole('img')).toBeVisible();
    await evidence(page, testInfo, 'hw-time-explicit-return-arrival');
    const back = returnRow(page).getByRole('link', { name: '← 이전 화면으로 돌아가기', exact: true });
    await expect(back).toBeVisible();
    await back.click();
    await expect(page).toHaveURL(original.href);
    await expect(ranking.getByText(/^합성 데이터 · 2026-09-24 00:00:00 – 2026-09-25 00:00:00/)).toBeVisible();
  });

  test('HW Time ordinary arrival keeps its existing return behavior', async ({ page }) => {
    await signInAs(page, 'engineer');
    await page.goto(`${TARGETED_SCREEN}${TWO_DAYS}`);
    await expect(panel(page, 'current').getByRole('img')).toBeVisible();
    await expect(returnRow(page)).toHaveCount(0);
    expect(query(page).has('returnTo')).toBe(false);
  });
});

test.describe('HW Time stepped workspace — drill, options, add and pin', () => {
  test.beforeEach(async ({ page }) => { await signInAs(page, 'engineer'); });

  test('explains the aggregation refusal for a seven-day PHOTO query', async ({ page, context }, testInfo) => {
    await page.goto(`${SCREEN}&roomNames=PHOTO&pins=table&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00`);
    const banners = page.locator('[data-outcome-banner][data-outcome-compact]');
    const refusal = banners.filter({ hasText: '집계 불가' });
    await expect(refusal.getByText('집계 불가 ·', { exact: true })).toBeVisible();
    await expect(refusal.getByText('영향 설비 2대', { exact: true })).toBeVisible();
    await expect(refusal).not.toContainText('PHOTO0103');
    await evidence(page, testInfo, 'hw-time-outcome-equipment-count');
    await refusal.getByRole('button', { name: '자세히', exact: true }).click();
    const details = page.getByRole('dialog', { name: '데이터를 불러오지 못했습니다', exact: true });
    await expect(details).toContainText('시간 기준이 확인되지 않아 함께 집계할 수 없습니다.');
    const equipment = details.getByText('영향 설비 PHOTO0103, PHOTO0105', { exact: true });
    await expect(equipment).toBeVisible();
    await expect(banners.filter({ hasText: '서버 오류' })).toHaveCount(0);

    // Extend the rendered list for the browser overflow check. The mock query has two affected IDs.
    const longEvidence = '영향 설비 ' + Array.from({ length: 400 }, (_, index) => `TEST${String(index).padStart(6, '0')}`).join(', ');
    await equipment.evaluate((element, value) => { element.textContent = value; }, longEvidence);
    await expect(details).toBeInViewport({ ratio: 1 });
    await expect.poll(() => details.evaluate(element => element.scrollHeight - element.clientHeight)).toBeGreaterThan(0);
    await details.hover();
    await page.mouse.wheel(0, 600);
    await expect.poll(() => details.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    const longList = details.getByText(longEvidence, { exact: true });
    await expect(longList).toHaveCSS('user-select', 'text');
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await longList.evaluate(element => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
    await page.keyboard.press('ControlOrMeta+c');
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(longEvidence);
    await evidence(page, testInfo, 'hw-time-outcome-equipment-details');
  });

  test('first entry stays idle until a target is applied', async ({ page }, testInfo) => {
    const requests = () => page.evaluate(() => performance.getEntriesByName('platform:mock-menu-query')
      .filter(mark => (mark as PerformanceMark).detail?.endpoint?.startsWith('hwTime.')).length);
    await page.goto(SCREEN);
    await expectScopeValid(page, 'MEM · 메모리');
    await expect.poll(() => query(page).get('from')).toBeTruthy();
    const period = query(page).get('from');
    const current = panel(page, 'current');
    // Before the first read the page shows its idle state instead of the panels.
    await expect(page.getByText('아직 조회하지 않았습니다', { exact: true })).toBeVisible();
    const treeItems = page.getByRole('treeitem');
    await expect(treeItems).toHaveCount(0);
    expect(await requests()).toBe(0);
    await evidence(page, testInfo, 'hw-time-waiting-for-target');
    const bar = queryBar(page);
    // An idle screen opens the query bar, whose editor covers the body; its missing-target button opens the same picker.
    await queryEditor(page, bar).getByRole('button', { name: '조회할 설비나 그룹을 선택하세요', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '대상', exact: true });
    const process = dialog.getByRole('button', { name: /^공정 / });
    if (await process.getAttribute('aria-expanded') !== 'true') await process.click();
    const photo = dialog.getByRole('button', { name: 'PHOTO만 선택', exact: true });
    await expect(photo).toHaveText('PHOTO');
    await photo.click();
    await evidence(page, testInfo, 'hw-time-target-name-selected');
    await dialog.getByRole('button', { name: /^조건 적용 ·/ }).click();
    expect(query(page).get('roomNames')).toBeNull();
    await expect(treeItems).toHaveCount(0);
    expect(await requests()).toBe(0);
    await queryEditor(page, bar).getByRole('button', { name: '적용', exact: true }).click();
    await expect.poll(() => query(page).get('roomNames')).toBe('PHOTO');
    await expect(current.getByRole('img')).toBeVisible();
    await expect(treeItems.first()).toBeVisible();
    expect(await requests()).toBeGreaterThan(0);
    expect(query(page).get('from')).toBe(period);
  });

  test('shows PRC groups and waits for query Apply after selecting one', async ({ page }) => {
    await page.goto(`${SCREEN}&roomNames=PHOTO`);
    await expect(panel(page, 'current').getByRole('img')).toBeVisible();
    const bar = queryBar(page);
    await expandQueryBar(page, bar);
    await queryEditor(page, bar).getByRole('button', { name: /^대상 (설비|확인 중)/ }).click();
    const dialog = page.getByRole('dialog', { name: '대상', exact: true });
    await dialog.getByRole('button', { name: /^PRC 그룹 / }).click();
    const groupName = dialog.getByRole('button', { name: 'PRC-PHOTO-0만 선택', exact: true });
    await expect(groupName).toHaveText('PRC-PHOTO-0');
    await groupName.click();
    await dialog.getByRole('button', { name: /^조건 적용 ·/ }).click();
    expect(query(page).get('prcGroups')).toBeNull();
    await queryEditor(page, bar).getByRole('button', { name: '적용', exact: true }).click();
    await expect.poll(() => query(page).get('prcGroups')).toBe('PRC-PHOTO-0');
  });

  test('legacy periodless link applies its target and drill conditions on arrival', async ({ page }) => {
    await page.goto('/hw-time/steps?v=1&scopeId=MEM&roomNames=PHOTO&moduleType=PM&drillMotion=Chuck');
    await expect(panel(page, 'current').getByRole('img')).toBeVisible();
    await expect(node(page, 'PM/Chuck')).toHaveAttribute('aria-current', 'true');
    expect(query(page).get('roomNames')).toBe('PHOTO');
    expect(query(page).get('drillMotion')).toBe('Chuck');
    expect(query(page).has('from')).toBe(true);
    expect(query(page).has('to')).toBe(true);
  });

  for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 800 }]) {
    test(`${viewport.width}: type → Motion → Module restores four step defaults`, async ({ page }, testInfo) => {
      await page.setViewportSize(viewport);
      await page.goto(`${TARGETED_SCREEN}${TWO_DAYS}`);
      await expectScopeValid(page, 'MEM · 메모리');
      await expect(panel(page, 'tree')).toBeVisible();
      await expect(panel(page, 'current').getByRole('img')).toBeVisible();
      for (const id of ['previous', 'heatmap', 'motionTable', 'scatter', 'trend', 'default-trend', 'table']) await expect(panel(page, id)).toHaveCount(0);
      await drill(page, 'PM');
      await expect.poll(() => query(page).get('moduleType')).toBe('PM');
      await expect(panel(page, 'previous')).toBeVisible();
      await expect(panel(page, 'current').getByRole('group', { name: '범례', exact: true })).toBeVisible();
      await drill(page, 'PM/Pump');
      await expect.poll(() => query(page).get('drillMotion')).toBe('Pump');
      await expect(panel(page, 'current').getByRole('group', { name: '범례', exact: true })).toHaveCount(0);
      await drill(page, 'PM/Pump/PM2');
      await expect.poll(() => query(page).get('drillModule')).toBe('PM2');
      await showSplit(page);
      await expect(trendGrid(page)).toBeVisible();
      await expect(panel(page, 'scatter')).toHaveCount(0);
      await expect(panel(page, 'current')).toContainText('PM2');
      await expect(panel(page, 'current')).toContainText('Pump');
      await expect(panel(page, 'current').getByRole('group', { name: '그룹', exact: true })).toHaveCount(0);
      await evidence(page, testInfo, `hw-stepped-${viewport.width}`);
      await page.reload();
      await expect(node(page, 'PM/Pump/PM2')).toHaveAttribute('aria-current', 'true');
      await showSplit(page);
      await expect(trendGrid(page)).toBeVisible();
      await expect.poll(() => page.locator('main').evaluate(main => main.scrollWidth - main.clientWidth)).toBeLessThanOrEqual(1);
    });
  }

  // Point drill, point menu and added panel are separate tests, each from its own URL: as one sequence they used most of the
  // 30 s CI budget and a slower runner timed out on the last step.
  test('point activation drills through steps 1–3', async ({ page }) => {
    await page.goto(`${TARGETED_SCREEN}${TWO_DAYS}`);
    const firstTools = await selectPoint(page, 'PHOTO0103');
    await firstTools.getByRole('button', { name: '선택 지점 실행' }).click();
    if (await firstTools.isVisible()) await page.keyboard.press('Escape');
    await expect.poll(() => query(page).get('moduleType')).toBe('PM');
    await expect(panel(page, 'previous')).toContainText('설비별 Module 타입 평균');

    const motionTools = await selectPoint(page, MOTION_ROW);
    await motionTools.getByRole('button', { name: '선택 지점 실행' }).click();
    const basis = page.getByRole('menu', { name: '나누기 기준', exact: true });
    await expect(basis.getByRole('menuitemradio', { name: '일별', exact: true })).toBeVisible();
    const mark = await panel(page, 'current').getByRole('group', { name: '차트 지점', exact: true })
      .locator('[aria-haspopup="menu"][style*="--basis-left"]').boundingBox();
    if (!mark) throw new Error('The selected Motion bar has no pointer target');
    await page.keyboard.press('Escape');
    await expect(basis).toBeHidden();
    if (await motionTools.isVisible()) await page.keyboard.press('Escape');
    await expect(motionTools).toBeHidden();
    expect(query(page).get('drillMotion')).toBeNull();
    await page.mouse.dblclick(mark.x + mark.width / 2, mark.y + mark.height / 2);
    await expect.poll(() => query(page).get('drillMotion')).toBe('Chuck');

    const moduleTools = await selectPoint(page, MOTION_ROW);
    await moduleTools.getByRole('button', { name: '선택 지점 실행' }).click();
    if (await moduleTools.isVisible()) await page.keyboard.press('Escape');
    await expect.poll(() => query(page).get('drillModule')).toBe('PM1');
  });

  test('the point menu lists the next screens and the drill step before trend, and trend opens without drilling', async ({ page }) => {
    await page.goto(`${TARGETED_SCREEN}${TWO_DAYS}&moduleType=PM`);
    const trendTools = await selectPoint(page, MOTION_ROW);
    await trendTools.getByRole('button', { name: '지점 동작' }).click();
    const trendAction = page.getByRole('menuitem', { name: 'HTM 추세 열기', exact: true });
    const actions = page.getByRole('menu').filter({ has: trendAction }).getByRole('menuitem');
    await expect(actions.nth(0)).toHaveAccessibleName('모듈 상세');
    await expect(actions.nth(1)).toHaveAccessibleName('회차 원본');
    await expect(actions.nth(2)).toHaveAccessibleName('Chuck로 내려가기');
    await expect(actions.nth(3)).toHaveAccessibleName('HTM 추세 열기');
    await trendAction.click();
    if (await trendTools.isVisible()) await page.keyboard.press('Escape');
    await expect(panel(page, 'trend').getByRole('img', { name: /^추세:/ })).toBeVisible();
    expect(query(page).get('drillMotion')).toBeNull();
    expect(query(page).get('drillModule')).toBeNull();
  });

  test('a point opens its source runs with the focus, and «최근 본 화면» goes back with the checks', async ({ page }) => {
    await page.goto(`${TARGETED_SCREEN}${TWO_DAYS}&moduleType=PM&module=PM1`);
    const tools = await selectPoint(page, MOTION_ROW);
    await tools.getByRole('button', { name: '지점 동작' }).click();
    await page.getByRole('menuitem', { name: '회차 원본', exact: true }).click();
    const runs = page.getByRole('region', { name: '회차 원본', exact: true });
    await expect(runs).toBeVisible();
    await expect.poll(() => query(page).get('tableView')).toBe('runs');
    const runsTab = workspace(page).locator('[role="tab"][data-tab-panel-id="run-source"]');
    const focusOnRuns = () => page.evaluate(() => !!document.activeElement?.closest('[role="tab"][data-tab-panel-id="run-source"], [data-dock-panel="run-source"]'));
    await expect(panel(page, 'run-source')).toBeVisible();
    await expect.poll(focusOnRuns).toBe(true);
    // The person's own sizes stay when the hidden table comes back.
    const separator = workspace(page).locator('[data-dock-row-separator]').first();
    const size = await separator.getAttribute('aria-valuenow');
    await separator.focus();
    await page.keyboard.press('ArrowDown');
    await expect(separator).not.toHaveAttribute('aria-valuenow', size!);
    const place = async () => {
      const [neighbour, root] = await Promise.all([panel(page, 'current').boundingBox(), workspace(page).boundingBox()]);
      return [neighbour!.x - root!.x, neighbour!.y - root!.y, neighbour!.width, neighbour!.height].map(Math.round);
    };
    const kept = await place();
    await runsTab.focus();
    await page.keyboard.press('Shift+F10');
    await page.getByRole('menuitem', { name: '숨기기', exact: true }).click();
    await expect(runs).toBeHidden();

    await page.getByRole('button', { name: '최근 본 화면' }).click();
    const row = page.getByRole('menuitem', { name: /^PM\s*선택한 Module: PM1/ });
    await expect(row).toContainText('선택한 Module: PM1');
    await row.click();
    await expect(runs).toBeHidden();
    expect(query(page).get('drillModule')).toBeNull();
    // Back never takes the focus, not even for a moment: every focus is recorded, not only the last one.
    await page.evaluate(() => {
      const runsPart = '[role="tab"][data-tab-panel-id="run-source"], [data-dock-panel="run-source"]';
      document.addEventListener('focusin', event => { if ((event.target as Element).closest(runsPart)) document.documentElement.dataset.runsFocused = ''; });
    });
    await page.goBack();
    await expect(panel(page, 'run-source').getByRole('region', { name: '회차 원본', exact: true })).toBeVisible();
    await expect(runsTab).toHaveAttribute('aria-selected', 'true');
    await expect.poll(place).toEqual(kept);
    expect(await focusOnRuns()).toBe(false);
    expect(await page.evaluate(() => 'runsFocused' in document.documentElement.dataset)).toBe(false);
  });

  test('equipment comparison opens in two actions and uses the pointer and keyboard targets', async ({ page }, testInfo) => {
    await page.goto(`${TARGETED_SCREEN}${TWO_DAYS}&moduleType=PM`);
    const label = '다른 설비와 비교';
    const current = panel(page, 'current');
    const plot = current.getByRole('group', { name: '차트 지점', exact: true });
    const moveToBar = async (row: string) => {
      const tools = await selectPoint(page, row);
      await tools.getByRole('button', { name: '선택 지점 실행' }).click();
      const basis = page.getByRole('menu', { name: '나누기 기준', exact: true });
      await expect(basis).toBeVisible();
      const mark = await plot.locator('[aria-haspopup="menu"][style*="--basis-left"]').boundingBox();
      if (!mark) throw new Error(`No Motion bar target for ${row}`);
      await page.keyboard.press('Escape');
      await expect(basis).toBeHidden();
      if (await tools.isVisible()) await page.keyboard.press('Escape');
      return { x: mark.x + mark.width / 2, y: mark.y + mark.height / 2 };
    };

    const first = await moveToBar(MOTION_ROW);
    const comparison = page.getByRole('region', { name: label, exact: true });
    await page.mouse.click(first.x, first.y);
    await expect(comparison).toHaveCount(0);
    await current.getByRole('group', { name: '다음 분석', exact: true }).getByRole('button', { name: label, exact: true }).click();
    const tab = (equipment: string) => comparison.getByRole('tab', { name: `${equipment} · PM1 · Chuck`, exact: true });
    await expect(tab('PHOTO0103')).toHaveAttribute('aria-selected', 'true');
    const prior = query(page).getAll('markFrame');
    expect(prior).toHaveLength(1);

    const target = await moveToBar('PHOTO0105 · PM1');
    await page.mouse.click(target.x, target.y, { button: 'right' });
    await page.getByRole('menuitem', { name: label, exact: true }).click();
    await expect(tab('PHOTO0105')).toHaveAttribute('aria-selected', 'true');
    expect(query(page).getAll('markFrame')).toEqual(prior);

    await tab('PHOTO0103').click();
    await closeTools(page, await selectPoint(page, 'PHOTO0105 · PM1'));
    await plot.press('Shift+F10');
    const keyboardAction = page.getByRole('menuitem', { name: label, exact: true });
    await keyboardAction.press('Enter');
    await expect(tab('PHOTO0105')).toHaveAttribute('aria-selected', 'true');
    await tab('PHOTO0103').click();
    await expect(tab('PHOTO0103')).toHaveAttribute('aria-selected', 'true');
    await expect(tab('PHOTO0105')).toBeVisible();
    expect(query(page).getAll('markFrame')).toEqual(prior);
    await evidence(page, testInfo, 'equipment-comparison-targets');
  });

  test('equipment comparison coexists with the scoped distribution and restores an earlier subject', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInAs(page, 'admin');
    await page.goto(`${SCREEN}&roomNames=PHOTO&from=2026-12-03T00:00:00&to=2026-12-11T00:00:00&moduleType=PM&drillMotion=Pump&drillModule=PM1&pins=distribution&pins=table&trendRange=12-05/12-06&motionEquipment=PHOTO0105`);
    const label = '다른 설비와 비교';
    const original = panel(page, 'motion-distribution');
    const population = page.getByRole('region', { name: '분석 선택 요약' }).locator('[aria-live="polite"]');
    await expect(population).toHaveText(/2026-12-\d{2} · [\d,]+회차$/);
    const priorChip = page.getByRole('button', { name: '설비 PHOTO0105', exact: true });
    await expect(priorChip).toBeVisible();
    await workspace(page).locator('[data-tab-panel-id="current"]').click();

    const comparison = page.getByRole('region', { name: label, exact: true });
    const subject = (equipment: string) => comparison.getByRole('tab', { name: `${equipment} · PM1 · Pump`, exact: true });
    const current = panel(page, 'current');
    const next = current.getByRole('group', { name: '다음 분석', exact: true });
    const rows = next.getByRole('button', { name: '원본 행', exact: true });
    async function checkSourceRows(equipment: string) {
      await rows.click();
      const sourceRows = page.getByRole('dialog', { name: '원본 행', exact: true });
      await expect(sourceRows).toContainText(equipment);
      await page.keyboard.press('Escape');
      await expect(sourceRows).toBeHidden();
    }
    async function publishEquipment(equipment: string) {
      const tools = await selectPoint(page, equipment);
      await tools.getByRole('button', { name: '이 지점만 선택', exact: true }).click();
      if (await tools.isVisible()) await page.keyboard.press('Escape');
      await expect.poll(() => query(page).getAll('motionEquipment')).toEqual([equipment]);
    }
    await checkSourceRows('PHOTO0105');
    await publishEquipment('PHOTO0103');
    await publishEquipment('PHOTO0105');
    // The count reloads for the newly published equipment.
    await expect(population).toHaveText(/ · [\d,]+회차$/);
    const originalPopulation = await population.textContent();

    const canvas = current.locator('canvas').first();
    for (const [index, equipment] of ['PHOTO0103', 'PHOTO0105'].entries()) {
      // These two seeded rows are adjacent with a 28 px row pitch in the desktop canvas.
      const position = { x: 132, y: 30 + 28 * index };
      await expect(async () => {
        await canvas.hover({ position });
        await expect(current.getByText(new RegExp(`${equipment} · Pump:.*초`)).last()).toBeVisible({ timeout: 1000 });
      }).toPass();
      await canvas.click({ position });
      await expect(priorChip).toBeVisible();
      const action = next.getByRole('button', { name: label, exact: true });
      await action.click();
      await expect(subject(equipment)).toHaveAttribute('aria-selected', 'true');
      await expect(comparison.getByRole('img', { name: '설비별 실행 시간 분포', exact: true })).toBeVisible();
      await expect.poll(async () => {
        const [actionBox, sourceBox, distributionBox, comparisonBox] = await Promise.all([
          action.boundingBox(), panel(page, 'current').boundingBox(), original.boundingBox(), comparison.boundingBox(),
        ]);
        if (!actionBox || !sourceBox || !distributionBox || !comparisonBox) return false;
        return [actionBox, sourceBox, distributionBox].every(box => box.y + box.height <= comparisonBox.y);
      }).toBe(true);
      await expect(comparison.getByText('다른 설비 9대 · 표시 240/240회', { exact: true })).toBeVisible();
      await expect(population).toHaveText(originalPopulation!);
      expect(query(page).get('trendRange')).toBe('12-05/12-06');
      expect(query(page).getAll('motionEquipment')).toEqual(['PHOTO0105']);
    }
    await subject('PHOTO0103').click();
    await expect(comparison.getByText('선택값 3.16 초', { exact: true })).toBeVisible();
    await expect(subject('PHOTO0103')).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => query(page).getAll('compareSource')).toEqual(['PHOTO0103/PM/PM1/Pump', 'PHOTO0105/PM/PM1/Pump']);
    await expect.poll(() => query(page).get('compareActive')).toBe('PHOTO0103/PM/PM1/Pump');
    await expect(subject('PHOTO0105')).toBeVisible();
    await expect(population).toHaveText(originalPopulation!);
    await expect(population).toBeInViewport();
    await evidence(page, testInfo, 'equipment-comparison-and-scoped-distribution');
    await checkSourceRows('PHOTO0105');
    await publishEquipment('PHOTO0103');
    await expect(subject('PHOTO0103')).toHaveAttribute('aria-selected', 'true');
    const close = comparison.getByRole('button', { name: '설비 비교 닫기', exact: true });
    await close.click();
    await expect(subject('PHOTO0105')).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => query(page).get('compareActive')).toBe('PHOTO0105/PM/PM1/Pump');
    await close.click();
    await expect(comparison).toBeHidden();
    expect(query(page).has('compareSource')).toBe(false);
    expect(query(page).has('compareActive')).toBe(false);
    await checkSourceRows('PHOTO0103');
    await publishEquipment('PHOTO0105');
    await expect(population).toHaveText(originalPopulation!);
  });

  test('an added panel stays a tab of the main chart group through drill and reload', async ({ page }) => {
    // A trend target gives the scatter its run, so «분포» can be added before any drill.
    await page.goto(`${TARGETED_SCREEN}${TWO_DAYS}&moduleType=PM&drillMotion=Chuck&trend=PM1/Chuck`);
    await add(page, '분포');
    await expect(panel(page, 'scatter').getByRole('img', { name: '분포', exact: true })).toBeVisible();
    await drill(page, 'PM/Chuck/PM1');
    await expect.poll(() => query(page).get('drillModule')).toBe('PM1');
    // Added and pinned panels join the main chart group as tabs (#2431 capture fix), so the pinned scatter is one tab away.
    const scatterTab = workspace(page).getByRole('tab', { name: '분포', exact: true });
    await scatterTab.click();
    await expect(panel(page, 'scatter').getByRole('img', { name: '분포', exact: true })).toBeVisible();
    await page.reload();
    await scatterTab.click();
    await expect(panel(page, 'scatter').getByRole('img', { name: '분포', exact: true })).toBeVisible();
  });

  test('add list gives disabled reasons, and tree checks persist without new reads', async ({ page }) => {
    await page.goto(`${TARGETED_SCREEN}${TWO_DAYS}&moduleType=PM&drillMotion=Chuck&drillModule=PM1`);
    await showSplit(page);
    await expect(trendGrid(page)).toBeVisible();
    await showOverlay(page);
    await expect(defaultTrend(page).getByRole('img', { name: /^추세:/ })).toBeVisible();
    await expect(defaultTrend(page).getByRole('img', { name: /^일별 HTM 판정 건수:/ })).toBeVisible();
    await expect(defaultTrend(page)).not.toContainText('HTM 하한: · HTM 상한:');
    // The verdict bars must not squeeze the trend plot to nothing in a short below-row (#2426 capture).
    expect((await defaultTrend(page).getByRole('img', { name: /^추세:/ }).boundingBox())?.height ?? 0).toBeGreaterThan(100);
    await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0);
    const requests = () => page.evaluate(() => performance.getEntriesByName('platform:mock-menu-query').length);
    const before = await requests();
    const check = node(page, 'PM/Chuck/PM2').getByRole('checkbox', { name: 'PM2', exact: true });
    await check.click();
    await expect(check).toHaveAttribute('aria-checked', 'false');
    expect(query(page).has('module')).toBe(false);
    expect(await requests()).toBe(before);
    await page.reload();
    await expect(check).toHaveAttribute('aria-checked', 'false');
    await page.goto(TARGETED_SCREEN);
    await page.getByRole('button', { name: '패널 추가', exact: true }).click();
    const heatmap = page.getByRole('dialog', { name: '패널 추가' }).getByRole('option', { name: /설비 × Module 히트맵/ });
    await expect(heatmap).toHaveAttribute('aria-disabled', 'true');
    await expect(heatmap).toContainText('Module 타입 선택 시 표시');
    await expect(heatmap).toHaveAccessibleDescription(/Module 타입 선택 시 표시/);
  });

  test('malformed drill is rejected before any data read', async ({ page }) => {
    await page.goto(`${TARGETED_SCREEN}&drillModule=PM1`);
    await expect(page.getByText(/Module.*PM1.*이 화면에서 쓸 수 없/)).toBeVisible();
    await expect(panel(page, 'current')).toHaveCount(0);
    expect(await page.evaluate(() => performance.getEntriesByName('platform:mock-menu-query').length)).toBe(0);
  });

  test('saved legacy board tile restores the new step and keeps its board identity', async ({ page }) => {
    await page.addInitScript(() => {
      const marker = 'hw-time-legacy-seeded';
      if (sessionStorage.getItem(marker)) return;
      localStorage.setItem('platform:board-layout-engine', 'dock');
      localStorage.setItem('platform:board:engineer', JSON.stringify({ v: 1, activeSheetId: 'hw-legacy', sheets: [{
        id: 'hw-legacy', name: 'HW legacy', layout: '1x1', selected: 0, panes: [{ menuId: 'hw-time-steps', params: {},
          query: '?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-24T00%3A00%3A00&to=2026-09-26T00%3A00%3A00&view=steps&moduleType=PM&drillMotion=Chuck&drillModule=PM1&row=PHOTO0103%20%C2%B7%20PM1' }],
      }] }));
      sessionStorage.setItem(marker, '1');
    });
    await page.goto('/board?sheet=hw-legacy');
    await expect(panel(page, 'tree')).toBeVisible();
    await showSplit(page);
    await expect(trendGrid(page)).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/board');
    await page.reload();
    await showSplit(page);
    await expect(trendGrid(page)).toBeVisible();
    const saved = await page.evaluate(() => localStorage.getItem('platform:board:v2:engineer') ?? '');
    expect(saved).toContain('"menuId":"hw-time"');
    expect(saved).not.toContain('hw-time-steps');
  });

  for (const id of ['steps', 'compare', 'overview', 'table']) {
    test(`legacy ${id} paths and obsolete view keys open step 1`, async ({ page }) => {
      for (const path of [`/hw-time/${id}`, `/mars/hw-time-${id}`, '/mars/hw-time']) {
        await page.goto(`${path}?v=1&scopeId=MEM&roomNames=PHOTO&view=${id}&minmax=ignored`);
        await expect.poll(() => new URL(page.url()).pathname).toBe('/mars/hw-time');
        await expect(panel(page, 'tree')).toBeVisible();
        await expect(panel(page, 'current').getByRole('img')).toBeVisible();
        await expect(panel(page, 'previous')).toHaveCount(0);
      }
    });
  }
});

test.describe('HW Time query history — drill steps from the SDK (#2770)', () => {
  test('two history rows that differ only in the Motion step read differently', async ({ page }, testInfo) => {
    await signInAs(page, 'engineer');
    await page.goto(`${TARGETED_SCREEN}${TWO_DAYS}`);
    await expectScopeValid(page, 'MEM · 메모리');
    const candidate = (motion: string) => '?' + new URLSearchParams([['v', '1'], ['scopeId', 'MEM'], ['roomNames', 'PHOTO'],
      ['from', '2026-09-24T00:00:00'], ['to', '2026-09-26T00:00:00'], ['moduleType', 'PM'], ['drillMotion', motion]]).toString();
    await page.evaluate(([pump, chuck]) => {
      localStorage.setItem('platform:query-history:v1:' + JSON.stringify([1, 'engineer', 'hw-time', 'MEM']), JSON.stringify({ schemaVersion: 1, entries: [
        { id: 'pump', query: pump, schemaVersion: 1, count: 1, lastAppliedAt: 2 },
        { id: 'chuck', query: chuck, schemaVersion: 1, count: 1, lastAppliedAt: 1 },
      ] }));
    }, [candidate('Pump'), candidate('Chuck')]);
    await page.reload();
    await expectScopeValid(page, 'MEM · 메모리');
    // While the hierarchy loads the page has no panel workspace yet, so the bar draws its plain layout and redraws as the workspace
    // line once the panels mount; an editor opened before that is replaced and its history popover lost (#3362). Open it after.
    await expect(panel(page, 'tree')).toBeVisible();
    const bar = queryBar(page);
    await expandQueryBar(page, bar);
    await queryEditor(page, bar).getByRole('button', { name: '최근 조건', exact: true }).click();
    const rows = page.getByRole('list', { name: '최근 조회 조건' });
    await expect(rows.getByRole('button', { name: /Module 타입 PM · Motion Pump/ })).toBeVisible();
    await expect(rows.getByRole('button', { name: /Module 타입 PM · Motion Chuck/ })).toBeVisible();
    await evidence(page, testInfo, 'hw-time-history-drill-steps');
  });
});

test.describe('HW Time kept placement (#3451)', () => {
  const PM1_STEP = `${SCREEN}&roomNames=PHOTO${TWO_DAYS}&moduleType=PM&drillMotion=Chuck&drillModule=PM1&trend=PM2/Chuck`;
  const MOTION_STEP = `${SCREEN}&roomNames=PHOTO${TWO_DAYS}&moduleType=PM&drillMotion=Chuck`;
  const HISTOGRAM = '분포 · 히스토그램';
  const box = async (page: Page, id: string) => (await panel(page, id).boundingBox())!;

  test('a histogram split below comes back below after a stage URL round trip with unrelated pane resizes while it is away', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(PM1_STEP);
    await add(page, HISTOGRAM);
    await page.getByRole('button', { name: `${HISTOGRAM} 동작`, exact: true }).click();
    await page.getByText('아래로 나누기', { exact: true }).click();
    await expect.poll(async () => (await box(page, 'distribution')).y).toBeGreaterThan((await box(page, 'current')).y + 100);

    // Opening the Motion step by URL reads its stored state without the histogram, so its placement is now kept.
    await page.goto(MOTION_STEP);
    await expect(workspace(page).getByRole('tab', { name: HISTOGRAM, exact: true })).toHaveCount(0);

    // While it is away, resize the Motion step's own panes (the sashes right of the tree and of the previous step).
    // These sashes belong to the Motion step, outside the branch whose placement is kept.
    for (const [from, dx] of [['tree', 47], ['previous', -61]] as const) {
      const b = await box(page, from);
      const sash = { x: b.x + b.width + 3, y: b.y + b.height / 2 };
      await page.mouse.move(sash.x, sash.y);
      await page.mouse.down();
      await page.mouse.move(sash.x + dx, sash.y, { steps: 8 });
      await page.mouse.up();
      await expect.poll(async () => Math.round((await box(page, from)).width)).not.toBe(Math.round(b.width));
    }

    await page.getByRole('button', { name: 'PM1 단계로 이동', exact: true }).click();
    await expect.poll(() => query(page).get('drillModule')).toBe('PM1');
    await page.goto(PM1_STEP);
    await add(page, HISTOGRAM);

    const histogramTab = workspace(page).getByRole('tab', { name: HISTOGRAM, exact: true });
    await expect(histogramTab).toBeVisible();
    // Its own group, not a tab beside the main chart, and below the current chart.
    await expect(histogramTab.locator('xpath=ancestor::*[@role="tablist"][1]').getByRole('tab')).toHaveCount(1);
    const [current, distribution] = [await box(page, 'current'), await box(page, 'distribution')];
    expect(distribution.y).toBeGreaterThanOrEqual(current.y + current.height - 2);
    expect(Math.abs(distribution.x - current.x)).toBeLessThan(4);
    await expect(panel(page, 'distribution').getByText('PM1 · Chuck 회차 240개 · 설비 10', { exact: true })).toBeVisible();
    await evidence(page, testInfo, 'hw-time-kept-placement');
  });
});

test.describe('HW Time workspace layout — stack track gaps (#3531)', () => {
  const allPanels = ['current', 'tree', 'previous', 'default-trend', 'table'];
  const fixturePx = [300, 500, 350, 425, 275];

  for (const count of [1, 2, 3, 4, 5]) {
    test(`draws ${count} stored stack rows`, async ({ page }, testInfo) => {
      await signInAs(page, 'engineer');
      const rows = [allPanels.slice(0, allPanels.length - count + 1), ...allPanels.slice(allPanels.length - count + 1).map((id) => [id])];
      const px = fixturePx.slice(0, count);
      const children = rows.map((panels) => ({ type: 'group', panels, active: panels[0] }));
      await page.addInitScript((seed) => {
        localStorage.setItem('platform:workspace:v2:engineer:hw-time:hw-time-v2', JSON.stringify(seed));
      }, {
        version: 2, preset: 'step',
        layout: { mode: 'stack', rows: children.map((node, index) => ({ node, px: px[index] })) },
        preferredSeen: Object.fromEntries(allPanels.map((id) => [id, 20_000])),
      });
      await page.goto(`${TARGETED_SCREEN}${TWO_DAYS}&moduleType=PM&drillMotion=Pump&drillModule=PM1&trend=PM2/Pump&pins=table`);
      const separators = workspace(page).locator('[data-dock-row-separator]');
      await expect(separators).toHaveCount(count);
      await expect.poll(() => separators.evaluateAll((nodes) => nodes.map((node) => Number(node.getAttribute('aria-valuenow'))))).toEqual(px);

      const drawn = () => Promise.all(rows.map(([id]) => workspace(page).locator(`[data-tab-panel-id="${id}"]`)
        .evaluate((tab) => tab.closest('.dv-groupview')!.getBoundingClientRect().height)));
      await expect.poll(drawn).toEqual(px);
      await evidence(page, testInfo, `workspace-stack-track-gaps-${count}-rows`);
    });
  }
});

// #3655: In the narrow «표로 보기» panel, short columns stay on one line, long reasons can wrap,
// and sideways scrolling keeps neighbouring texts apart.
test.describe('HW Time narrow heatmap table spacing (#3655)', () => {
  const MIN_CELL_GAP_PX = 8;
  const MAX_LINE_HEIGHT_PX = 24;
  const FIRST_ROWS = 3;
  const SAME_LINE_PX = 4;
  const NARROW_PANEL_PX = 320;
  const RECIPE_UNSPLIT_REASON = 'Recipe·PPID별 통계가 아직 없어 HTM과 비교할 수 없습니다.';
  const centre = (box: { top: number; bottom: number }) => (box.top + box.bottom) / 2;
  type Box = { left: number; right: number; top: number; bottom: number };
  type RowBoxes = { data: { text: Box; cell: Box }[]; controls: Box[] };
  const hasArea = (box: Box) => box.right > box.left && box.bottom > box.top;
  // Per data row: the text box of each cell, and the boxes of the selection controls in the last cell.
  const measure = (rows: Locator) => rows.evaluateAll((trs): RowBoxes[] => trs.map(tr => {
    const box = ({ left, right, top, bottom }: DOMRect): Box => ({ left, right, top, bottom });
    const cells = Array.from(tr.querySelectorAll('td'));
    const data = cells.slice(0, -1).map(cell => {
      const range = document.createRange();
      range.selectNodeContents(cell);
      return { text: box(range.getBoundingClientRect()), cell: box(cell.getBoundingClientRect()) };
    });
    // Controls differ in height (checkbox vs. toolbar button), so they are compared by their element boxes' centres.
    const controls = Array.from(cells.at(-1)!.querySelectorAll('button, [role="checkbox"]')).filter((el, _, all) => !all.some(other => other !== el && other.contains(el))).map(el => box(el.getBoundingClientRect()));
    return { data, controls };
  }));

  test('keeps neighbouring cell texts apart and the selection controls on one line', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInAs(page, 'engineer');
    await page.goto(`${SCREEN}&roomNames=PHOTO&from=2026-09-24T00:00:00&to=2026-09-26T00:00:00&moduleType=PM&drillMotion=Pump&drillModule=PM1&trend=PM2/Pump&pins=heatmap&pins=table&focus=PHOTO0103`);
    const heat = panel(page, 'heatmap');
    const table = heat.getByRole('table');
    // The heatmap shares a dock group with other panels; its tab is not the selected one on entry.
    await workspace(page).getByRole('tab', { name: /^설비 × Module 히트맵/ }).click();
    await heat.getByRole('button', { name: '표로 보기', exact: true }).click();
    // The cells are the first row group; columns and rows without a cell follow in groups of their own.
    const firstRows = table.locator(`tbody:first-of-type > tr:nth-child(-n+${FIRST_ROWS})`);
    await expect(firstRows).toHaveCount(FIRST_ROWS);
    // Reproduction conditions first: the detail drawer is open and the table sits in a narrow panel (~270px).
    const scroller = table.locator('..');
    await expect(page.getByRole('complementary', { name: '상세 패널' }).getByRole('dialog')).toBeVisible();
    await expect.poll(() => scroller.evaluate(el => el.clientWidth)).toBeLessThanOrEqual(NARROW_PANEL_PX);

    const statusColumn = await table.getByRole('columnheader', { name: '상태', exact: true })
      .evaluate(header => (header as HTMLTableCellElement).cellIndex);
    expect(statusColumn).toBeGreaterThan(0);
    for (let row = 0; row < FIRST_ROWS; row += 1) {
      const reason = firstRows.nth(row).getByRole('cell').nth(statusColumn);
      await expect(reason).toBeVisible();
      await expect(reason, `row ${row}: full Recipe-unsplit explanation`).toHaveText(RECIPE_UNSPLIT_REASON);
    }

    const rows = await measure(firstRows);
    expect(rows).toHaveLength(FIRST_ROWS);
    for (const [row, { data }] of rows.entries()) {
      const { text, cell } = data[statusColumn]!;
      expect(hasArea(text), `row ${row}: status text has bounds`).toBe(true);
      expect(hasArea(data[statusColumn - 1]!.text), `row ${row}: text before status has bounds`).toBe(true);
      expect(text.left, `row ${row}: status text fits at left`).toBeGreaterThanOrEqual(cell.left);
      expect(text.right, `row ${row}: status text fits at right`).toBeLessThanOrEqual(cell.right);
      expect(text.top, `row ${row}: status text fits at top`).toBeGreaterThanOrEqual(cell.top);
      expect(text.bottom, `row ${row}: status text fits at bottom`).toBeLessThanOrEqual(cell.bottom);

      for (const [column, { text }] of data.entries()) {
        if (!hasArea(text)) continue;
        const previous = data[column - 1]?.text;
        if (previous && hasArea(previous)) {
          expect(text.left - previous.right, `row ${row}: cells ${column - 1} and ${column} gap`).toBeGreaterThanOrEqual(MIN_CELL_GAP_PX);
        }
        if (column !== statusColumn) {
          expect(text.bottom - text.top, `row ${row}: cell ${column} height`).toBeLessThanOrEqual(MAX_LINE_HEIGHT_PX);
        }
      }
    }
    // The short columns retain their width, and the narrow panel scrolls sideways.
    expect(await scroller.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);

    // The alignment is judged on a row that has both controls (an observed cell); none found fails the test instead of skipping.
    const both = table.getByRole('row').filter({ has: page.getByRole('checkbox') }).filter({ has: page.getByRole('button', { name: '상세', exact: true }) }).first();
    await expect(both).toBeVisible();
    const [{ controls }] = await measure(both);
    expect(controls).toHaveLength(2);
    expect(Math.abs(centre(controls[0]!) - centre(controls[1]!))).toBeLessThanOrEqual(SAME_LINE_PX);
    await evidence(page, testInfo, 'narrow-heatmap-table-spacing');
  });
});

test.describe('HW Time compact workspace front tab (#4754)', () => {
  test('keeps «현재 단계» and its «원본 행» drawer open when the compact arrangement changes beside another screen (#4754 A)', async ({ page }, testInfo) => {
    test.setTimeout(60_000);
    await signInAs(page, 'engineer');
    await page.goto(`${SCREEN}&roomNames=PHOTO${TWO_DAYS}&moduleType=PM&drillMotion=Pump&drillModule=PM1&trendRange=09-24/09-25&motionEquipment=PHOTO0105`);
    const openBeside = page.getByRole('button', { name: '옆에 열기', exact: true }).first();
    await expect(openBeside).toBeVisible();
    await openBeside.click();
    await page.getByRole('menuitem', { name: /사이클타임 상세/ }).click();
    await expect(page.locator('[data-side-screen]')).toBeVisible();

    const mainWorkspace = page.locator('#platform-main').getByRole('region', { name: 'HW Time 분석 영역', exact: true });
    const currentTab = mainWorkspace.getByRole('tab', { name: '현재 단계', exact: true });
    await currentTab.click();
    await expect(currentTab).toHaveAttribute('aria-selected', 'true');

    const currentPanel = mainWorkspace.locator('[data-dock-panel="current"]');
    const nextAnalysis = currentPanel.getByRole('group', { name: '다음 분석', exact: true });
    await nextAnalysis.getByRole('button', { name: '원본 행', exact: true }).click();
    const rawRowsDrawer = page.getByRole('dialog', { name: '원본 행', exact: true });
    await expect(rawRowsDrawer).toBeVisible();

    // Open the first raw table: compact layout switches (`trendInTab` false -> true).
    await nextAnalysis.getByRole('button', { name: '새 패널', exact: true }).click();
    await page.getByRole('dialog', { name: '새 패널', exact: true }).getByRole('option', { name: '원본 표', exact: true }).click();
    const rawTableTab = mainWorkspace.getByRole('tab', { name: '원본 표', exact: true });
    await expect(rawTableTab).toBeVisible();
    // «현재 단계» stays in front and its «원본 행» drawer stays open.
    await expect(currentTab).toHaveAttribute('aria-selected', 'true');
    await expect(rawRowsDrawer).toBeVisible();
    await evidence(page, testInfo, 'compact-front-after-raw-table-open');

    // Remove the raw table: compact layout switches back (`trendInTab` true -> false).
    await rawTableTab.click();
    await mainWorkspace.getByRole('button', { name: '원본 표 동작', exact: true }).click();
    await page.getByRole('menuitem', { name: '삭제', exact: true }).click();
    await expect(rawTableTab).toHaveCount(0);
    await expect(currentTab).toHaveAttribute('aria-selected', 'true');
    await expect(rawRowsDrawer).toBeVisible();
    await evidence(page, testInfo, 'compact-front-after-raw-table-remove');
  });

  test('keeps «앞 단계» in front in the side screen after switching to another main tab and returning (#4754 B)', async ({ page }, testInfo) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInAs(page, 'engineer');
    // Open HW Time in the main screen with a selected range, then open HW Time beside it in the side screen.
    await page.goto(`${SCREEN}&roomNames=PHOTO${TWO_DAYS}&moduleType=PM&drillMotion=Pump&drillModule=PM1&trendRange=09-24/09-25`);
    const openBeside = page.getByRole('button', { name: '옆에 열기', exact: true }).first();
    await expect(openBeside).toBeVisible();
    await openBeside.click();
    await page.getByRole('menuitem', { name: /HW Time/ }).click();

    const side = page.locator('[data-side-screen]');
    await expect(side).toBeVisible();
    const sideWorkspace = side.getByRole('region', { name: 'HW Time 분석 영역', exact: true });
    // Drill to Module in the side screen so «앞 단계» shares a compact tab group, then bring «앞 단계» to the front.
    await sideWorkspace.locator('[data-dock-panel="tree"] [role="treeitem"][data-id="PM"]').first().getByText('PM', { exact: true }).click();
    await sideWorkspace.locator('[data-dock-panel="tree"] [role="treeitem"][data-id="PM/Pump"]').first().getByText('Pump', { exact: true }).click();
    await sideWorkspace.locator('[data-dock-panel="tree"] [role="treeitem"][data-id="PM/Pump/PM1"]').first().getByText('PM1', { exact: true }).click();
    const previousTab = sideWorkspace.getByRole('tab', { name: '앞 단계', exact: true });
    await expect(previousTab).toBeVisible();
    // Select another tab first if Part A carried «앞 단계» in front, then explicitly bring «앞 단계» to the front.
    const tableTab = sideWorkspace.getByRole('tab', { name: '설비 목록', exact: true });
    await tableTab.click();
    await expect(previousTab).toHaveAttribute('aria-selected', 'false');
    await previousTab.click();
    await expect(previousTab).toHaveAttribute('aria-selected', 'true');

    // Open another main tab via the primary navigation, then switch back to the first tab.
    await page.getByRole('navigation', { name: '시스템 레일' }).getByRole('button', { name: '생산성 분석', exact: true }).click();
    await page.getByRole('navigation', { name: '주 메뉴' }).getByRole('link', { name: '생산성 개요', exact: true }).click();
    const strip = page.getByRole('tablist', { name: '열린 탭', exact: true });
    await expect(strip.getByRole('tab', { name: /^생산성 개요/ })).toHaveAttribute('aria-selected', 'true');

    await strip.getByRole('tab', { name: /^HW Time/ }).click();
    await expect(sideWorkspace).toBeVisible();
    await expect(sideWorkspace.getByRole('tab', { name: '앞 단계', exact: true })).toHaveAttribute('aria-selected', 'true');
    await evidence(page, testInfo, 'compact-front-side-after-tab-return');
  });
});

test.describe('HW Time narrow row horizontal scroll (#4753)', () => {
  test('reaches the last panel in a 306px workspace beside another screen by wheel, scroll and keyboard (#4753)', async ({ page }, testInfo) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInAs(page, 'engineer');
    await page.goto(`${SCREEN}&roomNames=PHOTO${TWO_DAYS}&moduleType=PM&drillMotion=Pump&drillModule=PM1&trendRange=09-24/09-25`);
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

    // Drill to Module step and choose «현재 단계».
    await sideWorkspace.locator('[data-dock-panel="tree"] [role="treeitem"][data-id="PM"]').first().getByText('PM', { exact: true }).click();
    await sideWorkspace.locator('[data-dock-panel="tree"] [role="treeitem"][data-id="PM/Pump"]').first().getByText('Pump', { exact: true }).click();
    await sideWorkspace.locator('[data-dock-panel="tree"] [role="treeitem"][data-id="PM/Pump/PM1"]').first().getByText('PM1', { exact: true }).click();
    const currentTab = sideWorkspace.getByRole('tab', { name: '현재 단계', exact: true });
    await expect(currentTab).toBeVisible();
    await currentTab.click();
    await expect(currentTab).toHaveAttribute('aria-selected', 'true');

    const beforeDir = process.env.AP_CAPTURE_4753_BEFORE;
    if (beforeDir) {
      await page.emulateMedia({ colorScheme: 'light' });
      await page.screenshot({ path: `${beforeDir}/rest-light.png` });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.screenshot({ path: `${beforeDir}/rest-dark.png` });
      await page.emulateMedia({ colorScheme: 'light' });
    }

    const scroller = sideWorkspace.locator('[data-dock-split][data-dock-scrolls]').first();
    await expect(scroller).toBeVisible();
    const lastGroup = scroller.locator('[data-dock-group]:not([hidden])').last();
    const lastTab = lastGroup.locator('[role="tab"][aria-selected="true"]').first();
    await expect(lastTab).toBeVisible();

    const afterDir = process.env.AP_CAPTURE_4753_AFTER;
    if (afterDir) {
      await page.emulateMedia({ colorScheme: 'light' });
      await page.screenshot({ path: `${afterDir}/rest-light.png` });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.screenshot({ path: `${afterDir}/rest-dark.png` });
      await page.emulateMedia({ colorScheme: 'light' });
    }

    const lastRightPastWorkspace = async () => {
      const [ws, group] = [(await sideWorkspace.boundingBox())!, (await lastGroup.boundingBox())!];
      return group.x + group.width - (ws.x + ws.width);
    };
    const scrollerScrollLeft = () => scroller.evaluate(el => el.scrollLeft);

    // 1) Reach the last panel by horizontal wheel.
    const scrollerBox = (await scroller.boundingBox())!;
    await page.mouse.move(scrollerBox.x + scrollerBox.width / 2, scrollerBox.y + scrollerBox.height / 2);
    await page.mouse.wheel(600, 0);
    await expect.poll(scrollerScrollLeft).toBeGreaterThan(0);
    await expect.poll(lastRightPastWorkspace).toBeLessThanOrEqual(1);
    await evidence(page, testInfo, 'narrow-row-scrolled-wheel');

    // 2) Reset and reach by scrolling (as dragging the scrollbar does).
    await scroller.evaluate(el => { el.scrollLeft = 0; });
    await expect.poll(scrollerScrollLeft).toBe(0);
    await scroller.evaluate(el => { el.scrollLeft = el.scrollWidth - el.clientWidth; });
    await expect.poll(scrollerScrollLeft).toBeGreaterThan(0);
    await expect.poll(lastRightPastWorkspace).toBeLessThanOrEqual(1);

    if (afterDir) {
      await page.emulateMedia({ colorScheme: 'light' });
      await page.screenshot({ path: `${afterDir}/scrolled-end-light.png` });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.screenshot({ path: `${afterDir}/scrolled-end-dark.png` });
      await page.emulateMedia({ colorScheme: 'light' });
    }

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
    // Point 3: reveals the whole group when it fits, or aligns its left edge when wider than the 306px workspace.
    await expect.poll(async () => {
      const [ws, group] = [(await sideWorkspace.boundingBox())!, (await lastGroup.boundingBox())!];
      return group.width > ws.width
        ? Math.abs(group.x - ws.x) <= 1
        : group.x >= ws.x - 1 && group.x + group.width <= ws.x + ws.width + 1;
    }).toBe(true);
    await evidence(page, testInfo, 'narrow-row-keyboard-last');

    if (afterDir) {
      await page.emulateMedia({ colorScheme: 'light' });
      await page.screenshot({ path: `${afterDir}/focus-last-light.png` });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.screenshot({ path: `${afterDir}/focus-last-dark.png` });
      await page.emulateMedia({ colorScheme: 'light' });
    }
  });
});
