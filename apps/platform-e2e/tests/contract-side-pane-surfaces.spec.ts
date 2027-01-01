import { type Locator, type Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { PERIOD, periodPreset } from './contract-helpers';
import { savedSheet, seedSavedSheets, sheetGroup, sheetScreen, sheetSplit, tabPane, twoByTwoTree } from './saved-sheet-helpers';
import { evidence, expectFooterClear, expectSelectionFooterClear, expectStatisticsInTip, holdRangeDrag, nextFrames, query, scrollOffsets, settledBox } from './support';

/**
 * Narrow-pane and multi-pane surface contracts (#4522, #4531, #4037, context independence, unavailable/denied panes).
 * Staged on multi-screen tabs opened from saved layouts via `/board?sheet=...`.
 */
test.describe('나란히 둔 화면의 좁은 칸·차트·KPI·Context 계약 (#4522, #4531, #4037)', () => {
  const productivityScreen = (qs: string) => sheetScreen('productivity-overview', qs);
  const companionScreen = () => sheetScreen('productivity-overview', `v=1&scopeId=MEM&${PERIOD}&roomNames=ETCH`);
  const twoPane = (id: string, name: string, first: ReturnType<typeof sheetScreen>, sizes: [number, number] = [50, 50], second = companionScreen()) =>
    savedSheet(id, name, [first, second], { tree: sheetSplit('row', [sheetGroup('p0'), sheetGroup('p1')], sizes) });
  const fourPane = (id: string, name: string, first: ReturnType<typeof sheetScreen>, rowSizes?: [number, number]) =>
    savedSheet(id, name, [
      first,
      companionScreen(),
      sheetScreen('equipment-master', `v=1&scopeId=MEM&${PERIOD}`),
      sheetScreen('productivity-overview', `v=1&scopeId=MEM&${PERIOD}&roomNames=CVD`),
    ], {
      tree: rowSizes
        ? sheetSplit('column', [
            sheetSplit('row', [sheetGroup('p0'), sheetGroup('p1')]),
            sheetSplit('row', [sheetGroup('p2'), sheetGroup('p3')]),
          ], rowSizes)
        : twoByTwoTree(),
    });

  const paneContextBar = (pane: Locator) =>
    pane.getByRole('region', { name: '전역 Context' }).or(pane.getByRole('region', { name: '조회 조건', exact: true }).and(pane.locator('[data-query-bar]')));

  // #4522: the refusal notice, its recovery button and the panel menu all fit a narrow pane.
  test('좁은 칸의 조회 거절: 패널 제목·안내·다시 조회 버튼이 겹치거나 잘리지 않는다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const refused = 'v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00';
    await seedSavedSheets(page, [twoPane('narrow', '좁은 칸', productivityScreen(refused), [35, 65])]);
    await page.goto('/board?sheet=narrow');
    const pane = tabPane(page, 0);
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
    await evidence(page, testInfo, 'side-pane-narrow-refusal');
  });

  test('가장 좁은 칸에서도 공유 안내의 패널 링크가 잘리지 않고 포커스가 보인다 (#4522)', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const refused = 'v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00';
    await seedSavedSheets(page, [twoPane('narrowest-refusal', '가장 좁은 칸', productivityScreen(refused), [25, 75])]);
    await page.goto('/board?sheet=narrowest-refusal');
    const banner = tabPane(page, 0).locator('[data-outcome-banner]');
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
    await evidence(page, testInfo, 'side-pane-narrowest-refusal');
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
    await page.setViewportSize({ width: 1440, height: 900 });
    await seedSavedSheets(page, [twoPane('selection', '좁은 칸 구간', productivityScreen(`v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`), [35, 65])]);
    await page.goto('/board?sheet=selection');
    await expectSelectionFooterClear(page, tabPane(page, 0).getByRole('region', { name: 'Job 처리량 추세', exact: true }));
    await evidence(page, testInfo, 'side-pane-narrow-selection');
  });

  test('가장 좁은 칸에서도 고른 구간의 글자가 요약 밖으로 나가지 않는다 (#4522)', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await seedSavedSheets(page, [twoPane('narrowest', '가장 좁은 칸', productivityScreen(`v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`), [25, 75])]);
    await page.goto('/board?sheet=narrowest');
    await expectSelectionFooterClear(page, tabPane(page, 0).getByRole('region', { name: 'Job 처리량 추세', exact: true }));
    await evidence(page, testInfo, 'side-pane-narrowest-selection');
  });

  // #4522: the plot is taller than a 2x2 pane, so the action row opens below what the reader sees; in the cycle-time screen the dock panel scrolls too.
  // That dock panel is too low for the range statistics beside the plot, so they stand behind the info button (§16).
  for (const [menu, menuId, title, inTip] of [['생산성 개요', 'productivity-overview', 'Job 처리량 추세', []], ['사이클타임 상세', 'cycle-time', '사이클타임 추세', ['P50', 'P95']]] as const) {
    test(`2x2 칸의 ${menu}에서 구간을 끌어 고르면 조작이 보이는 만큼 한 번 스크롤한다 (#4522)`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await seedSavedSheets(page, [fourPane('short', '낮은 칸', sheetScreen(menuId, `v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`), [40, 60])]);
      await page.goto('/board?sheet=short');
      const panel = tabPane(page, 0).getByRole('region', { name: title, exact: true }).filter({ has: page.getByRole('img') }).first();
      const before = await holdRangeDrag(page, panel);
      await nextFrames(page);
      expect(await scrollOffsets(panel), 'nothing moves while the drag is still going').toEqual(before);
      await page.mouse.up();
      await expectFooterClear(panel, { statistics: inTip.length > 0 ? 'tip' : 'footer' });
      expect(await scrollOffsets(panel), 'the pane scrolled').not.toEqual(before);
      await evidence(page, testInfo, `side-pane-2x2-${menuId}`);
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
    await page.setViewportSize({ width: 1440, height: 900 });
    await seedSavedSheets(page, [twoPane('cancel', '끌기 취소', sheetScreen('cycle-time', `v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`), [35, 65])]);
    await page.goto('/board?sheet=cancel');
    const panel = tabPane(page, 0).getByRole('region', { name: '사이클타임 추세', exact: true }).filter({ has: page.getByRole('img') }).first();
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
    await page.setViewportSize({ width: 1440, height: 900 });
    await seedSavedSheets(page, [twoPane('editor-stays', '편집기 유지', sheetScreen('cycle-time', `v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`))]);
    await page.goto('/board?sheet=editor-stays');
    const panel = tabPane(page, 0).getByRole('region', { name: '사이클타임 추세', exact: true }).filter({ has: page.getByRole('img') }).first();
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
    await page.setViewportSize({ width: 1440, height: 900 });
    await seedSavedSheets(page, [twoPane('fast', '빠른 끌기', sheetScreen('cycle-time', `v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`))]);
    await page.goto('/board?sheet=fast');
    const panel = tabPane(page, 0).getByRole('region', { name: '사이클타임 추세', exact: true }).filter({ has: page.getByRole('img') }).first();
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
    await page.setViewportSize({ width: 1440, height: 900 });
    await seedSavedSheets(page, [twoPane('blur', '창 전환', sheetScreen('cycle-time', `v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`))]);
    await page.goto('/board?sheet=blur');
    const panel = tabPane(page, 0).getByRole('region', { name: '사이클타임 추세', exact: true }).filter({ has: page.getByRole('img') }).first();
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
    await page.setViewportSize({ width: 1440, height: 900 });
    await seedSavedSheets(page, [fourPane('editor', '편집기 뒤 끌기', productivityScreen(`v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`))]);
    await page.goto('/board?sheet=editor');
    const panel = tabPane(page, 0).getByRole('region', { name: 'Job 처리량 추세', exact: true }).filter({ has: page.getByRole('img') }).first();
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
    await evidence(page, testInfo, 'side-pane-2x2-confirm');
  });

  test('«다음 분석» 줄이 조작을 두는 차트는 편집기를 쓴 뒤 끌어 골라도 스크롤하지 않는다 (#4522)', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await seedSavedSheets(page, [fourPane('next', '다음 분석', sheetScreen('hw-time', `v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`), [40, 60])]);
    await page.goto('/board?sheet=next');
    const panel = tabPane(page, 0);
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
    await page.setViewportSize({ width: 1440, height: 900 });
    const refused = 'v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00';
    await seedSavedSheets(page, [savedSheet('drag', '너비 끌기', [productivityScreen(refused)])]);
    await page.goto('/board?sheet=drag');
    const banner = tabPane(page, 0).locator('[data-outcome-banner]');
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
    await evidence(page, testInfo, 'side-pane-banner-resized');
    await frame.evaluate(element => { element.style.width = ''; });
    await expect.poll(async () => (await banner.boundingBox())!.height, 'one line again').toBe(40);
  });

  test('조건 독립: 옆 화면 기간을 바꿔도 첫 화면 Context와 본 화면 URL은 유지된다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const paneQuery = `v=1&scopeId=MEM&${PERIOD}`;
    await seedSavedSheets(page, [twoPane(
      'independent', '독립',
      productivityScreen(`${paneQuery}&roomNames=PHOTO`),
      [50, 50],
      productivityScreen(`${paneQuery}&roomNames=ETCH`),
    )]);
    await page.goto('/board?sheet=independent');

    const first = tabPane(page, 0);
    const second = tabPane(page, 1);
    await expect(first.getByRole('region', { name: '공정별 점유 구성', exact: true })).toBeVisible();
    await expect(second.getByRole('region', { name: '공정별 점유 구성', exact: true })).toBeVisible();
    const originalMainUrl = page.url();

    const secondBar = paneContextBar(second);
    const preset = await periodPreset(page, '최근 7일', secondBar);
    await preset.locator.click();
    await preset.apply();

    await expect(secondBar).toContainText('2026-09-20');
    expect(page.url()).toBe(originalMainUrl);
    expect(query(page).get('from')).toBe('2026-09-25T09:00:00');
    expect(query(page).get('to')).toBe('2026-09-26T09:00:00');
    expect(query(page).get('roomNames')).toBe('PHOTO');
    await evidence(page, testInfo, 'side-pane-independent-context');
  });

  test('열 수 없는 칸: 미등록 메뉴만 안내하고 다른 칸은 계속 그린다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await seedSavedSheets(page, [twoPane(
      'unavailable', '복구',
      productivityScreen(`v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`),
      [50, 50],
      sheetScreen('removed-menu', `v=1&scopeId=MEM&${PERIOD}`),
    )]);
    await page.goto('/board?sheet=unavailable');
    await expect(tabPane(page, 0).getByRole('region', { name: '공정별 점유 구성', exact: true })).toBeVisible();
    await expect(tabPane(page, 1).getByText('열 수 없는 화면입니다')).toBeVisible();
    await evidence(page, testInfo, 'side-pane-unavailable');
  });

  test('권한 칸: viewer에게 거부 상태만 보이고 칸 데이터는 없다', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await seedSavedSheets(page, [twoPane(
      'denied', '권한',
      sheetScreen('metric-catalog', 'v=1'),
      [50, 50],
      productivityScreen(`v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`),
    )], { role: 'viewer' });
    await page.goto('/board?sheet=denied');
    const denied = tabPane(page, 1);
    await expect(denied.getByRole('heading', { name: '이 메뉴에 대한 권한이 없습니다' })).toBeVisible();
    await expect(denied.getByRole('table')).toHaveCount(0);
    await expect(denied.getByRole('row')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: '이 메뉴에 대한 권한이 없습니다' })).toHaveCount(1);
    await evidence(page, testInfo, 'side-pane-denied');
  });

  const panelHeadLabels = {
    ko: { kpi: '지표 요약', chart: 'Job 처리량 추세', table: '확인할 항목', info: '설명', trust: /^데이터 신뢰/, provisional: '잠정', mixed: '로직 버전 혼재', splitter: '두 화면 너비 조절' },
    en: { kpi: 'Metric summary', chart: 'Job throughput trend', table: 'Attention', info: 'Information', trust: /^Data trust/, provisional: 'Provisional', mixed: 'Logic versions mixed', splitter: 'Resize the two screens' },
  };

  for (const lang of ['ko', 'en'] as const) {
    test(`narrow pane panel heads keep titles and controls clear (#4037, ${lang})`, async ({ page }, testInfo) => {
      const labels = panelHeadLabels[lang];
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.addInitScript(language => localStorage.setItem('platform:lang', language), lang);
      await seedSavedSheets(page, [twoPane('dock', '도킹', productivityScreen(`v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`))]);
      await page.goto('/board?sheet=dock');
      const pane = tabPane(page, 0);
      // A chart keeps a second, screen-reader-only region inside its panel; the outer one comes first.
      const panelFor = (title: string) => pane.getByRole('region', { name: title, exact: true }).first();
      const headFor = (title: string) => panelFor(title).locator(':scope > header');
      const kpiTrust = headFor(labels.kpi).getByRole('button', { name: labels.trust });
      await expect(kpiTrust.getByText(labels.mixed, { exact: true })).toBeVisible();
      await expect(tabPane(page, 1).getByRole('region', { name: labels.kpi, exact: true }).getByRole('button', { name: labels.trust })).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));

      const box = async (loc: Locator) => {
        await expect(loc).toBeVisible();
        const rect = (await loc.boundingBox())!;
        return { ...rect, right: rect.x + rect.width, bottom: rect.y + rect.height, middle: rect.y + rect.height / 2 };
      };
      const wideTitle = await box(headFor(labels.kpi).getByRole('heading', { name: labels.kpi }));
      expect(Math.abs((await box(kpiTrust)).middle - wideTitle.middle)).toBeLessThanOrEqual(1);

      const separator = page.getByRole('separator', { name: labels.splitter });
      await separator.press('Home');
      // Two-screen split clamps the minimum pane width to PANE_MIN_WIDTH (340px), with up to one extra CSS pixel on the rendered card.
      const narrowPaneWidth = 340;
      await expect.poll(async () => Math.abs((await box(pane)).width - narrowPaneWidth)).toBeLessThanOrEqual(2);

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
            await evidence(page, testInfo, `narrow-pane-${kind}-head-${lang}`);
          }
        });
      }
    });
  }

  test('KPI values stay on one line each at the narrowest split pane (#4037)', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await seedSavedSheets(page, [twoPane('dock', '도킹', productivityScreen(`v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`))]);
    await page.goto('/board?sheet=dock');
    const metrics = tabPane(page, 0).getByRole('region', { name: '지표 요약', exact: true });
    const cards = metrics.locator('button[aria-pressed]');
    const values = cards.locator('.t-stat, .t-stat-2');
    await expect(values).toHaveCount(5);
    await expect.poll(() => values.allTextContents()).toEqual(Array.from({ length: 5 }, () => expect.stringMatching(/\d/)));
    const originalValues = await values.allTextContents();
    const cardRows = () => cards.evaluateAll(nodes => new Set(nodes.map(node => Math.round(node.getBoundingClientRect().top))).size);
    await expect.poll(cardRows).toBe(1);

    const separator = page.getByRole('separator', { name: '두 화면 너비 조절' });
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
    await evidence(page, testInfo, 'kpi-values-narrow-pane');

    // The real consumer has four cards. Reuse its rendered grid to exercise odd counts
    // and widths below the pane minimum without changing the viewport.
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
    await seedSavedSheets(page, [twoPane('dock', '도킹', productivityScreen(`v=1&scopeId=MEM&${PERIOD}&roomNames=PHOTO`))]);
    await page.goto('/board?sheet=dock');
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const metrics = tabPane(page, 0).getByRole('region', { name: '지표 요약', exact: true });
    const card = metrics.getByRole('button').filter({ hasText: '사이클타임 P50 / P95' });
    const pieces = card.locator('.t-stat, .t-stat-2, .t-stat-2 + span');
    await expect(pieces).toHaveCount(3);
    await expect(pieces.nth(1)).toHaveText(/\d/);
    const separator = page.getByRole('separator', { name: '두 화면 너비 조절' });
    return { metrics, pieces, separator };
  }

  test('overlong KPI values fit at the narrowest split pane (#4037 C1)', async ({ page }, testInfo) => {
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
      await evidence(page, testInfo, 'overlong-kpi-values-narrow-pane');

      await separator.press('End');
      await expect.poll(() => pieces.evaluateAll(nodes => nodes.map(node => parseFloat(getComputedStyle(node).fontSize)))).toEqual(normalSizes);
      let width = await waitForPaintedWidth(4, minimumWidth);

      // The split minimum is above 16rem. Drive the live query container through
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

  test('overlong KPI text wraps at the readable floor at the split minimum (#4037)', async ({ page }, testInfo) => {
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
});
