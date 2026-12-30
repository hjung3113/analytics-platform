import { storedPercent } from '../../../tooling/test-support/storedPercent'; // O-1 owner decision
import { browserPreferenceKey } from './support';
import { type Locator, type Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { PERIOD, PRODUCTIVITY, openSwitcher, chooseSystem, headerMore, periodPreset, startWithQueryBarOpen } from './contract-helpers';
import { chooseWorkspacePreset, evidence, expectFooterClear, expectSelectionFooterClear, expectStatisticsInTip, expandPageHead, holdRangeDrag, expectWorkspacePreset, layoutMenuClosed, pageConditions, pinQueryEditor, resetWorkspaceLayout, workspaceHeight, workspaceLayout, mainHeading, nextFrames, query, scrollOffsets, settleOn, settledBox, setScenario, signInAs } from './support';

/**
 * Platform contract checks (#44). Each `describe` is one contract area of docs/06; each test is one reported check.
 * Menu screens are only the consumers the contract is observed through — assertions target kernel/shell behavior.
 */
test.describe('분석 보드 계약 (16 §4–§7, ADR-0049·0051)', () => {
  // The default renderer is the dock since ADR-0067 2c; this contract pins the grid renderer, which stays the fallback.
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { localStorage.setItem('platform:board-layout-engine', 'grid'); });
  });
  type BoardTestRole = 'engineer' | 'viewer';
  type BoardPaneSeed = { menuId: string; params: Record<string, string>; query: string };
  type BoardSheetSeed = { id: string; name: string; layout: '1x1' | '1x2' | '2x1' | '2x2'; arrangement?: Partial<Record<'1x1' | '1x2' | '2x1' | '2x2', { columns: number[]; rows: number[][]; collapsed: number[] }>>; selected: number; panes: (BoardPaneSeed | null)[] };
  type BoardSeed = { v: 1; activeSheetId: string; sheets: BoardSheetSeed[] };

  const boardScreen = (query: string, menuId = 'productivity-overview'): BoardPaneSeed => ({ menuId, params: {}, query: `?${query}` });
  const boardOf = (first: BoardSheetSeed, ...rest: BoardSheetSeed[]): BoardSeed => ({ v: 1, activeSheetId: first.id, sheets: [first, ...rest] });
  const boardSheet = (id: string, name: string, layout: BoardSheetSeed['layout'], panes: BoardSheetSeed['panes']): BoardSheetSeed => ({ id, name, layout, selected: 0, panes });

  async function signInWithBoard(page: Page, role: BoardTestRole, board: BoardSeed) {
    await signInAs(page, role);
    await page.addInitScript(({ role: boardRole, value }) => {
      const seeded = `platform:board-fixture-seeded:${boardRole}`;
      if (sessionStorage.getItem(seeded)) return;
      localStorage.setItem(`platform:board:${boardRole}`, JSON.stringify(value));
      sessionStorage.setItem(seeded, '1');
    }, { role, value: board });
  }

  const boardPane = (page: Page, number: number) => page.getByRole('group', { name: `칸 ${number}` });
  const boardPaneHead = (page: Page, number: number) => boardPane(page, number).locator('[data-pane-head]');
  const boardContext = (page: Page, number: number) => page.getByRole('region', { name: `칸 ${number} · 분석 Context` });
  const productivityBody = (page: Page, number: number) => boardPane(page, number).getByRole('region', { name: '공정별 점유 구성', exact: true });
  const cycleTimeBody = (page: Page, number: number) => boardPane(page, number).getByRole('region', { name: '사이클타임 추세', exact: true });

  async function boardPeriodPreset(page: Page, number: number, name: string) {
    const context = boardContext(page, number);
    const preset = await periodPreset(page, name, context);
    await preset.locator.click();
    await preset.apply();
    if (await context.getAttribute('data-query-bar') !== null) {
      await expect(context.getByRole('button', { name: '조회 조건 펼치기' })).toHaveAttribute('aria-expanded', 'false');
    }
  }

  const sizingSheet = (id: string, detail = false) => boardSheet(id, '크기', '2x2', [
    boardScreen(`v=1&scopeId=MEM&${PERIOD}${detail ? '&focus=PHOTO0103' : ''}`, 'equipment-master'),
    boardScreen(`v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`), null, null,
  ]);
  async function sizingReady(page: Page) {
    await expect(boardPane(page, 1).getByRole('region', { name: '설비 마스터 목록' })).toBeVisible();
    await expect(productivityBody(page, 2)).toBeVisible();
  }
  async function boardGeometry(page: Page) {
    return page.locator('[data-board-grid]').evaluate(grid => {
      const rect = (element: Element) => { const r = element.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom, right: r.right }; };
      return { grid: rect(grid), panel: rect(grid.parentElement!), panes: Array.from(grid.querySelectorAll('[data-pane-id]')).map(pane => ({
        root: rect(pane), head: rect(pane.querySelector('[data-pane-head]')!), body: rect(pane.querySelector('[data-pane-body]')!),
      })) };
    });
  }

  // #4522: the refusal notice, its recovery button and the panel menu all fit a narrow pane.
  test('좁은 칸의 조회 거절: 패널 제목·안내·다시 조회 버튼이 겹치거나 잘리지 않는다', async ({ page }, testInfo) => {
    const refused = 'v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00';
    const sheet = boardSheet('narrow', '좁은 칸', '1x2', [boardScreen(refused), null]);
    sheet.arrangement = { '1x2': { columns: [35, 65], rows: [[100], [100]], collapsed: [] } };
    await signInWithBoard(page, 'engineer', boardOf(sheet));
    await page.goto('/board?sheet=narrow');
    const pane = boardPane(page, 1);
    for (const title of ['지표 요약', 'Job 처리량 추세']) {
      const panel = pane.getByRole('region', { name: title, exact: true });
      const retry = panel.locator('header').getByRole('button', { name: '이 2대 빼고 다시 조회' });
      await expect(retry).toBeVisible();
      const card = (await settledBox(panel))!;
      const button = (await settledBox(retry))!;
      const menu = (await settledBox(panel.getByRole('button', { name: `${title} 더보기` })))!;
      expect(button.x).toBeGreaterThanOrEqual(card.x);
      expect(button.x + button.width).toBeLessThanOrEqual(card.x + card.width);
      const apart = button.x + button.width <= menu.x || menu.x + menu.width <= button.x
        || button.y + button.height <= menu.y || menu.y + menu.height <= button.y;
      expect(apart, `${title}: recovery button and panel menu do not overlap`).toBe(true);
      expect(await panel.getByRole('heading', { name: title }).evaluate(h => h.scrollWidth - h.clientWidth)).toBeLessThanOrEqual(0);
      const heading = (await settledBox(panel.getByRole('heading', { name: title })))!;
      expect(Math.abs(heading.y + heading.height / 2 - (menu.y + menu.height / 2)), `${title}: level with the panel menu`).toBeLessThanOrEqual(1);
      if (title === '지표 요약') {
        const info = (await settledBox(panel.locator('header').getByRole('button', { name: '설명', exact: true })))!;
        expect(Math.abs(info.y + info.height / 2 - (menu.y + menu.height / 2)), 'the info button stays on the first line').toBeLessThanOrEqual(1);
      }
    }
    const banner = pane.locator('[data-outcome-banner]');
    const strip = (await settledBox(banner))!;
    const open = (await settledBox(banner.getByRole('button', { name: '조건 열기' })))!;
    expect(open.x + open.width).toBeLessThanOrEqual(strip.x + strip.width);
    expect(open.y + open.height).toBeLessThanOrEqual(strip.y + strip.height);
    expect(await banner.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
    // Wrapped lines keep the other wrapped banner's 6px padding inside the 1px border.
    const firstLine = (await settledBox(banner.getByText('집계 불가 ·', { exact: true })))!;
    expect(firstLine.y - strip.y).toBeGreaterThanOrEqual(7);
    expect(strip.y + strip.height - (open.y + open.height)).toBeGreaterThanOrEqual(7);
    const reason = banner.getByText('영향 설비 2대', { exact: true });
    expect(await reason.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
    await evidence(page, testInfo, 'board-narrow-refusal');
  });

  test('가장 좁은 칸에서도 공유 안내의 패널 링크가 잘리지 않고 포커스가 보인다 (#4522)', async ({ page }, testInfo) => {
    const refused = 'v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00';
    const sheet = boardSheet('narrowest-refusal', '가장 좁은 칸', '1x2', [boardScreen(refused), null]);
    sheet.arrangement = { '1x2': { columns: [25, 75], rows: [[100], [100]], collapsed: [] } };
    await signInWithBoard(page, 'engineer', boardOf(sheet));
    await page.goto('/board?sheet=narrowest-refusal');
    const banner = boardPane(page, 1).locator('[data-outcome-banner]');
    await expect(banner.getByRole('button', { name: '조건 열기' })).toBeVisible();
    await expect(banner.getByRole('button', { name: '확인할 항목' })).toBeAttached();
    const strip = (await settledBox(banner))!;
    for (const button of await banner.getByRole('button').all()) {
      const name = await button.innerText();
      const box = (await settledBox(button))!;
      expect(box.x, name).toBeGreaterThanOrEqual(strip.x);
      expect(box.x + box.width, name).toBeLessThanOrEqual(strip.x + strip.width);
      // An inner scroller clips a link that is laid out inside the strip.
      await button.focus();
      await expect(button, name).toBeInViewport({ ratio: 1 });
    }
    expect(await banner.evaluate(element => Array.from(element.querySelectorAll('*')).filter(child => getComputedStyle(child).overflowX === 'auto' && child.scrollWidth > child.clientWidth).length)).toBe(0);
    await evidence(page, testInfo, 'board-narrowest-refusal');
    // Menus choose the names: one with no place to break is broken inside the strip.
    const name = banner.getByRole('button', { name: '지표 요약', exact: true });
    await name.evaluate(element => { element.textContent = 'EQUIPMENT_UTILIZATION_AND_DOWNTIME_REASON_SUMMARY_BY_PROCESS_GROUP'; });
    const long = banner.getByRole('button', { name: /^EQUIPMENT_/ });
    await long.focus();
    await expect(long).toBeInViewport({ ratio: 1 });
    expect(await long.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
    expect(await banner.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  });

  test('좁은 칸에서 고른 구간의 요약과 조작이 서로 겹치지 않는다 (#4522)', async ({ page }, testInfo) => {
    const sheet = boardSheet('selection', '좁은 칸 구간', '1x2', [boardScreen(`v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`), null]);
    sheet.arrangement = { '1x2': { columns: [35, 65], rows: [[100], [100]], collapsed: [] } };
    await signInWithBoard(page, 'engineer', boardOf(sheet));
    await page.goto('/board?sheet=selection');
    await expectSelectionFooterClear(page, boardPane(page, 1).getByRole('region', { name: 'Job 처리량 추세', exact: true }));
    await evidence(page, testInfo, 'board-narrow-selection');
  });

  test('가장 좁은 칸에서도 고른 구간의 글자가 요약 밖으로 나가지 않는다 (#4522)', async ({ page }, testInfo) => {
    const sheet = boardSheet('narrowest', '가장 좁은 칸', '1x2', [boardScreen(`v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`), null]);
    sheet.arrangement = { '1x2': { columns: [25, 75], rows: [[100], [100]], collapsed: [] } };
    await signInWithBoard(page, 'engineer', boardOf(sheet));
    await page.goto('/board?sheet=narrowest');
    await expectSelectionFooterClear(page, boardPane(page, 1).getByRole('region', { name: 'Job 처리량 추세', exact: true }));
    await evidence(page, testInfo, 'board-narrowest-selection');
  });

  // #4522: the plot is taller than a 2x2 pane, so the action row opens below what the reader sees; in the cycle-time screen the dock panel scrolls too.
  // That dock panel is too low for the range statistics beside the plot, so they stand behind the info button (§16).
  for (const [menu, menuId, title, inTip] of [['생산성 개요', 'productivity-overview', 'Job 처리량 추세', []], ['사이클타임 상세', 'cycle-time', '사이클타임 추세', ['P50', 'P95']]] as const) {
    test(`2x2 칸의 ${menu}에서 구간을 끌어 고르면 조작이 보이는 만큼 한 번 스크롤한다 (#4522)`, async ({ page }, testInfo) => {
      const sheet = boardSheet('short', '낮은 칸', '2x2', [boardScreen(`v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`, menuId), null, null, null]);
      await signInWithBoard(page, 'engineer', boardOf(sheet));
      await page.goto('/board?sheet=short');
      const panel = boardPane(page, 1).getByRole('region', { name: title, exact: true }).filter({ has: page.getByRole('img') }).first();
      const before = await holdRangeDrag(page, panel);
      await nextFrames(page);
      expect(await scrollOffsets(panel), 'nothing moves while the drag is still going').toEqual(before);
      await page.mouse.up();
      await expectFooterClear(panel, { statistics: inTip.length > 0 ? 'tip' : 'footer' });
      expect(await scrollOffsets(panel), 'the pane scrolled').not.toEqual(before);
      await evidence(page, testInfo, `board-2x2-${menuId}`);
      // Only the drag scrolls: the reader's own scroll afterwards stays where they put it.
      await panel.getByRole('img').first().evaluate(element => element.scrollIntoView({ block: 'start' }));
      const chosen = await scrollOffsets(panel);
      await nextFrames(page);
      expect(await scrollOffsets(panel)).toEqual(chosen);
      if (inTip.length > 0) await expectStatisticsInTip(page, panel, inTip);
    });
  }

  // #4531: ECharts keeps a drag alive until the mouse button is released, so the release used to select the range the reader had cancelled.
  test('구간을 끌다가 Escape를 누르면 그 끌기만 취소되고 고른 구간과 화면은 그대로다 (#4531)', async ({ page }) => {
    const sheet = boardSheet('cancel', '끌기 취소', '1x2', [boardScreen(`v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`, 'cycle-time'), null]);
    sheet.arrangement = { '1x2': { columns: [35, 65], rows: [[100], [100]], collapsed: [] } };
    await signInWithBoard(page, 'engineer', boardOf(sheet));
    await page.goto('/board?sheet=cancel');
    const panel = boardPane(page, 1).getByRole('region', { name: '사이클타임 추세', exact: true }).filter({ has: page.getByRole('img') }).first();
    const chosen = panel.getByRole('region', { name: '선택 요약' }).getByText(/^선택 구간: /);
    const toggle = panel.getByRole('button', { name: '구간 선택', exact: true });
    const cancel = async (part?: readonly [number, number]) => {
      const before = await holdRangeDrag(page, panel, 'x', part);
      const plot = (await panel.getByRole('img').first().boundingBox())!;
      await page.mouse.move(plot.x + plot.width + 60, plot.y + plot.height / 2, { steps: 4 });
      await page.keyboard.press('Escape');
      await page.mouse.up();
      await nextFrames(page);
      expect(await scrollOffsets(panel), 'nothing scrolled').toEqual(before);
      await expect(toggle, 'range selection is still on').toHaveAttribute('aria-pressed', 'true');
    };

    await cancel();
    await expect(chosen, 'the release selects nothing').toHaveCount(0);

    // The same gesture works right away.
    await holdRangeDrag(page, panel);
    await page.mouse.up();
    await expect(chosen).toBeVisible();
    const kept = await chosen.innerText();

    const other = [0.5, 0.85] as const;
    await cancel(other);
    await expect(chosen, 'the earlier selection stays').toHaveText(kept);

    await holdRangeDrag(page, panel, 'x', other);
    await page.mouse.up();
    await expect(chosen).toBeVisible();
    await expect(chosen).not.toHaveText(kept);
  });

  // #4531: the release of a cancelled drag is still a click on the plot, which the editor took for a click outside itself.
  test('끌기를 Escape로 취소하고 그림 위에서 버튼을 놓아도 구간 편집기는 남고, 다음 Escape나 바깥 클릭으로 닫힌다 (#4531)', async ({ page }) => {
    const sheet = boardSheet('editor-stays', '편집기 유지', '1x2', [boardScreen(`v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`, 'cycle-time'), null]);
    await signInWithBoard(page, 'engineer', boardOf(sheet));
    await page.goto('/board?sheet=editor-stays');
    const panel = boardPane(page, 1).getByRole('region', { name: '사이클타임 추세', exact: true }).filter({ has: page.getByRole('img') }).first();
    const plot = panel.getByRole('img').first();
    const editor = page.getByRole('dialog', { name: '시작과 끝으로 구간 선택' });
    const toggle = panel.getByRole('button', { name: '구간 선택', exact: true });
    // The click that closes a dismissed popover arrives one task after the release.
    const cancelOnPlot = async () => {
      await holdRangeDrag(page, panel, 'x', [0.6, 0.85]);
      await expect(editor).toBeVisible();
      await plot.evaluate(element => { element.addEventListener('click', () => { element.setAttribute('data-clicked', ''); }, { once: true }); });
      await page.keyboard.press('Escape');
      await page.mouse.up();
      await expect(plot, 'the release was a click on the plot').toHaveAttribute('data-clicked', '');
      await plot.evaluate(element => { element.removeAttribute('data-clicked'); });
      await nextFrames(page);
      await expect(editor, 'the editor stays').toBeVisible();
      await expect(panel.getByRole('region', { name: '선택 요약' }).getByText(/^선택 구간: /)).toHaveCount(0);
    };

    await cancelOnPlot();
    await page.keyboard.press('Escape');
    await expect(editor).toHaveCount(0);

    await toggle.click();
    await cancelOnPlot();
    await page.mouse.click(2, 2);
    await expect(editor).toHaveCount(0);
  });

  // #4531: the chart library starts to listen outside its canvas only after a move inside it, so it never heard this release.
  test('플롯에서 누르자마자 밖으로 빠져나가 놓아도 구간을 고르고, 다음 누름이 앞의 끌기를 이어받지 않는다 (#4531)', async ({ page }) => {
    const sheet = boardSheet('fast', '빠른 끌기', '1x2', [boardScreen(`v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`, 'cycle-time'), null]);
    await signInWithBoard(page, 'engineer', boardOf(sheet));
    await page.goto('/board?sheet=fast');
    const panel = boardPane(page, 1).getByRole('region', { name: '사이클타임 추세', exact: true }).filter({ has: page.getByRole('img') }).first();
    const chosen = panel.getByRole('region', { name: '선택 요약' }).getByText(/^선택 구간: /);
    // Puts the plot and range selection in place.
    await holdRangeDrag(page, panel);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(chosen).toHaveCount(0);

    const plot = (await settledBox(panel.getByRole('img').first()))!;
    const middle = plot.y + plot.height / 2;
    await page.mouse.move(plot.x + plot.width * 0.5, middle);
    await page.mouse.down();
    await page.mouse.move(plot.x + plot.width + 60, middle);
    await page.mouse.up();
    await expect(chosen, 'a release outside selects').toBeVisible();
    const kept = await chosen.innerText();

    await page.mouse.move(plot.x + plot.width * 0.25, middle);
    await page.mouse.down();
    await page.mouse.up();
    await nextFrames(page);
    await expect(chosen, 'the next press is only a click').toHaveText(kept);
  });

  // #4531: the button can be released in another window, which this page never hears of.
  test('끌던 중에 창이 포커스를 잃으면 그 끌기는 끝나고, Escape는 원래 뜻대로 편집기를 닫으며 다시 끌 수 있다 (#4531)', async ({ page }) => {
    const sheet = boardSheet('blur', '창 전환', '1x2', [boardScreen(`v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`, 'cycle-time'), null]);
    await signInWithBoard(page, 'engineer', boardOf(sheet));
    await page.goto('/board?sheet=blur');
    const panel = boardPane(page, 1).getByRole('region', { name: '사이클타임 추세', exact: true }).filter({ has: page.getByRole('img') }).first();
    const chosen = panel.getByRole('region', { name: '선택 요약' }).getByText(/^선택 구간: /);
    const editor = page.getByRole('dialog', { name: '시작과 끝으로 구간 선택' });
    await holdRangeDrag(page, panel);
    await expect(editor).toBeVisible();
    // Playwright keeps every page focused, so the event is sent by hand. The mouse and its capture are real.
    await page.evaluate(() => { window.dispatchEvent(new FocusEvent('blur')); });
    await page.keyboard.press('Escape');
    await expect(editor, 'Escape is not taken by a drag that is over').toHaveCount(0);
    await page.mouse.up();
    await nextFrames(page);
    await expect(chosen, 'the release selects nothing').toHaveCount(0);

    await holdRangeDrag(page, panel);
    await page.mouse.up();
    await expect(chosen, 'a new drag selects').toBeVisible();
  });

  // Focus inside the editor the drag closes used to go back to its button with a scroll, which hid the row again.
  test('2x2 칸에서 빠른 구간을 쓴 뒤 끌어 골라도 조작이 보인 채로 남고, 적용 확인도 보인다 (#4522)', async ({ page }, testInfo) => {
    const sheet = boardSheet('editor', '편집기 뒤 끌기', '2x2', [boardScreen(`v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`), null, null, null]);
    await signInWithBoard(page, 'engineer', boardOf(sheet));
    await page.goto('/board?sheet=editor');
    const panel = boardPane(page, 1).getByRole('region', { name: 'Job 처리량 추세', exact: true }).filter({ has: page.getByRole('img') }).first();
    await panel.getByRole('button', { name: '구간 선택', exact: true }).click();
    await page.getByRole('group', { name: '빠른 구간 선택', exact: true }).first().getByRole('button', { name: '4시간' }).click();
    await holdRangeDrag(page, panel);
    await page.mouse.up();
    await expectFooterClear(panel);
    const summary = panel.getByRole('region', { name: '선택 요약' });
    await nextFrames(page);
    for (const button of await summary.getByRole('button').all()) await expect(button).toBeInViewport({ ratio: 1 });

    await summary.getByRole('button', { name: '분석 구간으로 적용' }).click();
    const confirm = summary.getByRole('group', { name: '구간 적용 확인' });
    await expect(confirm).toBeInViewport({ ratio: 1 });
    for (const name of ['적용', '취소']) await expect(confirm.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 });
    await evidence(page, testInfo, 'board-2x2-confirm');
  });

  test('«다음 분석» 줄이 조작을 두는 차트는 편집기를 쓴 뒤 끌어 골라도 스크롤하지 않는다 (#4522)', async ({ page }) => {
    await signInWithBoard(page, 'engineer', boardOf(boardSheet('next', '다음 분석', '2x2', [boardScreen(`v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`, 'hw-time'), null, null, null])));
    await page.goto('/board?sheet=next');
    const panel = boardPane(page, 1);
    const plot = panel.getByRole('img').first();
    await expect(plot).toBeVisible();
    const trigger = panel.getByRole('button', { name: '구간 선택', exact: true });
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('combobox', { name: '구간 시작' })).toBeFocused();
    // The chart's lower rows: its toolbar button is then above what the pane shows.
    await plot.evaluate(element => element.scrollIntoView({ block: 'end' }));
    await holdRangeDrag(page, panel, 'y');
    await expect(trigger).not.toBeInViewport();
    const before = await scrollOffsets(plot);
    await page.mouse.up();
    await expect(panel.getByRole('region', { name: '선택 요약' }).getByText(/^선택 구간: /)).toBeAttached();
    await expect(page.getByRole('combobox', { name: '구간 시작' })).toHaveCount(0);
    await nextFrames(page);
    expect(await scrollOffsets(plot)).toEqual(before);
  });

  // The pane's width changes in the DOM only, so nothing but the banner's own observer can notice it.
  test('공유 안내 띠는 다시 그리지 않아도 칸 너비가 줄면 여러 줄의 여백을 갖춘다 (#4522)', async ({ page }, testInfo) => {
    const refused = 'v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00';
    await signInWithBoard(page, 'engineer', boardOf(boardSheet('drag', '너비 끌기', '1x1', [boardScreen(refused)])));
    await page.goto('/board?sheet=drag');
    const banner = boardPane(page, 1).locator('[data-outcome-banner]');
    const reason = banner.getByText('집계 불가 ·', { exact: true });
    await expect(reason).toBeVisible();
    expect((await settledBox(banner))!.height).toBe(40);
    const frame = await banner.evaluateHandle(element => element.parentElement!);
    const wide = await frame.evaluate(element => element.clientWidth);
    for (let width = wide; width >= 400; width -= 60) {
      await frame.evaluate((element, px) => { element.style.width = `${px}px`; }, width);
      await nextFrames(page);
    }
    const strip = (await settledBox(banner))!;
    const last = (await settledBox(banner.getByRole('button', { name: '조건 열기' })))!;
    expect(last.y, 'the actions wrapped').toBeGreaterThan((await settledBox(reason))!.y + 16);
    expect((await settledBox(reason))!.y - strip.y).toBeGreaterThanOrEqual(7);
    expect(strip.y + strip.height - (last.y + last.height)).toBeGreaterThanOrEqual(7);
    await evidence(page, testInfo, 'board-banner-resized');
    await frame.evaluate(element => { element.style.width = ''; });
    await expect.poll(async () => (await banner.boundingBox())!.height, 'one line again').toBe(40);
  });

  test('칸 크기 D: 화면 안 비교, 열 조절·같은 열 접기 저장, 최대화 복원과 포커스', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithBoard(page, 'engineer', boardOf(sizingSheet('sizing')));
    await page.goto('/board?sheet=sizing'); await sizingReady(page);
    const initial = await boardGeometry(page);
    for (const pane of initial.panes) {
      expect(pane.head.y).toBeGreaterThanOrEqual(initial.grid.y);
      expect(pane.body.bottom).toBeLessThanOrEqual(Math.min(900, initial.panel.bottom));
      expect(pane.body.height).toBeGreaterThanOrEqual(120);
      expect(pane.head.height).toBe(40);
    }
    const splitter = page.getByRole('separator', { name: '열 너비 조절' });
    const beforeValue = Number(await splitter.getAttribute('aria-valuenow'));
    await splitter.press('ArrowRight');
    await expect.poll(async () => Number(await splitter.getAttribute('aria-valuenow'))).toBeGreaterThan(beforeValue);
    const resized = await boardGeometry(page);
    expect(resized.panes[0].root.width).toBeGreaterThan(initial.panes[0].root.width);
    expect(resized.panes[1].root.width).toBeLessThan(initial.panes[1].root.width);
    const savedValue = await splitter.getAttribute('aria-valuenow');
    await page.getByRole('button', { name: '칸 1 접기' }).click();
    const collapsed = await boardGeometry(page);
    expect(collapsed.panes[2].root.height).toBeGreaterThan(resized.panes[2].root.height);
    expect(collapsed.panes[3].root.height).toBeCloseTo(resized.panes[3].root.height, 0);
    await page.reload(); await expect(productivityBody(page, 2)).toBeVisible();
    await expect(splitter).toHaveAttribute('aria-valuenow', savedValue!);
    await expect(page.getByRole('button', { name: '칸 1 펼치기' })).toHaveAttribute('aria-expanded', 'false');
    const reloaded = await boardGeometry(page);
    expect(reloaded.panes[0].root.width).toBeCloseTo(resized.panes[0].root.width, 0);
    expect(reloaded.panes[2].root.height).toBeCloseTo(collapsed.panes[2].root.height, 0);
    // Retained DOM identity is observed directly, including hidden roots deliberately.
    await page.locator('[data-pane-id]').evaluateAll(panes => panes.forEach(pane => { (pane as HTMLElement).dataset.retainedProbe = 'same'; }));
    const trigger = page.getByRole('button', { name: '칸 2 최대화' });
    await trigger.click();
    for (const n of [1, 3, 4]) {
      await expect(boardPane(page, n)).toHaveCount(0);
      await expect(page.getByRole('group', { name: `칸 ${n}`, includeHidden: true })).toHaveCount(1);
      await expect(page.locator(`[data-pane-index="${n - 1}"]`)).toHaveAttribute('inert', '');
    }
    await page.getByRole('button', { name: '원래 크기로' }).press('Escape');
    await expect(trigger).toBeFocused();
    await expect(page.locator('[data-retained-probe="same"]')).toHaveCount(4);
    await expect(page.getByRole('button', { name: '칸 1 펼치기' })).toHaveAttribute('aria-expanded', 'false');
    await testInfo.attach('board-sizing-coordinates', { body: JSON.stringify({ initial, resized, collapsed, reloaded }, null, 2), contentType: 'application/json' });
    await evidence(page, testInfo, 'board-pane-sizing-D');
  });

  for (const populated of [true, false]) {
    test(`칸 크기 D 기하 행렬: ${populated ? '화면 있음' : '모두 빈 시트'}·상세·692px 경계·짧은 높이`, async ({ page }, testInfo) => {
      const seed = sizingSheet('matrix', populated);
      if (!populated) seed.panes = [null, null, null, null];
      seed.arrangement = { '2x2': { columns: [10, 90], rows: [[15, 85], [70, 30]], collapsed: [] } };
      await signInWithBoard(page, 'engineer', boardOf(seed));
      await page.goto('/board?sheet=matrix');
      if (populated) { await sizingReady(page); await expect(page.getByRole('complementary', { name: '상세 패널' }).getByRole('dialog')).toBeVisible(); }
      const coordinates = [];
      for (const width of [1440, 1280, 1120]) {
        await page.setViewportSize({ width, height: 900 });
        const grid = page.locator('[data-board-grid]');
        await expect(grid).toHaveAttribute('data-columns', populated && width === 1120 ? '1' : '2');
        if (populated) expect((await settledBox(page.getByRole('complementary', { name: '상세 패널' })))!.width).toBe(440);
        const geometry = await boardGeometry(page); coordinates.push({ width, geometry });
        for (const pane of geometry.panes) { expect(pane.body.height).toBeGreaterThanOrEqual(120); expect(pane.head.height).toBe(40); }
        if (!populated || width !== 1120) for (const pane of geometry.panes) {
          expect(pane.root.width).toBeGreaterThanOrEqual(340);
          expect(pane.body.bottom).toBeLessThanOrEqual(Math.min(900, geometry.panel.bottom));
        }
      }
      // Measure the real grid to choose viewport sizes immediately either side of its 692px content-box threshold.
      await page.setViewportSize({ width: 1440, height: 900 });
      const measuredWidth = (await page.locator('[data-board-grid]').boundingBox())!.width;
      for (const target of [691, 693]) {
        await page.setViewportSize({ width: Math.round(1440 - measuredWidth + target), height: 900 });
        await expect(page.locator('[data-board-grid]')).toHaveAttribute('data-columns', target < 692 ? '1' : '2');
        coordinates.push({ width: target, geometry: await boardGeometry(page) });
      }
      await page.setViewportSize({ width: 1440, height: 420 });
      const short = await boardGeometry(page); coordinates.push({ width: 1440, geometry: short });
      for (const pane of short.panes) expect(pane.body.height).toBeGreaterThanOrEqual(120);
      await expect(page.getByRole('tab', { name: '크기', exact: true })).toBeInViewport();
      await expect(page.getByRole('button', { name: '크기 초기화' })).toBeInViewport();
      await expect(page.locator('[data-board-context-row]')).toBeInViewport();
      if (!populated) await expect(page.getByRole('region', { name: '분석 화면 두 개를 넣어 나란히 비교하세요' })).toBeVisible();
      if (populated) {
        await page.getByRole('button', { name: '칸 2 최대화' }).click();
        await page.getByRole('button', { name: '칸 2 동작' }).click();
        await page.getByRole('menu').press('Escape');
        await expect(page.getByRole('button', { name: '원래 크기로' })).toBeVisible();
        await page.getByRole('button', { name: '원래 크기로' }).press('Escape');
        await expect(page.getByRole('complementary', { name: '상세 패널' }).getByRole('dialog')).toBeVisible();
        await page.getByRole('button', { name: '칸 2 최대화' }).click();
        await page.getByRole('button', { name: '상세 닫기' }).press('Escape');
        await expect(page.getByRole('button', { name: '원래 크기로' })).toBeVisible();
        await expect(page.getByRole('complementary', { name: '상세 패널' }).getByRole('dialog')).toHaveCount(0);
      }
      await testInfo.attach('board-matrix-coordinates', { body: JSON.stringify(coordinates, null, 2), contentType: 'application/json' });
      await evidence(page, testInfo, `board-sizing-matrix-${populated ? 'populated' : 'empty'}`);
    });
  }

  test('조건 독립: 칸 2 기간을 바꿔도 칸 1 Context와 본 화면 URL은 유지된다', async ({ page }, testInfo) => {
    const paneQuery = `v=1&scopeId=MEM&${PERIOD}`;
    await signInWithBoard(page, 'engineer', boardOf(boardSheet('independent', '독립', '1x2', [
      boardScreen(`${paneQuery}&roomNames=PHOTO`), boardScreen(`${paneQuery}&roomNames=ETCH`),
    ])));
    await page.goto(PRODUCTIVITY);
    await expect(mainHeading(page)).toHaveText('생산성 개요');
    const originalMainUrl = page.url();
    const rail = page.getByRole('navigation', { name: '시스템 레일' });
    await rail.getByRole('button', { name: '분석 보드' }).click();
    await expect(page.getByRole('heading', { name: '분석 보드' })).toBeVisible();

    const first = boardPane(page, 1);
    const firstHead = boardPaneHead(page, 1);
    const firstRoomChip = first.getByText('공정 PHOTO', { exact: true }).filter({ visible: true });
    await expect(firstHead).toContainText('생산성 개요');
    await expect(firstRoomChip).toBeVisible();
    const originalPeriodChip = '기간 2026-09-25 09:00 ~ 2026-09-26 09:00';
    const originalPeriod = boardContext(page, 1).getByRole('button', { name: '기간: 2026-09-25 09:00 ~ 2026-09-26 09:00 (24시간)' });
    await expect(originalPeriod).toBeVisible();

    await boardPane(page, 2).getByRole('button', { name: '칸 2 선택' }).click();
    await boardPeriodPreset(page, 2, '최근 7일');
    await expect(boardContext(page, 2).getByRole('button', { name: '기간: 2026-09-20 → 2026-09-26 (7일)' })).toBeVisible();
    await expect(boardPaneHead(page, 2).locator('[data-pane-chip="time"]')).toHaveText('기간 2026-09-20 → 2026-09-26 (7일)');
    await expect(firstHead.locator('[data-pane-chip="time"]')).toHaveText(originalPeriodChip);
    await expect(firstRoomChip).toBeVisible();

    await first.getByRole('button', { name: '칸 1 선택' }).click();
    await expect(boardContext(page, 1).getByRole('button', { name: '기간: 2026-09-25 09:00 ~ 2026-09-26 09:00 (24시간)' })).toBeVisible();
    // Opening the board from the rail replaces the main screen's entry (ADR-0087, #893): going back to it is `최소화`, which returns to the recorded address.
    await page.getByRole('button', { name: '최소화' }).click();
    await expect.poll(() => page.url()).toBe(originalMainUrl);
    expect(query(page).get('from')).toBe('2026-09-25T09:00:00');
    expect(query(page).get('to')).toBe('2026-09-26T09:00:00');
    expect(query(page).get('roomNames')).toBe('PHOTO');
    await evidence(page, testInfo, 'board-independent-pane-context');
  });

  test('일괄 적용: 모든 칸이 같은 조건이 되고 실행 취소가 차이 칩을 복원한다', async ({ page }, testInfo) => {
    const paneQuery = `v=1&scopeId=MEM&${PERIOD}`;
    const sourcePeriod = '기간: 2026-09-25 09:00 ~ 2026-09-26 09:00 (24시간)';
    await signInWithBoard(page, 'engineer', boardOf(boardSheet('apply', '적용', '1x2', [
      boardScreen(`${paneQuery}&roomNames=PHOTO`), boardScreen(`${paneQuery}&roomNames=ETCH`),
    ])));
    await page.goto('/board?sheet=apply');
    const first = boardPane(page, 1);
    const second = boardPane(page, 2);
    await expect(first.getByText('공정 PHOTO', { exact: true }).filter({ visible: true })).toBeVisible();
    await expect(second.getByText('공정 ETCH', { exact: true }).filter({ visible: true })).toBeVisible();

    await first.getByRole('button', { name: '칸 1 동작' }).click();
    // The chips come from the saved URL and show before the pane's Scope check answers; the item is enabled only after it.
    const applyAll = page.getByRole('menuitem', { name: '이 조건을 시트의 모든 칸에 적용' });
    await expect(applyAll).toBeEnabled();
    await applyAll.click();
    await expect(page.getByText('칸 1의 조건을 칸 2에 적용했습니다', { exact: true })).toBeVisible();
    await expect(first.getByText('공정 PHOTO', { exact: true }).filter({ visible: true })).toHaveCount(0);
    await expect(second.getByText('공정 ETCH', { exact: true }).filter({ visible: true })).toHaveCount(0);

    await first.getByRole('button', { name: '칸 1 선택' }).click();
    await expect(boardContext(page, 1).getByRole('button', { name: sourcePeriod, exact: true })).toBeVisible();
    await expect(boardContext(page, 1).getByRole('button', { name: /대상 조건 · .*공정: PHOTO/ })).toBeVisible();
    await second.getByRole('button', { name: '칸 2 선택' }).click();
    await expect(boardContext(page, 2).getByRole('button', { name: sourcePeriod, exact: true })).toBeVisible();
    await expect(boardContext(page, 2).getByRole('button', { name: /대상 조건 · .*공정: PHOTO/ })).toBeVisible();

    await page.getByRole('button', { name: '실행 취소' }).click();
    await expect(first.getByText('공정 PHOTO', { exact: true }).filter({ visible: true })).toBeVisible();
    await expect(second.getByText('공정 ETCH', { exact: true }).filter({ visible: true })).toBeVisible();
    await evidence(page, testInfo, 'board-apply-all-undo');
  });

  test('새로고침 시트 유지: 선택한 시트 URL과 화면이 유지되고 Back은 이전 시트로 간다', async ({ page }, testInfo) => {
    await signInWithBoard(page, 'engineer', boardOf(
      boardSheet('sheet-one', '기준', '1x1', [boardScreen(`v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`)]),
      // A day earlier, so yesterday is a real change within the mock's verified time domain.
      boardSheet('sheet-two', '비교', '1x1', [boardScreen('v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-24T09:00:00&to=2026-09-25T09:00:00', 'cycle-time')]),
    ));
    await page.goto('/board?sheet=sheet-one');
    await page.getByRole('tab', { name: '비교' }).click();
    await expect.poll(() => query(page).get('sheet')).toBe('sheet-two');
    await expect(boardPaneHead(page, 1)).toContainText('사이클타임 상세');
    await expect(cycleTimeBody(page, 1)).toBeVisible();
    await boardPeriodPreset(page, 1, '어제');
    const changedPeriod = '2026-09-25 → 2026-09-25 (1일)';
    await expect(boardContext(page, 1)).toContainText(changedPeriod);

    await page.reload();
    await expect.poll(() => query(page).get('sheet')).toBe('sheet-two');
    await expect(boardPaneHead(page, 1)).toContainText('사이클타임 상세');
    await expect(cycleTimeBody(page, 1)).toBeVisible();
    await expect(boardContext(page, 1)).toContainText(changedPeriod);
    await page.goBack();
    await expect.poll(() => query(page).get('sheet')).toBe('sheet-one');
    await expect(boardPaneHead(page, 1)).toContainText('생산성 개요');
    await expect(productivityBody(page, 1)).toBeVisible();
    await evidence(page, testInfo, 'board-sheet-reload-history');
  });

  test('업무 시스템 섞기: 한 시트의 MARS·CLAS·BRAVO 칸 머리에 서로 다른 업무 시스템 칩이 보인다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithBoard(page, 'engineer', boardOf(boardSheet('mixed', '섞기', '2x2', [
      boardScreen(`v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`),
      boardScreen(`v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`, 'operation-time'),
      boardScreen('v=1', 'metric-catalog'), null,
    ])));
    await page.goto('/board?sheet=mixed');
    await expect(productivityBody(page, 1)).toBeVisible();
    await expect(boardPaneHead(page, 1).locator('[data-pane-system]')).toHaveText('MARS');
    await expect(boardPaneHead(page, 2).locator('[data-pane-system]')).toHaveText('CLAS');
    await expect(boardPaneHead(page, 3).locator('[data-pane-system]')).toHaveText('BRAVO');
    await expect(boardPaneHead(page, 2)).toContainText('CLAS');
    await expect(boardPaneHead(page, 3)).toContainText('지표 카탈로그');
    await evidence(page, testInfo, 'board-mixed-systems');
  });

  test('열 수 없는 칸: 미등록 메뉴만 안내하고 다른 칸은 계속 그린다', async ({ page }, testInfo) => {
    await signInWithBoard(page, 'engineer', boardOf(boardSheet('unavailable', '복구', '1x2', [
      boardScreen(`v=1&scopeId=MEM&${PERIOD}`, 'removed-menu'),
      boardScreen(`v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`),
    ])));
    await page.goto('/board?sheet=unavailable');
    const unavailable = boardPane(page, 1);
    await expect(unavailable.getByText('더는 보드에서 열 수 없는 화면')).toBeVisible();
    await expect(unavailable.getByRole('button', { name: '비우기' })).toBeVisible();
    await expect(boardPaneHead(page, 2)).toContainText('생산성 개요');
    await expect(productivityBody(page, 2)).toBeVisible();
    await evidence(page, testInfo, 'board-unavailable-pane');
  });

  test('권한 칸: viewer에게 거부 상태만 보이고 칸 데이터는 없다', async ({ page }, testInfo) => {
    await signInWithBoard(page, 'viewer', boardOf(boardSheet('denied', '권한', '1x1', [
      boardScreen(`v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`),
    ])));
    await page.goto('/board?sheet=denied');
    const pane = boardPane(page, 1);
    await expect(pane.getByRole('heading', { name: '이 메뉴에 대한 권한이 없습니다' })).toBeVisible();
    await expect(pane.getByRole('table')).toHaveCount(0);
    await expect(pane.getByRole('row')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: '이 메뉴에 대한 권한이 없습니다' })).toHaveCount(1);
    // viewer holds metrics:view, so the BRAVO metric catalog is a placeable menu and the rail entry stays (16 §6).
    await expect(page.getByRole('navigation', { name: '시스템 레일' }).getByRole('button', { name: '분석 보드' })).toHaveCount(1);
    await evidence(page, testInfo, 'board-denied-pane');
  });

  test('분석 보드에 열기: 사이클타임 상세를 새 시트의 첫 칸으로 연다', async ({ page }, testInfo) => {
    await signInAs(page, 'engineer');
    await page.goto(`/mars/cycle-time?v=1&scopeId=MEM&roomNames=PHOTO&${PERIOD}`);
    await expect(mainHeading(page)).toHaveText('사이클타임 상세');
    const actions = await headerMore(page);
    await actions.getByRole('button', { name: '분석 보드에 열기…' }).click();
    const dialog = page.getByRole('dialog', { name: '분석 보드에 열기' });
    await expect(dialog.getByRole('radio', { name: '새 시트' })).toHaveAttribute('aria-checked', 'true');
    await dialog.getByRole('button', { name: '열기' }).click();
    await expect.poll(() => new URL(page.url()).pathname).toBe('/board');
    expect(query(page).get('sheet')).not.toBeNull();
    await expect(page.getByRole('tab', { name: '시트 2' })).toHaveAttribute('aria-selected', 'true');
    await expect(boardPaneHead(page, 1)).toContainText('사이클타임 상세');
    await expect(cycleTimeBody(page, 1)).toBeVisible();
    await evidence(page, testInfo, 'board-open-cycle-time-new-sheet');
  });
});

