import { gzipSync } from 'node:zlib';
import { expect, test } from './origin-guard';
import { evidence, signInAs } from './support';

test('registers a model with the first day of logs and opens its workspace', async ({ page }, testInfo) => {
  await signInAs(page, 'admin');
  const modelId = '14470000-0000-4000-8000-000000000002';
  await page.goto(`/log-dev/log-models?modelId=${modelId}`);
  await page.getByRole('row', { name: /CLEAN-90/ }).getByRole('button', { name: '개발 건 만들기' }).click();
  await expect(page).toHaveURL(new RegExp(`[?&]register=${modelId}`));
  await expect(page.getByRole('heading', { name: '개발 건 등록' })).toBeVisible();
  await page.getByRole('button', { name: '다음', exact: true }).click();

  const files = Array.from({ length: 24 }, (_, hour) => `log-2026-11-03T${String(hour).padStart(2, '0')}.gz`);
  const compressed = Array.from(gzipSync('합성 시작\n합성 종료'));
  const transfer = await page.evaluateHandle(({ files, compressed }) => {
    const data = new DataTransfer();
    for (const name of files) data.items.add(new File([new Uint8Array(compressed)], name, { type: 'application/gzip' }));
    return data;
  }, { files, compressed });
  await page.getByRole('group', { name: '받은 로그 또는 폴더 끌어 놓기' }).dispatchEvent('drop', { dataTransfer: transfer });
  await transfer.dispose();

  await page.getByRole('button', { name: '다음', exact: true }).click();
  await expect(page.getByText('24개', { exact: true })).toBeVisible();
  await evidence(page, testInfo, 'registration-review');
  await page.getByRole('button', { name: '등록하고 자동 검증 시작' }).click();
  await expect(page).toHaveURL(/\/log-model-project\/[a-f0-9-]+/);
  await expect(page.getByRole('heading', { name: 'CLEAN-90 · 개발 건' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: '차수 목록' })).toHaveText('1차 열림');
  await page.getByRole('button', { name: '로그', exact: true }).click();
  await expect(page.getByRole('heading', { name: '1차 로그', exact: true })).toBeVisible();
  await expect(page.getByRole('table', { name: '차수 로그 파일' })).toContainText(files[0]!);
});
