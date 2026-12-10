// Spreadsheet in and out of the rich editor (WP-5b-1). Paste: an HTML table pastes as the default does (prosemirror-tables pads
// ragged rows); a tab-separated text becomes a table of the same shape; Ctrl/Cmd+Shift+V pastes plain text; a table too large for
// the document limits is offered as a file instead. Copy: a selection that is only table cells puts TSV in `text/plain`.
import { Extension, type Editor } from '@tiptap/core';
import type { Slice } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { UI_ALLOWLISTS } from './allowlist-local';
import type { TableCopyLabels } from './node-labels';
import { planPaste, type LargePaste } from './paste-plan';
import type { RichEditorSurface } from './RichEditor';
import { tableBudgetGuard } from './table-budget-guard';
import { sliceRows } from './table-rows';
import { rowsFromSpannedCells, rowsToTsv } from './tsv';

export type { LargePaste } from './paste-plan';

// Browser parsing took 18 s for 50,000 cells (0.36 ms/cell, about 2,700 cells/s).
// Use 2,500 because each cell needs at least two nodes out of the 5,000-node document limit.
const MAX_HTML_CELLS = 2_500;

/** `text/plain` of a copy: TSV for a slice that is only table cells, else '' so the next serializer (Tiptap's default) answers. */
export function tsvOfSlice(slice: Slice, labels?: TableCopyLabels): string {
  const rows = sliceRows(slice.content, labels);
  return rows ? rowsToTsv(rowsFromSpannedCells(rows)) : '';
}

export interface SpreadsheetClipboardOptions extends TableCopyLabels {
  surface: RichEditorSurface;
  onPasteRefused?: ((paste: LargePaste | undefined) => void) | undefined;
}

export const SpreadsheetClipboard = Extension.create<SpreadsheetClipboardOptions>({
  name: 'spreadsheetClipboard',
  // Clipboard (1000) precedes FileHandler (100) so a spreadsheet's companion image cannot start an upload.
  // It also precedes Tiptap's default text serializer.
  priority: 1000,
  addOptions() { return { surface: 'comment' }; },
  addProseMirrorPlugins() {
    const { surface } = this.options;
    // The plain-paste escape: Ctrl/Cmd+Shift+V fires a keydown with Shift held, then a paste event. (Shift+Insert is an ordinary paste.)
    let plainPaste = false;
    let htmlDiscarded = false;
    return [tableBudgetGuard(() => this.options.onPasteRefused?.(undefined), UI_ALLOWLISTS[surface].maxNodes), new Plugin({
      key: new PluginKey('spreadsheetClipboard'),
      props: {
        handleKeyDown: (_view, event) => { plainPaste = event.shiftKey && event.key !== 'Insert'; return false; },
        handleDOMEvents: {
          paste: () => { htmlDiscarded = false; return false; },
          keyup: (_view, event) => { if (!event.shiftKey) plainPaste = false; return false; },
          blur: () => { plainPaste = false; return false; },
        },
        transformPastedHTML: (html, _view) => {
          htmlDiscarded = false;
          const cellTag = /<t[dh][\s/>]/gi;
          let count = 0;
          while (cellTag.test(html)) {
            if (++count > MAX_HTML_CELLS) {
              htmlDiscarded = true;
              return '';
            }
          }
          return html;
        },
        handlePaste: (view, event, slice) => {
          const plainText = event.clipboardData?.getData('text/plain') ?? '';
          if (htmlDiscarded) {
            htmlDiscarded = false;
            // ProseMirror picks the parser before transforming HTML. Re-enter its text path with the same event.
            if (plainText) return view.pasteText(plainText, event);
            plainPaste = false;
            this.options.onPasteRefused?.(undefined);
            return true;
          }
          const escaped = plainPaste;
          plainPaste = false;
          const plan = planPaste(view.state, slice, plainText, surface, { plainPaste: escaped });
          switch (plan.kind) {
            case 'default': return false;
            case 'insert': view.dispatch(plan.tr); return true;
            case 'refuse': this.options.onPasteRefused?.(plan.paste); return true;
          }
        },
        handleDrop: () => {
          if (!htmlDiscarded) return false;
          htmlDiscarded = false;
          this.options.onPasteRefused?.(undefined);
          return true;
        },
        clipboardTextSerializer: slice => tsvOfSlice(slice, this.options),
      },
    })];
  },
});

export function spreadsheetCopyLabels(editor: Editor): TableCopyLabels | undefined {
  return editor.extensionManager.extensions.find(extension => extension.name === SpreadsheetClipboard.name)?.options;
}
