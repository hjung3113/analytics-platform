/** #4694: an action may ask before it sends, and offer an undo for what succeeded. */
import { I18nProvider } from '@ap/kernel';
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Result } from '@ap/contracts';
import { BatchActionBar, type BatchAction, type BatchRowOutcome } from '../BatchActionBar';
import { SelectionBar } from '../selectionBar';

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
const NOTHING_SENT_UNKNOWN_FIRST = '이번에는 보낸 행이 없습니다. 앞서 보낸 결과를 먼저 확인해 주세요.';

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
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(mode === 'mixed' ? UNKNOWN_FIRST : NOTHING_SENT_UNKNOWN_FIRST));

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
      expect(confirm).toHaveBeenCalledTimes(1);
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

    // Switching back to mode:open leaves out the unknown row in a new run.
    harness.setConfirmKey('mode:open');
    press();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(NOTHING_SENT_UNKNOWN_FIRST));
    expect(send).toHaveBeenCalledTimes(2);

    // Even with the matching confirmKey (mode:restricted), a new run leaves out the unknown row; explicit retry confirms it.
    harness.setConfirmKey('mode:restricted');
    press();
    await act(async () => {});
    expect(screen.getByRole('status')).toHaveTextContent(NOTHING_SENT_UNKNOWN_FIRST);
    expect(send).toHaveBeenCalledTimes(2);
    expect(confirm).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: '실패한 행만 다시 시도' }));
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

  it('C1a: voids approval when a getter confirmKey on the same action object changes while asking', async () => {
    let mode = 'v1';
    const answer = deferred<boolean>();
    const send = vi.fn(async () => done);
    const prepare = vi.fn((row: Row) => row);
    const stableAction: BatchAction<Row, Row> = {
      id: 'apply',
      label: 'Apply',
      reason: 'forbidden',
      get confirmKey() { return mode; },
      canSend: () => null,
      prepare,
      send,
      confirm: () => answer.promise,
    };
    render(
      <BatchActionBar
        rows={rows}
        selectedIds={['a']}
        getRowId={row => row.id}
        getRowLabel={row => row.name}
        actions={[stableAction]}
        onRowsSucceeded={() => {}}
      />,
      { wrapper: I18nProvider },
    );
    press();
    mode = 'v2';
    await act(async () => answer.resolve(true));
    expect(prepare).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent(CHANGED);
  });

  it('C1b: keeps another failed row approval after a partial retry re-approval', async () => {
    const confirm = vi.fn<NonNullable<BatchAction<Row, Row>['confirm']>>()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(['b']);
    const send = vi.fn<BatchAction<Row, Row>['send']>()
      .mockResolvedValueOnce({ kind: 'refused', message: 'Busy A' })
      .mockResolvedValueOnce({ kind: 'refused', message: 'Busy B' })
      .mockResolvedValue(done);
    const harness = setup({
      selected: ['a', 'b'],
      confirm,
      confirmKey: 'mode:open',
      rowConfirmKey: row => `${row.name}:${row.version}`,
      send,
    });
    press();
    const retry = await screen.findByRole('button', { name: '실패한 행만 다시 시도' });
    // Change only B; partial retry approves only B.
    harness.setRows(rows.map(row => row.id === 'b' ? { ...row, version: 2 } : row));
    fireEvent.click(retry);
    await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[2]?.[0].id).toBe('b');

    // A still holds its original v1 approval; retrying A must not ask again.
    fireEvent.click(screen.getByRole('button', { name: '실패한 행만 다시 시도' }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(4));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[3]?.[0].id).toBe('a');
  });

  it('R2: leaves out an unknown row in a new run even when confirmKey matches and only rowConfirmKey changed', async () => {
    const confirm = vi.fn(async () => true as const);
    const send = vi.fn<BatchAction<Row, Row>['send']>()
      .mockResolvedValueOnce({ kind: 'unknown', message: 'Lost' })
      .mockResolvedValue(done);
    const harness = setup({
      selected: ['a'],
      confirm,
      confirmKey: 'mode:open',
      rowConfirmKey: row => `${row.name}:${row.version}`,
      send,
    });
    press();
    await screen.findByRole('button', { name: '실패한 행만 다시 시도' });
    harness.setRows(rows.map(row => row.id === 'a' ? { ...row, version: 2 } : row));
    press();
    await act(async () => {});
    expect(confirm).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
    expect(screen.getByRole('status')).toHaveTextContent(NOTHING_SENT_UNKNOWN_FIRST);
  });

  it('R3: keeps focus on the pressed button, takes no lock, and separates earlier counts when nothing is left to ask', async () => {
    const confirm = vi.fn(async () => true as const);
    const onRunChange = vi.fn();
    const send = vi.fn<BatchAction<Row, Row>['send']>()
      .mockResolvedValueOnce({ kind: 'unknown', message: 'Lost' })
      .mockResolvedValue(done);
    const harness = setup({
      selected: ['a'],
      confirm,
      confirmKey: 'mode:open',
      onRunChange,
      send,
    });
    press();
    await screen.findByRole('button', { name: '실패한 행만 다시 시도' });
    // Run B to produce an earlier result count in the status area.
    harness.select(['b']);
    press();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('status')).toHaveTextContent('1개 완료 · 0개 실패');
    const runCallsBefore = onRunChange.mock.calls.length;

    // Select only unknown row A, focus Apply, and press it.
    harness.select(['a']);
    harness.setConfirmKey('mode:restricted');
    press();
    await act(async () => {});
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(onRunChange).toHaveBeenCalledTimes(runCallsBefore);
    expect(apply()).toHaveFocus();
    const status = screen.getByRole('status');
    const lines = Array.from(status.querySelectorAll('span.block')).map(el => el.textContent);
    expect(lines).toEqual(['1개 완료 · 0개 실패', NOTHING_SENT_UNKNOWN_FIRST]);
  });

  it.each(['alone', 'mixed'] as const)('D1: leaves out a row unknown under another offered action (%s)', async mode => {
    const openAnswer = deferred<boolean>();
    const restrictedAnswer = deferred<boolean>();
    const openConfirm = vi.fn(async () => true as const);
    const restrictedConfirm = vi.fn(() => restrictedAnswer.promise);
    const openSend = vi.fn<BatchAction<Row, Row>['send']>().mockResolvedValueOnce({ kind: 'unknown', message: 'Lost' });
    const restrictedSend = vi.fn<BatchAction<Row, Row>['send']>().mockResolvedValue(done);
    const restrictedPrepare = vi.fn((row: Row) => row);
    let select!: (ids: string[]) => void;
    function TwoActions() {
      const [ids, setIds] = useState(['a']);
      select = setIds;
      const actions: BatchAction<Row, Row>[] = [
        { id: 'open', label: 'Open', reason: 'forbidden', canSend: () => null, prepare: row => row, send: openSend, confirm: openConfirm },
        { id: 'restricted', label: 'Restricted', reason: 'forbidden', canSend: () => null, prepare: restrictedPrepare, send: restrictedSend, confirm: restrictedConfirm },
      ];
      return <BatchActionBar rows={rows} selectedIds={ids} getRowId={r => r.id} getRowLabel={r => r.name}
        actions={actions} onRowsSucceeded={ok => setIds(cur => cur.filter(id => !ok.includes(id)))} />;
    }
    void openAnswer;
    render(<TwoActions />, { wrapper: I18nProvider });
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    await screen.findByRole('button', { name: '실패한 행만 다시 시도' });

    if (mode === 'mixed') act(() => select(['a', 'b']));
    const restrictedBtn = screen.getByRole('button', { name: 'Restricted' });
    restrictedBtn.focus();
    fireEvent.click(restrictedBtn);

    if (mode === 'alone') {
      await act(async () => {});
      expect(restrictedConfirm).not.toHaveBeenCalled();
      expect(restrictedPrepare).not.toHaveBeenCalled();
      expect(restrictedSend).not.toHaveBeenCalled();
      expect(restrictedBtn).toHaveFocus();
      expect(screen.getByRole('status')).toHaveTextContent(NOTHING_SENT_UNKNOWN_FIRST);
    } else {
      expect(restrictedConfirm.mock.calls).toEqual([[[rows[1]], undefined]]);
      expect(screen.getByRole('status')).toHaveTextContent(UNKNOWN_FIRST);
      await act(async () => restrictedAnswer.resolve(true));
      await waitFor(() => expect(restrictedSend).toHaveBeenCalledTimes(1));
      expect(restrictedPrepare.mock.calls.map(([r]) => r.id)).toEqual(['b']);
      expect(restrictedSend.mock.calls.map(([r]) => r.id)).toEqual(['b']);
    }
  });

  it('D2: asks retry one reason at a time when a failed batch has two reasons and keys changed', async () => {
    const confirm = vi.fn(async () => true as const);
    const prepare = vi.fn((row: Row, reason: string | undefined) => ({ row, reason }));
    const send = vi.fn<BatchAction<Row, { row: Row; reason: string | undefined }>['send']>()
      .mockResolvedValueOnce({ kind: 'unknown', message: 'Lost A' })
      .mockResolvedValueOnce({ kind: 'unknown', message: 'Lost B' })
      .mockResolvedValueOnce(done) // C
      .mockResolvedValueOnce({ kind: 'refused', message: 'Refused A' })
      .mockResolvedValueOnce({ kind: 'refused', message: 'Refused B' })
      .mockResolvedValue(done);
    let select!: (ids: string[]) => void;
    let setKey!: (k: string) => void;
    function Harness() {
      const [ids, setIds] = useState(['a']);
      const [confirmKey, updateKey] = useState('mode:open');
      select = setIds;
      setKey = updateKey;
      const action: BatchAction<Row, { row: Row; reason: string | undefined }> = {
        id: 'apply', label: 'Apply', reason: 'optional', confirmKey,
        canSend: () => null, prepare, send, confirm,
      };
      return <BatchActionBar rows={rows} selectedIds={ids} getRowId={r => r.id} getRowLabel={r => r.name}
        actions={[action]} onRowsSucceeded={ok => setIds(cur => cur.filter(id => !ok.includes(id)))} />;
    }
    render(<Harness />, { wrapper: I18nProvider });

    // A -> unknown with Reason one
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Reason one' } });
    press();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));

    // B -> unknown with Reason two
    act(() => select(['b']));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Reason two' } });
    press();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));

    // C -> done so A and B are both in earlierList
    act(() => select(['c']));
    press();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(3));

    // Confirm earlier A and B -> both refused -> one failed batch with two reasons
    act(() => select(['a', 'b']));
    fireEvent.click(screen.getByRole('button', { name: 'Apply 결과 확인' }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(5));

    // Key changes; retry must ask only Reason one (A) first, then Reason two (B) on next press.
    act(() => setKey('mode:restricted'));
    prepare.mockClear();
    confirm.mockClear();
    fireEvent.click(screen.getByRole('button', { name: '실패한 행만 다시 시도' }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(6));
    expect(confirm.mock.calls).toEqual([[[rows[0]], 'Reason one']]);
    expect(prepare.mock.calls).toEqual([[rows[0], 'Reason one']]);

    // Second press handles B with Reason two.
    fireEvent.click(screen.getByRole('button', { name: '실패한 행만 다시 시도' }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(7));
    expect(confirm.mock.calls).toEqual([[[rows[0]], 'Reason one'], [[rows[1]], 'Reason two']]);
    expect(prepare.mock.calls).toEqual([[rows[0], 'Reason one'], [rows[1], 'Reason two']]);
  });

  it('D3: keeps the new approval on a retried row that is deselected during a wait and retried later', async () => {
    vi.useFakeTimers();
    try {
      const confirm = vi.fn(async () => true as const);
      const send = vi.fn<BatchAction<Row, Row>['send']>()
        .mockResolvedValueOnce({ kind: 'refused', message: 'Busy A' })
        .mockResolvedValueOnce({ kind: 'refused', message: 'Busy B' })
        .mockResolvedValueOnce({ kind: 'retry-after', seconds: 3, message: 'Slow down' })
        .mockResolvedValue(done);
      const harness = setup({
        selected: ['a', 'b'],
        confirm,
        confirmKey: 'mode:open',
        send,
      });
      press();
      await vi.advanceTimersByTimeAsync(0);
      expect(send).toHaveBeenCalledTimes(2);

      // Change key and retry both -> re-approved (confirm #2). A waits; deselect B during wait.
      harness.setConfirmKey('mode:restricted');
      fireEvent.click(screen.getByRole('button', { name: '실패한 행만 다시 시도' }));
      await vi.advanceTimersByTimeAsync(0);
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(send).toHaveBeenCalledTimes(3);
      harness.select(['a']);
      await vi.advanceTimersByTimeAsync(3000);
      await act(async () => {});
      expect(send).toHaveBeenCalledTimes(4);

      // Select B again and retry: B kept the mode:restricted approval, so no 3rd confirm.
      harness.select(['b']);
      fireEvent.click(screen.getByRole('button', { name: '실패한 행만 다시 시도' }));
      await vi.advanceTimersByTimeAsync(0);
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(send).toHaveBeenCalledTimes(5);
      expect(send.mock.calls[4]?.[0].id).toBe('b');
    } finally {
      vi.useRealTimers();
    }
  });

  it('D4: shows unknownFirst when the question opens, keeps it after no, and sends the remaining row after yes', async () => {
    const firstQ = deferred<boolean>();
    const secondQ = deferred<boolean>();
    const confirm = vi.fn<NonNullable<BatchAction<Row, Row>['confirm']>>()
      .mockResolvedValueOnce(true)
      .mockImplementationOnce(() => firstQ.promise)
      .mockImplementationOnce(() => secondQ.promise);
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

    // Mixed selection ['a', 'b'] -> question opens with only ['b'], unknownFirst shown immediately.
    harness.select(['a', 'b']);
    press();
    expect(confirm.mock.calls[1]).toEqual([[rows[1]], undefined]);
    expect(screen.getByRole('status')).toHaveTextContent(UNKNOWN_FIRST);

    // Answer no -> unknownFirst stays.
    await act(async () => firstQ.resolve(false));
    expect(screen.getByRole('status')).toHaveTextContent(UNKNOWN_FIRST);
    expect(send).toHaveBeenCalledTimes(1);

    // Ask again and answer yes -> B is sent (not voided as changed).
    press();
    expect(confirm.mock.calls[2]).toEqual([[rows[1]], undefined]);
    await act(async () => secondQ.resolve(true));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send.mock.calls[1]?.[0].id).toBe('b');
    expect(screen.getByRole('status')).toHaveTextContent('1개 완료 · 0개 실패');
    expect(screen.getByRole('status')).toHaveTextContent(UNKNOWN_FIRST);
  });

  it('D5: does not open confirm when selection holds one unknown row and one ID missing from rows', async () => {
    const confirm = vi.fn(async () => true as const);
    const onRunChange = vi.fn();
    const send = vi.fn<BatchAction<Row, Row>['send']>()
      .mockResolvedValueOnce({ kind: 'unknown', message: 'Lost' })
      .mockResolvedValue(done);
    const harness = setup({
      selected: ['a'],
      confirm,
      confirmKey: 'mode:open',
      onRunChange,
      send,
    });
    press();
    await screen.findByRole('button', { name: '실패한 행만 다시 시도' });
    const runCallsBefore = onRunChange.mock.calls.length;

    harness.select(['a', 'missing-id']);
    press();
    await act(async () => {});
    expect(confirm).toHaveBeenCalledOnce();
    expect(onRunChange).toHaveBeenCalledTimes(runCallsBefore);
    expect(send).toHaveBeenCalledOnce();
    expect(screen.getByRole('status')).toHaveTextContent(NOTHING_SENT_UNKNOWN_FIRST);
  });

  it.each([
    { from: 'optional' as const, to: 'forbidden' as const, input: 'approved reason', shown: 'approved reason' },
    { from: 'optional' as const, to: 'required' as const, input: '', shown: undefined },
    { from: 'forbidden' as const, to: 'optional' as const, input: undefined, shown: undefined },
  ])('N1: voids a new run when reason rule changes from $from to $to while asking', async ({ from, to, input, shown }) => {
    const q = deferred<boolean>();
    const confirm = vi.fn(() => q.promise);
    const prepare = vi.fn((row: Row, reason: string | undefined) => ({ row, reason }));
    const send = vi.fn(async () => done);
    let setRule!: (rule: BatchAction<Row, { row: Row; reason: string | undefined }>['reason']) => void;
    function Harness() {
      const [rule, updateRule] = useState<BatchAction<Row, { row: Row; reason: string | undefined }>['reason']>(from);
      const [ids, setIds] = useState(['a']);
      setRule = updateRule;
      const action: BatchAction<Row, { row: Row; reason: string | undefined }> = {
        id: 'apply',
        label: 'Apply',
        reason: rule,
        confirmKey: 'mode:open',
        rowConfirmKey: row => `${row.id}:v1`,
        canSend: () => null,
        prepare,
        send,
        confirm,
      };
      return <BatchActionBar rows={rows} selectedIds={ids} getRowId={r => r.id} getRowLabel={r => r.name}
        actions={[action]} onRowsSucceeded={ok => setIds(cur => cur.filter(id => !ok.includes(id)))} />;
    }
    render(<Harness />, { wrapper: I18nProvider });
    if (input !== undefined) fireEvent.change(screen.getByRole('textbox'), { target: { value: input } });
    press();
    expect(confirm).toHaveBeenCalledWith([rows[0]], shown);

    act(() => setRule(to));
    await act(async () => q.resolve(true));
    expect(prepare).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent(CHANGED);
  });

  it.each([
    { from: 'optional' as const, to: 'forbidden' as const, input: 'approved reason', shown: 'approved reason' },
    { from: 'optional' as const, to: 'required' as const, input: '', shown: undefined },
    { from: 'forbidden' as const, to: 'optional' as const, input: undefined, shown: undefined },
  ])('N1: voids a failed-row retry when reason rule changes from $from to $to while asking', async ({ from, to, input, shown }) => {
    const retryQ = deferred<boolean>();
    const confirm = vi.fn<NonNullable<BatchAction<Row, { row: Row; reason: string | undefined }>['confirm']>>()
      .mockResolvedValueOnce(true)
      .mockImplementationOnce(() => retryQ.promise);
    const prepare = vi.fn((row: Row, reason: string | undefined) => ({ row, reason }));
    const send = vi.fn<BatchAction<Row, { row: Row; reason: string | undefined }>['send']>()
      .mockResolvedValueOnce({ kind: 'refused', message: 'Busy' })
      .mockResolvedValue(done);
    let setRule!: (rule: BatchAction<Row, { row: Row; reason: string | undefined }>['reason']) => void;
    let setKey!: (key: string) => void;
    function Harness() {
      const [rule, updateRule] = useState<BatchAction<Row, { row: Row; reason: string | undefined }>['reason']>(from);
      const [key, updateKey] = useState('mode:v1');
      const [ids, setIds] = useState(['a']);
      setRule = updateRule;
      setKey = updateKey;
      const action: BatchAction<Row, { row: Row; reason: string | undefined }> = {
        id: 'apply',
        label: 'Apply',
        reason: rule,
        confirmKey: key,
        rowConfirmKey: row => `${row.id}:v1`,
        canSend: () => null,
        prepare,
        send,
        confirm,
      };
      return <BatchActionBar rows={rows} selectedIds={ids} getRowId={r => r.id} getRowLabel={r => r.name}
        actions={[action]} onRowsSucceeded={ok => setIds(cur => cur.filter(id => !ok.includes(id)))} />;
    }
    render(<Harness />, { wrapper: I18nProvider });
    if (input !== undefined) fireEvent.change(screen.getByRole('textbox'), { target: { value: input } });
    press();
    const retryBtn = await screen.findByRole('button', { name: '실패한 행만 다시 시도' });
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(prepare).toHaveBeenLastCalledWith(rows[0], shown);

    act(() => setKey('mode:v2'));
    fireEvent.click(retryBtn);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm.mock.calls[1]).toEqual([[rows[0]], shown]);

    act(() => setRule(to));
    await act(async () => retryQ.resolve(true));
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent(CHANGED);
  });

  it('N1: a reason rule change during a wait blocks send and keeps the approved reason on retry', async () => {
    vi.useFakeTimers();
    try {
      const confirm = vi.fn(async () => true as const);
      const prepare = vi.fn((row: Row, reason: string | undefined) => ({ row, reason }));
      const send = vi.fn<BatchAction<Row, { row: Row; reason: string | undefined }>['send']>()
        .mockResolvedValueOnce({ kind: 'retry-after', seconds: 3, message: 'Slow' })
        .mockResolvedValue(done);
      let setRule!: (rule: BatchAction<Row, { row: Row; reason: string | undefined }>['reason']) => void;
      function Harness() {
        const [rule, updateRule] = useState<BatchAction<Row, { row: Row; reason: string | undefined }>['reason']>('optional');
        const [ids, setIds] = useState(['a', 'b']);
        setRule = updateRule;
        const action: BatchAction<Row, { row: Row; reason: string | undefined }> = {
          id: 'apply',
          label: 'Apply',
          reason: rule,
          confirmKey: 'mode:open',
          rowConfirmKey: row => `${row.id}:v1`,
          canSend: () => null,
          prepare,
          send,
          confirm,
        };
        return <BatchActionBar rows={rows} selectedIds={ids} getRowId={r => r.id} getRowLabel={r => r.name}
          actions={[action]} onRowsSucceeded={ok => setIds(cur => cur.filter(id => !ok.includes(id)))} />;
      }
      render(<Harness />, { wrapper: I18nProvider });
      fireEvent.change(screen.getByRole('textbox'), { target: { value: '  approved reason  ' } });
      press();
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(prepare).toHaveBeenLastCalledWith(rows[0], 'approved reason');

      // Rule changes during wait -> neither after-unapplied A nor first B sends; both fail as changed
      act(() => setRule('forbidden'));
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledTimes(1);
      expect(screen.getAllByRole('listitem').map(el => el.textContent)).toEqual([
        `Alpha · ${CHANGED}`,
        `Beta · ${CHANGED}`,
      ]);

      // Retry while rule is still forbidden: re-asks with the original approved reason and sends it if approved
      fireEvent.click(screen.getByRole('button', { name: '실패한 행만 다시 시도' }));
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(confirm.mock.calls[1]).toEqual([[rows[0], rows[1]], 'approved reason']);
      expect(prepare).toHaveBeenCalledTimes(3);
      expect(prepare.mock.calls[1]).toEqual([rows[0], 'approved reason']);
      expect(prepare.mock.calls[2]).toEqual([rows[1], 'approved reason']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('N4: reads action confirmKey once and rowConfirmKey once per listed row when opening a question', async () => {
    const q = deferred<boolean>();
    let actionKeyReads = 0;
    const rowConfirmKey = vi.fn((row: Row) => `${row.id}:v1`);
    const confirm = vi.fn(() => q.promise);
    const prepare = vi.fn((row: Row) => row);
    const send = vi.fn(async () => done);
    const action: BatchAction<Row, Row> = {
      id: 'apply',
      label: 'Apply',
      reason: 'optional',
      get confirmKey() {
        actionKeyReads++;
        return 'mode:open';
      },
      rowConfirmKey,
      canSend: () => null,
      prepare,
      send,
      confirm,
    };
    render(
      <BatchActionBar rows={rows} selectedIds={['a', 'b', 'c']} getRowId={r => r.id} getRowLabel={r => r.name}
        actions={[action]} onRowsSucceeded={() => {}} />,
      { wrapper: I18nProvider },
    );
    press();
    expect(confirm).toHaveBeenCalledOnce();
    expect(actionKeyReads).toBe(1);
    expect(rowConfirmKey).toHaveBeenCalledTimes(3);
    await act(async () => q.resolve(false));
  });

  it('N4: a throwing action confirmKey reads once and makes every row of the question unreadable', async () => {
    const q = deferred<boolean>();
    let shouldThrow = true;
    let actionKeyReads = 0;
    const rowConfirmKey = vi.fn((row: Row) => `${row.id}:v1`);
    const confirm = vi.fn(() => q.promise);
    const prepare = vi.fn((row: Row) => row);
    const send = vi.fn(async () => done);
    const action: BatchAction<Row, Row> = {
      id: 'apply',
      label: 'Apply',
      reason: 'optional',
      get confirmKey() {
        actionKeyReads++;
        if (shouldThrow) throw new Error('unreadable');
        return 'mode:open';
      },
      rowConfirmKey,
      canSend: () => null,
      prepare,
      send,
      confirm,
    };
    render(
      <BatchActionBar rows={rows} selectedIds={['a', 'b', 'c']} getRowId={r => r.id} getRowLabel={r => r.name}
        actions={[action]} onRowsSucceeded={() => {}} />,
      { wrapper: I18nProvider },
    );
    press();
    expect(confirm).toHaveBeenCalledOnce();
    expect(actionKeyReads).toBe(1);
    expect(rowConfirmKey).not.toHaveBeenCalled();

    // Even if confirmKey stops throwing before the answer, every row of the question was unreadable
    shouldThrow = false;
    await act(async () => q.resolve(true));
    expect(prepare).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent(CHANGED);
  });

  it.each([
    { to: 'forbidden' as const, input: '  approved reason  ', shown: 'approved reason' },
    { to: 'required' as const, input: '', shown: undefined },
  ])('C1: voids a new run when reason rule changes from optional to $to while opening the question', async ({ to, input, shown }) => {
    const q = deferred<boolean>();
    let rule: BatchAction<Row, { row: Row; reason: string | undefined }>['reason'] = 'optional';
    let flipped = false;
    const confirm = vi.fn(() => q.promise);
    const prepare = vi.fn((row: Row, reason: string | undefined) => ({ row, reason }));
    const send = vi.fn(async () => done);
    const action: BatchAction<Row, { row: Row; reason: string | undefined }> = {
      id: 'apply',
      label: 'Apply',
      get reason() {
        return rule;
      },
      confirmKey: 'mode:open',
      rowConfirmKey: row => `${row.id}:v1`,
      canSend: () => {
        if (!flipped) {
          flipped = true;
          rule = to;
        }
        return null;
      },
      prepare,
      send,
      confirm,
    };
    render(
      <BatchActionBar rows={rows} selectedIds={['a']} getRowId={r => r.id} getRowLabel={r => r.name}
        actions={[action]} onRowsSucceeded={() => {}} />,
      { wrapper: I18nProvider },
    );
    if (input) fireEvent.change(screen.getByRole('textbox'), { target: { value: input } });
    press();
    expect(confirm).toHaveBeenCalledWith([rows[0]], shown);

    await act(async () => q.resolve(true));
    expect(prepare).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent(CHANGED);
  });

  it('C1: reads the action reason rule once when opening a question', async () => {
    const q = deferred<boolean>();
    let reasonReads = 0;
    const confirm = vi.fn(() => q.promise);
    const action: BatchAction<Row, Row> = {
      id: 'apply',
      label: 'Apply',
      get reason() {
        reasonReads++;
        return 'optional' as const;
      },
      confirmKey: 'mode:open',
      rowConfirmKey: row => `${row.id}:v1`,
      canSend: () => null,
      prepare: row => row,
      send: async () => done,
      confirm,
    };
    render(
      <BatchActionBar rows={rows} selectedIds={['a', 'b', 'c']} getRowId={r => r.id} getRowLabel={r => r.name}
        actions={[action]} onRowsSucceeded={() => {}} />,
      { wrapper: I18nProvider },
    );
    reasonReads = 0;
    press();
    expect(confirm).toHaveBeenCalledOnce();
    expect(reasonReads).toBe(1);
    await act(async () => q.resolve(false));
  });

  it('C1: reports the changed notice when rowConfirmKey flips optional to required at answer time', async () => {
    const q = deferred<boolean>();
    let rule: BatchAction<Row, { row: Row; reason: string | undefined }>['reason'] = 'optional';
    let rowKeyCalls = 0;
    const confirm = vi.fn(() => q.promise);
    const prepare = vi.fn((row: Row, reason: string | undefined) => ({ row, reason }));
    const send = vi.fn(async () => done);
    const action: BatchAction<Row, { row: Row; reason: string | undefined }> = {
      id: 'apply',
      label: 'Apply',
      get reason() {
        return rule;
      },
      confirmKey: 'mode:open',
      rowConfirmKey: row => {
        rowKeyCalls++;
        if (rowKeyCalls === 2) rule = 'required';
        return `${row.id}:v1`;
      },
      canSend: () => null,
      prepare,
      send,
      confirm,
    };
    render(
      <BatchActionBar rows={rows} selectedIds={['a']} getRowId={r => r.id} getRowLabel={r => r.name}
        actions={[action]} onRowsSucceeded={() => {}} />,
      { wrapper: I18nProvider },
    );
    press();
    expect(confirm).toHaveBeenCalledWith([rows[0]], undefined);

    await act(async () => q.resolve(true));
    expect(prepare).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByRole('listitem')).toHaveTextContent(`Alpha · ${CHANGED}`);
  });

  it.each([
    { barKind: 'standalone bar', inSelectionBar: false },
    { barKind: 'table bar', inSelectionBar: true },
  ])('C3: opens the required reason field with error on retryFailed when optional flips to required on empty reason ($barKind)', async ({ inSelectionBar }) => {
    let outcome: BatchRowOutcome = { kind: 'refused', message: 'Busy' };
    const confirm = vi.fn(async () => true);
    const prepare = vi.fn((row: Row, reason: string | undefined) => ({ row, reason }));
    const send = vi.fn(async () => outcome);
    let setRule!: (next: BatchAction<Row, { row: Row; reason: string | undefined }>['reason']) => void;

    function Harness() {
      const [ids, setIds] = useState(['a']);
      const [rule, updateRule] = useState<BatchAction<Row, { row: Row; reason: string | undefined }>['reason']>('optional');
      setRule = updateRule;
      const action: BatchAction<Row, { row: Row; reason: string | undefined }> = {
        id: 'apply',
        label: 'Apply',
        reason: rule,
        confirmKey: 'mode:open',
        rowConfirmKey: row => `${row.id}:v1`,
        canSend: () => null,
        prepare,
        send,
        confirm,
      };
      const bar = (
        <BatchActionBar
          rows={rows}
          selectedIds={ids}
          getRowId={r => r.id}
          getRowLabel={r => r.name}
          actions={[action]}
          onRowsSucceeded={ok => setIds(cur => cur.filter(id => !ok.includes(id)))}
        />
      );
      if (inSelectionBar) {
        return (
          <SelectionBar lang="ko" embedded={false} count={ids.length} hidden={0} collapsed={0} onKeepVisible={() => {}} onClear={() => setIds([])}>
            {bar}
          </SelectionBar>
        );
      }
      return bar;
    }

    render(<Harness />, { wrapper: I18nProvider });
    press();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenLastCalledWith([rows[0]], undefined);
    expect(screen.getByRole('status')).toHaveTextContent('0개 완료 · 1개 실패');
    expect(screen.getByRole('listitem')).toHaveTextContent('Alpha · Busy');

    act(() => setRule('required'));

    const retryButton = screen.getByRole('button', { name: '실패한 행만 다시 시도' });
    fireEvent.click(retryButton);
    await act(async () => {});

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('textbox')).toHaveFocus();
    expect(screen.getByRole('textbox')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('사유를 입력해 주세요.')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('0개 완료 · 1개 실패');
    expect(screen.getByRole('listitem')).toHaveTextContent('Alpha · Busy');

    // A reason typed before retry is pressed again stays in the field.
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '먼저 쓴 사유' } });
    retryButton.focus();
    fireEvent.click(retryButton);
    await act(async () => {});
    expect(screen.getByRole('textbox')).toHaveValue('먼저 쓴 사유');
    expect(screen.getByRole('textbox')).toHaveFocus();
    expect(send).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '' } });

    // Pressing retry again while the error is already shown re-focuses the reason input without asking or sending.
    retryButton.focus();
    fireEvent.click(retryButton);
    await act(async () => {});
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('textbox')).toHaveFocus();

    // Typing a reason and pressing the action runs once with the typed reason.
    outcome = done;
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '필수 사유' } });
    fireEvent.click(apply());
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm).toHaveBeenLastCalledWith([rows[0]], '필수 사유');
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(prepare).toHaveBeenLastCalledWith(rows[0], '필수 사유');
    expect(send).toHaveBeenLastCalledWith({ row: rows[0], reason: '필수 사유' }, expect.objectContaining({ attempt: 'first' }));
    expect(screen.getByRole('status')).toHaveTextContent('1개 완료 · 0개 실패');
  });

  it('C3: retries failed rows that already carry a reason when optional flips to required', async () => {
    let outcome: BatchRowOutcome = { kind: 'refused', message: 'Busy' };
    const confirm = vi.fn(async () => true);
    const prepare = vi.fn((row: Row, reason: string | undefined) => ({ row, reason }));
    const send = vi.fn(async () => outcome);
    let setRule!: (next: BatchAction<Row, { row: Row; reason: string | undefined }>['reason']) => void;

    function Harness() {
      const [ids, setIds] = useState(['a']);
      const [rule, updateRule] = useState<BatchAction<Row, { row: Row; reason: string | undefined }>['reason']>('optional');
      setRule = updateRule;
      const action: BatchAction<Row, { row: Row; reason: string | undefined }> = {
        id: 'apply',
        label: 'Apply',
        reason: rule,
        confirmKey: 'mode:open',
        rowConfirmKey: row => `${row.id}:v1`,
        canSend: () => null,
        prepare,
        send,
        confirm,
      };
      return (
        <BatchActionBar
          rows={rows}
          selectedIds={ids}
          getRowId={r => r.id}
          getRowLabel={r => r.name}
          actions={[action]}
          onRowsSucceeded={ok => setIds(cur => cur.filter(id => !ok.includes(id)))}
        />
      );
    }

    render(<Harness />, { wrapper: I18nProvider });
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '기존 사유' } });
    press();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));

    act(() => setRule('required'));
    outcome = done;
    fireEvent.click(screen.getByRole('button', { name: '실패한 행만 다시 시도' }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm).toHaveBeenLastCalledWith([rows[0]], '기존 사유');
    expect(prepare).toHaveBeenLastCalledWith(rows[0], '기존 사유');
    expect(screen.getByRole('status')).toHaveTextContent('1개 완료 · 0개 실패');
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
