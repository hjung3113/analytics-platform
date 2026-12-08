import type { Locator, Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { captureDepth, mainHeading, missingAccessibleNames, nextFrames, query, signInAs } from './support';

type DrillLevel = {
  key: string;
  label: string | { ko: string };
  valueLabel?: (value: string, lang: 'ko') => string;
};

type DrillMenu = { id: string; path: string; drill?: { levels: readonly DrillLevel[] } };
type DrillStep = { key: string; value: string; label: string };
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

const enterRow = (main: Locator) => main.getByRole('button', { name: / 들어가기$/ }).first();
const treePanel = (main: Locator) => main.locator('[data-dock-panel="tree"]');
const chartPlot = (container: Locator) => container.locator('[role="img"]:has(canvas, svg), canvas[role="img"]').first();

async function waitForDepth(page: Page, menu: string, depth: number, lastDepth: number) {
  const main = page.getByRole('main');
  await expect(mainHeading(page)).toBeVisible();
  if (menu === 'hw-time') {
    await expect(chartPlot(main.locator('[data-dock-panel="current"]'))).toBeVisible();
  } else if (menu === 'rcc') {
    await expect(treePanel(main).getByRole('treeitem').first()).toBeVisible();
    await expect(chartPlot(main)).toBeVisible();
  } else if (menu === 'wafer-run-count') {
    await expect(chartPlot(main)).toBeVisible();
  } else if (depth < lastDepth) {
    await expect(enterRow(main)).toBeEnabled();
    if (menu === 'productivity-overview' && depth === 0) await expect(chartPlot(main)).toBeVisible();
  } else if (menu === 'productivity-overview') {
    await expect(page.getByText('설비 요약', { exact: true }).first()).toBeVisible();
  }
  await expect(page.locator('main[aria-busy="true"], main [aria-busy="true"]')).toHaveCount(0);
  await nextFrames(page);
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

/** Exercise the rendered drill action to discover its URL value, then enter that depth by a fresh goto. */
async function discoverStep(page: Page, menu: { id: string; keys: readonly string[] }, depth: number): Promise<DrillStep> {
  const main = page.getByRole('main');
  if (menu.id === 'hw-time' || menu.id === 'rcc') {
    const tree = treePanel(main).getByRole('treeitem');
    const row = menu.id === 'hw-time' ? tree.and(main.locator(`[aria-level="${depth + 1}"]`)).first() : tree.first();
    // The label text is the drill target (as hw-time.spec.ts drills); the row's other spans are checkbox and expander.
    const id = menu.id === 'hw-time' ? await row.getAttribute('data-id') : null;
    const label = id ? row.getByText(id.split('/').at(-1)!, { exact: true }).first() : row.locator('span[id]').first();
    await label.click({ timeout: 30_000 });
  } else if (menu.id === 'wafer-run-count') {
    const title = '설비별 Wafer 실행 건수';
    const chart = main.getByRole('region', { name: title, exact: true });
    const pickerIn = (surface: Locator) => surface.getByRole('combobox', { name: '차트 지점 선택', exact: true });
    const more = chart.getByRole('button', { name: `${title} 더보기`, exact: true });
    await expect(pickerIn(chart).or(more).first()).toBeVisible();
    const inline = await pickerIn(chart).isVisible();
    if (!inline) await more.click();
    const tools = inline ? chart : page.getByRole('dialog', { name: `${title} 더보기 메뉴`, exact: true });
    const picker = pickerIn(tools);
    const option = picker.locator('option[value]:not([value=""])').first();
    await picker.selectOption({ index: await option.evaluate(el => (el as HTMLOptionElement).index) });
    await tools.getByRole('button', { name: '선택 지점 실행', exact: true }).click();
  } else {
    await enterRow(main).click();
  }

  const key = menu.keys[depth];
  await expect.poll(() => query(page).get(key), `${menu.id}: drill action sets ${key}`).toMatch(/\S/);
  const value = query(page).get(key)!;
  const label = await page.evaluate(async ({ modulePath, menuId, key, value }) => {
    const { registry } = await import(modulePath) as { registry: { menus: readonly DrillMenu[] } };
    const level = registry.menus.find(menu => menu.id === menuId)?.drill?.levels.find(level => level.key === key);
    if (!level) throw new Error(`Missing drill declaration for ${menuId} / ${key}`);
    const label = typeof level.label === 'string' ? level.label : level.label.ko;
    return `${label}: ${level.valueLabel?.(value, 'ko')?.trim() || value}`;
  }, { modulePath: registryModulePath, menuId: menu.id, key, value });
  return { key, value, label };
}

test.describe('menu depths', () => {
  test('open, reload, capture and name controls at each declared depth', async ({ page }, testInfo) => {
    await signInAs(page, 'engineer');
    await page.addInitScript(() => localStorage.setItem('platform:lang', 'ko'));
    const menus = await drillMenus(page);
    // Discovery happens after Vite starts, so collection cannot assign one timeout per menu.
    test.setTimeout(testInfo.timeout * (menus.length + 1));
    const timings: { menu: string; depths: number; elapsedMs: number }[] = [];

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
              await waitForDepth(page, menu.id, depth, menu.keys.length);
              await page.reload();
              await expectDepth(page, menu.keys, steps);
              await waitForDepth(page, menu.id, depth, menu.keys.length);
              await captureDepth(page, testInfo, `${menu.id}-depth-${depth}`);
              expect.soft(await missingAccessibleNames(page), `${location}: controls missing accessible names`).toEqual([]);
              completed++;
              if (depth < menu.keys.length) steps.push(await discoverStep(page, menu, depth));
            });
          }
        } finally {
          timings.push({ menu: menu.id, depths: completed, elapsedMs: Math.round(performance.now() - started) });
        }
      }
    } finally {
      await testInfo.attach('menu-depth-timings', {
        body: JSON.stringify({ menus, timings }, null, 2), contentType: 'application/json',
      });
    }
  });
});
