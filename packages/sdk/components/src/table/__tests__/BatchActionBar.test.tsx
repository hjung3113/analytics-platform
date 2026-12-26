import { I18nProvider } from '@ap/kernel';
import { useState } from 'react';
import { cleanup, act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BatchActionBar, type BatchAction, type BatchActionBarProps, type BatchRowOutcome } from '../BatchActionBar';

afterEach(cleanup);

const rows = ['Hyun', 'Mina', 'Jiho', 'Sora'].map((name, index) => ({ id: String(index), name }));
const ok = { kind: 'done' } as const;
type Row = (typeof rows)[number];
type Request = { row: Row; reason: string | undefined };
type Run = (row: Row, reason: string | undefined) => Promise<BatchRowOutcome>;

function actionCallbacks(run: Run, canSend: BatchAction<Row, Request>['canSend'] = () => null) {
  return {
    canSend,
    prepare: (row: Row, reason: string | undefined) => ({ row, reason }),
    send: ({ row, reason }: Request) => run(row, reason),
  };
}

function renderBar(
  run = vi.fn<Run>().mockResolvedValue(ok),
  canSend?: BatchAction<Row, Request>['canSend'],
) {
  const feedback = vi.fn();
  function Harness() {
    const [ids, setIds] = useState(['0', '1', '2']);
    return <BatchActionBar rows={rows} selectedIds={ids} getRowId={row => row.id}
      getRowLabel={row => row.name} actions={[{ id: 'revoke', label: 'Revoke', reason: 'required', ...actionCallbacks(run, canSend) }]}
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

  it('hands only selection controls to the toolbar renderer', async () => {
    const run = vi.fn<Run>().mockResolvedValue({ kind: 'refused', message: 'Try later' });
    const renderToolbar: BatchActionBarProps<Row, Request>['renderToolbar'] = controls =>
      <div role="group" aria-label="Selection controls">{controls}</div>;
    render(<BatchActionBar rows={rows} selectedIds={['0']} getRowId={row => row.id}
      getRowLabel={row => row.name} actions={[{ id: 'revoke', label: 'Revoke', reason: 'required', ...actionCallbacks(run) }]}
      onRowsSucceeded={vi.fn()} renderToolbar={renderToolbar} />, { wrapper: I18nProvider });
    const toolbar = within(screen.getByRole('group', { name: 'Selection controls' }));
    fireEvent.change(toolbar.getByRole('textbox'), { target: { value: 'Annual review' } });
    const action = toolbar.getByRole('button', { name: 'Revoke' });
    action.focus();
    fireEvent.click(action);
    const retry = await screen.findByRole('button', { name: '실패한 행만 다시 시도' });
    expect(toolbar.queryByRole('button', { name: '실패한 행만 다시 시도' })).toBeNull();
    expect(screen.getByRole('listitem')).toHaveTextContent('Try later');
    expect(retry).toHaveFocus();
  });

  it('gives the compact toolbar a width boundary and keeps clear and reason named', () => {
    render(<BatchActionBar rows={rows} selectedIds={['0']} getRowId={row => row.id}
      getRowLabel={row => row.name} actions={[{ id: 'revoke', label: 'Revoke', reason: 'required', ...actionCallbacks(vi.fn()) }]}
      onRowsSucceeded={vi.fn()} onClear={vi.fn()} renderToolbar={controls => controls} />, { wrapper: I18nProvider });
    const controls = screen.getByRole('group', { name: '1개 선택' });
    expect(controls.parentElement).toHaveClass('@container/batch');
    expect(within(controls).getByRole('button', { name: 'Revoke' })).toHaveClass('@max-xl/batch:max-w-36', '@max-xl/batch:whitespace-normal');
    expect(within(controls).getByRole('button', { name: '선택 해제' })).toHaveClass('@max-xl/batch:w-8');
    expect(within(controls).getByRole('textbox', { name: '사유' })).toBeRequired();
    expect(within(controls).getByText('필수')).toHaveClass('text-text-secondary');
  });

  it.each([
    { lang: 'ko', name: '사유', placeholder: '사유 (필수)', required: '필수', error: '사유를 입력해 주세요.' },
    { lang: 'en', name: 'Reason', placeholder: 'Reason *', required: 'Required', error: 'Enter a reason.' },
  ])('keeps the compact $lang reason name visible when the draft is whitespace only', ({ lang, name, placeholder, required, error }) => {
    localStorage.setItem('platform:lang', lang);
    const run = vi.fn<Run>();
    render(<BatchActionBar rows={rows} selectedIds={['0']} getRowId={row => row.id}
      getRowLabel={row => row.name} actions={[{ id: 'revoke', label: 'Revoke', reason: 'required', ...actionCallbacks(run) }]}
      onRowsSucceeded={vi.fn()} renderToolbar={controls => controls} />, { wrapper: I18nProvider });
    const field = screen.getByRole<HTMLInputElement>('textbox', { name });
    const label = field.labels?.[0];
    reason('   ');
    expect(field).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    expect(field).toHaveValue('');
    expect(field).toHaveAttribute('placeholder', placeholder);
    expect(field).toHaveAccessibleName(name);
    expect(field).toHaveAccessibleDescription(error);
    expect(field).toBeRequired();
    expect(field).toHaveFocus();
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveClass('h-8', 'aria-invalid:border-accent-danger', '@xl:placeholder:opacity-0');
    expect(label).toHaveClass('@max-xl/batch:sr-only');
    expect(label?.parentElement).not.toHaveClass('@max-xl/batch:flex-col');
    expect(screen.getByText(required)).toHaveClass('@max-xl/batch:hidden');
    expect(run).not.toHaveBeenCalled();
    reason(' ');
    expect(field).toHaveValue('');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    reason('Annual review');
    expect(field).not.toHaveAttribute('aria-invalid');
    expect(field).toHaveAttribute('placeholder', placeholder);
  });

  it('shows the toolbar reason error at the end of the controls row', () => {
    render(<BatchActionBar rows={rows} selectedIds={['0']} getRowId={row => row.id}
      getRowLabel={row => row.name} actions={[{ id: 'revoke', label: 'Revoke', reason: 'required', ...actionCallbacks(vi.fn()) }]}
      onRowsSucceeded={vi.fn()} onClear={vi.fn()} renderToolbar={controls => controls} />, { wrapper: I18nProvider });
    const controls = screen.getByRole('group', { name: '1개 선택' });
    const error = controls.lastElementChild;
    expect(error).toBeEmptyDOMElement();
    expect(error).toHaveAttribute('aria-live', 'polite');
    expect(error).toHaveClass('min-w-0', 'flex-1', 'truncate', '@max-3xl/batch:sr-only');
    fireEvent.click(within(controls).getByRole('button', { name: 'Revoke' }));

    const field = within(controls).getByRole('textbox', { name: '사유' });
    expect(error).toBe(controls.lastElementChild);
    expect(error).toHaveTextContent('사유를 입력해 주세요.');
    expect(field).toHaveAttribute('aria-describedby', error?.id);
  });

  it('keeps spaces around toolbar reason text until sending', async () => {
    const run = vi.fn<Run>().mockResolvedValue(ok);
    render(<BatchActionBar rows={rows} selectedIds={['0']} getRowId={row => row.id}
      getRowLabel={row => row.name} actions={[{ id: 'revoke', label: 'Revoke', reason: 'required', ...actionCallbacks(run) }]}
      onRowsSucceeded={vi.fn()} renderToolbar={controls => controls} />, { wrapper: I18nProvider });
    reason();
    expect(screen.getByRole('textbox')).toHaveValue('  Annual review  ');
    submit();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('1'));
    expect(run).toHaveBeenCalledExactlyOnceWith(rows[0], 'Annual review');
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
      .mockResolvedValueOnce({ kind: 'refused', message: 'Try later' })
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
    expect(screen.getByRole('textbox')).toHaveValue('   ');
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
      actions={['Revoke', 'Remove'].map(label => ({ id: label, label, reason: 'required', ...actionCallbacks(run) }))}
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

  it('keeps the required reason and action together above the validation message', () => {
    renderBar();
    const field = screen.getByRole('textbox');
    const button = screen.getByRole('button', { name: 'Revoke' });
    const row = field.parentElement?.parentElement;
    expect(row).toHaveClass('flex', 'items-center');
    expect(row).toContainElement(button);
    expect(field).toHaveClass('h-8');
    expect(button).toHaveClass('h-8');

    fireEvent.click(button);
    expect(row).not.toContainElement(screen.getByText('사유를 입력해 주세요.'));
  });

  it('keeps focus on the next optional action while the reason is already visible', () => {
    const run = vi.fn().mockResolvedValue(ok);
    render(<BatchActionBar rows={rows} selectedIds={['0']} getRowId={row => row.id} getRowLabel={row => row.name}
      actions={['Revoke', 'Remove'].map(label => ({ id: label, label, reason: 'optional', ...actionCallbacks(run) }))}
      onRowsSucceeded={vi.fn()} />, { wrapper: I18nProvider });
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    const reason = screen.getByRole('textbox');
    const next = screen.getByRole('button', { name: 'Remove' });
    next.focus();
    fireEvent.click(next);
    expect(screen.getByRole('textbox')).toBe(reason);
    expect(next).toHaveFocus();
    expect(run).not.toHaveBeenCalled();
  });

  it('moves focus to the optional reason when a batch action reveals it', () => {
    const run = vi.fn().mockResolvedValue(ok);
    render(<BatchActionBar rows={rows} selectedIds={['0']} getRowId={row => row.id} getRowLabel={row => row.name}
      actions={['Revoke', 'Remove'].map(label => ({ id: label, label, reason: 'optional', ...actionCallbacks(run) }))}
      onRowsSucceeded={vi.fn()} />, { wrapper: I18nProvider });
    const button = screen.getByRole('button', { name: 'Revoke' });
    button.focus();
    fireEvent.click(button);
    expect(screen.getByRole('textbox')).toHaveFocus();
    expect(run).not.toHaveBeenCalled();
  });
});

it.each(['clear selection', 'unmount'])('queues visible names at a 429 and cancels on %s', async stop => {
  const run = vi.fn<Run>()
    .mockResolvedValueOnce({ kind: 'retry-after', message: 'Limited', seconds: 4 })
    .mockResolvedValue(ok);
  const onClear = vi.fn();
  const { unmount } = render(<BatchActionBar rows={rows} selectedIds={['0', '1']} getRowId={row => row.id}
    getRowLabel={row => row.name} actions={[{ id: 'revoke', label: 'Revoke', reason: 'required', ...actionCallbacks(run) }]}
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
      actions={[{ id: 'revoke', label: 'Revoke', reason: 'required', ...actionCallbacks(run) }]}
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
    getRowLabel={row => row.name} actions={[{ id: 'revoke', label: 'Revoke', reason: 'required', ...actionCallbacks(run) }]}
    onRowsSucceeded={vi.fn()} onRowsUnavailable={onRowsUnavailable} />;
  const { rerender } = render(grantBar(rows), { wrapper: I18nProvider });
  expect(onRowsUnavailable).not.toHaveBeenCalled();
  rerender(grantBar(rows.slice(1)));
  expect(onRowsUnavailable).toHaveBeenCalledExactlyOnceWith(['0']);
  expect(run).not.toHaveBeenCalled();
});

it('removes a 429-only row from both the waiting display and the resend even if it remains selected', async () => {
  const run = vi.fn<Run>()
    .mockResolvedValueOnce({ kind: 'retry-after', message: 'Limited', seconds: 4 })
    .mockResolvedValue(ok);
  const onRowsUnavailable = vi.fn();
  function Harness({ listed }: { listed: typeof rows }) {
    const [ids, setIds] = useState(['0', '1']);
    return <BatchActionBar rows={listed} selectedIds={ids} getRowId={row => row.id}
      getRowLabel={row => row.name} actions={[{ id: 'revoke', label: 'Revoke', reason: 'required', ...actionCallbacks(run) }]}
      onRowsSucceeded={succeeded => setIds(current => current.filter(id => !succeeded.includes(id)))}
      onRowsUnavailable={missing => {
        onRowsUnavailable(missing);
        setIds(current => current.filter(id => !missing.includes(id)));
      }} />;
  }
  const { rerender } = render(<Harness listed={rows} />, { wrapper: I18nProvider });

  vi.useFakeTimers();
  try {
    reason();
    submit();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByRole('status')).toHaveTextContent('남은 행 2개');
    rerender(<Harness listed={rows.slice(1)} />);
    expect(screen.getByRole('status')).toHaveTextContent('남은 행 1개');
    expect(screen.getByRole('listitem')).toHaveTextContent('Mina · 대기 중');

    await act(() => vi.advanceTimersByTimeAsync(4000));
    expect(run.mock.calls.map(([row]) => row.id)).toEqual(['0', '1']);
    expect(onRowsUnavailable).toHaveBeenCalledExactlyOnceWith(['0']);
    expect(screen.getByRole('status')).toHaveTextContent('1개 완료 · 0개 실패');
  } finally {
    vi.useRealTimers();
  }
});

function attemptHarness() {
  const prepare = vi.fn((row: Row, reason: string | undefined) => ({ row, reason }));
  const canSend = vi.fn(() => null);
  const send = vi.fn<(request: Request, ctx: { signal: AbortSignal; resend: boolean }) => Promise<BatchRowOutcome>>();
  const sendRequest: BatchAction<Row, Request>['send'] = (request, { signal, attempt }) =>
    send(request, { signal, resend: attempt !== 'first' });
  const callbacks = { canSend, prepare, send: sendRequest };
  const bar = (listed: typeof rows) => <BatchActionBar rows={listed} selectedIds={['0']}
    getRowId={row => row.id} getRowLabel={row => row.name}
    actions={[{ id: 'revoke', label: 'Revoke', reason: 'required', ...callbacks }]}
    onRowsSucceeded={vi.fn()} />;
  return { prepare, canSend, send, bar, callbacks };
}

it('prepares once across a rate limit, lost response and explicit retry', async () => {
  const { prepare, send, bar } = attemptHarness();
  send.mockResolvedValueOnce({ kind: 'retry-after', seconds: 3, message: 'Limited' })
    .mockResolvedValueOnce({ kind: 'unknown', message: 'Lost response' })
    .mockResolvedValueOnce({ kind: 'done' });
  render(bar(rows), { wrapper: I18nProvider });

  vi.useFakeTimers();
  try {
    reason();
    submit();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText('3초 뒤 이어서 처리합니다')).toBeVisible();
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(screen.getByRole('listitem')).toHaveTextContent('Lost response');
    fireEvent.click(screen.getByRole('button', { name: '실패한 행만 다시 시도' }));
    await act(() => vi.advanceTimersByTimeAsync(0));

    expect(prepare).toHaveBeenCalledExactlyOnceWith(rows[0], 'Annual review');
    expect(send.mock.calls.map(([, ctx]) => ctx.resend)).toEqual([false, true, true]);
    for (const [request] of send.mock.calls) expect(request).toBe(prepare.mock.results[0]?.value);
  } finally {
    vi.useRealTimers();
  }
});

