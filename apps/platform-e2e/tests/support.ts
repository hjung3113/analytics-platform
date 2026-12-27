import { fileURLToPath } from 'node:url';
import { expect, type CDPSession, type Locator, type Page, type TestInfo } from '@playwright/test';

/**
 * Black-box helpers: everything goes through the rendered app and the dev tools, never through @ap/* imports.
 * Roles are the mock server's session stand-in (localStorage `platform:role`, read at load); response scenarios
 * live in the tab's mock server and are flipped through the dev tools' scenario popover.
 */
export type Role = 'engineer' | 'admin' | 'viewer';

export async function signInAs(page: Page, role: Role) {
  await page.addInitScript(r => localStorage.setItem('platform:role', JSON.stringify(r)), role);
}

/**
 * Dev-tools scenario label (ko) → mock response scenario. The popover is closed with its own button, not Escape: the switch rebuilds the
 * screen, a query editor kept open can come back on top, and Escape closes only the topmost layer (#4835).
 */
export async function setScenario(page: Page, label: string) {
  const trigger = page.getByRole('button', { name: '응답 시나리오', exact: true });
  await trigger.click();
  await page.getByRole('radio', { name: label }).click();
  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
}

type ForcedEndpointOutcome = 'empty' | 'too_large' | 'forbidden' | null;

/** Pin one read in the tab's mock server (the mock assembly's test seam, `window.__apMock`) and refresh the mounted app. */
export async function forceEndpointOutcome(page: Page, endpointId: string, outcome: ForcedEndpointOutcome) {
  await page.evaluate(([id, value]) => {
    (window as unknown as { __apMock: { setEndpointOutcome(endpoint: string, outcome: ForcedEndpointOutcome): void } }).__apMock.setEndpointOutcome(id!, value);
  }, [endpointId, outcome] as const);
}

export async function switchScope(page: Page, label: string) {
  await page.getByRole('button', { name: /^Scope:/ }).click();
  await page.getByRole('menuitemradio', { name: new RegExp(label) }).click();
}

export async function evidence(page: Page, testInfo: TestInfo, name: string) {
  await testInfo.attach(`evidence:${name}`, { body: await page.screenshot(), contentType: 'image/png' });
}

export const mainHeading = (page: Page) => page.getByRole('main').getByRole('heading', { level: 1 });
export const liveContextBar = (page: Page) => page.getByRole('region', { name: '전역 Context' });
export const queryBar = (page: Page) => page.getByRole('region', { name: '조회 조건', exact: true }).and(page.locator('[data-query-bar]'));
export const queryEditor = (page: Page, scope: Locator = contextBar(page)) =>
  page.getByRole('dialog', { name: '조회 조건', exact: true })
    .or(page.locator('[data-context-editor-pinned], [data-context-editor-retained]').and(page.getByRole('region', { name: '조회 조건', exact: true })))
    .or(scope.and(page.locator(':not(:has([data-context-chip-lane]))')));

export const pageConditions = (page: Page) =>
  page.locator('[data-workspace-query-row]').getByRole('button', { name: /^페이지 조건(?: ·|$)/ });

export const workspaceLayout = (page: Page) => page.getByRole('button', { name: '배치', exact: true });
export const workspaceHeight = (page: Page) => page.getByRole('button', { name: '높이 방식', exact: true }).or(workspaceLayout(page));
/** A closing menu gives focus back to its button. A key pressed before that lands on the button and opens the menu again. */
export const layoutMenuClosed = (page: Page) => expect(workspaceHeight(page)).toBeFocused();
export async function chooseWorkspacePreset(page: Page, name: string) {
  await workspaceLayout(page).click();
  await page.getByRole('menuitemradio', { name, exact: true }).click();
  await layoutMenuClosed(page);
}

export async function expectWorkspacePreset(page: Page, name: string) {
  await workspaceLayout(page).click();
  await expect(page.getByRole('menuitemradio', { name, exact: true })).toBeChecked();
  await page.keyboard.press('Escape');
}

