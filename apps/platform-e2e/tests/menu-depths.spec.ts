import type { Locator, Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { captureDepth, mainHeading, missingAccessibleNames, nextFrames, query, signInAs } from './support';

type DrillLevel = {
  key: string;
  label: string | { ko: string };
  valueLabel?: (value: string, lang: 'ko') => string;
};

type DrillMenu = { id: string; path: string; drill?: { levels: readonly DrillLevel[] } };
type DrillStep = { key: string; value: string; label: string; affordance: string };
type DepthMenu = { id: string; path: string; keys: readonly string[]; labels: readonly string[] };

type MockHandle = {
  registry: { menus: readonly DrillMenu[] };
  declaredRegistry(): Promise<{ menus: readonly DrillMenu[] }>;
};

// Expected menus and labels come from everything the app declares, never from the Registry it started with: a menu the startup
// dropped would drop its own check with it.
async function drillMenus(page: Page): Promise<DepthMenu[]> {
  await page.goto('/');
  await page.waitForFunction(() => '__apMock' in window);
  const { menus, missing } = await page.evaluate(async () => {
    const { registry, declaredRegistry } = (window as unknown as { __apMock: MockHandle }).__apMock;
    const declared = (await declaredRegistry()).menus;
    const mounted = new Set(registry.menus.map(menu => menu.id));
    return {
      missing: declared.map(menu => menu.id).filter(id => !mounted.has(id)),
      menus: declared.flatMap(({ id, path, drill }) => drill?.levels.length ? [{
        id, path, keys: drill.levels.map(level => level.key),
        labels: drill.levels.map(level => typeof level.label === 'string' ? level.label : level.label.ko),
      }] : []),
    };
  });
  expect(missing, 'declared menus missing from the Registry the app started with').toEqual([]);
  expect(menus.length, 'drill declarations of the web app').toBeGreaterThan(0);
  return menus;
}

// The mock MEM / PHOTO population and this period are shared by the existing drill fixtures.
function depthURL(path: string, steps: readonly DrillStep[]) {
  const params = new URLSearchParams({
    v: '1', scopeId: 'MEM', roomNames: 'PHOTO',
    from: '2026-09-24T00:00:00', to: '2026-09-26T00:00:00',
  });
  for (const { key, value } of steps) params.set(key, value);
  return `${path}?${params}`;
}

/** Budget for a depth to show its result after entry: a cold chunk or first plot can outlast CI's 5 s expect default. */
const DEPTH_READY_MS = 30_000;
/** What a depth shows once its query answered: a drawn chart, tree items or table rows. */
const RESULT_SURFACE = [
  '[role="img"]:has(canvas, svg)', 'canvas[role="img"]', '[role="treeitem"]',
  '[role="row"]:has([role="cell"], [role="gridcell"])', 'tr:has(td)',
].join(', ');
/** The platform's own loading signal. It counts wherever it is in main, shown or not. */
const BUSY = '[aria-busy="true"]';
/**
 * A chart host that has not drawn its canvas yet. It counts only while shown: a chart behind an unopened tab draws when that tab
 * opens (#4124), and hw-time.spec.ts checks that opening it draws it.
 */
const UNDRAWN_CHART = 'div[role="img"]:not(:has(canvas, svg))';
/** StateView's message for a query that has not run (kernel `stateIdle`): a result still waiting for an input. */
const QUERY_NOT_RUN = '아직 조회하지 않았습니다';
/** ChartUnavailable's message (kernel `chartUnavailable`): the engine could not draw that chart, so the depth's result failed. */
const CHART_UNAVAILABLE = '이 환경에서는 차트를 그릴 수 없습니다';
/** Consecutive frame-separated settled reads before a depth counts as ready. */
const SETTLED_READS = 2;

type DepthState = 'settled' | 'loading' | 'query not run' | 'no result' | 'no current result' | 'chart unavailable';

/** PanelWorkspace's primary panel body: the place of the current result when the depth is a workspace. */
const PRIMARY_PANEL = '[data-workspace-primary]';

/**
 * One read of the depth. §12.7 lets a parent-context panel or a navigator tree stay beside the current result, so no region of main
 * may be loading or waiting for its query, and the drawn result must be the current one: inside each primary workspace panel when
 * the depth has one (a tree or parent panel outside it never counts), anywhere in main otherwise.
 */
function depthState(page: Page): Promise<DepthState> {
  return page.evaluate(({ surface, busy, undrawn, notRun, unavailable, primary }) => {
    const main = document.querySelector('main');
    if (!main) return 'no result';
    const shown = (element: Element) => element.checkVisibility({ visibilityProperty: true });
    const says = (text: string) => Array.from(main.querySelectorAll('[role="status"]')).some(status => shown(status) && status.textContent?.includes(text));
    if (says(unavailable)) return 'chart unavailable';
    if (main.matches(busy) || main.querySelector(busy) || Array.from(main.querySelectorAll(undrawn)).some(shown)) return 'loading';
    if (says(notRun)) return 'query not run';
    const drawn = (region: Element) => Array.from(region.querySelectorAll(surface)).some(shown);
    const primaries = Array.from(main.querySelectorAll(primary));
    if (primaries.length) return primaries.every(drawn) ? 'settled' : 'no current result';
    return drawn(main) ? 'settled' : 'no result';
  }, { surface: RESULT_SURFACE, busy: BUSY, undrawn: UNDRAWN_CHART, notRun: QUERY_NOT_RUN, unavailable: CHART_UNAVAILABLE, primary: PRIMARY_PANEL });
}

/** Waits until every result region of the depth settled; a chart that cannot draw fails at once. */
async function waitForReady(page: Page, timeout: number) {
  const deadline = performance.now() + timeout;
  await expect(mainHeading(page)).toBeVisible({ timeout });
  for (let settled = 0; ;) {
    await nextFrames(page);
    const state = await depthState(page);
    if (state === 'chart unavailable') throw new Error('A chart of this depth shows ChartUnavailable: its result could not be drawn');
    settled = state === 'settled' ? settled + 1 : 0;
    if (settled >= SETTLED_READS) return;
    if (performance.now() > deadline) throw new Error(`The depth result did not settle within ${timeout} ms: ${state}`);
  }
}

async function waitForDepth(page: Page) {
  const main = page.getByRole('main');
  await waitForReady(page, DEPTH_READY_MS);
  // An empty `role=alert` is a live region waiting for a message, not an error.
  await expect(main.getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0);
  await expect(main.getByText(/다른 값으로 바꾸지 않습니다\.|나누기 기준을 사용할 수 없어 이전 단계로 이동했습니다\./)).toHaveCount(0);
}

async function expectDepth(page: Page, keys: readonly string[], steps: readonly DrillStep[]) {
  const nav = page.getByRole('main').getByRole('navigation', { name: '드릴 경로', exact: true });
  const current = steps.at(-1);
  if (!current) {
    await expect(nav).toHaveCount(0);
  } else {
    await expect(nav.locator('[aria-current="step"]')).toHaveAccessibleName(current.label);
    await expect(nav.getByRole('button', { name: '전체', exact: true })).toBeVisible();

    const firstCollapsedDepth = 4;
    const hidden = steps.length >= firstCollapsedDepth ? steps.slice(0, -2) : [];
    for (const step of steps.slice(hidden.length)) {
      await expect(nav.getByRole('button', { name: step.label, exact: true })).toBeVisible();
    }
    if (hidden.length) {
      await nav.getByRole('button', { name: '가운데 단계', exact: true }).click();
      for (const step of hidden) {
        await expect(page.getByRole('menuitem', { name: step.label, exact: true })).toBeVisible();
      }
      await page.keyboard.press('Escape');
    }
  }
  for (const [index, key] of keys.entries()) {
    expect(query(page).getAll(key), `depth ${steps.length}: URL page key ${key}`)
      .toEqual(index < steps.length ? [steps[index].value] : []);
  }
}

/** One budget for a whole drill discovery: readiness, every tried affordance with its restore, and the label. */
const DISCOVER_STEP_MS = 30_000;
/** How long one acted affordance has to write the next key: a drill writes the URL in the same task, so a no-op shows within it. */
const ACT_MS = 5_000;

/**
 * What acting on a candidate did: `activated` ran its drill; `touched` changed the page without running one (a picked point whose run
 * button stayed disabled) and `no point` opened a «더보기» popover whose picker has nothing to pick, so the depth is restored before
 * the next for both; `untouched` left the page as it was.
 */
type ActResult = 'activated' | 'touched' | 'no point' | 'untouched';

/** One public drill affordance. `id` (kind, accessible name, occurrence over the whole list) finds it again after the depth is restored. */
type DrillCandidate = { id: string; affordance: string; act: () => Promise<ActResult> };

const POINT_PICKER = { name: '차트 지점 선택', exact: true } as const;
const POINT_ACTIVATE = { name: '선택 지점 실행', exact: true } as const;

/**
 * The chart point selector is the toolbar pair: the «차트 지점 선택» combo and the «선택 지점 실행» button in one tool region. A lone
 * «선택 지점 실행» (a heatmap's selection summary) has no picker and is not one. Picks the first point that makes the button active.
 */
async function actOnPoint(page: Page, region: Locator): Promise<ActResult> {
  const picker = region.getByRole('combobox', POINT_PICKER);
  const activate = region.getByRole('button', POINT_ACTIVATE);
  const values = await picker.locator('option[value]:not([value=""]):not([disabled])')
    .evaluateAll(options => options.map(option => (option as HTMLOptionElement).value));
  for (const value of values) {
    await picker.selectOption({ value });
    await nextFrames(page);
    if (await activate.isEnabled()) {
      await activate.click();
      return 'activated';
    }
  }
  return values.length ? 'touched' : 'untouched';
}

/** Tool regions holding the point pair under `scope`: the activate button's parent that also holds the picker. */
const pointRegions = (page: Page, scope: Locator) =>
  scope.getByRole('button', POINT_ACTIVATE).locator('xpath=..').filter({ has: page.getByRole('combobox', POINT_PICKER) });

/** The accessible names of what `controls` matches, for candidate IDs: aria-label, else text. */
const controlNames = (controls: Locator) =>
  controls.evaluateAll(elements => elements.map(element => element.getAttribute('aria-label') ?? element.textContent ?? ''));


/**
 * Every public drill affordance of the settled depth, in this order: rows' «… 들어가기» buttons, a tree's «… 단계로 이동» actions one
 * level below its current item (top level without one), then chart point selectors inline and inside each chart's «… 더보기» popover.
 * Whether one belongs to the current depth is learnt by acting on it: a parent-context panel's action writes an earlier key.
 */
async function drillCandidates(page: Page): Promise<DrillCandidate[]> {
  const main = page.getByRole('main');
  const candidates: DrillCandidate[] = [];
  // IDs `<kind> «<name>» #<n>` are numbered over the whole list, so a same-named action of a second tree stays its own candidate.
  const occurrences = new Map<string, number>();
  /** Adds each control under its name; a null name is not a candidate. */
  const add = async (affordance: string, controls: Locator, act: (control: Locator) => Promise<ActResult>, names?: readonly (string | null)[]) => {
    for (const [index, name] of (names ?? await controlNames(controls)).entries()) {
      if (name === null) continue;
      const base = `${affordance} «${name}»`;
      const occurrence = (occurrences.get(base) ?? 0) + 1;
      occurrences.set(base, occurrence);
      candidates.push({ id: `${base} #${occurrence}`, affordance, act: () => act(controls.nth(index)) });
    }
  };
  const click = async (control: Locator): Promise<ActResult> => { await control.click(); return 'activated'; };

  await add('row entry button', main.getByRole('button', { name: / 들어가기$/, disabled: false }).filter({ visible: true }), click);
  for (const tree of await main.getByRole('tree').all()) {
    const current = tree.locator('[role="treeitem"][aria-current]:not([aria-current="false"])').first();
    const hasCurrent = await current.count() > 0;
    const level = hasCurrent ? String(Number(await current.getAttribute('aria-level')) + 1) : '1';
    const actions = (hasCurrent ? current : tree).getByRole('button', { name: / 단계로 이동$/ });
    // Only the actions of items one level below: a deeper item's action would skip a declared level.
    const owners = await actions.evaluateAll(elements => elements.map(element => element.closest('[role="treeitem"]')?.getAttribute('aria-level')));
    const names = await controlNames(actions);
    await add('tree drill action', actions, click, names.map((name, index) => owners[index] === level ? name : null));
  }
  // A tool region's text holds the picked point, so it is told apart by position alone.
  const inline = pointRegions(page, main).filter({ visible: true });
  await add('chart point selector', inline, region => actOnPoint(page, region), Array.from({ length: await inline.count() }, () => 'inline'));
  // A chart that keeps its point tools in «… 더보기» shows them in that popover.
  await add('chart point selector', main.getByRole('toolbar', { name: '차트 동작', exact: true }).getByRole('button', { name: / 더보기$/ }), async more => {
    await more.click();
    const region = pointRegions(page, page.getByRole('dialog', { name: / 더보기 메뉴$/ })).first();
    if (await region.count()) {
      const result = await actOnPoint(page, region);
      // The popover stays open over an empty picker: that is a change, which the URL restore undoes.
      return result === 'untouched' ? 'no point' : result;
    }
    // Only the popover opened: closing it leaves the depth as it was.
    await page.keyboard.press('Escape');
    return 'untouched';
  });
  return candidates;
}

type ActOutcome = 'advanced' | 'moved elsewhere' | 'no change' | 'picked a point, run stayed disabled' | 'no selectable point in the popover';

/** Why a candidate that changed the page without running a drill missed. */
const UNRUN_MISS = { touched: 'picked a point, run stayed disabled', 'no point': 'no selectable point in the popover' } as const;

/**
 * Waits for an acted affordance to write the next declared key while the path and earlier keys stay. When the next level declares
 * alternate bases the chart opens «나누기 기준» first; its default (named after the level, chart §16) keeps the drill in this menu.
 */
async function actOutcome(page: Page, menu: DepthMenu, steps: readonly DrillStep[], before: URL): Promise<ActOutcome> {
  const key = menu.keys[steps.length];
  const basis = page.getByRole('menu', { name: '나누기 기준', exact: true });
  const deadline = performance.now() + ACT_MS;
  while (performance.now() < deadline) {
    if (await basis.isVisible()) await basis.getByRole('menuitemradio', { name: menu.labels[steps.length], exact: true }).click();
    const now = new URL(page.url());
    const kept = now.pathname === before.pathname &&
      steps.every(step => now.searchParams.getAll(step.key).length === 1 && now.searchParams.get(step.key) === step.value);
    if (!kept) return 'moved elsewhere';
    if (now.searchParams.get(key)?.trim()) return 'advanced';
    await nextFrames(page);
  }
  return 'no change';
}

const untried = async (page: Page, tried: ReadonlySet<string>) => (await drillCandidates(page)).find(candidate => !tried.has(candidate.id));

/** Acts on the depth's affordances in order until one writes the next declared key, restoring the depth after each miss. */
async function discoverStep(page: Page, menu: DepthMenu, steps: readonly DrillStep[]): Promise<DrillStep> {
  const depth = steps.length;
  const key = menu.keys[depth];
  return test.step(`${menu.id} depth ${depth}: drill to ${key}`, async () => {
    await waitForReady(page, DISCOVER_STEP_MS);
    const before = new URL(page.url());
    const tried = new Set<string>();
    const misses: string[] = [];
    // Listed again after each try: a restored depth is a new document, so what was found before it may have moved.
    for (let candidate = await untried(page, tried); candidate; candidate = await untried(page, tried)) {
      tried.add(candidate.id);
      const result = await candidate.act();
      if (result === 'untouched') continue;
      const outcome = result === 'activated' ? await actOutcome(page, menu, steps, before) : UNRUN_MISS[result];
      if (outcome === 'advanced') return { key, ...await stepLabel(page, menu.id, key), affordance: candidate.affordance };
      misses.push(`${candidate.id}: ${outcome}`);
      // Whatever the miss changed (URL, picked point, open popover), the next candidate starts from the depth as entered.
      await page.goto(before.href);
      await waitForReady(page, DISCOVER_STEP_MS);
    }
    throw new Error(`${menu.id} depth ${depth}: no row entry button, tree drill action or chart point selector set ${key}` +
      (misses.length ? ` (tried ${misses.join('; ')})` : ''));
  }, { timeout: DISCOVER_STEP_MS });
}

/** The URL's value of the key just written and the path label the kernel shows for it. */
async function stepLabel(page: Page, menuId: string, key: string) {
  const value = query(page).get(key)!;
  const label = await page.evaluate(async ({ menuId, key, value }) => {
    const { menus } = await (window as unknown as { __apMock: MockHandle }).__apMock.declaredRegistry();
    const level = menus.find(menu => menu.id === menuId)?.drill?.levels.find(level => level.key === key);
    if (!level) throw new Error(`Missing drill declaration for ${menuId} / ${key}`);
    const name = typeof level.label === 'string' ? level.label : level.label.ko;
    // Kernel §6.4 (drillValueLabel): an empty or throwing formatter shows the raw value, so neither fails here.
    let shown = value;
    try {
      shown = level.valueLabel?.(value, 'ko') || value;
    } catch {
      shown = value;
    }
    return `${name}: ${shown}`;
  }, { menuId, key, value });
  return { value, label };
}

test.describe('menu depths', () => {
  test('open, reload, capture and name controls at each declared depth', async ({ page }, testInfo) => {
    await signInAs(page, 'engineer');
    await page.addInitScript(() => localStorage.setItem('platform:lang', 'ko'));
    const menus = await drillMenus(page);
    // Discovery happens after the app starts, so collection cannot assign one timeout per menu.
    test.setTimeout(testInfo.timeout * (menus.length + 1));
    const timings: { menu: string; depths: number; elapsedMs: number; affordances: string[] }[] = [];

    try {
      for (const menu of menus) {
        const started = performance.now();
        const steps: DrillStep[] = [];
        let completed = 0;
        try {
          for (let depth = 0; depth <= menu.keys.length; depth++) {
            const location = `${menu.id} depth ${depth}`;
            await test.step(location, async () => {
              const url = depthURL(menu.path, steps);
              const response = await page.goto(url);
              expect(response?.ok(), `${location}: URL entry response`).toBe(true);
              await expectDepth(page, menu.keys, steps);
              await waitForDepth(page);
              await page.reload();
              await expectDepth(page, menu.keys, steps);
              await waitForDepth(page);
              await captureDepth(page, testInfo, `${menu.id}-depth-${depth}`);
              expect.soft(await missingAccessibleNames(page), `${location}: controls missing accessible names`).toEqual([]);
              completed++;
              if (depth < menu.keys.length) steps.push(await discoverStep(page, menu, steps));
            });
          }
        } finally {
          timings.push({
            menu: menu.id, depths: completed, elapsedMs: Math.round(performance.now() - started),
            affordances: steps.map(step => step.affordance),
          });
        }
      }
    } finally {
      await testInfo.attach('menu-depth-timings', {
        body: JSON.stringify({ menus, timings }, null, 2), contentType: 'application/json',
      });
    }
  });
});
