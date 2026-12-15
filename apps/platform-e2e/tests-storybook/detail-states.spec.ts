import type { Locator, Page, TestInfo } from '@playwright/test';
import { expect, test } from '../tests/origin-guard';
import { evidence, waitForFiniteAnimations } from '../tests/support';

const STORY = '/iframe.html?id=detail-states--all-states&viewMode=story';
const GEOMETRY_TOLERANCE = 1;
const TWO_COLUMN_REM = 60;
const BELOW_BREAKPOINT_PX = 1;
const PROPERTIES_TRACK_REM = 18;
const SCROLL = { main: 1000, properties: 600 };
const SMALL_SCROLL = 100;

async function openSample(page: Page, id: string) {
  const card = page.locator(`[data-state-card="${id}"]`);
  await card.getByRole('button', { name: '예시 열기' }).click();
  const sample = card.locator('[data-state-sample]');
  await expect(sample.locator('[data-detail-example]')).toBeVisible();
  return sample;
}

async function detailEvidence(page: Page, sample: Locator, testInfo: TestInfo, name: string) {
  await sample.evaluate(node => node.scrollIntoView({ block: 'center' }));
  // The expanded slot can settle its geometry before Chromium paints the footer.
  await page.evaluate(() => new Promise<void>(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
  await evidence(page, testInfo, name);
}

function region(sample: Locator, name: 'body' | 'properties' | 'activity') {
  return sample.locator(`[data-detail-regions]:not([hidden]) > [data-detail-region="${name}"]`);
}

function drawerMain(sample: Locator) {
  return sample.locator('[data-detail-main-scroll]');
}

function pageMain(sample: Locator) {
  return sample.locator('[data-detail-example-page-scroll]');
}

function geometry(locator: Locator) {
  return locator.evaluate(node => {
    const { x, y, width, height, right, bottom } = node.getBoundingClientRect();
    return { x, y, width, height, right, bottom };
  });
}

function cssRem(page: Page, rem: number) {
  return page.evaluate(value => value * parseFloat(getComputedStyle(document.documentElement).fontSize), rem);
}

function scrollTop(locator: Locator) {
  return locator.evaluate(node => node.scrollTop);
}

function scrollRoom(locator: Locator) {
  return locator.evaluate(node => node.scrollHeight - node.clientHeight);
}

async function scrollTo(locator: Locator, offset: number) {
  await locator.evaluate(async (node, top) => {
    node.scrollTop = top;
    // Wait for the scroll keeper's capture listener and the next layout.
    await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  }, offset);
}

function expectClose(actual: number, expected: number) {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(GEOMETRY_TOLERANCE);
}

async function expectRegionOrder(sample: Locator) {
  await expect(sample.locator('[data-detail-regions]:not([hidden]) > [data-detail-region]')).toHaveCount(3);
  const order = await sample.locator('[data-detail-region]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-detail-region')));
  expect(order).toEqual(['body', 'properties', 'activity']);
}

async function expectCompact(sample: Locator, main: Locator) {
  const properties = region(sample, 'properties');
  await expect(properties).toHaveCSS('position', 'static');
  await waitForFiniteAnimations(properties);
  // The entrance translates the entire drawer. Read the regions in one layout snapshot.
  const regions = region(sample, 'body').or(properties).or(region(sample, 'activity'));
  const [body, props, activity] = await regions.evaluateAll(nodes => nodes.map(node => {
    const { x, y, bottom } = node.getBoundingClientRect();
    return { x, y, bottom };
  }));
  expectClose(body.x, props.x);
  expectClose(body.x, activity.x);
  expect(props.y).toBeGreaterThanOrEqual(body.bottom - GEOMETRY_TOLERANCE);
  expect(activity.y).toBeGreaterThanOrEqual(props.bottom - GEOMETRY_TOLERANCE);
  const mainBefore = await scrollTop(main);
  expect(await scrollRoom(main)).toBeGreaterThan(mainBefore + SMALL_SCROLL);
  await scrollTo(properties, SMALL_SCROLL);
  expect(await scrollTop(properties)).toBe(0);
  await scrollTo(main, mainBefore + SMALL_SCROLL);
  expect(await scrollTop(main)).toBe(mainBefore + SMALL_SCROLL);
}

