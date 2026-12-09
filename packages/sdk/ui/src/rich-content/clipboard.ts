// Spreadsheet in and out of the rich editor (WP-5b-1). Paste: an HTML table pastes as the default does (prosemirror-tables pads
// ragged rows); a tab-separated text becomes a table of the same shape; Ctrl/Cmd+Shift+V pastes plain text; a table too large for
// the document limits is offered as a file instead. Copy: a selection that is only table cells puts TSV in `text/plain`.
import { Extension, type Editor } from '@tiptap/core';
import type { Slice } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { TableCopyLabels } from './node-labels';
import { planPaste, type LargePaste } from './paste-plan';
import type { RichEditorSurface } from './RichEditor';
import { sliceRows } from './table-rows';
import { rowsFromSpannedCells, rowsToTsv } from './tsv';

export type { LargePaste } from './paste-plan';

/** `text/plain` of a copy: TSV for a slice that is only table cells, else '' so the next serializer (Tiptap's default) answers. */
export function tsvOfSlice(slice: Slice, labels?: TableCopyLabels): string {
  const rows = sliceRows(slice.content, labels);
  return rows ? rowsToTsv(rowsFromSpannedCells(rows)) : '';
}

export interface SpreadsheetClipboardOptions extends TableCopyLabels {
  surface: RichEditorSurface;
  onLargePaste?: (paste: LargePaste) => void;
}

export const SpreadsheetClipboard = Extension.create<SpreadsheetClipboardOptions>({
  name: 'spreadsheetClipboard',
  // Clipboard (1000) precedes FileHandler (100) so a spreadsheet's companion image cannot start an upload.
  // It also precedes Tiptap's default text serializer.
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
        handlePaste: (view, event, slice) => {
          const escaped = plainPaste;
          plainPaste = false;
          if (escaped) return false;

          const plan = planPaste(view.state, slice, event.clipboardData?.getData('text/plain') ?? '', surface);
          switch (plan.kind) {
            case 'default': return false;
            case 'insert': view.dispatch(plan.tr); return true;
            case 'refuse': onLargePaste()?.(plan.paste); return true;
          }
        },
        clipboardTextSerializer: slice => tsvOfSlice(slice, this.options),
      },
    })];
  },
});

export function spreadsheetCopyLabels(editor: Editor): TableCopyLabels | undefined {
  return editor.extensionManager.extensions.find(extension => extension.name === SpreadsheetClipboard.name)?.options;
}
