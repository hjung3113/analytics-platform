import type { Locator, Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { contextBar, evidence, expandQueryBar, signInAs } from './support';

type Box = { x: number; y: number; width: number; height: number };

const BOX_TOLERANCE_PX = 1;
const SPINNER_SIZE_PX = 16;
const BUSY_OBSERVE_TIMEOUT_MS = 5_000;
const BUSY_CLOCK_PAUSE_OFFSET_MS = 10_000;

function expectSameBox(before: Box, after: Box, label: string) {
  expect(Math.abs(after.x - before.x), `${label} x`).toBeLessThanOrEqual(BOX_TOLERANCE_PX);
  expect(Math.abs(after.y - before.y), `${label} y`).toBeLessThanOrEqual(BOX_TOLERANCE_PX);
  expect(Math.abs(after.width - before.width), `${label} width`).toBeLessThanOrEqual(BOX_TOLERANCE_PX);
  expect(Math.abs(after.height - before.height), `${label} height`).toBeLessThanOrEqual(BOX_TOLERANCE_PX);
}

async function textBoxOf(locator: Locator): Promise<Box> {
  return locator.evaluate(el => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let first: Text | null = null;
    let last: Text | null = null;
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      if (node.textContent?.trim()) {
        if (!first) first = node;
        last = node;
      }
    }
    if (!first || !last) throw new Error('Expected non-empty text node');
    range.setStartBefore(first);
    range.setEndAfter(last);
    const r = range.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
}

async function expectCenteredSpinner(button: Locator, buttonBox: Box, label: string) {
  const spinner = button.locator('svg.animate-spin');
  const spinnerBox = (await spinner.boundingBox())!;
  const btnCenterX = buttonBox.x + buttonBox.width / 2;
  const btnCenterY = buttonBox.y + buttonBox.height / 2;
  const spinnerCenterX = spinnerBox.x + spinnerBox.width / 2;
  const spinnerCenterY = spinnerBox.y + spinnerBox.height / 2;
  expect(Math.abs(spinnerCenterX - btnCenterX), `${label} spinner center x`).toBeLessThanOrEqual(BOX_TOLERANCE_PX);
  expect(Math.abs(spinnerCenterY - btnCenterY), `${label} spinner center y`).toBeLessThanOrEqual(BOX_TOLERANCE_PX);
  // Read unrotated layout dimensions (boundingBox grows up to sqrt(2)x mid-spin).
  const cssSize = await spinner.evaluate(el => {
    const s = getComputedStyle(el);
    return { width: parseFloat(s.width), height: parseFloat(s.height) };
  });
  expect(Math.abs(cssSize.width - SPINNER_SIZE_PX), `${label} spinner css width`).toBeLessThanOrEqual(BOX_TOLERANCE_PX);
  expect(Math.abs(cssSize.height - SPINNER_SIZE_PX), `${label} spinner css height`).toBeLessThanOrEqual(BOX_TOLERANCE_PX);
}

async function waitForDialogAnimations(dialog: Locator): Promise<void> {
  // Wait for the dialog's own opening animations (e.g. zoom-in-95), not descendant infinite animations.
  await dialog.evaluate(async el => {
    await Promise.allSettled(el.getAnimations().map(a => a.finished));
  });
}

async function openButtonLoadingFixture(page: Page) {
  await signInAs(page, 'engineer');
  await page.goto('/bravo/metric-catalog?v=1&scopeId=MEM');
  await page.getByRole('button', { name: '응답 시나리오', exact: true }).click();
  await page.getByRole('button', { name: '버튼 로딩 예시', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '버튼 로딩 예시', exact: true });
  await expect(dialog.getByTestId('label-button')).toBeVisible();
  // Wait after fixture text mounts so subset webfonts finish loading before measuring boxes.
  await page.evaluate(async () => { await document.fonts.ready; });
  await waitForDialogAnimations(dialog);
  return dialog;
}

test.describe('Button loading layout stability (#4065)', () => {
  test('closing the fixture returns keyboard focus to the response scenario trigger', async ({ page }, testInfo) => {
    await signInAs(page, 'engineer');
    await page.goto('/bravo/metric-catalog?v=1&scopeId=MEM');

    const scenarioTrigger = page.getByRole('button', { name: '응답 시나리오', exact: true });
    const fixtureButton = page.getByRole('button', { name: '버튼 로딩 예시', exact: true });
    const dialog = page.getByRole('dialog', { name: '버튼 로딩 예시', exact: true });

    await scenarioTrigger.focus();
    await scenarioTrigger.press('Enter');
    await expect(fixtureButton).toBeVisible();
    await fixtureButton.focus();
    await fixtureButton.press('Enter');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(scenarioTrigger).toBeFocused();
    await evidence(page, testInfo, 'focus-restored-after-escape');

    await scenarioTrigger.press('Enter');
    await expect(fixtureButton).toBeVisible();
    await fixtureButton.focus();
    await fixtureButton.press('Enter');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '닫기', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(scenarioTrigger).toBeFocused();
    await evidence(page, testInfo, 'focus-restored-after-close');
  });

  test('text, icon-size, justify-between, and positioned buttons keep size, child/text positions, and element identity while loading', async ({ page }, testInfo) => {
    const dialog = await openButtonLoadingFixture(page);
    const toggle = dialog.getByRole('button', { name: '로딩 전환', exact: true });
    const textBtn = dialog.getByTestId('label-button');
    const textNeighbour = dialog.getByTestId('label-neighbour');
    const iconBtn = dialog.getByTestId('icon-button');
    const iconNeighbour = dialog.getByTestId('icon-neighbour');
    const iconGlyph = dialog.getByTestId('icon-glyph');
    const multiBtn = dialog.getByTestId('multi-button');
    const multiNeighbour = dialog.getByTestId('multi-neighbour');
    const multiLeft = dialog.getByTestId('multi-child-left');
    const multiRight = dialog.getByTestId('multi-child-right');
    const absBtn = dialog.getByTestId('abs-button');

    const idle = {
      textBtn: (await textBtn.boundingBox())!,
      textNode: await textBoxOf(textBtn),
      textNeighbour: (await textNeighbour.boundingBox())!,
      iconBtn: (await iconBtn.boundingBox())!,
      iconNeighbour: (await iconNeighbour.boundingBox())!,
      iconGlyph: (await iconGlyph.boundingBox())!,
      multiBtn: (await multiBtn.boundingBox())!,
      multiNeighbour: (await multiNeighbour.boundingBox())!,
      multiLeft: (await multiLeft.boundingBox())!,
      multiRight: (await multiRight.boundingBox())!,
      multiRightText: await textBoxOf(multiRight),
      absBtn: (await absBtn.boundingBox())!,
      absText: await textBoxOf(absBtn),
    };

    const iconGlyphBefore = await iconGlyph.elementHandle();
    const multiLeftBefore = await multiLeft.elementHandle();
    const multiRightBefore = await multiRight.elementHandle();

    await evidence(page, testInfo, 'button-loading-idle');
    await toggle.click();
    await expect(textBtn).toHaveAttribute('aria-busy', 'true');
    await expect(iconBtn).toHaveAttribute('aria-busy', 'true');
    await expect(multiBtn).toHaveAttribute('aria-busy', 'true');
    await expect(absBtn).toHaveAttribute('aria-busy', 'true');
    await evidence(page, testInfo, 'button-loading-active');

    await expect(dialog.getByRole('button', { name: '직접 부여' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: '새로고침' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: /승인 처리/ })).toBeVisible();
    await expect(dialog.getByRole('button', { name: '고정 위치' })).toBeVisible();

    const loading = {
      textBtn: (await textBtn.boundingBox())!,
      textNode: await textBoxOf(textBtn),
      textNeighbour: (await textNeighbour.boundingBox())!,
      iconBtn: (await iconBtn.boundingBox())!,
      iconNeighbour: (await iconNeighbour.boundingBox())!,
      iconGlyph: (await iconGlyph.boundingBox())!,
      multiBtn: (await multiBtn.boundingBox())!,
      multiNeighbour: (await multiNeighbour.boundingBox())!,
      multiLeft: (await multiLeft.boundingBox())!,
      multiRight: (await multiRight.boundingBox())!,
      multiRightText: await textBoxOf(multiRight),
      absBtn: (await absBtn.boundingBox())!,
      absText: await textBoxOf(absBtn),
    };

    expectSameBox(idle.textBtn, loading.textBtn, 'text button');
    expectSameBox(idle.textNode, loading.textNode, 'text button text node');
    expectSameBox(idle.textNeighbour, loading.textNeighbour, 'text neighbour');
    expectSameBox(idle.iconBtn, loading.iconBtn, 'icon button');
    expectSameBox(idle.iconNeighbour, loading.iconNeighbour, 'icon neighbour');
    expectSameBox(idle.iconGlyph, loading.iconGlyph, 'icon glyph');
    expectSameBox(idle.multiBtn, loading.multiBtn, 'multi-child button');
    expectSameBox(idle.multiNeighbour, loading.multiNeighbour, 'multi-child neighbour');
    expectSameBox(idle.multiLeft, loading.multiLeft, 'multi-child left');
    expectSameBox(idle.multiRight, loading.multiRight, 'multi-child right');
    expectSameBox(idle.multiRightText, loading.multiRightText, 'multi-child right text');
    expectSameBox(idle.absBtn, loading.absBtn, 'absolute button');
    expectSameBox(idle.absText, loading.absText, 'absolute button text');

    expect(await iconGlyph.evaluate((el, before) => el === before, iconGlyphBefore), 'icon glyph DOM identity').toBe(true);
    expect(await multiLeft.evaluate((el, before) => el === before, multiLeftBefore), 'multi left DOM identity').toBe(true);
    expect(await multiRight.evaluate((el, before) => el === before, multiRightBefore), 'multi right DOM identity').toBe(true);
    expect(await absBtn.evaluate(el => getComputedStyle(el).position)).toBe('absolute');

    // Verify bare text is hidden via transparent fill, element children via opacity: 0, while spinner stays visible in currentColor.
    expect(await textBtn.evaluate(el => getComputedStyle(el).webkitTextFillColor)).toBe('rgba(0, 0, 0, 0)');
    expect(await iconGlyph.evaluate(el => getComputedStyle(el).opacity)).toBe('0');
    expect(await multiLeft.evaluate(el => getComputedStyle(el).opacity)).toBe('0');
    const spinnerStyle = await textBtn.locator('svg.animate-spin').evaluate(el => {
      const s = getComputedStyle(el);
      return { opacity: s.opacity, stroke: s.stroke, buttonColor: getComputedStyle(el.parentElement!).color };
    });
    expect(spinnerStyle.opacity).toBe('1');
    expect(spinnerStyle.stroke).toBe(spinnerStyle.buttonColor);

    await expectCenteredSpinner(textBtn, loading.textBtn, 'text button');
    await expectCenteredSpinner(iconBtn, loading.iconBtn, 'icon button');
    await expectCenteredSpinner(absBtn, loading.absBtn, 'absolute button');
  });

  test('custom gap (gap-6) keeps button, neighbour, child, and text positions while loading', async ({ page }) => {
    const dialog = await openButtonLoadingFixture(page);
    const toggle = dialog.getByRole('button', { name: '로딩 전환', exact: true });
    const btn = dialog.getByTestId('gap-button');
    const neighbour = dialog.getByTestId('gap-neighbour');
    const left = dialog.getByTestId('gap-child-left');
    const right = dialog.getByTestId('gap-child-right');

    const idle = {
      btn: (await btn.boundingBox())!,
      neighbour: (await neighbour.boundingBox())!,
      left: (await left.boundingBox())!,
      right: (await right.boundingBox())!,
      rightText: await textBoxOf(right),
    };

    await toggle.click();
    await expect(btn).toHaveAttribute('aria-busy', 'true');

    const loading = {
      btn: (await btn.boundingBox())!,
      neighbour: (await neighbour.boundingBox())!,
      left: (await left.boundingBox())!,
      right: (await right.boundingBox())!,
      rightText: await textBoxOf(right),
    };

    expectSameBox(idle.btn, loading.btn, 'gap-6 button');
    expectSameBox(idle.neighbour, loading.neighbour, 'gap-6 neighbour');
    expectSameBox(idle.left, loading.left, 'gap-6 left child');
    expectSameBox(idle.right, loading.right, 'gap-6 right child');
    expectSameBox(idle.rightText, loading.rightText, 'gap-6 right text');
    await expectCenteredSpinner(btn, loading.btn, 'gap-6 button');
  });

  test('flex-col with wrapText and self-start keeps button, neighbour, child, and text positions while loading', async ({ page }) => {
    const dialog = await openButtonLoadingFixture(page);
    const toggle = dialog.getByRole('button', { name: '로딩 전환', exact: true });
    const btn = dialog.getByTestId('col-button');
    const neighbour = dialog.getByTestId('col-neighbour');
    const top = dialog.getByTestId('col-child-top');
    const bottom = dialog.getByTestId('col-child-bottom');

    const idle = {
      btn: (await btn.boundingBox())!,
      neighbour: (await neighbour.boundingBox())!,
      top: (await top.boundingBox())!,
      topText: await textBoxOf(top),
      bottom: (await bottom.boundingBox())!,
      bottomText: await textBoxOf(bottom),
    };

    await toggle.click();
    await expect(btn).toHaveAttribute('aria-busy', 'true');

    const loading = {
      btn: (await btn.boundingBox())!,
      neighbour: (await neighbour.boundingBox())!,
      top: (await top.boundingBox())!,
      topText: await textBoxOf(top),
      bottom: (await bottom.boundingBox())!,
      bottomText: await textBoxOf(bottom),
    };

    expectSameBox(idle.btn, loading.btn, 'flex-col button');
    expectSameBox(idle.neighbour, loading.neighbour, 'flex-col neighbour');
    expectSameBox(idle.top, loading.top, 'flex-col top child');
    expectSameBox(idle.topText, loading.topText, 'flex-col top text');
    expectSameBox(idle.bottom, loading.bottom, 'flex-col bottom child');
    expectSameBox(idle.bottomText, loading.bottomText, 'flex-col bottom text');
    await expectCenteredSpinner(btn, loading.btn, 'flex-col button');
  });

  test('grid (grid-cols-2) keeps button, neighbour, child, and text positions while loading', async ({ page }) => {
    const dialog = await openButtonLoadingFixture(page);
    const toggle = dialog.getByRole('button', { name: '로딩 전환', exact: true });
    const btn = dialog.getByTestId('grid-button');
    const neighbour = dialog.getByTestId('grid-neighbour');
    const cellA = dialog.getByTestId('grid-child-a');
    const cellB = dialog.getByTestId('grid-child-b');

    const idle = {
      btn: (await btn.boundingBox())!,
      neighbour: (await neighbour.boundingBox())!,
      cellA: (await cellA.boundingBox())!,
      cellAText: await textBoxOf(cellA),
      cellB: (await cellB.boundingBox())!,
      cellBText: await textBoxOf(cellB),
    };

    await toggle.click();
    await expect(btn).toHaveAttribute('aria-busy', 'true');

    const loading = {
      btn: (await btn.boundingBox())!,
      neighbour: (await neighbour.boundingBox())!,
      cellA: (await cellA.boundingBox())!,
      cellAText: await textBoxOf(cellA),
      cellB: (await cellB.boundingBox())!,
      cellBText: await textBoxOf(cellB),
    };

    expectSameBox(idle.btn, loading.btn, 'grid button');
    expectSameBox(idle.neighbour, loading.neighbour, 'grid neighbour');
    expectSameBox(idle.cellA, loading.cellA, 'grid cell A');
    expectSameBox(idle.cellAText, loading.cellAText, 'grid cell A text');
    expectSameBox(idle.cellB, loading.cellB, 'grid cell B');
    expectSameBox(idle.cellBText, loading.cellBText, 'grid cell B text');
    await expectCenteredSpinner(btn, loading.btn, 'grid button');
  });

  test('direct-child width rule keeps button, child, and spinner geometry while loading', async ({ page }) => {
    const dialog = await openButtonLoadingFixture(page);
    const toggle = dialog.getByRole('button', { name: '로딩 전환', exact: true });
    const btn = dialog.getByTestId('direct-button');
    const neighbour = dialog.getByTestId('direct-neighbour');
    const childA = dialog.getByTestId('direct-child-a');
    const childB = dialog.getByTestId('direct-child-b');

    const idle = {
      btn: (await btn.boundingBox())!,
      neighbour: (await neighbour.boundingBox())!,
      childA: (await childA.boundingBox())!,
      childB: (await childB.boundingBox())!,
    };

    await toggle.click();
    await expect(btn).toHaveAttribute('aria-busy', 'true');

    const loading = {
      btn: (await btn.boundingBox())!,
      neighbour: (await neighbour.boundingBox())!,
      childA: (await childA.boundingBox())!,
      childB: (await childB.boundingBox())!,
    };

    expectSameBox(idle.btn, loading.btn, 'direct-child button');
    expectSameBox(idle.neighbour, loading.neighbour, 'direct-child neighbour');
    expectSameBox(idle.childA, loading.childA, 'direct-child A');
    expectSameBox(idle.childB, loading.childB, 'direct-child B');
    await expectCenteredSpinner(btn, loading.btn, 'direct-child button');
  });

  test('FacetedSetDialog Apply and Cancel buttons stay in place while recomputing in direct mode', async ({ page }, testInfo) => {
    await signInAs(page, 'engineer');
    await page.goto('/mars/productivity-overview?v=1&scopeId=MEM');
    const bar = contextBar(page);
    await expandQueryBar(page, bar);
    await page.getByRole('dialog', { name: '전역 Context', exact: true }).getByRole('button', { name: /^대상 / }).click();

    const dialog = page.getByRole('dialog', { name: '대상', exact: true });
    const applyBtn = dialog.getByRole('button', { name: /^조건 적용 ·/ });
    const cancelBtn = dialog.getByRole('button', { name: '취소', exact: true }).last();
    await expect(applyBtn).toBeEnabled();
    await page.evaluate(async () => { await document.fonts.ready; });
    await waitForDialogAnimations(dialog);

    const process = dialog.getByRole('button', { name: /^공정 / });
    if (await process.getAttribute('aria-expanded') !== 'true') await process.click();
    const processAll = dialog.getByRole('group', { name: '공정' }).getByRole('checkbox', { name: '전체', exact: true });
    await expect(processAll).toBeVisible();

    const idleApply = (await applyBtn.boundingBox())!;
    const idleCancel = (await cancelBtn.boundingBox())!;

    // Install the observer before clicking so it cannot miss the 120ms busy interval.
    const busyObserver = await dialog.evaluateHandle((dialogEl, timeoutMs) => {
      const buttons = [...dialogEl.querySelectorAll('button')];
      const applyEl = buttons.find(b => b.textContent?.includes('조건 적용'));
      const cancelEl = [...buttons].reverse().find(b => b.textContent?.trim() === '취소');
      if (!applyEl || !cancelEl) {
        throw new Error('Apply/Cancel buttons not found');
      }
      const read = (el: Element): Box => {
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      };
      let captured: { apply: Box; cancel: Box } | null = null;
      let onCapture: ((boxes: { apply: Box; cancel: Box }) => void) | null = null;
      const observer = new MutationObserver(() => {
        if (applyEl.getAttribute('aria-busy') === 'true') {
          observer.disconnect();
          captured = { apply: read(applyEl), cancel: read(cancelEl) };
          onCapture?.(captured);
        }
      });
      observer.observe(applyEl, { attributes: true, attributeFilter: ['aria-busy'] });
      return {
        wait: () => {
          if (captured) return Promise.resolve(captured);
          return new Promise<{ apply: Box; cancel: Box }>((resolve, reject) => {
            const timer = setTimeout(() => {
              observer.disconnect();
              onCapture = null;
              reject(new Error('Timed out waiting for aria-busy'));
            }, timeoutMs);
            onCapture = boxes => {
              clearTimeout(timer);
              onCapture = null;
              resolve(boxes);
            };
          });
        },
        disconnect: () => {
          observer.disconnect();
          onCapture = null;
        },
      };
    }, BUSY_OBSERVE_TIMEOUT_MS);

    let busy: { apply: Box; cancel: Box };
    let clockInstalled = false;
    try {
      await page.clock.install();
      clockInstalled = true;
      const pageTime = await page.evaluate(() => Date.now());
      await page.clock.pauseAt(new Date(pageTime + BUSY_CLOCK_PAUSE_OFFSET_MS));
      await processAll.click();
      busy = await busyObserver.evaluate(obs => obs.wait());
      await evidence(page, testInfo, 'faceted-set-recompute-busy');
    } finally {
      if (clockInstalled && !page.isClosed()) await page.clock.resume();
      if (!page.isClosed()) {
        await busyObserver.evaluate(obs => obs.disconnect());
      }
      await busyObserver.dispose();
    }
    expectSameBox(idleApply, busy.apply, 'FacetedSetDialog Apply while recomputing');
    expectSameBox(idleCancel, busy.cancel, 'FacetedSetDialog Cancel while recomputing');

    await expect(dialog.getByRole('button', { name: /^조건 적용 ·/ })).toBeVisible();
    await evidence(page, testInfo, 'faceted-set-recompute-settled');
  });
});