/**
 * The tallest vertical separator between side-by-side panels inside `scope`.
 * Returns its locator index and box so a test can drag it and find the same boundary again after a reload (#754).
 */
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
/** Presses a sash and moves it by `dx` px in steps, then stops with the button still down (the caller releases or leaves). */
async function holdSashBy(page: Page, sash: Locator, dx: number) {
  await sash.scrollIntoViewIfNeeded();
  const box = (await sash.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 20 });
  await nextFrames(page);
  return x + dx;
}

test.describe('분석 보드 dock 렌더러 (ADR-0067)', () => {
  type DockPaneSeed = { menuId: string; params: Record<string, string>; query: string };
  type DockSheetSeed = { id: string; name: string; layout: '1x1' | '1x2' | '2x1' | '2x2'; selected: number; panes: (DockPaneSeed | null)[] };

  const screenOf = (query: string): DockPaneSeed => ({ menuId: 'productivity-overview', params: {}, query: `?${query}` });
  const sheetOf = (id: string, name: string, layout: DockSheetSeed['layout'], panes: DockSheetSeed['panes']): DockSheetSeed => ({ id, name, layout, selected: 0, panes });
  const populated = (id: string, layout: DockSheetSeed['layout'], count: number) => sheetOf(id, '도킹', layout, Array.from({ length: count }, (_, i) => screenOf(`v=1&scopeId=MEM&${PERIOD}&roomNames=${['PHOTO', 'ETCH', 'CVD', 'DIFF'][i]}`)));

  /** The V1 board and the renderer flag go in the same init script, so the first load already draws the dock. */
  async function signInWithDockBoard(page: Page, sheets: DockSheetSeed[]) {
    await signInAs(page, 'engineer');
    await page.addInitScript(({ value }) => {
      const seeded = 'platform:board-fixture-seeded:engineer';
      localStorage.setItem('platform:board-layout-engine', 'dock');
      if (sessionStorage.getItem(seeded)) return;
      localStorage.setItem('platform:board:engineer', JSON.stringify(value));
      sessionStorage.setItem(seeded, '1');
    }, { value: { v: 1, activeSheetId: sheets[0].id, sheets } });
  }

  const paneTabs = (page: Page) => page.locator('[data-dock-layout] [role="tab"][data-tab-panel-id]');
  // A tab is named by the engine (`칸 N · 메뉴명`); its content is the badge, the name and the X.
  const paneTab = (page: Page, number: number) => paneTabs(page).and(page.locator(`[aria-label^="칸 ${number} · "]`));
  const groups = (page: Page) => page.locator('[data-dock-layout] .dv-groupview');
  // `has` matches inside each group, so its locator must not start at `[data-dock-layout]` (an ancestor of the group).
  const groupOfTab = (page: Page, number: number) => groups(page).filter({ has: page.locator(`[role="tab"][data-tab-panel-id][aria-label^="칸 ${number} · "]`) });
  const groupBody = (page: Page, number: number) => groupOfTab(page, number).locator('.dv-content-container');
  const contextOf = (page: Page, number: number) => page.getByRole('region', { name: `칸 ${number} · 분석 Context` });
  /** The pane's head is the right end of its group's strip: the maximize toggle and the one `⋯` menu. */
  const paneMenuOf = (page: Page, number: number) => groupOfTab(page, number).getByRole('button', { name: `칸 ${number} 동작` });
  const maximizeOf = (page: Page, number: number) => groupOfTab(page, number).getByRole('button', { name: `칸 ${number} 최대화` });
  /** Marks every pane root so a remount (which would re-query) shows as a lost mark. */
  const markPanes = (page: Page) => page.locator('[data-pane-id]').evaluateAll(panes => panes.forEach(pane => { (pane as HTMLElement).dataset.dockProbe = 'same'; }));
  const marked = (page: Page) => page.locator('[data-dock-probe="same"]');
  async function dockReady(page: Page, panes: number) {
    await page.goto('/board?sheet=dock');
    await expect(paneTabs(page)).toHaveCount(panes);
    // The tabs exist a frame before the engine shows its panels.
    await expect(page.locator('[data-dock-layout] [data-pane-body]')).toHaveCount(panes);
    await expect(page.locator('[data-dock-layout] [data-pane-body]').first()).toBeVisible();
  }
  /**
   * Drag only over loaded panes (KPI shown, no skeleton left). A skeleton the query replaces under the pointer shortly before the
   * release leaves the emulated mouse with no dragover on the new node, and the browser ends the drag without a drop (CI 39898726190,
   * 39899780320: dragenter on the new node, then dragleave + dragend within 20–260 ms). A real pointer keeps firing dragover.
   */
  async function panesLoaded(page: Page, panes: number) {
    await expect(page.locator('[data-dock-layout] [data-pane-body]').filter({ hasText: '물리 점유율' })).toHaveCount(panes);
    await expect(page.locator('[data-dock-layout] [data-pane-body] [role="status"][aria-busy]')).toHaveCount(0);
  }

  const panelHeadLabels = {
    ko: { kpi: '지표 요약', chart: 'Job 처리량 추세', table: '확인할 항목', info: '설명', trust: /^데이터 신뢰/, provisional: '잠정', mixed: '로직 버전 혼재' },
    en: { kpi: 'Metric summary', chart: 'Job throughput trend', table: 'Attention', info: 'Information', trust: /^Data trust/, provisional: 'Provisional', mixed: 'Logic versions mixed' },
  };

  for (const lang of ['ko', 'en'] as const) {
    test(`narrow board panel heads keep titles and controls clear (#4037, ${lang})`, async ({ page }, testInfo) => {
      const labels = panelHeadLabels[lang];
      await page.addInitScript(language => localStorage.setItem('platform:lang', language), lang);
      await signInWithDockBoard(page, [populated('dock', '1x2', 2)]);
      await page.goto('/board?sheet=dock');
      const pane = page.locator('[data-pane-index="0"]');
      // A chart keeps a second, screen-reader-only region inside its panel; the outer one comes first.
      const panelFor = (title: string) => pane.getByRole('region', { name: title, exact: true }).first();
      const headFor = (title: string) => panelFor(title).locator(':scope > header');
      const kpiTrust = headFor(labels.kpi).getByRole('button', { name: labels.trust });
      await expect(kpiTrust.getByText(labels.mixed, { exact: true })).toBeVisible();
      await expect(page.locator('[data-pane-index="1"]').getByRole('region', { name: labels.kpi, exact: true }).getByRole('button', { name: labels.trust })).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));

      const box = async (loc: Locator) => {
        await expect(loc).toBeVisible();
        const rect = (await loc.boundingBox())!;
        return { ...rect, right: rect.x + rect.width, bottom: rect.y + rect.height, middle: rect.y + rect.height / 2 };
      };
      const wideTitle = await box(headFor(labels.kpi).getByRole('heading', { name: labels.kpi }));
      expect(Math.abs((await box(kpiTrust)).middle - wideTitle.middle)).toBeLessThanOrEqual(1);

      const { sash, box: sashBox } = await verticalSash(page.locator('[data-board-dock]'));
      const paneBox = await box(pane);
      await dragSashBy(page, sash, paneBox.x - sashBox.x);
      // The dock clamps the track to 334px, with up to one extra CSS pixel on the rendered pane.
      const narrowPaneWidth = 334;
      await expect.poll(async () => Math.abs((await box(pane)).width - narrowPaneWidth)).toBeLessThanOrEqual(1);

      for (const [kind, title] of Object.entries({ kpi: labels.kpi, chart: labels.chart, table: labels.table })) {
        await test.step(kind, async () => {
          const head = headFor(title);
          const heading = head.getByRole('heading', { name: title, exact: true });
          const titleBox = await box(heading);
          const info = kind === 'chart' ? undefined : await box(head.getByRole('button', { name: labels.info, exact: true }));
          const menu = await box(head.getByRole('button', { name: lang === 'ko' ? `${title} 더보기` : `More for ${title}`, exact: true }));
          const trust = head.getByRole('button', { name: labels.trust });
          const trustBox = await box(trust);
          const panel = await box(panelFor(title));
          const controls = [titleBox, ...(info ? [info] : []), menu, trustBox];

          for (const [index, control] of controls.entries()) {
            expect(control.x).toBeGreaterThanOrEqual(panel.x);
            expect(control.right).toBeLessThanOrEqual(panel.right);
            expect(control.y).toBeGreaterThanOrEqual(panel.y);
            expect(control.bottom).toBeLessThanOrEqual(panel.bottom);
            for (const next of controls.slice(index + 1)) {
              const overlap = control.x < next.right && next.x < control.right && control.y < next.bottom && next.y < control.bottom;
              expect(overlap).toBe(false);
            }
          }
          // The table menu is centered against the title and subtitle together.
          expect(titleBox.middle).toBeGreaterThan(menu.y);
          expect(titleBox.middle).toBeLessThan(menu.bottom);
          if (info) expect(Math.abs(info.middle - titleBox.middle)).toBeLessThanOrEqual(1);

          if (kind === 'kpi') {
            expect(await heading.evaluate(element => element.scrollWidth)).toBeLessThanOrEqual(Math.ceil(titleBox.width));
            expect(trustBox.y).toBeGreaterThanOrEqual(menu.bottom);
            const icon = await box(trust.locator('svg.lucide-database'));
            for (const badge of [labels.provisional, labels.mixed]) {
              const badgeBox = await box(trust.getByText(badge, { exact: true }));
              expect(badgeBox.x).toBeGreaterThanOrEqual(trustBox.x);
              expect(badgeBox.right).toBeLessThanOrEqual(trustBox.right);
              expect(Math.abs(badgeBox.middle - icon.middle)).toBeLessThanOrEqual(1);
            }
          }
          if (kind !== 'chart') {
            await head.scrollIntoViewIfNeeded();
            await evidence(page, testInfo, `narrow-board-${kind}-head-${lang}`);
          }
        });
      }
    });
  }

  /**
   * Drags like a person: press, stepped move, a few small moves over the target, release. `dragTo` sends one move, and when a
   * pane's query resolves mid-drag the element under the pointer is replaced; with no later dragover the browser ends the drag
   * without a drop (CI 39782412595, reproduced at CPU throttle 6–8: 5–6 of 20). The engine draws panel content in an overlay above
   * the group body, so the point is "covered" by design — pointer coordinates, not an actionability check.
   */
  async function dragTab(page: Page, from: number, onto: Locator, position: { x: number; y: number }) {
    const source = (await paneTab(page, from).boundingBox())!;
    const target = (await onto.boundingBox())!;
    const x = target.x + position.x;
    const y = target.y + position.y;
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 8 });
    for (let i = 0; i < 6; i++) {
      await nextFrames(page);
      await page.mouse.move(x + (i % 2 === 0 ? -2 : 2), y);
    }
    await page.mouse.up();
  }

  test('마우스로 끈 칸 경계 크기는 보드에 저장되고 새로고침 뒤에도 남는다 (#754)', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithDockBoard(page, [populated('dock', '1x2', 2)]);
    await dockReady(page, 2);
    await panesLoaded(page, 2);
    const layout = page.locator('[data-dock-layout]').first();
    const before = await verticalSash(layout);
    const boardKey = () => page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('platform:board:v2:')).map(([, value]) => value).join('|'));
    const initial = await boardKey();
    await dragSashBy(page, before.sash, 120);
    // Compare with where the engine put the sash (minimum sizes, px rounding), not with the pointer.
    const dragged = (await before.sash.boundingBox())!;
    expect(dragged.x - before.box.x).toBeGreaterThan(60);
    await expect.poll(boardKey).not.toBe(initial);
    await page.reload();
    await dockReady(page, 2);
    await panesLoaded(page, 2);
    const after = await verticalSash(page.locator('[data-dock-layout]').first());
    expect(Math.abs(after.box.x - dragged.x)).toBeLessThanOrEqual(8);
  });

  test('탭을 고르면 그 칸이 선택되고 Context 바가 그 칸을 편집한다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithDockBoard(page, [populated('dock', '2x2', 4)]);
    await dockReady(page, 4);
    await expect(contextOf(page, 1)).toBeVisible();
    await paneTab(page, 3).click();
    await expect(contextOf(page, 3)).toBeVisible();
    await expect(paneTab(page, 3)).toHaveAttribute('aria-selected', 'true');
    await evidence(page, testInfo, 'board-dock-tab-select');
  });

  test('탭을 다른 그룹 가운데에 끌면 한 그룹의 두 탭이 되고 칸은 다시 마운트되지 않는다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithDockBoard(page, [populated('dock', '1x2', 2)]);
    await dockReady(page, 2);
    await panesLoaded(page, 2);
    await expect(groups(page)).toHaveCount(2);
    await markPanes(page);
    const body = groupBody(page, 1);
    const box = (await body.boundingBox())!;
    await dragTab(page, 2, body, { x: box.width / 2, y: box.height / 2 });
    await expect(groups(page)).toHaveCount(1);
    await expect(groups(page).first().locator('[role="tab"][data-tab-panel-id]')).toHaveCount(2);
    await expect(marked(page)).toHaveCount(2);
    await evidence(page, testInfo, 'board-dock-merge');
  });

  test('탭을 가장자리에 끌면 그룹이 나뉜다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithDockBoard(page, [populated('dock', '1x2', 2)]);
    await dockReady(page, 2);
    await panesLoaded(page, 2);
    const body = groupBody(page, 1);
    const box = (await body.boundingBox())!;
    await dragTab(page, 2, body, { x: box.width / 2, y: box.height / 2 });
    await expect(groups(page)).toHaveCount(1);
    await markPanes(page);
    const merged = groupBody(page, 1);
    const mergedBox = (await merged.boundingBox())!;
    await dragTab(page, 2, merged, { x: mergedBox.width - 6, y: mergedBox.height / 2 });
    await expect(groups(page)).toHaveCount(2);
    await expect(marked(page)).toHaveCount(2);
    await evidence(page, testInfo, 'board-dock-split');
  });

  test('탭의 Delete는 칸을 비우고 되돌리기로 복원한다 — 엔진 닫기는 없다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithDockBoard(page, [populated('dock', '1x2', 2)]);
    await dockReady(page, 2);
    await paneTab(page, 2).focus();
    await page.keyboard.press('Delete');
    await expect(paneTab(page, 2)).toHaveAttribute('aria-label', '칸 2 · 빈 칸');
    await expect(paneTabs(page)).toHaveCount(2);
    await expect(paneTab(page, 2)).toBeFocused();
    // The shell also puts each toast's text in a sr-only announcement (#886): query the visible toast item.
    await expect(page.locator('[data-toast-item]').getByText('칸 2를 비웠습니다')).toBeVisible();
    await evidence(page, testInfo, 'board-dock-delete-empties');
    // The pane is empty now: Delete on its tab does nothing more.
    await paneTab(page, 2).focus();
    await page.keyboard.press('Delete');
    await expect(paneTabs(page)).toHaveCount(2);
    await page.getByRole('button', { name: '실행 취소' }).click();
    await expect(paneTab(page, 2)).not.toHaveAttribute('aria-label', /빈 칸/);
  });

  test('열 경계는 방향키로 5%씩 움직인다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithDockBoard(page, [populated('dock', '1x2', 2)]);
    await dockReady(page, 2);
    const separator = page.getByRole('separator', { name: '칸 1과 칸 2 너비 조절' });
    const before = Number(await separator.getAttribute('aria-valuenow'));
    await separator.focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(async () => Number(await separator.getAttribute('aria-valuenow'))).toBeCloseTo(before + 5, 0);
    await evidence(page, testInfo, 'board-dock-separator');
  });

  test('KPI values stay on one line each at the narrowest dock pane (#4037)', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithDockBoard(page, [populated('dock', '1x2', 2)]);
    await dockReady(page, 2);
    const metrics = page.getByRole('group', { name: '칸 1', exact: true }).getByRole('region', { name: '지표 요약', exact: true });
    const cards = metrics.locator('button[aria-pressed]');
    const values = cards.locator('.t-stat, .t-stat-2');
    await expect(values).toHaveCount(5);
    await expect.poll(() => values.allTextContents()).toEqual(Array.from({ length: 5 }, () => expect.stringMatching(/\d/)));
    const originalValues = await values.allTextContents();
    const cardRows = () => cards.evaluateAll(nodes => new Set(nodes.map(node => Math.round(node.getBoundingClientRect().top))).size);
    await expect.poll(cardRows).toBe(1);

    const separator = page.getByRole('separator', { name: '칸 1과 칸 2 너비 조절' });
    await separator.press('Home');
    await expect.poll(async () => {
      const limit = await separator.getAttribute('aria-valuemin');
      return Math.abs(Number(await separator.getAttribute('aria-valuenow')) - Number(limit));
    }).toBeLessThan(1);
    await expect.poll(cardRows).toBe(2);
    expect(await values.allTextContents()).toEqual(originalValues);
    expect(await values.evaluateAll(nodes => nodes.flatMap(node => {
      const card = node.closest('button')!.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(node);
      const rects = Array.from(range.getClientRects());
      const enclosed = rects.every(rect => rect.left >= card.left - 1 && rect.right <= card.right + 1
        && rect.top >= card.top - 1 && rect.bottom <= card.bottom + 1);
      return rects.length === 1 && enclosed && node.scrollWidth <= node.clientWidth ? [] : [node.textContent];
    }))).toEqual([]);
    const selected = metrics.getByRole('button', { pressed: true });
    await expect(selected).toBeVisible();
    await expect(selected).toHaveCSS('box-shadow', /inset/);
    await evidence(page, testInfo, 'kpi-values-narrow-dock');

    // The real consumer has four cards. Reuse its rendered grid to exercise odd counts
    // and widths below the board's pane minimum without changing the viewport.
    const layouts = await selected.evaluate(card => {
      const grid = card.parentElement!;
      const plot = grid.parentElement!;
      const probe = plot.cloneNode(false) as HTMLElement;
      const sampleGrid = grid.cloneNode(false) as HTMLElement;
      probe.append(sampleGrid);
      document.body.append(probe);
      try {
        return [3, 5].map(count => {
          sampleGrid.replaceChildren(...Array.from({ length: count }, () => card.cloneNode(true)));
          return [640, 320, 240].map(width => {
            probe.style.width = `${width}px`;
            const cells = Array.from(sampleGrid.children);
            const firstTop = cells[0].getBoundingClientRect().top;
            return {
              columns: cells.filter(cell => cell.getBoundingClientRect().top === firstTop).length,
              vertical: cells.map(cell => parseFloat(getComputedStyle(cell).borderInlineEndWidth)),
              horizontal: cells.map(cell => parseFloat(getComputedStyle(cell).borderBlockStartWidth)),
            };
          });
        });
      } finally {
        probe.remove();
      }
    });
    expect(layouts).toEqual([
      [
        { columns: 3, vertical: [1, 1, 0], horizontal: [0, 0, 0] },
        { columns: 2, vertical: [1, 0, 0], horizontal: [0, 0, 1] },
        { columns: 1, vertical: [0, 0, 0], horizontal: [0, 1, 1] },
      ],
      [
        { columns: 5, vertical: [1, 1, 1, 1, 0], horizontal: [0, 0, 0, 0, 0] },
        { columns: 2, vertical: [1, 0, 1, 0, 0], horizontal: [0, 0, 1, 1, 1] },
        { columns: 1, vertical: [0, 0, 0, 0, 0], horizontal: [0, 1, 1, 1, 1] },
      ],
    ]);
  });

  async function overlongKpiFixture(page: Page) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithDockBoard(page, [populated('dock', '1x2', 2)]);
    await dockReady(page, 2);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const metrics = page.getByRole('group', { name: '칸 1', exact: true }).getByRole('region', { name: '지표 요약', exact: true });
    const card = metrics.getByRole('button').filter({ hasText: '사이클타임 P50 / P95' });
    const pieces = card.locator('.t-stat, .t-stat-2, .t-stat-2 + span');
    await expect(pieces).toHaveCount(3);
    await expect(pieces.nth(1)).toHaveText(/\d/);
    const separator = page.getByRole('separator', { name: '칸 1과 칸 2 너비 조절' });
    return { metrics, pieces, separator };
  }

  test('overlong KPI values fit at the narrowest dock pane (#4037 C1)', async ({ page }, testInfo) => {
    const { metrics, pieces, separator } = await overlongKpiFixture(page);
    const forced = ['1,234,567', '9,876,543', 'milliseconds/Job'];
    const normalSizes = await pieces.evaluateAll((nodes, text) => nodes.map((node, index) => {
      const size = parseFloat(getComputedStyle(node).fontSize);
      node.textContent = text[index]!;
      return size;
    }), forced);

    const grid = metrics.locator('.query-kpi-grid');
    const container = metrics.locator('[class~="@container/query-kpi"]');
    const paint = await grid.evaluateHandle(element => {
      const frames: { width: number; columns: number; sizes: string[]; outside: (string | null)[] }[] = [];
      const witness = document.createElement('span');
      witness.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;visibility:hidden';
      document.body.append(witness);
      let observer: ResizeObserver | undefined;
      let request: number;
      function sample() {
        observer?.disconnect();
        // The newest observer samples after the cards' observers, before this frame paints.
        observer = new ResizeObserver(() => {
          const cells = Array.from(element.children, cell => cell.getBoundingClientRect());
          const sizes: string[] = [];
          const outside: (string | null)[] = [];
          const range = document.createRange();
          // Layout APIs round widths differently. Allow one CSS pixel at each edge.
          const tolerance = 1;
          for (const piece of element.querySelectorAll('[data-stat-value]')) {
            const row = piece.parentElement!.getBoundingClientRect();
            const cardBounds = piece.closest('button')!.getBoundingClientRect();
            range.selectNodeContents(piece);
            const rects = Array.from(range.getClientRects());
            if (!rects.length || rects.some(rect => rect.left < Math.max(row.left, cardBounds.left) - tolerance
              || rect.right > Math.min(row.right, cardBounds.right) + tolerance
              || rect.top < cardBounds.top - tolerance || rect.bottom > cardBounds.bottom + tolerance)) {
              outside.push(piece.textContent);
            }
            sizes.push(getComputedStyle(piece).fontSize);
          }
          frames.push({
            width: element.getBoundingClientRect().width,
            columns: new Set(cells.map(cell => cell.left)).size,
            sizes,
            outside,
          });
        });
        observer.observe(witness);
        request = requestAnimationFrame(sample);
      }
      request = requestAnimationFrame(sample);
      return {
        frames,
        stop: () => {
          cancelAnimationFrame(request);
          observer?.disconnect();
          witness.remove();
        },
      };
    });
    const waitForPaintedWidth = async (columns: number, previousWidth?: number) => {
      await expect.poll(() => paint.evaluate(({ frames }, { columns, previousWidth }) => {
        const last = frames.at(-1);
        return last?.columns === columns && last.width !== previousWidth && last.width === frames.at(-2)?.width;
      }, { columns, previousWidth })).toBe(true);
      return paint.evaluate(({ frames }) => frames.at(-1)!.width);
    };

    try {
      const startingWidth = await waitForPaintedWidth(4);
      await separator.press('Home');
      await expect.poll(async () => {
        const limit = await separator.getAttribute('aria-valuemin');
        return Math.abs(Number(await separator.getAttribute('aria-valuenow')) - Number(limit));
      }).toBeLessThan(1);
      const minimumWidth = await waitForPaintedWidth(2, startingWidth);
      await expect(pieces).toHaveText(forced);
      await expect.poll(() => pieces.evaluateAll(nodes => nodes.flatMap(node => {
        const cardBounds = node.closest('button')!.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(node);
        const rects = Array.from(range.getClientRects());
        const enclosed = rects.every(rect => rect.left >= cardBounds.left && rect.right <= cardBounds.right
          && rect.top >= cardBounds.top && rect.bottom <= cardBounds.bottom);
        const { overflowX } = getComputedStyle(node);
        return rects.length === 1 && enclosed && node.scrollWidth <= node.clientWidth && overflowX === 'visible' ? [] : [node.textContent];
      }))).toEqual([]);
      const narrowSizes = await pieces.evaluateAll(nodes => nodes.map(node => parseFloat(getComputedStyle(node).fontSize)));
      for (const index of [0, 1]) {
        expect(narrowSizes[index]).toBeLessThan(normalSizes[index]!);
        expect(narrowSizes[index]).toBeGreaterThanOrEqual(12);
      }
      await evidence(page, testInfo, 'overlong-kpi-values-narrow-dock');

      await separator.press('End');
      await expect.poll(() => pieces.evaluateAll(nodes => nodes.map(node => parseFloat(getComputedStyle(node).fontSize)))).toEqual(normalSizes);
      let width = await waitForPaintedWidth(4, minimumWidth);

      // The dock minimum is above 16rem. Drive the live query container through
      // both folds in both directions while the mounted StatCards observe it.
      for (const [inlineSize, columns] of [
        ['34.5rem', 4], ['33.5rem', 2], ['16.5rem', 2], ['15.5rem', 1],
        ['16.5rem', 2], ['33.5rem', 2], ['34.5rem', 4],
      ] as const) {
        await container.evaluate((node, size) => { (node as HTMLElement).style.inlineSize = size; }, inlineSize);
        width = await waitForPaintedWidth(columns, width);
      }
      await container.evaluate(node => { (node as HTMLElement).style.removeProperty('inline-size'); });
      await waitForPaintedWidth(4, width);

      const frames = await paint.evaluate(probe => probe.frames);
      // The fixture replaces text directly. Start checking at the first resize that fits it.
      const firstResize = frames.findIndex(frame => frame.width !== startingWidth);
      expect(firstResize).toBeGreaterThanOrEqual(0);
      const resizedFrames = frames.slice(firstResize);
      const settled = new Map(resizedFrames.map(frame => [frame.width, frame.sizes]));
      expect(resizedFrames.filter(frame => frame.outside.length > 0), 'text leaving its row or card before paint').toEqual([]);
      expect(resizedFrames.filter(frame => frame.sizes.some((size, index) => size !== settled.get(frame.width)?.[index])),
        'font sizes differing from the settled paint at the same width').toEqual([]);
    } finally {
      await paint.evaluate(probe => probe.stop());
      await paint.dispose();
    }
  });

  test('overlong KPI text wraps at the readable floor at the dock minimum (#4037)', async ({ page }, testInfo) => {
    const { pieces, separator } = await overlongKpiFixture(page);
    const floorText = '1234567890'.repeat(4);
    const primary = pieces.first();
    await primary.evaluate((node, text) => { node.textContent = text; }, floorText);
    await separator.press('Home');
    await expect.poll(async () => {
      const [value, minimum] = await Promise.all([
        separator.getAttribute('aria-valuenow'), separator.getAttribute('aria-valuemin'),
      ]);
      return Math.abs(Number(value) - Number(minimum));
    }).toBeLessThan(1);
    await expect(primary).toHaveText(floorText);
    await expect(primary).toHaveCSS('font-size', '12px');
    await expect(primary).toHaveCSS('overflow-x', 'visible');
    await expect.poll(() => primary.evaluate(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const lines = Array.from(range.getClientRects());
      const bounds = node.closest('button')!.getBoundingClientRect();
      return node.hasAttribute('data-stat-wrap') && lines.length > 1 && node.scrollWidth <= node.clientWidth
        && lines.every(line => line.left >= bounds.left && line.right <= bounds.right
          && line.top >= bounds.top && line.bottom <= bounds.bottom);
    })).toBe(true);
    await evidence(page, testInfo, 'overlong-kpi-value-at-readable-floor');
  });

  test('최대화는 칸 머리의 토글로 하고 Esc로 풀리며 포커스는 토글로 돌아온다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithDockBoard(page, [populated('dock', '1x2', 2)]);
    await dockReady(page, 2);
    await maximizeOf(page, 1).click();
    await expect(page.locator('[data-pane-index="1"]').first()).toBeHidden();
    await expect(groupOfTab(page, 1).getByRole('button', { name: '원래 크기로' })).toBeVisible();
    await evidence(page, testInfo, 'board-dock-maximized');
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-pane-index="1"]').first()).toBeVisible();
    await expect(maximizeOf(page, 1)).toBeFocused();
    // The toggle itself restores too.
    await maximizeOf(page, 1).click();
    await expect(page.locator('[data-pane-index="1"]').first()).toBeHidden();
    await groupOfTab(page, 1).getByRole('button', { name: '원래 크기로' }).click();
    await expect(page.locator('[data-pane-index="1"]').first()).toBeVisible();
    await expect(maximizeOf(page, 1)).toBeFocused();
  });

  test('최대화한 채 창 크기를 바꾸고 풀어도 열 비율이 그대로다', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithDockBoard(page, [populated('dock', '2x2', 4)]);
    await dockReady(page, 4);
    const widths = async () => Promise.all([1, 2, 3, 4].map(async number => (await groupOfTab(page, number).boundingBox())!.width));
    // Pane 1 and 2 share a row, 3 and 4 the other: each pair is half of the board.
    const spread = async () => { const [a, b, c, d] = await widths(); return Math.max(Math.abs(a! - b!), Math.abs(c! - d!)); };
    await expect.poll(spread).toBeLessThanOrEqual(2);
    await maximizeOf(page, 1).click();
    await expect(page.locator('[data-pane-index="1"]').first()).toBeHidden();
    await page.setViewportSize({ width: 900, height: 900 });
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-pane-index="1"]').first()).toBeVisible();
    await expect.poll(spread).toBeLessThanOrEqual(2);
    expect(Math.min(...await widths())).toBeGreaterThanOrEqual(340);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(spread).toBeLessThanOrEqual(2);
  });

  test('691px에서는 한 탭 그룹에 모든 칸이 있고 692px에서는 나란히 선다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithDockBoard(page, [populated('dock', '1x2', 2)]);
    await dockReady(page, 2);
    // The real dock width decides the viewport sizes immediately either side of its 692px threshold.
    const measured = (await page.locator('[data-dock-layout]').boundingBox())!.width;
    await page.setViewportSize({ width: Math.round(1440 - measured + 691), height: 900 });
    await expect(page.locator('[data-dock-layout]')).toHaveAttribute('data-dock-narrow', 'true');
    await expect(page.locator('[data-dock-layout] [role="tablist"]')).toHaveCount(1);
    await expect(groups(page)).toHaveCount(1);
    await expect(groups(page).first().locator('[role="tab"][data-tab-panel-id]')).toHaveCount(2);
    await evidence(page, testInfo, 'board-dock-narrow');
    await page.setViewportSize({ width: Math.round(1440 - measured + 693), height: 900 });
    await expect(page.locator('[data-dock-layout]')).toHaveAttribute('data-dock-narrow', 'false');
    await expect(groups(page)).toHaveCount(2);
  });

  test('칸 탭을 시트 탭에 끌어도 시트 순서와 칸은 그대로다', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithDockBoard(page, [populated('dock', '1x2', 2), sheetOf('other', '다른 시트', '1x1', [null])]);
    await dockReady(page, 2);
    const sheetNames = () => page.getByRole('tablist', { name: '시트' }).getByRole('tab').allTextContents();
    const before = await sheetNames();
    await paneTab(page, 2).dragTo(page.getByRole('tab', { name: '다른 시트' }));
    expect(await sheetNames()).toEqual(before);
    await expect(paneTabs(page)).toHaveCount(2);
    await expect(groups(page)).toHaveCount(2);
  });

  test('탭에서 Tab은 칸 머리의 버튼을 거쳐 그 칸 안으로 들어가고 Shift+Tab은 탭으로 돌아온다', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithDockBoard(page, [populated('dock', '1x2', 2)]);
    await dockReady(page, 2);
    const paneOfFocus = () => page.evaluate(() => document.activeElement?.closest('[data-pane-index]')?.getAttribute('data-pane-index') ?? null);
    const inHead = () => page.evaluate(() => document.activeElement?.closest('[data-pane-head-slot]') !== null);
    // While the screen is still loading the pane has no focusable control yet; wait for its first one.
    await expect(page.locator('[data-pane-index="0"]').getByRole('radio', { name: '시간' })).toBeVisible();
    await paneTab(page, 1).focus();
    // The group's `+` (#893 893a) is the first stop after the tab, then the head buttons.
    await page.keyboard.press('Tab');
    await expect(page.locator('[data-group-add]:focus')).toHaveCount(1);
    await page.keyboard.press('Tab');
    await expect.poll(inHead).toBe(true);
    for (let step = 0; step < 6 && await inHead(); step++) await page.keyboard.press('Tab');
    await expect.poll(paneOfFocus).toBe('0');
    for (let step = 0; step < 6 && !(await inHead()); step++) await page.keyboard.press('Shift+Tab');
    for (let step = 0; step < 6 && await inHead(); step++) await page.keyboard.press('Shift+Tab');
    await expect(page.locator('[data-group-add]:focus')).toHaveCount(1);
    await page.keyboard.press('Shift+Tab');
    await expect(paneTab(page, 1)).toBeFocused();
  });

  test('묶음 +는 탭이 하나여도 둘이어도 마지막 탭 바로 뒤에 있고, 선택기를 거쳐 그 묶음에 새 탭을 더하며 취소는 아무것도 바꾸지 않는다 (#893)', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithDockBoard(page, [populated('dock', '1x2', 2)]);
    await dockReady(page, 2);
    const gapAfterLastTab = async (group: number) => page.evaluate(index => {
      const root = document.querySelectorAll('[data-dock-layout] .dv-groupview')[index]!;
      const tabs = Array.from(root.querySelectorAll('[role="tab"]'));
      const plus = root.querySelector('[data-group-add]')!.getBoundingClientRect();
      const last = tabs[tabs.length - 1]!.getBoundingClientRect();
      return { gap: plus.left - last.right, width: plus.width, height: plus.height, tabs: tabs.length };
    }, group);
    const one = await gapAfterLastTab(0);
    expect(one.tabs).toBe(1);
    expect(one.gap).toBeGreaterThanOrEqual(0);
    expect(one.gap).toBeLessThanOrEqual(8);
    expect(one.width).toBeGreaterThanOrEqual(24);
    expect(one.height).toBeGreaterThanOrEqual(24);
    const add = page.locator('[data-group-add]').first();
    await add.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(paneTabs(page)).toHaveCount(2);
    await expect(add).toBeFocused();
    await add.click();
    await dialog.getByRole('button').first().click();
    await expect(paneTabs(page)).toHaveCount(3);
    const two = await gapAfterLastTab(0);
    expect(two.tabs).toBe(2);
    expect(two.gap).toBeGreaterThanOrEqual(0);
    expect(two.gap).toBeLessThanOrEqual(8);
  });

  test('기본 2×2에서 Tab은 칸 1→2→3→4 순서다', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithDockBoard(page, [populated('dock', '2x2', 4)]);
    await dockReady(page, 4);
    await paneTab(page, 1).focus();
    const visited = [1];
    for (let step = 0; step < 400 && visited.length < 4; step++) {
      await page.keyboard.press('Tab');
      const label = await page.evaluate(() => (document.activeElement?.getAttribute('role') === 'tab' ? document.activeElement.getAttribute('aria-label') : null));
      const number = label ? Number(/^칸 (\d) · /.exec(label)?.[1]) : NaN;
      if (!Number.isNaN(number)) visited.push(number);
    }
    expect(visited).toEqual([1, 2, 3, 4]);
  });

  test('행 비율이 다른 두 열에서 읽기 순서가 DOM 순서와 달라도 Tab은 마지막 칸 뒤에서 보드 밖으로 나가고 Shift+Tab은 첫 칸 앞으로 나간다', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithDockBoard(page, [populated('dock', '2x2', 4)]);
    await dockReady(page, 4);
    // Left column 1 over 3 at 75/25, right column 2 over 4 at 50/50: the group tops read 1, 2, 4, 3 while the engine keeps 1, 3, 2, 4.
    const separator = page.getByRole('separator', { name: '칸 1과 칸 3 높이 조절' });
    const before = Number(await separator.getAttribute('aria-valuenow'));
    await separator.focus();
    for (let step = 0; step < 5; step++) await page.keyboard.press('ArrowDown');
    await expect.poll(async () => Number(await separator.getAttribute('aria-valuenow'))).toBeCloseTo(before + 25, 0);
    // Start once every granted pane has drawn its screen (pane 4, DIFF, has no grant): the number of stops must not depend on load timing.
    for (const index of [0, 1, 2]) await expect(page.locator(`[data-pane-index="${index}"]`).getByRole('radio', { name: '시간' })).toBeVisible();
    const outside = () => page.evaluate(() => { const focus = document.activeElement; return focus !== null && focus !== document.body && !focus.closest('[data-dock-layout]'); });
    // The page notes every stop itself. About 200 stops lie between the first tab and the end of the board, and reading each one from here took most of the test's time.
    await page.evaluate(() => {
      const walk = { visited: [] as number[], left: false };
      Object.assign(window, { __tabWalk: walk });
      document.addEventListener('focusin', ({ target }) => {
        if (walk.left || !(target instanceof Element)) return;
        if (!target.closest('[data-dock-layout]')) { walk.left = true; return; }
        const label = target.getAttribute('role') === 'tab' ? target.getAttribute('aria-label') : null;
        const number = label ? Number(/^칸 (\d) · /.exec(label)?.[1]) : NaN;
        if (!Number.isNaN(number) && walk.visited.at(-1) !== number) walk.visited.push(number);
      }, true);
    });
    const walk = () => page.evaluate(() => (window as unknown as { __tabWalk: { visited: number[]; left: boolean } }).__tabWalk);
    await paneTab(page, 1).focus();
    for (let step = 0; step < 400 && !(await walk()).left; step += 10) for (let press = 0; press < 10; press++) await page.keyboard.press('Tab');
    const { visited } = await walk();
    expect(visited).toEqual([1, 2, 4, 3]);
    expect(await outside()).toBe(true);
    // Back: out of the layout before the first group.
    await paneTab(page, 1).focus();
    await page.keyboard.press('Shift+Tab');
    expect(await outside()).toBe(true);
  });

  test('보드 패널 본문은 그룹 자리의 너비 변경을 따른다 (#1173)', async ({ page }) => {
    await signInWithDockBoard(page, [populated('dock', '1x2', 2)]);
    await dockReady(page, 2);
    const slot = groupOfTab(page, 1).locator(':scope > [data-dock-slot]');
    const overlay = slot.locator(':scope > *').filter({ has: page.locator('[data-dock-visible="true"]') });
    await expect(overlay).toBeVisible();
    const initial = await overlay.elementHandle();
    for (const width of [500, 800]) {
      // Change the body's allocation only. The viewport and the dock layout stay the same.
      await slot.evaluate((element, px) => { element.style.width = `${px}px`; }, width);
      await expect.poll(() => overlay.evaluate(element => element.getBoundingClientRect().width)).toBe(width);
      expect(await overlay.evaluate((element, original) => element === original, initial)).toBe(true);
    }
  });

  test('창을 줄여 좁은 폭이 된 직후에도 보드에 가로 스크롤이 없다', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithDockBoard(page, [populated('dock', '2x2', 4)]);
    await dockReady(page, 4);
    await page.setViewportSize({ width: 721, height: 900 });
    await expect(page.locator('[data-dock-layout]')).toHaveAttribute('data-dock-narrow', 'true');
    // The board's own scroll container, not only the document: an overlay left at its old position widens the former.
    const board = page.getByRole('tabpanel').filter({ has: page.locator('[data-board-dock]') });
    await expect.poll(() => board.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  });

  test('기본값은 dock이다: 렌더러 설정이 없으면 칸마다 탭 띠와 칸 머리가 있다', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInAs(page, 'engineer');
    // No `platform:board-layout-engine`: the browser asked for nothing.
    await page.addInitScript(({ value }) => {
      if (sessionStorage.getItem('platform:board-fixture-seeded:engineer')) return;
      localStorage.setItem('platform:board:engineer', JSON.stringify(value));
      sessionStorage.setItem('platform:board-fixture-seeded:engineer', '1');
    }, { value: { v: 1, activeSheetId: 'dock', sheets: [populated('dock', '1x2', 2)] } });
    await page.goto('/board?sheet=dock');
    await expect(page.locator('[data-dock-layout]')).toBeVisible();
    await expect(paneTabs(page)).toHaveCount(2);
    await expect(page.getByRole('group', { name: '칸 1 머리' })).toBeVisible();
    await expect(page.locator('[data-board-grid]')).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('platform:board-layout-engine'))).toBeNull();
  });

  test('칸 추가로 4칸을 만들면 1280×800에서도 두 그룹 폭이고 가로 스크롤이 없다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await signInWithDockBoard(page, [populated('dock', '1x1', 1)]);
    await dockReady(page, 1);
    for (let n = 2; n <= 4; n++) {
      await page.getByRole('button', { name: '칸 추가' }).click();
      await expect(paneTabs(page)).toHaveCount(n);
    }
    await expect(groups(page)).toHaveCount(4);
    const lefts = await groups(page).evaluateAll(items => Array.from(new Set(items.map(item => Math.round(item.getBoundingClientRect().left)))));
    expect(lefts).toHaveLength(2);
    const overflow = await page.locator('#board-panel').evaluate(panel => panel.scrollWidth - panel.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await evidence(page, testInfo, 'board-dock-add-pane-2x2-1280');
  });

  test('1440×900에서 모든 칸 본문은 120px 이상이다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithDockBoard(page, [populated('dock', '2x2', 4)]);
    await dockReady(page, 4);
    await expect(contextOf(page, 1)).toBeVisible();
    const heights = await page.locator('[data-pane-body]').evaluateAll(bodies => bodies.map(body => body.getBoundingClientRect().height));
    expect(heights).toHaveLength(4);
    for (const height of heights) expect(height).toBeGreaterThanOrEqual(120);
    await evidence(page, testInfo, 'board-dock-2x2');
  });

  test('칸 머리 띠의 탭 내용은 띠의 세로 가운데에 있다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithDockBoard(page, [populated('dock', '1x2', 2)]);
    await dockReady(page, 2);
    // The badge of the tab and the buttons of the pane head share the strip's middle line (the engine wraps tab content in its own block).
    const offsets = await page.locator('[data-dock-layout] .dv-tabs-and-actions-container').evaluateAll(strips => strips.map(strip => {
      const middle = (element: Element | null) => { const box = element!.getBoundingClientRect(); return box.top + box.height / 2; };
      const line = strip.getBoundingClientRect();
      const stripMiddle = line.top + (line.height - 1) / 2;
      return [middle(strip.querySelector('.dv-tab [data-selected]')) - stripMiddle, middle(strip.querySelector('[data-dock-group-actions] button')) - stripMiddle];
    }));
    expect(offsets).toHaveLength(2);
    for (const [tab, head] of offsets) {
      expect(Math.abs(tab)).toBeLessThanOrEqual(2);
      expect(Math.abs(head)).toBeLessThanOrEqual(2);
    }
    await evidence(page, testInfo, 'board-dock-strip-middle');
  });

  test('최대화한 칸 뒤의 숨은 칸 안 중첩 dock는 그려지지 않는다 (#964)', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithDockBoard(page, [sheetOf('dock', '도킹', '1x2', [
      screenOf(`v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`),
      { menuId: 'hw-time-compare', params: {}, query: `?v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO` },
    ])]);
    // `dockReady` counts every dock tab, and HW Time's own dock adds more, so wait on the two pane roots instead.
    await page.goto('/board?sheet=dock');
    await expect(page.locator('[data-pane-id]')).toHaveCount(2);
    // The lazy HW Time screen draws its own dock after the first paint; wait for it so the check below cannot pass on an empty pane.
    await expect(page.locator('[data-pane-id]').nth(1).locator('.dv-groupview').first()).toBeVisible();
    // Saved legacy ids render the same linked-panel screen in place (#2328).
    await expect(page.locator('[data-pane-id]').nth(1).getByRole('region', { name: 'HW Time 분석 영역', exact: true })).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/board');
    const visibilityOf = (selector: string) => page.locator(selector).evaluateAll(nodes => nodes.map(node => getComputedStyle(node).visibility));
    await maximizeOf(page, 1).click();
    await expect(page.getByRole('button', { name: '원래 크기로' })).toBeVisible();
    // The second pane root is hidden; a nested dock inside it must inherit that, not draw its empty frames over pane 1.
    expect((await visibilityOf('[data-pane-id]'))[1]).toBe('hidden');
    const nested = page.locator('[data-pane-id]').nth(1).locator('.dv-groupview');
    expect(await nested.count()).toBeGreaterThan(0);
    expect(await nested.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).visibility))).not.toContain('visible');
    await page.getByRole('button', { name: '원래 크기로' }).click();
    await expect(page.getByRole('button', { name: '원래 크기로' })).toHaveCount(0);
    expect(await visibilityOf('[data-pane-id]')).toEqual(['visible', 'visible']);
  });

  test('최대화 중 폭이 바뀌었다 돌아와도 원래 크기로 하면 분할 비율이 그대로다', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithDockBoard(page, [populated('dock', '1x2', 2)]);
    await dockReady(page, 2);
    await panesLoaded(page, 2);
    const widths = () => groups(page).evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().width));
    const before = await widths();
    expect(before).toHaveLength(2);
    expect(before[0]! + before[1]!).toBeGreaterThan(1000);
    expect(Math.abs(before[0]! - before[1]!)).toBeLessThanOrEqual(2);
    await maximizeOf(page, 1).click();
    const restore = groupOfTab(page, 1).getByRole('button', { name: '원래 크기로' });
    await expect(restore).toBeVisible();
    await page.setViewportSize({ width: 600, height: 900 });
    await expect(restore).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(restore).toBeVisible();
    await restore.click();
    await expect.poll(async () => {
      const after = await widths();
      if (after.length !== 2) return false;
      return Math.abs(after[0]! - after[1]!) <= 2 && Math.abs(after[0]! - before[0]!) <= 2 && Math.abs(after[1]! - before[1]!) <= 2;
    }).toBe(true);
  });

  // 893e (ADR-0089): the sheet holds up to 8 tabs but only 4 displayed groups; the 5th tab joins a group instead of making a 5th one.
  const boardOf = (page: Page) => page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('platform:board:v2:')).map(([, value]) => JSON.parse(value) as { v: number; sheets: { panes: unknown[] }[] })[0]);

  test('4개 영역을 유지한 채 한 영역에 5번째 탭을 더하고, 저장은 v:3이며 새로고침 뒤에도 남는다 (#893 893e)', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithDockBoard(page, [populated('dock', '2x2', 4)]);
    await dockReady(page, 4);
    await expect(groups(page)).toHaveCount(4);
    await page.locator('[data-group-add]').first().click();
    await page.getByRole('dialog').getByRole('button').first().click();
    await expect(paneTabs(page)).toHaveCount(5);
    await expect(groups(page)).toHaveCount(4);
    await expect.poll(async () => (await boardOf(page))?.v).toBe(3);
    expect((await boardOf(page))!.sheets[0]!.panes).toHaveLength(5);
    await page.reload();
    await expect(paneTabs(page)).toHaveCount(5);
    await expect(groups(page)).toHaveCount(4);
  });

  test('새로고침하면 마지막 선택 칸과 묶음별 활성 탭을 되살린다 (#978 978d)', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithDockBoard(page, [populated('dock', '2x2', 4)]);
    await dockReady(page, 4);
    // Pane 5 joins the first group as its active tab; then another group's pane is selected.
    await page.locator('[data-group-add]').first().click();
    await page.getByRole('dialog').getByRole('button').first().click();
    await expect(paneTabs(page)).toHaveCount(5);
    await paneTab(page, 2).click();
    await expect(contextOf(page, 2)).toBeVisible();
    await expect(paneTab(page, 5)).toHaveAttribute('aria-selected', 'true');
    await page.reload();
    await expect(paneTabs(page)).toHaveCount(5);
    await expect(contextOf(page, 2)).toBeVisible();
    await expect(paneTab(page, 2)).toHaveAttribute('aria-selected', 'true');
    await expect(paneTab(page, 5)).toHaveAttribute('aria-selected', 'true');
    await expect(paneTab(page, 1)).toHaveAttribute('aria-selected', 'false');
  });

  test('4개 영역일 때 탭을 가장자리에 끌어도 5번째 영역은 생기지 않는다 (#893 893e)', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithDockBoard(page, [populated('dock', '2x2', 4)]);
    await dockReady(page, 4);
    await page.locator('[data-group-add]').first().click();
    await page.getByRole('dialog').getByRole('button').first().click();
    await expect(paneTabs(page)).toHaveCount(5);
    // The picked screen is not the KPI one `panesLoaded` counts; wait for every skeleton to go instead.
    await expect(page.locator('[data-dock-layout] [data-pane-body] [role="status"][aria-busy]')).toHaveCount(0);
    const target = groupBody(page, 2);
    const box = (await target.boundingBox())!;
    await dragTab(page, 5, target, { x: box.width - 6, y: box.height / 2 });
    await expect(groups(page)).toHaveCount(4);
    await expect(paneTabs(page)).toHaveCount(5);
  });
  test('좁은 띠에서 배경 탭은 뒤에서부터 하나씩 배지가 되고 활성 탭은 이름을 지킨다 (#978 UX-4, docs/16 §4 ②)', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithDockBoard(page, [populated('dock', '2x2', 4)]);
    await dockReady(page, 4);
    // Below 692px every pane is one tab group of four tabs (a fifth already needs every background tab shrunk at the widest single-group width).
    await page.setViewportSize({ width: 680, height: 900 });
    await expect(groups(page)).toHaveCount(1);
    const tabs = page.locator('[data-dock-layout] .dv-tab');
    await expect(tabs).toHaveCount(4);
    await expect(page.locator('[data-dock-layout] [data-pane-body] [role="status"][aria-busy]')).toHaveCount(0);
    const marks = async () => tabs.evaluateAll(list => list.map(tab => ({
      compact: tab.hasAttribute('data-dock-tab-compact'), active: tab.classList.contains('dv-active-tab'),
    })));
    const compactCount = async () => (await marks()).filter(tab => tab.compact).length;
    // Step the viewport down in 40px steps; the counts must never decrease while narrowing. Each step waits for the count to settle, and the
    // former 8px walk (41 steps) took ~23s of CI's 30s test budget (#3291); this fixture's count does not change inside the range anyway (below).
    const seen: number[] = [];
    const log: string[] = [];
    for (let width = 680; width >= 360; width -= 40) {
      await page.setViewportSize({ width, height: 900 });
      await expect(groups(page)).toHaveCount(1);
      await settleOn(compactCount, `compact tab count settles at ${width}px`);
      const count = await compactCount();
      seen.push(count);
      log.push(`${width}px: ${count}`);
    }
    const report = `compact counts seen: ${log.join(', ')}`;
    const background = (await marks()).filter(tab => !tab.active).length;
    expect(seen.every((count, n) => n === 0 || count >= seen[n - 1]!), report).toBe(true);
    // The 4-tab fixture has no partial width: a strip under 692px is ~600px wide, one background tab shrunk still needs ~730px, so the count goes 0 → all at
    // the pure-function level (PaneHeader.tabs*.test.ts pins 0 → 1 → 2 → 3). Here: compacting is never undone by narrowing, and it has happened by 680px.
    expect(seen.at(-1)!, report).toBe(background);
    expect(seen.every(count => count === 0 || count <= background), report).toBe(true);
    await page.setViewportSize({ width: 688, height: 900 });
    await expect.poll(compactCount).toBeLessThanOrEqual(seen[0]!);
    await page.setViewportSize({ width: 360, height: 900 });
    await expect.poll(compactCount).toBe(background);
    const state = await marks();
    const shrunk = state.filter(tab => tab.compact).length;
    // The active tab never shrinks; the shrunk background tabs are the last ones, as a block.
    expect(state.filter(tab => tab.active && tab.compact)).toHaveLength(0);
    const bg = state.filter(tab => !tab.active);
    expect(bg.map(tab => tab.compact)).toEqual(bg.map((_, n) => n >= bg.length - shrunk));
    // Rendered, not only marked: a compact tab's name takes no width, the active tab's name shows, and every tab keeps its accessible name.
    for (let n = 0; n < state.length; n++) {
      const tab = tabs.nth(n);
      const name = tab.locator('[data-dock-tab-shrinkable]');
      if (state[n]!.compact) await expect(name).toBeHidden(); else if (state[n]!.active) await expect(name).toBeVisible();
      await expect(paneTabs(page).nth(n), `tab ${n + 1} keeps an accessible name`).toHaveAccessibleName(/칸 \d+/);
    }
  });
  test('4개 영역일 때 탭을 다른 영역 가장자리에 끌면 분할 미리보기가 없고 가운데에는 있다 (#978 UX-2)', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInWithDockBoard(page, [populated('dock', '2x2', 4)]);
    await dockReady(page, 4);
    await page.locator('[data-group-add]').first().click();
    await page.getByRole('dialog').getByRole('button').first().click();
    await expect(paneTabs(page)).toHaveCount(5);
    await expect(page.locator('[data-dock-layout] [data-pane-body] [role="status"][aria-busy]')).toHaveCount(0);
    const target = groupBody(page, 2);
    const box = (await target.boundingBox())!;
    const source = (await paneTab(page, 5).boundingBox())!;
    const preview = page.locator('[data-dock-layout] [data-dock-native-target]:not([hidden])');
    const hoverAt = async (x: number, y: number) => {
      await page.mouse.move(x, y, { steps: 8 });
      for (let i = 0; i < 4; i++) { await nextFrames(page); await page.mouse.move(x + (i % 2 === 0 ? -2 : 2), y); }
    };
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await page.mouse.down();
    // The middle joins the group's tabs: the engine draws its preview (this also proves the selector sees one).
    // Off the exact center: the jitter must stay on one element (a KPI cell edge there fires only enter/leave, never the dragover the engine draws on).
    await hoverAt(box.x + box.width * 0.42, box.y + box.height / 2);
    await expect(preview.first()).toBeVisible();
    // The edge would split into a fifth group: no preview.
    await hoverAt(box.x + box.width - 6, box.y + box.height / 2);
    await expect(preview).toHaveCount(0);
    await page.mouse.up();
    await expect(groups(page)).toHaveCount(4);
  });

  test.describe('분석 보드 칸 경계 끌기는 놓을 때 한 번 저장한다 (#1013)', () => {
    const boardKey = (page: Page) => page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('platform:board:v2:')).map(([, value]) => value).join('|'));

    test('끌기 중에는 저장된 보드가 바뀌지 않고 놓은 뒤에 바뀐다', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await signInWithDockBoard(page, [populated('dock', '1x2', 2)]);
      await dockReady(page, 2);
      await panesLoaded(page, 2);
      const { sash } = await verticalSash(page.locator('[data-dock-layout]').first());
      const initial = await boardKey(page);
      await holdSashBy(page, sash, 120);
      await expect(page.locator('[data-dock-layout]').first()).toHaveAttribute('data-dock-resizing', '');
      expect(await boardKey(page)).toBe(initial);
      await page.mouse.up();
      await expect.poll(() => boardKey(page)).not.toBe(initial);
      await expect(page.locator('[data-dock-layout]').first()).not.toHaveAttribute('data-dock-resizing', '');
    });

    test('마우스를 누르고 이동한 채 새로고침하면 저장은 끌기 전 값이고 보드는 정상으로 열린다', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await signInWithDockBoard(page, [populated('dock', '1x2', 2)]);
      await dockReady(page, 2);
      await panesLoaded(page, 2);
      const { sash } = await verticalSash(page.locator('[data-dock-layout]').first());
      const initial = await boardKey(page);
      await holdSashBy(page, sash, 120);
      await page.reload();
      await dockReady(page, 2);
      await panesLoaded(page, 2);
      expect(await boardKey(page)).toBe(initial);
      await expect(page.locator('[data-dock-layout]').first()).not.toHaveAttribute('data-dock-resizing', '');
    });
  });
});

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

  /** The V1 board and the dock flag go in one init script, so the first load already draws the dock with cycle-time in the pane. */
  type PaneSeed = { menuId: string; params: Record<string, string>; query: string };
  const cyclePane = (): PaneSeed => ({ menuId: 'cycle-time', params: {}, query: `?v=1&scopeId=MEM&roomNames=PHOTO&${PERIOD}` });
  const productivityPane = (): PaneSeed => ({ menuId: 'productivity-overview', params: {}, query: `?v=1&scopeId=MEM&roomNames=ETCH&${PERIOD}` });
  async function seedDockBoard(page: Page, layout: '1x1' | '1x2', panes: PaneSeed[]) {
    await signInAs(page, 'engineer');
    await page.addInitScript(({ value, filterKey }) => {
      localStorage.setItem('platform:board-layout-engine', 'dock');
      localStorage.setItem(filterKey, 'true');
      const seeded = 'platform:board-fixture-seeded:engineer';
      if (sessionStorage.getItem(seeded)) return;
      localStorage.setItem('platform:board:engineer', JSON.stringify(value));
      sessionStorage.setItem(seeded, '1');
    }, { filterKey: browserPreferenceKey('page-filter-collapsed', 'cycle-time'), value: { v: 1, activeSheetId: 'ws', sheets: [{ id: 'ws', name: '작업 영역', layout, selected: 0, panes }] } });
  }

  test('보드 칸 안에서는 작업 영역 도구줄이 없고 칸 ⋯ 메뉴가 프리셋(라디오)과 기본 배치를 싣는다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await seedDockBoard(page, '1x1', [cyclePane()]);
    await page.goto('/board?sheet=ws');
    await expect(workspace(page)).toBeVisible();
    // An untouched workspace starts stacked, on the menu's declared stack preset (ADR-0130): 세로 has four groups.
    await expect(workspace(page).locator('.dv-groupview')).toHaveCount(4);
    await expect(page.getByRole('toolbar', { name: '배치' })).toHaveCount(0);

    await page.getByRole('button', { name: '칸 1 동작' }).click();
    await expect(page.getByRole('menuitemradio', { name: '세로', exact: true })).toBeChecked();
    await expect(page.getByRole('menuitemradio', { name: '집중' })).not.toBeChecked();
    await expect(page.getByRole('menuitem', { name: '기본 배치', exact: true })).toBeVisible();
    await evidence(page, testInfo, 'board-pane-menu-workspace-commands');
    await page.getByRole('menuitemradio', { name: '집중' }).click();
    await expect(workspace(page).locator('.dv-groupview')).toHaveCount(2);

    await page.getByRole('button', { name: '칸 1 동작' }).click();
    await expect(page.getByRole('menuitemradio', { name: '집중' })).toBeChecked();
    await page.keyboard.press('Escape');
  });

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

  test('중첩 끌기는 거절된다: 칸 안 작업 영역의 탭은 보드 칸 띠나 다른 칸으로 옮겨지지 않는다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await seedDockBoard(page, '1x2', [cyclePane(), productivityPane()]);
    await page.goto('/board?sheet=ws');
    await expect(workspace(page)).toBeVisible();
    await expect(trendPlot(page)).toBeVisible();

    // The inner workspace is a dock too: every board locator starts at a tab named `칸 N ·` or at the group holding one.
    const boardTab = (number: number) => page.locator(`[role="tab"][data-tab-panel-id][aria-label^="칸 ${number} · "]`);
    const boardGroup = (number: number) => page.locator('[data-dock-layout] .dv-groupview').filter({ has: boardTab(number) });
    const boardTabLabels = () => page.locator('[role="tab"][data-tab-panel-id][aria-label^="칸 "]').evaluateAll(tabs => tabs.map(tab => tab.getAttribute('aria-label')));
    const innerTabLabels = () => workspace(page).getByRole('tab').evaluateAll(tabs => tabs.map(tab => tab.textContent?.trim()));
    const stored = () => page.evaluate(() => JSON.stringify(Object.entries(localStorage)
      .filter(([key]) => key.startsWith('platform:board:v2:') || key.startsWith('platform:workspace:preference:v2:')).sort(([a], [b]) => a.localeCompare(b)))); // O-1 owner decision
    await expect(boardTab(1)).toBeVisible();
    await expect(boardTab(2)).toBeVisible();
    // Nothing happens: let the debounced layout saves (300 ms) land, so the snapshot holds the settled state.
    await page.waitForTimeout(600);
    const snapshot = { stored: await stored(), board: await boardTabLabels(), inner: await innerTabLabels() };
    expect(snapshot.board).toHaveLength(2);
    expect(snapshot.inner.length).toBeGreaterThanOrEqual(2);
    await expect(boardGroup(1)).toHaveCount(1);
    await expect(boardGroup(2)).toHaveCount(1);

    const innerTab = workspace(page).getByRole('tab', { name: TITLES.trend });
    const body2 = boardGroup(2).locator('.dv-content-container');
    const body2Box = (await body2.boundingBox())!;
    // onto the other pane's tab, onto the middle and the right edge of the other pane, onto this pane's own board tab
    await dragLike(page, innerTab, boardTab(2), { x: 20, y: 10 });
    await dragLike(page, innerTab, body2, { x: body2Box.width / 2, y: body2Box.height / 2 });
    await dragLike(page, innerTab, body2, { x: body2Box.width - 6, y: body2Box.height / 2 });
    await dragLike(page, innerTab, boardTab(1), { x: 20, y: 10 });
    // Nothing happens: the refused drops change no state, so there is nothing to poll for; give a wrongly accepted one time to show.
    await page.waitForTimeout(600);

    expect(await boardTabLabels()).toEqual(snapshot.board);
    expect(await innerTabLabels()).toEqual(snapshot.inner);
    expect(await stored()).toBe(snapshot.stored);
    await expect(boardGroup(1)).toHaveCount(1);
    await expect(boardGroup(2)).toHaveCount(1);
    await expect(workspace(page)).toHaveCount(1);
    await evidence(page, testInfo, 'board-nested-drag-refused');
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

  test('보드 칸 안: 칸 본문이 스크롤되고 보드 바깥 배치와 경계(퍼센트)는 그대로이며, 안쪽 끌기는 보드를 바꾸지 않는다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await signInAs(page, 'engineer');
    await page.addInitScript(({ value, filterKey }) => {
      localStorage.setItem('platform:board-layout-engine', 'dock');
      localStorage.setItem(filterKey, 'true');
      const seeded = 'platform:board-fixture-seeded:engineer';
      if (sessionStorage.getItem(seeded)) return;
      localStorage.setItem('platform:board:engineer', JSON.stringify(value));
      sessionStorage.setItem(seeded, '1');
    }, { filterKey: browserPreferenceKey('page-filter-collapsed', 'cycle-time'), value: { v: 1, activeSheetId: 'ws', sheets: [{ id: 'ws', name: '작업 영역', layout: '2x1', selected: 0, panes: [
      { menuId: 'cycle-time', params: {}, query: `?v=1&scopeId=MEM&roomNames=PHOTO&${PERIOD}` },
      { menuId: 'productivity-overview', params: {}, query: `?v=1&scopeId=MEM&roomNames=ETCH&${PERIOD}` },
    ] }] } });
    await page.goto('/board?sheet=ws');
    await ready(page, { inPane: true });
    // The V1 key is only the seeded fixture; the board the running app writes is the V2 key (boardStore.ts).
    // The board the app reads: V2 once anything was saved, else the V1 seed (`boardStore.ts`). A changed board is written to V2.
    const boardKey = () => page.evaluate(() => localStorage.getItem('platform:board:v2:engineer') ?? localStorage.getItem('platform:board:engineer'));
    const boardTabLabels = () => page.locator('[role="tab"][data-tab-panel-id][aria-label^="칸 "]').evaluateAll(tabs => tabs.map(tab => tab.getAttribute('aria-label')));
    // The board's own separators: those outside the workspace (the workspace's are row separators and its nested percent ones).
    const outerSeparators = () => page.locator('[data-dock-separator]').evaluateAll(items => items.filter(item => !item.closest('[data-panel-workspace]'))
      .map(item => [item.getAttribute('aria-orientation'), item.getAttribute('aria-valuenow'), item.getAttribute('aria-valuemax')]));
    const outerBefore = await outerSeparators();
    expect(outerBefore.length).toBeGreaterThan(0);

    await page.getByRole('button', { name: '칸 1 동작' }).click();
    await page.getByRole('menuitemradio', { name: '세로' }).click();
    await page.getByRole('button', { name: '칸 1 동작' }).click();
    await page.getByRole('menuitemradio', { name: '아래로 쌓기' }).click();
    await expect(root(page)).toHaveAttribute('data-workspace-mode', 'stack');
    await expect(rowSeparators(page)).toHaveCount(3);
    const paneBody = page.locator('[data-pane-body]').first();
    expect(await paneBody.evaluate(element => element.scrollHeight > element.clientHeight + 1)).toBe(true);
    expect(await mainScrolls(page)).toBe(false);
    const labels = await boardTabLabels();
    await expect.poll(boardKey).not.toBeNull();
    const board = await boardKey();
    // A pane body is shorter than a row minimum, so a row may be pinned (06 §12.8: the minimum wins); press a key on the first separator
    // that still has a range, or on the first one when none does.
    const ranges = await rowSeparators(page).evaluateAll(items => items.map(item => Number(item.getAttribute('aria-valuemax')) - Number(item.getAttribute('aria-valuemin'))));
    const movable = Math.max(0, ranges.findIndex(range => range > 0));
    // Nobody moved anything yet, so nothing is stored.
    expect(await stored(page)).toEqual([]);
    await rowSeparators(page).nth(movable).focus();
    await page.keyboard.press(ranges[movable]! > 0 ? 'ArrowUp' : 'ArrowDown');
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
    expect(await boardTabLabels()).toEqual(labels);
    expect(await boardKey()).toBe(board);
    // The board's own boundaries keep their percent contract: same values, never a px range.
    expect(await outerSeparators()).toEqual(outerBefore);
    outerBefore.forEach(([, , max]) => { expect(Number(max)).toBeLessThanOrEqual(100); });
    await evidence(page, testInfo, 'board-pane-stack');

    // Dragging a board tab never reveals the inner workspace's strip.
    // Pressing a board tab selects its pane, and the board saves the selection (V2). Select it first, so the snapshot already holds what the
    // drag's own press writes and only a layout change can differ.
    const boardTab = page.locator('[role="tab"][data-tab-panel-id][aria-label^="칸 2 · "]');
    await boardTab.click();
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('platform:board:v2:engineer') ?? 'null')?.sheets?.[0]?.selectedPaneId ?? null))
      .toBe(await page.evaluate(() => JSON.parse(localStorage.getItem('platform:board:v2:engineer') ?? 'null')?.sheets?.[0]?.panes?.[1]?.id ?? 'unsaved'));
    const rowsOnStrip = await rowPx(page);
    const storedOnStrip = JSON.stringify(await stored(page));
    const boardOnStrip = await boardKey();
    const outerOnStrip = await outerSeparators();
    await startMouseDrag(page, boardTab);
    await expect(dropStrip(page)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(workspace(page).locator('[role="tab"][data-tab-panel-id][aria-label^="칸 "]')).toHaveCount(0);
    expect(await rowPx(page)).toEqual(rowsOnStrip);
    expect(JSON.stringify(await stored(page))).toBe(storedOnStrip);
    expect(await boardTabLabels()).toEqual(labels);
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

test.describe('분석 보드 최소화·복원 (#893 893c)', () => {
  const screenOf = (roomNames: string) => ({ menuId: 'productivity-overview', params: {}, query: `?v=1&scopeId=MEM&${PERIOD}&roomNames=${roomNames}` });
  async function openSeededBoard(page: Page) {
    await signInAs(page, 'engineer');
    await page.addInitScript(({ value }) => {
      const seeded = 'platform:board-fixture-seeded:engineer';
      localStorage.setItem('platform:board-layout-engine', 'dock');
      if (sessionStorage.getItem(seeded)) return;
      localStorage.setItem('platform:board:engineer', JSON.stringify(value));
      sessionStorage.setItem(seeded, '1');
    }, { value: { v: 1, activeSheetId: 'dock', sheets: [{ id: 'dock', name: '도킹', layout: '1x2', selected: 0, panes: [screenOf('PHOTO'), screenOf('ETCH')] }] } });
    await page.goto('/board?sheet=dock');
    const tabs = page.locator('[data-dock-layout] [role="tab"][data-tab-panel-id]');
    await expect(tabs).toHaveCount(2);
    await expect(page.locator('[data-dock-layout] [data-pane-body]').first()).toBeVisible();
  }
  const chip = (page: Page) => page.getByRole('button', { name: '분석 보드 · 도킹' });
  const marks = (page: Page) => page.locator('[data-dock-probe="same"]');
  const markPanes = (page: Page) => page.locator('[data-pane-id]').evaluateAll(panes => panes.forEach(pane => { (pane as HTMLElement).dataset.dockProbe = 'same'; }));

  test('최대화한 보드에서 일반 메뉴를 고르면 자동으로 최소화되고, 칩 한 번으로 같은 인스턴스·같은 내부 최대화로 돌아온다', async ({ page }) => {
    await openSeededBoard(page);
    await markPanes(page);
    await page.getByRole('button', { name: '칸 1 최대화' }).click();
    await expect(page.getByRole('button', { name: '원래 크기로' })).toBeVisible();
    // No prior minimize or close: choosing a regular menu is enough.
    await chooseSystem(page, 'MARS');
    await expect(page).not.toHaveURL(/\/board/);
    await expect(chip(page)).toBeVisible();
    await expect(page.getByRole('navigation', { name: '시스템 레일' }).getByRole('button', { name: '분석 보드(최소화됨, 눌러 복원)' })).toBeVisible();
    await chip(page).click();
    await expect(page).toHaveURL(/\/board\?sheet=dock/);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // The same board instance: the marked pane roots survived, the inner maximize survived, nothing was picked again.
    await expect(marks(page)).toHaveCount(2);
    await expect(page.getByRole('button', { name: '원래 크기로' })).toBeVisible();
    await expect(chip(page)).toHaveCount(0);
  });

  test('넓은 보드를 최소화했다 되돌리면 한 묶음으로 모이지 않고 원래 두 칸으로 바로 나온다 (#4978)', async ({ page }) => {
    await openSeededBoard(page);
    await page.getByRole('button', { name: '최소화' }).click();
    await expect(chip(page)).toBeVisible();
    await page.evaluate(() => {
      const strips: number[] = [];
      Object.assign(window, { strips });
      const look = () => {
        const dock = document.querySelector('[data-dock-layout]');
        if (dock && dock.getClientRects().length > 0) strips.push(dock.querySelectorAll('[role="tablist"]').length);
        requestAnimationFrame(look);
      };
      look();
    });
    await chip(page).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { strips: number[] }).strips.length)).toBeGreaterThan(5);
    expect(new Set(await page.evaluate(() => (window as unknown as { strips: number[] }).strips))).toEqual(new Set([2]));
  });

  test('반복 왕복은 history 항목을 늘리지 않고, 명시적 최소화는 칩으로, 자동 최소화는 목적지로 포커스를 준다', async ({ page }) => {
    await openSeededBoard(page);
    const length = () => page.evaluate(() => history.length);
    const before = await length();
    // Explicit minimize: focus goes to the chip.
    await page.getByRole('button', { name: '최소화' }).click();
    await expect(chip(page)).toBeFocused();
    expect(await length()).toBe(before);
    for (let round = 0; round < 3; round++) {
      await chip(page).click();
      await expect(page).toHaveURL(/\/board\?sheet=dock/);
      await page.getByRole('button', { name: '최소화' }).click();
      await expect(chip(page)).toBeVisible();
    }
    expect(await length()).toBe(before);
    // Automatic minimize: the destination's arrival focus wins; the chip does not take it.
    await chip(page).click();
    await expect(page).toHaveURL(/\/board\?sheet=dock/);
    await chooseSystem(page, 'MARS');
    await expect(chip(page)).toBeVisible();
    await expect(chip(page)).not.toBeFocused();
    await expect(mainHeading(page)).toBeFocused();
  });

  test('숨은 보드는 지연 로드되는 일반 화면(홈)으로 이동해도 차트가 다시 만들어지지 않는다 (같은 Suspense 경계로 숨겨지지 않음)', async ({ page }) => {
    await openSeededBoard(page);
    await expect(page.locator('canvas').first()).toBeVisible();
    await markPanes(page);
    await page.locator('canvas').evaluateAll(canvases => canvases.forEach(canvas => { (canvas as HTMLElement).dataset.dockProbe = 'canvas'; }));
    const canvases = await page.locator('canvas[data-dock-probe="canvas"]').count();
    expect(canvases).toBeGreaterThan(0);
    const popover = await openSwitcher(page);
    await popover.getByRole('link', { name: '홈' }).click();
    await expect(page).not.toHaveURL(/\/board/);
    await expect(chip(page)).toBeVisible();
    await chip(page).click();
    await expect(page).toHaveURL(/\/board\?sheet=dock/);
    await expect(marks(page)).toHaveCount(2);
    await expect(page.locator('canvas[data-dock-probe="canvas"]')).toHaveCount(canvases);
  });

  test('보드 머리 버튼은 600·1280·1440 폭에서 서로 겹치지 않고, 좁으면 글자 없이 아이콘만 남는다', async ({ page }) => {
    await openSeededBoard(page);
    const names = ['이 브라우저에만 저장', '칸 추가', '기본 배치', '최소화', '보드 닫기'];
    for (const width of [1440, 1280, 600]) {
      await page.setViewportSize({ width, height: 900 });
      const buttonBoxes = () => Promise.all(names.map(name => page.getByRole('main').getByRole('button', { name, exact: true }).first().boundingBox()));
      await settleOn(buttonBoxes, `header button layout settles at ${width}px`);
      const boxes = [];
      for (const name of names) {
        const button = page.getByRole('main').getByRole('button', { name, exact: true }).first();
        await expect(button).toBeVisible();
        boxes.push({ name, box: (await button.boundingBox())! });
      }
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i].box; const b = boxes[j].box;
        const overlap = a.x < b.x + b.width - 0.5 && b.x < a.x + a.width - 0.5 && a.y < b.y + b.height - 0.5 && b.y < a.y + a.height - 0.5;
        expect(overlap, `${boxes[i].name} overlaps ${boxes[j].name} at ${width}px`).toBe(false);
      }
      for (const { name, box } of boxes) {
        expect(box.width, `${name} width at ${width}px`).toBeGreaterThanOrEqual(24);
        expect(box.height, `${name} height at ${width}px`).toBeGreaterThanOrEqual(24);
      }
    }
  });

  test('상세가 열린 일반 화면에서 보드를 열고 칸 상세를 둔 채 최소화해도 복귀 주소가 그 상세를 다시 열어 교체하지 않는다 (#893 893c2)', async ({ page }) => {
    await signInAs(page, 'engineer');
    const equipment = (focus: string) => ({ menuId: 'equipment-master', params: {}, query: `?v=1&scopeId=MEM&${PERIOD}&focus=${focus}` });
    await page.addInitScript(({ value }) => {
      const seeded = 'platform:board-fixture-seeded:engineer';
      localStorage.setItem('platform:board-layout-engine', 'dock');
      if (sessionStorage.getItem(seeded)) return;
      localStorage.setItem('platform:board:engineer', JSON.stringify(value));
      sessionStorage.setItem(seeded, '1');
    }, { value: { v: 1, activeSheetId: 'dock', sheets: [{ id: 'dock', name: '도킹', layout: '1x1', selected: 0, panes: [equipment('PHOTO0103')] }] } });
    const slot = page.getByRole('complementary', { name: '상세 패널' }).getByRole('dialog');
    await page.goto('/mars/equipment-master?v=1&scopeId=MEM&focus=PHOTO0104');
    await expect(slot).toBeVisible();
    await expect(slot).toContainText('PHOTO0104');
    await page.getByRole('navigation', { name: '시스템 레일' }).getByRole('button', { name: '분석 보드' }).click();
    await expect(page).toHaveURL(/\/board\?sheet=dock/);
    await expect(slot).toContainText('PHOTO0103');
    await page.getByRole('button', { name: '최소화' }).click();
    // The address we return to opens no detail of its own: the board's detail is paused, not replaced, and the focus is on the chip.
    await expect(page).not.toHaveURL(/focus=/);
    await expect(chip(page)).toBeFocused();
    await expect(slot).toHaveCount(0);
    await chip(page).click();
    await expect(page).toHaveURL(/\/board\?sheet=dock/);
    await expect(slot).toContainText('PHOTO0103');
  });

  test('닫기는 live 보드만 끝내고 저장된 시트는 남기며 /board에 남아 다시 열리지 않는다', async ({ page }) => {
    await openSeededBoard(page);
    await page.getByRole('button', { name: '보드 닫기' }).click();
    await expect(page).not.toHaveURL(/\/board/);
    await expect(chip(page)).toHaveCount(0);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('platform:board:v2:engineer') ?? localStorage.getItem('platform:board:engineer') ?? 'null')?.sheets?.length)).toBe(1);
    await page.getByRole('navigation', { name: '시스템 레일' }).getByRole('button', { name: '분석 보드' }).click();
    await expect(page).toHaveURL(/\/board\?sheet=dock/);
  });
});

