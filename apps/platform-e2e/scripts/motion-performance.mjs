import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { loadavg } from 'node:os';
import { parseArgs } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { writeFile } from 'node:fs/promises';

const { values } = parseArgs({ options: {
  url: { type: 'string' }, output: { type: 'string' }, captures: { type: 'string' },
  channel: { type: 'string' }, software: { type: 'boolean' }, headed: { type: 'boolean' }, base: { type: 'boolean' },
} });
assert(values.url, 'Pass --url http://127.0.0.1:4398/ for a built mock preview');
const url = new URL('mars/hw-time', values.url.endsWith('/') ? values.url : values.url + '/');
url.search = 'v=1&scopeId=MEM&roomNames=PHOTO&from=2026-12-03T00:00:00&to=2026-12-11T00:00:00&moduleType=LK&drillMotion=Pump&drillModule=LK1&pins=distribution&pins=table';
const viewport = { width: 1440, height: 900 };
const repetitions = 5;
let browser;

const pane = (page, id) => page.locator('[data-dock-panel="' + id + '"]');
const trend = page => pane(page, 'default-trend');
const equipment = page => pane(page, 'motion-equipment');
const opener = page => equipment(page).getByRole('button', { name: /상세 열기$/ }).first();
const drawerClose = page => page.locator('[role="dialog"] [data-detail-panel-close]');
const profile = page => page.getByRole('button', { name: /^(사용자 메뉴|User menu)$/ });
const pause = (page, ms = 300) => page.waitForTimeout(ms);
const phase = (page, name) => page.evaluate(name => performance.mark('motion:' + name), name);

async function prepare({ cpu = 1, reduced = false, setting = reduced ? 'reduce' : 'on', record = false } = {}) {
  browser ??= await chromium.launch({
    channel: values.channel,
    headless: !values.headed,
    args: values.software ? ['--disable-gpu'] : [],
  });
  const reduceInOS = record || reduced;
  const context = await browser.newContext({ viewport, reducedMotion: reduceInOS ? 'reduce' : 'no-preference',
    ...(record ? { recordVideo: { dir: values.captures, size: viewport } } : {}),
  });
  try {
    await context.addInitScript(setting => {
      localStorage.setItem('platform:role', JSON.stringify('admin'));
      if (!localStorage.getItem('platform:motion')) localStorage.setItem('platform:motion', setting);
    }, setting);
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
    await page.goto(url.href);
    await trend(page).locator('[data-chart-direct-range]').waitFor();
    await opener(page).waitFor();
    await page.evaluate(() => document.fonts.ready);
    if (!values.base) assert.equal(await page.locator('html').getAttribute('data-motion'), setting);
    return { page, context };
  } catch (error) {
    await context.close();
    throw error;
  }
}

async function drag(page) {
  const box = await trend(page).locator('[data-chart-direct-range]').boundingBox();
  assert(box, 'Range rail is visible');
  const x = part => box.x + part * box.width;
  const y = box.y + box.height / 2;
  await page.mouse.move(x(.19), y);
  await page.mouse.down();
  for (const part of [.29, .40, .66, .81, .55]) {
    await page.mouse.move(x(part), y);
    await pause(page, 24);
  }
  await phase(page, 'Range release');
  await page.mouse.up();
  await pause(page, 28);
  const grip = await trend(page).locator('[data-range-grip="end"]').boundingBox();
  assert(grip, 'End handle is visible');
  await phase(page, 'Range re-grab');
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(x(.89), y, { steps: 4 });
  await page.mouse.up();
  assert.match(await trend(page).locator('[data-motion-range]').innerText(), /12-\d\d → 12-\d\d/);
}

