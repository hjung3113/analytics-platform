// Unsent text of a lifecycle drawer form (#4801): closing the drawer or leaving the page asks first, and nothing else does.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LifecycleApi, Params, ReadState, WriteResult } from '../contracts';
import { MenuQueryHost } from '../../../lib/host/MenuQueryHost';
import { LifecycleForm } from '../forms';
import { fakeUi } from './presentation';

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', TEXT = '보내지 않은 글';
const ui = fakeUi({ sourceView: undefined });
const QUESTION = { name: '작성 중인 내용을 버릴까요?' };
const asking = () => screen.queryByRole('alertdialog', QUESTION);
const answer = (name: '계속 작성' | '버리기') => fireEvent.click(within(screen.getByRole('alertdialog', QUESTION)).getByRole('button', { name }));
const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
afterEach(cleanup);

const forms: Record<string, { title: string; initial: Params; field: string }> = {
  requestCancel: { title: '요청 취소', initial: { id: ID, reason: '' }, field: '사유' },
  projectUpdate: { title: '개발 건 수정', initial: { id: ID, ownerActorId: ID, softwareId: '', targetDate: '' }, field: 'SW ID' },
  roundOpen: { title: '차수 열기', initial: { projectId: ID }, field: '샘플 1 위치' },
};

describe.each(Object.entries(forms))('%s', (name, { title, initial, field }) => {
  function mount(result: Partial<WriteResult> = {}, given = initial) {
    const run = vi.fn().mockResolvedValue({ outcome: 'ok', data: {}, fieldErrors: [], version: '2', ...result });
    const api: LifecycleApi = {
      useRead: <T,>(): ReadState<T> => ({ status: 'done', data: null, retry: vi.fn() }) as ReadState<T>,
      useAction: () => ({ pending: false, run }),
    };
    const onClose = vi.fn();
    render(<MenuQueryHost navigate={vi.fn()}><LifecycleForm api={api} ui={ui} name={name} title={title} initial={given} version="7" onClose={onClose} /></MenuQueryHost>);
    return { onClose, run };
  }
  const input = () => screen.getByRole('textbox', { name: field });
  const type = (value = TEXT) => fireEvent.change(input(), { target: { value } });

  it.each(['닫기', '상세 닫기'])('asks before «%s»', async close => {
    const { onClose } = mount();
    type();
    press(close);
    expect(asking()).toBeVisible();
    answer('계속 작성');
    await waitFor(() => expect(asking()).toBeNull());
    expect(input()).toHaveValue(TEXT);
    expect(onClose).not.toHaveBeenCalled();
    press(close);
    answer('버리기');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('asks before the page goes away', () => {
    mount();
    type();
    expect(reloadAsks()).toBe(true);
  });

  it('asks nothing when the text is as it opened', () => {
    const { onClose } = mount();
    expect(reloadAsks()).toBe(false);
    type();
    type('');
    expect(reloadAsks()).toBe(false);
    press('닫기');
    expect(asking()).toBeNull();
    expect(onClose).toHaveBeenCalledOnce();
  });

  if (name !== 'roundOpen') it.each(['ok', 'error'] as const)('after the write answers %s, only a failure still asks', async outcome => {
    const { onClose, run } = mount({ outcome });
    type();
    press(title);
    await waitFor(() => expect(run).toHaveBeenCalledOnce());
    if (outcome === 'ok') {
      await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
      expect(reloadAsks()).toBe(false);
    } else {
      await screen.findByRole('alert');
      expect(reloadAsks()).toBe(true);
      press('닫기');
      expect(asking()).toBeVisible();
      expect(onClose).not.toHaveBeenCalled();
    }
  });
});