it('prepares a new request with the retained reason after a refusal', async () => {
  const { prepare, send, bar } = attemptHarness();
  send.mockResolvedValueOnce({ kind: 'refused', message: 'Rejected' })
    .mockResolvedValueOnce({ kind: 'done' });
  render(bar(rows), { wrapper: I18nProvider });

  reason();
  submit();
  expect(await screen.findByRole('listitem')).toHaveTextContent('Rejected');
  reason('Edited reason');
  fireEvent.click(screen.getByRole('button', { name: '실패한 행만 다시 시도' }));
  await waitFor(() => expect(screen.queryByRole('listitem')).not.toBeInTheDocument());

  expect(prepare.mock.calls).toEqual([[rows[0], 'Annual review'], [rows[0], 'Annual review']]);
  expect(send.mock.calls.map(([, ctx]) => ctx.resend)).toEqual([false, false]);
  expect(send.mock.calls[1]?.[0]).not.toBe(send.mock.calls[0]?.[0]);
});

it('resends an unknown request after its row leaves the list without checking canSend again', async () => {
  const { prepare, canSend, send, bar } = attemptHarness();
  send.mockResolvedValueOnce({ kind: 'unknown', message: 'Lost response' })
    .mockResolvedValueOnce({ kind: 'done' });
  const { rerender } = render(bar(rows), { wrapper: I18nProvider });

  reason();
  submit();
  expect(await screen.findByRole('listitem')).toHaveTextContent('Lost response');
  rerender(bar(rows.slice(1)));
  fireEvent.click(screen.getByRole('button', { name: '실패한 행만 다시 시도' }));
  await waitFor(() => expect(screen.queryByRole('listitem')).not.toBeInTheDocument());

  expect(canSend).toHaveBeenCalledExactlyOnceWith(rows[0]);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenLastCalledWith(prepare.mock.results[0]?.value, expect.objectContaining({ resend: true }));
});

