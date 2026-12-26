import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { requireSafeRealDatabaseEnv } from './database-safety';
import { evidence, expect, mainHeading, test } from './support';

type Snapshot = { values: Record<string, unknown>; importedAt: string | null };
const userState = resolve(import.meta.dirname, '../test-results-real/auth/user.json');

/** The public HTTP port only (ADR-0098): what the person's account holds on the server. */
async function serverPreferences(page: Page): Promise<Snapshot> {
  const response = await page.request.get('/api/v1/platform/preferences');
  expect(response.status()).toBe(200);
  const body = await response.json() as { outcome: string; data: Snapshot };
  expect(body.outcome).toBe('ok');
  return body.data;
}

async function accountId(page: Page): Promise<string> {
  const response = await page.request.get('/api/v1/platform/bootstrap');
  expect(response.status()).toBe(200);
  const body = await response.json() as { session: { user: { id: string } } };
  expect(body.session.user.id).toBeTruthy();
  return body.session.user.id;
}

/** Writes preferences to the person's account as the app does: the session cookie and the CSRF token of the bootstrap answer. */
async function storePreferences(page: Page, set: Record<string, unknown>): Promise<void> {
  const bootstrap = await page.request.get('/api/v1/platform/bootstrap');
  expect(bootstrap.status()).toBe(200);
  const { csrfToken } = await bootstrap.json() as { csrfToken: string };
  const response = await page.request.post('/api/v1/platform/preferences/patch', { headers: { 'x-csrf-token': csrfToken }, data: { set } });
  expect(response.status()).toBe(200);
  expect((await response.json() as { outcome: string }).outcome).toBe('ok');
}

/** Writes one theme to the person's account as the app does: the session cookie and the CSRF token of the bootstrap answer. */
const storeTheme = (page: Page, theme: unknown): Promise<void> => storePreferences(page, { theme });

const SETTINGS = {
  ko: { menu: '사용자 메뉴', window: '개인 설정', language: '언어', back: '돌아가기' },
  en: { menu: 'User menu', window: 'Personal settings', language: 'Language', back: 'Back' },
} as const;
type Lang = keyof typeof SETTINGS;

const settingsWindow = (page: Page, lang: Lang) => page.getByRole('dialog', { name: SETTINGS[lang].window, exact: true });

async function openSettings(page: Page, lang: Lang): Promise<Locator> {
  await page.getByRole('button', { name: SETTINGS[lang].menu }).click();
  await page.getByRole('menuitem', { name: SETTINGS[lang].window, exact: true }).click();
  const dialog = settingsWindow(page, lang);
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Changes the language in the window and closes it. The window is in the new language as soon as the choice is made. */
async function changeLanguage(page: Page, from: Lang, to: Lang): Promise<void> {
  const dialog = await openSettings(page, from);
  await dialog.getByRole('radiogroup', { name: SETTINGS[from].language, exact: true })
    .getByRole('radio', { name: to === 'ko' ? '한국어' : 'English', exact: true }).click();
  const changed = settingsWindow(page, to);
  await changed.getByRole('button', { name: SETTINGS[to].back, exact: true }).click();
  await expect(changed).toBeHidden();
}

const themeCard = (dialog: Locator, name: string) => dialog.getByRole('radiogroup', { name: '화면 테마', exact: true }).getByRole('radio', { name, exact: true });
const motionOption = (dialog: Locator, name: string) => dialog.getByRole('radiogroup', { name: '움직임', exact: true }).getByRole('radio', { name, exact: true });

const tableKey = (raw: string) => `columns:h1_${createHash('sha256').update(raw, 'utf8').digest('hex')}`;

// Isolate only these accounts' preferences so prior real-suite mounts do not acknowledge this import.
function clearPreferences(adminId: string, userId: string): void {
  const database = requireSafeRealDatabaseEnv();
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (![adminId, userId, database.workspaceId].every(id => uuid.test(id))) {
    throw new Error('Preference cleanup requires UUID account and workspace IDs.');
  }
  const result = spawnSync('psql', [
    '-X', '-h', database.migrate.host, '-p', String(database.migrate.port),
    '-U', database.migrate.username, '-d', database.migrate.database,
    '-v', 'ON_ERROR_STOP=1', '-c',
    `DELETE FROM platform.preferences WHERE workspace_id = '${database.workspaceId}' AND actor_id IN ('${adminId}', '${userId}')`,
  ], {
    encoding: 'utf8',
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG'))),
      PGHOSTADDR: '127.0.0.1',
      PGPASSWORD: database.migrate.password,
      PGSERVICEFILE: '/dev/null',
    },
  });
  if (result.error || result.status !== 0) {
    const detail = result.stderr?.trim().slice(0, 500) || result.error?.message;
    throw new Error(`Could not clear preferences in ${database.database}; psql exit ${result.status ?? 'unknown'}${detail ? `: ${detail}` : ''}.`);
  }
}

