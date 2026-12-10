/// <reference types="@testing-library/jest-dom" />
// WP-5b-1: a spreadsheet range pasted into the editor becomes a table (HTML table or tab-separated text), Cmd/Ctrl+Shift+V pastes plain text,
// and a single line without a tab stays text. jsdom only: the clipboard is a fake `clipboardData`.
import { act, fireEvent } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { serverRuleViolations } from './server-rule-checker';
import { rowsToTsv } from '../tsv';
import { cellTexts, clipboard, grid, mountEditor, TABLE_SURFACES, tablesOf } from './clipboard-helpers';

describe('pasting spreadsheet text', () => {
  it.each(TABLE_SURFACES)('turns a 30x8 tab-separated range into a 30x8 table without a header row on %s', async surface => {
    const { editor, emitted } = await mountEditor(surface);
    const rows = grid(30, 8);
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ plain: rowsToTsv(rows) + '\n' }) });
    const tables = tablesOf(editor.getJSON());
    expect(tables).toHaveLength(1);
    expect(cellTexts(tables[0]!)).toEqual(rows);
    expect(JSON.stringify(editor.getJSON())).not.toContain('tableHeader');
    expect(serverRuleViolations(emitted.at(-1)!, surface)).toEqual([]);
  });

  it('keeps a single line without a tab as text', async () => {
    const { editor } = await mountEditor('comment');
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ plain: 'just a line' }) });
    expect(tablesOf(editor.getJSON())).toHaveLength(0);
    expect(editor.getText()).toBe('just a line');
  });

  it('pads ragged rows to the widest row', async () => {
    const { editor } = await mountEditor('voc-description');
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ plain: 'a\tb\tc\nd\ne\tf' }) });
    expect(cellTexts(tablesOf(editor.getJSON())[0]!)).toEqual([['a', 'b', 'c'], ['d', '', ''], ['e', 'f', '']]);
  });

  it('keeps a quoted cell with a newline in one cell as two paragraphs', async () => {
    const { editor } = await mountEditor('comment');
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ plain: '"line one\nline two"\tb' }) });
    const first = tablesOf(editor.getJSON())[0]!.content![0]!.content![0]!;
    expect(first.content).toHaveLength(2);
  });

  it('splits a paragraph at the cursor around the table and keeps all of its text', async () => {
    const { editor } = await mountEditor('comment', { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'before' }] }] });
    act(() => { editor.commands.setTextSelection(4); });
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ plain: 'a\tb' }) });
    const kinds = (editor.getJSON().content ?? []).map(node => node.type);
    expect(kinds.slice(0, 3)).toEqual(['paragraph', 'table', 'paragraph']);
    expect(editor.state.doc.firstChild?.textContent).toBe('bef');
    expect(editor.state.doc.child(2).textContent).toBe('ore');
  });

  it('falls through to the default paste when the cursor is inside a table cell', async () => {
    const { editor } = await mountEditor('voc-description');
    act(() => { editor.commands.insertTable({ rows: 2, cols: 2, withHeaderRow: false }); });
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ plain: 'a\tb\nc\td' }) });
    expect(tablesOf(editor.getJSON())).toHaveLength(1);
    expect(editor.view.dom.querySelectorAll('table table')).toHaveLength(0);
  });

  it('pastes plain text when Ctrl/Cmd+Shift+V was pressed, and a table again after the key is released', async () => {
    const { editor } = await mountEditor('comment');
    fireEvent.keyDown(editor.view.dom, { key: 'v', metaKey: true, shiftKey: true });
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ plain: 'a\tb\nc\td' }) });
    fireEvent.keyUp(editor.view.dom, { key: 'v', metaKey: true, shiftKey: true });
    expect(tablesOf(editor.getJSON())).toHaveLength(0);
    expect(editor.getText()).toContain('a\tb');
    act(() => { editor.commands.clearContent(); });
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ plain: 'a\tb\nc\td' }) });
    expect(tablesOf(editor.getJSON())).toHaveLength(1);
  });
});

describe('pasting into a code block (C6)', () => {
  it('keeps tab-indented lines as literal code and makes no table', async () => {
    const { editor } = await mountEditor('voc-description');
    act(() => { editor.commands.setContent('<pre><code>start</code></pre>'); editor.commands.setTextSelection(6); });
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ plain: '\tif (x) {\n\t\treturn 1;\n\t}' }) });
    expect(tablesOf(editor.getJSON())).toHaveLength(0);
    expect(editor.state.doc.firstChild?.type.name).toBe('codeBlock');
    expect(editor.state.doc.firstChild?.textContent).toContain('\tif (x) {');
  });
});

describe('pasting an HTML table', () => {
  const html = (rows: number, cols: number) => `<table>${grid(rows, cols).map(row => `<tr>${row.map(text => `<td>${text}</td>`).join('')}</tr>`).join('')}</table>`;

  it.each(TABLE_SURFACES)('pastes an Excel-like 30x8 table as 30x8 without a header row on %s', async surface => {
    const { editor } = await mountEditor(surface);
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ html: `<meta charset="utf-8"><google-sheets-html-origin>${html(30, 8)}`, plain: rowsToTsv(grid(30, 8)) }) });
    const tables = tablesOf(editor.getJSON());
    expect(tables).toHaveLength(1);
    expect(cellTexts(tables[0]!)).toEqual(grid(30, 8));
    expect(JSON.stringify(editor.getJSON())).not.toContain('tableHeader');
  });

  it('pads ragged HTML rows', async () => {
    const { editor } = await mountEditor('comment');
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ html: '<table><tr><td>a</td><td>b</td><td>c</td></tr><tr><td>d</td></tr></table>', plain: 'a\tb\tc\nd' }) });
    const rows = tablesOf(editor.getJSON())[0]!.content!;
    expect(rows.map(row => row.content!.length)).toEqual([3, 3]);
  });
});