it.each(['clearing selection', 'running a different action'] as const)('confirms the original request after %s', async interruption => {
  const { prepare, send, callbacks } = attemptHarness();
  send.mockResolvedValueOnce({ kind: 'unknown', message: 'Lost response' }).mockResolvedValueOnce(ok);
  const reviewSend = vi.fn<BatchAction<Row, Request>['send']>().mockResolvedValue(ok);
  function Harness() {
    const [ids, setIds] = useState(['0']);
    return <>
      <button type="button" onClick={() => setIds(['0'])}>Select Hyun</button>
      <BatchActionBar rows={rows} selectedIds={ids} getRowId={row => row.id} getRowLabel={row => row.name}
        actions={[
          { id: 'revoke', label: 'Revoke', reason: 'required', ...callbacks },
          { id: 'review', label: 'Review', reason: 'forbidden', ...actionCallbacks(async () => ok), send: reviewSend },
        ]}
        onRowsSucceeded={vi.fn()} onClear={() => setIds([])} />
    </>;
  }
  render(<Harness />, { wrapper: I18nProvider });
  submit();
  reason();
  submit();
  expect(await screen.findByRole('listitem')).toHaveTextContent('Lost response');

  if (interruption === 'clearing selection') {
    fireEvent.click(screen.getByRole('button', { name: '선택 해제' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '버리기' }));
    expect(screen.queryByRole('button', { name: 'Revoke' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Select Hyun' }));
  } else {
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(await screen.findByText('1개 완료 · 0개 실패')).toBeTruthy();
    expect(reviewSend).toHaveBeenCalledOnce();
  }
  submit();
  reason('Edited reason');
  submit();
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  expect(prepare).toHaveBeenCalledExactlyOnceWith(rows[0], 'Annual review');
  expect(send.mock.calls[1]?.[0]).toBe(send.mock.calls[0]?.[0]);
  expect(send.mock.calls[1]?.[1].resend).toBe(true);
});

it('reports only the new run and keeps an earlier unselected request available for confirmation', async () => {
  const { prepare, send, callbacks } = attemptHarness();
  send.mockResolvedValueOnce({ kind: 'unknown', message: 'Lost response' }).mockResolvedValue(ok);
  function Harness() {
    const [ids, setIds] = useState(['0']);
    return <>
      <button type="button" onClick={() => setIds(['0'])}>Select Hyun</button>
      <button type="button" onClick={() => setIds(['1'])}>Select Mina</button>
      <BatchActionBar rows={rows} selectedIds={ids} getRowId={row => row.id} getRowLabel={row => row.name}
        actions={[{ id: 'revoke', label: 'Revoke', reason: 'required', ...callbacks }]}
        onRowsSucceeded={succeeded => setIds(current => current.filter(id => !succeeded.includes(id)))}
        onClear={() => setIds([])} />
    </>;
  }
  render(<Harness />, { wrapper: I18nProvider });
  reason();
  submit();
  expect(await screen.findByRole('listitem')).toHaveTextContent('Lost response');

  fireEvent.click(screen.getByRole('button', { name: '선택 해제' }));
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '버리기' }));
  fireEvent.click(screen.getByRole('button', { name: 'Select Mina' }));
  reason('Mina reason');
  submit();
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('1개 완료 · 0개 실패'));
  expect(send.mock.calls.map(([request]) => request.row.id)).toEqual(['0', '1']);
  expect(screen.getByRole('list', { name: '이전 실행의 미확정 결과' })).toHaveTextContent('Lost response');
  expect(screen.getByRole('button', { name: 'Revoke 결과 확인' })).toBeDisabled();

  fireEvent.click(screen.getByRole('button', { name: 'Select Hyun' }));
  fireEvent.click(screen.getByRole('button', { name: 'Revoke 결과 확인' }));
  await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
  expect(prepare.mock.calls).toEqual([[rows[0], 'Annual review'], [rows[1], 'Mina reason']]);
  expect(send.mock.calls[2]?.[0]).toBe(send.mock.calls[0]?.[0]);
  expect(send.mock.calls[2]?.[1].resend).toBe(true);
  await waitFor(() => expect(screen.queryByRole('list', { name: '이전 실행의 미확정 결과' })).toBeNull());
});

