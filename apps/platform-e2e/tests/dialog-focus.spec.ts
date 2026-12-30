import { expect, test } from './origin-guard';
import { evidence, nextFrames, query, signInAs } from './support';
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

for (const key of ['Escape', 'F2', 'F3']) {
  test(`중첩 팝오버가 닫힐 때 바깥 대화상자에 포커스 링이 생기지 않는다 (${key})`, async ({ page }) => {
    await page.goto('/src/dev/fixtures/held-surfaces/index.html?scene=drawer');
    await page.getByRole('button', { name: 'SNTL-DRAWER-ACTION' }).click();
    const dialog = page.getByRole('dialog', { name: '초안 편집' });
    const trigger = dialog.getByRole('button', { name: '초안 도움말' });
    await trigger.press('Enter');
    const popup = page.getByText('SNTL-DRAFT-POPOVER', { exact: true });
    await expect(popup).toBeFocused();
    await trigger.evaluate(opener => {
      const node = opener.closest('[role=dialog]')!;
      const frames: boolean[] = [];
      const arrivals: string[] = [];
      const note = (event: FocusEvent) => {
        arrivals.push(event.target === node ? 'dialog' : (event.target as HTMLElement).textContent ?? '');
      };
      document.addEventListener('keydown', () => {
        document.addEventListener('focusin', note);
        const sample = () => {
          const style = getComputedStyle(node);
          frames.push(document.activeElement === node && style.outlineStyle !== 'none' && style.outlineWidth !== '0px');
          if (frames.length < 8 || document.activeElement !== opener) requestAnimationFrame(sample);
          else {
            document.removeEventListener('focusin', note);
            node.setAttribute('data-focus-frames', JSON.stringify({ frames, arrivals }));
          }
        };
        requestAnimationFrame(sample);
      }, { capture: true, once: true });
    });
    await page.keyboard.press(key);
    await expect(popup).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(dialog).toHaveAttribute('data-focus-frames', /./);
    const { frames, arrivals } = JSON.parse((await dialog.getAttribute('data-focus-frames'))!) as {
      frames: boolean[];
      arrivals: string[];
    };
    expect(frames).not.toContain(true);
    expect(arrivals).toEqual(['초안 도움말']);
  });
}

test('HW Time 선택 칩의 메뉴는 뒤로 간 뒤에도 방향키로 이동할 수 있다', async ({ page }, testInfo) => {
  await signInAs(page, 'engineer');
  await page.goto('/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-12-03T00:00:00&to=2026-12-11T00:00:00'
    + '&moduleType=PM&drillMotion=Pump&drillModule=PM1&pins=moduleMotions&motionEquipment=PHOTO0103&motionEquipment=PHOTO0105');
  await expect(page.getByRole('img', { name: '설비별 평균: 평균', exact: true })).toBeVisible();
  const chip = page.locator('[data-analysis-chip-action="motionEquipment"]');
  await page.getByRole('button', { name: '설비 PHOTO0103 외 1', exact: true }).press('Enter');
  const editor = page.getByRole('dialog', { name: '설비 PHOTO0103 외 1', exact: true });
  const equipment = editor.getByRole('checkbox', { name: 'PHOTO0103', exact: true });
  await expect(equipment).toBeChecked();
  await equipment.press('Space');
  await expect(equipment).not.toBeChecked();
  await editor.getByRole('button', { name: '적용', exact: true }).press('Enter');
  await expect(editor).toBeHidden();
  await expect.poll(() => query(page).getAll('motionEquipment')).toEqual(['PHOTO0105']);

  await chip.press('Enter');
  await expect(page.getByRole('menu')).toBeVisible();
  const other = page.getByRole('menuitem', { name: '다른 분석', exact: true });
  await other.focus();
  await expect(other).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('menu')).toHaveCount(2);
  await expect(page.getByRole('menuitem', { name: '설비 상세', exact: true })).toBeFocused();

  await page.goBack();
  await expect.poll(() => query(page).getAll('motionEquipment')).toEqual(['PHOTO0103', 'PHOTO0105']);
  await nextFrames(page);
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  await evidence(page, testInfo, 'selection-chip-menu-after-back');
  await expect.soft(menu).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem').and(menu.locator(':not([aria-disabled="true"])')).first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(chip).toBeFocused();
});
