import { act, fireEvent, screen } from '@testing-library/react';
import { getSchema } from '@tiptap/core';
import { DOMParser, Fragment, Slice } from '@tiptap/pm/model';
import { EditorState, Transaction } from '@tiptap/pm/state';
import { TableMap } from '@tiptap/pm/tables';
import { expect, it, vi } from 'vitest';
import { buildExtensionsForSurface } from '../editor-extensions';
import { planPaste } from '../paste-plan';
import * as sanitizer from '../sanitizeClient';
import { tableDocFromRows } from '../tsv';
import { clipboard, mountEditor, tablesOf } from './clipboard-helpers';

const schema = getSchema(buildExtensionsForSurface('comment', '', { resolveAttachmentUrl: () => null, onFiles: () => {} }));
const html = '<table><tr><td>a</td><td>b</td></tr></table>';
function tableSlice() {
  const table = schema.nodeFromJSON(tableDocFromRows([['a', 'b']]));
  return new Slice(Fragment.from(table), 0, 0);
}

it('T4a checks the returned transaction with paste metadata and scrolling on both paths', () => {
  for (const slice of [tableSlice(), Slice.empty]) {
    const state = EditorState.create({ schema });
    const applyTransaction = state.apply.bind(state);
    const checkedMeta = vi.fn();
    const apply = vi.spyOn(state, 'apply').mockImplementation(tr => {
      checkedMeta(tr.scrolledIntoView, tr.getMeta('paste'), tr.getMeta('uiEvent'));
      return applyTransaction(tr);
    });
    const plan = planPaste(state, slice, 'a\tb', 'comment');
    expect(plan.kind).toBe('insert');
    if (plan.kind !== 'insert') return;
    expect(apply).toHaveBeenCalledOnce();
    expect(apply.mock.calls[0]?.[0]).toBe(plan.tr);
    expect(checkedMeta).toHaveBeenCalledExactlyOnceWith(true, true, 'paste');
  }
});

it('T4b dispatches exactly the transaction used for the limit check', async () => {
  const { editor } = await mountEditor('comment');
  const apply = vi.spyOn(editor.state, 'apply');
  const original = editor.view.props.dispatchTransaction!;
  const dispatchTransaction = vi.fn(original);
  editor.view.setProps({ dispatchTransaction });
  fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ html }) });
  expect(apply).toHaveBeenCalledOnce();
  expect(dispatchTransaction).toHaveBeenCalledOnce();
  expect(dispatchTransaction.mock.calls[0]?.[0]).toBe(apply.mock.calls[0]?.[0]);
});

it('T6 refuses a ragged HTML table before applying plugins or normalizing', async () => {
  const { editor } = await mountEditor('comment');
  const apply = vi.spyOn(editor.state, 'apply');
  const normalize = vi.spyOn(sanitizer, 'normalizeClient');
  const row = (width: number) => '<tr>' + '<td>x</td>'.repeat(width) + '</tr>';
  const ragged = '<table>' + row(80) + row(1).repeat(79) + '</table>';
  try {
    const before = editor.getJSON();
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: clipboard({ html: ragged }) });
    normalize.mockClear();
    act(() => {
      editor.view.dom.dispatchEvent(event);
      expect(normalize).not.toHaveBeenCalled();
    });
    expect(screen.getByRole('alert').textContent).toContain('80행');
    expect(editor.getJSON()).toEqual(before);
    expect(apply).not.toHaveBeenCalled();
  } finally {
    normalize.mockRestore();
  }
});

it('keeps a paragraph and an HTML table together on the default path despite tabbed plaintext', async () => {
  const { editor } = await mountEditor('comment');
  const apply = vi.spyOn(editor.state, 'apply');
  fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ html: '<p>heading</p>' + html, plain: 'instead\tdata' }) });
  expect(apply).not.toHaveBeenCalled();
  expect(editor.state.doc.firstChild?.textContent).toBe('heading');
  expect(tablesOf(editor.getJSON())).toHaveLength(1);
});

it('C4 keeps a copied mention-only paragraph and a table on the default paste path', async () => {
  for (const filler of ['', '&nbsp;']) {
    const { editor, unmount } = await mountEditor('comment');
    const apply = vi.spyOn(editor.state, 'apply');
    fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ html: `<p>${filler}</p>` + html }) });
    expect(apply).toHaveBeenCalledOnce();
    expect(tablesOf(editor.getJSON())).toHaveLength(1);
    unmount();
  }
  const { editor } = await mountEditor('internal-comment');
  const apply = vi.spyOn(editor.state, 'apply');
  const actorId = '11111111-1111-4111-8111-111111111111';
  const mention = editor.schema.nodes.mention!.create({ actor_id: actorId });
  const paragraph = editor.schema.nodes.paragraph!.create(null, [mention, editor.schema.text('\u00a0')]);
  const copied = editor.view.serializeForClipboard(new Slice(Fragment.from(paragraph), 0, 0));
  fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ html: copied.dom.innerHTML + html, plain: 'instead\tdata' }) });
  expect(apply).not.toHaveBeenCalled();
  expect(editor.state.doc.firstChild?.firstChild).toMatchObject({ attrs: { actor_id: actorId } });
  expect(tablesOf(editor.getJSON())).toHaveLength(1);
});

it('C1 inserts a fitting rowspan=0 table and stops each span at its row-group boundary', async () => {
  const { editor } = await mountEditor('comment');
  const group = '<tbody><tr><th colspan="19" rowspan="0">group</th><td>first</td></tr><tr><td>second</td></tr></tbody>';
  fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ html: '<table>' + group.repeat(60) + '</table>' }) });
  expect(screen.queryByText(/붙여넣은 표가 큽니다/)).toBeNull();
  const table = editor.state.doc.firstChild!;
  expect(table.type.name).toBe('table');
  expect(table.childCount).toBe(120);
  expect(table.firstChild?.firstChild?.attrs.rowspan).toBe(2);
  expect(table.child(2).firstChild?.attrs.rowspan).toBe(2);
  expect(TableMap.get(table)).toMatchObject({ width: 20, height: 120, problems: null });
});

