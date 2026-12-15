import { type Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { liveContextActions } from './contract-helpers';
import { evidence, queryBar, signInAs } from './support';

const BASE = '/analytics-platform/demo';
const DETAIL = `${BASE}/bravo/metric-detail/cycle_time?v=1&version=3`;

async function headerMore(page: Page) {
  const header = page.getByRole('main').locator('header').filter({ has: page.getByRole('heading', { level: 1 }) });
  await header.getByRole('button', { name: '더보기', exact: true }).click();
  const menu = page.getByRole('group', { name: '기타 페이지 동작' });
  await expect(menu).toBeVisible();
  return menu;
}

test.describe('하위 경로 배포 (06 §6.4)', () => {
  test('직접 딥링크·메뉴 이동·Back/Forward·href·링크 복사는 배포 base를 유지한다', async ({ page }, testInfo) => {
    await signInAs(page, 'engineer');
    await page.goto(DETAIL);
    const versionCopy = (await headerMore(page)).getByRole('button', { name: '버전 링크 복사', exact: true });
    await expect(versionCopy).toBeVisible();
    await versionCopy.click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(page.url());
    const catalog = (await headerMore(page)).getByRole('link', { name: '카탈로그', exact: true });
    await expect(catalog).toHaveAttribute('href', `${BASE}/bravo/metric-catalog?v=1`);
    await catalog.click();
    await expect(page).toHaveURL(new RegExp(`${BASE}/bravo/metric-catalog\\?v=1$`));
    await (await liveContextActions(page)).getByRole('button', { name: '현재 조건 공유', exact: true }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(page.url());
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${BASE}/bravo/metric-detail/cycle_time\\?v=1&version=3$`));
    await expect((await headerMore(page)).getByRole('button', { name: '버전 링크 복사', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.goForward();
    await expect(page).toHaveURL(new RegExp(`${BASE}/bravo/metric-catalog\\?v=1$`));
    await expect(page.getByRole('table', { name: '지표 카탈로그', exact: true })).toBeVisible();
    await evidence(page, testInfo, 'base-path-navigation');
  });
});

test('차트 카탈로그의 /demo/ 직접 kind 링크와 새로고침 (06 §16, #530)', async ({ page }, testInfo) => {
  await signInAs(page, 'engineer');
  await page.goto(`${BASE}/mars/chart-catalog?v=1&scopeId=MEM&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00&kind=pareto`);
  await expect(page.getByRole('heading', { name: '차트 카탈로그', level: 1 })).toBeVisible();
  await expect(page.getByRole('tab', { name: /^파레토 / })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('region', { name: '차트 작업 영역', exact: true }).getByRole('img')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('tab', { name: /^파레토 / })).toHaveAttribute('aria-selected', 'true');
  expect(new URL(page.url()).pathname).toBe(`${BASE}/mars/chart-catalog`);
  await evidence(page, testInfo, 'base-path-chart-catalog');
});

test('copies a short address from a static mock preview under its deployment base', async ({ page }, testInfo) => {
  const requests: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.endsWith('/__mock/address-states')) requests.push(request.url());
  });
  await signInAs(page, 'engineer');
  await page.goto(`${BASE}/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-24T00:00:00&to=2026-09-26T00:00:00`);
  await expect(page).toHaveURL(/\/analytics-platform\/demo\/mars\/hw-time\?s=[0-9A-Za-z]{16}$/);
  await expect(page.getByRole('region', { name: 'HW Time 분석 영역', exact: true })).toBeVisible();
  await queryBar(page).getByRole('button', { name: '조회 조건 동작', exact: true }).click();
  await page.getByRole('menuitem', { name: '주소 복사', exact: true }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText()), { timeout: 15_000 }).toBe(page.url());
  expect(requests).toEqual([]);
  const copied = page.url();
  await page.reload();
  await expect(page.getByRole('region', { name: 'HW Time 분석 영역', exact: true })).toBeVisible();
  await expect(page).toHaveURL(copied);
  await evidence(page, testInfo, 'base-path-state-preview');
});

test('legacy and canonical Round addresses and drawer copy keep the deployment base', async ({ page }) => {
  await signInAs(page, 'admin');
  const project = '14470000-0000-4000-8000-000000000101';
  const round = '14470000-0000-4000-8000-000000000201';
  const request = '14470000-0000-4000-8000-000000000301';
  const attempt = '14470000-0000-4000-8000-000000000401';
  const target = BASE + '/log-dev/log-model-project/' + project;
  const query = new URLSearchParams({ v: '1', request, attempt, vfItem: 'VF-002', returnTo: '//outside.invalid' });
  for (const legacy of [BASE + '/log/models/' + project + '/rounds/' + round, BASE + '/log-dev/log-model-round/' + project + '/' + round]) {
    await page.goto(legacy + '?' + query + '#detail');
    const drawer = page.getByRole('dialog', { name: 'VF-002', exact: true });
    await expect(drawer.getByRole('region', { name: '로그 검증 근거' })).toBeVisible();
    await expect(page).toHaveURL(url => url.pathname === target && url.hash === '#detail'
      && url.searchParams.get('round') === round && !url.searchParams.has('returnTo'));
    await drawer.getByRole('button', { name: '링크 복사', exact: true }).click();
    await expect.poll(async () => {
      const href = await page.evaluate(() => navigator.clipboard.readText());
      if (!href) return null;
      const copied = new URL(href);
      return { pathname: copied.pathname, ...Object.fromEntries(copied.searchParams) };
    }).toMatchObject({ pathname: target, round, request, attempt, vfItem: 'VF-002' });
    await page.goto(await page.evaluate(() => navigator.clipboard.readText()));
    await expect(drawer.getByRole('region', { name: '로그 검증 근거' })).toBeVisible();
  }
});
