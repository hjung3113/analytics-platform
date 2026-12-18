import type { Page } from '@playwright/test';
import { railSection } from './contract-helpers';
import { expect, foreignRequests, test } from './origin-guard';
import { evidence, expectScopeValid, mainHeading, queryBar, signInAs } from './support';

const PATH = '/mars/hw-time';
const LEGACY = PATH + '?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-24T00:00:00&to=2026-09-26T00:00:00';
const SHORT = /\/mars\/hw-time\?s=[0-9A-Za-z]{16}$/;
const MOCK_ADDRESS_ENDPOINT = '/__mock/address-states';
const HW_TIME_WORKSPACE = 'HW Time 분석 영역';
const EQUIPMENT = [
  'PHOTO0103', 'PHOTO0105', 'PHOTO0106', 'PHOTO0107', 'PHOTO0111', 'PHOTO0114',
  'PHOTO0116', 'PHOTO0119', 'ETCH0122', 'ETCH0123', 'ETCH0125', 'ETCH0128',
];
const EQUIPMENT_VIEW = LEGACY + '&roomNames=ETCH&' + new URLSearchParams(EQUIPMENT.map(id => ['selectedEquipmentIds', id])).toString();

async function copyAddress(page: Page) {
  await expect(page.getByRole('region', { name: HW_TIME_WORKSPACE, exact: true })).toBeVisible();
  await queryBar(page).getByRole('button', { name: '조회 조건 동작', exact: true }).click();
  await page.getByRole('menuitem', { name: '주소 복사', exact: true }).click();
  await expect(page.locator('[data-toast-item]').getByText('주소를 복사했습니다.')).toBeVisible();
  return page.evaluate(() => navigator.clipboard.readText());
}

