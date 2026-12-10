/// <reference types="@testing-library/jest-dom" />
// WP-5b-1: a pasted table that would push the document over its limits is not inserted; the author is offered a file or plain text.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Editor } from '@tiptap/core';
import { TableMap } from '@tiptap/pm/tables';
import type * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
vi.mock('@tiptap/extension-drag-handle-react', () => ({ default: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
import RichEditorImpl from '../RichEditorImpl';
import type { RichEditorAttachmentResult, RichEditorSurface } from '../RichEditor';
import * as tsv from '../tsv';
import { rowsToTsv } from '../tsv';
import { clipboard, grid, mountEditor, tablesOf } from './clipboard-helpers';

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
    expect(file.type).toBe('text/plain'); // text/plain is in the server's MIME allowlist; tab-separated-values is not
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

const htmlTable = (rows: readonly (readonly string[])[]) => `<table>${rows.map(row => `<tr>${row.map(text => `<td>${text}</td>`).join('')}</tr>`).join('')}</table>`;
const emptyRows = (rows: number, cols: number) => Array.from({ length: rows }, () => Array.from({ length: cols }, () => ''));
const emptyParagraphs = (count: number) => ({ type: 'doc', content: Array.from({ length: count }, () => ({ type: 'paragraph' })) }) as never;
const noticeGone = () => expect(screen.queryByText(/붙여넣은 표가 큽니다/)).toBeNull();

function largeHtmlRecoveryRange() {
  // Keep the 2,000×8 grid above the document limit and the stored HTML cells below the parser limit.
  const cells = grid(2000, 1);
  cells[0] = grid(1, 8)[0]!;
  const rows = cells.map(row => [...row, ...Array<string>(8 - row.length).fill('')]);
  const html = htmlTable(cells).replace('r0c0', '<p>first</p><p>say "hi"</p>');
  return { rows, html };
}

describe('the pre-parse HTML cell limit', () => {
  it.each([[2500, true], [2501, false]] as const)('keeps HTML up to 2,500 cell tags (%i tags)', async (count, keep) => {
    const { editor } = await mountEditor('comment');
    const html = `<table><tr>${'<TH scope="col">x</TH>'.repeat(count - 1)}<td>y</td></tr></table>`;
    let transformed = html;
    editor.view.someProp('transformPastedHTML', transform => { transformed = transform(transformed, editor.view); });
    expect(transformed.length).toBe(keep ? html.length : 0);
    if (keep) expect(transformed).toBe(html);
  });

  it('shows one generic notice when oversized HTML has no plain text and leaves the selection intact', async () => {
    const { editor } = await mountEditor('comment', { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'keep me' }] }] });
    act(() => { editor.commands.selectAll(); });
    const { doc, selection } = editor.state;
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ html: htmlTable(grid(278, 9)) }) });
    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent('내용이 너무 깁니다. 줄여야 저장할 수 있습니다.');
    expect(editor.state.doc).toBe(doc);
    expect(editor.state.selection.eq(selection)).toBe(true);
  });

  it('offers the original TSV as a file after dropping the HTML of a 2,000×8 range', async () => {
    const onAttach = vi.fn(async (_file: File) => RESULT);
    const editor = await mount('voc-description', onAttach);
    const before = editor.state.doc;
    const rows = grid(2000, 8);
    const plain = rowsToTsv(rows).replace('r0c0', 'plain-only value');
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ html: htmlTable(rows), plain }) });
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('붙여넣은 표가 큽니다(2,000행). 파일로 첨부할까요?');
    expect(editor.state.doc).toBe(before);
    await userEvent.click(within(alert).getByRole('button', { name: '파일로 첨부' }));
    expect(onAttach).toHaveBeenCalledOnce();
    expect(await read(onAttach.mock.calls[0]![0])).toBe(plain);
  });

  it('pastes un-tabbed plain text after dropping oversized HTML', async () => {
    const { editor } = await mountEditor('comment');
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ html: htmlTable(grid(278, 9)), plain: 'first\nsecond' }) });
    expect(editor.getText({ blockSeparator: '\n' })).toBe('first\nsecond');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('consumes an oversized HTML drop and accepts the next plain-text paste', async () => {
    const { editor } = await mountEditor('comment');
    const doc = editor.state.doc;
    const position = vi.spyOn(editor.view, 'posAtCoords').mockReturnValueOnce({ pos: 1, inside: 0 });
    try {
      fireEvent.drop(editor.view.dom, { dataTransfer: clipboard({ html: htmlTable(grid(278, 9)) }) });
    } finally {
      position.mockRestore();
    }
    expect(screen.getByRole('alert')).toHaveTextContent('내용이 너무 깁니다.');
    expect(editor.state.doc).toBe(doc);
    paste(editor, 'next paste');
    expect(editor.getText()).toBe('next paste');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['an empty comment', 50, ''],
    ['a 10×5 table', 49, '<td></td>'],
  ] as const)('pastes a 1,000×50 merged range into %s', async (target, colspan, lastCell) => {
    const { editor } = await mountEditor('comment');
    if (target === 'a 10×5 table') {
      act(() => { editor.commands.insertTable({ rows: 10, cols: 5, withHeaderRow: false }); });
    }
    const html = `<table><tr><td rowspan="1000" colspan="${colspan}">merged</td>${lastCell}</tr>` + `<tr>${lastCell}</tr>`.repeat(999) + '</table>';
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ html }) });
    const table = editor.state.doc.firstChild!;
    expect(table.type.name).toBe('table');
    expect(table.textContent).toBe('merged');
    expect(TableMap.get(table)).toMatchObject({ width: 50, height: 1000, problems: null });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('both clipboard shapes pass the same final-document check (C2)', () => {
  it('offers the file instead of inserting a 2,000x8 range that carries both an HTML table and TSV', async () => {
    const onAttach = vi.fn(async (_file: File) => RESULT);
    const editor = await mount('voc-description', onAttach);
    const before = JSON.stringify(editor.getJSON());
    const { rows, html } = largeHtmlRecoveryRange();
    const plain = rowsToTsv(rows).replace('r0c0', 'plain-only value');
    paste(editor, plain);
    expect(await screen.findByRole('alert')).toHaveTextContent('붙여넣은 표가 큽니다(2,000행). 파일로 첨부할까요?');
    expect(JSON.stringify(editor.getJSON())).toBe(before);
    fireEvent.keyDown(editor.view.dom, { key: 'Escape' });
    noticeGone();
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ html, plain }) });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('붙여넣은 표가 큽니다(2,000행). 파일로 첨부할까요?');
    expect(JSON.stringify(editor.getJSON())).toBe(before);
    await userEvent.click(within(alert).getByRole('button', { name: '파일로 첨부' }));
    await waitFor(() => expect(onAttach).toHaveBeenCalledOnce());
    expect(await read(onAttach.mock.calls[0]![0])).toBe(rowsToTsv(rows).replace('r0c0', '"first\nsay ""hi"""'));
  });

  it('T1 refuses HTML alone and attaches the slice cells as quoted TSV', async () => {
    const onAttach = vi.fn(async (_file: File) => RESULT);
    const editor = await mount('voc-description', onAttach);
    const before = editor.getJSON();
    const { rows, html } = largeHtmlRecoveryRange();
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ html }) });
    expect(await screen.findByRole('alert')).toHaveTextContent('2,000행');
    expect(editor.getJSON()).toEqual(before);
    await userEvent.click(screen.getByRole('button', { name: '파일로 첨부' }));
    await waitFor(() => expect(onAttach).toHaveBeenCalledOnce());
    expect(await read(onAttach.mock.calls[0]![0])).toBe(rowsToTsv(rows).replace('r0c0', '"first\nsay ""hi"""'));
  });

  it('T2 takes the one-column row count from HTML even with different un-tabbed plaintext', async () => {
    const editor = await mount('comment');
    const before = editor.getJSON();
    const rows = [...grid(2500, 1), ...Array.from({ length: 500 }, () => [])];
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ html: htmlTable(rows), plain: 'one\ntwo' }) });
    expect(await screen.findByRole('alert')).toHaveTextContent('3,000행');
    expect(editor.getJSON()).toEqual(before);
  });

  it('T3 checks the preserved spaces in the actual ProseMirror slice at the byte limit', async () => {
    const { editor } = await mountEditor('comment', {
      type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a'.repeat(51_100) }] }],
    });
    const before = editor.getJSON();
    const pasteWithSpaces = (count: number) => {
      const cell = 'A' + ' '.repeat(count) + 'B';
      const html = htmlTable([[cell, 'x']]).replace('<table>', '<table data-pm-slice="0 0 []">');
      fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ html, plain: cell + '\tx' }) });
    };
    pasteWithSpaces(140);
    expect(await screen.findByRole('alert')).toHaveTextContent('1행');
    expect(editor.getJSON()).toEqual(before);
    pasteWithSpaces(1);
    expect(tablesOf(editor.getJSON())).toHaveLength(1);
    noticeGone();
  });

  it('T5 consumes fitting and oversized HTML clipboard ranges before the companion PNG can upload', async () => {
    const onAttach = vi.fn(async (_file: File) => RESULT);
    const editor = await mount('voc-description', onAttach);
    const files = [new File(['png'], 'range.png', { type: 'image/png' })];
    const pasteWithPicture = (count: number) => {
      const rows = grid(count, 8);
      fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ html: htmlTable(rows), plain: rowsToTsv(rows), files }) });
    };
    pasteWithPicture(2);
    expect(tablesOf(editor.getJSON())).toHaveLength(1);
    expect(onAttach).not.toHaveBeenCalled();
    act(() => { editor.commands.setTextSelection(editor.state.doc.content.size - 1); });
    const before = editor.getJSON();
    pasteWithPicture(2000);
    expect(await screen.findByRole('alert')).toHaveTextContent('2,000행');
    expect(editor.getJSON()).toEqual(before);
    expect(onAttach).not.toHaveBeenCalled();
  });

  it('counts the nodes the selection frees: a table that fits only by replacing the selection is inserted', async () => {
    const { editor } = await mountEditor('comment', emptyParagraphs(2000));
    act(() => { editor.commands.selectAll(); });
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ plain: rowsToTsv(emptyRows(40, 40)) }) });
    expect(tablesOf(editor.getJSON())).toHaveLength(1);
    noticeGone();
  }, 20_000);

  it('refuses the same table when nothing is replaced', async () => {
    const { editor } = await mountEditor('comment', emptyParagraphs(2000));
    const before = JSON.stringify(editor.getJSON());
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ plain: rowsToTsv(emptyRows(40, 40)) }) });
    expect(await screen.findByRole('alert')).toHaveTextContent('붙여넣은 표가 큽니다(40행).');
    expect(JSON.stringify(editor.getJSON())).toBe(before);
  }, 20_000);

  // An empty table of R rows and C columns is 1 + R + 2RC nodes; with the document node 2 + R + 2RC, and the trailing paragraph adds 1.
  it('counts the trailing paragraph the editor adds: 5,000 nodes in the end fit, 5,001 do not', async () => {
    const fits = await mountEditor('comment');
    fireEvent.paste(fits.editor.view.dom, { clipboardData: clipboard({ plain: rowsToTsv(emptyRows(263, 9)) }) });
    expect(tablesOf(fits.editor.getJSON())).toHaveLength(1);
    expect(fits.editor.state.doc.lastChild?.type.name).toBe('paragraph');
    fits.unmount();
    const over = await mountEditor('comment');
    const before = JSON.stringify(over.editor.getJSON());
    fireEvent.paste(over.editor.view.dom, { clipboardData: clipboard({ plain: rowsToTsv(emptyRows(98, 25)) }) });
    expect(await screen.findByRole('alert')).toHaveTextContent('붙여넣은 표가 큽니다(98행).');
    expect(JSON.stringify(over.editor.getJSON())).toBe(before);
  });
});

