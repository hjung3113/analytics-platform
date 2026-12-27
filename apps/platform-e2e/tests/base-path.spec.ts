/*
 * Built-app checks: the base-path deployment (06 §6.4) and the scripts a cold open requests (#4443).
 * They share this file because this run is the only E2E one that serves a production build (the others use the Vite dev server).
 *
 * Cold-open rule: a fresh context opening a path requests no script outside the allowed set, read from the build's Vite manifest
 * and `index.html` (no chunk count or hash is written here, and no file name but part 3's). Allowed:
 *  1. the entry chunk and its static imports: the app cannot start without them, so vendor and runtime chunks shared by all screens are here;
 *  2. the opened page's chunk with everything it imports, statically or dynamically: its own lazy sub-chunks may run on open;
 *  3. the first-paint theme script (#4639), which is no chunk of the app and so not in the manifest: the one script tag of the built
 *     `index.html` named `last-theme`. Any other script in the page still fails.
 * The walk stops at part 1 and never follows the entry's dynamic imports: they hold every screen and every shell part, so a screen
 * the user did not open, or a shell part this screen does not draw, contributes nothing. Neither path draws the module page frame or
 * the condition bar (#4436 downloaded both on every route). A path added here that draws one, or that loads a shell part on open,
 * must list it as a further root beside its page.
 */
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { liveContextActions } from './contract-helpers';
import { evidence, queryBar, signInAs } from './support';

const BASE = '/analytics-platform/demo';
const DETAIL = `${BASE}/bravo/metric-detail/cycle_time?v=1&version=3`;

type Manifest = Record<string, { file: string; isEntry?: boolean; imports?: string[]; dynamicImports?: string[] }>;

/** Part 3 of the rule above: the file of the page's one first-paint theme script. */
function themeScript(html: string): string {
  const sources = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map(match => match[1]!.replace(`${BASE}/`, ''));
  const found = sources.filter(file => /^assets\/last-theme-[\w-]+\.js$/.test(file));
  if (found.length !== 1) throw new Error(`index.html must have one last-theme script, found ${found.length}`);
  return found[0]!;
}

/** The files of the allowed set: parts 1 and 2 of the rule above. `page` is the page module's source path. */
function coldOpenScripts(manifest: Manifest, page: string): { allowed: Set<string>; pageFile: string } {
  const walk = (roots: string[], seen: Set<string>, dynamic: boolean) => {
    for (const key of roots) {
      if (seen.has(key)) continue;
      seen.add(key);
      const chunk = manifest[key]!;
      walk([...(chunk.imports ?? []), ...(dynamic ? chunk.dynamicImports ?? [] : [])], seen, dynamic);
    }
    return seen;
  };
  const entry = walk(Object.keys(manifest).filter(key => manifest[key]!.isEntry), new Set(), false);
  const pageKey = Object.keys(manifest).find(key => key.endsWith(`/${page}`));
  if (!pageKey) throw new Error(`the build manifest has no chunk for ${page}`);
  // Seeding `seen` with the entry closure is what stops the walk there.
  const all = walk([pageKey], new Set(entry), true);
  return { allowed: new Set([...all].map(key => manifest[key]!.file)), pageFile: manifest[pageKey]!.file };
}

for (const { path, heading, page: source } of [
  { path: '/home', heading: '플랫폼 홈', page: 'platform/home/src/pages/OperationsHome.tsx' },
  { path: '/survey', heading: '설문', page: 'platform/my-activity/src/pages/Surveys.tsx' },
]) {
  test(`a cold open of ${path} requests only the scripts it imports (#4443)`, async ({ page }) => {
    const built = (file: string) => readFileSync(new URL(`../../platform-web/dist/base-path/${file}`, import.meta.url), 'utf8');
    const { allowed, pageFile } = coldOpenScripts(JSON.parse(built('.vite/manifest.json')) as Manifest, source);
    allowed.add(themeScript(built('index.html')));
    const requested: string[] = [];
    page.on('request', request => {
      const { pathname } = new URL(request.url());
      if (pathname.endsWith('.js')) requested.push(pathname.replace(`${BASE}/`, ''));
    });
    await signInAs(page, 'engineer');
    await page.goto(BASE + path);
    await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
    await page.waitForLoadState('networkidle');
    // Without this the check would pass on a listener that saw nothing.
    expect(requested).toContain(pageFile);
    expect(requested.filter(file => !allowed.has(file)), 'scripts outside the opened screen\'s imports').toEqual([]);
  });
}

for (const outDir of ['base-path', 'base-path-state']) {
  test(`the ${outDir} build holds no browser test hook (#4451)`, () => {
    const root = join(import.meta.dirname, '../../platform-web/dist', outDir);
    const files = globSync('**/*.{js,html}', { cwd: root });
    expect(files.filter(file => file.endsWith('.js')).length, 'built scripts').toBeGreaterThan(0);
    expect(files.filter(file => file.endsWith('.html')), 'pages: no fixture page').toEqual(['index.html']);
    expect(files.filter(file => /__ap(?:E2E|Mock|UsageEvents)\b/.test(readFileSync(join(root, file), 'utf8'))), 'files with a hook').toEqual([]);
  });
}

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