async function expectWide(page: Page, sample: Locator, main: Locator) {
  const properties = region(sample, 'properties');
  await expect(properties).toHaveCSS('position', 'sticky');
  await expect(properties).toHaveCSS('overflow-y', 'auto');
  expectClose((await geometry(properties)).width, await cssRem(page, PROPERTIES_TRACK_REM));
  expect((await geometry(properties)).x).toBeGreaterThan((await geometry(region(sample, 'body'))).x);
  expect(await scrollRoom(main)).toBeGreaterThan(SMALL_SCROLL);
  expect(await scrollRoom(properties)).toBeGreaterThan(SMALL_SCROLL);
  const mainBefore = await scrollTop(main);
  await scrollTo(properties, SMALL_SCROLL);
  expect(await scrollTop(properties)).toBe(SMALL_SCROLL);
  expect(await scrollTop(main)).toBe(mainBefore);
  await scrollTo(main, mainBefore + SMALL_SCROLL);
  expect(await scrollTop(main)).toBe(mainBefore + SMALL_SCROLL);
  expect(await scrollTop(properties)).toBe(SMALL_SCROLL);
}

async function sizeDetailContainer(sample: Locator, width: number) {
  const container = sample.locator('[class~="@container/detail-panel"]');
  const measured = await container.evaluate((node: HTMLElement, contentWidth) => {
    const style = getComputedStyle(node);
    const insets = [style.paddingLeft, style.paddingRight, style.borderLeftWidth, style.borderRightWidth]
      .reduce((total, value) => total + parseFloat(value), 0);
    const includedInsets = style.boxSizing === 'border-box' ? insets : 0;
    node.style.width = `${contentWidth + includedInsets}px`;
    // The container query uses layout width. An entering drawer translates its painted box.
    return { name: style.containerName, width: parseFloat(getComputedStyle(node).width) - includedInsets };
  }, width);
  expect(measured).toEqual({ name: 'detail-panel', width });
}

async function expectLayoutBoundary(page: Page, sample: Locator, main: Locator) {
  const breakpoint = await cssRem(page, TWO_COLUMN_REM);
  await test.step('one pixel below 60rem uses one scrollport', async () => {
    await sizeDetailContainer(sample, breakpoint - BELOW_BREAKPOINT_PX);
    await expectCompact(sample, main);
  });
  await test.step('exactly 60rem enables the sticky properties scrollport', async () => {
    await sizeDetailContainer(sample, breakpoint);
    await expectWide(page, sample, main);
  });
}

async function expectOmitted(sample: Locator) {
  await expect(region(sample, 'body')).toBeVisible();
  await expect(region(sample, 'properties')).toHaveCount(0);
  await expect(region(sample, 'activity')).toHaveCount(0);
  const [bodyBox, gridBox] = await Promise.all([
    geometry(region(sample, 'body')), geometry(sample.locator('[data-detail-regions]')),
  ]);
  expectClose(bodyBox.width, gridBox.width);
}

test('drawer expansion keeps the footer aligned with regions', async ({ page }, testInfo) => {
  await page.goto(STORY);
  const sample = await openSample(page, 'drawer-footer');
  const drawer = sample.getByRole('dialog', { name: '증착 설비' });
  const main = drawerMain(drawer);
  const bodyHeading = drawer.getByRole('heading', { name: '설비 정보' });
  const save = drawer.getByRole('button', { name: '저장' });
  const cancel = drawer.getByRole('button', { name: '취소' });
  const toggle = drawer.locator('[data-detail-expand-toggle]');
  await expect(drawer.getByText('EQ1042')).toBeVisible();
  await expect(drawer.getByRole('link', { name: '증착 설비' })).toHaveAttribute('href', '/equipment/EQ1042');
  for (const name of ['링크 복사', '점검 보기', '상세 닫기', '저장', '취소']) {
    await expect(drawer.getByRole('button', { name, exact: true })).toBeVisible();
  }
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(main.getByRole('button', { name: '저장' })).toHaveCount(0);
  const compactWidth = (await geometry(drawer)).width;
  const footerBeforeScroll = await geometry(save);
  await scrollTo(main, SMALL_SCROLL);
  expect(await scrollTop(main)).toBe(SMALL_SCROLL);
  expectClose((await geometry(save)).y, footerBeforeScroll.y);
  await detailEvidence(page, sample, testInfo, 'drawer-footer-compact');

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(toggle).toBeFocused();
  await expect.poll(async () => (await geometry(drawer)).width).toBeGreaterThan(await cssRem(page, TWO_COLUMN_REM));
  expect((await geometry(drawer)).width).toBeGreaterThan(compactWidth);
  await expect.poll(() => scrollTop(main)).toBe(SMALL_SCROLL);
  expectClose((await geometry(cancel)).x, (await geometry(bodyHeading)).x);
  const bodyInset = (await geometry(bodyHeading)).x - (await geometry(main)).x;
  const scrollClientWidth = await main.evaluate(node => node.clientWidth);
  // The footer spans the slot; the region grid can give space to a non-overlay scrollbar.
  expectClose((await geometry(save)).right, (await geometry(main)).right - bodyInset);
  expectClose((await geometry(region(drawer, 'properties'))).right, (await geometry(main)).x + scrollClientWidth);
  await detailEvidence(page, sample, testInfo, 'drawer-footer-expanded');

  await toggle.click();
  await expect.poll(async () => Math.abs((await geometry(drawer)).width - compactWidth)).toBeLessThan(GEOMETRY_TOLERANCE);
  await expect(toggle).toBeFocused();
  await expect.poll(() => scrollTop(main)).toBe(SMALL_SCROLL);
});

