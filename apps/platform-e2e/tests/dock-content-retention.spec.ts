import type { Locator, Page } from '@playwright/test';
import { PERIOD } from './contract-helpers';
import { expect, test } from './origin-guard';
import { evidence, fitWorkspace, nextFrames, signInAs } from './support';

async function contentProbe(body: Locator) {
  const probe = await body.evaluateHandle(async body => {
    const box = (size: number) => {
      const element = document.createElement('div');
      element.style.cssText = `height:${size}px;width:180px;overflow:auto;overflow-anchor:none`;
      return element;
    };
    const outer = box(120);
    outer.style.position = 'absolute';
    outer.style.inset = '0 auto auto 0';
    const inner = box(360);
    const spacer = document.createElement('div');
    spacer.style.height = '1200px';
    const input = document.createElement('input');
    input.style.cssText = 'position:sticky;top:0;background:white';
    const frame = document.createElement('iframe');
    frame.style.cssText = 'width:20px;height:20px';
    const loaded = new Promise<void>(resolve => frame.addEventListener('load', () => resolve(), { once: true }));
    frame.srcdoc = '<p>Dock frame</p>';
    inner.append(input, frame, spacer);
    outer.append(inner);
    body.append(outer);
    await loaded;
    const documentAtMount = frame.contentDocument;
    const animation = input.animate([{ opacity: 0.8 }, { opacity: 1 }], { duration: 1000, iterations: Infinity });
    await animation.ready;
    let blurs = 0;
    input.addEventListener('blur', () => { blurs++; });
    return {
      prepare: () => {
        outer.scrollTop = 45;
        inner.scrollTop = 90;
        input.focus({ preventScroll: true });
        input.setSelectionRange(2, 5);
        blurs = 0;
      },
      body,
      input,
      scroll: (top: number, innerTop: number) => {
        outer.scrollTop = top;
        inner.scrollTop = innerTop;
      },
      read: () => ({
        connected: body.isConnected && input.isConnected,
        scroll: [outer.scrollTop, inner.scrollTop],
        typed: input.value,
        caret: [input.selectionStart, input.selectionEnd],
        focused: document.activeElement === input,
        blurs,
        frameKept: !!documentAtMount && frame.contentDocument === documentAtMount,
        playing: animation.playState === 'running',
        animationTime: Number(animation.currentTime),
      }),
    };
  });
  await probe.evaluate(({ input }) => input.focus({ preventScroll: true }));
  await body.page().keyboard.type('dock typed text');
  await probe.evaluate(value => value.prepare());
  return probe;
}

/** Start and drop the native drag using DOM events so the pointer press does not first move focus out of the body. */
async function drop(source: Locator, target: Locator, side: 'left' | 'right' | 'bottom' | 'center') {
  const origin = await source.elementHandle();
  try {
    const accepted = await target.evaluate((destination, { origin, side }) => {
      const box = destination.getBoundingClientRect();
      const event = {
        bubbles: true, cancelable: true, dataTransfer: new DataTransfer(),
        clientX: box.x + box.width * ({ left: 0.04, right: 0.96, bottom: 0.5, center: 0.5 }[side]),
        clientY: box.y + box.height * (side === 'bottom' ? 0.96 : 0.5),
      };
      origin.dispatchEvent(new DragEvent('dragstart', event));
      destination.dispatchEvent(new DragEvent('dragover', event));
      return !destination.dispatchEvent(new DragEvent('drop', event));
    }, { origin, side });
    expect(accepted, `dock accepts the ${side} drop`).toBe(true);
  } finally {
    await origin.dispose();
  }
}

async function board(page: Page, nested = false) {
  await signInAs(page, 'engineer');
  await page.addInitScript(({ period, nested }) => {
    const panes = ['PHOTO', 'ETCH', 'CVD', 'DIFF'].map((room, index) => ({
      menuId: nested && index === 1 ? 'cycle-time' : 'productivity-overview',
      params: {}, query: `?v=1&scopeId=MEM&${period}&roomNames=${room}`,
    }));
    localStorage.setItem('platform:board-layout-engine', 'dock');
    localStorage.setItem('platform:board:engineer', JSON.stringify({
      v: 1, activeSheetId: 'retention',
      sheets: [{ id: 'retention', name: '배치', layout: '2x2', selected: 1, panes }],
    }));
  }, { period: PERIOD, nested });
  await page.goto('/board?sheet=retention');
  const dock = page.locator('[data-board-dock]');
  await expect(dock.locator('[data-pane-body]').filter({ hasText: '물리 점유율' })).toHaveCount(nested ? 3 : 4);
  const paneTab = (n: number) => page.getByRole('tab', { name: new RegExp(`^칸 ${n} ·`), includeHidden: true });
  const tab = (n: number) => dock.locator('[role="tab"]').and(paneTab(n));
  const group = (n: number) => dock.locator('.dv-groupview').filter({ has: paneTab(n) });
  const slot = (n: number) => group(n).locator(':scope > [data-dock-slot]');
  return { dock, tab, group, slot };
}