export async function resetWorkspaceLayout(page: Page) {
  await workspaceLayout(page).click();
  await page.getByRole('menuitem', { name: '기본 배치', exact: true }).click();
  await layoutMenuClosed(page);
}

export async function pinQueryEditor(page: Page) {
  await expandQueryBar(page);
  const pin = queryEditor(page).getByRole('button', { name: '편집기 고정', exact: true });
  const pinned = queryEditor(page).getByRole('button', { name: '편집기 고정 해제', exact: true });
  if (!(await pinned.isVisible())) {
    await pin.click();
    await expect(pinned).toBeVisible();
  }
}

export async function shareQueryConditions(page: Page) {
  const overflow = queryBar(page).getByRole('button', { name: '조회 조건 동작', exact: true });
  const inline = queryBar(page).getByRole('button', { name: '현재 조건 공유', exact: true });
  await expect(overflow.or(inline)).toBeVisible();
  if (await inline.isVisible()) await inline.click();
  else {
    await overflow.click();
    await page.getByRole('menuitem', { name: '현재 조건 공유', exact: true }).click();
  }
}

// The active context line or the legacy result strip.
export const queryResultSurface = (page: Page) => page.locator('[data-workspace-query-row], [role="region"][aria-label="적용된 조회 조건"]');
export async function expectQueryCompleted(page: Page) {
  const surface = queryResultSurface(page);
  const notices = surface.getByRole('button', { name: /^안내 \d+$/ });
  const inline = surface.getByText(/^요약 조회 완료/);
  await expect(notices.or(inline)).toBeVisible();
  if (await inline.isVisible()) return;
  await notices.click();
  const dialog = page.getByRole('dialog', { name: /^안내 \d+$/ });
  await expect(dialog.getByText(/^요약 조회 완료/)).toBeVisible();
  await page.keyboard.press('Escape');
}

export async function expectAppliedChip(page: Page, name: string, { present = true } = {}) {
  const line = queryResultSurface(page);
  const chip = line.getByRole('button', { name, exact: true }).or(line.getByRole('group', { name, exact: true }));
  await expect(line).toBeVisible();
  if (present && await chip.isVisible()) return;
  const more = line.getByRole('button', { name: /^\+\d+$/ });
  if (await more.isVisible()) {
    await more.click();
    const overflow = page.getByRole('dialog', { name: '나머지 조건', exact: true });
    const item = overflow.getByRole('group', { name, exact: true });
    if (present) await expect(item).toBeVisible();
    else await expect(item).toHaveCount(0);
    await page.keyboard.press('Escape');
  }
  if (!present) await expect(chip).toHaveCount(0);
  else if (!(await more.isVisible())) await expect(chip).toBeVisible();
}

export const contextBar = (page: Page) => liveContextBar(page).or(queryBar(page));

/**
 * Waits for the bar's controls to mount before deciding whether it needs opening. A bar without the expand/collapse
 * toggle (the always-open live context bar) is already open, so the helper only waits for its first control.
 */
export async function expandQueryBar(page: Page, scope: Locator = contextBar(page)) {
  const expand = scope.getByRole('button', { name: '조회 조건 펼치기' });
  const collapse = scope.getByRole('button', { name: '조회 조건 접기' });
  await expect(scope.getByRole('button').first()).toBeVisible();
  if (!(await expand.isVisible())) return;
  // A bar with no applied query opens itself after mount, so the expand button can vanish between the check and the
  // click; retry until the bar is open instead of waiting on a button that is gone.
  await expect(async () => {
    if (await collapse.isVisible()) return;
    await expand.click({ timeout: 2_000 });
    await expect(collapse).toBeVisible({ timeout: 2_000 });
  }).toPass();
}

