import { type Locator, type Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { evidence, signInAs } from './support';

const POPUP_GAP_PX = 16;
const INSET_RING_SHADOW = '0px 0px 0px 2px inset';

interface GapMeasurement {
  searchLeft: number;
  searchRight: number;
  rowLeft: number;
  rowRight: number;
  hasOverflow: boolean;
  scrollbarGutter: number;
  scrollbarWidth: string;
}

async function measureGaps(popup: Locator, search: Locator, listbox: Locator, row: Locator): Promise<GapMeasurement> {
  return popup.evaluate(async (popupEl, { searchEl, listboxEl, rowEl }) => {
    await Promise.allSettled(popupEl.getAnimations().map(animation => animation.finished));
    const p = popupEl.getBoundingClientRect();
    const s = searchEl.getBoundingClientRect();
    const r = rowEl.getBoundingClientRect();
    return {
      searchLeft: s.left - p.left,
      searchRight: p.right - s.right,
      rowLeft: r.left - p.left,
      rowRight: p.right - r.right,
      hasOverflow: listboxEl.scrollHeight > listboxEl.clientHeight,
      scrollbarGutter: (listboxEl as HTMLElement).offsetWidth - listboxEl.clientWidth,
      scrollbarWidth: getComputedStyle(listboxEl).scrollbarWidth,
    };
  }, {
    searchEl: (await search.elementHandle())!,
    listboxEl: (await listbox.elementHandle())!,
    rowEl: (await row.elementHandle())!,
  });
}

function assertGaps(m: GapMeasurement, expectOverflow: boolean, mode: 'classic' | 'overlay') {
  expect(m.hasOverflow).toBe(expectOverflow);
  expect(m.scrollbarWidth).toBe('thin');
  if (mode === 'classic' && expectOverflow) expect(m.scrollbarGutter).toBeGreaterThan(0);
  if (mode === 'overlay') expect(m.scrollbarGutter).toBe(0);
  expect(m.searchLeft).toBe(POPUP_GAP_PX);
  expect(m.searchRight).toBe(POPUP_GAP_PX);
  expect(m.rowLeft).toBe(POPUP_GAP_PX);
  expect(m.rowRight).toBe(POPUP_GAP_PX);
}

async function assertSearchRing(search: Locator) {
  await expect(search).toBeFocused();
  await expect.poll(async () => {
    const shadow = await search.evaluate(el => getComputedStyle(el).boxShadow);
    return shadow.match(/(?:-?[\d.]+px ){3}-?[\d.]+px(?: inset)?/g)
      ?.filter(layer => layer !== '0px 0px 0px 0px');
  }).toEqual([INSET_RING_SHADOW]);
}

async function assertActiveRowCue(row: Locator) {
  const style = await row.evaluate(el => {
    const { backgroundColor, boxShadow, outlineStyle } = getComputedStyle(el);
    return { backgroundColor, boxShadow, outlineStyle };
  });
  expect(style.boxShadow).toBe('none');
  expect(style.outlineStyle).toBe('none');
  return style.backgroundColor;
}

async function activeOption(page: Page, search: Locator, listbox: Locator) {
  await expect(search).toHaveAttribute('aria-activedescendant', /.+/);
  const id = await search.getAttribute('aria-activedescendant');
  return listbox.getByRole('option').and(page.locator(`[id="${id}"]`));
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

test.use({
  reducedMotion: 'reduce',
  launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] },
});