test('drawer regions change with their own width', async ({ page }, testInfo) => {
  await page.goto(STORY);
  const sample = await openSample(page, 'drawer-navigation-compact');
  const main = drawerMain(sample);
  const nav = sample.getByRole('navigation', { name: '섹션 이동' });
  const properties = region(sample, 'properties');
  await expectRegionOrder(sample);
  await expectCompact(sample, main);
  await expect(nav).toBeVisible();
  await nav.getByRole('button', { name: '속성' }).click();
  await expect.poll(async () => {
    const anchor = await geometry(properties.locator('[data-anchor="properties"]'));
    return Math.abs(anchor.y - (await geometry(main)).y);
  }).toBeLessThanOrEqual(GEOMETRY_TOLERANCE);
  await nav.getByRole('button', { name: /더보기/ }).click();
  await expect(page.getByRole('menuitem', { name: '대화' })).toBeVisible();

  const propertiesNode = await properties.elementHandle();
  // Invoke the existing toggle without an outside pointer event, so widening is what dismisses the popup.
  await sample.locator('[data-detail-expand-toggle]').evaluate((button: HTMLButtonElement) => button.click());
  await expect(nav).toBeHidden();
  await expect(page.getByRole('menuitem', { name: '대화' })).toHaveCount(0);
  await expectRegionOrder(sample);
  expect(await properties.evaluate((node, previous) => node === previous, propertiesNode)).toBe(true);
  await scrollTo(main, 0);
  await expectWide(page, sample, main);
  const [propertyBox, mainBox] = await Promise.all([geometry(properties), geometry(main)]);
  expectClose(propertyBox.y, mainBox.y);
  expectClose(propertyBox.height, mainBox.height);

  await test.step('drawer-navigation-wide', async () => {
    const wide = await openSample(page, 'drawer-navigation-wide');
    const navigation = wide.locator('[data-detail-navigation]');
    await expect(navigation.locator('nav[aria-label="섹션 이동"]')).toHaveCount(1);
    await expect(navigation).toHaveCSS('display', 'none');
    await expect(region(wide, 'properties')).toHaveCSS('position', 'sticky');
  });
  await test.step('drawer-regions-compact', async () => {
    const compact = await openSample(page, 'drawer-regions-compact');
    await expectRegionOrder(compact);
    await expectCompact(compact, drawerMain(compact));
    await detailEvidence(page, compact, testInfo, 'drawer-regions-compact');
  });
  await test.step('drawer-regions-wide', async () => {
    const wide = await openSample(page, 'drawer-regions-wide');
    const wideMain = drawerMain(wide);
    await expectRegionOrder(wide);
    await expectWide(page, wide, wideMain);
    await detailEvidence(page, wide, testInfo, 'drawer-regions-wide');
    await expectLayoutBoundary(page, wide, wideMain);
  });

  const omitted = await openSample(page, 'drawer-regions-omitted');
  await expectOmitted(omitted);
  await detailEvidence(page, omitted, testInfo, 'drawer-regions-omitted');
});

