import type { Locator, Page } from '@playwright/test';
import { loaded, PRODUCTIVITY } from './contract-helpers';
import { expect, test } from './origin-guard';
import { evidence, mainHeading } from './support';

const classicScrollbars = test.extend({
  launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'], args: ['--disable-features=OverlayScrollbar'] },
});

// A tab of three screens and more (#4523, 07 «옆 화면이 있을 때»): the browser owns what jsdom cannot see here — real places, scroll, the Tab key and dragging.
type Node = { type: 'group'; panes: string[]; active: string } | { type: 'branch'; dir: 'row' | 'column'; sizes: number[]; children: Node[] };
const PERIOD = 'from=2026-09-25T09:00:00&to=2026-09-26T09:00:00';
const MENUS = ['productivity-overview', 'cycle-time'];
const group = (...panes: string[]): Node => ({ type: 'group', panes, active: panes[0]! });
const split = (dir: 'row' | 'column', ...children: Node[]): Node => ({ type: 'branch', dir, sizes: children.map(() => 100 / children.length), children });
/** The screens that show: the front one of each group. */
const front = (node: Node): string[] => (node.type === 'group' ? [node.active] : node.children.flatMap(front));
const THREE = split('row', group('p0'), split('column', group('p1'), group('p2')));

/** The first screen of a layout is `''`; each other one keeps the id it was saved with. */
const card = (page: Page, id: string) => page.locator(id === '' ? '#platform-main' : `#platform-side-${id}`);
const dock = (page: Page) => page.locator('[data-pane-dock]');
const paneTab = (page: Page, id: string) => dock(page).locator(`[role="tab"][data-tab-panel-id="${id}"]`);
const box = async (area: Locator) => (await area.boundingBox())!;
const heading = (page: Page, id: string) => card(page, id).getByRole('heading', { level: 2 }).first();

/** Stores a layout of `count` screens and opens it from «탭 배치», as a second tab. */
async function open(page: Page, count: number, tree: Node, menus = MENUS, queries: Record<number, string> = {}) {
  const panes = Array.from({ length: count }, (_, i) => ({
    id: `p${i}`, previous: null,
    screen: { menuId: menus[i % menus.length], params: {}, query: queries[i] ?? `?v=1&scopeId=MEM&roomNames=${i % 4 < 2 ? 'PHOTO' : 'ETCH'}&${PERIOD}` },
  }));
  await page.addInitScript(board => { if (!localStorage.getItem('platform:board:v2:engineer')) localStorage.setItem('platform:board:v2:engineer', board); },
    JSON.stringify({ v: count > 4 ? 3 : 2, activeSheetId: 's1', sheets: [{ id: 's1', name: '점검 배치', panes, selectedPaneId: 'p0', tree }] }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(PRODUCTIVITY);
  await expect(mainHeading(page)).toHaveText('생산성 개요');
  await page.getByRole('button', { name: /^탭 배치 저장 및 열기/ }).click();
  await page.getByRole('dialog', { name: '탭 배치 저장 및 열기', exact: true }).getByRole('button', { name: /^점검 배치,.*새 탭에서 열기$/ }).click();
  if (count === 2) await expect(card(page, 'p1')).toBeAttached();
  else await expect(paneTab(page, 'p1')).toBeAttached();
  // Every screen in front, for a caller to use as it is. A CI runner at two thirds of its usual speed needs more than five seconds when they load together.
  await Promise.all(front(tree).map(id => loaded(card(page, id === 'p0' ? '' : id), 15_000)));
}

/** Marks the elements of the panes, so that a later look tells whether they are the same ones. */
const remember = (page: Page, ids: string[]) => page.evaluate(names => {
  for (const name of names) (document.getElementById(name) as HTMLElement & { wasHere?: boolean }).wasHere = true;
}, ids.map(id => (id === '' ? 'platform-main' : `platform-side-${id}`)));
const same = (page: Page, id: string) => card(page, id).evaluate(element => (element as HTMLElement & { wasHere?: boolean }).wasHere === true);

for (const count of [2, 3]) {
  test(`닫기와 더보기의 세로 가운데가 화면 ${count}개에서 맞는다`, async ({ page }, testInfo) => {
    const tree = count === 2 ? split('row', group('p0'), group('p1')) : THREE;
    await open(page, count, tree, ['hw-time']);
    for (const id of front(tree)) {
      const panel = card(page, id === 'p0' ? '' : id);
      const close = panel.locator('[data-pane-close]');
      const more = panel.locator('[data-workspace-query-row]').getByRole('button', { name: '더보기', exact: true });
      await expect(close).toBeVisible();
      await expect(more).toBeVisible();
      await expect.poll(async () => {
        const [a, b] = await Promise.all([close.boundingBox(), more.boundingBox()]);
        return a && b ? Math.abs(a.y + a.height / 2 - b.y - b.height / 2) : Infinity;
      }, id).toBeLessThanOrEqual(0.5);
    }
    await evidence(page, testInfo, `화면 ${count}개 닫기와 더보기`);
  });
}

/** What scrolls in a side card, and where it is. */
const scroller = (page: Page, id: string) => card(page, id).locator('[data-side-scroll]');
const topOf = (page: Page, id: string) => scroller(page, id).evaluate(element => element.scrollTop);
async function scrollTo(page: Page, id: string, value: number) {
  await loaded(card(page, id));
  await expect.poll(() => scroller(page, id).evaluate(element => element.scrollHeight - element.clientHeight)).toBeGreaterThanOrEqual(value);
  await expect(async () => {
    await scroller(page, id).evaluate((element, to) => { element.scrollTop = to; }, value);
    await page.waitForTimeout(300);
    expect(await topOf(page, id)).toBe(value);
  }).toPass();
}

test('저장한 화면 셋이 저장한 자리에 카드로 놓이고, 한 화면을 닫고 뒤로 가도 남은 화면은 그대로이며 스크롤을 지킨다', async ({ page }, testInfo) => {
  await open(page, 3, THREE);
  await expect(heading(page, 'p1')).toBeVisible();
  await expect(heading(page, 'p2')).toBeVisible();
  const [first, upper, lower] = [await box(card(page, '')), await box(card(page, 'p1')), await box(card(page, 'p2'))];
  expect(first.x + first.width).toBeLessThan(upper.x);
  expect(Math.abs(first.width - upper.width)).toBeLessThanOrEqual(2);
  expect(upper.y + upper.height).toBeLessThan(lower.y);
  expect(Math.abs(upper.x - lower.x)).toBeLessThanOrEqual(1);
  // Every condition of a head is either whole on its line or behind «+N»: no chip is cut at the end of the room for them.
  await expect.poll(() => page.locator('[data-context-chip-lane]').evaluateAll(lanes => lanes.map(lane => {
    const end = lane.getBoundingClientRect().right;
    return [...lane.lastElementChild!.children].every(chip => chip.getBoundingClientRect().right <= end + 1);
  }))).toEqual([true, true, true]);
  await evidence(page, testInfo, '화면 셋');

  await remember(page, ['', 'p1', 'p2']);
  await scrollTo(page, 'p2', 120);
  await card(page, 'p1').getByRole('button', { name: '옆 화면 닫기', exact: true }).click();
  await expect(card(page, 'p1')).toHaveCount(0);
  await expect.poll(async () => (await box(card(page, 'p2'))).height).toBeGreaterThan(upper.height + lower.height - 2);
  expect([await same(page, ''), await same(page, 'p2'), await topOf(page, 'p2')]).toEqual([true, true, 120]);

  await page.goBack();
  await expect(heading(page, 'p1')).toBeVisible();
  await expect.poll(async () => Math.abs((await box(card(page, 'p1'))).y - upper.y)).toBeLessThanOrEqual(1);
  expect([await same(page, ''), await same(page, 'p2'), await topOf(page, 'p2')]).toEqual([true, true, 120]);
});

/** The parts of the area that focus visits in turn until it leaves it, one entry for each part however many controls it has. */
async function walk(page: Page, key: 'Tab' | 'Shift+Tab') {
  // The page notes the focus after every press, so the test asks for it once in ten presses. Presses after the focus left are not noted.
  await page.evaluate(() => {
    const seen = { parts: [] as string[], left: false };
    const note = () => {
      if (seen.left) return;
      const at = document.activeElement;
      const pane = at?.closest('#platform-main, [data-side-screen]');
      const tab = at?.closest('[data-tab-panel-id]')?.getAttribute('data-tab-panel-id');
      if (!pane && !at?.closest('[data-pane-dock]')) { seen.left = true; return; }
      const part = pane ? `화면 ${pane.getAttribute('data-side-screen') ?? 'p0'}` : tab ? `탭 ${tab}` : at?.getAttribute('role') === 'separator' ? '경계' : '동작';
      if (seen.parts.at(-1) !== part) seen.parts.push(part);
    };
    note();
    window.addEventListener('keyup', event => { if (event.key === 'Tab') note(); }, true);
    Object.assign(window, { walkSeen: seen });
  });
  let parts: string[] = [];
  for (let press = 0; press < 400; press += 10) {
    for (let step = 0; step < 10; step += 1) await page.keyboard.press(key);
    const seen = await page.evaluate(() => (window as unknown as { walkSeen: { parts: string[]; left: boolean } }).walkSeen);
    parts = seen.parts;
    if (seen.left) return parts.filter(part => part.startsWith('탭') || part.startsWith('화면'));
  }
  throw new Error(`Focus did not leave the panes: ${parts.join(' → ')}`);
}
const WALK = split('row', group('p0'), split('column', group('p1', 'p3'), group('p2')));

test('Tab은 칸의 탭, 그 화면, 다음 칸 순서로 지나 영역을 떠난다', async ({ page }) => {
  await open(page, 4, WALK);
  await paneTab(page, 'p0').focus();
  expect(await walk(page, 'Tab')).toEqual(['탭 p0', '화면 p0', '탭 p1', '화면 p1', '탭 p2', '화면 p2']);
});

test('Shift+Tab은 칸을 거꾸로 지나 영역을 떠난다', async ({ page }) => {
  await open(page, 4, WALK);
  await card(page, 'p2').getByRole('button', { name: '옆 화면 닫기', exact: true }).focus();
  expect(await walk(page, 'Shift+Tab')).toEqual(['화면 p2', '탭 p2', '화면 p1', '탭 p1', '화면 p0', '탭 p0']);
});

test('칸을 최대화하면 영역을 혼자 쓰고, Esc와 단추가 되돌리며 포커스는 최대화 단추로 돌아온다', async ({ page }, testInfo) => {
  await open(page, 3, THREE);
  const area = await box(dock(page));
  const before = await box(card(page, 'p1'));
  const maximize = card(page, 'p1').locator('[data-pane-maximize]');
  for (const end of ['Escape', 'button'] as const) {
    await maximize.click();
    await expect.poll(async () => (await box(card(page, 'p1'))).width).toBeGreaterThan(area.width - 20);
    await expect(card(page, '')).toHaveAttribute('inert', '');
    await expect(card(page, 'p2')).toHaveAttribute('inert', '');
    if (end === 'Escape') await evidence(page, testInfo, '최대화한 칸');
    if (end === 'Escape') await page.keyboard.press('Escape');
    else await card(page, 'p1').locator('[data-pane-maximize]').click();
    await expect.poll(async () => (await box(card(page, 'p1'))).width).toBe(before.width);
    await expect(maximize).toBeFocused();
  }
});

test('바닥 가까이 스크롤한 칸을 최대화했다 되돌려도 스크롤 자리가 돌아오고, 최대화 중 스크롤하면 그 자리가 남는다', async ({ page }) => {
  await open(page, 3, THREE);
  const overflow = () => scroller(page, 'p2').evaluate(el => el.scrollHeight - el.clientHeight);
  // Its content comes in parts after the first ones are drawn.
  await expect.poll(overflow).toBeGreaterThan(80);
  const maxBefore = await overflow();
  await scrollTo(page, 'p2', maxBefore);
  const maximize = card(page, 'p2').locator('[data-pane-maximize]');
  await maximize.click();
  await expect.poll(async () => (await box(card(page, 'p2'))).height).toBeGreaterThan(600);
  await maximize.click();
  await expect.poll(() => topOf(page, 'p2')).toBeGreaterThanOrEqual(maxBefore - 2);

  await maximize.click();
  await expect.poll(async () => (await box(card(page, 'p2'))).height).toBeGreaterThan(600);
  await scroller(page, 'p2').evaluate(el => {
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }));
    el.scrollTop = 40;
  });
  await maximize.click();
  await expect.poll(() => topOf(page, 'p2')).toBe(40);
});