(['classic', 'overlay'] as const).forEach(mode => test.describe(mode, () => {
  // Chromium's mobile scrollbar emulation overlays the thumb at the runner's desktop viewport.
  test.use({ isMobile: mode === 'overlay' });

  test(`팔레트·단일·다중 팝업의 16px 여백과 검색 입력 포커스 링 (#4131, ${mode})`, async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    await page.goto('/log/knowledge/catalog?tab=model');
    await expect(page.getByRole('heading', { name: '카탈로그 관리', level: 1 })).toBeVisible();

    // 1. Command Palette: long list (with scrollbar) and short list (without scrollbar).
    await page.keyboard.press('ControlOrMeta+k');
    const palette = page.getByRole('dialog');
    const paletteSearch = palette.getByRole('combobox', { name: '메뉴 검색' });
    const paletteListbox = palette.getByRole('listbox');
    await assertSearchRing(paletteSearch);
    const paletteActiveBg = await assertActiveRowCue(paletteListbox.getByRole('option', { selected: true }));

    const paletteLong = await measureGaps(palette, paletteSearch, paletteListbox, paletteListbox.getByRole('option').first());
    assertGaps(paletteLong, true, mode);
    await evidence(page, testInfo, 'palette-overflow');

    await paletteSearch.fill('카탈로그 관리');
    const paletteShort = await measureGaps(palette, paletteSearch, paletteListbox, paletteListbox.getByRole('option').first());
    assertGaps(paletteShort, false, mode);
    await evidence(page, testInfo, 'palette-no-overflow');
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
    await assertSearchRing(vendorSearch);
    const vendorShort = await measureGaps(vendorPopup, vendorSearch, vendorListbox, vendorListbox.getByRole('option').first());
    assertGaps(vendorShort, false, mode);

    // ArrowDown highlights the row by background only (no second navy ring).
    await page.keyboard.press('ArrowDown');
    await expect(vendorSearch).toBeFocused();
    const vendorActive = await activeOption(page, vendorSearch, vendorListbox);
    await expect(vendorActive).toHaveCSS('background-color', paletteActiveBg);
    await assertActiveRowCue(vendorActive);
    await evidence(page, testInfo, 'combobox-no-overflow');
    await page.keyboard.press('Escape');

    await drawer.getByRole('button', { name: /^공정/ }).click();
    const processSearch = page.getByPlaceholder('공정 검색');
    const processPopup = processSearch.locator('xpath=../..');
    const processListbox = processPopup.getByRole('listbox');
    await assertSearchRing(processSearch);
    const processShort = await measureGaps(processPopup, processSearch, processListbox, processListbox.getByRole('option').first());
    assertGaps(processShort, false, mode);

    await page.keyboard.press('ArrowDown');
    await expect(processSearch).toBeFocused();
    const processActive = await activeOption(page, processSearch, processListbox);
    await expect(processActive).toHaveCSS('background-color', paletteActiveBg);
    await assertActiveRowCue(processActive);
    await evidence(page, testInfo, 'multi-combobox-no-overflow');
    await page.keyboard.press('Escape');
    await drawer.getByRole('button', { name: '취소', exact: true }).click();

    // 3. Long lists (with scrollbar) in Combobox and MultiCombobox.
    await seedCatalogEntries(page, 15);
    await page.getByRole('button', { name: '모델 등록', exact: true }).click();
    await expect(drawer).toBeVisible();

    await drawer.getByRole('combobox', { name: /^설비사/ }).click();
    await expect(vendorSearch).toBeFocused();
    const vendorLong = await measureGaps(vendorPopup, vendorSearch, vendorListbox, vendorListbox.getByRole('option').first());
    assertGaps(vendorLong, true, mode);
    await evidence(page, testInfo, 'combobox-overflow');
    await page.keyboard.press('Escape');

    await drawer.getByRole('button', { name: /^공정/ }).click();
    await expect(processSearch).toBeFocused();
    const processLong = await measureGaps(processPopup, processSearch, processListbox, processListbox.getByRole('option').first());
    assertGaps(processLong, true, mode);
    await evidence(page, testInfo, 'multi-combobox-overflow');
    await page.keyboard.press('Escape');
  });
}));

test('강제 색상에서 팔레트 닫기 초점이 보이고 닫으면 초점이 돌아온다 (#4131)', async ({ page }, testInfo) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await signInAs(page, 'admin');
  await page.goto('/log/knowledge/catalog?tab=model');
  const opener = page.getByRole('button', { name: '모델 등록', exact: true });
  await opener.focus();
  await page.keyboard.press('ControlOrMeta+k');
  const palette = page.getByRole('dialog', { name: '이동' });
  await expect(palette.getByRole('combobox', { name: '메뉴 검색' })).toBeFocused();
  await page.keyboard.press('Tab');
  const close = palette.getByRole('button', { name: '닫기' });
  await expect(close).toBeFocused();
  const outline = await close.evaluate(el => {
    const reference = document.createElement('span');
    reference.style.outlineColor = 'Highlight';
    document.body.append(reference);
    const highlight = getComputedStyle(reference).outlineColor;
    reference.remove();
    const style = getComputedStyle(el);
    return { color: style.outlineColor, highlight, width: style.outlineWidth, offset: style.outlineOffset, style: style.outlineStyle };
  });
  expect(outline).toEqual({ color: outline.highlight, highlight: outline.highlight, width: '2px', offset: '-2px', style: 'solid' });
  await evidence(page, testInfo, 'palette-forced-colors-close');
  await page.keyboard.press('Enter');
  await expect(palette).toHaveCount(0);
  await expect(opener).toBeFocused();
});