it.each(['inline', 'renderToolbar'] as const)('keeps plan order for combined failures and leave callback outside rowSelection (%s)', async mode => {
  const onLeaveDuringWait = vi.fn();
  const run = vi.fn<Run>()
    .mockResolvedValueOnce({ kind: 'unknown', message: 'Lost A' })
    .mockResolvedValueOnce({ kind: 'refused', message: 'Refused B' })
    .mockResolvedValueOnce({ kind: 'retry-after', seconds: 60, message: 'Slow down' });
  const view = render(
    <BatchActionBar rows={rows} selectedIds={['0', '1', '2']} getRowId={row => row.id}
      getRowLabel={row => row.name}
      actions={[{ id: 'revoke', label: 'Revoke', reason: 'required', ...actionCallbacks(run) }]}
      onRowsSucceeded={vi.fn()} onLeaveDuringWait={onLeaveDuringWait}
      renderToolbar={mode === 'renderToolbar' ? controls => <div>{controls}</div> : undefined} />,
    { wrapper: I18nProvider },
  );
  reason();
  submit();
  await screen.findByText('Jiho · 대기 중');
  const lists = screen.getAllByRole('list');
  const failureItems = within(lists[1]!).getAllByRole('listitem').map(item => item.textContent);
  expect(failureItems).toEqual(['Hyun · Lost A', 'Mina · Refused B']);
  view.unmount();
  expect(onLeaveDuringWait).toHaveBeenCalledExactlyOnceWith(0, [
    { rowId: '0', label: 'Hyun', reason: 'Lost A' },
    { rowId: '1', label: 'Mina', reason: 'Refused B' },
  ]);
});

