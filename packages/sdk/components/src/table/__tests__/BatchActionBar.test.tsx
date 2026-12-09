import { I18nProvider } from '@ap/kernel';
import { useState } from 'react';
import { cleanup, act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BatchActionBar, type BatchAction } from '../BatchActionBar';

afterEach(cleanup);

const rows = ['Hyun', 'Mina', 'Jiho', 'Sora'].map((name, index) => ({ id: String(index), name }));
const ok = { ok: true } as const;

function renderBar(
  run = vi.fn<BatchAction<(typeof rows)[number]>['run']>().mockResolvedValue(ok),
  canRun: BatchAction<(typeof rows)[number]>['canRun'] = () => null,
) {
  const feedback = vi.fn();
  function Harness() {
    const [ids, setIds] = useState(['0', '1', '2']);
    return <BatchActionBar rows={rows} selectedIds={ids} getRowId={row => row.id}
      getRowLabel={row => row.name} actions={[{ id: 'revoke', label: 'Revoke', reason: 'required', run, canRun }]}
      onRowsSucceeded={succeeded => setIds(current => current.filter(id => !succeeded.includes(id)))}
      onSuccess={feedback} />;
  }
  render(<Harness />, { wrapper: I18nProvider });
  return { run, feedback };
}

function reason(value = '  Annual review  ') {
  fireEvent.change(screen.getByRole('textbox'), { target: { value } });
}

function submit() {
  fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
}