describe('C3 recovery for an HTML grid beyond the area cap', () => {
  it.each(['일반 텍스트로 붙여넣기', '파일로 첨부'] as const)('%s uses every source row without expanding the grid', async button => {
    const expand = vi.spyOn(tsv, 'placeCells').mockReturnValue([]);
    try {
      const onAttach = vi.fn(async (_file: File) => RESULT);
      const editor = await mount('voc-description', onAttach);
      const before = editor.getJSON();
      const html = '<table><tr><td colspan="1000">wide</td><td>first</td></tr>' + '<tr><td>rest</td></tr>'.repeat(999) + '</table>';
      fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ html, plain: 'different\tvalue' }) });
      const notice = await screen.findByRole('alert');
      const noticeText = notice.textContent;
      expect(notice).toHaveTextContent('1,000행');
      expect(editor.getJSON()).toEqual(before);
      await userEvent.click(within(notice).getByRole('button', { name: button }));
      expect(expand).not.toHaveBeenCalled();
      const expected = 'wide\tfirst' + '\nrest'.repeat(999);
      if (button === '파일로 첨부') {
        expect(onAttach).toHaveBeenCalledOnce();
        expect(await read(onAttach.mock.calls[0]![0])).toBe(expected);
      } else {
        expect(editor.getText({ blockSeparator: '\n' })).toBe(expected);
        expect(onAttach).not.toHaveBeenCalled();
      }
      expect(noticeText).toContain('빈 칸을 채우지 않고 원래 셀의 텍스트만 사용합니다.');
      noticeGone();
    } finally {
      expand.mockRestore();
    }
  });
});

