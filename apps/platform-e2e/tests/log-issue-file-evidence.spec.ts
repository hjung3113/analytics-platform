import { expect, test } from './origin-guard';
import { signInAs } from './support';

test.describe('사람 등록 항목 파일 첨부와 행 인용 (#3807)', () => {
  test('첨부 → 행 인용 → 댓글 → 관리자 삭제', async ({ page }) => {
    await signInAs(page, 'admin');
    await page.goto('/log-dev/log-model-round/14470000-0000-4000-8000-000000000101/14470000-0000-4000-8000-000000000201');
    await page.getByRole('region', { name: '사람 등록 항목' }).getByRole('button', { name: '종료 이벤트 순서 확인 필요' }).click();
    const drawer = page.getByRole('dialog', { name: /VI-1.*종료 이벤트 순서 확인 필요/ });
    const fileName = 'rows-0412.csv';
    const files = drawer.getByRole('region', { name: '첨부', exact: true });
    await expect(files.getByRole('button', { name: '파일 첨부' })).toBeEnabled();
    await files.locator('input[type=file]').setInputFiles({
      name: fileName, mimeType: 'text/csv', buffer: Buffer.from('time,value\na,1\nb,2\nc,3\nd,4\ne,5\nf,6'),
    });
    await files.getByRole('button', { name: `${fileName} 미리보기` }).click();
    const preview = page.getByRole('dialog', { name: fileName });
    await preview.getByRole('button', { name: '3행', exact: true }).click();
    await preview.getByRole('button', { name: '7행', exact: true }).click({ modifiers: ['Shift'] });
    await preview.getByRole('button', { name: '인용', exact: true }).click();

    const activity = drawer.getByRole('region', { name: '대화', exact: true });
    const chipName = `${fileName} · 3–7행`;
    await expect(activity.getByRole('button', { name: chipName })).toBeVisible();
    const comment = 'E2E: 검토한 행을 인용합니다.';
    await activity.getByRole('textbox', { name: '댓글 작성' }).fill(comment);
    await activity.getByRole('button', { name: '댓글 남기기' }).click();
    const entry = activity.getByRole('listitem').filter({ hasText: comment });
    await entry.getByRole('button', { name: chipName }).click();
    await expect(preview.getByText('3–7행 선택 (5행)')).toBeVisible();
    await expect(preview.getByRole('button', { name: '인용', exact: true })).toHaveCount(0);
    await preview.getByRole('button', { name: '닫기' }).click();

    await files.getByRole('button', { name: `${fileName} 삭제` }).click();
    const deletion = page.getByRole('dialog', { name: '파일 삭제' });
    const reason = '다른 항목에 올릴 파일';
    await deletion.getByRole('textbox', { name: /^사유/ }).fill(reason);
    await deletion.getByRole('button', { name: '삭제', exact: true }).click();
    await expect(activity.getByText(reason, { exact: true })).toBeVisible();
    await expect(files.getByRole('button', { name: 'synthetic-sample-01.log 미리보기' })).toBeVisible();
    await expect(files.getByText(fileName, { exact: true })).toHaveCount(0);
    await expect(entry).toContainText('삭제된 파일 · 3–7행');
    await expect(entry.getByRole('button', { name: /3–7행/ })).toHaveCount(0);
  });
});