test.describe('short state addresses', () => {
  test.beforeEach(async ({ page }) => { await signInAs(page, 'engineer'); });

  test('restores HW Time comparison and a detached distribution from the short address in a fresh browser context', async ({ browser, context, page, baseURL }, testInfo) => {
    if (!baseURL) throw new Error('Expected the configured mock origin');
    const legacy = PATH + '?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-12-03T00:00:00&to=2026-12-11T00:00:00&moduleType=PM&drillMotion=Pump&drillModule=PM1&trendRange=12-03/12-04';
    const source = 'PHOTO0103/PM/PM1/Pump';
    const peer = 'PHOTO0105/PM/PM1/Pump';
    const comparisons = new URLSearchParams([['compareSource', source], ['compareSource', peer], ['compareActive', peer]]);
    const compare = (tab: Page) => tab.getByRole('region', { name: '다른 설비와 비교', exact: true });
    const trend = (tab: Page) => tab.locator('[data-dock-panel="default-trend"]');
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto(`${legacy}&${comparisons}`);
    await expect(page).toHaveURL(SHORT);
    const linked = page.url();
    await trend(page).getByRole('button', { name: '구간 분포 연결됨', exact: true }).click();
    await expect(trend(page).getByRole('button', { name: '구간 분포 연결 해제됨', exact: true })).toBeVisible();
    await expect(page).not.toHaveURL(linked);
    const copied = await copyAddress(page);
    expect(copied).toMatch(SHORT);
    const recipient = await browser.newContext({ baseURL, viewport: page.viewportSize(), locale: 'ko-KR' });
    const seen: string[] = [];
    recipient.on('request', request => { seen.push(request.url()); });
    try {
      const arrival = await recipient.newPage();
      await signInAs(arrival, 'engineer');
      const id = new URL(copied).searchParams.get('s');
      const open = arrival.waitForResponse(response => {
        if (new URL(response.url()).pathname !== MOCK_ADDRESS_ENDPOINT) return false;
        const command = response.request().postDataJSON();
        return command?.op === 'open' && command.id === id;
      });
      await arrival.goto(copied);
      expect((await open).ok()).toBe(true);
      await expect(arrival).toHaveURL(copied);
      const tabs = compare(arrival).getByRole('tab');
      await expect(tabs).toHaveCount(2);
      await expect(tabs.nth(0)).toHaveAccessibleName('PHOTO0103 · PM1 · Pump');
      await expect(tabs.nth(1)).toHaveAccessibleName('PHOTO0105 · PM1 · Pump');
      await expect(compare(arrival).getByRole('tab', { selected: true })).toHaveAccessibleName('PHOTO0105 · PM1 · Pump');
      await expect(trend(arrival).getByRole('button', { name: '구간 분포 연결 해제됨', exact: true })).toBeVisible();
      const excluded = (id: string) => arrival.locator(`[data-dock-panel="${id}"]`).getByText(/^선택 미적용/);
      await expect(excluded('motion-distribution')).toHaveText('선택 미적용 · 구간 분포의 연결이 해제돼 있습니다.');
      await expect(arrival.locator('[data-dock-panel="motion-breakdown"]')).toHaveAttribute('data-dock-visible', 'true');
      await expect(excluded('motion-breakdown')).toHaveCount(0);
      await expect(arrival.getByRole('region', { name: '분석 선택 요약' })).toContainText(/2026-12-03 → 2026-12-04 · [\d,]+회차/);
      await evidence(arrival, testInfo, '4061-state-address-restores-workbench');
    } finally {
      await recipient.close();
      expect(foreignRequests(seen, baseURL)).toEqual([]);
    }
  });

  test('menu navigation writes an id that survives refresh and Back/Forward', async ({ page }, testInfo) => {
    await page.goto(LEGACY);
    await expect(page).toHaveURL(SHORT);
    await expect(page.getByRole('region', { name: HW_TIME_WORKSPACE })).toBeVisible();
    const start = page.url();
    await railSection(page, '설비관리').click();
    await expect(page).toHaveURL(/\/mars\/equipment-master\?s=[0-9A-Za-z]{16}$/);
    const destination = page.url();
    await page.reload();
    await expect(mainHeading(page)).toHaveText('설비 마스터');
    await expect(page).toHaveURL(destination);
    await page.goBack();
    await expect(page.getByRole('region', { name: HW_TIME_WORKSPACE })).toBeVisible();
    await expect(page).toHaveURL(start);
    await page.goForward();
    await expect(mainHeading(page)).toHaveText('설비 마스터');
    await expect(page).toHaveURL(destination);
    await evidence(page, testInfo, 'state-address-forward');
  });

  test('an unknown id shows the unavailable screen with a menu fallback', async ({ page }, testInfo) => {
    await page.goto(PATH + '?s=AAAAAAAAAAAAAAAA');
    const main = page.getByRole('main');
    await expect(main.getByText('이 공유 링크는 열 수 없습니다.')).toBeVisible();
    const fallback = main.getByRole('button', { name: '조건 없이 메뉴 열기' });
    await expect(fallback).toBeVisible();
    await evidence(page, testInfo, 'state-address-unavailable');
    await fallback.click();
    await expect(mainHeading(page)).toHaveText('HW Time');
    await expect(main.getByRole('button', { name: 'Scope 선택', exact: true })).toBeVisible();
    await expect(page).toHaveURL(url => url.pathname === PATH && url.searchParams.get('s') !== 'AAAAAAAAAAAAAAAA');
  });

  test('replaces a legacy address in place and keeps its fragment', async ({ page }, testInfo) => {
    await page.goto('/board');
    await page.goto(LEGACY + '#results');
    await expect(page).toHaveURL(/\/mars\/hw-time\?s=[0-9A-Za-z]{16}#results$/);
    await evidence(page, testInfo, 'state-address-legacy-rewrite');
    await page.goBack();
    await expect(page).toHaveURL(/\/board(?:\?|$)/);
  });

  test('copies the acknowledged short address and opens it in an isolated context of the same user', async ({ browser, context, page, baseURL }, testInfo) => {
    if (!baseURL) throw new Error('Expected the configured mock origin');
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto(LEGACY + '#results');
    await expect(page).toHaveURL(/\/mars\/hw-time\?s=[0-9A-Za-z]{16}#results$/);
    const copied = await copyAddress(page);
    expect(copied).toBe(page.url());
    await evidence(page, testInfo, 'state-address-copied');

    const recipient = await browser.newContext({ baseURL, viewport: page.viewportSize(), locale: 'ko-KR' });
    const seen: string[] = [];
    recipient.on('request', request => { seen.push(request.url()); });
    try {
      const arrival = await recipient.newPage();
      await signInAs(arrival, 'engineer');
      const open = arrival.waitForResponse(response => new URL(response.url()).pathname === MOCK_ADDRESS_ENDPOINT
        && response.request().postDataJSON()?.op === 'open');
      await arrival.goto(copied);
      expect((await open).ok()).toBe(true);
      await expect(arrival.getByRole('region', { name: HW_TIME_WORKSPACE })).toBeVisible();
      await expectScopeValid(arrival, 'MEM · 메모리');
      await expect(arrival).toHaveURL(copied);
      await evidence(arrival, testInfo, 'state-address-cold-open');
    } finally {
      await recipient.close();
      expect(foreignRequests(seen, baseURL)).toEqual([]);
    }
  });

  test('opens a stored legacy Round address in an isolated context before replacing the entry', async ({ browser, page, baseURL }) => {
    if (!baseURL) throw new Error('Expected the configured mock origin');
    const project = '14470000-0000-4000-8000-000000000101';
    const round = '14470000-0000-4000-8000-000000000201';
    const request = '14470000-0000-4000-8000-000000000301';
    const attempt = '14470000-0000-4000-8000-000000000401';
    const oldPath = '/log-dev/log-model-round/' + project + '/' + round;
    const target = '/log-dev/log-model-project/' + project;
    const stored = oldPath + '?' + new URLSearchParams({ v: '1', request, attempt, vfItem: 'VF-002' });
    const put = await page.request.post(MOCK_ADDRESS_ENDPOINT, {
      headers: { 'X-Mock-Actor': 'engineer' }, data: { op: 'put', href: stored },
    });
    expect(put.ok()).toBe(true);
    const result = await put.json();
    expect(result).toMatchObject({ ok: true, value: { id: expect.stringMatching(/^[0-9A-Za-z]{16}$/) } });
    const id: string = result.value.id;
    const recipient = await browser.newContext({ baseURL, viewport: page.viewportSize(), locale: 'ko-KR' });
    const seen: string[] = [];
    recipient.on('request', request => { seen.push(request.url()); });
    try {
      const arrival = await recipient.newPage();
      await signInAs(arrival, 'engineer');
      await arrival.goto('/board');
      const open = arrival.waitForResponse(response => {
        if (new URL(response.url()).pathname !== MOCK_ADDRESS_ENDPOINT) return false;
        const command = response.request().postDataJSON();
        return command?.op === 'open' && command.id === id;
      });
      await arrival.goto(oldPath + '?s=' + id + '#detail');
      expect(await (await open).json()).toEqual({ ok: true, value: { href: stored } });
      await expect(arrival).toHaveURL(url => url.pathname === target && url.hash === '#detail' && /^[0-9A-Za-z]{16}$/.test(url.searchParams.get('s') ?? ''));
      const verify = async () => {
        const drawer = arrival.getByRole('dialog', { name: 'VF-002', exact: true });
        await expect(drawer.getByRole('region', { name: '로그 검증 근거' })).toBeVisible();
        await expect(drawer.getByRole('region', { name: '속성' }).getByText('3차 · 시도 #1', { exact: true })).toBeVisible();
        await expect(arrival.getByRole('dialog')).toHaveCount(1);
      };
      await verify();
      await arrival.reload();
      await verify();
      expect(new URL(arrival.url()).hash).toBe('#detail');
      await arrival.goBack();
      await expect(arrival).toHaveURL(/\/board(?:\?|$)/);
    } finally {
      await recipient.close();
      expect(foreignRequests(seen, baseURL)).toEqual([]);
    }
  });

  test('measures the HW Time address flow on demand', async ({ browser, context, page, baseURL }, testInfo) => {
    test.skip(process.env.AP_ADDRESS_STATE_MEASURE !== '1', 'Opt-in timing and outbox measurement (#3366)');
    test.setTimeout(240_000);
    if (!baseURL) throw new Error('Expected the configured mock origin');
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const puts: string[] = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname !== MOCK_ADDRESS_ENDPOINT) return;
      const command = request.postDataJSON();
      if (command?.op === 'put') puts.push(command.id);
    });
    const writeMark = 'platform:state-address-commit';
    await page.addInitScript(mark => {
      for (const method of ['pushState', 'replaceState'] as const) {
        const write = history[method].bind(history);
        history[method] = (state, unused, url) => {
          const before = location.pathname + location.search;
          write(state, unused, url);
          if (location.pathname + location.search !== before && new URLSearchParams(location.search).has('s')) performance.mark(mark);
        };
      }
    }, writeMark);
    await page.goto(EQUIPMENT_VIEW);
    await expect(page).toHaveURL(SHORT);
    const shortHref = await copyAddress(page);
    await railSection(page, '설비관리').click();
    await expect(page).toHaveURL(/\/mars\/equipment-master\?s=[0-9A-Za-z]{16}$/);
    const finalId = new URL(page.url()).searchParams.get('s');
    await expect.poll(() => puts).toContain(finalId);
    const commits = await page.evaluate(mark => performance.getEntriesByName(mark).length, writeMark);
    const putCount = puts.length;

    const legacyOrigin: unknown = testInfo.project.metadata.legacyOrigin;
    if (typeof legacyOrigin !== 'string') throw new Error('Expected the configured v1 mock origin');
    const legacyHref = new URL(EQUIPMENT_VIEW, legacyOrigin).href;
    const timings = { v1: [] as number[], state: [] as number[] };
    for (let sample = 0; sample < 5; sample++) {
      for (const mode of ['v1', 'state'] as const) {
        const origin = mode === 'v1' ? legacyOrigin : baseURL;
        const cold = await browser.newContext({ baseURL: origin, viewport: page.viewportSize(), locale: 'ko-KR' });
        const seen: string[] = [];
        cold.on('request', request => { seen.push(request.url()); });
        try {
          const arrival = await cold.newPage();
          await signInAs(arrival, 'engineer');
          await arrival.goto(mode === 'v1' ? legacyHref : shortHref);
          if (mode === 'v1') await expect(arrival).toHaveURL(url => url.origin === legacyOrigin && !url.searchParams.has('s'));
          const firstQuery = await arrival.waitForFunction(() =>
            performance.getEntriesByName('platform:mock-menu-query')
              .find(entry => (entry as PerformanceMark).detail.endpoint.startsWith('hwTime.'))?.startTime);
          const elapsed = await firstQuery.jsonValue();
          if (elapsed === undefined) throw new Error('Expected the first HW Time query mark');
          timings[mode].push(elapsed);
        } finally {
          await cold.close();
          expect(foreignRequests(seen, origin)).toEqual([]);
        }
      }
    }
    const median = (values: number[]) => [...values].sort((a, b) => a - b)[2];
    await testInfo.attach('address-state-measurements', {
      contentType: 'application/json',
      body: JSON.stringify({ addressLength: { v1: legacyHref.length, state: shortHref.length }, commits, puts: putCount,
        coalescingRatio: commits / putCount, firstQueryMs: { ...timings, v1Median: median(timings.v1), stateMedian: median(timings.state) } }, null, 2),
    });
  });
});
