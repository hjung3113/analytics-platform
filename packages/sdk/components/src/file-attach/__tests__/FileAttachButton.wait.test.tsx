import type { UploadFileInput, UploadFileResponse } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { testAdapter, testMenu, testSpace } from '@ap/kernel/testing';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FileAttachButton } from '../FileAttachButton';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const menu = testMenu();
const space = testSpace();
const registry = createRegistry({ spaces: [space], groups: [{ id: menu.group, space: space.id, icon: menu.icon, label: menu.label }], menus: [menu] });
const reply = { version: null, fieldErrors: [], replayed: false, correlationId: 'test' };
const stored = { ...reply, outcome: 'ok', data: { id: 'stored', name: 'file.zip', size: 4, mimeType: 'application/zip' } } as const;
const failure = { ...reply, outcome: 'error', data: null } as const;

function setup(enabled = true, onWaitingReasonChange?: (reason: string | undefined) => void, mode: 'batch' | 'file' = 'batch', noticePlacement?: 'before-rows' | 'after-rows') {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  const attempts: { input: UploadFileInput; signal?: AbortSignal; finish: (response: UploadFileResponse) => void }[] = [];
  const adapter = testAdapter({ uploadFile: (input, signal) => new Promise(finish => { attempts.push({ input, signal, finish }); }) });
  const onBatchUploaded = vi.fn();
  const waitOptions = (active: boolean, subscriber?: typeof onWaitingReasonChange) => active ? {
    waitStatus: { pendingBatchHint: { ko: '모두 끝나면 1차가 열립니다', en: 'Round 1 opens when all uploads finish' }, onWaitingReasonChange: subscriber },
  } : {};
  const tree = (active: boolean, subscriber?: typeof onWaitingReasonChange) => {
    const options = waitOptions(active, subscriber);
    const props = mode === 'file' ? { onUploaded: vi.fn(), dropZone: options } : { dropZone: { ...options, onBatchUploaded, ...(noticePlacement && { noticePlacement }) } };
    return <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      <FileAttachButton profile="log-archive" accept={['.zip']} {...props}>
        {({ button, rows }) => <section>{button}{rows}</section>}
      </FileAttachButton>
    </PlatformProvider></I18nProvider>;
  };
  const { container, rerender } = render(tree(enabled, onWaitingReasonChange));
  const pick = (...names: string[]) => fireEvent.change(container.querySelector('input[type=file]')!, {
    target: { files: names.map(name => new File(['data'], name + '.zip')) },
  });
  const finish = (index: number, response: UploadFileResponse) => act(async () => attempts[index]!.finish(response));
  return { attempts, finish, pick, onBatchUploaded, update: (active: boolean, subscriber?: typeof onWaitingReasonChange) => rerender(tree(active, subscriber)) };
}

it('shows the batch totals, counts down, and clears the cooldown on cancel', async () => {
  const onWaitingReasonChange = vi.fn();
  const { attempts, finish, pick, onBatchUploaded } = setup(true, onWaitingReasonChange);
  const opener = screen.getByRole('button', { name: '파일 선택' });
  opener.focus();
  pick('a', 'b', 'c');
  expect(screen.getByRole('button', { name: '파일 선택' })).toBe(opener);
  expect(opener).toHaveFocus();
  expect(screen.getByRole('list', { name: '올리는 파일' })).toHaveAttribute('tabindex', '0');
  expect(screen.getAllByRole('status').map(node => node.textContent).join()).toContain('대기 3');
  await finish(0, { ...failure, capacity: { reason: 'rate_limit', retryAfterSeconds: 5 } });
  expect(screen.getAllByRole('status').map(node => node.textContent).join()).toContain('자동으로 다시 올립니다');
  await finish(1, stored);
  expect(screen.getByText('3개 중 1개 올림 · 대기 2 · 실패 0 — 모두 끝나면 1차가 열립니다')).toBeVisible();
  expect(screen.getByRole('button', { name: '파일 선택' })).toHaveAttribute('aria-disabled', 'true');
  expect(screen.getByText('현재 올리는 파일이 끝나면 다시 고를 수 있습니다')).toBeVisible();
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(screen.getAllByText('파일이 많아 잠시 기다리고 있습니다. 약 4초 후 자동으로 다시 올립니다.')).toHaveLength(1);
  expect(screen.getAllByRole('status').map(node => node.textContent).join()).not.toContain('4초');
  expect(onWaitingReasonChange.mock.calls).toEqual([
    ['3개 대기 중 — 모두 올라가면 다음으로 갈 수 있습니다'],
    ['2개 대기 중 — 모두 올라가면 다음으로 갈 수 있습니다'],
  ]);
  expect(screen.getAllByRole('status').map(node => node.textContent).join()).toContain('3개 중 1개 올림');
  fireEvent.click(screen.getByRole('button', { name: '올리기 취소' }));
  expect(screen.queryByText(/약 \d+초/)).toBeNull();
  expect(onBatchUploaded).not.toHaveBeenCalled();
  expect(onWaitingReasonChange).toHaveBeenLastCalledWith(undefined);
  pick('new');
  expect(attempts[2]?.input.name).toBe('new.zip');
  expect(attempts[2]?.input.idempotencyKey).not.toBe(attempts[0]?.input.idempotencyKey);
});

