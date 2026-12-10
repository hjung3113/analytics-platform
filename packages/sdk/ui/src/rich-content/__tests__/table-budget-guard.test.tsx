import { act, fireEvent, screen } from '@testing-library/react';
import { getSchema } from '@tiptap/core';
import { isHistoryTransaction } from '@tiptap/pm/history';
import { DOMParser, Fragment, Slice, type Node as ProseNode } from '@tiptap/pm/model';
import { EditorState, Plugin, TextSelection, type Transaction } from '@tiptap/pm/state';
import { CellSelection, handlePaste as pasteTableCells, TableMap } from '@tiptap/pm/tables';
import { expect, it, vi } from 'vitest';
import { buildExtensionsForSurface } from '../editor-extensions';
import { normalizeClient } from '../sanitizeClient';
import { planPaste } from '../paste-plan';
import { tableBudgetGuard } from '../table-budget-guard';
import * as spreadsheet from '../tsv';
import { tableDocFromRows } from '../tsv';
import { clipboard, mountEditor, tablesOf } from './clipboard-helpers';

const schema = getSchema(buildExtensionsForSurface('comment', '', { resolveAttachmentUrl: () => null, onFiles: () => {} }));
const rowHtml = (width: number) => '<tr>' + '<td>x</td>'.repeat(width) + '</tr>';
const tableHtml = (firstWidth: number, remainingRows: number, remainingWidth: number) =>
  '<table>' + rowHtml(firstWidth) + rowHtml(remainingWidth).repeat(remainingRows) + '</table>';

function table(height: number, width: number, text = '') {
  return schema.nodeFromJSON(tableDocFromRows(Array<readonly string[]>(height).fill(Array<string>(width).fill(text))));
}

function closedSlice(node: ProseNode) {
  return new Slice(Fragment.from(node), 0, 0);
}

function watchRepairEntry(editor: Awaited<ReturnType<typeof mountEditor>>['editor']) {
  // On a regression, observe the unsafe stored document without allocating its padded grid.
  const reachedRepair = vi.fn(() => false);
  editor.registerPlugin(new Plugin({ filterTransaction: tr => !tr.docChanged || reachedRepair() }));
  return reachedRepair;
}

function parsedHtml(markup: string, target = schema) {
  const container = document.createElement('div');
  container.innerHTML = markup;
  return DOMParser.fromSchema(target).parseSlice(container);
}

function pasteIntoTable(editor: Awaited<ReturnType<typeof mountEditor>>['editor'], view: Parameters<typeof pasteTableCells>[0], slice: Slice) {
  const plugin = editor.state.plugins.find(p => p.props.clipboardTextSerializer && p.props.handlePaste)!;
  const event = new Event('paste') as ClipboardEvent;
  act(() => {
    if (!plugin.props.handlePaste!.call(plugin, view, event, slice)) pasteTableCells(view, event, slice);
  });
}

const genericNotice = '내용이 너무 깁니다. 줄여야 저장할 수 있습니다.';

function collisionHtml(colspan: number) {
  return `<p>heading</p><table><tr><td>a</td><td rowspan="2" colspan="${colspan}">b</td></tr><tr><td colspan="${colspan + 1}">c</td></tr></table>`;
}

function sparseRowsHtml(rows: number) {
  return '<table><tr><td rowspan="2">x</td></tr>' + '<tr></tr>'.repeat(rows - 1) + '</table>';
}

/** 11 tiles of 20×20 per tile row make 500×220 grid slots from 275 stored cells; `plainRow` adds one plain row on top (501 rows). */
function storedMergedDoc({ plainRow = false } = {}) {
  const tileSize = 20;
  const paragraph = schema.nodes.paragraph!.create(null, schema.text('stored'));
  const tile = schema.nodes.tableCell!.create({ colspan: tileSize, rowspan: tileSize }, paragraph);
  const rows = Array.from({ length: 500 }, (_, index) => schema.nodes.tableRow!.create(
    null, index % tileSize === 0 ? Array<ProseNode>(11).fill(tile) : [],
  ));
  if (plainRow) rows.unshift(schema.nodes.tableRow!.create(null, Array.from({ length: 220 }, () => schema.nodes.tableCell!.create(null, paragraph))));
  const doc = schema.topNodeType.create(null, schema.nodes.table!.create(null, rows)).toJSON();
  expect(normalizeClient(doc, 'comment').overLimit).toBe(false);
  return doc;
}