/** Opens the page editor through the context line or the legacy fill-page head. */
export async function expandPageHead(page: Page) {
  const queryExpand = queryBar(page).getByRole('button', { name: '조회 조건 펼치기' });
  const row = page.locator('[data-workspace-query-row]');
  const expand = page.getByRole('button', { name: '페이지 머리 펼치기' });
  const collapse = page.getByRole('button', { name: '페이지 머리 접기' });
  // The folded row registers after the first render (#1941 C2); wait for one of the two layouts before choosing.
  const handle = pageConditions(page);
  await expect(handle.or(row).or(expand).or(collapse).first()).toBeVisible();
  if (await handle.isVisible()) {
    if (await handle.getAttribute('aria-expanded') === 'false') await handle.click();
    await expect(handle).toHaveAttribute('aria-expanded', 'true');
    return;
  }
  if (await row.count()) await queryExpand.click();
  await expect(expand.or(collapse)).toBeVisible();
  if (await expand.isVisible()) await expand.click();
  await expect(collapse).toBeVisible();
}

export async function expectScopeValid(page: Page, label: string) {
  await expect(page.getByRole('button', { name: `Scope: ${label}` })).toContainText('서버 검증됨');
}

/** Query params of the current URL, for exact Context comparisons independent of key order and encoding. */
export function query(page: Page): URLSearchParams {
  return new URL(page.url()).searchParams;
}

/** A platform table is `role="grid"` when its cells select (a selection output or `onSelectCell`) and `role="table"` otherwise: read either. */
const DATA_CELL = '[role="cell"], [role="gridcell"]';
const resultTable = (page: Page) => page.getByRole('main').locator('[role="table"], [role="grid"]').first();

/** Lot values of the rendered result table (column header "Lot"), after the query settled. */
export async function lotColumn(page: Page): Promise<string[]> {
  const table = resultTable(page);
  await expect(table).toBeVisible({ timeout: 10_000 });
  const headers = await table.getByRole('columnheader').allInnerTexts();
  const index = headers.findIndex(h => h.trim().toLowerCase() === 'lot');
  expect(index, 'result table has a Lot column').toBeGreaterThanOrEqual(0);
  const rows = table.getByRole('row').filter({ has: page.locator(DATA_CELL) });
  await expect(rows.first()).toBeVisible();
  const values: string[] = [];
  for (const row of await rows.all()) values.push((await row.locator(DATA_CELL).nth(index).innerText()).trim());
  return values;
}

/** The cycle-time workspace keeps the slow-execution list in a background tab of the default layout (ADR-0067 3b): bring it forward before reading its table. */
export async function showSlowExecutions(page: Page) {
  await page.getByRole('tab', { name: '느린 실행' }).click();
}

/** Header → cell text map of the first data row in the main result table (06 §6.1 fixtures). */
export async function firstRowByColumn(page: Page): Promise<Record<string, string>> {
  const table = resultTable(page);
  await expect(table).toBeVisible({ timeout: 10_000 });
  const headers = (await table.getByRole('columnheader').allInnerTexts()).map(h => h.trim());
  const row = table.getByRole('row').filter({ has: page.locator(DATA_CELL) }).first();
  await expect(row).toBeVisible();
  const cells = await row.locator(DATA_CELL).allInnerTexts();
  const out: Record<string, string> = {};
  headers.forEach((h, i) => { out[h] = (cells[i] ?? '').trim(); });
  return out;
}

/** Header → cell text maps of every displayed data row in the main result table, for row-level contracts. */
export async function rowMapsByColumn(page: Page): Promise<Record<string, string>[]> {
  const table = resultTable(page);
  await expect(table).toBeVisible({ timeout: 10_000 });
  const headers = (await table.getByRole('columnheader').allInnerTexts()).map(h => h.trim());
  const rows = table.getByRole('row').filter({ has: page.locator(DATA_CELL) });
  await expect(rows.first()).toBeVisible();
  const out: Record<string, string>[] = [];
  for (const row of await rows.all()) {
    const cells = await row.locator(DATA_CELL).allInnerTexts();
    const map: Record<string, string> = {};
    headers.forEach((h, i) => { map[h] = (cells[i] ?? '').trim(); });
    out.push(map);
  }
  return out;
}