it('#4801 3a: asks on clear selection and reload while a reason is typed, keeps text on 계속 작성, clears on 버리기, and does not ask when empty or after clean run', async () => {
  const onClear = vi.fn();
  const run = vi.fn<Run>().mockResolvedValue(ok);
  const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  render(
    <BatchActionBar rows={rows} selectedIds={['0']} getRowId={row => row.id} getRowLabel={row => row.name}
      actions={[{ id: 'revoke', label: 'Revoke', reason: 'required', ...actionCallbacks(run) }]}
      onRowsSucceeded={vi.fn()} onClear={onClear} />,
    { wrapper: I18nProvider },
  );

  // Clean: clear selection does not ask, reload does not ask.
  expect(reloadAsks()).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: '선택 해제' }));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(onClear).toHaveBeenCalledOnce();
  onClear.mockClear();

  // Typed reason: reload asks and clear selection asks.
  reason('분기 점검 회수');
  expect(reloadAsks()).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '선택 해제' }));
  const dialog = screen.getByRole('alertdialog', { name: '작성 중인 내용을 버릴까요?' });
  fireEvent.click(within(dialog).getByRole('button', { name: '계속 작성' }));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(onClear).not.toHaveBeenCalled();
  expect(screen.getByRole('textbox')).toHaveValue('분기 점검 회수');

  // Confirm discard clears reason and calls onClear.
  fireEvent.click(screen.getByRole('button', { name: '선택 해제' }));
  const dialog2 = screen.getByRole('alertdialog', { name: '작성 중인 내용을 버릴까요?' });
  fireEvent.click(within(dialog2).getByRole('button', { name: '버리기' }));
  expect(onClear).toHaveBeenCalledOnce();
  expect(screen.getByRole('textbox')).toHaveValue('');
  expect(reloadAsks()).toBe(false);

  // Successful run without failures clears reason and does not ask.
  reason('정상 처리 사유');
  expect(reloadAsks()).toBe(true);
  submit();
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('1개 완료 · 0개 실패'));
  expect(reloadAsks()).toBe(false);
  expect(screen.getByRole('textbox')).toHaveValue('');
});

