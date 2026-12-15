import type { Locator } from '@playwright/test';
import { expect, test } from '../tests/origin-guard';
import { evidence, waitForFiniteAnimations } from '../tests/support';

const STORY = '/iframe.html?id=상태-모음-search-popup--shared-states&viewMode=story';
const SELECTED_NAMES = ['SYN-A · 식각', 'SYN-C · 세정', 'SYN-D · 검사'] as const;
const FIRST_ROW_HEIGHT = 50;
const NARROW_WIDTH = 320;
const WIDE_WIDTH = 480;

async function bounds(locator: Locator) {
  return locator.evaluate(element => {
    const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
    return { left, right, top, bottom, width, height, centerY: (top + bottom) / 2 };
  });
}

const selectedCard = (page: import('@playwright/test').Page) => page.locator('[data-state-card="closed-selected"]');

function picker(card: Locator) {
  const sample = card.locator('[data-state-sample]');
  return {
    opener: sample.getByRole('button', { name: '대상 선택', exact: true }),
    clear: sample.getByRole('button', { name: '초기화', exact: true }),
    summary: sample.getByRole('button', { name: '선택 3건', exact: true }),
    chips: sample.getByRole('button', { name: / 선택 해제$/ }),
    remove: (name: string) => sample.getByRole('button', { name: `${name} 선택 해제`, exact: true }),
    placeholder: sample.getByText('항목 선택…', { exact: true }),
  };
}

test.beforeEach(async ({ page }) => {
  await page.goto(STORY);
  const card = selectedCard(page);
  await card.getByRole('button', { name: '예시 열기' }).click();
  await expect(picker(card).opener).toHaveAttribute('aria-expanded', 'false');
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
});

for (const width of [NARROW_WIDTH, WIDE_WIDTH]) {
  test(`selected MultiCombobox keeps its controls on one row at ${width}px`, async ({ page }, testInfo) => {
    const card = selectedCard(page);
    const { opener, clear, summary, chips, remove, placeholder } = picker(card);
    const control = opener.locator('..');
    if (width === WIDE_WIDTH) {
      await card.locator('[data-sample-reach]').evaluate((fixture: HTMLElement, size) => {
        fixture.style.width = `${size}px`;
      }, width);
    }
    await expect(chips).toHaveCount(2);
    await expect(summary).toHaveText('+1');
    const actions = [remove(SELECTED_NAMES[0]), remove(SELECTED_NAMES[1]), summary, opener, clear];
    for (const action of actions) {
      await action.click({ trial: true });
    }

    await test.step('the placeholder is absent from the selected control', async () => {
      await expect.soft(placeholder).toHaveCount(0);
    });
    await test.step('chips, count, opener and clear fit the same row', async () => {
      const frame = await bounds(control);
      const firstChip = await bounds(actions[0]);
      expect.soft(frame.width, 'control width').toBe(width);
      expect.soft(frame.height, 'single-row control height').toBe(FIRST_ROW_HEIGHT);
      for (const action of actions) {
        const label = await action.getAttribute('aria-label');
        const box = await bounds(action);
        expect.soft(box.centerY, `${label} shares the first row`).toBeCloseTo(firstChip.centerY, 1);
        expect.soft(box.left, `${label} left edge`).toBeGreaterThan(frame.left);
        expect.soft(box.right, `${label} right edge`).toBeLessThan(frame.right);
        expect.soft(box.top, `${label} top edge`).toBeGreaterThan(frame.top);
        expect.soft(box.bottom, `${label} bottom edge`).toBeLessThan(frame.bottom);
      }
    });
    if (width === NARROW_WIDTH) {
      await card.evaluate(element => element.scrollIntoView({ block: 'center' }));
      await waitForFiniteAnimations(card);
      await evidence(page, testInfo, 'multi-combobox-narrow-selected');
    }
  });
}

test('the count opens all selected items and Escape returns focus to the opener', async ({ page }) => {
  const { opener, summary, chips } = picker(selectedCard(page));
  await summary.click();
  const dialog = page.getByRole('dialog', { name: '대상 선택', exact: true });
  const selected = dialog.getByRole('region', { name: '선택 3건', exact: true });
  await expect(selected).toBeFocused();
  for (const name of SELECTED_NAMES) {
    await expect(selected.getByText(name, { exact: true })).toBeVisible();
  }

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
  await expect(summary).toHaveText('+1');
  await expect(chips).toHaveCount(2);
});

test('clear restores the placeholder and returns focus to the opener', async ({ page }) => {
  const { opener, clear, summary, chips, placeholder } = picker(selectedCard(page));
  await clear.click();
  await expect(placeholder).toBeVisible();
  await expect(opener).toBeFocused();
  await expect(chips).toHaveCount(0);
  await expect(summary).toHaveCount(0);
});

test('removing the final chip restores the placeholder', async ({ page }) => {
  const { opener, remove, chips, placeholder } = picker(selectedCard(page));
  for (const name of SELECTED_NAMES) {
    await remove(name).click();
  }
  await expect(placeholder).toBeVisible();
  await expect(opener).toBeFocused();
  await expect(chips).toHaveCount(0);
});
