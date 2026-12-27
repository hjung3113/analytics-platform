import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nProvider } from '@ap/kernel';
import { afterEach, expect, it, vi } from 'vitest';
import { ApprovalReviewFrame } from '../ApprovalReviewFrame';

afterEach(cleanup);

const asking = () => screen.queryByRole('alertdialog', { name: '작성 중인 내용을 버릴까요?' });
const answer = (name: '버리기' | '계속 작성') => userEvent.click(within(asking()!).getByRole('button', { name }));
const reloadAsks = () => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; };
const reason = () => screen.queryByRole('textbox', { name: '반려 이유' });

async function openReject(text: string, onAction = vi.fn(async () => ({ ok: true as const, value: null })) as never) {
  const onClose = vi.fn();
  render(<I18nProvider><ApprovalReviewFrame name="주간 분석" scope="MEM" canDecide canWithdraw={false} onAction={onAction} onClose={onClose} /></I18nProvider>);
  await userEvent.click(screen.getByRole('button', { name: '반려…' }));
  if (text) await userEvent.type(reason()!, text);
  return onClose;
}
const close = {
  취소: () => userEvent.click(screen.getByRole('button', { name: '취소' })),
  닫기: () => userEvent.click(screen.getByRole('button', { name: '닫기' })),
  Esc: () => userEvent.keyboard('{Escape}'),
};

it.each(Object.entries(close))('%s asks before a typed reject reason is lost', async (_name, press) => {
  await openReject('기간 수정 필요');
  await press();
  expect(asking()).toBeVisible();
  await answer('계속 작성');
  expect(reason()).toHaveValue('기간 수정 필요');
  await press();
  await answer('버리기');
  await waitFor(() => expect(reason()).toBeNull());
  expect(reloadAsks()).toBe(false);
});

it('a discarded reason is not there when the dialog opens again', async () => {
  await openReject('기간 수정 필요');
  await close.취소();
  await answer('버리기');
  await waitFor(() => expect(reason()).toBeNull());
  await userEvent.click(screen.getByRole('button', { name: '반려…' }));
  expect(reason()).toHaveValue('');
});

it('leaving asks while a reject reason is typed', async () => {
  await openReject('기간 수정 필요');
  expect(reloadAsks()).toBe(true);
});

it.each(Object.entries(close))('%s with nothing typed closes without a question', async (_name, press) => {
  await openReject('');
  expect(reloadAsks()).toBe(false);
  await press();
  expect(asking()).toBeNull();
  await waitFor(() => expect(reason()).toBeNull());
});

it('a sent reason asks nothing by the time the owner is told', async () => {
  let asked: boolean | undefined;
  const onClose = await openReject('기간 수정 필요');
  onClose.mockImplementation(() => { asked = reloadAsks(); });
  await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '반려' }));
  await waitFor(() => expect(asked).toBe(false));
  expect(asking()).toBeNull();
});

it('a refused send keeps the reason and still asks', async () => {
  await openReject('기간 수정 필요', vi.fn(async () => ({ ok: false, reason: 'unavailable' })) as never);
  await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '반려' }));
  await screen.findByRole('alert');
  expect(reason()).toHaveValue('기간 수정 필요');
  expect(reloadAsks()).toBe(true);
});
