/// <reference types="@testing-library/jest-dom" />
// WP-5b-1: the table bar toggles the first row as a header (with its pressed state) and copies the table as TSV.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rowsToTsv } from '../tsv';
import { clipboard, mountEditor } from './clipboard-helpers';

const writeText = vi.fn(async (_text: string) => {});
beforeEach(() => {
  writeText.mockClear();
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});
afterEach(() => { vi.useRealTimers(); });

async function tableBar() {
  const mounted = await mountEditor('voc-description');
  vi.spyOn(mounted.editor.view, 'coordsAtPos').mockReturnValue({ top: 120, bottom: 140, left: 10, right: 10 });
  fireEvent.paste(mounted.editor.view.dom, { clipboardData: clipboard({ plain: 'h1\th2\n"a\nb"\td' }) });
  act(() => { mounted.editor.commands.setTextSelection(4); });
  return { ...mounted, bar: await screen.findByRole('toolbar', { name: '표 편집' }) };
}

describe('table bar: header row and copy', () => {
  it('toggles the first row as the header and shows the pressed state', async () => {
    const { editor, bar } = await tableBar();
    const toggle = within(bar).getByRole('button', { name: '첫 행을 머리글로' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(editor.view.dom.querySelector('th')).toBeNull();
    fireEvent.click(toggle);
    await waitFor(() => expect(within(screen.getByRole('toolbar', { name: '표 편집' })).getByRole('button', { name: '첫 행을 머리글로' })).toHaveAttribute('aria-pressed', 'true'));
    expect(editor.view.dom.querySelectorAll('tr:first-child th')).toHaveLength(2);
    fireEvent.click(within(screen.getByRole('toolbar', { name: '표 편집' })).getByRole('button', { name: '첫 행을 머리글로' }));
    await waitFor(() => expect(editor.view.dom.querySelector('th')).toBeNull());
    expect(within(screen.getByRole('toolbar', { name: '표 편집' })).getByRole('button', { name: '첫 행을 머리글로' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('copies the whole table as TSV and says 복사됨 for a moment', async () => {
    const { bar } = await tableBar();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await act(async () => { fireEvent.click(within(bar).getByRole('button', { name: '표 복사' })); });
    expect(writeText).toHaveBeenCalledWith('h1\th2\n"a\nb"\td');
    expect(screen.getByText('복사됨')).toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(1600); });
    expect(screen.queryByText('복사됨')).toBeNull();
  });

  it('copies blank lines of a cell and shows the table\'s own success state only (C7, C9)', async () => {
    const { editor, bar } = await tableBar();
    void bar;
    act(() => { editor.commands.clearContent(); });
    const rows = [['\nA\n', 'B'], ['x', 'y']];
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ plain: rowsToTsv(rows) }) });
    act(() => { editor.commands.setTextSelection(editor.state.doc.content.size - 1); });
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ plain: 'p\tq' }) });
    const starts: number[] = [];
    editor.state.doc.forEach((node, offset) => { if (node.type.name === 'table') starts.push(offset); });
    expect(starts).toHaveLength(2);
    act(() => { editor.commands.setTextSelection(starts[0]! + 4); });
    const toolbar = await screen.findByRole('toolbar', { name: '표 편집' });
    await act(async () => { fireEvent.click(within(toolbar).getByRole('button', { name: '표 복사' })); });
    expect(writeText).toHaveBeenCalledWith(rowsToTsv(rows));
    expect(screen.getByText('복사됨')).toBeInTheDocument();
    act(() => { editor.commands.setTextSelection(starts[1]! + 4); });
    // The bar is still there, for the other table, and shows no success.
    expect(await screen.findByRole('toolbar', { name: '표 편집' })).toBeInTheDocument();
    expect(screen.queryByText('복사됨')).toBeNull();
    act(() => { editor.commands.setTextSelection(starts[0]! + 4); });
    expect(screen.queryByText('복사됨')).toBeInTheDocument();
  });

  it('starts no timer when the copy finishes after the editor is gone (C9)', async () => {
    const { bar, unmount } = await tableBar();
    let finish: () => void = () => {};
    writeText.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const timers = vi.spyOn(window, 'setTimeout');
    fireEvent.click(within(bar).getByRole('button', { name: '표 복사' }));
    unmount();
    timers.mockClear();
    await act(async () => { finish(); });
    expect(timers.mock.calls.filter(call => call[1] === 1500)).toHaveLength(0);
    timers.mockRestore();
  });

  it('shows the header toggle as pressed only when the whole first row is header cells (C8)', async () => {
    const { editor } = await mountEditor('voc-description');
    vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({ top: 120, bottom: 140, left: 10, right: 10 });
    act(() => { editor.commands.setContent('<table><tr><th>h</th><td>x</td></tr><tr><td>1</td><td>2</td></tr></table>'); editor.commands.setTextSelection(4); });
    const toolbar = await screen.findByRole('toolbar', { name: '표 편집' });
    expect(within(toolbar).getByRole('button', { name: '첫 행을 머리글로' })).toHaveAttribute('aria-pressed', 'false');
    act(() => { editor.commands.setContent('<table><tr><th>h</th><th>x</th></tr><tr><td>1</td><td>2</td></tr></table>'); editor.commands.setTextSelection(4); });
    await waitFor(() => expect(within(screen.getByRole('toolbar', { name: '표 편집' })).getByRole('button', { name: '첫 행을 머리글로' })).toHaveAttribute('aria-pressed', 'true'));
  });
});
