import { expect, test } from './origin-guard';
import { signInAs } from './support';

/**
 * 로그 지식 허브 › 기술 Item 상세 on the shared item-detail frame (#3808). The mock answers `itemComment`, `itemAssess` and `itemActivity`
 * like the real server: a comment and an assessment change land in one activity stream, oldest first, without a reload. An Item with
 * files shows them in «첨부», names the cited one on its evidence row and offers the activity's 첨부 filter (#3808 f2).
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

  // #3808 f2: the mock seeds KI-8 with two files; its latest Revision cites rows 3–7 of the first.
  test('파일이 있는 Item: «첨부» 구획, 파일 근거 행, 활동의 «첨부» 필터', async ({ page }) => {
    await signInAs(page, 'admin');
    await page.goto('/log/knowledge/items?q=KI-8');
    await page.getByRole('link', { name: 'KI-8', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: '인터락 해제 순서' })).toBeVisible();
    const body = page.locator('[data-detail-region="body"]');
    await expect(body.getByRole('region', { name: '첨부' }).getByRole('listitem')).toHaveText([/chamber-pressure-rows\.csv/, /robot-handoff-trace\.log/]);
    const cited = body.getByRole('region', { name: '근거' }).getByRole('listitem').filter({ hasText: 'chamber-pressure-rows.csv' });
    await expect(cited).toContainText('3–7행');

    const activity = page.locator('[data-detail-region="activity"]');
    await activity.getByRole('radio', { name: '첨부' }).click();
    const entries = activity.getByRole('listitem');
    await expect(entries).toHaveCount(2);
    await expect(entries.first()).toContainText('첨부 추가');
    await expect(entries.first()).toContainText('chamber-pressure-rows.csv');
  });
});
