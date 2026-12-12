import { expect, test } from './origin-guard';

type Box = { x: number; y: number; width: number; height: number };

function expectSameBox(before: Box, after: Box, label: string) {
  expect(Math.abs(after.x - before.x), `${label} x`).toBeLessThanOrEqual(1);
  expect(Math.abs(after.y - before.y), `${label} y`).toBeLessThanOrEqual(1);
  expect(Math.abs(after.width - before.width), `${label} width`).toBeLessThanOrEqual(1);
  expect(Math.abs(after.height - before.height), `${label} height`).toBeLessThanOrEqual(1);
}

test.describe('Button loading layout stability (#4065)', () => {
  test('text, icon-size, and multi-child buttons keep their size, neighbour position, and child positions while loading', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/bravo/metric-catalog?v=1&scopeId=MEM');
    await page.evaluate(async () => { await document.fonts.ready; });

    // Runtime-loaded dev fixture served by Vite so the test exercises real @ap/ui Button CSS in the browser.
    await page.evaluate(async (fixtureUrl: string) => {
      const mod = (await import(/* @vite-ignore */ fixtureUrl)) as { mountButtonLoadingFixture: () => void };
      mod.mountButtonLoadingFixture();
    }, '/src/dev/button-loading-fixture.tsx');

    const toggle = page.getByTestId('toggle-loading');
    const textBtn = page.getByTestId('label-button');
    const textNeighbour = page.getByTestId('label-neighbour');
    const iconBtn = page.getByTestId('icon-button');
    const iconNeighbour = page.getByTestId('icon-neighbour');
    const multiBtn = page.getByTestId('multi-button');
    const multiNeighbour = page.getByTestId('multi-neighbour');
    const multiLeft = page.getByTestId('multi-child-left');
    const multiRight = page.getByTestId('multi-child-right');

    await expect(textBtn).toBeVisible();

    const idle = {
      textBtn: (await textBtn.boundingBox())!,
      textNeighbour: (await textNeighbour.boundingBox())!,
      iconBtn: (await iconBtn.boundingBox())!,
      iconNeighbour: (await iconNeighbour.boundingBox())!,
      multiBtn: (await multiBtn.boundingBox())!,
      multiNeighbour: (await multiNeighbour.boundingBox())!,
      multiLeft: (await multiLeft.boundingBox())!,
      multiRight: (await multiRight.boundingBox())!,
    };

    await toggle.click();
    await expect(textBtn).toHaveAttribute('aria-busy', 'true');
    await expect(iconBtn).toHaveAttribute('aria-busy', 'true');
    await expect(multiBtn).toHaveAttribute('aria-busy', 'true');

    // Accessible names remain intact while loading.
    await expect(page.getByRole('button', { name: '직접 부여' })).toBeVisible();
    await expect(page.getByRole('button', { name: '새로고침' })).toBeVisible();
    await expect(page.getByRole('button', { name: /승인 처리/ })).toBeVisible();

    const loadingBoxes = {
      textBtn: (await textBtn.boundingBox())!,
      textNeighbour: (await textNeighbour.boundingBox())!,
      iconBtn: (await iconBtn.boundingBox())!,
      iconNeighbour: (await iconNeighbour.boundingBox())!,
      multiBtn: (await multiBtn.boundingBox())!,
      multiNeighbour: (await multiNeighbour.boundingBox())!,
      multiLeft: (await multiLeft.boundingBox())!,
      multiRight: (await multiRight.boundingBox())!,
    };

    expectSameBox(idle.textBtn, loadingBoxes.textBtn, 'text button');
    expectSameBox(idle.textNeighbour, loadingBoxes.textNeighbour, 'text neighbour');
    expectSameBox(idle.iconBtn, loadingBoxes.iconBtn, 'icon button');
    expectSameBox(idle.iconNeighbour, loadingBoxes.iconNeighbour, 'icon neighbour');
    expectSameBox(idle.multiBtn, loadingBoxes.multiBtn, 'multi-child button');
    expectSameBox(idle.multiNeighbour, loadingBoxes.multiNeighbour, 'multi-child neighbour');
    expectSameBox(idle.multiLeft, loadingBoxes.multiLeft, 'multi-child left');
    expectSameBox(idle.multiRight, loadingBoxes.multiRight, 'multi-child right');

    // Spinner is centred inside the text button.
    const spinnerBox = (await textBtn.locator('svg.animate-spin').boundingBox())!;
    const btnCenterX = loadingBoxes.textBtn.x + loadingBoxes.textBtn.width / 2;
    const btnCenterY = loadingBoxes.textBtn.y + loadingBoxes.textBtn.height / 2;
    const spinnerCenterX = spinnerBox.x + spinnerBox.width / 2;
    const spinnerCenterY = spinnerBox.y + spinnerBox.height / 2;
    expect(Math.abs(spinnerCenterX - btnCenterX), 'spinner center x').toBeLessThanOrEqual(1);
    expect(Math.abs(spinnerCenterY - btnCenterY), 'spinner center y').toBeLessThanOrEqual(1);
  });
});