/** Status line of the platform table ("N건 · p/P 페이지"), after the query settled. */
export const tableStatusLine = (page: Page) =>
  page.locator('[data-table-status-line]').filter({ hasText: '페이지' });

/** 방문(visit) count of one row in the 메뉴 활용률 table, read by row id after the summary settled. */
export async function usageVisits(page: Page, rowId: string): Promise<number> {
  const table = resultTable(page);
  // The screen before may still show its own table: a first menu pick waits a moment for the code of the tabs (#4523).
  await expect(table.getByRole('columnheader', { name: '방문', exact: true })).toBeVisible({ timeout: 10_000 });
  const index = (await table.getByRole('columnheader').allInnerTexts()).map(h => h.trim()).indexOf('방문');
  const cell = table.locator(`[data-row-id="${rowId}"]`).getByRole('cell').nth(index);
  await expect(cell).toBeVisible();
  return Number((await cell.innerText()).trim());
}

/** Raw usage rows the mock server stored for this tab (development-assembly handle `window.__apUsageEvents`, no `@ap/*` import). */
export async function storedUsageEvents(page: Page): Promise<Record<string, unknown>[]> {
  return page.evaluate(() => (window as unknown as { __apUsageEvents: () => Record<string, unknown>[] }).__apUsageEvents());
}

/**
 * A workspace starts stacked (ADR-0130). A check about the fitted arrangement chooses `화면 맞춤` in the toolbar's `⋯` once the workspace shows; a workspace
 * that already is fitted is left alone. Where the menu's `stackPreset` applies (cycle time), the 기본 preset comes back with it.
 */
export async function fitWorkspace(page: Page) {
  const root = page.locator('[data-panel-workspace]').first();
  await expect(root).toBeVisible();
  if ((await root.getAttribute('data-workspace-mode')) === 'fit') return;
  await workspaceHeight(page).click();
  await page.getByRole('menuitemradio', { name: '화면 맞춤' }).click();
  await expect(root).toHaveAttribute('data-workspace-mode', 'fit');
  await page.evaluate(() => new Promise(done => { requestAnimationFrame(() => { requestAnimationFrame(done); }); }));
}

/** Waits for two animation frames, so a layout or a React commit that the last input caused has been drawn. A frame wait is not a sleep: it ends when the browser has painted. */
export async function nextFrames(page: Page) {
  await page.evaluate(() => new Promise(done => { requestAnimationFrame(() => { requestAnimationFrame(done); }); }));
}

/** Waits for finite motion affecting this element or its subtree before a geometry read. */
export async function waitForFiniteAnimations(locator: Locator): Promise<void> {
  await locator.evaluate(async element => {
    const isRunning = (animation: Animation) =>
      animation.playState === 'running' && animation.playbackRate !== 0
      && Number.isFinite(animation.effect?.getComputedTiming().endTime);

    const hasRunningAnimation = () => {
      if (element.getAnimations({ subtree: true }).some(isRunning)) return true;
      for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
        if (ancestor.getAnimations().some(isRunning)) return true;
      }
      return false;
    };

    // Recheck on each frame so a canceled or paused animation can stop blocking the read.
    while (element.isConnected && hasRunningAnimation()) {
      await new Promise<void>(resolve => { requestAnimationFrame(() => resolve()); });
    }
  });
}

export async function settledBox(locator: Locator) {
  await waitForFiniteAnimations(locator);
  return locator.boundingBox();
}

/**
 * Drags a range over the part of the plot in `panel` the reader can see, and leaves the mouse button down. `axis` is the category or time axis: `y` for horizontal bars.
 * `part` is the start and end of the drag along that axis, 0 to 1. Returns the scroll offsets right before the press, once plot and pointer are in place.
 */
