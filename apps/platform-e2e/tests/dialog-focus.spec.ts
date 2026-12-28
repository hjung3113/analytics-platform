import { expect, test } from './origin-guard';
import { evidence, signInAs } from './support';
import type { Page } from '@playwright/test';

type Gate = { arm(): void; waiting(name: 'comments' | 'delete'): boolean; release(name: 'comments' | 'delete'): void };
const gate = (page: Page) => ({
  arm: () => page.evaluate(() => (window as unknown as { __gate: Gate }).__gate.arm()),
  waiting: (name: 'comments' | 'delete') => page.evaluate(key => (window as unknown as { __gate: Gate }).__gate.waiting(key), name),
  release: (name: 'comments' | 'delete') => page.evaluate(key => (window as unknown as { __gate: Gate }).__gate.release(key), name),
});
const ARRIVED = '합성 도착 확인 댓글';

/** Holds the comment list and the file delete from `arm()` until each is released; the first held list carries a comment to recognise it by. */
async function holdAnswers(page: Page) {
  await page.addInitScript(arrived => {
    type Input = { params?: { categories?: string[]; cursor?: string } };
    type Endpoint = { spec: { id: string }; handle(input: Input): unknown };
    type Action = Endpoint & { handleAsync?: (input: Input) => Promise<unknown> };
    type Row = { kind: string; body?: string; bodyRichContent?: unknown };
    let armed = false;
    const held = new Map<string, () => void>();
    const wait = (name: string) => new Promise<void>(resolve => { held.set(name, resolve); });
    Object.assign(window, {
      __gate: {
        arm() { armed = true; },
        waiting: (name: string) => held.has(name),
        release(name: string) { armed = false; held.get(name)?.(); held.delete(name); },
      },
      __apE2E: { endpoints(endpoints: Endpoint[], actions: Action[]) {
        const activity = endpoints.find(row => row.spec.id === 'logLifecycle.validationIssueActivity')!;
        const read = activity.handle;
        activity.handle = async input => {
          const page = await read(input) as { rows: Row[] } | null;
          const comments = input.params?.categories?.join() === 'comment' && !input.params.cursor;
          if (!armed || !comments || !page || held.has('comments')) return page;
          await wait('comments');
          const at = page.rows.findIndex(row => row.kind === 'comment');
          return { ...page, rows: page.rows.map((row, index) => index === at ? { ...row, body: arrived, bodyRichContent: null } : row) };
        };
        const remove = actions.find(row => row.spec.id === 'logLifecycle.validationIssueDeleteFile')!;
        const write = remove.handle;
        remove.handleAsync = async input => {
          await wait('delete');
          return write(input);
        };
      } },
    });
  }, ARRIVED);
}

/** jsdom keeps focus on a disabled button, so only a browser shows where it goes (#4968, docs §26). */
test('서랍에서 연 확인 대화상자는 버튼이 처리 중이고 뒤의 서랍 내용이 바뀌어도 초점을 가진다', async ({ page }, testInfo) => {
  await signInAs(page, 'admin');
  await holdAnswers(page);
  await page.goto('/log-dev/log-model-round/14470000-0000-4000-8000-000000000101/14470000-0000-4000-8000-000000000201');
  await page.getByRole('region', { name: '사람 등록 항목' }).getByRole('button', { name: '종료 이벤트 순서 확인 필요' }).click();
  const drawer = page.getByRole('dialog', { name: /VI-1.*종료 이벤트 순서 확인 필요/ });
  const files = drawer.getByRole('region', { name: '첨부', exact: true });
  const activity = drawer.getByRole('region', { name: '대화', exact: true });
  const remove = files.getByRole('button', { name: 'synthetic-sample-01.log 삭제' });
  await expect(remove).toBeEnabled();
  await expect(drawer.locator('[aria-busy="true"]')).toHaveCount(0);

  const answers = gate(page);
  await answers.arm();
  await activity.getByRole('radio').nth(1).click();
  await expect.poll(() => answers.waiting('comments')).toBe(true);
  await remove.click();
  const dialog = page.getByRole('dialog', { name: '파일 삭제' });
  await dialog.getByRole('textbox', { name: /^사유/ }).fill('다른 항목');
  const confirm = dialog.getByRole('button', { name: '삭제', exact: true });
  await confirm.press('Enter');
  await expect(confirm).toBeDisabled();
  await expect.poll(() => answers.waiting('delete')).toBe(true);
  const inDialog = () => dialog.evaluate(node => node.contains(document.activeElement));
  await expect.poll(inDialog).toBe(true);

  // The open dialog hides the drawer from roles, so its content is read by text.
  await expect(page.getByText(ARRIVED)).toHaveCount(0);
  await answers.release('comments');
  await expect(page.getByText(ARRIVED)).toHaveCount(1);
  await expect(dialog).toBeVisible();
  expect(await inDialog()).toBe(true);
  await evidence(page, testInfo, 'dialog-focus-pending');

  await answers.release('delete');
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => drawer.evaluate(node => node.contains(document.activeElement))).toBe(true);
});
