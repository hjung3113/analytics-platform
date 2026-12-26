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

type Options = Partial<BatchAction<Row, Row>> & { selected?: string[]; onRunChange?: (signal: AbortSignal | null) => void };
function setup({ selected = ['a', 'b'], onRunChange, ...over }: Options) {
  const send = vi.fn(over.send ?? (async () => done));
  const prepare = vi.fn((row: Row) => row);
  let select!: (ids: string[]) => void;
  let allow!: (canSend: BatchAction<Row, Row>['canSend'] | null) => void;
  let setList!: (next: Row[]) => void;
  let setActionKey!: (next: string | undefined) => void;
  function Harness() {
    const [ids, setIds] = useState(selected);
    const [list, updateList] = useState(rows);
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