for (const native of [true, false]) {
  test(`dock preserves browser content through board layout changes (${native ? 'moveBefore' : 'fallback'})`, async ({ page }, testInfo) => {
    if (!native) await page.addInitScript(() => {
      Object.defineProperty(Element.prototype, 'moveBefore', { value: undefined, configurable: true });
    });
    const { dock, tab, group, slot } = await board(page);
    expect(await page.evaluate(() => 'moveBefore' in document.body && typeof document.body.moveBefore === 'function')).toBe(native);
    const probe = await contentProbe(dock.locator('[data-pane-index="1"] [data-pane-body]'));
    const verify = async (step: string, keepsFocus = true) => {
      await nextFrames(page);
      const read = await probe.evaluate(value => value.read());
      expect(read, step).toMatchObject({ connected: true, scroll: [45, 90], typed: 'dock typed text', caret: [2, 5] });
      if (keepsFocus) expect(read, step).toMatchObject({ focused: true });
      if (native) {
        expect(read, step).toMatchObject({ frameKept: true });
        if (keepsFocus) expect(read, step).toMatchObject({ blurs: 0 });
        expect(read, step).toMatchObject({ playing: true });
      }
      return read.animationTime;
    };

    await test.step('swap the two columns of the top row', async () => {
      const before = await verify('initial content');
      await drop(tab(2), slot(1), 'left');
      expect((await group(2).boundingBox())!.x).toBeLessThan((await group(1).boundingBox())!.x);
      const after = await verify('swap');
      if (native) expect(after).toBeGreaterThan(before);
    });
    await test.step('stack, split below, then move a group', async () => {
      await drop(tab(2), slot(1), 'center');
      await expect(group(1).getByRole('tab')).toHaveCount(2);
      await verify('stack');
      await drop(tab(2), slot(1), 'bottom');
      await expect(group(1).getByRole('tab')).toHaveCount(1);
      await verify('split');
      await drop(group(2).locator('.dv-void-container'), slot(1), 'right');
      expect((await group(2).boundingBox())!.x).toBeGreaterThan((await group(1).boundingBox())!.x);
      await verify('group reorder');
    });
    await test.step('move a background tab twice and reveal it', async () => {
      await drop(tab(2), slot(1), 'center');
      await expect(group(1).getByRole('tab')).toHaveCount(2);
      await tab(1).click();
      await expect(tab(2)).toHaveAttribute('aria-selected', 'false');
      await drop(group(1).locator('.dv-void-container'), slot(3), 'left');
      expect((await group(1).boundingBox())!.x).toBeLessThan((await group(3).boundingBox())!.x);
      await drop(group(1).locator('.dv-void-container'), slot(4), 'right');
      expect((await group(1).boundingBox())!.x).toBeGreaterThan((await group(4).boundingBox())!.x);
      await expect(tab(2)).toHaveAttribute('aria-selected', 'false');
      await tab(2).click();
      await verify('two hidden moves', false);
    });
    await test.step('maximize and restore', async () => {
      await probe.evaluate(value => value.prepare());
      await group(2).getByRole('button', { name: '칸 2 최대화' }).dispatchEvent('click');
      await expect(group(2).getByRole('button', { name: '원래 크기로' })).toBeVisible();
      await verify('maximize');
      await group(2).getByRole('button', { name: '원래 크기로' }).dispatchEvent('click');
      await expect(group(2).getByRole('button', { name: '칸 2 최대화' })).toBeVisible();
      // Restore explicitly returns focus to the dock's own control.
      await verify('restore', false);
    });
    await test.step('project to one group and widen again', async () => {
      await probe.evaluate(value => value.prepare());
      const root = dock.locator('[data-dock-layout]');
      const measured = (await root.boundingBox())!.width;
      await page.setViewportSize({ width: 1440 - Math.ceil(measured - 680), height: 900 });
      await expect(root).toHaveAttribute('data-dock-narrow', 'true');
      await expect(tab(2)).toHaveAttribute('aria-selected', 'true');
      await verify('narrow');
      await page.setViewportSize({ width: 1440, height: 900 });
      await expect(root).toHaveAttribute('data-dock-narrow', 'false');
      await verify('wide');
      await evidence(page, testInfo, 'dock-content-retained');
    });
    await probe.dispose();
  });
}