export async function holdRangeDrag(page: Page, panel: Locator, axis: 'x' | 'y' = 'x', part: readonly [number, number] = [0.35, 0.65]) {
  const trigger = panel.getByRole('button', { name: '구간 선택', exact: true });
  if (await trigger.getAttribute('aria-pressed') !== 'true') await trigger.click();
  const plot = panel.getByRole('img').first();
  await plot.scrollIntoViewIfNeeded();
  await settledBox(plot);
  const area = await plot.evaluate(element => new Promise<DOMRectReadOnly>(resolve => {
    new IntersectionObserver(([entry], observer) => { observer.disconnect(); resolve(entry!.intersectionRect); }).observe(element);
  }));
  const to = (at: number) => [area.x + area.width * (axis === 'x' ? at : 0.5), area.y + area.height * (axis === 'y' ? at : 0.5)] as const;
  await page.mouse.move(...to(part[0]));
  const before = await scrollOffsets(panel.first());
  await page.mouse.down();
  await page.mouse.move(...to(part[1]), { steps: 8 });
  return before;
}

/** The scroll offset of `element` and of everything around it. */
export function scrollOffsets(element: Locator) {
  return element.evaluate(start => {
    const offsets: number[] = [];
    for (let node: Element | null = start; node; node = node.parentElement) offsets.push(node.scrollTop);
    return offsets;
  });
}

/** #4522: after a drag, the footer sits below the plot, its text and buttons never cover each other, and the reader sees every button without scrolling. */
export async function expectSelectionFooterClear(page: Page, panel: Locator) {
  await holdRangeDrag(page, panel);
  await page.mouse.up();
  await expectFooterClear(panel);
}

/**
 * The checks of `expectSelectionFooterClear` on a range that is already dragged. `statistics`: where the panel's height puts them. In a low filled
 * panel they stand behind the info button beside the title (contract §16), see `expectStatisticsInTip`.
 */
export async function expectFooterClear(panel: Locator, { statistics = 'footer' }: { statistics?: 'footer' | 'tip' } = {}) {
  const plot = panel.getByRole('img').first();
  const summary = panel.getByRole('region', { name: '선택 요약' });
  const range = summary.getByText(/^선택 구간: /);
  await expect(range).toBeVisible();
  await expect(summary.getByRole('button', { name: '분석 구간으로 적용' })).toBeVisible();
  // Laid out is not enough: a pane or page scroller may clip the footer. The chart itself brings the row into view once.
  for (const button of await summary.getByRole('button').all()) await expect(button).toBeInViewport({ ratio: 1 });
  const counts = summary.getByText(/: n=\d+/);
  if (statistics === 'tip') await expect(counts.filter({ visible: true }), 'the statistics left the footer').toHaveCount(0);
  const texts = statistics === 'tip' ? [range] : [range, ...await counts.all()];
  if (statistics === 'footer') expect(texts.length, 'the statistics show').toBeGreaterThan(1);
  const buttons = await summary.getByRole('button').all();
  const card = (await settledBox(summary))!;
  const drawn = (await settledBox(plot))!;
  expect(card.y, 'the footer starts below the plot').toBeGreaterThanOrEqual(drawn.y + drawn.height - 1);
  for (const text of texts) {
    const a = (await settledBox(text))!;
    for (const button of buttons) {
      const b = (await settledBox(button))!;
      const apart = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
      expect(apart, `${await text.innerText()} / ${await button.innerText()} do not overlap`).toBe(true);
      expect(b.x).toBeGreaterThanOrEqual(card.x);
      expect(b.x + b.width).toBeLessThanOrEqual(card.x + card.width);
    }
  }
  expect(await summary.evaluate(element => element.scrollHeight - element.clientHeight), 'the footer does not scroll').toBeLessThanOrEqual(0);
  for (const text of texts) {
    const a = (await settledBox(text))!;
    expect(a.x + a.width, `${await text.innerText()} ends inside the footer`).toBeLessThanOrEqual(card.x + card.width);
  }
  expect(await summary.evaluate(element => element.scrollWidth - element.clientWidth), 'the footer does not scroll sideways').toBeLessThanOrEqual(0);
}