test('도크 탭에서 Delete로 닫아 두 화면이 되면 포커스가 body로 떨어지지 않고 남은 이웃 칸으로 간다', async ({ page }) => {
  await open(page, 3, THREE);
  await paneTab(page, 'p2').focus();
  await page.keyboard.press('Delete');
  await expect(dock(page)).toHaveCount(0);
  await expect(card(page, 'p1')).toBeFocused();
});

/**
 * Opens the page menu of the first screen, scrolls that screen, and from then on notes every moment in which it is hidden or the splitter shows another width.
 * The menu stays open over a step between arrangements. It closes as a first screen that stood alone gets others beside it.
 */
async function busyFirst(page: Page) {
  const first = card(page, '');
  await loaded(first);
  await first.getByRole('button', { name: '더보기', exact: true }).first().click();
  const menu = page.getByRole('group', { name: '기타 페이지 동작', exact: true });
  await expect(menu).toBeVisible();
  await expect(async () => {
    await first.evaluate(element => { element.scrollTop = 120; });
    await page.waitForTimeout(300);
    expect(await first.evaluate(element => element.scrollTop)).toBe(120);
  }).toPass();
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { seen: string[] }).seen = seen;
    new MutationObserver(records => {
      for (const { target, attributeName, oldValue } of records) {
        const element = target as HTMLElement;
        if (attributeName === 'hidden' && element.id === 'platform-main') seen.push('hidden');
        if (attributeName === 'aria-valuenow' && element.getAttribute('aria-label') === '두 화면 너비 조절') seen.push(`width ${oldValue}`);
      }
    }).observe(document.body, { subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['hidden', 'aria-valuenow'] });
  });
  return async (menuOpen: boolean) => {
    if (menuOpen) await expect(menu).toBeVisible();
    expect([await first.evaluate(element => element.scrollTop), await page.evaluate(() => (window as unknown as { seen: string[] }).seen)]).toEqual([120, []]);
    if (menuOpen) await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
  };
}
const closeOf = (page: Page, id: string) => card(page, id).getByRole('button', { name: '옆 화면 닫기', exact: true });

const FOUR_ACROSS = split('row', group('p0'), group('p1'), group('p2'), group('p3'));
const paneArea = (page: Page) => page.locator('[data-board-window-area]');

async function openNarrowRow(page: Page, testInfo: Parameters<typeof evidence>[1]) {
  await open(page, 4, FOUR_ACROSS);
  await evidence(page, testInfo, 'four-sidebar-closed');
  await page.keyboard.press('[');
  await expect.poll(async () => (await box(paneArea(page))).width).toBeLessThan(1200);
  await evidence(page, testInfo, 'four-sidebar-open-left');
}

