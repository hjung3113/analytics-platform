import type { Locator, Page, TestInfo } from '@playwright/test';
import { expect, test } from './origin-guard';
import { browserPreferenceKey, evidence, mainHeading, signInAs } from './support';

const widths = [260, 575, 577, 767, 769, 1356];
const locales = [
  { lang: 'ko', group: '2개 선택', reason: '사유', required: '필수', placeholder: '사유 (필수)', error: '사유를 입력해 주세요.',
    action: '2개 권한 회수', clear: '선택 해제', running: '처리 중', waiting: /초 뒤 이어서 처리합니다/, rowWaiting: / · 대기 중$/,
    sidebar: '주 메뉴', detail: '상세 패널' },
  { lang: 'en', group: '2 selected', reason: 'Reason', required: 'Required', placeholder: 'Reason *', error: 'Enter a reason.',
    action: 'Revoke 2 grants', clear: 'Clear selection', running: 'Working', waiting: /Resuming in \d+ seconds/, rowWaiting: / · Waiting$/,
    sidebar: 'Primary', detail: 'Detail panel' },
] as const;

async function box(locator: Locator) {
  const rect = await locator.boundingBox();
  if (!rect) throw new Error(`Expected a layout box for ${locator}`);
  return rect;
}

async function resizeToolbar(page: Page, container: Locator, target: number) {
  await expect.poll(async () => {
    const measured = (await box(container)).width;
    const delta = Math.round(target - measured);
    const viewport = page.viewportSize();
    if (delta !== 0 && viewport) await page.setViewportSize({ ...viewport, width: viewport.width + delta });
    return Math.abs(measured - target);
  }).toBeLessThan(0.5);
}

async function checkLayout(band: Locator, container: Locator, controls: Locator[]) {
  const bandBox = await box(band);
  expect(bandBox.height).toBe(50);
  const bounds = await box(container);
  const boxes = await Promise.all(controls.map(box));
  let right = bounds.x;
  for (const rect of boxes) {
    expect(rect.x).toBeGreaterThanOrEqual(right - 0.01);
    expect(rect.x + rect.width).toBeLessThanOrEqual(bounds.x + bounds.width + 0.01);
    expect(rect.y).toBeGreaterThanOrEqual(bandBox.y - 0.01);
    expect(rect.y + rect.height).toBeLessThanOrEqual(bandBox.y + bandBox.height + 0.01);
    right = rect.x + rect.width;
  }
  return boxes;
}

async function placeholderMetrics(input: Locator) {
  return input.evaluate((element: HTMLInputElement) => {
    const style = getComputedStyle(element);
    const placeholder = getComputedStyle(element, '::placeholder');
    const probe = document.createElement('span');
    probe.style.cssText = 'position: absolute; visibility: hidden; white-space: pre;';
    probe.style.fontFamily = placeholder.fontFamily;
    probe.style.fontSize = placeholder.fontSize;
    probe.style.fontStyle = placeholder.fontStyle;
    probe.style.fontWeight = placeholder.fontWeight;
    probe.style.letterSpacing = placeholder.letterSpacing;
    probe.textContent = element.placeholder;
    document.body.append(probe);
    const measured = probe.getBoundingClientRect().width;
    probe.style.fontSize = '12px';
    const at12px = probe.getBoundingClientRect().width;
    probe.remove();
    const content = element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    return { fontSize: placeholder.fontSize, opacity: Number(placeholder.opacity), measured, at12px, spare: content - measured };
  });
}

async function attachPlaceholderMetrics(testInfo: TestInfo, width: number, metrics: Awaited<ReturnType<typeof placeholderMetrics>>) {
  await testInfo.attach(`placeholder-${width}px`, { body: JSON.stringify(metrics, null, 2), contentType: 'application/json' });
}

// The suite's one build serves every server, so this spec opts its pages into the WP8 grant reads through the seam.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { Object.assign(window, { __apE2E: { featureApiPath: '/operations/permission-grants' } }); });
});

