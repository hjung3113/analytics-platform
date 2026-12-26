import { expect, test } from '../tests/origin-guard';
import { settledBox } from '../tests/support';

// #4522: strings and pane sizes the mock menus do not have. The board specs cover the same parts with real data.
for (const chrome of ['standard', 'full']) {
  test(`${chrome}: long selection text stays in the footer and the actions show in a short pane`, async ({ page }) => {
    await page.goto(`/iframe.html?id=${encodeURIComponent('데이터-시각화-chart-frame--narrow-pane')}&args=chrome:${chrome}&viewMode=story`);
    const pane = page.locator('[data-pane]');
    await pane.getByRole('button', { name: '구간 선택', exact: true }).click();
    await page.evaluate(() => document.fonts.ready);
    const plot = pane.getByRole('img').first();
    await plot.scrollIntoViewIfNeeded();
    const area = (await settledBox(plot))!;
    const view = (await settledBox(pane))!;
    const y = (Math.max(area.y, view.y) + Math.min(area.y + area.height, view.y + view.height)) / 2;
    await page.mouse.move(area.x + area.width * 0.4, y);
    await page.mouse.down();
    await page.mouse.move(area.x + area.width * 0.85, y, { steps: 8 });
    await page.mouse.up();
    const summary = pane.getByRole('region', { name: '선택 요약' });
    await expect(summary.getByText(/^선택 구간: /)).toBeVisible();
    await settledBox(summary);
    for (const button of await summary.getByRole('button').all()) await expect(button).toBeInViewport({ ratio: 1 });

    const card = (await summary.boundingBox())!;
    if (chrome === 'standard') {
      const range = summary.getByText(/^선택 구간: /);
      const box = (await range.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(card.x);
      expect(box.x + box.width, await range.innerText()).toBeLessThanOrEqual(card.x + card.width);
      expect(await range.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
      for (const button of await summary.getByRole('button').all()) {
        const b = (await button.boundingBox())!;
        expect(b.x).toBeGreaterThanOrEqual(card.x);
        expect(b.x + b.width).toBeLessThanOrEqual(card.x + card.width);
      }
      expect(await summary.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);

      await expect(summary.getByRole('button', { name: '지우기' })).toBeInViewport({ ratio: 1 });

      const drawn = (await plot.boundingBox())!;
      expect(drawn.height, 'the plot keeps its 72 px floor').toBeGreaterThanOrEqual(72);
      expect(card.y, 'the footer starts below the plot').toBeGreaterThanOrEqual(drawn.y + drawn.height - 1);

      await pane.getByRole('button', { name: '차트 설명' }).click();
      const tip = page.getByRole('tooltip');
      await expect(tip).toBeVisible();
      expect((await tip.innerText()).match(/: n=\d+/g) ?? []).toHaveLength(12);
      return;
    }

    const texts = await summary.getByText(/^선택 구간: |: n=\d+/).all();
    expect(texts).toHaveLength(13);
    for (const text of texts) {
      const box = (await text.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(card.x);
      expect(box.x + box.width, await text.innerText()).toBeLessThanOrEqual(card.x + card.width);
      expect(await text.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
    }
    expect(await summary.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);

    const drawn = (await plot.boundingBox())!;
    expect(card.y, 'the footer starts below the plot').toBeGreaterThanOrEqual(drawn.y + drawn.height - 1);

    // The statistics are the part that scrolls, and the keyboard reaches the last one.
    const stats = summary.getByRole('group', { name: '선택 구간' });
    await stats.focus();
    await page.keyboard.press('End');
    await expect(texts.at(-1)!).toBeInViewport();
    await expect(summary.getByRole('button', { name: '지우기' })).toBeInViewport({ ratio: 1 });
  });
}

for (const [state, story, noticeButton] of [['failed', 'narrow-panel-header', '불러오지 못함'], ['cancelled', 'narrow-cancelled-header', '다시 시도']] as const) test(`${state}: a panel title truncates before its info button leaves the first line`, async ({ page }) => {
  await page.goto(`/iframe.html?id=${encodeURIComponent(`표시-queryview--${story}`)}&viewMode=story`);
  const pane = page.locator('[data-pane]');
  const header = pane.locator('header');
  const heading = header.getByRole('heading');
  const info = header.getByRole('button', { name: '안내', exact: true });
  const retry = header.getByRole('button', { name: noticeButton, exact: true });
  const menu = header.getByRole('button', { name: /더보기$/ });
  await expect(info).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  let truncated = 0;
  for (let width = 480; width >= 200; width -= 20) {
    await pane.evaluate((element, px) => { element.style.width = `${px}px`; }, width);
    const [title, note, more, box] = [(await settledBox(heading))!, (await settledBox(info))!, (await settledBox(menu))!, (await settledBox(header))!];
    const middle = more.y + more.height / 2;
    expect(Math.abs(title.y + title.height / 2 - middle), `title at ${width}px`).toBeLessThanOrEqual(1);
    expect(Math.abs(note.y + note.height / 2 - middle), `info button at ${width}px`).toBeLessThanOrEqual(1);
    expect(title.x + title.width).toBeLessThanOrEqual(note.x);
    expect(note.x + note.width).toBeLessThanOrEqual(more.x);
    expect(more.x + more.width).toBeLessThanOrEqual(box.x + box.width);
    const again = (await settledBox(retry))!;
    expect(again.x, `retry at ${width}px`).toBeGreaterThanOrEqual(box.x);
    expect(again.x + again.width, `retry at ${width}px`).toBeLessThanOrEqual(box.x + box.width);
    expect(again.x + again.width <= more.x || again.y >= more.y + more.height, `retry clears the menu at ${width}px`).toBe(true);
    if (await heading.evaluate(element => element.scrollWidth > element.clientWidth)) truncated += 1;
  }
  expect(truncated, 'some widths truncate the title').toBeGreaterThan(0);
});