it('deletes, undoes and redoes deletion of a stored 500×220 merged table', async () => {
  const { editor } = await mountEditor('comment', storedMergedDoc());
  const stored = editor.state.doc.firstChild!;
  expect(TableMap.get(stored)).toMatchObject({ height: 500, width: 220, problems: null });

  act(() => { editor.commands.deleteTable(); });
  expect(tablesOf(editor.getJSON())).toHaveLength(0);
  act(() => { editor.commands.undo(); });
  expect(editor.state.doc.firstChild?.eq(stored)).toBe(true);
  act(() => { editor.commands.redo(); });
  expect(tablesOf(editor.getJSON())).toHaveLength(0);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('allows typing in a stored 500×220 merged table', async () => {
  const { editor } = await mountEditor('comment', storedMergedDoc());
  act(() => { editor.view.dispatch(editor.state.tr.insertText('x', 4)); });
  expect(editor.state.doc.firstChild?.firstChild?.firstChild?.textContent).toBe('xstored');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('allows deleting a plain row from a stored 501×220 merged table', async () => {
  const { editor } = await mountEditor('comment', storedMergedDoc({ plainRow: true }));
  act(() => { editor.commands.deleteRow(); });
  expect(TableMap.get(editor.state.doc.firstChild!)).toMatchObject({ height: 500, width: 220, problems: null });
  expect(screen.queryByRole('alert')).toBeNull();
});

it.each([[500, 220, false], [10, 5, true]] as const)('checks row growth in a %i×%i table', async (height, width, fits) => {
  const doc = fits ? schema.topNodeType.create(null, table(height, width)).toJSON() : storedMergedDoc();
  const { editor } = await mountEditor('comment', doc);
  const before = editor.state.doc;
  act(() => { editor.commands.addRowAfter(); });
  if (fits) {
    expect(TableMap.get(editor.state.doc.firstChild!)).toMatchObject({ height: height + 1, width, problems: null });
    expect(screen.queryByRole('alert')).toBeNull();
  } else {
    expect(editor.state.doc === before).toBe(true);
    expect(screen.getByRole('alert').textContent).toBe(genericNotice);
  }
});

it('enforces the repair budget for a transaction marked as history', async () => {
  const { editor } = await mountEditor('comment');
  const before = editor.state.doc;
  const reachedRepair = watchRepairEntry(editor);
  const tr = editor.state.tr.replaceSelection(parsedHtml(collisionHtml(500), editor.schema)).setMeta('history$', {});
  expect(isHistoryTransaction(tr)).toBe(true);
  expect(tablesOf(tr.doc.toJSON())).toHaveLength(1);
  act(() => { editor.view.dispatch(tr); });
  expect(reachedRepair).not.toHaveBeenCalled();
  expect(editor.state.doc === before).toBe(true);
  expect(screen.getByRole('alert').textContent).toBe(genericNotice);
});

it.each([[500, false], [3, true]] as const)('checks mixed paste repair for colliding colspan %i', async (colspan, fits) => {
  const { editor } = await mountEditor('comment');
  const before = editor.state.doc;
  const reachedRepair = fits ? undefined : watchRepairEntry(editor);
  fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ html: collisionHtml(colspan) }) });
  if (fits) {
    expect(editor.state.doc.firstChild?.textContent).toBe('heading');
    const inserted = editor.state.doc.child(1);
    expect(inserted.textContent).toBe('abc');
    expect(inserted.childCount).toBe(2);
    expect(screen.queryByRole('alert')).toBeNull();
  } else {
    expect(reachedRepair).not.toHaveBeenCalled();
    expect(editor.state.doc === before).toBe(true);
    expect(screen.getByRole('alert').textContent).toBe(genericNotice);
  }
});

it.each(['mixed paste', 'HTML drop'] as const)('refuses a 5,001-row table in %s before building a TableMap', async entry => {
  const { editor } = await mountEditor('comment');
  const before = editor.state.doc;
  const map = vi.spyOn(TableMap, 'get');
  const reachedRepair = watchRepairEntry(editor);
  const html = '<p>heading</p>' + sparseRowsHtml(5_001);
  try {
    if (entry === 'mixed paste') {
      fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ html }) });
    } else {
      const position = vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: 1, inside: 0 });
      try {
        fireEvent.drop(editor.view.dom, { dataTransfer: clipboard({ html }) });
      } finally {
        position.mockRestore();
      }
    }
    expect(reachedRepair).not.toHaveBeenCalled();
    expect(map).not.toHaveBeenCalled();
    expect(editor.state.doc === before).toBe(true);
    expect(screen.getByRole('alert').textContent).toBe(genericNotice);
  } finally {
    map.mockRestore();
  }
});

