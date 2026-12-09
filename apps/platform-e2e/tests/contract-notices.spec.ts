import type { Page } from '@playwright/test';
import { expect, test } from './origin-guard';
import { evidence, signInAs } from './support';

/**
 * Notice delete and undo (#3764, ADR-0183 rules 8–9), in the mock assembly: «삭제» writes at once (no confirm dialog),
 * one success toast carries «되돌리기», and the undo is a server write that lists the notice again.
 */
// Either section: which one the fixture sits in depends on the browser's date, so both lists are searched.
const listRow = (page: Page, title: string) => page.getByRole('list', { name: /^(종료된 공지|진행 중인 공지)$/ }).getByRole('button', { name: new RegExp(title) });
const toastItems = (page: Page) => page.locator('[data-toast-item]');

test.describe('공지 삭제 · 되돌리기 (#3764)', () => {
  test('삭제는 확인 없이 바로 실행되고 토스트의 되돌리기는 서버 복원으로 공지를 목록에 되살린다', async ({ page }, testInfo) => {
    await signInAs(page, 'admin');
    await page.goto('/notices');
    // The list has loaded once either the ended group's toggle or an active row exists; the active list itself is hidden while empty.
    await expect(page.getByRole('button', { name: /종료됨/ }).or(page.getByRole('list', { name: '진행 중인 공지' }).getByRole('button').first())).toBeVisible();
    // The fixture sits among the ended notices unless the browser's date precedes its end. That group starts collapsed.
    const ended = page.getByRole('button', { name: /종료됨/ });
    if ((await ended.count()) > 0 && (await ended.getAttribute('aria-expanded')) === 'false') await ended.click();
    await listRow(page, '정기 점검 안내').click();
    const content = page.getByRole('region', { name: '공지 내용' });
    await expect(content.getByRole('heading', { name: '정기 점검 안내' })).toBeVisible();

    await content.getByRole('button', { name: '삭제', exact: true }).click();
    // No confirm dialog: the write is sent on the press.
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(listRow(page, '정기 점검 안내')).toHaveCount(0);
    // The shell also announces each toast in a sr-only region (#886): read the visible toast item.
    await expect(toastItems(page)).toHaveCount(1);
    await expect(toastItems(page)).toContainText('공지를 삭제했습니다.');
    await expect(toastItems(page).getByRole('button', { name: '되돌리기' })).toBeVisible();
    // The toast waits while the pointer is inside it (WCAG 2.2.1): the capture must not use up the Undo window.
    await toastItems(page).hover();
    await evidence(page, testInfo, 'notice-delete-undo-toast');
    await toastItems(page).getByRole('button', { name: '되돌리기' }).click();
    await expect(toastItems(page)).toContainText('공지를 되돌렸습니다.');
    await expect(toastItems(page).getByRole('button', { name: '되돌리기' })).toHaveCount(0);
    await expect(listRow(page, '정기 점검 안내')).toHaveCount(1);
    await evidence(page, testInfo, 'notice-delete-undone');
  });
});