test.describe('Grant selection toolbar geometry (#4037)', () => {
  // Runs in the `grants` project: the default mock only shows 실서버 필요 on this screen,
  // so that server enables the WP8 fixture, which supplies four rows.
  for (const copy of locales) {
    test(`${copy.lang}: keeps selection controls in the tab band across widths and states`, async ({ page }, testInfo) => {
      await signInAs(page, 'admin');
      await page.addInitScript(({ language, sidebarKey }) => {
        localStorage.setItem('platform:lang', language);
        localStorage.setItem(sidebarKey, 'false');
      }, { language: copy.lang, sidebarKey: browserPreferenceKey('sidebar-collapsed', '', 'admin') });
      await page.goto('/operations/permission-grants');
      await expect(mainHeading(page)).toBeVisible();

      const list = page.getByTestId('permission-grants-list');
      const checks = list.getByRole('checkbox');
      await expect(checks).toHaveCount(4);
      const firstRow = list.getByRole('row').filter({ has: page.getByRole('checkbox') }).first();
      await firstRow.getByRole('button').click();
      const sidebar = page.getByRole('navigation', { name: copy.sidebar });
      const detail = page.getByRole('complementary', { name: copy.detail });
      await expect(sidebar.locator('a[aria-current="page"]')).toBeVisible();
      await expect(detail.getByRole('dialog')).toBeVisible();
      await expect(detail).toHaveAttribute('data-expanded', 'false');
      await page.evaluate(async () => { await document.fonts.ready; });
      const rowY = (await box(firstRow)).y;
      await checks.nth(0).check();
      await checks.nth(1).check();

      const group = page.getByRole('group', { name: copy.group, exact: true });
      const container = group.locator('..');
      const band = page.locator('[data-list-shell-tabs]');
      const reason = group.getByRole('textbox', { name: copy.reason, exact: true });
      const action = group.getByRole('button', { name: copy.action, exact: true });
      const clear = group.getByRole('button', { name: copy.clear, exact: true });
      const error = group.locator('[aria-live="polite"]');
      const longReason = 'a'.repeat(60);

      const initialWidth = (await box(container)).width;
      for (const width of [initialWidth, ...widths]) {
        await test.step(`Edit and validate at ${width}px of toolbar width`, async () => {
          await resizeToolbar(page, container, width);
          await expect(sidebar).toBeVisible();
          await expect(detail).toBeVisible();
          await expect(reason).toHaveValue('');
          await expect(reason).toHaveAttribute('placeholder', copy.placeholder);
          await expect(reason).toHaveAttribute('aria-required', 'true');
          await expect(error).toBeEmpty();
          const before = await checkLayout(band, container, [reason, action, clear]);
          expect(before[0]!.width).toBeGreaterThanOrEqual(64);
          expect((await box(firstRow)).y).toBe(rowY);

          const metrics = await placeholderMetrics(reason);
          if (width < 576) {
            await attachPlaceholderMetrics(testInfo, width, metrics);
            expect(metrics.opacity).toBe(1);
            expect(metrics.at12px).toBeLessThanOrEqual(58);
            expect(metrics.spare).toBeGreaterThanOrEqual(20);
          } else {
            expect(metrics.opacity).toBe(0);
            await expect(group.getByText(copy.required, { exact: true })).toBeVisible();
          }
          const capture = width === initialWidth || width === 260;
          if (capture) await evidence(page, testInfo, `${copy.lang}-${width}-selected`);

          await reason.fill('   ');
          await expect(reason).toHaveValue('');
          await action.click();
          await expect(reason).toBeFocused();
          await expect(reason).toHaveAttribute('aria-invalid', 'true');
          await expect(reason).toHaveAccessibleDescription(copy.error);
          await expect(error).toHaveText(copy.error);
          const errorLayout = await error.evaluate(element => {
            const style = getComputedStyle(element);
            // scrollWidth never drops below clientWidth, so spare room needs the text's own width.
            const range = document.createRange();
            range.selectNodeContents(element);
            return { clipPath: style.clipPath, position: style.position, width: element.clientWidth, overflow: element.scrollWidth - element.clientWidth, textWidth: range.getBoundingClientRect().width };
          });
          const after = await checkLayout(band, container, width < 768 ? [reason, action, clear] : [reason, action, clear, error]);
          expect(after.slice(0, 3)).toEqual(before);
          if (width < 768) {
            expect(errorLayout.position).toBe('absolute');
            expect(errorLayout.clipPath).toBe('inset(50%)');
            expect(errorLayout.width).toBeLessThanOrEqual(1);
          } else {
            expect(errorLayout.clipPath).toBe('none');
            expect(errorLayout.width).toBeGreaterThan(0);
            expect(errorLayout.overflow).toBe(0);
            expect(errorLayout.width - errorLayout.textWidth).toBeGreaterThanOrEqual(32);
          }
          expect((await box(firstRow)).y).toBe(rowY);
          if (capture || (copy.lang === 'en' && (width === 577 || width === 769))) {
            await evidence(page, testInfo, `${copy.lang}-${width}-reason-missing`);
          }

          await reason.fill(longReason);
          await expect(reason).toHaveValue(longReason);
          await expect(reason).not.toHaveAttribute('aria-invalid', 'true');
          expect(await checkLayout(band, container, [reason, action, clear])).toEqual(before);
          expect((await box(firstRow)).y).toBe(rowY);
          await reason.fill('');
        });
      }

      let release = () => {};
      const reply = new Promise<void>(resolve => { release = resolve; });
      await page.route('**/_mock/wp8-grants/permissions/grants/*/revoke', async route => {
        await reply;
        await route.fulfill({ status: 429, headers: { 'Retry-After': '120' }, json: { code: 'rate_limited.actor' } });
      });
      const progress = group.getByRole('status');
      try {
        await reason.fill(longReason);
        await action.click();
        await expect(progress).toHaveText(copy.running);
        await expect(reason).toHaveCount(0);
        await expect(action).toBeDisabled();
        for (const width of widths) {
          await resizeToolbar(page, container, width);
          await checkLayout(band, container, [progress, action, clear]);
          expect((await box(firstRow)).y).toBe(rowY);
        }
      } finally {
        release();
      }

      await expect(progress).toContainText(copy.waiting);
      await expect(reason).toHaveCount(0);
      const waitingRows = list.getByRole('listitem').filter({ hasText: copy.rowWaiting });
      await expect(waitingRows).toHaveCount(2);
      const waitingPanel = list.getByRole('table').locator('xpath=preceding-sibling::*[1]');
      for (const width of widths) {
        await resizeToolbar(page, container, width);
        await checkLayout(band, container, [progress, action, clear]);
        // The approved result panel participates in normal flow above the table.
        // Waiting must only move the list by the space occupied by that panel.
        expect((await box(firstRow)).y - (await box(waitingPanel)).height).toBeCloseTo(rowY, 1);
      }
      await clear.click();
      await expect(group).toHaveCount(0);
      expect((await box(firstRow)).y).toBe(rowY);
    });
  }
});