it.each([
  ['999999.5', 'insert', 999_999],
  ['1000000.5', 'insert', 1_000_000],
  ['1000001.5', 'refuse', 1_000_001],
] as const)('C1 checks the HTML grid-area boundary for colspan="%s"', (colspan, verdict, width) => {
  const state = EditorState.create({ schema });
  const apply = vi.spyOn(state, 'apply');
  const parsed = document.createElement('div');
  parsed.innerHTML = `<table><tr><td colspan="${colspan}">x</td></tr></table>`;
  const slice = DOMParser.fromSchema(schema).parseSlice(parsed);
  expect(planPaste(state, slice, '', 'comment').kind).toBe(verdict);
  if (verdict === 'refuse') expect(apply).not.toHaveBeenCalled();
  else expect(apply).toHaveBeenCalledOnce();
  expect(slice.content.firstChild?.firstChild?.firstChild?.attrs.colspan).toBe(width);
});

it('C1 refuses when individually bounded HTML grids together exceed the area cap', () => {
  const state = EditorState.create({ schema });
  const apply = vi.spyOn(state, 'apply');
  const parsed = document.createElement('div');
  parsed.innerHTML = '<table><tr><td colspan="500001">x</td></tr></table>'.repeat(2);
  const slice = DOMParser.fromSchema(schema).parseSlice(parsed);
  expect(planPaste(state, slice, '', 'comment').kind).toBe('refuse');
  expect(apply).not.toHaveBeenCalled();
});

it('C3 refuses an HTML recovery payload over its UTF-8 byte budget without returning partial text', () => {
  const byteLimit = 25 * 1024 * 1024;
  const fits = '한'.repeat(Math.floor(byteLimit / 3)) + 'a';
  for (const text of [fits, fits + 'b']) {
    const table = schema.nodeFromJSON(tableDocFromRows([[text]]));
    const state = EditorState.create({ schema });
    const plan = planPaste(state, new Slice(Fragment.from(table), 0, 0), '', 'comment');
    expect(plan.kind).toBe('refuse');
    if (plan.kind !== 'refuse') return;
    const payload = plan.paste.getText();
    if (text === fits) expect(payload).toHaveLength(fits.length);
    else expect(payload === null).toBe(true);
  }
});

it('uses replaceSelection for an open data-pm-slice without clipboardData', async () => {
  const { editor } = await mountEditor('comment');
  const apply = vi.spyOn(editor.state, 'apply');
  const replace = vi.spyOn(Transaction.prototype, 'replaceSelection');
  try {
    act(() => { editor.view.pasteHTML(html.replace('<table>', '<table data-pm-slice="1 1 []">'), new Event('paste') as ClipboardEvent); });
    expect(apply).toHaveBeenCalledOnce();
    expect(replace.mock.calls.some(([slice]) => slice?.openStart === 1 && slice.openEnd === 1)).toBe(true);
    expect(tablesOf(editor.getJSON())).toHaveLength(1);
  } finally {
    replace.mockRestore();
  }
});

it('does not inherit stored bold on a TSV table', async () => {
  const { editor } = await mountEditor('comment');
  act(() => { editor.commands.toggleBold(); });
  expect(editor.state.storedMarks?.map(mark => mark.type.name)).toContain('bold');
  fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ plain: 'a\tb' }) });
  expect(editor.state.doc.firstChild?.type.name).toBe('table');
  expect(editor.state.doc.firstChild?.marks).toHaveLength(0);
});

it.each(['top-level', 'nested'] as const)('refuses a huge %s span before building or applying a transaction', placement => {
  const state = EditorState.create({ schema });
  const table = schema.nodeFromJSON(tableDocFromRows([['a']]));
  const row = table.firstChild!;
  const cell = row.firstChild!;
  const withCell = (next: typeof cell) => table.copy(Fragment.from(row.copy(Fragment.from(next))));
  const giant = withCell(cell.type.create({ colspan: 1_000_001 }, cell.content));
  const pasted = placement === 'nested' ? withCell(cell.copy(Fragment.from(giant))) : giant;
  const slice = new Slice(Fragment.from(pasted), 0, 0);
  const apply = vi.spyOn(state, 'apply');
  expect(planPaste(state, slice, '', 'comment')).toMatchObject({ kind: 'refuse', paste: { rowCount: 1 } });
  expect(apply).not.toHaveBeenCalled();
});

it('falls through if constructing a table throws', () => {
  const state = EditorState.create({ schema });
  const build = vi.spyOn(schema, 'nodeFromJSON').mockImplementationOnce(() => { throw new Error('build failed'); });
  try {
    expect(planPaste(state, Slice.empty, 'a\tb', 'comment')).toEqual({ kind: 'default' });
    expect(build).toHaveBeenCalledOnce();
  } finally {
    build.mockRestore();
  }
});

it('parses a positive rowspan no larger than the rows left in its row group: the table repair loops by the stored value, and it runs before any limit check', async () => {
  const { editor } = await mountEditor('comment');
  const host = document.createElement('div');
  host.innerHTML = '<table><tbody><tr><td rowspan="1000000000">a</td><td>b</td></tr><tr><td>c</td></tr></tbody></table>';
  const slice = DOMParser.fromSchema(editor.schema).parseSlice(host);
  expect(slice.content.firstChild?.firstChild?.firstChild?.attrs.rowspan).toBe(2);
});
