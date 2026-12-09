/// <reference types="@testing-library/jest-dom" />
// WP-5b-1: a pasted table that would push the document over its limits is not inserted; the author is offered a file or plain text.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Editor } from '@tiptap/core';
import type * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
vi.mock('@tiptap/extension-drag-handle-react', () => ({ default: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
import RichEditorImpl from '../RichEditorImpl';
import type { RichEditorAttachmentResult, RichEditorSurface } from '../RichEditor';
import { rowsToTsv } from '../tsv';
import { clipboard, grid, tablesOf } from './clipboard-helpers';

const RESULT: RichEditorAttachmentResult = { attachment_id: '33333333-3333-4333-8333-333333333333', name: 'pasted-table.tsv', size_bytes: 10, mime_type: 'text/tab-separated-values' };
const BIG = rowsToTsv(grid(1000, 8));

async function mount(surface: RichEditorSurface, onAttach?: (file: File) => Promise<RichEditorAttachmentResult>) {
  let editor: Editor | null = null;
  render(<RichEditorImpl surface={surface} ariaLabel="본문" {...(onAttach ? { onAttach } : {})} toolbar={live => { editor = live; return null; }} />);
  await waitFor(() => expect(editor).not.toBeNull());
  return editor as unknown as Editor;
}
const paste = (editor: Editor, plain: string) => fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ plain }) });
const read = (file: File) => new Promise<string>(resolve => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.readAsText(file); });

describe('a pasted table over the document limits', () => {
  it('inserts nothing and asks, with the row count, on a surface that cannot attach', async () => {
    const editor = await mount('comment');
    const before = JSON.stringify(editor.getJSON());
    paste(editor, BIG);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('붙여넣은 표가 큽니다(1,000행).');
    expect(JSON.stringify(editor.getJSON())).toBe(before);
    expect(within(alert).queryByRole('button', { name: '파일로 첨부' })).toBeNull();
    expect(within(alert).getByRole('button', { name: '일반 텍스트로 붙여넣기' })).toBeInTheDocument();
  });

  it('offers the file only when onAttach is given and the surface has attachmentRef', async () => {
    const withoutProvider = await mount('voc-description');
    paste(withoutProvider, BIG);
    const first = await screen.findByRole('alert');
    expect(first).toHaveTextContent('붙여넣은 표가 큽니다(1,000행). 일반 텍스트로 붙여넣을까요?');
    expect(within(first).queryByRole('button', { name: '파일로 첨부' })).toBeNull();
  });

  it('does not offer the file on a surface without attachmentRef even when onAttach is given', async () => {
    const editor = await mount('comment', async () => RESULT);
    paste(editor, BIG);
    const alert = await screen.findByRole('alert');
    expect(within(alert).queryByRole('button', { name: '파일로 첨부' })).toBeNull();
  });

  it('shows the exact question and the file button when it can attach', async () => {
    const editor = await mount('voc-description', async () => RESULT);
    paste(editor, BIG);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('붙여넣은 표가 큽니다(1,000행). 파일로 첨부할까요?');
    expect(within(alert).getByRole('button', { name: '파일로 첨부' })).toBeInTheDocument();
  });

  it('attaches the pasted text as pasted-table.tsv through onAttach and inserts the attachment', async () => {
    const onAttach = vi.fn(async (_file: File) => RESULT);
    const editor = await mount('voc-description', onAttach);
    paste(editor, BIG);
    await userEvent.click(await screen.findByRole('button', { name: '파일로 첨부' }));
    await waitFor(() => expect(onAttach).toHaveBeenCalledOnce());
    const file = onAttach.mock.calls[0]![0];
    expect(file.name).toBe('pasted-table.tsv');
    expect(file.type).toBe('text/tab-separated-values');
    expect(await read(file)).toBe(BIG);
    await waitFor(() => expect(JSON.stringify(editor.getJSON())).toContain('attachmentRef'));
    expect(screen.queryByText(/붙여넣은 표가 큽니다/)).toBeNull();
  });

  it('shows the upload error line when the attach fails and leaves the document unchanged', async () => {
    const editor = await mount('voc-description', async () => { throw new Error('down'); });
    const before = JSON.stringify(editor.getJSON());
    paste(editor, BIG);
    await userEvent.click(await screen.findByRole('button', { name: '파일로 첨부' }));
    expect(await screen.findByText('첨부 파일을 올리지 못했습니다. 다시 시도해 주세요.')).toBeInTheDocument();
    expect(JSON.stringify(editor.getJSON())).toBe(before);
  });

  it('pastes the text as one paragraph per line', async () => {
    const editor = await mount('comment');
    paste(editor, BIG);
    await userEvent.click(await screen.findByRole('button', { name: '일반 텍스트로 붙여넣기' }));
    expect(tablesOf(editor.getJSON())).toHaveLength(0);
    expect(editor.state.doc.childCount).toBeGreaterThanOrEqual(1000);
    expect(editor.state.doc.child(0).textContent).toBe(grid(1, 8)[0]!.join('\t'));
    expect(screen.queryByText(/붙여넣은 표가 큽니다/)).toBeNull();
  });

  it('keeps the existing over-limit notice when even the plain text is over the limit', async () => {
    const editor = await mount('comment');
    paste(editor, rowsToTsv(grid(3000, 3)));
    await userEvent.click(await screen.findByRole('button', { name: '일반 텍스트로 붙여넣기' }));
    expect(await screen.findByText('내용이 너무 깁니다. 줄여야 저장할 수 있습니다.')).toBeInTheDocument();
  });

  it('closes on Escape and on the next document change', async () => {
    const editor = await mount('comment');
    paste(editor, BIG);
    await screen.findByRole('alert');
    fireEvent.keyDown(editor.view.dom, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByText(/붙여넣은 표가 큽니다/)).toBeNull());
    paste(editor, BIG);
    await screen.findByRole('alert');
    act(() => { editor.commands.insertContent('x'); });
    await waitFor(() => expect(screen.queryByText(/붙여넣은 표가 큽니다/)).toBeNull());
  });

  it('does not ask for a table that fits', async () => {
    const editor = await mount('comment');
    paste(editor, rowsToTsv(grid(30, 8)));
    expect(tablesOf(editor.getJSON())).toHaveLength(1);
    expect(screen.queryByText(/붙여넣은 표가 큽니다/)).toBeNull();
  });
});
