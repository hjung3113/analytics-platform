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