test('네 화면이 있는 줄을 끝까지 스크롤하면 넷째 화면을 닫을 수 있다 (#5067)', async ({ page }, testInfo) => {
  await openNarrowRow(page, testInfo);
  const area = paneArea(page);
  const close = closeOf(page, 'p3');
  const left = await box(card(page, 'p3'));
  await area.hover({ position: { x: 4, y: 80 } });
  await page.mouse.wheel(1000, 0);
  await expect.poll(() => area.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
  await expect.poll(() => area.evaluate(element => element.scrollWidth - element.clientWidth - element.scrollLeft)).toBeLessThanOrEqual(1);
  await expect.poll(async () => (await box(card(page, 'p3'))).x).toBeLessThan(left.x);
  const lastGroup = dock(page).locator('[data-dock-group]').filter({ has: page.locator('[role="tab"][data-tab-panel-id="p3"]') });
  await expect.poll(async () => {
    const [pane, group] = await Promise.all([box(card(page, 'p3')), box(lastGroup)]);
    return Math.max(Math.abs(pane.x - group.x), Math.abs(pane.width - group.width), Math.abs(pane.height - group.height));
  }).toBeLessThanOrEqual(1);
  const bottom = await area.evaluate(element => element.getBoundingClientRect().top + element.clientHeight);
  const last = await box(card(page, 'p3'));
  expect(last.y + last.height).toBeLessThanOrEqual(bottom);
  await expect(close).toBeInViewport({ ratio: 1 });
  await evidence(page, testInfo, 'four-sidebar-open-right');
  await close.click();
  await expect(card(page, 'p3')).toHaveCount(0);
});

test('왼쪽이 잘린 카드의 최대화 버튼을 한 번에 누를 수 있다 (#5067 C2)', async ({ page }, testInfo) => {
  await openNarrowRow(page, testInfo);
  const area = paneArea(page);
  const first = card(page, '');
  const maximize = first.getByRole('button', { name: '최대화', exact: true });
  await area.evaluate(el => { el.scrollLeft = el.scrollWidth; });
  expect((await box(first)).x).toBeLessThan((await box(area)).x);
  await expect(maximize).toBeInViewport({ ratio: 1 });
  const button = await box(maximize);
  const before = await area.evaluate(el => el.scrollLeft);
  await page.mouse.move(button.x + button.width / 2, button.y + button.height / 2);
  await page.mouse.down();
  expect(await area.evaluate(el => el.scrollLeft)).toBe(before);
  await page.mouse.up();
  await expect(card(page, 'p3')).toBeHidden();
});

test('넓은 윗카드를 복원하면 포커스가 있는 최대화 버튼이 모두 보인다 (#5067 C5)', async ({ page }) => {
  const tree = split('column', group('p0'), split('row', group('p1'), group('p2'), group('p3')));
  await open(page, 4, tree);
  await page.setViewportSize({ width: 1170, height: 900 });
  const first = card(page, '');
  const size = first.locator('[data-pane-maximize]');
  await size.click();
  await expect(card(page, 'p3')).toBeHidden();
  await page.keyboard.press('[');
  const area = paneArea(page);
  await expect.poll(async () => (await box(area)).width).toBeLessThan(900);
  const body = first.locator('[data-platform-page-content]');
  await body.evaluate(el => el.focus({ preventScroll: true }));
  await expect(body).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(card(page, 'p3')).toBeVisible();
  await expect(size).toBeFocused();
  expect((await box(first)).width).toBeGreaterThan((await box(area)).width);
  await expect(size).toBeInViewport({ ratio: 1 });
  const offset = await area.evaluate(el => el.scrollLeft);
  expect(offset).toBeGreaterThan(0);
  await first.evaluate(el => el.focus({ preventScroll: true }));
  await expect(first).toBeFocused();
  expect(await area.evaluate(el => el.scrollLeft)).toBe(offset);
});

test('사이드바를 펼친 뒤 마지막 카드를 마우스로 복원하면 최대화 버튼이 모두 보인다 (#5067)', async ({ page }) => {
  await open(page, 4, FOUR_ACROSS);
  const area = paneArea(page);
  const last = card(page, 'p3');
  const size = last.locator('[data-pane-maximize]');
  await size.click();
  await expect(card(page, '')).toBeHidden();
  await page.keyboard.press('[');
  await expect.poll(async () => (await box(area)).width).toBeLessThan(1200);
  await size.click();
  await expect(card(page, '')).toBeVisible();
  await expect(size).toBeFocused();
  await expect(size).toBeInViewport({ ratio: 1 });
});

/** How much of the focused control the area cuts off at its sides. */
const cutOfFocus = (page: Page) => paneArea(page).evaluate(area => {
  const at = document.activeElement!;
  if (!area.contains(at)) return null;
  const [frame, own] = [area.getBoundingClientRect(), at.getBoundingClientRect()];
  return Math.round(Math.max(0, frame.left - own.left, own.right - frame.right));
});
const setLeft = (page: Page, to: number) => paneArea(page).evaluate((element, left) => { element.scrollLeft = left; }, to);

test('가로로 스크롤한 줄에서 Tab과 Shift+Tab, 카드 안 탭의 화살표가 옮긴 포커스가 보인다 (#5067, #5100)', async ({ page }, testInfo) => {
  await openNarrowRow(page, testInfo);
  // The dock moves the focus between a tab and its card.
  await paneTab(page, 'p3').evaluate(tab => { (tab as HTMLElement).focus({ preventScroll: true }); });
  await setLeft(page, 0);
  await page.keyboard.press('Tab');
  await expect.poll(() => card(page, 'p3').evaluate(el => el.contains(document.activeElement))).toBe(true);
  await expect.poll(() => cutOfFocus(page)).toBe(0);
  await setLeft(page, 0);
  await page.keyboard.press('Shift+Tab');
  await expect(paneTab(page, 'p3')).toBeFocused();
  await expect.poll(() => cutOfFocus(page)).toBe(0);

  const tabs = card(page, 'p3').getByRole('tab');
  await tabs.first().evaluate(tab => { (tab as HTMLElement).focus({ preventScroll: true }); });
  await setLeft(page, 0);
  const top = await topOf(page, 'p3');
  await page.keyboard.press('End');
  await expect(tabs.last()).toBeFocused();
  await expect.poll(() => cutOfFocus(page)).toBe(0);
  expect(await paneArea(page).evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
  expect(await topOf(page, 'p3')).toBe(top);
});

test('가장자리에 걸친 단추는 Tab으로 가면 모두 보이고, 마우스로 누르면 자리가 그대로다 (#5067)', async ({ page }) => {
  await open(page, 4, FOUR_ACROSS);
  await page.setViewportSize({ width: 1000, height: 900 });
  const area = paneArea(page);
  await expect.poll(() => area.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(300);
  /** Puts half of the button past one edge. */
  const cutAt = (more: Locator, edge: 'left' | 'right') => more.evaluate((button, side) => {
    const area = button.closest('[data-board-window-area]')!;
    const own = button.getBoundingClientRect();
    const frame = area.getBoundingClientRect();
    const middle = own.left + own.width / 2 - frame.left + area.scrollLeft;
    area.scrollLeft = side === 'left' ? middle : middle - area.clientWidth;
    return area.scrollLeft;
  }, edge);
  for (const [edge, id] of [['left', ''], ['right', 'p3']] as const) {
    const more = card(page, id).getByRole('button', { name: '최대화', exact: true });
    for (const [away, back] of [['Shift+Tab', 'Tab'], ['Tab', 'Shift+Tab']] as const) {
      await more.evaluate(button => { button.focus({ preventScroll: true }); });
      await page.keyboard.press(away);
      await cutAt(more, edge);
      await page.keyboard.press(back);
      await expect(more).toBeFocused();
      await expect.poll(() => cutOfFocus(page), `${edge} ${back}`).toBe(0);
    }
    await more.evaluate(button => {
      button.blur();
      button.addEventListener('click', event => { event.preventDefault(); event.stopImmediatePropagation(); button.dataset.clicked = 'yes'; }, { capture: true, once: true });
    });
    const at = await cutAt(more, edge);
    const [button, frame] = [await box(more), await box(area)];
    expect(edge === 'left' ? button.x : -button.x - button.width).toBeLessThan(edge === 'left' ? frame.x : -frame.x - frame.width);
    await page.mouse.move(edge === 'left' ? frame.x + button.width / 4 : frame.x + frame.width - button.width / 4, button.y + button.height / 2);
    await page.mouse.down();
    await expect(more).toBeFocused();
    expect(await area.evaluate(el => el.scrollLeft)).toBe(at);
    await page.mouse.up();
    await expect(more).toHaveAttribute('data-clicked', 'yes');
    expect(await area.evaluate(el => el.scrollLeft)).toBe(at);
    await more.evaluate(element => { element.removeAttribute('data-clicked'); });
  }
});

classicScrollbars('막대 위에 화면을 놓고 최대화와 사이드바 접기에서 스크롤을 없앤다 (#5067)', async ({ page }, testInfo) => {
  await openNarrowRow(page, testInfo);
  const area = paneArea(page);
  const last = card(page, 'p3');
  const scroll = () => area.evaluate(el => ({
    at: el.scrollLeft, room: el.scrollWidth - el.clientWidth, bar: Math.round(el.getBoundingClientRect().height) - el.clientHeight,
  }));
  // A classic bar consumes height. Across frames the card and dock must stay above it at the same height.
  const stableFloor = async () => {
    await expect.poll(async () => (await scroll()).bar).toBeGreaterThan(0);
    const [first, ...later] = await area.evaluate(async el => {
      const last = el.querySelector('#platform-side-p3')!;
      const dock = el.querySelector('[data-pane-dock]')!;
      const samples = [];
      for (let frame = 0; frame < 8; frame += 1) {
        await new Promise(requestAnimationFrame);
        const frameBox = el.getBoundingClientRect();
        const bottom = frameBox.top + el.clientHeight;
        samples.push({
          bar: Math.round(frameBox.height) - el.clientHeight,
          room: el.scrollWidth - el.clientWidth,
          floor: [bottom - last.getBoundingClientRect().bottom, bottom - dock.getBoundingClientRect().bottom],
        });
      }
      return samples;
    });
    expect(first.bar).toBeGreaterThan(0);
    expect(first.room).toBeGreaterThan(0);
    expect(first.floor).toEqual([8, 8]);
    expect(later).toEqual(Array.from({ length: 7 }, () => first));
  };
  await stableFloor();
  expect(await area.evaluate(el => {
    const style = getComputedStyle(el);
    return style.scrollbarColor.startsWith(style.backgroundColor);
  })).toBe(false);
  await evidence(page, testInfo, '5067-after-sidebar-open-left');

  await area.hover({ position: { x: 4, y: 80 } });
  await page.mouse.wheel(1000, 0);
  await expect.poll(async () => {
    const { at, room } = await scroll();
    return at > 0 && at === room;
  }).toBe(true);
  await evidence(page, testInfo, '5067-after-sidebar-open-right');

  const size = last.locator('[data-pane-maximize]');
  await size.click();
  await expect(card(page, '')).toBeHidden();
  await expect.poll(scroll).toEqual({ at: 0, room: 0, bar: 0 });
  await size.click();
  await expect(card(page, '')).toBeVisible();
  await stableFloor();
  await expect(size).toBeInViewport({ ratio: 1 });

  await page.keyboard.press('[');
  await expect.poll(scroll).toEqual({ at: 0, room: 0, bar: 0 });
  await evidence(page, testInfo, '5067-after-sidebar-closed');
});

test('가로 스크롤 끝에서 경계를 움직이고 두 화면을 한 칸에 놓을 수 있다 (#5067)', async ({ page }) => {
  const tree = split('row', group('p0'), group('p1'), split('column', group('p2'), group('p3')));
  await open(page, 4, tree);
  await page.setViewportSize({ width: 1170, height: 900 });
  await page.keyboard.press('[');
  const area = paneArea(page);
  await expect.poll(() => area.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
  await loaded(card(page, 'p2'));
  await loaded(card(page, 'p3'));
  await area.evaluate(el => { el.scrollLeft = el.scrollWidth; });
  const separator = dock(page).getByRole('separator').and(page.locator('[aria-orientation="horizontal"]'));
  const sash = await box(separator);
  const height = (await box(card(page, 'p2'))).height;
  const offset = await area.evaluate(el => el.scrollLeft);
  await page.mouse.move(sash.x + sash.width / 2, sash.y + sash.height / 2);
  await page.mouse.down();
  await page.mouse.move(sash.x + sash.width / 2, sash.y + sash.height / 2 + 64, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await box(card(page, 'p2'))).height).toBeGreaterThan(height + 32);
  expect(await area.evaluate(el => el.scrollLeft)).toBe(offset);

  const [grip, to] = await Promise.all([box(paneTab(page, 'p3').locator('[data-dock-grip-icon]')), box(card(page, 'p2'))]);
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + 40, grip.y + 30, { steps: 5 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect(card(page, 'p2')).toBeHidden();
  await expect(card(page, 'p3')).toBeInViewport({ ratio: 1 });
  await paneTab(page, 'p3').focus();
  await area.evaluate(el => { el.scrollLeft = 0; });
  await page.keyboard.press('Tab');
  await expect.poll(() => card(page, 'p3').evaluate(el => el.contains(document.activeElement))).toBe(true);
  await expect.poll(() => cutOfFocus(page)).toBe(0);
});

test('최근 주소로 가거나 새로 열고 뒤로 가면 오른쪽 화면이 보인다 (#5067)', async ({ page }) => {
  await page.goto(`/mars/cycle-time?v=1&scopeId=MEM&roomNames=ETCH&${PERIOD}`);
  await expect(mainHeading(page)).toHaveText('사이클타임 상세', { timeout: 15_000 });
  const recent = page.getByRole('link', { name: '최근 방문: 사이클타임 상세', exact: true });
  await expect(recent).toBeAttached({ timeout: 15_000 });
  const savedQuery = new URL((await recent.getAttribute('href'))!, page.url()).search;
  const selectedRange = '?v=1&scopeId=MEM&roomNames=ETCH&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00'
    + '&moduleType=PM&drillMotion=Pump&drillModule=PM1&trendRange=09-22/09-23';
  await open(page, 4, FOUR_ACROSS, ['hw-time', 'productivity-overview', 'equipment-master', 'cycle-time'], { 0: selectedRange, 3: savedQuery });
  await page.keyboard.press('[');
  const area = paneArea(page);
  const right = card(page, 'p3');
  await expect.poll(() => area.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);

  await recent.click();
  await expect(right).toBeFocused();
  await expect(right).toBeInViewport({ ratio: 1 });

  await area.evaluate(el => { el.scrollLeft = 0; });
  const beside = card(page, '').getByRole('button', { name: '옆에 열기', exact: true }).first();
  await expect(beside).toBeVisible({ timeout: 15_000 });
  const entries = await page.evaluate(() => history.length);
  await beside.click();
  await page.getByRole('menuitem', { name: /사이클타임 상세/ }).click();
  await expect.poll(() => page.evaluate(() => history.length), { timeout: 15_000 }).toBe(entries + 1);
  await expect(right).toBeFocused();
  await expect(right).toBeInViewport({ ratio: 1 });

  // Back restores the row and leaves the area where it is.
  await closeOf(page, 'p2').click();
  await expect(card(page, 'p2')).toHaveCount(0);
  await page.setViewportSize({ width: 1170, height: 900 });
  await expect.poll(async () => (await box(area)).width).toBeLessThan(900);
  await area.evaluate(el => { el.scrollLeft = 0; });
  await right.evaluate(el => el.focus({ preventScroll: true }));
  await page.goBack();
  await expect(card(page, 'p2')).toBeVisible();
  await expect(right).toBeFocused();
  await expect(right).not.toBeInViewport({ ratio: 1 });
  expect(await area.evaluate(el => el.scrollLeft)).toBe(0);
});

test('뒤로 가기로 가려진 넷째 화면의 크기 단추는 포커스가 옮겨 오면 다시 보인다 (#5067 C11)', async ({ page }, testInfo) => {
  await open(page, 4, FOUR_ACROSS);
  await page.keyboard.press('[');
  const area = paneArea(page);
  const size = card(page, 'p3').locator('[data-pane-maximize]');
  await expect.poll(() => area.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
  await closeOf(page, 'p2').click();
  await expect(card(page, 'p2')).toHaveCount(0);
  await expect.poll(() => area.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  await size.evaluate(element => (element as HTMLElement).focus({ preventScroll: true }));
  await expect(size).toBeFocused();
  await expect(size).toBeInViewport({ ratio: 1 });
  const before = await area.evaluate(el => el.scrollLeft);

  await page.goBack();
  await expect(card(page, 'p2')).toBeVisible();
  await expect(size).toBeFocused();
  await expect(size).not.toBeInViewport();
  expect(await area.evaluate(el => el.scrollLeft)).toBe(before);
  await page.keyboard.press('Shift+Tab');
  await area.evaluate((el, left) => { el.scrollLeft = left; }, before);
  await page.keyboard.press('Tab');
  await expect(size).toBeFocused();
  await expect(size).toBeInViewport({ ratio: 1 });
  await expect.poll(() => area.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
  await evidence(page, testInfo, '5067-back-revealed-focus');
});

test('방향키로 스크롤할 수 있고 단추에 누른 글자는 자리를, 입력 칸에 쓴 글자는 그 칸을 보인다 (#5067 C24)', async ({ page }) => {
  await open(page, 4, FOUR_ACROSS);
  await page.setViewportSize({ width: 1000, height: 900 });
  const area = paneArea(page);
  const first = card(page, '');
  await expect.poll(() => area.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(200);
  await first.evaluate(pane => {
    // Give this card only vertical overflow so the horizontal arrows reach the area.
    for (const child of pane.children) if (child instanceof HTMLElement) child.hidden = true;
    pane.style.overflowX = 'hidden';
    const button = document.createElement('button');
    button.textContent = '스크롤 확인';
    button.style.cssText = 'position: absolute; left: 0; top: 880px';
    const spacer = document.createElement('div');
    spacer.style.minHeight = '2000px';
    pane.append(button, spacer);
    pane.scrollTop = 800;
    button.focus({ preventScroll: true });
  });
  const button = first.getByRole('button', { name: '스크롤 확인' });
  const left = () => area.evaluate(el => el.scrollLeft);
  const top = () => first.evaluate(el => el.scrollTop);
  const scrollByKey = async (target: Locator, key: string) => {
    await target.evaluate(el => {
      el.removeAttribute('data-test-scroll-ended');
      el.addEventListener('scrollend', () => { el.setAttribute('data-test-scroll-ended', ''); }, { once: true });
    });
    await page.keyboard.press(key);
    await expect(target).toHaveAttribute('data-test-scroll-ended', '');
  };
  await area.evaluate(el => {
    if (el.scrollLeft === 140) return;
    return new Promise<void>(resolve => {
      el.addEventListener('scrollend', () => { resolve(); }, { once: true });
      el.scrollTo({ left: 140, behavior: 'instant' });
    });
  });
  await expect(button).toBeFocused();
  await expect(button).not.toBeInViewport();
  expect(await top()).toBe(800);

  await scrollByKey(area, 'ArrowLeft');
  const leftAfterArrow = await left();
  expect(leftAfterArrow).toBeLessThan(140);
  await expect(button).not.toBeInViewport();
  await scrollByKey(area, 'ArrowRight');
  const offset = await left();
  expect(offset).toBeGreaterThan(leftAfterArrow);
  await expect(button).not.toBeInViewport();

  await scrollByKey(first, 'ArrowDown');
  expect(await top()).toBeGreaterThan(800);
  expect(await left()).toBe(offset);

  // A key on a button keeps the reading place. Typing brings the place of the text back.
  await first.evaluate(pane => { pane.scrollTo({ top: 800, behavior: 'instant' }); });
  await page.keyboard.press('a');
  await page.evaluate(() => new Promise(resolve => { requestAnimationFrame(() => { requestAnimationFrame(resolve); }); }));
  expect([await left(), await top()]).toEqual([offset, 800]);
  await expect(button).toBeFocused();
  await button.evaluate(el => {
    const field = document.createElement('input');
    field.setAttribute('aria-label', '입력 확인');
    field.style.cssText = 'position: absolute; left: 0; top: 920px; width: 80px';
    el.after(field);
    field.focus({ preventScroll: true });
  });
  const field = first.getByRole('textbox', { name: '입력 확인' });
  await expect(field).not.toBeInViewport();
  await page.keyboard.press('a');
  await expect(field).toBeInViewport();
  expect(await top()).toBe(800);
});

test('경계 끌기를 취소하고 너비가 줄어도 마우스를 놓을 때 가로 위치를 지킨다 (#5067 C13)', async ({ page }, testInfo) => {
  await open(page, 4, FOUR_ACROSS);
  await page.keyboard.press('[');
  await page.setViewportSize({ width: 1720, height: 900 });
  const area = paneArea(page);
  const size = card(page, 'p3').locator('[data-pane-maximize]');
  await expect.poll(() => area.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  await expect(size).toBeInViewport({ ratio: 1 });
  const sash = dock(page).getByRole('separator').first();
  const { x, y, width, height } = await box(sash);
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x + width / 2 + 24, y + height / 2, { steps: 4 });
  const resizing = dock(page).locator('[data-dock-resizing]');
  await expect(resizing).toBeAttached();
  await size.evaluate(el => el.focus({ preventScroll: true }));
  await page.keyboard.press('Escape');
  await expect(resizing).toHaveCount(0);
  await expect(size).toBeFocused();

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(() => area.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
  await expect(size).not.toBeInViewport({ ratio: 1 });
  expect(await area.evaluate(el => el.scrollLeft)).toBe(0);
  await page.mouse.up();
  await expect(size).toBeFocused();
  await expect(size).not.toBeInViewport({ ratio: 1 });
  expect(await area.evaluate(el => el.scrollLeft)).toBe(0);
  await evidence(page, testInfo, '5067-release-keeps-scroll');
});

test('너비가 줄어도 누른 단추가 클릭을 받고 가로 위치가 그대로다 (#5067)', async ({ page }) => {
  await open(page, 4, FOUR_ACROSS);
  await page.keyboard.press('[');
  await page.setViewportSize({ width: 1720, height: 900 });
  const area = paneArea(page);
  const size = card(page, 'p3').locator('[data-pane-maximize]');
  await expect.poll(() => area.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  await expect(size).toBeInViewport({ ratio: 1 });
  const first = card(page, '');
  await first.evaluate(pane => {
    const button = document.createElement('button');
    button.textContent = '누름 확인';
    Object.assign(button.style, { position: 'absolute', left: '8px', top: '64px' });
    button.addEventListener('mousedown', event => event.preventDefault());
    button.addEventListener('click', () => {
      button.dataset.clickedAt = String(pane.parentElement!.scrollLeft);
    });
    pane.append(button);
  });
  const target = first.getByRole('button', { name: '누름 확인' });
  const { x, y, width, height } = await box(target);
  await size.evaluate(el => el.focus({ preventScroll: true }));
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(() => area.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
  await expect(size).not.toBeInViewport({ ratio: 1 });
  expect(await area.evaluate(el => el.scrollLeft)).toBe(0);
  await page.mouse.up();
  await expect(target).toHaveAttribute('data-clicked-at', '0');
  await expect(size).toBeFocused();
  await expect(size).not.toBeInViewport({ ratio: 1 });
  expect(await area.evaluate(el => el.scrollLeft)).toBe(0);
});

test('다른 메뉴를 옆에 열면 새 화면이 포커스를 받고 오른쪽에 보인다 (#5067 C3)', async ({ page }) => {
  const selectedRange = '?v=1&scopeId=MEM&roomNames=ETCH&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00'
    + '&moduleType=PM&drillMotion=Pump&drillModule=PM1&trendRange=09-22/09-23';
  // With four groups in use the new screen joins the largest one, here at the right edge.
  const tree = { ...FOUR_ACROSS, sizes: [20, 20, 20, 40] };
  await open(page, 4, tree, ['hw-time', 'productivity-overview', 'equipment-master', 'productivity-overview'], { 0: selectedRange });
  await page.keyboard.press('[');
  const area = paneArea(page);
  await expect.poll(() => area.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
  await expect(card(page, 'p3')).not.toBeInViewport({ ratio: 1 });
  const beside = card(page, '').getByRole('button', { name: '옆에 열기', exact: true }).first();
  await beside.click();
  expect(await area.evaluate(el => el.scrollLeft)).toBe(0);
  await page.getByRole('menuitem', { name: /사이클타임 상세/ }).click();
  const opened = page.getByRole('region', { name: '옆 화면 사이클타임 상세', exact: true });
  await expect(opened).toBeFocused();
  await expect(opened).toHaveAttribute('data-side-screen', /^(?!p[123]$).+/);
  await expect(page.locator('[data-side-screen]')).toHaveCount(4);
  await expect(opened).toBeInViewport({ ratio: 1 });
  await expect.poll(() => area.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
});

test('너비를 바꾼 두 화면이 셋이 되는 동안 첫 화면은 가려지지 않고 스크롤과 두 화면의 너비가 그대로다 (#4978)', async ({ page }) => {
  await open(page, 3, THREE);
  await closeOf(page, 'p2').click();
  const splitter = page.getByRole('separator', { name: '두 화면 너비 조절', exact: true });
  await splitter.focus();
  for (let press = 0; press < 3; press += 1) await page.keyboard.press('ArrowRight');
  await expect(splitter).not.toHaveAttribute('aria-valuenow', '50');
  const unchanged = await busyFirst(page);
  await page.goBack();
  await expect(heading(page, 'p2')).toBeVisible();
  await unchanged(true);
});

test('쌓인 세 화면이 둘이 되어도 첫 화면의 열린 메뉴가 남고, 최대화했다 닫은 화면이 뒤로 가기로 돌아와도 첫 화면은 가려지지 않는다 (#4978)', async ({ page }) => {
  await open(page, 3, split('column', group('p0'), group('p1'), group('p2')));
  await closeOf(page, 'p2').click();
  await expect(card(page, 'p2')).toHaveCount(0);
  await page.goBack();
  await expect(heading(page, 'p2')).toBeVisible();
  await dock(page).evaluate(element => { (element as HTMLElement & { wasHere?: boolean }).wasHere = true; });
  const afterClose = await busyFirst(page);
  await page.goForward();
  await expect(card(page, 'p2')).toHaveCount(0);
  await expect(paneTab(page, 'p1')).toBeAttached();
  expect(await dock(page).evaluate(element => (element as HTMLElement & { wasHere?: boolean }).wasHere)).toBe(true);
  await afterClose(true);

  await card(page, 'p1').locator('[data-pane-maximize]').click();
  await expect(card(page, '')).toBeHidden();
  await closeOf(page, 'p1').click();
  await expect(card(page, '')).toBeVisible();
  const afterBack = await busyFirst(page);
  await page.goBack();
  await expect(heading(page, 'p1')).toBeVisible();
  await afterBack(false);
});

test('탭을 다른 칸으로 끌어 옮겨도 화면은 같은 요소이고, 놓을 자리가 카드 위에 보인다', async ({ page }, testInfo) => {
  await open(page, 3, THREE);
  await remember(page, ['', 'p1', 'p2']);
  const [from, to] = [await box(paneTab(page, 'p2').locator('[data-dock-grip-icon]')), await box(card(page, 'p1'))];
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 40, from.y + 30, { steps: 5 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
  await evidence(page, testInfo, '끄는 중');
  await page.mouse.up();
  await expect(card(page, 'p1')).toHaveAttribute('inert', '');
  await expect(card(page, 'p2')).toBeVisible();
  await expect.poll(async () => (await box(card(page, 'p2'))).height).toBeGreaterThan(to.height * 1.5);
  await evidence(page, testInfo, '한 칸에 묶은 두 화면');

  await paneTab(page, 'p1').click();
  await expect(card(page, 'p1')).toBeVisible();
  await expect(card(page, 'p2')).toBeHidden();
  expect(await Promise.all(['', 'p1', 'p2'].map(id => same(page, id)))).toEqual([true, true, true]);
});

test('화면 여덟을 네 칸에 나눠 놓고, 뒤에 있던 화면은 탭을 고르면 그 자리에 나온다', async ({ page }, testInfo) => {
  await open(page, 8, split('row', split('column', group('p0', 'p4'), group('p2', 'p6')), split('column', group('p1', 'p5'), group('p3', 'p7'))));
  await expect(page.locator('[data-side-screen]')).toHaveCount(7);
  await expect(page.locator('[data-side-screen]:not([hidden])')).toHaveCount(3);
  await evidence(page, testInfo, '화면 여덟');
  const place = await box(card(page, 'p3'));
  await paneTab(page, 'p7').click();
  await expect(heading(page, 'p7')).toBeVisible();
  await expect(card(page, 'p3')).toBeHidden();
  expect(await box(card(page, 'p7'))).toEqual(place);
});

test('창이 좁으면 화면이 한 칸에 탭으로 모이고, 넓히면 저장한 자리로 돌아온다', async ({ page }, testInfo) => {
  await open(page, 3, THREE);
  const wide = await box(card(page, 'p2'));
  await page.setViewportSize({ width: 740, height: 900 });
  await expect(dock(page).getByRole('tablist')).toHaveCount(1);
  await expect(page.locator('#platform-main:not([hidden]), [data-side-screen]:not([hidden])')).toHaveCount(1);
  await evidence(page, testInfo, '좁은 창');
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(dock(page).getByRole('tablist')).toHaveCount(3);
  await expect.poll(async () => box(card(page, 'p2'))).toEqual(wide);
});

test('칸의 손잡이는 머리의 글자와 컨트롤을 가리지 않고, 최대화와 닫기 단추는 한 줄에 있다', async ({ page }, testInfo) => {
  await open(page, 3, THREE, ['productivity-overview', 'cycle-time', 'equipment-master']);
  await paneTab(page, 'p2').press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(paneTab(page, 'p2')).toBeFocused();
  await evidence(page, testInfo, '두 가지 머리');
  for (const id of ['p1', 'p2']) {
    const grip = await box(paneTab(page, id).locator('[data-dock-grip-icon]'));
    const covered = await card(page, id).evaluate((element, right) => {
      const top = element.getBoundingClientRect().top;
      return [...element.querySelectorAll('button, a, h2')].flatMap(control => {
        const at = control.getBoundingClientRect();
        return at.width > 1 && at.top < top + 50 && at.left < right && !control.closest('[inert]') ? [control.textContent] : [];
      });
    }, grip.x + grip.width);
    expect(covered, id).toEqual([]);
    const [maximize, close] = [await box(card(page, id).locator('[data-pane-maximize]')), await box(card(page, id).getByRole('button', { name: '옆 화면 닫기', exact: true }))];
    expect(Math.abs(maximize.y + maximize.height / 2 - close.y - close.height / 2), id).toBeLessThanOrEqual(1);
    expect(maximize.x + maximize.width, id).toBeLessThanOrEqual(close.x);
  }
});

/** The `⋯` of the page in a card, not the one of a chart in it. */
const pageMenu = (page: Page, id: string) => card(page, id).locator('[data-workspace-query-row], header').getByRole('button', { name: '더보기', exact: true });
const conditions = (page: Page, id: string) => card(page, id).locator('[data-context-chip-lane]');

test('키보드만으로 한 칸의 조건을 모든 칸에 적용하고, 뒤로 가기 한 번이 모두 되돌린다', async ({ page }, testInfo) => {
  await open(page, 3, THREE);
  const rooms = (...names: string[]) => Promise.all(['', 'p1', 'p2'].map((id, at) => expect(conditions(page, id), id).toContainText(names[at]!)));
  await rooms('PHOTO', 'PHOTO', 'ETCH');

  const more = pageMenu(page, 'p2');
  await more.focus();
  await page.keyboard.press('Enter');
  const apply = page.getByRole('group', { name: '칸', exact: true }).getByRole('button', { name: '이 조건을 모든 칸에 적용', exact: true });
  await expect(apply).toBeVisible();
  // The group of the host is the last one, so the end of the menu is one step back from its start.
  await expect.poll(async () => { await page.keyboard.press('Shift+Tab'); return apply.evaluate(item => item === document.activeElement); }).toBe(true);
  await page.keyboard.press('Enter');
  await rooms('ETCH', 'ETCH', 'ETCH');
  await expect(page.locator('[data-toast-item]').filter({ hasText: '조건(공정)을 다른 칸 2개에 적용했습니다' })).toBeVisible();
  await expect(more).toBeFocused();
  await evidence(page, testInfo, '모든 칸에 적용한 조건');

  await page.goBack();
  await rooms('PHOTO', 'PHOTO', 'ETCH');
});

test('가장 좁은 카드에서도 이름, 페이지 메뉴, 최대화, 닫기가 겹치거나 잘리지 않고, 이름과 Scope의 앞 글자가 남는다', async ({ page }, testInfo) => {
  await open(page, 3, { type: 'branch', dir: 'row', sizes: [50, 25, 25], children: [group('p0'), group('p1'), group('p2')] }, ['equipment-master', 'productivity-overview', 'cycle-time']);
  await loaded(card(page, 'p1'));
  await loaded(card(page, 'p2'));
  await evidence(page, testInfo, '좁은 카드');
  for (const id of ['p1', 'p2']) {
    const frame = await box(card(page, id));
    expect(frame.width, id).toBeLessThanOrEqual(345);
    const name = card(page, id).getByRole('heading', { level: 2 }).first();
    const full = id === 'p1' ? '생산성 개요' : '사이클타임 상세';
    await expect(name).toHaveAccessibleName(full);
    await expect(name).toHaveAttribute('title', full);
    // The name and the Scope are cut, but each still says something: about four letters of the name and three of the Scope. The head folds in steps, so wait for the last.
    await expect.poll(async () => (await box(name)).width, { message: id }).toBeGreaterThan(50);
    await expect.poll(() => card(page, id).locator('[data-page-scope-chip] .truncate').evaluate(text => text.clientWidth), { message: id }).toBeGreaterThan(40);
    const parts = [name, pageMenu(page, id), card(page, id).locator('[data-pane-maximize]'), card(page, id).getByRole('button', { name: '옆 화면 닫기', exact: true })];
    const boxes = await Promise.all(parts.map(box));
    const edges = [frame.x, ...boxes.flatMap(at => [at.x, at.x + at.width]), frame.x + frame.width];
    expect(edges, id).toEqual([...edges].sort((a, b) => a - b));
    const middles = boxes.slice(1).map(at => at.y + at.height / 2);
    expect(Math.max(...middles) - Math.min(...middles), id).toBeLessThanOrEqual(1);
    // No other control of the head lies under one of them either.
    const covering = await card(page, id).evaluate(element => {
      const top = element.getBoundingClientRect().top;
      const shown = [...element.querySelectorAll('button, a, h2')].filter(one => { const at = one.getBoundingClientRect(); return at.width > 1 && at.top < top + 44; });
      return shown.flatMap((one, i) => shown.slice(i + 1).filter(other => {
        const [a, b] = [one.getBoundingClientRect(), other.getBoundingClientRect()];
        return !one.contains(other) && !other.contains(one) && Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
      }).map(other => `${one.textContent || one.getAttribute('aria-label')} / ${other.textContent || other.getAttribute('aria-label')}`));
    });
    expect(covering, id).toEqual([]);
    // Each button keeps the size of a target, and what it draws stays inside it.
    const cut = await card(page, id).evaluate(element => {
      const top = element.getBoundingClientRect().top;
      return [...element.querySelectorAll('button')].filter(one => { const at = one.getBoundingClientRect(); return at.width > 1 && at.top < top + 44 && (at.width < 24 || one.scrollWidth > one.clientWidth + 1); })
        .map(one => `${one.getAttribute('aria-label') ?? one.textContent}: ${one.getBoundingClientRect().width}`);
    });
    expect(cut, id).toEqual([]);
    const squashed = await card(page, id).evaluate(element => {
      const top = element.getBoundingClientRect().top;
      return [...element.querySelectorAll('button svg')].map(icon => icon.getBoundingClientRect()).filter(at => at.width > 0 && at.top < top + 44 && at.width < at.height - 1).map(at => `${at.width} x ${at.height}`);
    });
    expect(squashed, id).toEqual([]);
  }
});

for (const count of [2, 3]) {
  test(`화면 ${count}개의 첫 화면을 키보드로 닫기 전에 저장하지 않은 패널을 묻는다`, async ({ page }, testInfo) => {
    const tree = count === 2 ? split('row', group('p0'), group('p1')) : THREE;
    await open(page, count, tree, ['hw-time', 'cycle-time', 'productivity-overview'], {
      0: `?v=1&scopeId=MEM&roomNames=PHOTO&moduleType=PM&${PERIOD}`,
    });
    const first = card(page, '');
    const before = page.url();
    const close = first.getByRole('button', { name: '첫 화면 닫기', exact: true });
    const more = first.getByRole('button', { name: '더보기', exact: true }).first();
    await expect(more).toBeVisible();
    await expect(close).toBeVisible();
    const [menuBox, closeBox] = await Promise.all([box(more), box(close)]);
    expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(closeBox.x);
    if (count === 2) {
      await first.evaluate(element => {
        const spacer = document.createElement('div');
        spacer.dataset.closeScrollFixture = '';
        spacer.style.height = '100vh';
        element.append(spacer);
        element.scrollTop = 120;
      });
      await expect.poll(() => first.evaluate(element => element.scrollTop)).toBe(120);
      expect(Math.abs((await box(close)).y - closeBox.y)).toBeLessThanOrEqual(1);
      await first.evaluate(element => {
        element.scrollTop = 0;
        element.querySelector('[data-close-scroll-fixture]')?.remove();
      });
    }

    // The narrow head keeps its actions under «더보기».
    await more.press('Enter');
    await page.getByRole('button', { name: '패널 추가', exact: true }).press('Enter');
    const picker = page.getByRole('dialog', { name: '패널 추가', exact: true });
    // A chart the person made is hard to make again, so leaving it asks (12-08). A panel added from the list does not.
    await picker.getByRole('button', { name: '종류로 만들기', exact: true }).press('Enter');
    for (const name of ['막대', 'Module 평균 동작시간', '설비']) await picker.getByRole('radio', { name, exact: true }).press('Space');
    await picker.getByRole('button', { name: '더하기', exact: true }).press('Enter');
    const made = first.getByRole('tab', { name: 'Module 평균 동작시간 · 설비', exact: true });
    await expect(made).toBeVisible();
    await page.keyboard.press('Escape');

    // The side screen takes its scroll offset along as it becomes the first one, and back.
    if (count === 3) await scrollTo(page, 'p1', 100);

    const question = page.getByRole('alertdialog', { name: '저장하지 않은 변경이 있습니다' });
    const submit = () => count === 2 ? close.press('Enter') : paneTab(page, 'p0').press('Delete');
    await submit();
    await expect(question).toBeVisible();
    await question.getByRole('button', { name: '머무르기', exact: true }).press('Enter');
    await expect(page).toHaveURL(before);
    await expect(made).toBeVisible();
    await submit();
    await question.getByRole('button', { name: '변경 버리고 이동', exact: true }).press('Enter');
    await expect(mainHeading(page)).toHaveText('사이클타임 상세');
    if (count === 2) await expect(first).toBeFocused();
    await expect(card(page, 'p1')).toHaveCount(0);
    if (count === 3) await expect.poll(() => first.evaluate(element => element.scrollTop)).toBe(100);
    await evidence(page, testInfo, '첫 화면 닫은 뒤');

    await page.goBack();
    await expect(page).toHaveURL(before);
    await expect(card(page, 'p1')).toBeVisible();
    if (count === 3) {
      await expect.poll(() => topOf(page, 'p1')).toBe(100);
      expect(await first.evaluate(element => element.scrollTop)).toBe(0);
    }
    await expect(made).toHaveCount(0);
    await page.goForward();
    await expect(mainHeading(page)).toHaveText('사이클타임 상세');
    await expect(card(page, 'p1')).toHaveCount(0);
  });
}

test('옆 화면과 함께 연 사이클타임 상세의 첫 줄 높이가 보이는 영역 높이에 맞는다 (#4523)', async ({ page }, testInfo) => {
  await open(page, 3, split('column', group('p0'), split('row', group('p1'), group('p2'))), ['cycle-time', 'productivity-overview', 'productivity-overview']);
  const first = card(page, '');
  const ws = first.locator('[data-panel-workspace]');
  await expect(ws).toHaveAttribute('data-workspace-mode', 'stack');

  const separators = ws.locator('[role="separator"][aria-orientation="horizontal"]');
  await expect(separators).toHaveCount(3);

  const measured = await first.evaluate(main => {
    const header = main.querySelector<HTMLElement>('[data-page-sticky-header]');
    const queryBar = main.querySelector<HTMLElement>('[data-query-bar][data-query-bar-collapsed]');
    const chrome = (header?.getBoundingClientRect().height ?? 0) + (queryBar?.getBoundingClientRect().height ?? 0);
    const visible = Math.floor(main.clientHeight - chrome);
    const seps = [...main.querySelectorAll<HTMLElement>('[data-panel-workspace] [role="separator"][aria-orientation="horizontal"]')];
    const rowValues = seps.map(el => ({
      now: Number(el.getAttribute('aria-valuenow')),
      max: Number(el.getAttribute('aria-valuemax')),
      min: Number(el.getAttribute('aria-valuemin')),
    }));
    const drawnHeights = [...main.querySelectorAll<HTMLElement>('[data-panel-workspace] .dv-groupview')].map(el => Math.round(el.getBoundingClientRect().height));
    return { visible, rowValues, drawnHeights };
  });

  expect(measured.visible, JSON.stringify(measured)).toBeGreaterThan(200);
  expect(measured.visible, JSON.stringify(measured)).toBeLessThan(420);
  expect(measured.drawnHeights.length, JSON.stringify(measured)).toBeGreaterThanOrEqual(3);
  for (const drawn of measured.drawnHeights) {
    // Every cycle-time stack row has preferredHeight >= 420, so every rendered group must clamp to the visible height (allowing pixel rounding).
    expect(Math.abs(drawn - measured.visible), JSON.stringify(measured)).toBeLessThanOrEqual(2);
  }
  for (const row of measured.rowValues) {
    expect(row.max, JSON.stringify(measured)).toBe(measured.visible);
    expect(row.now, JSON.stringify(measured)).toBe(measured.visible);
  }
  await evidence(page, testInfo, 'cycle-time-tab-first-rows');
});

test('세 화면 탭의 첫 화면을 아래로 스크롤한 뒤 같은 문서에서 다른 탭을 다녀오면 스크롤 자리가 남고, 다른 탭에서 새로고침 뒤 돌아오면 맨 위에서 시작하며 첫 줄 높이가 맞는다 (#4523)', async ({ page }) => {
  await open(page, 3, split('column', group('p0'), split('row', group('p1'), group('p2'))), ['cycle-time', 'productivity-overview', 'productivity-overview']);
  const first = card(page, '');
  const scrollFirstTo = async (target: number) => {
    await expect.poll(() => first.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThanOrEqual(target);
    await expect(async () => {
      await first.evaluate((el, y) => { el.scrollTop = y; }, target);
      await page.waitForTimeout(200);
      expect(await first.evaluate(el => el.scrollTop)).toBe(target);
    }).toPass();
  };

  await scrollFirstTo(240);
  const tabStrip = page.locator('[data-tab-strip]').getByRole('tab');
  await expect(tabStrip).toHaveCount(2);
  await tabStrip.nth(0).click();
  await expect(mainHeading(page)).toHaveText('생산성 개요');

  await tabStrip.nth(1).click();
  await loaded(first, 15_000);
  await expect.poll(() => first.evaluate(el => el.scrollTop)).toBe(240);

  // Cold TabDock import after reloading on another tab: useTabScroll is in-memory so reload starts at 0,
  // but returning must still lay out the fill workspace at the settled visible height and restore scroll on subsequent switches.
  await tabStrip.nth(0).click();
  await expect(mainHeading(page)).toHaveText('생산성 개요');
  await page.reload();
  await expect(mainHeading(page)).toHaveText('생산성 개요');
  await expect(tabStrip).toHaveCount(2);

  await tabStrip.nth(1).click();
  await loaded(first, 15_000);
  await expect.poll(() => first.evaluate(el => el.scrollTop)).toBe(0);
  await expect(first.locator('[data-panel-workspace] [role="separator"][aria-orientation="horizontal"]')).toHaveCount(3);
  const cold = await first.evaluate(main => {
    const header = main.querySelector<HTMLElement>('[data-page-sticky-header]');
    const queryBar = main.querySelector<HTMLElement>('[data-query-bar][data-query-bar-collapsed]');
    const chrome = (header?.getBoundingClientRect().height ?? 0) + (queryBar?.getBoundingClientRect().height ?? 0);
    const visible = Math.floor(main.clientHeight - chrome);
    const drawnHeights = [...main.querySelectorAll<HTMLElement>('[data-panel-workspace] .dv-groupview')].map(el => Math.round(el.getBoundingClientRect().height));
    return { visible, drawnHeights };
  });
  for (const drawn of cold.drawnHeights) {
    expect(Math.abs(drawn - cold.visible), JSON.stringify(cold)).toBeLessThanOrEqual(2);
  }
  await scrollFirstTo(240);
  await tabStrip.nth(0).click();
  await expect(mainHeading(page)).toHaveText('생산성 개요');
  await tabStrip.nth(1).click();
  await loaded(first, 15_000);
  await expect.poll(() => first.evaluate(el => el.scrollTop)).toBe(240);
});