async function gestures(page, captureDrawer) {
  await phase(page, 'Panel settings and select');
  await trend(page).getByRole('button', { name: '패널 표시 설정', exact: true }).click();
  await page.getByRole('dialog', { name: '패널 표시 설정', exact: true }).getByRole('combobox').first().click();
  await page.getByRole('listbox').waitFor();
  await pause(page);
  await page.keyboard.press('Escape');
  await page.getByRole('listbox').waitFor({ state: 'detached' });
  await page.keyboard.press('Escape');
  await phase(page, 'Add Panel dialog');
  await page.getByRole('button', { name: '패널 추가', exact: true }).click();
  await page.getByRole('dialog', { name: '패널 추가', exact: true }).waitFor();
  await pause(page);
  await page.keyboard.press('Escape');
  for (const id of ['current', 'motion-breakdown']) {
    await phase(page, 'Tab ' + id);
    await page.locator('[data-tab-panel-id="' + id + '"]').click();
    await pause(page, 180);
  }
  await phase(page, 'Range drag and row reorder');
  await drag(page);
  await pause(page, 550);
  await phase(page, 'Drawer open');
  await opener(page).click();
  await drawerClose(page).waitFor();
  await pause(page);
  if (captureDrawer) await captureDrawer();
  await phase(page, 'Drawer close and reopen');
  await drawerClose(page).click();
  await opener(page).click();
  await drawerClose(page).waitFor();
  await pause(page, 400);
  await phase(page, 'Drawer final close');
  await drawerClose(page).click();
  await pause(page, 400);
}

async function measure(cpu, reduced) {
  const { page, context } = await prepare({ cpu, reduced });
  try {
    await page.evaluate(() => {
      performance.clearMarks();
      const tasks = [], frames = [], loaf = [];
      const collect = entries => {
        for (const entry of entries) {
          if (entry.entryType === 'longtask') tasks.push(entry.toJSON());
          else loaf.push(entry.toJSON());
        }
      };
      const observer = new PerformanceObserver(list => collect(list.getEntries()));
      observer.observe({ entryTypes: ['longtask', 'long-animation-frame'] });
      let previous, frame;
      function tick(now) {
        if (previous !== undefined) frames.push(now - previous);
        previous = now;
        frame = requestAnimationFrame(tick);
      }
      frame = requestAnimationFrame(tick);
      window.finishMeasurement = () => {
        cancelAnimationFrame(frame);
        collect(observer.takeRecords());
        observer.disconnect();
        const phases = performance.getEntriesByType('mark').filter(mark => mark.name.startsWith('motion:'));
        return { frames, tasks: tasks.filter(task => task.duration > 50).map(task => {
          const scripts = loaf.filter(entry => entry.startTime < task.startTime + task.duration
            && entry.startTime + entry.duration > task.startTime).flatMap(entry => entry.scripts);
          return { ...task, phase: phases.findLast(mark => mark.startTime <= task.startTime)?.name.slice('motion:'.length), scripts };
        }) };
      };
    });
    await gestures(page);
    return await page.evaluate(() => window.finishMeasurement());
  } finally {
    await context.close();
  }
}

async function focusMotionRow(page, name) {
  const row = page.getByRole('menuitem', { name });
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await expect(row).toBeFocused();
  return row;
}

async function captureMotionMenu(page, { lang, row, follow }) {
  await page.keyboard.press('ArrowLeft');
  await expect(row).toBeFocused();
  await expect(row).toHaveAttribute('aria-expanded', 'false');
  await expect(follow).toBeHidden();
  await expect.poll(() => row.evaluate(trigger => {
    const [label, value] = trigger.querySelectorAll(':scope > span');
    const [icon, chevron] = trigger.querySelectorAll(':scope > svg');
    if (!label || !value || !icon || !chevron) return false;
    const oneLine = node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getClientRects().length === 1 ? range.getBoundingClientRect() : null;
    };
    const labelBounds = oneLine(label);
    const valueBounds = oneLine(value);
    const chevronBounds = chevron.getBoundingClientRect();
    return Boolean(labelBounds && valueBounds)
      && labelBounds.left >= icon.getBoundingClientRect().right
      && labelBounds.right < valueBounds.left
      && valueBounds.right <= chevronBounds.left
      && chevronBounds.left - valueBounds.right < valueBounds.left - labelBounds.right;
  })).toBe(true);
  await page.screenshot({ path: values.captures + '/' + lang + '-row.png', animations: 'disabled' });
  await page.keyboard.press('ArrowRight');
  await expect(follow).toBeFocused();
  await expect(follow).toBeChecked();
  await page.screenshot({ path: values.captures + '/' + lang + '-open.png', animations: 'disabled' });
}

