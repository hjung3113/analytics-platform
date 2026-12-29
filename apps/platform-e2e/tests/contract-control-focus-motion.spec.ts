import type { Locator, Page, TestInfo } from '@playwright/test';
import { expect, test } from './origin-guard';
import { evidence, nextFrames, signInAs } from './support';

const catalogPath = '/mars/chart-catalog?v=1&scopeId=MEM&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00&kind=line';
const trendPath = '/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-12-03T00:00:00&to=2026-12-11T00:00:00&moduleType=PM&drillMotion=Pump&drillModule=PM1';
const motionChoices = ['on', 'reduce'] as const;
type MotionChoice = typeof motionChoices[number];

async function openWithMotion(page: Page, path: string, motion: MotionChoice) {
  // The explicit app choice must win even when the OS requests the opposite.
  await page.emulateMedia({ reducedMotion: motion === 'on' ? 'reduce' : 'no-preference' });
  await page.evaluate(choice => localStorage.setItem('platform:motion', choice), motion);
  await page.goto(path);
  await expect(page.locator('html')).toHaveAttribute('data-motion', motion);
  await page.evaluate(() => document.fonts.ready);
}

async function checkFocusMotion(control: Locator, testInfo: TestInfo, motion: MotionChoice) {
  const sample = await control.evaluate(node => {
    const appearance = () => {
      const { boxShadow, outlineStyle, outlineWidth, outlineOffset, color, backgroundColor } = getComputedStyle(node);
      return { boxShadow, outlineStyle, outlineWidth, outlineOffset, color, backgroundColor };
    };
    const { transitionProperty, transitionDuration } = getComputedStyle(node);
    const transitions = node.getAnimations().filter(animation => animation instanceof CSSTransition);
    for (const transition of transitions) {
      transition.pause();
      transition.currentTime = 10;
    }
    const early = appearance();
    for (const transition of transitions) transition.finish();
    return {
      transitionProperty,
      transitionDuration,
      activeProperties: transitions.map(transition => transition.transitionProperty),
      early,
      settled: appearance(),
    };
  });
  await testInfo.attach(`${motion}-styles`, { body: JSON.stringify(sample, null, 2), contentType: 'application/json' });
  const properties = sample.transitionProperty.split(', ');
  expect.soft(sample.activeProperties.filter(property => /^(box-shadow|outline)/.test(property)), `${motion}: active focus and shadow transitions`).toEqual([]);
  expect.soft(properties.filter(property => /^(all$|box-shadow$|outline)/.test(property)), `${motion}: compiled transition-property`).toEqual([]);
  expect.soft(properties, `${motion}: color properties`).toEqual(expect.arrayContaining(['color', 'background-color', 'border-color', 'text-decoration-color', 'fill', 'stroke']));
  expect.soft(sample.transitionDuration).toBe(motion === 'on' ? '0.11s' : '0s');
  expect.soft(sample.early.boxShadow).toBe(sample.settled.boxShadow);
  expect.soft(sample.early.outlineOffset).toBe(sample.settled.outlineOffset);
  return sample.settled;
}

test.beforeEach(async ({ page, context }) => {
  await signInAs(page, 'admin');
  await page.goto('/home');
  // Keep 110 ms transitions observable while Playwright dispatches the keyboard input.
  const devtools = await context.newCDPSession(page);
  await devtools.send('Animation.enable');
  await devtools.send('Animation.setPlaybackRate', { playbackRate: 0.1 });
});

test('tab overflow shows its full keyboard focus ring immediately', async ({ page }, testInfo) => {
  const appearances = [];
  for (const motion of motionChoices) {
    await openWithMotion(page, catalogPath, motion);
    const catalog = page.getByRole('region', { name: '차트 카탈로그 작업 영역', exact: true });
    const tabs = catalog.getByRole('tablist', { name: '차트 종류' });
    await tabs.evaluate(node => { node.parentElement!.style.maxWidth = '320px'; });
    const trigger = catalog.getByRole('button', { name: '더보기', exact: true });
    await expect(trigger).toBeVisible();
    await nextFrames(page);
    const selected = tabs.getByRole('tab', { selected: true });
    await page.keyboard.press('Shift');
    await selected.focus();
    await page.keyboard.press('End');
    await expect(trigger).toBeFocused();
    expect(await trigger.evaluate(node => node.matches(':focus-visible'))).toBe(true);
    const appearance = await checkFocusMotion(trigger, testInfo, motion);
    expect(appearance.boxShadow).toMatch(/rgb\([\d, ]+\) 0px 0px 0px 2px inset/);
    appearances.push(appearance);
    await evidence(page, testInfo, `tab-overflow-focus-${motion}`);

    await page.keyboard.press('Enter');
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    await page.keyboard.press('End');
    const lastChoice = menu.getByRole('menuitemradio').last();
    await expect(lastChoice).toBeFocused();
    const label = await lastChoice.innerText();
    await page.keyboard.press('Enter');
    const selectedTrigger = catalog.getByRole('button', { name: `더보기: ${label}`, exact: true });
    await expect(selectedTrigger).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(menu.getByRole('menuitemradio', { name: label, exact: true })).toBeChecked();
    await page.keyboard.press('Escape');
    await expect(selectedTrigger).toBeFocused();
  }
  expect(appearances[0]).toEqual(appearances[1]);
});

test('segmented radio shows its full focus ring and checked shadow on arrow selection', async ({ page }, testInfo) => {
  const appearances = [];
  for (const motion of motionChoices) {
    await openWithMotion(page, trendPath, motion);
    const trend = page.locator('[data-dock-panel="default-trend"]');
    const overlay = trend.getByRole('radio', { name: '겹쳐 보기', exact: true });
    const split = trend.getByRole('radio', { name: '나눠 보기', exact: true });
    await overlay.scrollIntoViewIfNeeded();
    await expect(overlay).toBeChecked();
    await nextFrames(page);
    await page.keyboard.press('Shift');
    await overlay.focus();
    await page.keyboard.press('ArrowRight');
    await expect(split).toBeFocused();
    await expect(split).toBeChecked();
    expect(await split.evaluate(node => node.matches(':focus-visible'))).toBe(true);
    const appearance = await checkFocusMotion(split, testInfo, motion);
    expect(appearance.boxShadow).toMatch(/rgb\([\d, ]+\) 0px 0px 0px 4px/);
    expect(appearance.boxShadow).toMatch(/0px 0px 0px 1px inset/);
    appearances.push(appearance);
    await evidence(page, testInfo, `segmented-radio-focus-${motion}`);

    await page.keyboard.press('ArrowLeft');
    await expect(overlay).toBeFocused();
    await expect(overlay).toBeChecked();
  }
  expect(appearances[0]).toEqual(appearances[1]);
});