test('page regions constrain the sticky properties column', async ({ page }, testInfo) => {
  await page.goto(STORY);
  const compact = await openSample(page, 'page-regions-compact');
  await expectRegionOrder(compact);
  await expectCompact(compact, pageMain(compact));
  await detailEvidence(page, compact, testInfo, 'page-regions-compact');

  const wide = await openSample(page, 'page-regions-wide');
  const main = pageMain(wide);
  const header = wide.locator('[data-page-sticky-header]');
  const properties = region(wide, 'properties');
  await expectRegionOrder(wide);
  await expectWide(page, wide, main);
  await expect(header).toHaveCSS('position', 'sticky');
  await expect(wide.locator('[data-detail-main-scroll]')).toHaveCount(0);
  const [headerBox, propertyBox, viewportBox] = await Promise.all([
    geometry(header), geometry(properties), geometry(main),
  ]);
  expectClose(headerBox.y, viewportBox.y);
  expectClose(propertyBox.y, headerBox.bottom);
  const available = await main.evaluate(node => node.clientHeight) - headerBox.height;
  expectClose(propertyBox.height, Math.floor(available));
  expect(propertyBox.bottom).toBeLessThanOrEqual(viewportBox.bottom + GEOMETRY_TOLERANCE);
  await detailEvidence(page, wide, testInfo, 'page-regions-wide');
  await expectLayoutBoundary(page, wide, main);

  const omitted = await openSample(page, 'page-regions-omitted');
  await expectOmitted(omitted);
  await detailEvidence(page, omitted, testInfo, 'page-regions-omitted');
});

async function expectReading(page: Page, testInfo: TestInfo, surface: 'drawer' | 'page') {
  await page.goto(STORY);
  const sample = await openSample(page, `${surface}-reading-initial`);
  const main = surface === 'drawer' ? drawerMain(sample) : pageMain(sample);
  const properties = region(sample, 'properties');
  const standIn = sample.getByText('설비 정보 읽는 중', { exact: true });
  const held = sample.locator('[data-detail-regions][hidden][inert]');
  const reread = sample.getByRole('button', { name: '다시 읽기' });
  const settle = sample.getByRole('button', { name: '새 답 표시' });
  const draft = sample.getByRole('textbox', { name: '작성 중인 메모' });
  const draftNode = sample.locator('input[aria-label="작성 중인 메모"]');
  const popup = page.getByText('다음 점검에 포함', { exact: true });

  await expect(standIn).toBeVisible();
  await expect(held).toHaveCount(0);
  await expect(draftNode).toHaveCount(0);
  await detailEvidence(page, sample, testInfo, `${surface}-reading-initial`);

  await settle.click();
  await expect(properties).toHaveCSS('position', 'sticky');
  await draft.fill('다음 교대에 전달');
  const popupTrigger = sample.getByRole('button', { name: '검토 선택지' });
  await popupTrigger.click();
  await expect(popup).toBeVisible();
  await scrollTo(properties, SCROLL.properties);
  await scrollTo(main, SCROLL.main);
  expect(await scrollTop(main)).toBe(SCROLL.main);
  expect(await scrollTop(properties)).toBe(SCROLL.properties);
  await expect(popupTrigger).toHaveAttribute('aria-expanded', 'true');
  // No outside pointer or focus change should be responsible for closing the old answer's popup.
  await reread.evaluate((button: HTMLButtonElement) => button.click());
  await expect(standIn).toBeVisible();
  await expect(held.locator('input')).toHaveValue('다음 교대에 전달');
  await expect(held).toBeHidden();
  await expect(draft).toHaveCount(0);
  await expect(popup).toHaveCount(0);
  await expect.poll(() => scrollTop(main)).toBe(0);
  await detailEvidence(page, sample, testInfo, `${surface}-reading-held`);

  await settle.click();
  await expect(held).toHaveCount(0);
  await expect(draft).toHaveValue('다음 교대에 전달');
  await expect.poll(() => scrollTop(main)).toBe(SCROLL.main);
  await expect.poll(() => scrollTop(properties)).toBe(SCROLL.properties);
  await detailEvidence(page, sample, testInfo, `${surface}-reading-restored`);

  await reread.click();
  await sample.getByRole('button', { name: '짧은 답 표시' }).click();
  const [mainMaximum, propertiesMaximum] = await Promise.all([scrollRoom(main), scrollRoom(properties)]);
  expect(mainMaximum).toBeLessThan(SCROLL.main);
  expect(propertiesMaximum).toBeLessThan(SCROLL.properties);
  await expect.poll(() => scrollTop(main)).toBe(mainMaximum);
  await expect.poll(() => scrollTop(properties)).toBe(propertiesMaximum);

  await reread.click();
  await sample.getByRole('button', { name: '오류 표시' }).click();
  await expect(region(sample, 'body')).toContainText('설비 정보를 읽지 못했습니다');
  await expect(held).toHaveCount(0);
  await expect(draftNode).toHaveCount(0);
  await expect(properties).toHaveCount(0);
  await detailEvidence(page, sample, testInfo, `${surface}-reading-replaced`);
}