it('coalesces live totals while keeping the visible count current and announces completion immediately', async () => {
  const { finish, pick } = setup();
  const announced = () => screen.getAllByRole('status').map(node => node.textContent).join();
  pick('a', 'b', 'c', 'd');
  await finish(0, stored);
  expect(announced()).toContain('4개 중 1개 올림');
  await finish(1, stored);
  expect(screen.getByText(/4개 중 2개 올림/)).toBeVisible();
  expect(announced()).toContain('4개 중 1개 올림');
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(announced()).toContain('4개 중 2개 올림');
  await finish(2, stored);
  screen.getByRole('list', { name: '올리는 파일' }).focus();
  await finish(3, stored);
  expect(screen.getByRole('button', { name: '파일 선택' })).toHaveFocus();
  expect(announced()).toContain('올라간 파일 4개 · 대기 0 · 실패 0');
});

it('explains failures and retries every failed file with its original key', async () => {
  const { attempts, finish, pick } = setup();
  pick('network', 'server', 'limit');
  await finish(0, { ...failure, message: 'network_error' });
  expect(screen.queryByRole('button', { name: '모두 다시 시도' })).toBeNull();
  await finish(1, { ...failure, message: 'storage_error' });
  expect(screen.getByRole('button', { name: '모두 다시 시도' })).toBeVisible();
  await finish(2, { ...failure, capacity: { reason: 'rate_limit', retryAfterSeconds: 901 } });
  expect(screen.getByText('네트워크 연결이 끊겼습니다.')).toBeVisible();
  expect(screen.getByText('서버에서 파일을 올리지 못했습니다. 다시 시도하세요.')).toBeVisible();
  expect(screen.getByText('올리기 한도에 걸렸습니다.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '모두 다시 시도' }));
  await finish(3, stored);
  expect(attempts.slice(3).map(({ input }) => input.idempotencyKey)).toEqual(attempts.slice(0, 3).map(({ input }) => input.idempotencyKey));
});

it.each(['type_mismatch', 'invalid_archive'])('explains %s with recovery copy and offers a replacement', async code => {
  const { attempts, finish, pick } = setup();
  pick('bad');
  await finish(0, { ...failure, outcome: 'invalid', fieldErrors: [{ path: ['file'], code }] });
  const row = screen.getByText('bad.zip').closest('li')!;
  expect(row).toHaveTextContent('파일 내용이 압축 형식과 맞지 않습니다. 올바른 .gz 또는 .zip 파일을 선택하세요.');
  expect(row).not.toHaveTextContent(code);
  const open = vi.spyOn(document.querySelector<HTMLInputElement>('input[type=file]')!, 'click');
  const replace = screen.getByRole('button', { name: '다른 파일 선택' });
  replace.focus();
  fireEvent.click(replace);
  expect(open).toHaveBeenCalledOnce();
  pick('bad');
  expect(screen.getByRole('list', { name: '올리는 파일' })).toHaveFocus();
  expect(attempts[1]?.input.idempotencyKey).not.toBe(attempts[0]?.input.idempotencyKey);
});

it('announces capacity give-up once and keeps the reasons on every row', async () => {
  const { finish, pick } = setup();
  pick('a', 'b', 'c');
  for (const index of [0, 1]) await finish(index, { ...failure, capacity: { reason: 'busy', retryAfterSeconds: 901 } });
  expect(screen.queryAllByRole('alert')).toHaveLength(0);
  expect(screen.getAllByText('파일을 올릴 수 있는 자리가 나지 않았습니다.')).toHaveLength(3);
  expect(screen.getAllByRole('status').filter(node => node.textContent?.includes('실패 3'))).toHaveLength(1);
  expect(screen.getAllByRole('status').map(node => node.textContent).join()).toContain('파일을 올릴 수 있는 자리가 나지 않았습니다.');
});

it.each([
  ['client_timeout', '올리기 응답 시간이 지났습니다.'],
  ['invalid_envelope', '파일이 올라갔는지 확인하지 못했습니다.'],
  ['http_500', '파일이 올라갔는지 확인하지 못했습니다.'],
])('describes %s without claiming a refusal and retries with the same key', async (message, reason) => {
  const { attempts, finish, pick } = setup();
  pick('a');
  await finish(0, { ...failure, outcome: 'unknown', message });
  expect(screen.getByText(reason)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  expect(attempts[1]?.input.idempotencyKey).toBe(attempts[0]?.input.idempotencyKey);
});

it('replays the live reason to a replacement subscriber and resets when the option toggles', () => {
  const first = vi.fn(), second = vi.fn();
  const { attempts, pick, update } = setup(true, first);
  pick('a');
  update(true, second);
  expect(first.mock.calls).toEqual([['1개 대기 중 — 모두 올라가면 다음으로 갈 수 있습니다'], [undefined]]);
  expect(second.mock.calls).toEqual([['1개 대기 중 — 모두 올라가면 다음으로 갈 수 있습니다']]);
  update(false, second);
  expect(second).toHaveBeenLastCalledWith(undefined);
  expect(attempts[0]?.signal?.aborted).toBe(true);
  expect(screen.queryByText('a.zip')).toBeNull();
});


it('keeps the after-rows slot null when the wait summary is idle', () => {
  const adapter = testAdapter({ uploadFile: vi.fn() });
  const slots = vi.fn(({ button, rows }) => <section>{button}{rows}</section>);
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    <FileAttachButton profile="log-archive" accept={['.zip']}
      dropZone={{ onBatchUploaded: vi.fn(), waitStatus: {}, noticePlacement: 'after-rows' }}>
      {slots}
    </FileAttachButton>
  </PlatformProvider></I18nProvider>);

  expect(slots.mock.lastCall?.[0].rows).toBeNull();
});

it.each(['before-rows', 'after-rows'] as const)('places the wait summary %s and allows early refusal removal', async placement => {
  const { finish, pick, onBatchUploaded } = setup(true, undefined, 'batch', placement);
  pick('bad', 'held');
  await finish(0, { ...failure, outcome: 'invalid', fieldErrors: [{ path: ['file'], code: 'invalid_archive' }] });
  const count = screen.getByText(/2개 중 0개 올림/, { selector: 'p:not([role])' });
  const row = screen.getByText('bad.zip').closest('li')!;
  expect(count).toBeVisible();
  expect(row.compareDocumentPosition(count) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
    placement === 'after-rows' ? Node.DOCUMENT_POSITION_FOLLOWING : 0,
  );
  expect(screen.getAllByRole('status').filter(node => node.textContent?.includes('2개 중 0개 올림'))).toHaveLength(1);
  const remove = screen.getByRole('button', { name: '목록에서 지우기' });
  remove.focus();
  fireEvent.click(remove);
  expect(screen.getByRole('list', { name: '올리는 파일' })).toHaveFocus();
  expect(onBatchUploaded).not.toHaveBeenCalled();
  await finish(1, stored);
  expect(onBatchUploaded).toHaveBeenCalledExactlyOnceWith([stored.data]);
});

it('preserves completed file-wise totals across overlapping picks and replays the wait reason', async () => {
  const first = vi.fn(), second = vi.fn();
  const { finish, pick, update } = setup(true, first, 'file');
  pick('a', 'b', 'c');
  await finish(0, stored);
  pick('d');
  expect(screen.getByText('성공 1 · 대기 3 · 실패 0')).toBeVisible();
  update(true, second);
  expect(first).toHaveBeenLastCalledWith(undefined);
  expect(second).toHaveBeenLastCalledWith('3개 대기 중 — 모두 올라가면 다음으로 갈 수 있습니다');
  for (const index of [1, 2, 3]) await finish(index, stored);
  expect(second).toHaveBeenLastCalledWith(undefined);
  pick('new');
  expect(screen.getByText('성공 0 · 대기 1 · 실패 0', { selector: 'p:not([role])' })).toBeVisible();
});