it('refuses a table paste that would grow the cursor target to 5,001 rows before reading state.tr', async () => {
  const { editor } = await mountEditor('comment');
  const target = table(10, 1);
  const doc = schema.topNodeType.create(null, target);
  const state = EditorState.create({ doc, selection: TextSelection.create(doc, 4 + target.firstChild!.nodeSize) });
  const tr = vi.spyOn(state, 'tr', 'get').mockImplementation(() => { throw new Error('table growth reached state.tr'); });
  const dispatch = vi.fn();
  const view = { state, dispatch } as unknown as Parameters<typeof pasteTableCells>[0];
  pasteIntoTable(editor, view, parsedHtml(sparseRowsHtml(5_000)));
  expect(tr).not.toHaveBeenCalled();
  expect(dispatch).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toContain('5,000행');
});

it.each([[1000, false], [30, true]] as const)('checks a %i×1 paste into a transposed CellSelection', async (length, fits) => {
  const { editor } = await mountEditor('comment');
  const target = table(1, length, 'old');
  const doc = schema.topNodeType.create(null, target);
  const row = target.firstChild!;
  let state = EditorState.create({ doc, selection: CellSelection.create(doc, 2, 2 + row.content.size - row.lastChild!.nodeSize) });
  const tr = fits ? undefined : vi.spyOn(state, 'tr', 'get').mockImplementation(() => { throw new Error('paste reached state.tr'); });
  const dispatch = vi.fn((tr: Transaction) => { state = state.apply(tr); });
  const view = { state, dispatch } as unknown as Parameters<typeof pasteTableCells>[0];
  const source = table(length, 1, 'rest');
  const first = table(1, 1, 'first').firstChild!;
  pasteIntoTable(editor, view, closedSlice(source.copy(source.content.replaceChild(0, first))));
  if (fits) {
    expect(dispatch).toHaveBeenCalledOnce();
    expect(state.doc.firstChild?.firstChild?.children.map(cell => cell.textContent)).toEqual(Array<string>(30).fill('first'));
  } else {
    expect(tr).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
    expect(state.doc === doc).toBe(true);
    expect(screen.getByRole('alert').textContent).toContain('1,000행');
  }
});

it('refuses an over-budget mixed slice from view.pasteHTML before repair', async () => {
  const { editor } = await mountEditor('comment');
  const before = editor.state.doc;
  const reachedRepair = watchRepairEntry(editor);
  act(() => { editor.view.pasteHTML('<p>heading</p>' + sparseRowsHtml(5_001), new Event('paste') as ClipboardEvent); });
  expect(reachedRepair).not.toHaveBeenCalled();
  expect(editor.state.doc === before).toBe(true);
  expect(screen.getByRole('alert').textContent).toBe(genericNotice);
});

it.each([
  ['mixed paste', true],
  ['HTML drop without files', false],
] as const)('blocks ragged %s before repair and inserts its 30×8 twin', async (_entry, paste) => {
  for (const over of [false, true]) {
    const { editor, container, unmount } = await mountEditor('comment');
    const before = editor.state.doc;
    const reachedRepair = over ? watchRepairEntry(editor) : undefined;
    const markup = (paste ? '<p>heading</p>' : '') + tableHtml(8, 29, 8);
    if (over) {
      const width = paste ? 999 : 1000;
      const rows = [Array<string>(width).fill('x'), ...Array<readonly string[]>(width).fill(['x'])];
      const table = editor.schema.nodeFromJSON(tableDocFromRows(rows));
      const nodes = paste ? [editor.schema.nodes.paragraph!.create(null, editor.schema.text('heading')), table] : [table];
      // Supply the large parsed slice while exercising the actual paste and file-free HTML drop handlers.
      editor.view.setProps({ transformPasted: () => new Slice(Fragment.fromArray(nodes), 0, 0) });
    }
    if (paste) {
      fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ html: markup }) });
    } else {
      const position = vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: 1, inside: 0 });
      try {
        fireEvent.drop(editor.view.dom, { dataTransfer: clipboard({ html: markup }) });
      } finally {
        position.mockRestore();
      }
    }
    if (over) {
      expect(reachedRepair).not.toHaveBeenCalled();
      expect(editor.state.doc === before).toBe(true);
      expect(container.querySelector('[role="alert"]')?.textContent).toContain('내용이 너무 깁니다.');
    } else {
      expect(tablesOf(editor.getJSON())[0]?.content).toHaveLength(30);
      expect(tablesOf(editor.getJSON())[0]?.content?.[0]?.content).toHaveLength(8);
      if (paste) expect(editor.state.doc.firstChild?.textContent).toBe('heading');
    }
    unmount();
  }
});