test('drawer reading hides and restores the last answer', async ({ page }, testInfo) => {
  await expectReading(page, testInfo, 'drawer');
});

test('page reading hides and restores the last answer', async ({ page }, testInfo) => {
  await expectReading(page, testInfo, 'page');
});

test('single page detail regions hold, replace and conceal detail content', async ({ page }, testInfo) => {
  await page.goto(STORY);
  const draftName = '작성 중인 메모';
  const draftValue = '다음 교대에 전달';
  const answerName = '설비 정보';

  await test.step('single region reading holds and restores the last answer', async () => {
    const sample = await openSample(page, 'page-single-region-held');
    const root = sample.locator('[data-detail-region-root]');
    const body = root.locator('[data-detail-held-body]');
    const status = page.getByRole('status');
    const restore = sample.getByRole('button', { name: '이전 답 표시' });
    await restore.click();

    const draft = root.getByRole('textbox', { name: draftName });
    const heading = root.getByRole('heading', { name: answerName });
    await draft.fill(draftValue);
    const [draftNode, answerNode, before] = await Promise.all([draft.elementHandle(), heading.elementHandle(), geometry(root)]);
    await sample.getByRole('button', { name: '다시 읽기' }).click();
    const standIn = root.locator('[aria-hidden="true"][inert]').getByText('설비 정보 읽는 중', { exact: true });
    await expect(standIn).toBeVisible();
    await expect(status).toHaveText('불러오는 중…');
    await expect(root.getByRole('status')).toHaveCount(1);
    await expect(body).toHaveAttribute('hidden', '');
    await expect(body).toHaveAttribute('inert', '');
    await expect(body).toBeHidden();
    expect(await draftNode.evaluate((node: HTMLInputElement) => node.value)).toBe(draftValue);
    await expect(draft).toHaveCount(0);
    expectClose((await geometry(root)).height, before.height);
    await detailEvidence(page, sample, testInfo, 'page-single-region-held');

    await restore.click();
    await expect(draft).toHaveValue(draftValue);
    expect(await draft.evaluate((node, previous) => node === previous, draftNode)).toBe(true);
    expect(await heading.evaluate((node, previous) => node === previous, answerNode)).toBe(true);
    await expect(status).toHaveCount(0);
    await expect(standIn).toHaveCount(0);
  });

  await test.step('terminal replaces the held answer', async () => {
    const sample = await openSample(page, 'page-single-region-terminal');
    const root = sample.locator('[data-detail-region-root]');
    const main = pageMain(sample);
    const reopen = sample.getByRole('button', { name: '예시 답 열기' });
    const reread = sample.getByRole('button', { name: '다시 읽기' });
    const draft = root.getByRole('textbox', { name: draftName });
    const heading = root.getByRole('heading', { name: answerName });
    const outcomes = [
      { action: '대상 없음 표시', title: '설비를 찾을 수 없습니다', guidance: undefined, capture: 'page-single-region-terminal-missing' },
      { action: '권한 없음 표시', title: '설비 정보를 볼 권한이 없습니다', guidance: '권한이 필요하면 관리자에게 요청하세요.', capture: 'page-single-region-terminal-denied' },
    ] as const;

    for (const { action, title, guidance, capture } of outcomes) {
      await reopen.click();
      await expect(heading).toBeVisible();
      await expect.poll(() => scrollTop(main)).toBe(0);
      await draft.fill(draftValue);
      const [draftNode, answerNode, before] = await Promise.all([draft.elementHandle(), heading.elementHandle(), geometry(root)]);
      await scrollTo(main, SCROLL.main);
      expect(await scrollTop(main)).toBe(SCROLL.main);
      // Keep the recorded page offset intact while starting the read.
      await reread.evaluate((button: HTMLButtonElement) => button.click());
      await expect(root.locator('[data-detail-held-body][hidden][inert]')).toHaveCount(1);
      await expect(page.getByRole('status')).toHaveText('불러오는 중…');
      expectClose((await geometry(root)).height, before.height);

      await sample.getByRole('button', { name: action }).click();
      const outcome = root.getByRole('status');
      await expect(outcome.getByText(title, { exact: true })).toBeVisible();
      if (guidance) await expect(outcome.getByText(guidance, { exact: true })).toBeVisible();
      await expect(root.locator('[data-detail-held-body]')).toHaveCount(0);
      expect(await draftNode.evaluate(node => node.isConnected)).toBe(false);
      expect(await answerNode.evaluate(node => node.isConnected)).toBe(false);
      await expect(page.getByRole('status').filter({ hasText: '불러오는 중…' })).toHaveCount(0);
      await expect(root.locator('[data-detail-reading-stand-in]')).toHaveCount(0);
      expect((await geometry(root)).height).toBeLessThan(before.height);
      await expect.poll(() => scrollTop(main)).toBe(0);
      await detailEvidence(page, sample, testInfo, capture);
    }
    await reopen.click();
    await expect(draft).toHaveValue('점검 메모');
    await expect.poll(() => scrollRoom(main)).toBeGreaterThan(SCROLL.main);
    await expect.poll(() => scrollTop(main)).toBe(0);
  });

  await test.step('a docked drawer conceals its content while its region reads', async () => {
    const sample = await openSample(page, 'page-region-docked-drawer-held');
    const restore = sample.getByRole('button', { name: '이전 답 표시' });
    const reread = sample.getByRole('button', { name: '다시 읽기' });
    await restore.click();
    const drawer = sample.getByRole('dialog');
    const id = drawer.getByText('EQ1042', { exact: true });
    const title = drawer.getByRole('link', { name: '증착 설비' });
    const draft = drawer.getByRole('textbox', { name: draftName });
    await expect(id).toBeVisible();
    await expect(title).toBeVisible();
    for (const name of ['링크 복사', '점검 보기', '저장', '취소']) {
      await expect(drawer.getByRole('button', { name, exact: true })).toBeVisible();
    }
    await draft.fill(draftValue);
    const draftNode = await draft.elementHandle();

    await reread.click();
    await expect(drawer).toHaveAccessibleName('불러오는 중…');
    await expect(drawer).not.toHaveAttribute('aria-description', /.+/);
    const close = drawer.getByRole('button', { name: '상세 닫기' });
    await expect(close).toBeVisible();
    const standIn = drawer.locator('[data-detail-reading-stand-in]');
    await expect(standIn).toBeVisible();
    await expect(standIn).toHaveAttribute('aria-hidden', 'true');
    await expect(id).toBeHidden();
    await expect(title).toHaveCount(0);
    await expect(drawer.getByRole('heading', { name: answerName })).toHaveCount(0);
    await expect(draft).toHaveCount(0);
    for (const name of ['링크 복사', '점검 보기', '저장', '취소']) {
      await expect(drawer.getByRole('button', { name, exact: true })).toHaveCount(0);
    }
    await expect(drawer.getByRole('status')).toHaveCount(0);
    await expect(page.getByRole('status')).toHaveText('불러오는 중…');
    const pageColumn = pageMain(sample);
    await expect(pageColumn.getByRole('status')).toHaveCount(1);
    // The slot owns the layout edge while the drawer itself animates in.
    const slot = sample.getByRole('complementary', { name: '상세 패널' });
    const [pageBox, slotBox] = await Promise.all([geometry(pageColumn), geometry(slot)]);
    expectClose(pageBox.right, slotBox.x);
    await detailEvidence(page, sample, testInfo, 'page-region-docked-drawer-held');

    await restore.click();
    await expect(title).toBeVisible();
    await expect(draft).toHaveValue(draftValue);
    expect(await draft.evaluate((node, previous) => node === previous, draftNode)).toBe(true);
    await expect(standIn).toHaveCount(0);
    await expect(page.getByRole('status')).toHaveCount(0);

    await reread.click();
    await expect(drawer).toHaveAccessibleName('불러오는 중…');
    // Start on the last fixture control before the page and slot.
    await restore.focus();
    const focusLimit = 300;
    for (let tab = 0; tab < focusLimit && !(await close.evaluate(node => node === document.activeElement)); tab++) {
      await page.keyboard.press('Tab');
    }
    await expect(close).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(drawer).toHaveCount(0);
  });
});
