/// <reference types="@testing-library/jest-dom" />
// WP-5b-1: the table bar toggles the first row as a header (with its pressed state) and copies the table as TSV.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
});