it('#4801 3b: keeps typed reason and reload guard when selection becomes empty from outside, and restores it when a row is selected again', () => {
  const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  let setSelected!: (ids: string[]) => void;
  function Harness() {
    const [ids, setIds] = useState(['0']);
    setSelected = setIds;
    return (
      <BatchActionBar rows={rows} selectedIds={ids} getRowId={row => row.id} getRowLabel={row => row.name}
        actions={[{ id: 'revoke', label: 'Revoke', reason: 'required', ...actionCallbacks(vi.fn<Run>().mockResolvedValue(ok)) }]}
        onRowsSucceeded={vi.fn()} onClear={() => setIds([])} />
    );
  }
  render(<Harness />, { wrapper: I18nProvider });

  reason('외부 해제 후 유지될 사유');
  expect(reloadAsks()).toBe(true);

  // Selection becomes empty from outside (e.g., last checkbox unticked or filter).
  act(() => setSelected([]));
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(reloadAsks()).toBe(true);

  // Re-selecting a row restores the typed reason.
  act(() => setSelected(['1']));
  expect(screen.getByRole('textbox')).toHaveValue('외부 해제 후 유지될 사유');
  expect(reloadAsks()).toBe(true);
});

it('#4801 4: separates unknown rows in onLeaveDuringWait when separateUnknownOnLeave is true outside rowSelection', async () => {
  const onLeaveDuringWait = vi.fn();
  const run = vi.fn<Run>()
    .mockResolvedValueOnce({ kind: 'unknown', message: 'Lost A' })
    .mockResolvedValueOnce({ kind: 'retry-after', seconds: 60, message: 'Slow down' });
  const view = render(
    <BatchActionBar rows={rows} selectedIds={['0', '1']} getRowId={row => row.id}
      getRowLabel={row => row.name}
      actions={[{ id: 'revoke', label: 'Revoke', reason: 'required', ...actionCallbacks(run) }]}
      onRowsSucceeded={vi.fn()} onLeaveDuringWait={onLeaveDuringWait} separateUnknownOnLeave />,
    { wrapper: I18nProvider },
  );
  reason();
  submit();
  await screen.findByText('Mina · 대기 중');
  view.unmount();
  expect(onLeaveDuringWait).toHaveBeenCalledExactlyOnceWith(0, [], [
    { rowId: '0', label: 'Hyun', reason: 'Lost A' },
  ]);
});