/** Contract §16: statistics that left the footer of a low panel are read behind the info button beside the title. Opening it may scroll the pane. */
export async function expectStatisticsInTip(page: Page, panel: Locator, series: readonly string[]) {
  await panel.getByRole('button', { name: '차트 설명', exact: true }).hover();
  // The line itself, not the tip's text: hidden text counts as text, and a hidden line still has a place in the viewport.
  const lines = page.getByRole('tooltip').locator('p');
  for (const name of series) {
    const line = lines.filter({ hasText: new RegExp(`${name}: n=\\d+ · avg [\\d.,]+ \\S+ · max [\\d.,]+ `) });
    await expect(line).toBeVisible();
    await expect(line).toBeInViewport({ ratio: 1 });
  }
}

/** Waits until `read()` returns the same value on two consecutive polls (a layout, a count or a stored value that has stopped moving). */
export async function settleOn(read: () => Promise<unknown>, message?: string) {
  let last: string | undefined;
  await expect.poll(async () => { const now = JSON.stringify(await read()); const same = now === last; last = now; return same; }, { message }).toBe(true);
}

/** Mock adapter session.user.id is the persona role (adapter.ts); no SDK imports in black-box tests. */
export function browserPreferenceKey(kind: string, rest = '', userId: Role = 'engineer') {
  return `platform:${kind}:v1:${userId}:${rest}`;
}

/** Chooses the room in the modal; the query bar's outer Apply remains the caller's action. */
export async function pickTargetRoom(page: Page, bar: Locator, room: string) {
  await expandQueryBar(page, bar);
  await queryEditor(page, bar).getByRole('button', { name: /^대상 (전체|조건|고정|설비|확인 중)/ }).click();
  const dialog = page.getByRole('dialog', { name: '대상', exact: true });
  const process = dialog.getByRole('button', { name: /^공정 / });
  if (await process.getAttribute('aria-expanded') !== 'true') await process.click();
  await dialog.getByRole('button', { name: `${room}만 선택`, exact: true }).click();
  await dialog.getByRole('button', { name: /^조건 적용 ·/ }).click();
}

/** Keep one image in both Playwright evidence and the capture-page.sh folder convention. */
export async function captureDepth(page: Page, testInfo: TestInfo, name: string) {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error(`Invalid capture name: ${name}`);
  await page.evaluate(async () => { await document.fonts.ready; });
  const path = fileURLToPath(new URL(`../../../.review/menu-depths-shots/${name}.png`, import.meta.url));
  const body = await page.screenshot({ path, animations: 'disabled' });
  await testInfo.attach(`evidence:${name}`, { body, contentType: 'image/png' });
}

/** Controls that need a name whatever their tabindex: native controls, widgets and the arrow-key items of composite widgets. */
const namedControl = [
  'button', 'a[href]', 'input:not([type="hidden"])', 'select', 'textarea', 'summary', '[contenteditable="true"]',
  '[role~="button"]', '[role~="link"]', '[role~="textbox"]', '[role~="searchbox"]', '[role~="slider"]',
  '[role~="spinbutton"]', '[role~="combobox"]', '[role~="checkbox"]', '[role~="radio"]', '[role~="switch"]',
  '[role~="tab"]', '[role~="menuitem"]', '[role~="menuitemcheckbox"]', '[role~="menuitemradio"]',
  '[role~="treeitem"]', '[role~="option"]',
].join(', ');
/** A `[tabindex]` match only by tabindex is a candidate while it is in the Tab order (tabindex ≥ 0). */
const candidateSelector = `${namedControl}, [tabindex]`;
/** Chromium roles that take no name from content; a focusable one of these is read by the text it exposes. */
const NAMELESS_ROLES = new Set(['generic', 'paragraph', 'none', 'presentation', 'group', 'note']);
/** One retry when a control is replaced between the CDP reads of one audit (a query finishing mid-read). */
const AUDIT_ATTEMPTS = 2;
const AUDIT_OBJECTS = 'accessible-name-audit';

class ControlsChanged extends Error {}

/**
 * Waits for every read of one audit attempt, then fails with its first error (one that is not ControlsChanged first). `Promise.all`
 * returns at the first rejection, so the attempt released its object group and started its retry while another read still ran.
 */