describe('a pending offer belongs to its draft (C5)', () => {
  const blank = { type: 'doc', content: [{ type: 'paragraph' }] } as never;
  const other = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'next draft' }] }] } as never;
  async function controlled(onAttach?: (file: File) => Promise<RichEditorAttachmentResult>) {
    let editor: Editor | null = null;
    const element = (value: unknown) => <RichEditorImpl surface="voc-description" ariaLabel="본문" value={value as never} {...(onAttach ? { onAttach } : {})} toolbar={live => { editor = live; return null; }} />;
    const view = render(element(blank));
    await waitFor(() => expect(editor).not.toBeNull());
    return { editor: editor as unknown as Editor, replace: (value: unknown) => view.rerender(element(value)) };
  }

  it.each([['a replaced document', other], ['an explicit clear', null]] as const)('closes the offer on %s', async (_name, next) => {
    const { editor, replace } = await controlled(async () => RESULT);
    paste(editor, BIG);
    await screen.findByRole('alert');
    replace(next);
    await waitFor(noticeGone);
  });

  it('never inserts the old text into the new draft', async () => {
    const onAttach = vi.fn(async (_file: File) => RESULT);
    const { editor, replace } = await controlled(onAttach);
    paste(editor, BIG);
    await screen.findByRole('button', { name: '일반 텍스트로 붙여넣기' });
    replace(other);
    await waitFor(noticeGone);
    expect(editor.getText()).toBe('next draft');
    expect(onAttach).not.toHaveBeenCalled();
  });
});