it('C6: clears the sent reason and reload guard when retry after refusal or unknown succeeds with no failure/unknown left', async () => {
  const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  let sentRequests: { rowId: string; key: string; reason: string | undefined }[] = [];
  let keySeq = 0;
  const send = vi.fn<BatchAction<Row, { rowId: string; key: string; reason: string | undefined }>['send']>()
    .mockResolvedValueOnce({ kind: 'refused', message: 'Conflict' })
    .mockResolvedValueOnce(ok)
    .mockResolvedValueOnce({ kind: 'unknown', message: 'Lost' })
    .mockResolvedValueOnce(ok);
  const action: BatchAction<Row, { rowId: string; key: string; reason: string | undefined }> = {
    id: 'revoke',
    label: 'Revoke',
    reason: 'required',
    canSend: () => null,
    prepare: (row, entered) => ({ rowId: row.id, key: `k-${++keySeq}`, reason: entered }),
    send: async (request, ctx) => {
      sentRequests.push(request);
      return send(request, ctx);
    },
  };
  let setSelected!: (ids: string[]) => void;
  function Harness() {
    const [ids, setIds] = useState(['0']);
    setSelected = setIds;
    return (
      <BatchActionBar rows={rows} selectedIds={ids} getRowId={row => row.id} getRowLabel={row => row.name}
        actions={[action]} onRowsSucceeded={done => setIds(prev => prev.filter(id => !done.includes(id)))} />
    );
  }
  render(<Harness />, { wrapper: I18nProvider });

  // 1. Definite refusal -> retry without editing reason -> succeeds -> reason cleared and reload does not ask.
  reason('재시도 사유');
  submit();
  await screen.findByText('0개 완료 · 1개 실패');
  expect(reloadAsks()).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '실패한 행만 다시 시도' }));
  await screen.findByText('1개 완료 · 0개 실패');
  expect(reloadAsks()).toBe(false);
  act(() => setSelected(['1']));
  expect(screen.getByRole('textbox')).toHaveValue('');

  // 2. Unknown result -> confirm without editing reason -> replays original key/reason -> succeeds -> reason cleared and reload does not ask.
  sentRequests = [];
  reason('미확정 사유');
  submit();
  await screen.findByText('0개 완료 · 1개 실패');
  expect(reloadAsks()).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '실패한 행만 다시 시도' }));
  await screen.findByText('1개 완료 · 0개 실패');
  expect(sentRequests).toHaveLength(2);
  expect(sentRequests[1]).toEqual(sentRequests[0]);
  expect(reloadAsks()).toBe(false);
  act(() => setSelected(['0']));
  expect(screen.getByRole('textbox')).toHaveValue('');
});

it('C6: keeps a newly typed reason and reload guard when confirming an earlier unknown request succeeds with its original key and reason', async () => {
  const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  const sentRequests: { rowId: string; key: string; reason: string | undefined }[] = [];
  let keySeq = 0;
  const send = vi.fn<BatchAction<Row, { rowId: string; key: string; reason: string | undefined }>['send']>()
    .mockResolvedValueOnce({ kind: 'unknown', message: 'Lost' })
    .mockResolvedValueOnce(ok);
  const action: BatchAction<Row, { rowId: string; key: string; reason: string | undefined }> = {
    id: 'revoke',
    label: 'Revoke',
    reason: 'required',
    canSend: () => null,
    prepare: (row, entered) => ({ rowId: row.id, key: `k-${++keySeq}`, reason: entered }),
    send: async (request, ctx) => {
      sentRequests.push(request);
      return send(request, ctx);
    },
  };
  let setSelected!: (ids: string[]) => void;
  function Harness() {
    const [ids, setIds] = useState(['0']);
    setSelected = setIds;
    return (
      <BatchActionBar rows={rows} selectedIds={ids} getRowId={row => row.id} getRowLabel={row => row.name}
        actions={[action]} onRowsSucceeded={done => setIds(prev => prev.filter(id => !done.includes(id)))} />
    );
  }
  render(<Harness />, { wrapper: I18nProvider });

  reason('원래 보낸 사유');
  submit();
  await screen.findByText('0개 완료 · 1개 실패');

  // Type a brand-new reason before confirming the unknown row.
  reason('새로 적은 사유');
  fireEvent.click(screen.getByRole('button', { name: '실패한 행만 다시 시도' }));
  await screen.findByText('1개 완료 · 0개 실패');

  // Original request key and reason were preserved on confirmation.
  expect(sentRequests).toHaveLength(2);
  expect(sentRequests[1]).toEqual({ rowId: '0', key: sentRequests[0]!.key, reason: '원래 보낸 사유' });
  // Newly typed reason stays and still guards reload.
  expect(reloadAsks()).toBe(true);
  act(() => setSelected(['1']));
  expect(screen.getByRole('textbox')).toHaveValue('새로 적은 사유');
});

