import { expect, test } from '@playwright/test';

/**
 * `bootstrapHttpAdapter`'s default `timeoutMs` (30 s) plus a margin. The backend origin is a closed port: most hosts refuse it
 * at once and the screen shows in seconds, but some drop the connection (WSL2 mirrored networking), and then the screen
 * shows only when the bootstrap read times out (#3558).
 */
const BOOTSTRAP_TIMEOUT_MS = 30_000;
const SCREEN_WAIT_MS = BOOTSTRAP_TIMEOUT_MS + 10_000;

test('백엔드 연결 실패 화면에서 다시 시도를 안내한다', async ({ page }) => {
  test.setTimeout(SCREEN_WAIT_MS + 20_000);
  await page.goto('/home');
  await expect(page.getByText('서버에 연결할 수 없습니다', { exact: true })).toBeVisible({ timeout: SCREEN_WAIT_MS });
  await expect(page.getByRole('button', { name: '다시 시도' })).toBeVisible();
});
