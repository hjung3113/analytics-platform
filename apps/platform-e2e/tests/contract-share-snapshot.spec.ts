import { expect, foreignRequests, test } from './origin-guard';
import { liveContextActions } from './contract-helpers';
import { evidence, mainHeading, signInAs } from './support';

const V1_SHARE_LIMIT = 4_000;
const EQUIPMENT_PATH = '/mars/equipment-master';
const UNKNOWN_SHARE = '/share/AAAAAAAAAAAAAAAA';
const UNAVAILABLE = '이 공유 링크는 열 수 없습니다.';
const SHORT_COPIED = '조건이 길어 짧은 링크로 복사했습니다.';
const SYNTHETIC_SELECTION_SIZE = 130;

test.describe('share snapshot', () => {
  test('copies a short link and restores the entire applied v1 state in another browser context', async ({ browser, context, page, baseURL }, testInfo) => {
    if (!baseURL) throw new Error('Expected the configured mock origin');
    const selection = Array.from({ length: SYNTHETIC_SELECTION_SIZE }, (_, index) => `SYNTH-EQP-${String(index).padStart(4, '0')}`);
    const applied = new URLSearchParams({
      v: '1', scopeId: 'MEM', from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00',
      roomNames: 'PHOTO',
    });
    for (const id of selection) applied.append('selectedEquipmentIds', id);
    const original = new URL(`${EQUIPMENT_PATH}?${applied}`, baseURL);
    expect(original.href.length).toBeGreaterThan(V1_SHARE_LIMIT);
    await signInAs(page, 'engineer');
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto(original.href);
    await expect(mainHeading(page)).toHaveText('설비 마스터');

    await (await liveContextActions(page)).getByRole('button', { name: '현재 조건 공유', exact: true }).click();
    const toast = page.locator('[data-toast-item]').getByText(SHORT_COPIED, { exact: false });
    await expect(toast).toBeVisible();
    const copied = new URL(await page.evaluate(() => navigator.clipboard.readText()));
    expect(copied.origin).toBe(original.origin);
    expect(copied.pathname).toMatch(/^\/share\/[0-9A-Za-z]{16}$/);
    expect(copied.search).toBe('');
    expect(new URL(page.url()).searchParams.getAll('selectedEquipmentIds')).toEqual(selection);
    await evidence(page, testInfo, 'share-short-toast');

    // The mock store is origin-local browser storage. Carry it into a fresh context to model the same mock workspace.
    const recipient = await browser.newContext({
      baseURL, storageState: await context.storageState(), viewport: page.viewportSize(),
    });
    const seen: string[] = [];
    recipient.on('request', request => { seen.push(request.url()); });
    try {
      const arrival = await recipient.newPage();
      await signInAs(arrival, 'admin');
      await arrival.mouse.move(0, 0);
      await arrival.goto(copied.href);
      const title = mainHeading(arrival);
      await expect(title).toHaveText('설비 마스터');
      await expect(title).toBeFocused();
      await expect(arrival.getByRole('tooltip')).toHaveCount(0);
      const restored = new URL(arrival.url());
      expect(restored.pathname).toBe(EQUIPMENT_PATH);
      expect(restored.searchParams.getAll('selectedEquipmentIds')).toEqual(selection);
      expect([...restored.searchParams].sort()).toEqual([...applied].sort());
      await expect(arrival.getByRole('main').getByText(/^공유된 조건입니다 · .+ 기준 · 내 권한으로 다시 조회했습니다\.$/)).toBeVisible();
      await evidence(arrival, testInfo, 'share-open-notice');
    } finally {
      await recipient.close();
      expect(foreignRequests(seen, baseURL), 'recipient requests to another origin (#2897)').toEqual([]);
    }
  });

  test('an unknown id shows only the unavailable state', async ({ page }, testInfo) => {
    await signInAs(page, 'engineer');
    await page.goto(UNKNOWN_SHARE);
    const main = page.getByRole('main');
    await expect(main.getByText(UNAVAILABLE)).toBeVisible();
    await expect(main.getByText('만료되었거나 폐기되었거나 권한이 없습니다.')).toBeVisible();
    await expect(main.getByRole('link', { name: '홈으로' })).toBeVisible();
    await expect(main.getByText(/AAAAAAAAAAAAAAAA|공유된 조건입니다/)).toHaveCount(0);
    expect(new URL(page.url()).pathname).toBe(UNKNOWN_SHARE);
    await evidence(page, testInfo, 'share-unavailable');
  });
});
