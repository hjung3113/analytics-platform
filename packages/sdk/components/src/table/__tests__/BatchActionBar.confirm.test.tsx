/** #4694: an action may ask before it sends, and offer an undo for what succeeded. */
import { I18nProvider } from '@ap/kernel';
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Result } from '@ap/contracts';
import { BatchActionBar, type BatchAction, type BatchRowOutcome } from '../BatchActionBar';

afterEach(cleanup);

type Row = { id: string; name: string; version?: number };
const rows: Row[] = [{ id: 'a', name: 'Alpha', version: 1 }, { id: 'b', name: 'Beta', version: 1 }, { id: 'c', name: 'Gamma', version: 1 }];
const done: BatchRowOutcome = { kind: 'done' };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

type Options = Partial<BatchAction<Row, Row>> & { selected?: string[]; initialRows?: Row[]; onRunChange?: (signal: AbortSignal | null) => void };
function setup({ selected = ['a', 'b'], initialRows = rows, onRunChange, ...over }: Options) {
  const send = vi.fn(over.send ?? (async () => done));
  const prepare = vi.fn((row: Row) => row);
  let select!: (ids: string[]) => void;
  let allow!: (canSend: BatchAction<Row, Row>['canSend'] | null) => void;
  let setList!: (next: Row[]) => void;
  let setActionKey!: (next: string | undefined) => void;
  function Harness() {
    const [ids, setIds] = useState(selected);
    const [list, updateList] = useState(initialRows);
    const [confirmKey, updateActionKey] = useState<string | undefined>(over.confirmKey);
    const [canSend, setCanSend] = useState<{ of: BatchAction<Row, Row>['canSend'] } | null>({ of: () => null });
    select = setIds;
    allow = of => setCanSend(of && { of });
    setList = updateList;
    setActionKey = updateActionKey;
    const action = canSend && { id: 'apply', label: 'Apply', reason: 'optional' as const, ...over, confirmKey, canSend: canSend.of, prepare, send };
    return <BatchActionBar rows={list} selectedIds={ids} getRowId={row => row.id} getRowLabel={row => row.name}
      actions={action ? [action] : []} onRunChange={onRunChange} onClear={() => setIds([])}
      onRowsSucceeded={ok => setIds(current => current.filter(id => !ok.includes(id)))} />;
  }
  const view = render(<Harness />, { wrapper: I18nProvider });
  return {
    view, send, prepare,
    select: (ids: string[]) => act(() => select(ids)),
    allow: (of: BatchAction<Row, Row>['canSend'] | null) => act(() => allow(of)),
    setRows: (next: Row[]) => act(() => setList(next)),
    setConfirmKey: (next: string | undefined) => act(() => setActionKey(next)),
  };
}
const apply = () => screen.getByRole('button', { name: 'Apply' });
const press = () => { apply().focus(); fireEvent.click(apply()); };
const CHANGED = '확인하는 동안 선택이나 권한이 바뀌어 보내지 않았습니다. 다시 확인해 주세요.';
const UNKNOWN_FIRST = '앞서 보낸 결과를 아직 확인하지 못한 행은 보내지 않았습니다. 먼저 결과를 확인해 주세요.';

