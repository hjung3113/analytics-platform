/// <reference types="@testing-library/jest-dom" />
// WP-5b-1: copying table cells out of the editor puts TSV in text/plain (Excel pastes it cell by cell); anything else copies as before.
import { act, fireEvent } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { describe, expect, it } from 'vitest';
import { parseTsv, rowsToTsv } from '../tsv';
import { clipboard, grid, mountEditor, TABLE_SURFACES } from './clipboard-helpers';

function copyOut(editor: Editor) {
  const data: Record<string, string> = {};
  const clipboardData = { clearData: () => { for (const key of Object.keys(data)) delete data[key]; }, setData: (type: string, value: string) => { data[type] = value; } };
  fireEvent.copy(editor.view.dom, { clipboardData });
  return data;
}
const cellPositions = (editor: Editor) => {
  const cells: number[] = [];
  editor.state.doc.descendants((node, pos) => { if (node.type.name === 'tableCell') cells.push(pos); });
  return cells;
};

describe('copying out of the editor', () => {
  it.each(TABLE_SURFACES)('puts a 30x8 cell selection on the clipboard as 30 lines of 8 tab-separated cells on %s', async surface => {
    const { editor } = await mountEditor(surface);
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ plain: rowsToTsv(grid(30, 8)) }) });
    const cells = cellPositions(editor);
    expect(cells).toHaveLength(240);
    act(() => { editor.commands.setCellSelection({ anchorCell: cells[0]!, headCell: cells.at(-1)! }); });
    const data = copyOut(editor);
    expect(data['text/plain']).toBe(rowsToTsv(grid(30, 8)));
    expect(data['text/plain']!.split('\n')).toHaveLength(30);
    expect(data['text/plain']!.split('\n').every(line => line.split('\t').length === 8)).toBe(true);
    expect(data['text/html']).toContain('<table');
  });

  it('copies a selected part of a table as that part, and a multi-line cell as one quoted cell', async () => {
    const { editor } = await mountEditor('voc-description');
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ plain: '"a1\na2"\tb\nc\td' }) });
    const cells = cellPositions(editor);
    act(() => { editor.commands.setCellSelection({ anchorCell: cells[0]!, headCell: cells[1]! }); });
    expect(copyOut(editor)['text/plain']).toBe('"a1\na2"\tb');
    expect(parseTsv(copyOut(editor)['text/plain']!)).toEqual([['a1\na2', 'b']]);
  });

  it('copies a whole table node selection as TSV', async () => {
    const { editor } = await mountEditor('comment');
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ plain: 'a\tb\nc\td' }) });
    act(() => { editor.commands.selectAll(); });
    expect(copyOut(editor)['text/plain']).toBe('a\tb\nc\td');
  });

  it('keeps the default text for a paragraph, for text inside one cell and for text that reaches outside a table', async () => {
    const { editor } = await mountEditor('comment', { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hello "world"' }] }] });
    act(() => { editor.commands.setTextSelection({ from: 1, to: 14 }); });
    expect(copyOut(editor)['text/plain']).toBe('hello "world"');
    act(() => { editor.commands.setTextSelection(14); });
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ plain: 'say "hi"\tb\nc\td' }) });
    const cells = cellPositions(editor);
    act(() => { editor.commands.setTextSelection({ from: cells[0]! + 2, to: cells[0]! + 8 }); });
    expect(copyOut(editor)['text/plain']).toBe('say "h');
    act(() => { editor.commands.setTextSelection({ from: 3, to: cells[1]! + 3 }); });
    expect(copyOut(editor)['text/plain']).not.toContain('\t');
  });

  it('keeps leading, trailing and consecutive blank lines of a cell when it is copied out (C7)', async () => {
    const { editor } = await mountEditor('comment');
    const rows = [['\nA\n', 'B'], ['A\n\nB', 'C']];
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ plain: rowsToTsv(rows) }) });
    const cells = cellPositions(editor);
    act(() => { editor.commands.setCellSelection({ anchorCell: cells[0]!, headCell: cells.at(-1)! }); });
    expect(copyOut(editor)['text/plain']).toBe(rowsToTsv(rows));
  });
});
