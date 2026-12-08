import { expect, test } from './origin-guard';
import { signInAs } from './support';

/**
 * 로그 지식 허브 › 기술 Item 상세 on the shared item-detail frame (#3808). The mock answers `itemComment`, `itemAssess` and `itemActivity`
 * like the real server: a comment and an assessment change land in one activity stream, oldest first, without a reload.
 */
test.describe('기술 Item 상세 활동 (#3808)', () => {
  test('Item 열기 → 댓글 → 검증 상태 변경 → 활동에 댓글, 판단 변경 순서', async ({ page }) => {
    await signInAs(page, 'admin');
    await page.goto('/log/knowledge/items?q=KI-2');
    await page.getByRole('link', { name: 'KI-2', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: '로트 시작 이벤트 중복' })).toBeVisible();
    const activity = page.locator('[data-detail-region="activity"]');
    const entries = activity.getByRole('listitem');
    await expect(entries.first()).toBeVisible();

    const editor = activity.getByRole('textbox', { name: '댓글 작성' });
    await editor.click();
    await page.keyboard.type('E2E 댓글: 같은 현상 재확인');
    await activity.getByRole('button', { name: '댓글 남기기' }).click();
    await expect(entries.last()).toContainText('E2E 댓글: 같은 현상 재확인');

    const properties = page.locator('[data-detail-region="properties"]');
    await properties.getByRole('button', { name: '검증 상태 변경' }).click();
    const control = page.getByRole('group', { name: '검증 상태 변경' });
    await control.getByRole('radio', { name: '검증됨' }).click();
    await control.getByRole('textbox', { name: /^사유/ }).fill('E2E 재현 확인');
    await control.getByRole('button', { name: '검증됨' }).click();

    await expect(entries.last()).toContainText('E2E 재현 확인');
    const texts = await entries.allTextContents();
    expect(texts.at(-2)).toContain('E2E 댓글: 같은 현상 재확인');
    expect(texts.at(-1)).toContain('기술 검증 변경');
    expect(texts.at(-1)).toContain('검증됨');
  });
});