it('C6: keeps reason and reload guard when a row goes away before send so no request actually succeeded', async () => {
  const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  let rowAvailable = true;
  const send = vi.fn<BatchAction<Row, { rowId: string; reason: string | undefined }>['send']>()
    .mockResolvedValueOnce({ kind: 'refused', message: 'Conflict' });
  const action: BatchAction<Row, { rowId: string; reason: string | undefined }> = {
    id: 'revoke',
    label: 'Revoke',
    reason: 'required',
    canSend: () => (rowAvailable ? null : 'gone'),
    prepare: (row, entered) => ({ rowId: row.id, reason: entered }),
    send,
  };
  let setSelected!: (ids: string[]) => void;
  function Harness() {
    const [ids, setIds] = useState(['0']);
    setSelected = setIds;
    return (
      <BatchActionBar rows={rows} selectedIds={ids} getRowId={row => row.id} getRowLabel={row => row.name}
        actions={[action]} onRowsSucceeded={done => setIds(prev => prev.filter(id => !done.includes(id)))}
        onRowsUnavailable={gone => setIds(prev => prev.filter(id => !gone.includes(id)))} />
    );
  }
  render(<Harness />, { wrapper: I18nProvider });

  reason('사라질 행 사유');
  submit();
  await screen.findByText('0개 완료 · 1개 실패');
  expect(send).toHaveBeenCalledTimes(1);

  // Row goes away before the retry sends.
  rowAvailable = false;
  fireEvent.click(screen.getByRole('button', { name: '실패한 행만 다시 시도' }));
  await screen.findByText('0개 완료 · 0개 실패');
  expect(send).toHaveBeenCalledTimes(1);

  // Reason was not sent/succeeded in this run, so it and its guard stay.
  expect(reloadAsks()).toBe(true);
  act(() => setSelected(['1']));
  expect(screen.getByRole('textbox')).toHaveValue('사라질 행 사유');
});

it('C6: keeps newly typed reason B and reload guard when main button only confirms an earlier unknown request A', async () => {
  const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  const sentRequests: { rowId: string; key: string; reason: string | undefined }[] = [];
  let keySeq = 0;
  const send = vi.fn<BatchAction<Row, { rowId: string; key: string; reason: string | undefined }>['send']>()
    .mockResolvedValueOnce({ kind: 'unknown', message: 'Lost' })
    .mockResolvedValueOnce(ok);
  const action: BatchAction<Row, { rowId: string; key: string; reason: string | undefined }> = {
    id: 'revoke',
    label: 'Revoke',
    reason: 'required',
    canSend: () => null,
    prepare: (row, entered) => ({ rowId: row.id, key: `k-${++keySeq}`, reason: entered }),
    send: async (request, ctx) => {
      sentRequests.push(request);
      return send(request, ctx);
    },
  };
  let setSelected!: (ids: string[]) => void;
  function Harness() {
    const [ids, setIds] = useState(['0']);
    setSelected = setIds;
    return (
      <BatchActionBar rows={rows} selectedIds={ids} getRowId={row => row.id} getRowLabel={row => row.name}
        actions={[action]} onRowsSucceeded={done => setIds(prev => prev.filter(id => !done.includes(id)))} />
    );
  }
  render(<Harness />, { wrapper: I18nProvider });

  reason('이전 요청 사유 A');
  submit();
  await screen.findByText('0개 완료 · 1개 실패');

  // Type a brand-new reason B and click the main action button (which only replays unknown request A).
  reason('새로 적은 사유 B');
  submit();
  await screen.findByText('1개 완료 · 0개 실패');

  expect(sentRequests).toHaveLength(2);
  expect(sentRequests[1]).toEqual({ rowId: '0', key: sentRequests[0]!.key, reason: '이전 요청 사유 A' });
  expect(reloadAsks()).toBe(true);
  act(() => setSelected(['1']));
  expect(screen.getByRole('textbox')).toHaveValue('새로 적은 사유 B');
});
