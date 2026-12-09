// Spreadsheet in and out of the rich editor (WP-5b-1). Paste: an HTML table pastes as the default does (prosemirror-tables pads
// ragged rows); a tab-separated text becomes a table of the same shape; Ctrl/Cmd+Shift+V pastes plain text; a table too large for
// the document limits is offered as a file instead. Copy: a selection that is only table cells puts TSV in `text/plain`.
import { Extension } from '@tiptap/core';
import { DOMParser as ProseDOMParser, type Fragment, type Node as ProseNode, type Slice } from '@tiptap/pm/model';
import { type EditorState, type Transaction, Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { UI_ALLOWLISTS } from './allowlist-local';
import type { RichEditorSurface, TipTapDoc } from './RichEditor';
import { normalizeClient } from './sanitizeClient';
import { cellTextOfBlocks, padRows, rowsFromSpannedCells, rowsToTsv, tableDocFromRows, tsvRows, type SpannedCell } from './tsv';

export interface LargePaste { rowCount: number; text: string }

/** One cell's text: its text blocks as lines (empty ones too), so a cell with two paragraphs stays one (quoted) cell in the TSV. */
function cellText(cell: ProseNode): string {
  const blocks: string[] = [];
  cell.descendants(node => {
    if (!node.isTextblock) return true;
    blocks.push(node.textBetween(0, node.content.size, '', leaf => leaf.type.name === 'hardBreak' ? '\n' : ''));
    return false;
  });
  return cellTextOfBlocks(blocks);
}

function rowCells(row: ProseNode): SpannedCell[] {
  const cells: SpannedCell[] = [];
  row.forEach(cell => cells.push({ text: cellText(cell), colspan: Number(cell.attrs.colspan ?? 1), rowspan: Number(cell.attrs.rowspan ?? 1) }));
  return cells;
}

/** The TSV rows of one table node, merged cells kept aligned. */
export function tableNodeRows(table: ProseNode): string[][] {
  const rows: SpannedCell[][] = [];
  table.forEach(row => { if (row.type.name === 'tableRow') rows.push(rowCells(row)); });
  return rowsFromSpannedCells(rows);
}

/** Rows of a copied slice when it is nothing but table content (and empty paragraphs) across two or more cells; otherwise null (default text copy). */
function sliceRows(content: Fragment): SpannedCell[][] | null {
  const rows: SpannedCell[][] = [];
  let valid = true;
  content.forEach(node => {
    if (node.type.name === 'tableRow') rows.push(rowCells(node));
    else if (node.type.name === 'table') node.forEach(row => { if (row.type.name === 'tableRow') rows.push(rowCells(row)); else valid = false; });
    else if (node.type.name !== 'paragraph' || node.content.size > 0) valid = false; // an empty paragraph (the one after the table) holds no text
  });
  return valid && rows.reduce((count, row) => count + row.length, 0) >= 2 ? rows : null;
}

/** `text/plain` of a copy: TSV for a slice that is only table cells, else '' so the next serializer (Tiptap's default) answers. */
export function tsvOfSlice(slice: Slice): string {
  const rows = sliceRows(slice.content);
  return rows ? rowsToTsv(rowsFromSpannedCells(rows)) : '';
}

const insideTable = (state: EditorState): boolean => {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) if ($from.node(depth).type.name === 'table') return true;
  return false;
};

/** Whether the document would be over its limits once the transaction and everything plugins append to it (the trailing paragraph) are applied. */
function overLimit(view: EditorView, tr: Transaction, surface: RichEditorSurface): boolean {
  return normalizeClient(view.state.apply(tr).doc.toJSON() as TipTapDoc, surface).overLimit;
}

export interface SpreadsheetClipboardOptions {
  surface: RichEditorSurface;
  onLargePaste?: (paste: LargePaste) => void;
}

export const SpreadsheetClipboard = Extension.create<SpreadsheetClipboardOptions>({
  name: 'spreadsheetClipboard',
  // Ahead of Tiptap's own clipboardTextSerializer: ProseMirror takes the first serializer that returns text.
  priority: 1000,
  addOptions() { return { surface: 'comment' }; },
  addProseMirrorPlugins() {
    const { surface } = this.options;
    const onLargePaste = () => this.options.onLargePaste;
    // The plain-paste escape: Ctrl/Cmd+Shift+V fires a keydown with Shift held, then a paste event. (Shift+Insert is an ordinary paste.)
    let plainPaste = false;
    return [new Plugin({
      key: new PluginKey('spreadsheetClipboard'),
      props: {
        handleKeyDown: (_view, event) => { plainPaste = event.shiftKey && event.key !== 'Insert'; return false; },
        handleDOMEvents: {
          keyup: (_view, event) => { if (!event.shiftKey) plainPaste = false; return false; },
          blur: () => { plainPaste = false; return false; },
        },
        handlePaste: (view, event) => {
          const escaped = plainPaste;
          plainPaste = false;
          if (escaped) return false;
          const data = event.clipboardData;
          // Inside a code block the pasted tabs are code; inside a table cell the table editing paste decides.
          if (!data || view.state.selection.$from.parent.type.spec.code || insideTable(view.state)) return false;
          const html = data.getData('text/html');
          const text = data.getData('text/plain');
          const rows = tsvRows(text);
          const offer = () => { if (rows) onLargePaste()?.({ rowCount: rows.length, text }); return rows !== null; };
          if (/<table[\s>]/i.test(html)) {
            // The default path inserts the HTML table. Dry-run the same insertion; only a result over the limits is taken over.
            try {
              const slice = ProseDOMParser.fromSchema(view.state.schema).parseSlice(new window.DOMParser().parseFromString(html, 'text/html').body, { context: view.state.selection.$from });
              return overLimit(view, view.state.tr.replaceSelection(slice), surface) ? offer() : false;
            } catch { return false; }
          }
          if (!rows) return false;
          // The table alone needs this many nodes however it is placed: refuse before padding rows or building any node.
          const width = rows.reduce((widest, row) => Math.max(widest, row.length), 0);
          if (1 + rows.length + 2 * rows.length * width > UI_ALLOWLISTS[surface].maxNodes) return offer();
          let tr: Transaction;
          try { tr = view.state.tr.replaceSelectionWith(view.state.schema.nodeFromJSON(tableDocFromRows(padRows(rows)))); } catch { return false; }
          if (overLimit(view, tr, surface)) return offer();
          view.dispatch(tr.scrollIntoView());
          return true;
        },
        clipboardTextSerializer: slice => tsvOfSlice(slice),
      },
    })];
  },
});