test('a board body reveal keeps the reader’s new scroll through a later dock move', async ({ page }, testInfo) => {
  // Force a plain DOM insertion so the browser cannot preserve a hidden box’s scroll on its own.
  await page.addInitScript(() => {
    Object.defineProperty(Element.prototype, 'moveBefore', { value: undefined, configurable: true });
  });
  const { dock, tab, group, slot } = await board(page);
  const content = dock.locator('[data-pane-index="1"] [data-pane-body]');
  const probe = await contentProbe(content);
  // Its content area is 0x0: a person sees and scrolls the padding.
  const padded = await content.evaluateHandle(body => {
    const element = document.createElement('div');
    element.style.cssText = 'position:absolute;right:0;top:0;box-sizing:content-box;width:0;height:0;padding:24px;overflow:auto;scrollbar-width:none';
    element.innerHTML = '<div style="width:400px;height:400px"></div>';
    body.append(element);
    element.scrollTop = 81;
    return element;
  });
  const snapshot = (reveal = false) => probe.evaluate(async ({ body, read }, { padded, reveal }) => {
    if (reveal) await new Promise<void>(resolve => {
      requestAnimationFrame(() => {
        body.style.removeProperty('display');
        requestAnimationFrame(() => resolve());
      });
    });
    return { ...read(), padded: padded.scrollTop };
  }, { padded, reveal });
  try {
    await group(1).getByRole('button', { name: '칸 1 최대화' }).click();
    await expect(group(1).getByRole('button', { name: '원래 크기로' })).toBeVisible();
    await probe.evaluate(({ body }) => { body.style.display = 'none'; });
    await group(1).getByRole('button', { name: '원래 크기로' }).click();
    await drop(tab(2), slot(1), 'left');
    expect((await group(2).boundingBox())!.x).toBeLessThan((await group(1).boundingBox())!.x);
    expect(await snapshot()).toMatchObject({ scroll: [0, 0], padded: 0 });
    expect(await snapshot(true)).toMatchObject({ connected: true, scroll: [0, 0], padded: 0 });
    await evidence(page, testInfo, 'dock-body-revealed');
    await probe.evaluate(({ scroll }, padded) => {
      scroll(31, 72);
      padded.scrollTop = 63;
    }, padded);
    expect(await snapshot()).toMatchObject({ scroll: [31, 72], padded: 63 });
    await padded.evaluate(element => { element.scrollTop = 0; });
    await drop(tab(2), slot(1), 'right');
    expect((await group(2).boundingBox())!.x).toBeGreaterThan((await group(1).boundingBox())!.x);
    expect(await snapshot()).toMatchObject({ connected: true, scroll: [31, 72], padded: 0 });
  } finally {
    await padded.dispose();
    await probe.dispose();
  }
});

test('moving a board pane keeps the nested workspace content in its own slot', async ({ page }, testInfo) => {
  const { dock, tab, group, slot } = await board(page, true);
  const nested = dock.getByRole('region', { name: '사이클타임 분석 영역', exact: true });
  await expect(nested.getByRole('img', { name: /^사이클타임 추세/ })).toBeVisible();
  const body = nested.locator('[data-dock-panel="trend"] > [data-dock-panel-content]');
  const probe = await contentProbe(body);
  await drop(tab(2), slot(1), 'left');
  expect((await group(2).boundingBox())!.x).toBeLessThan((await group(1).boundingBox())!.x);
  await nextFrames(page);
  expect(await probe.evaluate(value => value.read())).toMatchObject({
    connected: true, scroll: [45, 90], typed: 'dock typed text', caret: [2, 5],
    frameKept: true, playing: true, focused: true, blurs: 0,
  });
  await expect(body.locator('iframe[srcdoc="<p>Dock frame</p>"]')).toHaveCount(1);
  await evidence(page, testInfo, 'dock-content-nested');
  await probe.dispose();
});

test('peek content stays live when floated and docked in the workspace', async ({ page }, testInfo) => {
  await page.goto(`/mars/cycle-time?v=1&scopeId=MEM&roomNames=PHOTO&${PERIOD}`);
  const dock = page.getByRole('region', { name: '사이클타임 분석 영역', exact: true });
  await expect(page.getByTestId('cycle-kpi')).toBeVisible();
  await fitWorkspace(page);
  const menu = dock.getByRole('button', { name: '사이클타임 요약 동작', exact: true });
  await menu.click();
  await page.getByRole('menuitem', { name: '왼쪽으로 접기', exact: true }).click();
  await page.locator('[data-workspace-edge="left"]').getByRole('button', { name: /^사이클타임 요약/ }).click();
  const float = dock.locator('[data-dock-floating="summary"]');
  await expect(float).toBeVisible();
  const probe = await contentProbe(float.locator('[data-dock-panel-content]'));
  await menu.click();
  await page.getByRole('menuitem', { name: '띄우기', exact: true }).click();
  await expect(dock.locator('[data-dock-float-resize="se"]')).toBeVisible();
  expect(await probe.evaluate(value => value.read())).toMatchObject({
    scroll: [45, 90], typed: 'dock typed text', frameKept: true, playing: true,
  });
  await probe.evaluate(value => value.prepare());
  const target = dock.locator('.dv-groupview').filter({ has: page.getByRole('tab', { name: '사이클타임 분포' }) });
  await drop(float.getByRole('tab'), target.locator(':scope > [data-dock-slot]'), 'center');
  await expect(float).toHaveCount(0);
  await nextFrames(page);
  expect(await probe.evaluate(value => value.read())).toMatchObject({
    scroll: [45, 90], typed: 'dock typed text', caret: [2, 5], frameKept: true, playing: true, focused: true, blurs: 0,
  });
  await evidence(page, testInfo, 'dock-content-redocked');
  await probe.dispose();
});
