import { type Locator, type Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { signInAs } from './support';

const GAP_TOLERANCE_PX = 1;

interface GapMeasurement {
  searchLeft: number;
  searchRight: number;
  rowLeft: number;
  rowRight: number;
  hasOverflow: boolean;
  scrollbarWidth: string;
}

async function measureGaps(popup: Locator, search: Locator, listbox: Locator, row: Locator): Promise<GapMeasurement> {
  return popup.evaluate((popupEl, { searchEl, listboxEl, rowEl }) => {
    const p = popupEl.getBoundingClientRect();
    const s = searchEl.getBoundingClientRect();
    const r = rowEl.getBoundingClientRect();
    return {
      searchLeft: s.left - p.left,
      searchRight: p.right - s.right,
      rowLeft: r.left - p.left,
      rowRight: p.right - r.right,
      hasOverflow: listboxEl.scrollHeight > listboxEl.clientHeight,
      scrollbarWidth: getComputedStyle(listboxEl).scrollbarWidth,
    };
  }, {
    searchEl: (await search.elementHandle())!,
    listboxEl: (await listbox.elementHandle())!,
    rowEl: (await row.elementHandle())!,
  });
}

function assertEqualGaps(m: GapMeasurement, expectOverflow: boolean) {
  expect(m.hasOverflow).toBe(expectOverflow);
  expect(m.scrollbarWidth).toBe('thin');
  expect(Math.abs(m.searchLeft - m.searchRight)).toBeLessThanOrEqual(GAP_TOLERANCE_PX);
  expect(Math.abs(m.rowLeft - m.rowRight)).toBeLessThanOrEqual(GAP_TOLERANCE_PX);
  expect(Math.abs(m.searchLeft - m.rowLeft)).toBeLessThanOrEqual(GAP_TOLERANCE_PX);
  expect(Math.abs(m.searchRight - m.rowRight)).toBeLessThanOrEqual(GAP_TOLERANCE_PX);
}

async function seedCatalogEntries(page: Page, count: number) {
  await page.getByRole('button', { name: '가져오기' }).click();
  const rows = Array.from({ length: count }, (_, i) => {
    const n = String(i + 1).padStart(2, '0');
    return `Maker ${n}\tProcess ${n}\tSeed Model ${n}`;
  });
  const tsv = ['설비사명\t공정명\t모델명', ...rows].join('\n');
  const maker = page.getByRole('table', { name: '붙여넣을 목록' }).getByRole('textbox', { name: '1 · 설비사명' });
  await maker.focus();
  await maker.evaluate((input, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, tsv);
  await page.getByRole('button', { name: '검사', exact: true }).click();
  await expect(page.getByRole('heading', { name: '4. 적용 결과' })).toBeVisible();
  await page.getByRole('button', { name: '적용', exact: true }).click();
  await expect(page.getByText('적용했습니다')).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: '카탈로그로 돌아가기', exact: true }).click();
}

test.describe('팝업 검색 칸·목록 행 좌우 여백 및 단일 포커스 링 (#4131)', () => {
  test('팔레트·단일·다중 팝업은 스크롤바 유무와 관계없이 좌우 여백이 같고 검색 입력만 포커스 링을 가진다', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInAs(page, 'admin');
    await page.goto('/log/knowledge/catalog?tab=model');
    await expect(page.getByRole('heading', { name: '카탈로그 관리', level: 1 })).toBeVisible();

    // 1. Command Palette: long list (with scrollbar) and short list (without scrollbar).
    await page.keyboard.press('ControlOrMeta+k');
    const palette = page.getByRole('dialog');
    const paletteSearch = palette.getByRole('combobox', { name: '메뉴 검색' });
    const paletteListbox = palette.getByRole('listbox');
    await expect(paletteSearch).toBeFocused();
    const paletteActiveBg = await paletteListbox.getByRole('option').first().evaluate(el => getComputedStyle(el).backgroundColor);

    const paletteLong = await measureGaps(palette, paletteSearch, paletteListbox, paletteListbox.getByRole('option').first());
    assertEqualGaps(paletteLong, true);

    await paletteSearch.fill('카탈로그 관리');
    const paletteShort = await measureGaps(palette, paletteSearch, paletteListbox, paletteListbox.getByRole('option').first());
    assertEqualGaps(paletteShort, false);
    await page.keyboard.press('Escape');
    await expect(palette).toHaveCount(0);

    // 2. Short lists (no scrollbar) in Combobox and MultiCombobox.
    await page.getByRole('button', { name: '모델 등록', exact: true }).click();
    const drawer = page.getByRole('dialog', { name: '모델 등록' });
    await expect(drawer).toBeVisible();

    await drawer.getByRole('combobox', { name: /^설비사/ }).click();
    const vendorSearch = page.getByPlaceholder('설비사 검색');
    const vendorPopup = vendorSearch.locator('xpath=../..');
    const vendorListbox = vendorPopup.getByRole('listbox');
    await expect(vendorSearch).toBeFocused();
    const vendorShort = await measureGaps(vendorPopup, vendorSearch, vendorListbox, vendorListbox.getByRole('option').first());
    assertEqualGaps(vendorShort, false);

    // ArrowDown highlights the row by background only (no second navy ring).
    await page.keyboard.press('ArrowDown');
    await expect(vendorSearch).toBeFocused();
    const vendorActiveStyle = await vendorListbox.getByRole('option').first().evaluate(el => ({
      boxShadow: getComputedStyle(el).boxShadow,
      backgroundColor: getComputedStyle(el).backgroundColor,
    }));
    expect(vendorActiveStyle.boxShadow).toBe('none');
    expect(vendorActiveStyle.backgroundColor).toBe(paletteActiveBg);
    await page.keyboard.press('Escape');

    await drawer.getByRole('button', { name: /^공정/ }).click();
    const processSearch = page.getByPlaceholder('공정 검색');
    const processPopup = processSearch.locator('xpath=../..');
    const processListbox = processPopup.getByRole('listbox');
    await expect(processSearch).toBeFocused();
    const processShort = await measureGaps(processPopup, processSearch, processListbox, processListbox.getByRole('option').first());
    assertEqualGaps(processShort, false);

    await page.keyboard.press('ArrowDown');
    await expect(processSearch).toBeFocused();
    const processActiveStyle = await processListbox.getByRole('option').first().evaluate(el => ({
      boxShadow: getComputedStyle(el).boxShadow,
      backgroundColor: getComputedStyle(el).backgroundColor,
    }));
    expect(processActiveStyle.boxShadow).toBe('none');
    expect(processActiveStyle.backgroundColor).toBe(paletteActiveBg);
    await page.keyboard.press('Escape');
    await drawer.getByRole('button', { name: '취소', exact: true }).click();

    // 3. Long lists (with scrollbar) in Combobox and MultiCombobox.
    await seedCatalogEntries(page, 15);
    await page.getByRole('button', { name: '모델 등록', exact: true }).click();
    await expect(drawer).toBeVisible();

    await drawer.getByRole('combobox', { name: /^설비사/ }).click();
    await expect(vendorSearch).toBeFocused();
    const vendorLong = await measureGaps(vendorPopup, vendorSearch, vendorListbox, vendorListbox.getByRole('option').first());
    assertEqualGaps(vendorLong, true);
    await page.keyboard.press('Escape');

    await drawer.getByRole('button', { name: /^공정/ }).click();
    await expect(processSearch).toBeFocused();
    const processLong = await measureGaps(processPopup, processSearch, processListbox, processListbox.getByRole('option').first());
    assertEqualGaps(processLong, true);
    await page.keyboard.press('Escape');
  });
});