test.describe('분석 보드 창 (#893 893d)', () => {
  const screenOf = (roomNames: string) => ({ menuId: 'productivity-overview', params: {}, query: `?v=1&scopeId=MEM&${PERIOD}&roomNames=${roomNames}` });
  const rail = (page: Page) => page.getByRole('navigation', { name: '시스템 레일' });
  const chip = (page: Page) => page.getByRole('button', { name: '분석 보드 · 도킹' });
  const windowFrame = (page: Page) => page.locator('[data-floating-mode="window"]');
  const titleBar = (page: Page) => page.getByRole('group', { name: /분석 보드 창 제목줄/ });
  const box = async (locator: Locator) => (await locator.boundingBox())!;

  /** Seeds a two-pane board and lands on an ordinary screen with the board maximized over it. */
  async function openMaximized(page: Page) {
    await signInAs(page, 'engineer');
    await page.addInitScript(({ value }) => {
      const seeded = 'platform:board-fixture-seeded:engineer';
      localStorage.setItem('platform:board-layout-engine', 'dock');
      if (sessionStorage.getItem(seeded)) return;
      localStorage.setItem('platform:board:engineer', JSON.stringify(value));
      sessionStorage.setItem(seeded, '1');
    }, { value: { v: 1, activeSheetId: 'dock', sheets: [{ id: 'dock', name: '도킹', layout: '1x2', selected: 0, panes: [screenOf('PHOTO'), screenOf('ETCH')] }] } });
    await page.goto(PRODUCTIVITY);
    await mainHeading(page).waitFor();
    await rail(page).getByRole('button', { name: '분석 보드' }).click();
    await expect(page).toHaveURL(/\/board\?sheet=dock/);
    await expect(page.locator('[data-dock-layout] [data-pane-body]').first()).toBeVisible();
  }
  const markPanes = (page: Page) => page.locator('[data-pane-id]').evaluateAll(panes => panes.forEach(pane => { (pane as HTMLElement).dataset.dockProbe = 'same'; }));
  const marks = (page: Page) => page.locator('[data-dock-probe="same"]');
  async function openWindow(page: Page) {
    await openMaximized(page);
    await page.getByRole('button', { name: '창으로 보기' }).click();
    await expect(windowFrame(page)).toBeVisible();
  }

  test('최대화 → 창으로 보기는 뒤 화면 주소로 replace되고, 뒤 화면 메뉴 이동 뒤에도 창과 보드 인스턴스가 남는다', async ({ page }) => {
    await openMaximized(page);
    await markPanes(page);
    const length = await page.evaluate(() => history.length);
    await page.getByRole('button', { name: '창으로 보기' }).click();
    await expect(windowFrame(page)).toBeVisible();
    await expect(page).toHaveURL(/\/mars\/productivity-overview/);
    expect(await page.evaluate(() => history.length)).toBe(length);
    // The pressed button is gone; focus is on the window's title bar, not `body` (UX-1), and its focus ring is drawn inside the window (UX-2).
    await expect(titleBar(page)).toBeFocused();
    // The ring only shows for keyboard focus: a key press first, then the title bar takes focus again.
    await page.keyboard.press('Shift');
    await titleBar(page).blur();
    await titleBar(page).focus();
    const ring = await titleBar(page).evaluate(el => getComputedStyle(el).boxShadow);
    expect(ring).toContain('inset');
    await expect(rail(page).getByRole('button', { name: '분석 보드(창으로 열림, 눌러 앞으로)' })).toHaveAttribute('data-board-state', 'floating');
    await expect(mainHeading(page)).toBeVisible();
    await page.getByRole('navigation', { name: '주 메뉴' }).getByRole('link', { name: '사이클타임 상세', exact: true }).click();
    await expect(page).toHaveURL(/\/mars\/cycle-time/);
    await expect(windowFrame(page)).toBeVisible();
    await expect(chip(page)).toHaveCount(0);
    await expect(marks(page)).toHaveCount(2);
    // The arrival focus belongs to the page behind, not to the board's heading.
    await expect(mainHeading(page)).toBeFocused();
    await evidence(page, test.info(), '보드 창 — 뒤 화면 이동 뒤에도 유지');
  });

  test('끌기·핸들·키·메뉴로 창을 옮기고 크기를 바꾸며, 영역 밖으로는 나가지 않는다', async ({ page }) => {
    await openWindow(page);
    const frame = windowFrame(page);
    const area = await box(page.locator('[data-board-window-area]'));
    const start = await box(frame);
    // Drag the title bar.
    const bar = await box(titleBar(page));
    await page.mouse.move(bar.x + 40, bar.y + bar.height / 2);
    await page.mouse.down();
    await page.mouse.move(bar.x + 120, bar.y + bar.height / 2 + 40, { steps: 6 });
    await page.mouse.up();
    const dragged = await box(frame);
    expect(Math.round(dragged.x - start.x)).toBe(80);
    expect(Math.round(dragged.y - start.y)).toBe(40);
    // Resize with the south-east handle.
    const handle = await box(frame.locator('[data-resize="se"]'));
    await page.mouse.move(handle.x + 2, handle.y + 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + 62, handle.y + 42, { steps: 6 });
    await page.mouse.up();
    const resized = await box(frame);
    expect(Math.round(resized.width - dragged.width)).toBeGreaterThan(0);
    // Keys: arrows move, Alt+arrows resize.
    await titleBar(page).focus();
    await page.keyboard.press('Shift+ArrowLeft');
    expect(Math.round(resized.x - (await box(frame)).x)).toBe(48);
    const keyed = await box(frame);
    await page.keyboard.press('Alt+ArrowRight');
    expect((await box(frame)).width).toBeGreaterThanOrEqual(keyed.width);
    // Menu: a position preset puts it in a corner of the area, and it never leaves the area.
    await page.getByRole('button', { name: '창 메뉴' }).click();
    await page.getByRole('menuitem', { name: '오른쪽 아래' }).click();
    const corner = await box(frame);
    expect(Math.round(corner.x + corner.width)).toBeLessThanOrEqual(Math.round(area.x + area.width));
    expect(Math.round(corner.y + corner.height)).toBeLessThanOrEqual(Math.round(area.y + area.height));
    for (let i = 0; i < 40; i++) await page.keyboard.press('Shift+ArrowRight');
    const pushed = await box(frame);
    expect(Math.round(pushed.x + pushed.width)).toBeLessThanOrEqual(Math.round(area.x + area.width));
  });

  test('창 → 최소화는 주소를 바꾸지 않고 칩으로 포커스를 주며, 칩 복원은 창으로 돌아온다', async ({ page }) => {
    await openWindow(page);
    const url = page.url();
    const length = await page.evaluate(() => history.length);
    await page.getByRole('button', { name: '최소화' }).click();
    await expect(chip(page)).toBeFocused();
    await expect(windowFrame(page)).toHaveCount(0);
    expect(page.url()).toBe(url);
    await chip(page).click();
    await expect(windowFrame(page)).toBeVisible();
    expect(page.url()).toBe(url);
    expect(await page.evaluate(() => history.length)).toBe(length);
  });

  test('창 → 최대화 → 다시 창으로 보기는 이전 위치·크기로 열린다', async ({ page }) => {
    await openWindow(page);
    await page.getByRole('button', { name: '창 메뉴' }).click();
    await page.getByRole('menuitem', { name: '왼쪽 위' }).click();
    const before = await box(windowFrame(page));
    // The window stops under the ordinary screen's page header and never covers it (UX-3).
    const head = await box(page.locator('[data-page-sticky-header] header'));
    expect(before.y).toBeGreaterThanOrEqual(Math.round(head.y + head.height));
    await expect(mainHeading(page)).toBeVisible();
    await page.getByRole('button', { name: '최대화', exact: true }).click();
    await expect(page).toHaveURL(/\/board\?sheet=dock/);
    await expect(page.locator('[data-board-heading]')).toBeFocused();
    await expect(windowFrame(page)).toHaveCount(0);
    await page.getByRole('button', { name: '창으로 보기' }).click();
    await expect(windowFrame(page)).toBeVisible();
    const after = await box(windowFrame(page));
    expect(after).toEqual(before);
  });

  test('폭 800에서는 창 대신 최대화 표시로 열리고 안내 한 줄이 보이며 주소는 /board가 되지 않는다', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openMaximized(page);
    await page.setViewportSize({ width: 1100, height: 900 });
    await page.getByRole('button', { name: '창으로 보기' }).click();
    await expect(page.locator('[data-floating-mode="fill"]')).toBeVisible();
    await expect(page.getByText('창 대신 최대화 표시로 열립니다')).toBeVisible();
    await expect(page).not.toHaveURL(/\/board/);
    // `fill` is the maximized display: the whole area, no empty strip below (UX-5), the heading holds focus (UX-1), the rail does not say "window".
    const filled = await box(page.locator('[data-floating-mode="fill"]'));
    const areaBox = await box(page.locator('[data-board-window-area]'));
    expect(Math.round(filled.height)).toBe(Math.round(areaBox.height));
    await expect(page.locator('[data-board-heading]')).toBeFocused();
    await expect(rail(page).getByRole('button', { name: '분석 보드(열림)' })).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(windowFrame(page)).toBeVisible();
  });

  test('토스트가 떠 있어도 레일 버튼으로 창 제목줄에 닿고, 창은 토스트 띠 위에 머문다', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openWindow(page);
    await page.getByRole('button', { name: '창 메뉴' }).click();
    await page.getByRole('menuitem', { name: '오른쪽 아래' }).click();
    // A real toast: Delete on a pane tab empties the pane and raises the undo toast.
    const tab = page.locator('[role="tab"][data-tab-panel-id]').nth(1);
    await tab.focus();
    await page.keyboard.press('Delete');
    const toast = page.locator('[data-toast-item]').getByText('칸 2를 비웠습니다');
    await expect(toast).toBeVisible();
    // Hold the toast (a pointer inside waits its timer) while the boxes are read.
    await toast.hover();
    // Focus somewhere else, then the rail brings focus to the title bar whatever covers it.
    await mainHeading(page).focus();
    await rail(page).getByRole('button', { name: '분석 보드(창으로 열림, 눌러 앞으로)' }).click();
    await expect(titleBar(page)).toBeFocused();
    await expect(toast).toBeVisible();
    const bar = await box(titleBar(page));
    const frame = await box(windowFrame(page));
    const area = await box(page.locator('[data-board-window-area]'));
    const item = await box(page.locator('[data-toast-item]').first());
    // The toast strip is reserved: the lowest window position leaves the shell's stack offset (16) plus one row (56) free at the bottom of the area ...
    expect(area.y + area.height - (frame.y + frame.height)).toBeGreaterThanOrEqual(72);
    // ... so the title bar, and the whole frame, end above the top edge of the visible toast.
    expect(bar.y + bar.height).toBeLessThanOrEqual(item.y);
    expect(frame.y + frame.height).toBeLessThanOrEqual(item.y);
  });

  test('폭 800의 최대화 표시(fill)에서 레일 버튼은 보드 제목으로 포커스를 옮기고 주소를 그대로 둔다', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openMaximized(page);
    await page.setViewportSize({ width: 1100, height: 900 });
    await page.getByRole('button', { name: '창으로 보기' }).click();
    await expect(page.locator('[data-floating-mode="fill"]')).toBeVisible();
    const url = page.url();
    await mainHeading(page).focus();
    const button = rail(page).getByRole('button', { name: '분석 보드(열림)' });
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-board-heading]')).toBeFocused();
    expect(page.url()).toBe(url);
  });

  test('창에서 닫기는 보드만 끝내고 뒤 화면 주소를 그대로 둔다', async ({ page }) => {
    await openWindow(page);
    const url = page.url();
    await page.getByRole('button', { name: '보드 닫기' }).click();
    await expect(windowFrame(page)).toHaveCount(0);
    await expect(rail(page).getByRole('button', { name: '분석 보드', exact: true })).toHaveAttribute('data-board-state', 'closed');
    expect(page.url()).toBe(url);
  });
});
