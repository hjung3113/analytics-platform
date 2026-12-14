import type { Locator, Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { evidence } from './support';

const FIXTURE = '/src/dev/fixtures/held-surfaces/index.html';

type GeometrySample = {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  regionHeight: number;
};

async function sample(scroller: Locator, region: Locator): Promise<GeometrySample> {
  const [scroll, regionHeight] = await Promise.all([
    scroller.evaluate(el => ({ scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight })),
    region.evaluate(el => el.getBoundingClientRect().height),
  ]);
  return { ...scroll, regionHeight };
}

function assertWithin1Px(before: GeometrySample, held: GeometrySample, label: string) {
  expect(Math.abs(held.scrollTop - before.scrollTop), `${label}: scrollTop drifted (${before.scrollTop} -> ${held.scrollTop})`).toBeLessThanOrEqual(1);
  expect(Math.abs(held.scrollHeight - before.scrollHeight), `${label}: scrollHeight drifted (${before.scrollHeight} -> ${held.scrollHeight})`).toBeLessThanOrEqual(1);
  expect(Math.abs(held.regionHeight - before.regionHeight), `${label}: regionHeight drifted (${before.regionHeight} -> ${held.regionHeight})`).toBeLessThanOrEqual(1);
}

function assertRestoredOrClamped(before: GeometrySample, after: GeometrySample, label: string) {
  const maxAfter = Math.max(0, after.scrollHeight - after.clientHeight);
  const expected = after.scrollHeight < before.scrollHeight ? Math.min(before.scrollTop, maxAfter) : before.scrollTop;
  expect(Math.abs(after.scrollTop - expected), `${label}: after scrollTop mismatch (before=${before.scrollTop}, after=${after.scrollTop}, expected=${expected})`).toBeLessThanOrEqual(1);
}

async function waitFrames(page: Page) {
  await page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
}

async function checkOverlap(page: Page, { innerFirst, rehold }: { innerFirst: boolean; rehold: boolean }) {
  await page.goto(`${FIXTURE}?scene=overlap`);
  const viewport = page.getByTestId('overlap-scroll');
  await expect.poll(() => viewport.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(400);
  await viewport.evaluate(el => {
    el.scrollTop = 400;
    el.removeAttribute('data-before-focus');
    const { get, set } = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!;
    Object.defineProperty(el, 'scrollTop', {
      get,
      set(value: number) {
        if (el.closest('[hidden]')) el.setAttribute('data-hidden-write', String(value));
        set?.call(el, value);
      },
    });
  });
  const outerStart = page.getByRole('button', { name: '바깥 조회 시작' });
  const outerEnd = page.getByRole('button', { name: '바깥 조회 완료' });
  const innerStart = page.getByRole('button', { name: '안쪽 조회 시작' });
  if (innerFirst) await innerStart.click();
  await outerStart.click();
  if (!innerFirst) await innerStart.click();
  await expect(viewport).toBeHidden();
  await outerEnd.click();
  await expect(viewport).toBeHidden();
  if (rehold) {
    await outerStart.click();
    await outerEnd.click();
    await expect(viewport).toBeHidden();
  }
  await page.getByRole('button', { name: '안쪽 조회 완료' }).click();
  await expect(viewport).toHaveAttribute('data-before-focus', '400');
  await expect(viewport).not.toHaveAttribute('data-hidden-write');
  await expect(page.getByRole('textbox', { name: '중첩 초안' })).toBeFocused();
}

test.describe('SDK held surfaces — natural-content geometry', () => {
  test('restores an inner offset before child layout after the outer reveals first', async ({ page }) => {
    await checkOverlap(page, { innerFirst: false, rehold: false });
  });

  test('preserves a waiting inner offset through an outer re-hold', async ({ page }) => {
    await checkOverlap(page, { innerFirst: true, rehold: true });
  });

  test('preserves an outer-captured inner offset through an outer re-hold', async ({ page }) => {
    await checkOverlap(page, { innerFirst: false, rehold: true });
  });

  test('DetailRegions page form preserves block size and every ancestor & descendant scroller naturally, and drops cleanly on denial or identity change', async ({ page }, testInfo) => {
    await page.goto(`${FIXTURE}?scene=region`);

    const outer = page.getByTestId('outer-scroller');
    const nested = page.getByTestId('nested-scroller');
    const inner = page.getByTestId('inner-scroller');
    const region = page.locator('[data-detail-region-root]');

    await expect(page.getByText('SNTL-REG-ITEM-1 — natural content line')).toBeVisible();
    await expect.poll(() => outer.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(100);
    await expect.poll(() => nested.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(200);
    await expect.poll(() => inner.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(100);

    for (const pos of ['top', 'middle', 'bottom'] as const) {
      await page.evaluate(p => {
        for (const testId of ['outer-scroller', 'nested-scroller', 'inner-scroller']) {
          const el = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
          const max = Math.max(0, el.scrollHeight - el.clientHeight);
          el.scrollTop = p === 'top' ? 0 : p === 'middle' ? Math.round(max / 2) : max;
        }
      }, pos);
      await waitFrames(page);
      const beforeOuter = await sample(outer, region);
      const beforeNested = await sample(nested, region);
      const beforeInnerTop = await inner.evaluate(el => el.scrollTop);
      if (pos !== 'top') {
        expect(beforeNested.scrollTop).toBeGreaterThan(80);
        expect(beforeInnerTop).toBeGreaterThan(40);
      }

      await page.getByRole('button', { name: '영역 조회 시작' }).click();
      await expect(page.getByRole('status')).toHaveCount(1);
      await waitFrames(page);
      const heldOuter = await sample(outer, region);
      const heldNested = await sample(nested, region);

      assertWithin1Px(beforeOuter, heldOuter, `region-outer-${pos}`);
      assertWithin1Px(beforeNested, heldNested, `region-nested-${pos}`);
      if (pos === 'middle') {
        const firstBar = region.locator('[data-detail-default-stand-in] > div').first();
        const intersectionArea = await firstBar.evaluate(el => new Promise<number>(resolve => {
          const observer = new IntersectionObserver(([entry]) => {
            observer.disconnect();
            const { width, height } = entry!.intersectionRect;
            resolve(width * height);
          });
          observer.observe(el);
        }));
        expect(intersectionArea, 'loading indicator intersects the actual visible scrollport intersection').toBeGreaterThan(0);
        const { fill, canvas } = await firstBar.evaluate(el => ({
          fill: getComputedStyle(el).backgroundColor,
          canvas: getComputedStyle(document.body).backgroundColor,
        }));
        expect(fill).not.toBe('rgba(0, 0, 0, 0)');
        expect(fill, 'default loading bar fill differs from the page canvas').not.toBe(canvas);
        await evidence(page, testInfo, 'held-page-region-mid-scroll');
      }

      await page.getByRole('button', { name: '영역 조회 완료' }).click();
      await expect(page.getByText('SNTL-REG-ITEM-1 — natural content line')).toBeVisible();
      await waitFrames(page);
      const afterOuter = await sample(outer, region);
      const afterNested = await sample(nested, region);
      const afterInnerTop = await inner.evaluate(el => el.scrollTop);

      assertRestoredOrClamped(beforeOuter, afterOuter, `region-outer-${pos}-after`);
      assertRestoredOrClamped(beforeNested, afterNested, `region-nested-${pos}-after`);
      expect(Math.abs(afterInnerTop - beforeInnerTop), `region-inner-${pos}: ${beforeInnerTop} -> ${afterInnerTop}`).toBeLessThanOrEqual(1);
    }

    // Shorter return clamps cleanly.
    await nested.evaluate(el => { el.scrollTop = el.scrollHeight - el.clientHeight; });
    await waitFrames(page);
    const beforeShort = await sample(nested, region);
    await page.getByRole('button', { name: '영역 조회 시작' }).click();
    await waitFrames(page);
    await page.getByRole('button', { name: '짧은 영역 결과' }).click();
    await expect(page.getByText('SNTL-REG-SHORT-1 — natural content line')).toBeVisible();
    await waitFrames(page);
    const afterShort = await sample(nested, region);
    assertRestoredOrClamped(beforeShort, afterShort, 'region-nested-shorter');

    // Denial drops minBlockSize spacer and leaves no previous content.
    const heightBeforeDeny = await region.evaluate(el => el.getBoundingClientRect().height);
    await page.getByRole('button', { name: '영역 조회 시작' }).click();
    await waitFrames(page);
    await page.getByRole('button', { name: '영역 조회 거부' }).click();
    await expect(page.getByRole('alert')).toHaveText('조회 거부');
    await expect(page.getByText('SNTL-REG-SHORT-1 — natural content line')).toHaveCount(0);
    await waitFrames(page);
    expect(await region.evaluate(el => el.style.minBlockSize)).toBe('');
    expect(await region.evaluate(el => el.getBoundingClientRect().height)).toBeLessThan(heightBeforeDeny);

    // A new identity discards the retained answer and spacer even before that read settles.
    await page.getByRole('button', { name: '영역 결과 복원' }).click();
    const previous = page.getByText('SNTL-REG-ITEM-1 — natural content line');
    await expect(previous).toBeVisible();
    const heightBeforeIdentityChange = await region.evaluate(el => el.getBoundingClientRect().height);
    await page.getByRole('button', { name: '영역 조회 시작' }).click();
    await expect(previous).toBeHidden();
    await expect(previous).toHaveCount(1);
    await page.getByRole('button', { name: '영역 대상 변경' }).click();
    await expect(previous).toHaveCount(0);
    await expect(page.getByRole('status')).toHaveCount(1);
    expect(await region.evaluate(el => el.getBoundingClientRect().height)).toBeLessThan(heightBeforeIdentityChange);
  });

  test('announces a held page outside its inert body when VOC owns the expanded slot', async ({ page }, testInfo) => {
    await page.goto(`${FIXTURE}?scene=expanded`);
    const body = page.locator('[data-platform-page-body]');
    const draft = page.getByRole('textbox', { name: 'VOC 초안' });
    await page.getByRole('button', { name: '크게 보기' }).click();
    await draft.fill('kept VOC draft');
    await expect(body).toHaveAttribute('inert', '');
    await page.getByRole('button', { name: '페이지 조회 시작' }).dispatchEvent('click');
    await expect(page.getByRole('status')).toHaveCount(1);
    await expect(page.locator('[data-page-held-status]').getByRole('status')).toHaveCount(1);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(draft).toBeFocused();
    await expect(draft).toHaveValue('kept VOC draft');
    await evidence(page, testInfo, 'expanded-surface-held-page-status');

    await page.getByRole('button', { name: '작게 보기' }).click();
    await expect(body.getByRole('status')).toHaveCount(1);
    await expect(page.getByRole('status')).toHaveCount(1);
    await page.getByRole('button', { name: '페이지 조회 실패' }).click();
    await expect(page.getByRole('status')).toHaveCount(0);
  });

  test('a docked drawer conceals its reading, keeps its header action draft and dismisses the draft popover', async ({ page }, testInfo) => {
    await page.goto(`${FIXTURE}?scene=drawer`);

    // Radix may aria-hide the slot during the modal. Follow the same DOM nodes throughout.
    const slot = page.getByTestId('drawer-slot');
    const drawer = slot.locator('[role="dialog"]');
    const drawerScroll = drawer.locator('[role="region"]');
    const action = drawer.getByText('SNTL-DRAWER-ACTION', { exact: true });
    const title = drawer.getByText('SNTL-DRAWER-TITLE', { exact: true });
    const subtitle = drawer.getByText('SNTL-DRAWER-SUBTITLE', { exact: true });
    const body = drawer.getByText('SNTL-DRAWER-LINE-1 natural content', { exact: true });
    const standIn = drawer.locator('[data-detail-reading-stand-in]');
    await expect(title).toBeVisible();
    await expect(subtitle).toBeVisible();
    await expect(body).toBeVisible();
    await expect.poll(() => drawerScroll.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(100);
    await drawerScroll.evaluate(el => { el.scrollTop = 240; });
    await waitFrames(page);
    const beforeScrollTop = await drawerScroll.evaluate(el => el.scrollTop);
    expect(beforeScrollTop).toBeGreaterThan(100);

    await drawer.getByRole('button', { name: 'SNTL-DRAWER-ACTION' }).click();
    const modal = page.getByRole('dialog', { name: '초안 편집' });
    const input = modal.getByRole('textbox', { name: '초안' });
    await input.fill('persisted browser draft');
    await modal.getByRole('button', { name: '초안 도움말' }).click();
    const popover = page.getByText('SNTL-DRAFT-POPOVER', { exact: true });
    await expect(popover).toBeVisible();

    await waitFrames(page);
    await drawer.evaluate(el => {
      if (!(el instanceof HTMLElement)) throw new Error('Expected an HTML drawer');
      el.addEventListener('animationstart', event => {
        if (event.target === el && event.animationName === 'detail-drawer-enter') {
          el.setAttribute('data-replayed-enter', '');
        }
      });
    });
    // Simulate a background read starting while a modal blocks pointer interaction outside it.
    await page.getByTestId('drawer-read-start').dispatchEvent('click');

    await expect(drawer).toHaveCount(1);
    await expect(drawer).toHaveAttribute('aria-busy', 'true');
    await expect(input).toBeVisible();
    await expect(input).toHaveValue('persisted browser draft');
    await expect(popover).toHaveCount(0);
    await expect(title).toHaveCount(0);
    await expect(subtitle).toHaveCount(0);
    await expect(action).toHaveCount(1);
    await expect(action).toBeHidden();
    await expect(body).toHaveCount(1);
    await expect(body).toBeHidden();
    await expect(standIn).toBeVisible();
    expect(await standIn.evaluate(el => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }))).toBe(true);
    await evidence(page, testInfo, 'docked-drawer-held-draft');

    await modal.getByRole('button', { name: '닫기' }).click();
    await expect(modal).toHaveCount(0);
    await expect(slot.getByRole('dialog', { name: '불러오는 중…' })).toHaveCount(1);
    await expect(page.getByRole('status')).toHaveCount(1);
    expect(await slot.ariaSnapshot()).not.toContain('SNTL-DRAWER-');

    await page.getByRole('button', { name: '서랍 조회 완료' }).click();
    await expect(title).toBeVisible();
    await expect(action).toBeVisible();
    await waitFrames(page);
    await expect(drawer).not.toHaveAttribute('data-replayed-enter');
    const afterScrollTop = await drawerScroll.evaluate(el => el.scrollTop);
    expect(Math.abs(afterScrollTop - beforeScrollTop)).toBeLessThanOrEqual(1);
  });
});