describe('confirm', () => {
  it('asks with the rows and the reason, and touches nothing before yes', async () => {
    const answer = deferred<boolean>();
    const confirm = vi.fn(() => answer.promise);
    const onRunChange = vi.fn();
    const { send, prepare } = setup({ confirm, onRunChange });
    fireEvent.change(screen.getByRole('textbox'), { target: { value: ' Annual ' } });
    press();
    fireEvent.click(apply());
    expect(confirm.mock.calls).toEqual([[[rows[0], rows[1]], 'Annual']]);
    await act(async () => {});
    expect(prepare).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(onRunChange).not.toHaveBeenCalled();
    expect(apply()).toBeEnabled();
    await act(async () => answer.resolve(true));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('status')).toHaveTextContent('2개 완료 · 0개 실패');
  });

  it.each(['no', 'a rejection'])('returns focus to the button after %s and can ask again', async kind => {
    const answer = deferred<boolean>();
    const confirm = vi.fn(() => answer.promise);
    const { send } = setup({ confirm });
    press();
    apply().blur();
    await act(async () => { if (kind === 'no') answer.resolve(false); else answer.reject(new Error('closed')); });
    expect(apply()).toHaveFocus();
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(apply());
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a row was added', (h: ReturnType<typeof setup>) => h.select(['a', 'b', 'c'])],
    ['a row was removed', (h: ReturnType<typeof setup>) => h.select(['a'])],
    ['the selection was replaced', (h: ReturnType<typeof setup>) => h.select(['a', 'c'])],
    ['a row lost its permission', (h: ReturnType<typeof setup>) => h.allow(row => row.id === 'b' ? 'No permission' : null)],
    ['the action went away', (h: ReturnType<typeof setup>) => h.allow(null)],
  ])('sends nothing when %s while asking', async (_name, change) => {
    const answer = deferred<boolean>();
    const harness = setup({ confirm: () => answer.promise });
    press();
    change(harness);
    await act(async () => answer.resolve(true));
    expect(harness.prepare).not.toHaveBeenCalled();
    expect(harness.send).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent(CHANGED);
  });

  it('forgets the question once the bar is cleared or gone', async () => {
    const first = deferred<boolean>();
    const cleared = setup({ confirm: () => first.promise });
    press();
    fireEvent.click(screen.getByRole('button', { name: '선택 해제' }));
    await act(async () => first.resolve(true));
    expect(cleared.send).not.toHaveBeenCalled();
    expect(screen.queryByText(CHANGED)).toBeNull();
    cleared.view.unmount();

    const second = deferred<boolean>();
    const gone = setup({ confirm: () => second.promise });
    press();
    gone.view.unmount();
    await act(async () => second.resolve(true));
    expect(gone.send).not.toHaveBeenCalled();
  });

  it('retries failed rows without asking again', async () => {
    const confirm = vi.fn(async () => true);
    const { send } = setup({ confirm, send: async row => row.id === 'b' ? { kind: 'refused', message: 'Busy' } : done });
    press();
    fireEvent.click(await screen.findByRole('button', { name: '실패한 행만 다시 시도' }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    expect(confirm).toHaveBeenCalledOnce();
  });

  it('sends nothing when a row confirm key changes while asking', async () => {
    const answer = deferred<boolean>();
    const harness = setup({
      confirm: () => answer.promise,
      rowConfirmKey: row => `${row.name}:${row.version}`,
    });
    press();
    harness.setRows(rows.map(row => row.id === 'b' ? { ...row, version: 2 } : row));
    await act(async () => answer.resolve(true));
    expect(harness.prepare).not.toHaveBeenCalled();
    expect(harness.send).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent(CHANGED);
  });

  it('sends nothing when the action confirm key changes while asking', async () => {
    const answer = deferred<boolean>();
    const harness = setup({
      confirm: () => answer.promise,
      confirmKey: 'mode:open',
    });
    press();
    harness.setConfirmKey('mode:restricted');
    await act(async () => answer.resolve(true));
    expect(harness.prepare).not.toHaveBeenCalled();
    expect(harness.send).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent(CHANGED);
  });

  it('does not send a later row whose confirm key changed before its first send', async () => {
    const first = deferred<BatchRowOutcome>();
    const harness = setup({
      confirm: async () => true,
      rowConfirmKey: row => `${row.name}:${row.version}`,
      send: async row => row.id === 'a' ? first.promise : done,
    });
    press();
    await waitFor(() => expect(harness.send).toHaveBeenCalledTimes(1));
    harness.setRows(rows.map(row => row.id === 'b' ? { ...row, version: 2 } : row));
    await act(async () => first.resolve(done));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('1개 완료 · 1개 실패'));
    expect(harness.send.mock.calls.map(([row]) => row.id)).toEqual(['a']);
    expect(screen.getByRole('listitem')).toHaveTextContent(`Beta · ${CHANGED}`);
  });

  it('sends only the row ids approved by confirm when it returns a subset', async () => {
    const harness = setup({
      selected: ['a', 'b'],
      confirm: async () => ['b'],
    });
    press();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('1개 완료 · 0개 실패'));
    expect(harness.prepare.mock.calls.map(([row]) => row.id)).toEqual(['b']);
    expect(harness.send.mock.calls.map(([row]) => row.id)).toEqual(['b']);
  });

  it('never plans a selected id that had no row when confirm opened, even if it returns later', async () => {
    const first = deferred<BatchRowOutcome>();
    const confirm = vi.fn(async () => true as const);
    const harness = setup({
      selected: ['a', 'b'],
      initialRows: [rows[0]!],
      confirm,
      send: async row => row.id === 'a' ? first.promise : done,
    });
    press();
    await waitFor(() => expect(harness.send).toHaveBeenCalledTimes(1));
    expect(confirm.mock.calls).toEqual([[[rows[0]], undefined]]);
    harness.setRows([rows[0]!, rows[1]!]);
    await act(async () => first.resolve(done));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('1개 완료 · 0개 실패'));
    expect(harness.prepare.mock.calls.map(([row]) => row.id)).toEqual(['a']);
    expect(harness.send.mock.calls.map(([row]) => row.id)).toEqual(['a']);
  });

  it('rejects a confirm id list that names a selected id not handed to confirm', async () => {
    const confirm = vi.fn(async () => ['a', 'b'] as const);
    const harness = setup({
      selected: ['a', 'b'],
      initialRows: [rows[0]!],
      confirm,
    });
    press();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(CHANGED));
    expect(confirm.mock.calls).toEqual([[[rows[0]], undefined]]);
    expect(harness.prepare).not.toHaveBeenCalled();
    expect(harness.send).not.toHaveBeenCalled();
  });

  it.each(['rowConfirmKey', 'confirmKey'] as const)('asks confirm again on retry with the same reason when %s changed', async kind => {
    const first = deferred<BatchRowOutcome>();
    const retryAnswer = deferred<boolean>();
    const confirm = vi.fn<NonNullable<BatchAction<Row, Row>['confirm']>>()
      .mockResolvedValueOnce(true)
      .mockImplementationOnce(() => retryAnswer.promise);
    const harness = setup({
      confirm,
      confirmKey: 'mode:open',
      rowConfirmKey: row => `${row.name}:${row.version}`,
      send: async row => {
        if (row.id === 'a') return first.promise;
        return kind === 'rowConfirmKey' ? done : { kind: 'refused', message: 'Busy' };
      },
    });
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '  Annual  ' } });
    press();
    await waitFor(() => expect(harness.send).toHaveBeenCalledTimes(1));
    if (kind === 'rowConfirmKey') {
      harness.setRows(rows.map(row => row.id === 'b' ? { ...row, version: 2 } : row));
    }
    await act(async () => first.resolve(done));
    const retry = await screen.findByRole('button', { name: '실패한 행만 다시 시도' });
    if (kind === 'confirmKey') harness.setConfirmKey('mode:restricted');
    fireEvent.click(retry);
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
    expect(confirm.mock.calls[1]).toEqual([[kind === 'rowConfirmKey' ? { ...rows[1], version: 2 } : rows[1]], 'Annual']);
    // Nothing is prepared or sent before the new approval.
    expect(harness.send).toHaveBeenCalledTimes(kind === 'rowConfirmKey' ? 1 : 2);
    await act(async () => retryAnswer.resolve(true));
    await waitFor(() => expect(harness.send).toHaveBeenCalledTimes(kind === 'rowConfirmKey' ? 2 : 3));
  });

  it.each(['confirmKey', 'rowConfirmKey'] as const)('blocks an after-unapplied resend after a wait when %s changed', async kind => {
    vi.useFakeTimers();
    try {
      const send = vi.fn<BatchAction<Row, Row>['send']>()
        .mockResolvedValueOnce({ kind: 'retry-after', seconds: 3, message: 'Slow down' })
        .mockResolvedValue(done);
      const harness = setup({
        confirm: async () => true,
        confirmKey: 'mode:open',
        rowConfirmKey: row => `${row.name}:${row.version}`,
        send,
      });
      press();
      await vi.advanceTimersByTimeAsync(0);
      expect(send).toHaveBeenCalledTimes(1);
      if (kind === 'confirmKey') harness.setConfirmKey('mode:restricted');
      else harness.setRows(rows.map(row => row.id === 'a' ? { ...row, version: 2 } : row));
      await vi.advanceTimersByTimeAsync(3000);
      await act(async () => {});
      expect(send.mock.calls.map(([row]) => row.id)).toEqual(kind === 'confirmKey' ? ['a'] : ['a', 'b']);
      expect(screen.getByRole('status')).toHaveTextContent(kind === 'confirmKey' ? '0개 완료 · 2개 실패' : '1개 완료 · 1개 실패');
      expect(screen.getAllByRole('listitem')[0]).toHaveTextContent(`Alpha · ${CHANGED}`);
    } finally {
      vi.useRealTimers();
    }
  });

  it('treats a throwing rowConfirmKey as unreadable at question open and on retry', async () => {
    let shouldThrow = true;
    const confirm = vi.fn(async () => true as const);
    const harness = setup({
      confirm,
      rowConfirmKey: row => {
        if (shouldThrow) throw new Error('unreadable');
        return `${row.name}:${row.version}`;
      },
    });
    press();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(CHANGED));
    expect(harness.prepare).not.toHaveBeenCalled();
    expect(harness.send).not.toHaveBeenCalled();

    // Now allow reading at question open, then throw before row b's send and during retry.
    shouldThrow = false;
    const first = deferred<BatchRowOutcome>();
    const retryConfirm = vi.fn(async () => true as const);
    harness.view.unmount();
    const second = setup({
      confirm: retryConfirm,
      rowConfirmKey: row => {
        if (shouldThrow && row.id === 'b') throw new Error('unreadable');
        return `${row.name}:${row.version}`;
      },
      send: async row => row.id === 'a' ? first.promise : done,
    });
    press();
    await waitFor(() => expect(second.send).toHaveBeenCalledTimes(1));
    shouldThrow = true;
    await act(async () => first.resolve(done));
    const retry = await screen.findByRole('button', { name: '실패한 행만 다시 시도' });
    expect(screen.getByRole('listitem')).toHaveTextContent(`Beta · ${CHANGED}`);
    fireEvent.click(retry);
    await waitFor(() => expect(retryConfirm).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(CHANGED));
    expect(second.send).toHaveBeenCalledTimes(1);
  });

  it('re-checks an unknown result with its original request without asking again even after keys change', async () => {
    const confirm = vi.fn(async () => true as const);
    const send = vi.fn<BatchAction<Row, Row>['send']>()
      .mockResolvedValueOnce({ kind: 'unknown', message: 'Lost' })
      .mockResolvedValueOnce(done);
    const harness = setup({
      selected: ['a'],
      confirm,
      confirmKey: 'mode:open',
      rowConfirmKey: row => `${row.name}:${row.version}`,
      send,
    });
    press();
    const retry = await screen.findByRole('button', { name: '실패한 행만 다시 시도' });
    const firstRequest = harness.prepare.mock.results[0]?.value;
    harness.setConfirmKey('mode:restricted');
    harness.setRows(rows.map(row => row.id === 'a' ? { ...row, version: 2 } : row));
    fireEvent.click(retry);
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(confirm).toHaveBeenCalledOnce();
    expect(harness.prepare).toHaveBeenCalledOnce();
    expect(send.mock.calls[1]?.[0]).toBe(firstRequest);
    expect(send.mock.calls[1]?.[1].attempt).toBe('after-unknown');
  });

  it.each(['mixed', 'only-unknown'] as const)('skips an earlier unknown row with another confirmKey in a new run (%s) and keeps it for its own confirmation', async mode => {
    const confirm = vi.fn(async () => true as const);
    const send = vi.fn<BatchAction<Row, Row>['send']>()
      .mockResolvedValueOnce({ kind: 'unknown', message: 'Lost' })
      .mockResolvedValue(done);
    const harness = setup({
      selected: ['a'],
      confirm,
      confirmKey: 'mode:open',
      send,
    });
    press();
    await screen.findByRole('button', { name: '실패한 행만 다시 시도' });
    const firstRequest = harness.prepare.mock.results[0]?.value;

    harness.setConfirmKey('mode:restricted');
    if (mode === 'mixed') harness.select(['a', 'b']);
    press();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(UNKNOWN_FIRST));

    if (mode === 'mixed') {
      await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
      expect(send.mock.calls[1]?.[0].id).toBe('b');
      expect(send.mock.calls[1]?.[1].attempt).toBe('first');
      expect(screen.getByRole('status')).toHaveTextContent('1개 완료 · 0개 실패');
      expect(screen.getByRole('list', { name: '이전 실행의 미확정 결과' })).toHaveTextContent('Alpha · Lost');
      const confirmEarlier = screen.getByRole('button', { name: 'Apply 결과 확인' });
      fireEvent.click(confirmEarlier);
      await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
      expect(send.mock.calls[2]?.[0]).toBe(firstRequest);
      expect(send.mock.calls[2]?.[1].attempt).toBe('after-unknown');
      expect(confirm).toHaveBeenCalledTimes(2);
    } else {
      expect(send).toHaveBeenCalledTimes(1);
      expect(harness.prepare).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('listitem')).toHaveTextContent('Alpha · Lost');
      const retry = screen.getByRole('button', { name: '실패한 행만 다시 시도' });
      fireEvent.click(retry);
      await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
      expect(send.mock.calls[1]?.[0]).toBe(firstRequest);
      expect(send.mock.calls[1]?.[1].attempt).toBe('after-unknown');
      expect(confirm).toHaveBeenCalledTimes(2);
    }
  });

  it('blocks an after-unapplied resend after a wait when rowConfirmKey throws', async () => {
    vi.useFakeTimers();
    try {
      let shouldThrow = false;
      const send = vi.fn<BatchAction<Row, Row>['send']>()
        .mockResolvedValueOnce({ kind: 'retry-after', seconds: 3, message: 'Slow down' })
        .mockResolvedValue(done);
      setup({
        selected: ['a'],
        confirm: async () => true,
        rowConfirmKey: row => {
          if (shouldThrow) throw new Error('unreadable');
          return `${row.name}:${row.version}`;
        },
        send,
      });
      press();
      await vi.advanceTimersByTimeAsync(0);
      expect(send).toHaveBeenCalledTimes(1);
      shouldThrow = true;
      await vi.advanceTimersByTimeAsync(3000);
      await act(async () => {});
      expect(send).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('status')).toHaveTextContent('0개 완료 · 1개 실패');
      expect(screen.getByRole('listitem')).toHaveTextContent(`Alpha · ${CHANGED}`);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['refused', 'subset', 'changed-while-asking', 'mixed-failed-and-unknown'] as const)('handles retry re-approval edge case: %s', async scenario => {
    const retryAnswer = deferred<boolean | readonly string[]>();
    const confirm = vi.fn<NonNullable<BatchAction<Row, Row>['confirm']>>()
      .mockResolvedValueOnce(true)
      .mockImplementationOnce(() => retryAnswer.promise);
    const send = vi.fn<BatchAction<Row, Row>['send']>()
      .mockImplementation(async row => {
        if (send.mock.calls.length <= 2) {
          if (scenario === 'mixed-failed-and-unknown' && row.id === 'a') return { kind: 'unknown', message: 'Lost' };
          return { kind: 'refused', message: 'Busy' };
        }
        return done;
      });
    const harness = setup({
      selected: ['a', 'b'],
      confirm,
      confirmKey: 'mode:open',
      rowConfirmKey: row => `${row.name}:${row.version}`,
      send,
    });
    press();
    const retry = await screen.findByRole('button', { name: '실패한 행만 다시 시도' });
    const firstARequest = harness.prepare.mock.results[0]?.value;
    harness.setConfirmKey('mode:restricted');
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));

    if (scenario === 'refused') {
      retry.blur();
      await act(async () => retryAnswer.resolve(false));
      expect(send).toHaveBeenCalledTimes(2);
      expect(retry).toHaveFocus();
    } else if (scenario === 'subset') {
      await act(async () => retryAnswer.resolve(['b']));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
      expect(send.mock.calls[2]?.[0].id).toBe('b');
      expect(screen.getByRole('status')).toHaveTextContent('1개 완료 · 1개 실패');
      expect(screen.getByRole('listitem')).toHaveTextContent('Alpha · Busy');
    } else if (scenario === 'changed-while-asking') {
      harness.setRows(rows.map(row => row.id === 'b' ? { ...row, version: 2 } : row));
      retry.blur();
      await act(async () => retryAnswer.resolve(true));
      expect(send).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('status')).toHaveTextContent(CHANGED);
      expect(retry).toHaveFocus();
    } else {
      // Only the failed row 'b' was asked; 'a' (sent-unknown) was not asked and replays its original request.
      expect(confirm.mock.calls[1]?.[0].map(r => r.id)).toEqual(['b']);
      await act(async () => retryAnswer.resolve(true));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(4));
      expect(send.mock.calls[2]?.[0]).toBe(firstARequest);
      expect(send.mock.calls[2]?.[1].attempt).toBe('after-unknown');
      expect(send.mock.calls[3]?.[0].id).toBe('b');
      expect(send.mock.calls[3]?.[1].attempt).toBe('first');
    }
  });

  it.each(['confirmKey changed', 'rowConfirmKey throws', 'canSend refuses'] as const)('replays an earlier ledger unknown result without asking or checking canSend when %s', async change => {
    let shouldThrow = false;
    const confirm = vi.fn(async () => true as const);
    const send = vi.fn<BatchAction<Row, Row>['send']>()
      .mockResolvedValueOnce({ kind: 'unknown', message: 'Lost' })
      .mockResolvedValue(done);
    const harness = setup({
      selected: ['a'],
      confirm,
      confirmKey: 'mode:open',
      rowConfirmKey: row => {
        if (shouldThrow) throw new Error('unreadable');
        return `${row.name}:${row.version}`;
      },
      send,
    });
    press();
    await screen.findByRole('button', { name: '실패한 행만 다시 시도' });
    const firstRequest = harness.prepare.mock.results[0]?.value;

    // Move row 'a' into the ledger-only list by running row 'b'.
    harness.select(['b']);
    press();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('list', { name: '이전 실행의 미확정 결과' })).toHaveTextContent('Alpha · Lost');

    harness.select(['a']);
    if (change === 'confirmKey changed') harness.setConfirmKey('mode:restricted');
    if (change === 'rowConfirmKey throws') shouldThrow = true;
    if (change === 'canSend refuses') harness.allow(() => 'Denied');
    fireEvent.click(screen.getByRole('button', { name: 'Apply 결과 확인' }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[2]?.[0]).toBe(firstRequest);
    expect(send.mock.calls[2]?.[1].attempt).toBe('after-unknown');
  });

  it('tracks the newly approved confirmKey when a retried failed row becomes unknown', async () => {
    const confirm = vi.fn(async () => true as const);
    const send = vi.fn<BatchAction<Row, Row>['send']>()
      .mockResolvedValueOnce({ kind: 'refused', message: 'Busy' })
      .mockResolvedValueOnce({ kind: 'unknown', message: 'Lost on retry' })
      .mockResolvedValue(done);
    const harness = setup({
      selected: ['a'],
      confirm,
      confirmKey: 'mode:open',
      send,
    });
    press();
    const retry = await screen.findByRole('button', { name: '실패한 행만 다시 시도' });
    harness.setConfirmKey('mode:restricted');
    fireEvent.click(retry);
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    const retriedRequest = harness.prepare.mock.results[1]?.value;

    // Switching back to mode:open must NOT replay the mode:restricted unknown request in a new run.
    harness.setConfirmKey('mode:open');
    press();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(UNKNOWN_FIRST));
    expect(send).toHaveBeenCalledTimes(2);

    // A new run with the matching confirmKey (mode:restricted) replays the unknown request.
    harness.setConfirmKey('mode:restricted');
    press();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    expect(send.mock.calls[2]?.[0]).toBe(retriedRequest);
    expect(send.mock.calls[2]?.[1].attempt).toBe('after-unknown');
  });

  it('does not re-send or double-count a reselected settled-ok row or a dropped-before-send row on retry', async () => {
    const onSuccess = vi.fn();
    const send = vi.fn<BatchAction<Row, Row>['send']>()
      .mockImplementation(async row => row.id === 'b' ? { kind: 'refused', message: 'Busy' } : done);
    const harness = setup({
      selected: ['a', 'b', 'c'],
      confirm: async () => true,
      send,
    });
    harness.allow(row => row.id === 'c' ? 'gone' : null);
    press();
    const retry = await screen.findByRole('button', { name: '실패한 행만 다시 시도' });
    expect(screen.getByRole('status')).toHaveTextContent('1개 완료 · 1개 실패');
    expect(send.mock.calls.map(([row]) => row.id)).toEqual(['a', 'b']);

    // Reselect settled-ok 'a' and make previously dropped 'c' sendable again, then click retry.
    harness.allow(() => null);
    harness.select(['a', 'b', 'c']);
    send.mockResolvedValue(done);
    fireEvent.click(retry);
    await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    expect(send.mock.calls[2]?.[0].id).toBe('b');
    expect(screen.getByRole('status')).toHaveTextContent('2개 완료 · 0개 실패');
    expect(onSuccess).not.toHaveBeenCalled();
  });
});