describe('BatchActionBar', () => {
  it('sits the selected count on the input row (the 32px control height), not centred on the labelled field', () => {
    renderBar();
    const count = screen.getByText('3개 선택');
    expect(count).toHaveClass('h-8', 'items-center');
    expect(count).not.toHaveClass('self-center');
  });

  it('runs the three selected rows with one shared reason and reports one success', async () => {
    const { run, feedback } = renderBar();
    reason();
    submit();
    await waitFor(() => expect(feedback).toHaveBeenCalledExactlyOnceWith(3));
    expect(run.mock.calls).toEqual(rows.slice(0, 3).map(row => [row, 'Annual review']));
    expect(screen.getByRole('status')).toHaveTextContent('3');
    expect(screen.queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument();
  });

  it('lists a blocked row by name and skips its write', async () => {
    const { run } = renderBar(undefined, row => row.name === 'Mina' ? 'Outside your scope' : null);
    reason();
    submit();
    expect(await screen.findByRole('listitem')).toHaveTextContent(/Mina.*Outside your scope/);
    expect(run.mock.calls.map(([row]) => row.name)).toEqual(['Hyun', 'Jiho']);
  });

  it('keeps failures selected and retries only those rows with the same reason', async () => {
    const { run } = renderBar(vi.fn()
      .mockResolvedValueOnce(ok)
      .mockResolvedValueOnce({ ok: false, reason: 'Try later' })
      .mockResolvedValue(ok));
    reason();
    submit();
    expect(await screen.findByRole('listitem')).toHaveTextContent(/Mina.*Try later/);
    expect(screen.getByText(/1개 선택|1 selected/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /실패한 행만 다시 시도|Retry failed rows/ }));
    await waitFor(() => expect(screen.queryByRole('listitem')).not.toBeInTheDocument());
    expect(run.mock.calls.map(([row, why]) => [row.name, why])).toEqual([
      ['Hyun', 'Annual review'], ['Mina', 'Annual review'], ['Jiho', 'Annual review'], ['Mina', 'Annual review'],
    ]);
  });

  it('ignores a second submit while the first is in flight', async () => {
    let resolve: (result: typeof ok) => void = () => {};
    const promise = new Promise<typeof ok>(settle => { resolve = settle; });
    const { run, feedback } = renderBar(vi.fn().mockReturnValueOnce(promise).mockResolvedValue(ok));
    reason();
    act(() => {
      const button = screen.getByRole('button', { name: 'Revoke' });
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(run).toHaveBeenCalledTimes(1);
    resolve(ok);
    await waitFor(() => expect(feedback).toHaveBeenCalledTimes(1));
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('requires a non-whitespace reason before sending any write', () => {
    const { run } = renderBar();
    reason('   ');
    submit();
    expect(run).not.toHaveBeenCalled();
  });

  it('lets a missing reason be corrected from the action without running it', () => {
    const { run } = renderBar();
    const action = screen.getByRole('button', { name: 'Revoke' });
    const field = screen.getByRole('textbox');
    expect(action).toBeEnabled();
    expect(action).not.toHaveAttribute('aria-disabled', 'true');
    action.focus();
    fireEvent.click(action);
    expect(field).toHaveFocus();
    expect(field).toHaveAccessibleDescription(/사유를 입력해 주세요\.|Enter a reason\./);
    expect(run).not.toHaveBeenCalled();
    reason();
    expect(field).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('focuses the reason again when the operator chooses a different required action', () => {
    const run = vi.fn().mockResolvedValue(ok);
    render(<BatchActionBar rows={rows} selectedIds={['0']} getRowId={row => row.id} getRowLabel={row => row.name}
      actions={['Revoke', 'Remove'].map(label => ({ id: label, label, reason: 'required', run, canRun: () => null }))}
      onRowsSucceeded={vi.fn()} />, { wrapper: I18nProvider });
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    const field = screen.getByRole('textbox');
    expect(field).toHaveFocus();
    const other = screen.getByRole('button', { name: 'Remove' });
    other.focus();
    fireEvent.click(other);
    expect(field).toHaveFocus();
    expect(run).not.toHaveBeenCalled();
  });
});

it.each(['clear selection', 'unmount'])('queues visible names at a 429 and cancels on %s', async stop => {
  const run = vi.fn<BatchAction<(typeof rows)[number]>['run']>()
    .mockResolvedValueOnce({ ok: false, reason: 'Limited', retryAfterSeconds: 4 })
    .mockResolvedValue(ok);
  const onClear = vi.fn();
  const { unmount } = render(<BatchActionBar rows={rows} selectedIds={['0', '1']} getRowId={row => row.id}
    getRowLabel={row => row.name} actions={[{ id: 'revoke', label: 'Revoke', reason: 'required', run, canRun: () => null }]}
    onRowsSucceeded={vi.fn()} onClear={onClear} />, { wrapper: I18nProvider });

  vi.useFakeTimers();
  try {
    reason();
    submit();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText('4초 뒤 이어서 처리합니다')).toBeVisible();
    expect(screen.getAllByText(/대기 중/).map(item => item.textContent)).toEqual(['Hyun · 대기 중', 'Mina · 대기 중']);
    await act(() => vi.advanceTimersByTimeAsync(3999));
    expect(run).toHaveBeenCalledTimes(1);
    if (stop === 'unmount') unmount();
    else {
      fireEvent.click(screen.getByRole('button', { name: '선택 해제' }));
      expect(onClear).toHaveBeenCalledOnce();
      expect(screen.queryByText('4초 뒤 이어서 처리합니다')).not.toBeInTheDocument();
    }
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(run).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it('checks that each queued row is still selected at send time', async () => {
  let resolveFirst!: (result: typeof ok) => void;
  const first = new Promise<typeof ok>(resolve => { resolveFirst = resolve; });
  const run = vi.fn().mockReturnValueOnce(first).mockResolvedValue(ok);
  let setSelected!: (ids: string[]) => void;
  function Harness() {
    const [ids, setIds] = useState(['0', '1']);
    setSelected = setIds;
    return <BatchActionBar rows={rows} selectedIds={ids} getRowId={row => row.id} getRowLabel={row => row.name}
      actions={[{ id: 'revoke', label: 'Revoke', reason: 'required', run, canRun: () => null }]}
      onRowsSucceeded={vi.fn()} />;
  }
  render(<Harness />, { wrapper: I18nProvider });
  reason();
  submit();
  act(() => setSelected(['0', '2']));
  await act(async () => { resolveFirst(ok); });
  expect(run.mock.calls).toEqual([[rows[0], 'Annual review']]);
});

it('drops a selected row that disappears before the operator starts a batch', () => {
  const run = vi.fn().mockResolvedValue(ok);
  const onRowsUnavailable = vi.fn();
  const grantBar = (shown: typeof rows) => <BatchActionBar rows={shown} selectedIds={['0']} getRowId={row => row.id}
    getRowLabel={row => row.name} actions={[{ id: 'revoke', label: 'Revoke', reason: 'required', run, canRun: () => null }]}
    onRowsSucceeded={vi.fn()} onRowsUnavailable={onRowsUnavailable} />;
  const { rerender } = render(grantBar(rows), { wrapper: I18nProvider });
  expect(onRowsUnavailable).not.toHaveBeenCalled();
  rerender(grantBar(rows.slice(1)));
  expect(onRowsUnavailable).toHaveBeenCalledExactlyOnceWith(['0']);
  expect(run).not.toHaveBeenCalled();
});
