import { act, fireEvent, screen } from '@testing-library/react';
import { getSchema } from '@tiptap/core';
import { DOMParser, Fragment, Slice } from '@tiptap/pm/model';
import { EditorState, TextSelection, Transaction } from '@tiptap/pm/state';
import { handlePaste as pasteTableCells, TableMap } from '@tiptap/pm/tables';
import { expect, it, vi } from 'vitest';
import { buildExtensionsForSurface } from '../editor-extensions';
import { planPaste } from '../paste-plan';
import * as sanitizer from '../sanitizeClient';
import * as spreadsheet from '../tsv';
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
  ['999999.5', 'refuse', 999_999],
  ['1000000.5', 'refuse', 1_000_000],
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

it('refuses growth against the widest row of an existing ragged table', () => {
  const table = schema.nodeFromJSON(tableDocFromRows([['first'], Array<string>(1200).fill('')]));
  const source = new Slice(Fragment.from(rectangle(1000, 1, 'x')), 0, 0);
  expect(planPaste(inTable(table), source, '', 'comment')).toMatchObject({ kind: 'refuse', paste: { rowCount: 1000 } });
});

it.each([
  ['left', '<td rowspan="2">a</td><td>b</td>', 'refuse'],
  ['right', '<td>a</td><td rowspan="2">b</td>', 'refuse'],
])('accounts for an existing rowspan on the %s of the paste anchor', (_side, firstRow, verdict) => {
  const table = parsedSlice(`<table><tr>${firstRow}</tr><tr><td>anchor</td></tr></table>`).content.firstChild!;
  const source = parsedSlice('<table>' + '<tr><td colspan="1000">x</td></tr>'.repeat(999) + '</table>');
  expect(planPaste(inTable(table, 1), source, '', 'comment').kind).toBe(verdict);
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

it.each([[500, 'insert'], [501, 'refuse']] as const)(
  'applies the combined grid budget to two 100×%i HTML tables', (width, verdict) => {
    const state = EditorState.create({ schema });
    const table = `<table><tr><td rowspan="100" colspan="${width}">x</td></tr>${'<tr></tr>'.repeat(99)}</table>`;
    expect(planPaste(state, parsedSlice(table.repeat(2)), '', 'comment').kind).toBe(verdict);
  },
);

it('refuses a 999-row HTML table with colspan 1000 before constructing a transaction', () => {
  const state = EditorState.create({ schema });
  const transaction = vi.spyOn(state, 'tr', 'get');
  const slice = parsedSlice('<table>' + '<tr><td colspan="1000">x</td></tr>'.repeat(999) + '</table>');
  expect(planPaste(state, slice, '', 'comment')).toMatchObject({ kind: 'refuse', paste: { rowCount: 999 } });
  expect(transaction).not.toHaveBeenCalled();
});

it.each([[1, 'default'], [2, 'refuse']] as const)(
  'checks the receiving grid budget before delegating a merged range pasted at row offset %i', (offset, verdict) => {
    const state = inTable(rectangle(10, 20), offset);
    const source = parsedSlice('<table><tr><td rowspan="999" colspan="100">x</td></tr>' + '<tr></tr>'.repeat(998) + '</table>');
    expect(planPaste(state, source, '', 'comment').kind).toBe(verdict);
  },
);

it('C3 refuses an HTML recovery payload over its UTF-8 byte budget without returning partial text', () => {
  const byteLimit = 25 * 1024 * 1024;
  const fits = '한'.repeat(Math.floor(byteLimit / 3)) + 'a';
  for (const text of [fits, fits + 'b']) {
    const table = schema.nodeFromJSON(tableDocFromRows([[text]]));
    const state = EditorState.create({ schema });
    const plan = planPaste(state, new Slice(Fragment.from(table), 0, 0), '', 'comment');
    expect(plan.kind).toBe('refuse');
    if (plan.kind !== 'refuse') return;
    const payload = plan.paste?.getText();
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

function parsedSlice(markup: string) {
  const host = document.createElement('div');
  host.innerHTML = markup;
  return DOMParser.fromSchema(schema).parseSlice(host);
}

function rectangle(rows: number, columns: number, text = '') {
  const row = Array<string>(columns).fill(text);
  return schema.nodeFromJSON(tableDocFromRows(Array<readonly string[]>(rows).fill(row)));
}

function inTable(table: ReturnType<typeof rectangle>, row = 0) {
  const doc = schema.topNodeType.create(null, table);
  let cursor = 4;
  for (let index = 0; index < row; index++) cursor += table.child(index).nodeSize;
  return EditorState.create({ doc, selection: TextSelection.create(doc, cursor) });
}

const largeMergedSheet = '<table>' + (
  '<tr><td rowspan="20" colspan="19">a</td><td rowspan="20" colspan="19">b</td><td rowspan="20" colspan="11">c</td><td>x</td></tr>' +
  '<tr><td>x</td></tr>'.repeat(19)
).repeat(50) + '</table>';

it.each([
  ['R4 column', 1, 1200, 1000, 1, 0],
  ['row', 1200, 1, 1, 1000, 0],
  ['block offset from the first row', 2, 1200, 833, 2, 1],
] as const)('refuses a %s before the receiving table grows', (_name, targetRows, targetCols, rows, cols, startRow) => {
  const state = inTable(rectangle(targetRows, targetCols), startRow);
  const slice = new Slice(Fragment.from(rectangle(rows, cols, 'x')), 0, 0);
  const before = state.doc;
  const transaction = vi.spyOn(state, 'tr', 'get');
  expect(planPaste(state, slice, '', 'comment')).toMatchObject({ kind: 'refuse', paste: { rowCount: rows } });
  expect(transaction).not.toHaveBeenCalled();
  expect(state.doc).toBe(before);
});

it('refuses a new TSV table before padding and keeps the original TSV for recovery', () => {
  const plain = 'x\t'.repeat(1000) + 'x\n' + 'x\n'.repeat(999);
  const state = EditorState.create({ schema });
  const transaction = vi.spyOn(state, 'tr', 'get');
  const pad = vi.spyOn(spreadsheet, 'padRows').mockImplementation(() => { throw new Error('unexpected padding'); });
  try {
    const plan = planPaste(state, Slice.empty, plain, 'comment');
    expect(plan).toMatchObject({ kind: 'refuse', paste: { rowCount: 1000 } });
    if (plan.kind === 'refuse') expect(plan.paste?.getText()).toBe(plain);
    expect(transaction).not.toHaveBeenCalled();
    expect(pad).not.toHaveBeenCalled();
  } finally {
    pad.mockRestore();
  }
});

it('refuses a new HTML table with a wide merged cell before constructing a transaction', () => {
  const state = EditorState.create({ schema });
  const transaction = vi.spyOn(state, 'tr', 'get');
  const slice = parsedSlice('<table><tr><td colspan="1000000">merged</td><td>last</td></tr></table>');
  expect(planPaste(state, slice, '', 'comment')).toMatchObject({ kind: 'refuse', paste: { rowCount: 1, sourceRowsOnly: true } });
  expect(transaction).not.toHaveBeenCalled();
});

it.each([false, true])('refuses an oversized mixed slice with the existing length notice (plain paste = %s)', async escaped => {
  const { editor } = await mountEditor('comment');
  const before = editor.getJSON();
  if (escaped) fireEvent.keyDown(editor.view.dom, { key: 'v', metaKey: true, shiftKey: true });
  fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ html: '<p>heading</p><table><tr><td colspan="1000001">x</td></tr></table>' }) });
  expect(editor.getJSON()).toEqual(before);
  expect(screen.getByRole('alert').textContent).toContain('내용이 너무 깁니다.');
});

it('refuses a nested table in a pasted cell before default table insertion', () => {
  const state = inTable(rectangle(1, 1));
  const slice = parsedSlice('<table><tr><td><table><tr><td colspan="1000001">inner</td></tr></table></td></tr></table>');
  expect(planPaste(state, slice, '', 'comment')).toMatchObject({ kind: 'refuse', paste: { rowCount: 1, sourceRowsOnly: true } });
});

it('counts an enclosing table when a nested receiving table grows', () => {
  const target = parsedSlice('<table><tr><td colspan="600001"><table><tr><td>anchor</td></tr></table></td></tr></table>');
  const doc = schema.topNodeType.create(null, target.content);
  const state = EditorState.create({ doc, selection: TextSelection.create(doc, 7) });
  const source = parsedSlice('<table><tr><td colspan="200001" rowspan="2">wide</td></tr><tr></tr></table>');
  expect(planPaste(state, source, '', 'comment')).toMatchObject({ kind: 'refuse', paste: { rowCount: 2 } });
});

it('refuses an out-of-shape span on the final slice before it reaches table repair', () => {
  const table = rectangle(1, 1, 'x');
  const row = table.firstChild!;
  const cell = row.firstChild!;
  const restoredSpan = cell.type.create({ colspan: '2' }, cell.content);
  const pasted = table.copy(Fragment.from(row.copy(Fragment.fromArray(Array(8).fill(restoredSpan)))));
  const state = EditorState.create({ schema });
  const transaction = vi.spyOn(state, 'tr', 'get');
  expect(planPaste(state, new Slice(Fragment.from(pasted), 0, 0), '', 'comment').kind).toBe('refuse');
  expect(transaction).not.toHaveBeenCalled();
});

it('inserts a fitting merged 1000×50 sheet into an empty comment', () => {
  const slice = parsedSlice(largeMergedSheet);
  const state = EditorState.create({ schema });
  const plan = planPaste(state, slice, '', 'comment');
  expect(plan.kind).toBe('insert');
  if (plan.kind === 'insert') {
    const table = plan.tr.doc.children.find(node => node.type.name === 'table');
    expect(table).toBeDefined();
    expect(TableMap.get(table!)).toMatchObject({ width: 50, height: 1000, problems: null });
  }
});

it.each([
  ['30×8', () => new Slice(Fragment.from(rectangle(30, 8, 'x')), 0, 0), 30, 8],
  ['a merged 1000×50 sheet', () => parsedSlice(largeMergedSheet), 1000, 50],
] as const)('inserts %s into an existing 10×5 table through the table handler', (_name, source, rows, cols) => {
  const state = inTable(rectangle(10, 5));
  const slice = source();
  expect(planPaste(state, slice, '', 'comment')).toEqual({ kind: 'default' });
  const dispatch = vi.fn<(tr: Transaction) => void>();
  const view = { state, dispatch } as unknown as Parameters<typeof pasteTableCells>[0];
  expect(pasteTableCells(view, new Event('paste') as ClipboardEvent, slice)).toBe(true);
  expect(dispatch).toHaveBeenCalledOnce();
  expect(TableMap.get(dispatch.mock.calls[0]![0].doc.firstChild!)).toMatchObject({ width: cols, height: rows, problems: null });
});
