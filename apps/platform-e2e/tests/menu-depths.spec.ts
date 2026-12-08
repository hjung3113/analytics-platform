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
const registryModulePath = '/src/menus.ts';

// Ask Vite for the web app's Registry. Its browser module graph resolves the manifest
// imports and evaluates mode-dependent declarations just as the mock assembly does.
async function drillMenus(page: Page) {
  await page.goto('/');
  const menus = await page.evaluate(async (modulePath: string) => {
    const { registry } = await import(modulePath) as { registry: { menus: readonly DrillMenu[] } };
    return registry.menus.flatMap(({ id, path, drill }) =>
      drill?.levels.length ? [{ id, path, keys: drill.levels.map(level => level.key) }] : []);
  }, registryModulePath);
  expect(menus.length, 'drill declarations in the assembled web Registry').toBeGreaterThan(0);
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

/** Budget for a depth to show its result after entry: a cold Vite chunk or first plot can outlast CI's 5 s expect default. */
const DEPTH_READY_MS = 30_000;
/** What a depth shows once its query answered: a drawn chart, tree items or table rows. */
const RESULT_SURFACE = [
  '[role="img"]:has(canvas, svg)', 'canvas[role="img"]', '[role="treeitem"]',
  '[role="row"]:has([role="cell"], [role="gridcell"])', 'tr:has(td)',
].join(', ');
/** Loading signals: the platform's `aria-busy`, and a chart host that has not drawn its canvas yet. */
const LOADING = '[aria-busy="true"], div[role="img"]:not(:has(canvas, svg))';
/** Frame-separated reads without a loading signal before a depth counts as settled. */
const IDLE_READS = 2;

/** Waits for the depth's result surface and then for every loading signal in main to stay off. */
async function waitForReady(page: Page, timeout: number) {
  const main = page.getByRole('main');
  await expect(mainHeading(page)).toBeVisible({ timeout });
  await expect(main.locator(RESULT_SURFACE).first(), 'depth result surface').toBeVisible({ timeout });
  const loading = page.locator(`main[aria-busy="true"], main :is(${LOADING})`);
  let idle = 0;
  await expect.poll(async () => {
    await nextFrames(page);
    idle = await loading.count() === 0 ? idle + 1 : 0;
    return idle;
  }, { message: 'loading signals in main', timeout }).toBeGreaterThanOrEqual(IDLE_READS);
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

/** One budget for a whole drill discovery: readiness, finding the affordance, acting and the URL change. */
const DISCOVER_STEP_MS = 30_000;

type DrillAction = { affordance: string; run: () => Promise<void> };

/** Select the first real point in the picker beside the chart's «선택 지점 실행» button, then activate it. */
function chartPointAction(activate: Locator): DrillAction {
  return {
    affordance: 'chart point selector',
    run: async () => {
      const picker = activate.locator('xpath=..').getByRole('combobox', { name: '차트 지점 선택', exact: true });
      const option = picker.locator('option[value]:not([value=""]):not([disabled])').first();
      await picker.selectOption({ index: await option.evaluate(el => (el as HTMLOptionElement).index) });
      await activate.click();
    },
  };
}

/**
 * The first public drill affordance the settled depth offers, in this order: a row's «… 들어가기» button, a tree's
 * «… 단계로 이동» action one level below its current item (top level without one), a chart's point selector.
 */
async function drillAction(page: Page): Promise<DrillAction | null> {
  const main = page.getByRole('main');
  const enter = main.getByRole('button', { name: / 들어가기$/, disabled: false }).filter({ visible: true });
  if (await enter.count()) return { affordance: 'row entry button', run: () => enter.first().click() };

  for (const tree of await main.getByRole('tree').all()) {
    const current = tree.locator('[role="treeitem"][aria-current]:not([aria-current="false"])').first();
    const hasCurrent = await current.count() > 0;
    const level = hasCurrent ? String(Number(await current.getAttribute('aria-level')) + 1) : '1';
    for (const action of await (hasCurrent ? current : tree).getByRole('button', { name: / 단계로 이동$/ }).all()) {
      const owner = await action.evaluate(element => element.closest('[role="treeitem"]')?.getAttribute('aria-level'));
      if (owner === level) return { affordance: 'tree drill action', run: () => action.click() };
    }
  }

  const activate = (scope: Locator) => scope.getByRole('button', { name: '선택 지점 실행', exact: true });
  const inline = activate(main).filter({ visible: true });
  if (await inline.count()) return chartPointAction(inline.first());
  // A chart that keeps its point tools in «… 더보기» shows them in that popover.
  for (const more of await main.getByRole('toolbar', { name: '차트 동작', exact: true }).getByRole('button', { name: / 더보기$/ }).all()) {
    await more.click();
    const tools = activate(page.getByRole('dialog', { name: / 더보기 메뉴$/ }));
    if (await tools.count()) return chartPointAction(tools.first());
    await page.keyboard.press('Escape');
  }
  return null;
}

/** Activate the depth's public drill affordance to learn the next declared key's value; the caller enters it by URL. */
async function discoverStep(page: Page, menu: { id: string; keys: readonly string[] }, depth: number): Promise<DrillStep> {
  const key = menu.keys[depth];
  return test.step(`${menu.id} depth ${depth}: drill to ${key}`, async () => {
    await waitForReady(page, DISCOVER_STEP_MS);
    const action = await drillAction(page);
    if (!action) throw new Error(`${menu.id} depth ${depth}: no row entry button, tree drill action or chart point selector to reach ${key}`);
    await action.run();
    await expect.poll(() => query(page).get(key), { message: `${menu.id} depth ${depth}: ${action.affordance} sets ${key}`, timeout: DISCOVER_STEP_MS }).toMatch(/\S/);
    const value = query(page).get(key)!;
    const label = await page.evaluate(async ({ modulePath, menuId, key, value }) => {
      const { registry } = await import(modulePath) as { registry: { menus: readonly DrillMenu[] } };
      const level = registry.menus.find(menu => menu.id === menuId)?.drill?.levels.find(level => level.key === key);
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
    }, { modulePath: registryModulePath, menuId: menu.id, key, value });
    return { key, value, label, affordance: action.affordance };
  }, { timeout: DISCOVER_STEP_MS });
}

test.describe('menu depths', () => {
  test('open, reload, capture and name controls at each declared depth', async ({ page }, testInfo) => {
    await signInAs(page, 'engineer');
    await page.addInitScript(() => localStorage.setItem('platform:lang', 'ko'));
    const menus = await drillMenus(page);
    // Discovery happens after Vite starts, so collection cannot assign one timeout per menu.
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
              if (depth < menu.keys.length) steps.push(await discoverStep(page, menu, depth));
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