it.each(['paste', 'Delete'] as const)('blocks cross-table %s before repair and allows the 2×3 join', async operation => {
  for (const over of [false, true]) {
    const leftRows = [Array<string>(over ? 1250 : 3).fill('')];
    leftRows[0]![leftRows[0]!.length - 1] = 'left';
    const rightRows = Array.from({ length: over ? 805 : 2 }, (_, index) => [index === 0 ? 'right' : '']);
    const { editor, unmount } = await mountEditor('comment', {
      type: 'doc', content: [tableDocFromRows(leftRows), tableDocFromRows(rightRows)],
    });
    const doc = editor.state.doc;
    const left = doc.firstChild!;
    const lastCell = left.firstChild!.lastChild!;
    const anchor = left.nodeSize - 2 - lastCell.nodeSize + 3;
    const head = left.nodeSize + 5;
    act(() => { editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(doc, anchor, head))); });
    const before = editor.state.doc;
    expect(editor.state.selection.$from.parent.textContent).toBe('left');
    expect(editor.state.selection.$to.parent.textContent).toBe('right');
    const reachedRepair = over ? watchRepairEntry(editor) : undefined;
    if (operation === 'paste') {
      fireEvent.paste(editor.view.dom, { clipboardData: clipboard({ plain: 'x' }) });
    } else {
      act(() => { editor.commands.deleteSelection(); });
    }
    if (over) {
      expect(reachedRepair).not.toHaveBeenCalled();
      expect(editor.state.doc === before).toBe(true);
      expect(screen.getByRole('alert').textContent).toContain('내용이 너무 깁니다.');
    } else {
      expect(tablesOf(editor.getJSON())).toHaveLength(1);
      expect(TableMap.get(editor.state.doc.firstChild!)).toMatchObject({ width: 3, height: 2, problems: null });
      expect(editor.state.doc.textContent).toContain(operation === 'paste' ? 'lxight' : 'light');
    }
    unmount();
  }
});

it('refuses a 999×1 column at the last cell of a 1×999 table before reading state.tr', async () => {
  const { editor } = await mountEditor('comment');
  const target = table(1, 999);
  const doc = schema.topNodeType.create(null, target);
  const row = target.firstChild!;
  const pos = 4 + row.content.size - row.lastChild!.nodeSize;
  const state = EditorState.create({ doc, selection: TextSelection.create(doc, pos) });
  // Catch a delegated paste at the transaction getter before the table handler can grow it.
  const tr = vi.spyOn(state, 'tr', 'get').mockImplementation(() => {
    throw new Error('the column paste reached the table builder');
  });
  const dispatch = vi.fn();
  const view = { state, dispatch } as unknown as Parameters<typeof pasteTableCells>[0];
  pasteIntoTable(editor, view, parsedHtml(tableHtml(1, 998, 1)));
  expect(tr).not.toHaveBeenCalled();
  expect(dispatch.mock.calls).toHaveLength(0);
  expect(state.doc === doc).toBe(true);
  expect(screen.getByRole('alert').textContent).toContain('999행');
});