describe('undo', () => {
  const undoButton = () => screen.getByRole('button', { name: '일괄 변경 되돌리기' });
  const ok: Result<unknown> = { ok: true, value: null };

  it('stays next to the result after the selection is empty and says what it did', async () => {
    const answer = deferred<Result<unknown>>();
    const undo = vi.fn(() => answer.promise);
    setup({ undo });
    press();
    await waitFor(() => expect(undoButton()).toBeEnabled());
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
    undoButton().focus();
    fireEvent.click(undoButton());
    fireEvent.click(undoButton());
    expect(undo.mock.calls).toEqual([[['a', 'b']]]);
    expect(undoButton()).toBeDisabled();
    await act(async () => answer.resolve(ok));
    expect(screen.queryByRole('button', { name: '일괄 변경 되돌리기' })).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('2개를 되돌렸습니다.');
    expect(screen.getByRole('status')).toHaveFocus();
  });

  it('shows both halves of a partly failed run and undoes only the succeeded rows, once', async () => {
    let busy = true;
    const undo = vi.fn(async () => ok);
    const { send } = setup({ selected: ['a', 'b', 'c'], undo, send: async row => row.id === 'b' && busy ? { kind: 'refused', message: 'Busy' } : done });
    press();
    await waitFor(() => expect(undoButton()).toBeEnabled());
    expect(screen.getByText('완료: Alpha, Gamma')).toBeInTheDocument();
    expect(screen.getByRole('listitem')).toHaveTextContent('Beta · Busy');
    fireEvent.click(undoButton());
    await waitFor(() => expect(screen.queryByRole('button', { name: '일괄 변경 되돌리기' })).toBeNull());
    expect(screen.getByRole('listitem')).toHaveTextContent('Beta · Busy');
    busy = false;
    fireEvent.click(screen.getByRole('button', { name: '실패한 행만 다시 시도' }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(4));
    fireEvent.click(await screen.findByRole('button', { name: '일괄 변경 되돌리기' }));
    await waitFor(() => expect(undo).toHaveBeenCalledTimes(2));
    expect(undo.mock.calls).toEqual([[['a', 'c']], [['b']]]);
  });

  it.each([
    ['refused', async (): Promise<Result<unknown>> => ({ ok: false, reason: 'conflict', detail: 'Changed since.' }), 'Changed since. 변경은 그대로 남아 있습니다.'],
    ['unanswered', async (): Promise<Result<unknown>> => ({ ok: false, reason: 'unavailable' }), '되돌렸는지 확인하지 못했습니다.'],
    ['thrown', async (): Promise<Result<unknown>> => { throw new Error('lost'); }, '되돌렸는지 확인하지 못했습니다.'],
  ])('keeps the button and its focus when the undo is %s', async (_name, undo, message) => {
    setup({ undo });
    press();
    await waitFor(() => expect(undoButton()).toBeEnabled());
    undoButton().focus();
    fireEvent.click(undoButton());
    expect(await screen.findByText(text => text.includes(message))).toBeInTheDocument();
    expect(undoButton()).toBeEnabled();
    expect(undoButton()).toHaveFocus();
  });

  it('counts only the rows the undo restored and shows the note about the others', async () => {
    setup({ undo: async () => ({ ok: true, value: null, undoneIds: ['b'], note: 'Alpha changed since.' }) });
    press();
    await waitFor(() => expect(undoButton()).toBeEnabled());
    fireEvent.click(undoButton());
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('1개를 되돌렸습니다.'));
    expect(screen.getByRole('status')).toHaveTextContent('Alpha changed since.');
    expect(screen.queryByRole('button', { name: '일괄 변경 되돌리기' })).toBeNull();
  });

  it('shows only the note when nothing was left to restore', async () => {
    setup({ undo: async () => ({ ok: true, value: null, undoneIds: [], note: 'All changed since.' }) });
    press();
    await waitFor(() => expect(undoButton()).toBeEnabled());
    fireEvent.click(undoButton());
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('All changed since.'));
    expect(screen.getByRole('status')).not.toHaveTextContent('되돌렸습니다');
  });

  it('keeps only the rows a partly refused undo left, and offers those again', async () => {
    const undo = vi.fn<NonNullable<BatchAction<Row, Row>['undo']>>()
      .mockResolvedValueOnce({ ok: false, reason: 'conflict', detail: 'Beta: busy.', undoneIds: ['a'] })
      .mockResolvedValueOnce(ok);
    setup({ undo });
    press();
    await waitFor(() => expect(undoButton()).toBeEnabled());
    fireEvent.click(undoButton());
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Beta: busy. 변경은 그대로 남아 있습니다.'));
    expect(screen.getByRole('status')).toHaveTextContent('1개를 되돌렸습니다.');
    expect(screen.getByRole('status')).toHaveTextContent('1개 완료 · 0개 실패');
    fireEvent.click(undoButton());
    await waitFor(() => expect(undo).toHaveBeenCalledTimes(2));
    expect(undo.mock.calls).toEqual([[['a', 'b']], [['b']]]);
  });

  it('holds other runs while undoing', async () => {
    const answer = deferred<Result<unknown>>();
    const { send, select } = setup({ undo: () => answer.promise });
    press();
    await waitFor(() => expect(undoButton()).toBeEnabled());
    fireEvent.click(undoButton());
    select(['c']);
    expect(apply()).toBeDisabled();
    await act(async () => answer.resolve(ok));
    expect(apply()).toBeEnabled();
    expect(send).toHaveBeenCalledTimes(2);
  });
});