test.describe('Grant action with sidebar and docked detail (#4037)', () => {
  const cases = [
    { copy: locales[0], width: 1024, scrolls: false },
    { copy: locales[1], width: 1024, scrolls: true },
    { copy: locales[1], width: 1280, scrolls: false },
  ];
  for (const { copy, width, scrolls } of cases) {
    test(`${copy.lang}: ${scrolls ? 'reveals the grant action on Tab' : 'fits the grant action without scrolling'} at ${width}px`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      await signInAs(page, 'admin');
      await page.addInitScript(({ language, sidebarKey }) => {
        localStorage.setItem('platform:lang', language);
        localStorage.setItem(sidebarKey, 'false');
      }, { language: copy.lang, sidebarKey: browserPreferenceKey('sidebar-collapsed', '', 'admin') });
      await page.goto('/operations/permission-grants');
      const list = page.getByTestId('permission-grants-list');
      await expect(list.getByRole('checkbox')).toHaveCount(4);
      await list.getByRole('row').filter({ has: page.getByRole('checkbox') }).first().getByRole('button').click();
      const sidebar = page.getByRole('navigation', { name: copy.sidebar });
      const detail = page.getByRole('complementary', { name: copy.detail });
      await expect(sidebar.locator('a[aria-current="page"]')).toBeVisible();
      await expect(detail.getByRole('dialog')).toBeVisible();
      await expect(detail).toHaveAttribute('data-expanded', 'false');
      await page.evaluate(async () => { await document.fonts.ready; });

      const header = page.locator('[data-page-sticky-header] header').filter({ has: page.getByRole('heading', { level: 1 }) });
      const actionName = copy.lang === 'ko' ? '권한 부여' : 'Grant permission';
      const action = header.getByRole('button', { name: actionName, exact: true });
      await expect(action).toBeVisible();
      const headerScroll = () => header.evaluate(el => ({ overflow: el.scrollWidth - el.clientWidth, scrollLeft: el.scrollLeft }));
      if (scrolls) {
        await expect.poll(async () => (await headerScroll()).overflow).toBeGreaterThan(0);
        await testInfo.attach('header-overflow-px', { body: JSON.stringify(await headerScroll()), contentType: 'application/json' });
        await header.getByRole('heading', { level: 1 }).focus();
        const tabLimit = 300;
        for (let i = 0; i < tabLimit && !await action.evaluate(el => el === document.activeElement); i++) {
          await page.keyboard.press('Tab');
        }
        await expect(action).toBeFocused();
      } else {
        await expect.poll(headerScroll).toEqual({ overflow: 0, scrollLeft: 0 });
      }

      await expect.poll(async () => {
        const sidebarBox = await box(sidebar);
        const actionBox = await box(action);
        const detailBox = await box(detail);
        const headerBox = await box(header);
        const left = Math.max(headerBox.x, sidebarBox.x + sidebarBox.width);
        const right = Math.min(headerBox.x + headerBox.width, detailBox.x);
        return actionBox.x >= left && actionBox.x + actionBox.width <= right;
      }).toBe(true);
      const controls = [action];
      if (copy.lang === 'ko') {
        controls.push(
          header.getByRole('button', { name: /즐겨찾기/ }),
          header.getByRole('button', { name: '활성 권한·명시적 거부 조회 · 권한 회수·거부 해제', exact: true }),
        );
      }
      await expect.poll(async () => {
        const hits = await Promise.all(controls.map(control => control.evaluate(el => {
          const { left, right, top, bottom } = el.getBoundingClientRect();
          const y = (top + bottom) / 2;
          return [left + 1, right - 1].every(x => el.contains(document.elementFromPoint(x, y)));
        })));
        return hits.every(Boolean);
      }).toBe(true);
      await evidence(page, testInfo, `${copy.lang}-${width}-grant-action`);
      if (scrolls) await page.keyboard.press('Enter');
      else await action.click();
      await expect(page.getByRole('dialog', { name: actionName })).toBeVisible();
    });
  }
});