it.each([true, false])('bounds CellSelection repeat after clipping (nested table survives = %s)', async survives => {
  const { editor } = await mountEditor('comment');
  const target = table(1000, 1);
  const doc = schema.topNodeType.create(null, target);
  const last = target.nodeSize - target.lastChild!.nodeSize;
  let state = EditorState.create({ doc, selection: CellSelection.create(doc, 2, last) });
  const nested = '<td>' + tableHtml(25, 39, 25) + '</td>';
  const plain = '<td>plain</td>';
  const html = '<table><tr>' + (survives ? nested + plain : plain + nested) + '</tr></table>';
  const dispatch = vi.fn((tr: Transaction) => { state = state.apply(tr); });
  const view = { state, dispatch } as unknown as Parameters<typeof pasteTableCells>[0];
  pasteIntoTable(editor, view, parsedHtml(html));
  if (survives) {
    expect(dispatch.mock.calls).toHaveLength(0);
    expect(state.doc === doc).toBe(true);
    expect(screen.getByRole('alert').textContent).toContain('1행');
  } else {
    expect(dispatch).toHaveBeenCalledOnce();
    expect(state.doc.firstChild?.childCount).toBe(1000);
    expect(state.doc.firstChild?.lastChild?.textContent).toBe('plain');
    expect(state.doc.firstChild?.lastChild?.firstChild?.firstChild?.type.name).toBe('paragraph');
  }
});

it.each(['TSV', 'HTML'] as const)('refuses a 1,000×1,001 %s range and inserts its 30×8 twin', format => {
  function plan(state: EditorState, over: boolean) {
    const width = over ? 1001 : 8;
    const height = over ? 1000 : 30;
    if (format === 'TSV') {
      const row = Array<string>(width).fill('x').join('\t');
      return planPaste(state, Slice.empty, [row, ...Array<string>(height - 1).fill(over ? 'x' : row)].join('\n'), 'comment');
    }
    const rows = [Array<string>(width).fill('x'), ...Array<readonly string[]>(height - 1).fill(Array<string>(over ? 1 : width).fill('x'))];
    return planPaste(state, closedSlice(schema.nodeFromJSON(tableDocFromRows(rows))), '', 'comment');
  }

  const state = EditorState.create({ schema });
  const tr = vi.spyOn(state, 'tr', 'get').mockImplementation(() => { throw new Error('unexpected transaction'); });
  const pad = vi.spyOn(spreadsheet, 'padRows');
  try {
    expect(plan(state, true)).toMatchObject({ kind: 'refuse', paste: { rowCount: 1000 } });
    expect(tr).not.toHaveBeenCalled();
    expect(pad).not.toHaveBeenCalled();
  } finally {
    tr.mockRestore();
    pad.mockRestore();
  }
  const fittingTr = vi.spyOn(state, 'tr', 'get');
  const fitting = plan(state, false);
  expect(fitting.kind).toBe('insert');
  if (fitting.kind !== 'insert') return;
  expect(fittingTr).toHaveBeenCalledOnce();
  expect(TableMap.get(fitting.tr.doc.firstChild!)).toMatchObject({ width: 8, height: 30, problems: null });
});

it.each([[500, true], [501, false]] as const)('enforces the aggregate transaction budget for two changed 100×%i tables', (width, fits) => {
  const onRefused = vi.fn();
  const table = `<table><tr><td rowspan="100" colspan="${width}">x</td></tr>${'<tr></tr>'.repeat(99)}</table>`;
  const slice = parsedHtml(table.repeat(2));
  const state = EditorState.create({ schema, plugins: [tableBudgetGuard(onRefused)] });
  const next = state.apply(state.tr.replaceWith(0, state.doc.content.size, slice.content));
  if (fits) expect(next.doc.childCount).toBe(2);
  else expect(next.doc === state.doc).toBe(true);
  expect(onRefused).toHaveBeenCalledTimes(fits ? 0 : 1);
});

it('measures only the edited 50×50 table once per keystroke across 2,000 transactions', async () => {
  const { editor } = await mountEditor('comment');
  const edited = table(50, 50);
  const untouched = table(2, 3);
  const doc = schema.topNodeType.create(null, [edited, untouched]);
  const start = 4;
  let state = EditorState.create({
    doc, plugins: editor.state.plugins.filter(plugin => plugin.spec.filterTransaction),
    selection: TextSelection.create(doc, start),
  });
  const shape = vi.spyOn(spreadsheet, 'spannedTableShape');
  try {
    for (let index = 0; index < 2000; index++) {
      const tr = state.tr.insertText('x', start);
      state = state.apply(tr);
    }
    expect(state.doc.firstChild?.textContent).toHaveLength(2000);
    expect(state.doc.child(1)).toBe(untouched);
    expect(shape).toHaveBeenCalledTimes(2000);
    expect(shape.mock.calls.every(([rows]) => rows.length === 50 && rows[0]?.length === 50)).toBe(true);
  } finally {
    shape.mockRestore();
  }
});