async function capture() {
  const { page, context } = await prepare({ setting: 'on', record: true });
  const video = page.video();
  try {
    await gestures(page, () => page.screenshot({ path: values.captures + '/drawer.png' }));
    await profile(page).focus();
    await page.keyboard.press('Enter');
    const koreanRow = await focusMotionRow(page, /^움직임 /);
    await expect(koreanRow).toHaveAccessibleName('움직임 켜기');
    const follow = page.getByRole('menuitemradio', { name: '컴퓨터 설정 따르기' });
    const on = page.getByRole('menuitemradio', { name: '움직임 켜기' });
    await page.keyboard.press('ArrowRight');
    await expect(follow).toBeFocused();
    await expect(on).toBeChecked();
    await page.keyboard.press('Space');
    await expect(follow).toBeChecked();
    await expect(koreanRow).toHaveAccessibleName('움직임 컴퓨터 설정');
    await captureMotionMenu(page, { lang: 'ko', row: koreanRow, follow });
    await page.keyboard.press('ArrowDown');
    await expect(on).toBeFocused();
    await page.keyboard.press('Space');
    await expect(on).toBeChecked();
    await expect(koreanRow).toHaveAccessibleName('움직임 켜기');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(profile(page)).toBeFocused();
    await page.keyboard.press('Enter');
    await page.getByRole('menuitem', { name: /English/ }).click();
    const englishRow = await focusMotionRow(page, /^Motion /);
    await expect(englishRow).toHaveAccessibleName('Motion On');
    const englishFollow = page.getByRole('menuitemradio', { name: 'Follow computer setting' });
    await page.keyboard.press('ArrowRight');
    await expect(englishFollow).toBeFocused();
    await page.keyboard.press('Space');
    await expect(englishFollow).toBeChecked();
    await expect(englishRow).toHaveAccessibleName('Motion Computer setting');
    await captureMotionMenu(page, { lang: 'en', row: englishRow, follow: englishFollow });
    const reduce = page.getByRole('menuitemradio', { name: 'Reduce motion' });
    await page.keyboard.press('End');
    await expect(reduce).toBeFocused();
    await page.keyboard.press('Space');
    await expect(reduce).toHaveAttribute('aria-checked', 'true');
    await page.screenshot({ path: values.captures + '/reduced.png' });
    await page.reload();
    await profile(page).click();
    await page.getByRole('menuitem', { name: 'Motion Reduced', exact: true }).click();
    await expect(reduce).toHaveAttribute('aria-checked', 'true');
  } finally {
    await context.close();
  }
  await video.saveAs(values.captures + '/calm.webm');
}

try {
  if (values.captures) await capture();
  else {
    const rows = [], blocks = [];
    for (const cpu of [1, 4]) for (const reduced of [false, true]) {
      for (;;) {
        const start = loadavg();
        if (start[0] > 6) {
          console.error('Waiting for host', start);
          await wait(30_000);
          continue;
        }
        const runs = [];
        for (let i = 0; i < repetitions; i++) runs.push(await measure(cpu, reduced));
        const end = loadavg();
        blocks.push({ cpu, reduced, start, end, runs });
        console.error('Block', { cpu, reduced, start, end });
        if (values.output) await writeFile(values.output, JSON.stringify(blocks, null, 2));
        if (end[0] > 6) continue;
        const frames = runs.flatMap(run => run.frames).sort((a, b) => a - b);
        rows.push({ cpu, motion: reduced ? 'reduce' : 'on', runs: repetitions,
          loadStart: start[0], loadEnd: end[0], frameP95Ms: frames[Math.floor(frames.length * .95)],
          longTasks: runs.reduce((sum, run) => sum + run.tasks.length, 0),
          tasksByRun: runs.map(run => run.tasks.length).join('/') });
        break;
      }
    }
    console.table(rows);
  }
} finally {
  await browser?.close();
}