async function settleAll<T extends readonly unknown[]>(reads: { [K in keyof T]: Promise<T[K]> }): Promise<T> {
  const results = await Promise.allSettled(reads);
  const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason as unknown] : []);
  if (errors.length) throw errors.find(error => !(error instanceof ControlsChanged)) ?? errors[0];
  return results.map(result => (result as PromiseFulfilledResult<unknown>).value) as unknown as T;
}

/** Runs in the page on one candidate: a null selector when it is not audited, else its diagnostic CSS path. */
function describeCandidate(element: Element, named: string) {
  if (!element.isConnected) return { connected: false };
  if (!element.checkVisibility({ visibilityProperty: true }) || element.closest('[inert]')) return { connected: true, selector: null };
  if (!element.matches(named) && Number(element.getAttribute('tabindex')) < 0) return { connected: true, selector: null };
  const path: string[] = [];
  for (let node: Element | null = element; node && node.localName !== 'main'; node = node.parentElement) {
    const index = Array.from(node.parentElement?.children ?? []).indexOf(node) + 1;
    path.unshift(`${node.localName}:nth-child(${index})`);
  }
  return { connected: true, selector: `main > ${path.join(' > ')}` };
}

/** Every read of one candidate goes through its CDP node ID; a node that is gone fails as ControlsChanged. */
async function unnamedCandidate(cdp: CDPSession, nodeId: number): Promise<string | null> {
  const read = async <T>(send: () => Promise<T>) => {
    try {
      return await send();
    } catch (error) {
      if (error instanceof Error && /Could not find node|No node with given id/.test(error.message)) throw new ControlsChanged(error.message);
      throw error;
    }
  };
  const { object } = await read(() => cdp.send('DOM.resolveNode', { nodeId, objectGroup: AUDIT_OBJECTS }));
  const { result } = await cdp.send('Runtime.callFunctionOn', {
    objectId: object.objectId, functionDeclaration: `function (named) { return (${describeCandidate})(this, named); }`,
    arguments: [{ value: namedControl }], returnByValue: true,
  });
  const described = result.value as { connected: boolean; selector?: string | null };
  if (!described.connected) throw new ControlsChanged(`node ${nodeId} left the document`);
  if (!described.selector) return null;
  const [{ node }, { nodes }] = await settleAll([
    read(() => cdp.send('DOM.describeNode', { nodeId })),
    read(() => cdp.send('Accessibility.queryAXTree', { nodeId })),
  ]);
  const self = nodes.find(ax => ax.backendDOMNodeId === node.backendNodeId);
  const name = self?.name?.value;
  if (typeof name === 'string' && name.trim()) return null;
  // A focusable element with no widget role (a text that opens a tooltip) is announced by its text, but only text the
  // accessibility tree exposes: hidden and aria-hidden descendants are ignored nodes there.
  const exposedText = nodes.some(ax => !ax.ignored && ax.role?.value === 'StaticText' && typeof ax.name?.value === 'string' && ax.name.value.trim());
  if (NAMELESS_ROLES.has(String(self?.role?.value ?? '')) && exposedText) return null;
  return described.selector;
}

/** Candidates under main whose Chromium-computed accessible name is empty, as CSS paths. */
export async function missingAccessibleNames(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
        const { nodeId: main } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: 'main' });
        if (!main) throw new Error('Cannot inspect accessible names without main');
        const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: main, selector: candidateSelector });
        const missing = await settleAll(nodeIds.map(nodeId => unnamedCandidate(cdp, nodeId)));
        return missing.filter(selector => selector !== null);
      } catch (error) {
        if (!(error instanceof ControlsChanged)) throw error;
        if (attempt === AUDIT_ATTEMPTS) throw new Error(`Controls changed during the accessibility audit on ${AUDIT_ATTEMPTS} reads: ${error.message}`);
      } finally {
        await cdp.send('Runtime.releaseObjectGroup', { objectGroup: AUDIT_OBJECTS });
      }
    }
  } finally {
    await cdp.detach();
  }
}