test.describe('사용자 설정 서버 영속화 (#1104)', () => {
  test('첫 가져오기, 새로고침, 계정 분리와 재가져오기 방지', async ({ page, browser, baseURL }) => {
    const other = await browser.newContext({ storageState: userState, baseURL });
    let accountIds: [string, string] | undefined;
    try {
      const otherPage = await other.newPage();
      const adminId = await accountId(page);
      const userId = await accountId(otherPage);
      expect(userId).not.toBe(adminId);
      accountIds = [adminId, userId];
      clearPreferences(...accountIds);
      expect((await serverPreferences(page)).importedAt).toBeNull();

      const table = { sizing: { name: 200 }, visibility: {}, pinning: { left: [], right: [] } };
      const rawTable = JSON.stringify(table);
      const rawKey = 'platform:table:e2e-seeded';
      const ambiguousKey = 'equipment-master:columns:v1';
      const otherFavoritesKey = `platform:favorites:${userId}`;
      const otherFavorites = JSON.stringify(['must-not-move']);
      await page.addInitScript(({ rawKey, ambiguousKey, rawTable, otherFavoritesKey, otherFavorites }) => {
        if (localStorage.getItem('platform:seeded-1104')) return;
        localStorage.setItem('platform:seeded-1104', '1');
        localStorage.setItem(rawKey, rawTable);
        localStorage.setItem(ambiguousKey, rawTable);
        localStorage.setItem('platform:lang', 'en');
        localStorage.setItem(otherFavoritesKey, otherFavorites);
      }, { rawKey, ambiguousKey, rawTable, otherFavoritesKey, otherFavorites });
      await page.goto('/home');
      await expect(mainHeading(page)).toBeVisible();
      await expect.poll(async () => (await serverPreferences(page)).importedAt).not.toBeNull();
      const imported = await serverPreferences(page);
      expect(imported.values[tableKey(rawKey)]).toEqual(table);
      expect(imported.values[tableKey(ambiguousKey)]).toBeUndefined();
      expect(imported.values.lang).toBe('en');
      expect(imported.values.favorites).toBeUndefined();
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      expect(await page.evaluate(keys => keys.map(key => localStorage.getItem(key)), [rawKey, ambiguousKey, 'platform:lang', otherFavoritesKey]))
        .toEqual([rawTable, rawTable, 'en', otherFavorites]);

      // An actual UI write establishes an admin value distinct from the other account.
      await changeLanguage(page, 'en', 'ko');
      await expect(page.locator('html')).toHaveAttribute('lang', 'ko');
      await expect.poll(async () => (await serverPreferences(page)).values.lang).toBe('ko');

      await otherPage.goto('/home');
      await expect(mainHeading(otherPage)).toBeVisible();
      await expect.poll(async () => (await serverPreferences(otherPage)).importedAt).not.toBeNull();
      const otherLang = (await serverPreferences(otherPage)).values.lang;
      if (otherLang !== 'en') {
        await expect(otherPage.locator('html')).toHaveAttribute('lang', 'ko');
        await changeLanguage(otherPage, 'ko', 'en');
      }
      await expect.poll(async () => (await serverPreferences(otherPage)).values.lang).toBe('en');
      await expect.poll(async () => (await serverPreferences(page)).values.lang).toBe('ko');
      await otherPage.reload();
      await expect(otherPage.locator('html')).toHaveAttribute('lang', 'en');
      await expect(otherPage.getByRole('button', { name: 'User menu' })).toBeVisible();
      expect((await serverPreferences(otherPage)).values.lang).toBe('en');

      // The changed record is deliberately retained, but the acknowledged server value must not change.
      const changedTable = JSON.stringify({ ...table, sizing: { name: 350 } });
      await page.evaluate(({ rawKey, changedTable }) => localStorage.setItem(rawKey, changedTable), { rawKey, changedTable });
      await page.reload();
      await expect(mainHeading(page)).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('lang', 'ko');
      await expect(page.getByRole('button', { name: '사용자 메뉴' })).toBeVisible();
      const reloaded = await serverPreferences(page);
      expect(reloaded.importedAt).toBe(imported.importedAt);
      expect(reloaded.values[tableKey(rawKey)]).toEqual(table);
      expect(reloaded.values.lang).toBe('ko');
      expect(await page.evaluate(keys => keys.map(key => localStorage.getItem(key)), [rawKey, ambiguousKey, 'platform:lang', otherFavoritesKey]))
        .toEqual([changedTable, rawTable, 'en', otherFavorites]);
      expect((await serverPreferences(otherPage)).values.lang).toBe('en');
    } finally {
      await Promise.all([page.context().close(), other.close()]);
      if (accountIds) clearPreferences(...accountIds);
    }
  });

  test('계정 테마를 창에서 바꾸면 차트 색은 남고 다른 계정은 그대로다 (#4648)', async ({ page, browser, baseURL }, testInfo) => {
    const other = await browser.newContext({ storageState: userState, baseURL });
    let accountIds: [string, string] | undefined;
    try {
      const otherPage = await other.newPage();
      const adminId = await accountId(page);
      const userId = await accountId(otherPage);
      expect(userId).not.toBe(adminId);
      accountIds = [adminId, userId];
      clearPreferences(...accountIds);

      const chart = { series: ['#635bce', '#0f766e'], grid: { line: '#d4d4d8', width: 1 } };
      await storeTheme(page, { version: 1, from: 'green', chart });
      await storeTheme(otherPage, 'green');
      expect((await serverPreferences(page)).values.theme).toEqual({ version: 1, from: 'green', chart });
      expect((await serverPreferences(otherPage)).values.theme).toBe('green');

      const root = page.locator('html');
      const otherRoot = otherPage.locator('html');
      await otherPage.goto('/home');
      await expect(mainHeading(otherPage)).toBeVisible();
      await expect(otherRoot).toHaveAttribute('data-theme', 'green');

      await page.goto('/home');
      await expect(mainHeading(page)).toBeVisible();
      await expect(root).toHaveAttribute('data-theme', 'green');
      const dialog = await openSettings(page, 'ko');
      await expect(themeCard(dialog, '그린')).toBeChecked();
      const saved = page.waitForResponse(response => {
        const request = response.request();
        if (new URL(response.url()).pathname !== '/api/v1/platform/preferences/patch' || request.method() !== 'POST') return false;
        const body = request.postDataJSON() as { set?: Record<string, unknown> } | null;
        return body?.set?.theme !== undefined;
      });
      await themeCard(dialog, '퍼플').click();
      const answer = await saved;
      expect(answer.status()).toBe(200);
      expect((await answer.json() as { outcome: string }).outcome).toBe('ok');
      await expect(themeCard(dialog, '퍼플')).toBeChecked();
      await expect(root).toHaveAttribute('data-theme', 'violet');
      expect((await serverPreferences(page)).values.theme).toEqual({ version: 1, from: 'violet', chart });
      await evidence(page, testInfo, 'account-theme-violet');

      // The next first paint reads this browser copy, which takes only what the server confirmed.
      await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('platform:theme-last') ?? 'null') as unknown))
        .toEqual({ user: adminId, theme: 'violet' });

      // This suite serves the app from the dev server, which has no first-paint script (`apps/platform-web/scripts/last-theme.ts`). The first
      // paint seen here is the app's own: the account's answer is held back, so only the browser copy can make it violet. The window is part
      // of the address, so the reload opens it again.
      let release = () => {};
      const held = new Promise<void>(done => { release = done; });
      const readPath = '**/api/v1/platform/preferences';
      await page.route(readPath, async route => { await held; await route.continue(); });
      try {
        await page.reload();
        await expect(dialog.getByText('저장된 테마를 불러오는 중입니다.', { exact: true })).toBeVisible();
        await expect(root).toHaveAttribute('data-theme', 'violet');
      } finally {
        release();
      }
      await expect(themeCard(dialog, '퍼플')).toBeEnabled();
      await expect(themeCard(dialog, '퍼플')).toBeChecked();
      await expect(root).toHaveAttribute('data-theme', 'violet');

      expect((await serverPreferences(otherPage)).values.theme).toBe('green');
      await otherPage.reload();
      await expect(mainHeading(otherPage)).toBeVisible();
      await expect(themeCard(await openSettings(otherPage, 'ko'), '그린')).toBeChecked();
      await expect(otherRoot).toHaveAttribute('data-theme', 'green');
    } finally {
      await Promise.all([page.context().close(), other.close()]);
      if (accountIds) clearPreferences(...accountIds);
    }
  });

  test('실서버가 저장을 거절하면 항목 옆에서만 알리고 창을 닫으면 항목 이름 토스트 둘이 뜬다 (#4783)', async ({ page }, testInfo) => {
    let adminId: string | undefined;
    const patchPath = '**/api/v1/platform/preferences/patch';
    try {
      adminId = await accountId(page);
      clearPreferences(adminId, adminId);
      await storePreferences(page, { motion: 'on', theme: 'green' });
      expect((await serverPreferences(page)).values).toMatchObject({ motion: 'on', theme: 'green' });

      const root = page.locator('html');
      const toastRegion = page.getByRole('region', { name: '알림', exact: true });
      await page.goto('/home');
      await expect(mainHeading(page)).toBeVisible();
      await expect(root).toHaveAttribute('data-theme', 'green');

      const dialog = await openSettings(page, 'ko');
      await expect(motionOption(dialog, '움직임 켜기')).toBeChecked();
      await expect(themeCard(dialog, '그린')).toBeChecked();

      // Forward every patch to the real server with an invalid preference key so the server itself rejects it (ADR-0098: HTTP 200 outcome `error`).
      await page.route(patchPath, async route => {
        await route.continue({ postData: JSON.stringify({ set: { invalid_key: true } }) });
      });

      const waitRefused = () => page.waitForResponse(response =>
        new URL(response.url()).pathname === '/api/v1/platform/preferences/patch' && response.request().method() === 'POST',
      );

      const motionRefused = waitRefused();
      await motionOption(dialog, '움직임 줄이기').click();
      expect(((await (await motionRefused).json()) as { outcome: string }).outcome).toBe('error');
      const motionRegion = dialog.getByRole('region', { name: '움직임', exact: true });
      await expect(motionRegion.getByRole('alert')).toHaveCount(1);

      const themeRefused = waitRefused();
      await themeCard(dialog, '퍼플').click();
      expect(((await (await themeRefused).json()) as { outcome: string }).outcome).toBe('error');
      const themeRegion = dialog.getByRole('region', { name: '화면 테마', exact: true });
      await expect(themeRegion.getByRole('alert')).toHaveCount(1);
      await expect(themeRegion.getByRole('alert')).toContainText('«퍼플» 테마');
      await expect(motionRegion.getByRole('alert')).toHaveCount(1);
      await expect(toastRegion.getByRole('button')).toHaveCount(0);
      await expect(toastRegion.getByRole('note')).toHaveCount(0);
      await evidence(page, testInfo, 'settings-save-failed-alerts');

      await dialog.getByRole('button', { name: SETTINGS.ko.back, exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(toastRegion.getByRole('note')).toHaveCount(2);
      await expect(toastRegion.getByRole('note').filter({ hasText: '움직임' })).toHaveCount(1);
      await expect(toastRegion.getByRole('note').filter({ hasText: '화면 테마' })).toHaveCount(1);
      await evidence(page, testInfo, 'settings-save-failed-toasts');

      await page.unroute(patchPath);
      await page.reload();
      await expect(mainHeading(page)).toBeVisible();
      await expect(root).toHaveAttribute('data-theme', 'green');
      const reopened = await openSettings(page, 'ko');
      await expect(motionOption(reopened, '움직임 켜기')).toBeChecked();
      await expect(themeCard(reopened, '그린')).toBeChecked();
      await expect(reopened.getByRole('alert')).toHaveCount(0);
      expect((await serverPreferences(page)).values).toMatchObject({ motion: 'on', theme: 'green' });
      await evidence(page, testInfo, 'settings-save-failed-after-reload');
    } finally {
      await page.unroute(patchPath).catch(() => undefined);
      await page.context().close();
      if (adminId) clearPreferences(adminId, adminId);
    }
  });
});
