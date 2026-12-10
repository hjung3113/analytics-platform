import type { Fragment, Node as ProseNode, Slice } from '@tiptap/pm/model';
import type { EditorState, Transaction } from '@tiptap/pm/state';
import { CellSelection, findTable, isInTable, selectionCell, TableMap } from '@tiptap/pm/tables';
import { UI_ALLOWLISTS } from './allowlist-local';
import type { RichEditorSurface, TipTapDoc } from './RichEditor';
import { normalizeClient } from './sanitizeClient';
import { tableOnlyGroups, tableRowsForRecovery } from './table-rows';
import { fitsEngineBudget, fitsGridBudget, gridArea, measureCells } from './table-budget-guard';
import { padRows, tableDocFromRows, tsvLines, tsvRows } from './tsv';

export interface LargePaste { rowCount: number; sourceRowsOnly?: boolean; getText: () => string | null }

type PastePlan =
  | { kind: 'default' }
  | { kind: 'insert'; tr: Transaction }
  | { kind: 'refuse'; paste?: LargePaste | undefined };

const defaultPaste = { kind: 'default' } as const;
// Bound generated HTML recovery text to the attachment service's 25 MiB upload limit.
const MAX_HTML_RECOVERY_BYTES = 25 * 1024 * 1024;

function isCell(node: ProseNode): boolean {
  const role = node.type.spec.tableRole;
  return role === 'cell' || role === 'header_cell';
}

/** The fragment prosemirror-tables' pastedCells will rectangularize before delegating to insertCells. */
function pastedCellContent(slice: Slice): Fragment | undefined {
  if (slice.size === 0) return undefined;
  let { content, openStart, openEnd } = slice;
  for (let child = content.firstChild; child && content.childCount === 1
    && (child.type.spec.tableRole === 'table' || (openStart > 0 && openEnd > 0)); child = content.firstChild) {
    content = child.content;
    openStart--;
    openEnd--;
  }
  const first = content.firstChild;
  return first && (first.type.spec.tableRole === 'row' || isCell(first)) ? content : undefined;
}

interface SliceGrid {
  rows: readonly (readonly ProseNode[])[];
  nested: boolean;
}

/** Walk actual cells, including inline clipboard fragments and tables inside other blocks or cells. */
function sliceGrids(fragment: Fragment): SliceGrid[] {
  const grids: SliceGrid[] = [];
  function visit(content: Fragment, nested: boolean) {
    for (let index = 0; index < content.childCount;) {
      const node = content.child(index);
      let rows: readonly (readonly ProseNode[])[];
      if (node.type.spec.tableRole === 'row') {
        const cells: (readonly ProseNode[])[] = [];
        do {
          cells.push(content.child(index++).children);
          while (index < content.childCount && isBlankPasteParagraph(content.child(index))) index++;
        } while (content.maybeChild(index)?.type.spec.tableRole === 'row');
        rows = cells;
      } else if (isCell(node)) {
        const cells = [node];
        index++;
        while (index < content.childCount && isCell(content.child(index))) cells.push(content.child(index++));
        rows = [cells];
      } else {
        if (!node.isTextblock && !node.isLeaf) visit(node.content, nested);
        index++;
        continue;
      }
      grids.push({ rows, nested });
      for (const row of rows) for (const cell of row) visit(cell.content, true);
    }
  }
  visit(fragment, false);
  return grids;
}

function sliceGridArea(grids: readonly SliceGrid[]): number {
  return grids.reduce((area, grid) => area + gridArea(measureCells(grid.rows)), 0);
}

// ProseMirror counts opening and closing tokens for a row, cell and empty paragraph.
const EMPTY_CELL_SIZE = 4;
const ROW_SIZE = 2;

/** Size and nested grid area of one tile after discarding cells outside the selection. */
function clippedContentCost(
  rows: readonly (readonly ProseNode[])[],
  clipWidth: number,
  clipHeight: number,
) {
  let size = 0;
  let area = 0;
  let carried = 0;
  const endingWidths: number[] = [];
  for (let row = 0; row < clipHeight; row++) {
    carried -= endingWidths[row] ?? 0;
    let width = carried;
    for (const cell of rows[row] ?? []) {
      const colspan = Math.min(cell.attrs.colspan, clipWidth - width);
      if (colspan <= 0) break;
      area += sliceGridArea(sliceGrids(cell.content));
      size += cell.nodeSize;
      width += colspan;
      if (cell.attrs.rowspan > 1) {
        const end = row + cell.attrs.rowspan;
        endingWidths[end] = (endingWidths[end] ?? 0) + colspan;
        carried += colspan;
      }
    }
    size += (clipWidth - width) * EMPTY_CELL_SIZE;
  }
  return { size, area };
}

/** The table paste handler may allocate padding, growth and repeats before it can dispatch. */
function fitsTablePaste(state: EditorState, slice: Slice, { tableOnly, maxRows }: { tableOnly: boolean; maxRows: number }): boolean {
  const { selection } = state;
  const content = pastedCellContent(slice);
  if (!content && !(selection instanceof CellSelection)) {
    // The default replacement can still insert a table-only slice that the cell handler cannot use.
    return !tableOnly || fitsGridBudget(sliceGridArea(sliceGrids(slice.content)));
  }

  const hasRows = content?.firstChild?.type.spec.tableRole === 'row';
  let rows: readonly (readonly ProseNode[])[] = [];
  if (content) rows = hasRows ? content.content.map(row => row.children) : [content.content];
  const shape = measureCells(rows);
  const width = Math.max(1, shape.width);
  const height = content ? shape.spanHeight : 1;
  const pad = shape.spanMissing;
  if (!fitsGridBudget(gridArea({ width, height, valid: shape.valid })) || !fitsEngineBudget({ pad })) return false;

  const $cell = selectionCell(state);
  const map = TableMap.get($cell.node(-1));
  const currentArea = map.width * map.height;
  const start = $cell.start(-1);
  if (selection instanceof CellSelection) {
    const rect = map.rectBetween(selection.$anchorCell.pos - start, selection.$headCell.pos - start);
    const rectWidth = rect.right - rect.left;
    const rectHeight = rect.bottom - rect.top;
    const clipWidth = Math.min(width, rectWidth);
    const clipHeight = Math.min(height, rectHeight);
    const copies = Math.ceil(rectWidth / clipWidth) * Math.ceil(rectHeight / clipHeight);
    if (!content) {
      // The engine fits a slice without cell rows into one cell before repeating it.
      const cellSize = Math.max(EMPTY_CELL_SIZE, slice.content.size);
      return fitsEngineBudget({ pad, repeat: (copies - 1) * cellSize })
        && fitsGridBudget(currentArea + sliceGridArea(sliceGrids(slice.content)));
    }
    // clipCells repeats every source row across the selection width before it cuts the rows to the selection height.
    const refs = Math.ceil(rectWidth / width) * width * height;
    const tile = clippedContentCost(rows, clipWidth, clipHeight);
    const wrapperSize = slice.content.size - content.size + (hasRows ? clipHeight * ROW_SIZE : 0);
    // One retained tile bounds the minimum area, and the transaction guard measures the actual repeats.
    return fitsGridBudget(currentArea + tile.area)
      && fitsEngineBudget({ pad, refs, repeat: (copies - 1) * (wrapperSize + tile.size) });
  }

  const { left, top } = map.findCell($cell.pos - start);
  const targetWidth = Math.max(map.width, left + width);
  const targetHeight = Math.max(map.height, top + height);
  const targetArea = targetWidth * targetHeight;
  const grow = targetArea - currentArea;
  return targetHeight <= maxRows && fitsGridBudget(targetArea) && fitsEngineBudget({ pad, grow })
    && fitsGridBudget(targetArea + sliceGridArea(sliceGrids(slice.content).filter(grid => grid.nested)));
}

function* recoveryRows(groups: readonly ProseNode[][], options: { sourceRowsOnly: boolean }): IterableIterator<string[]> {
  for (const group of groups) yield* tableRowsForRecovery(group, options);
}

function htmlRecoveryText(groups: readonly ProseNode[][], options: { sourceRowsOnly: boolean }): string | null {
  const encoder = new TextEncoder();
  const lines: string[] = [];
  let remaining = MAX_HTML_RECOVERY_BYTES;
  for (const line of tsvLines(recoveryRows(groups, options))) {
    if (lines.length > 0) remaining -= 1; // Row separator.
    if (line.length > remaining) return null;
    remaining -= encoder.encode(line).byteLength;
    if (remaining < 0) return null;
    lines.push(line);
  }
  return lines.join('\n');
}

function isBlankPasteParagraph(node: ProseNode): boolean {
  return node.type.name === 'paragraph' && node.children.every(child => child.isText && child.textContent.trim() === '');
}

export function planPaste(
  state: EditorState,
  slice: Slice,
  plainText: string,
  surface: RichEditorSurface,
  { plainPaste = false } = {},
): PastePlan {
  const { $from } = state.selection;
  const inTable = isInTable(state);
  const preserveDefault = plainPaste || $from.parent.type.spec.code || inTable || findTable($from);
  const groups = tableOnlyGroups(slice.content, isBlankPasteParagraph);
  const tableGroups = groups?.some(group => group.some(row => row.childCount > 0)) ? groups : undefined;
  const grids = !preserveDefault && (tableGroups || plainText.includes('\t')) ? sliceGrids(slice.content) : [];
  const tsv = !preserveDefault && !groups?.length && grids.length === 0 ? tsvRows(plainText) : null;
  const { maxNodes } = UI_ALLOWLISTS[surface];
  let overBudget = inTable && !fitsTablePaste(state, slice, { tableOnly: Boolean(tableGroups), maxRows: maxNodes });
  let minNodes = 0;
  let pad = 0;
  if (tableGroups && !preserveDefault) {
    let area = 0;
    for (const grid of grids) {
      const shape = measureCells(grid.rows);
      area += gridArea(shape);
      pad += shape.missing;
      // The enclosing cell already budgets one child node.
      minNodes += shape.minNodes - Number(grid.nested);
    }
    overBudget ||= !fitsGridBudget(area) || !fitsEngineBudget({ pad });
  } else if (tsv) {
    const width = tsv.reduce((max, row) => Math.max(max, row.length), 0);
    const height = tsv.length;
    const area = width * height;
    const cells = tsv.reduce((total, row) => total + row.length, 0);
    overBudget = !fitsGridBudget(area) || !fitsEngineBudget({ pad: area - cells });
    minNodes = 1 + height + 2 * area;
  }

  let paste: LargePaste | undefined;
  if (tableGroups) {
    if (!plainPaste && !$from.parent.type.spec.code) {
      paste = {
        rowCount: tableGroups.reduce((count, group) => count + group.length, 0),
        sourceRowsOnly: overBudget,
        getText: () => htmlRecoveryText(tableGroups, { sourceRowsOnly: overBudget }),
      };
    }
  } else if (tsv) {
    paste = { rowCount: tsv.length, getText: () => plainText };
  }

  const refuse = { kind: 'refuse', paste } as const;
  if (overBudget) return refuse;
  if (preserveDefault || (!tableGroups && !tsv)) return defaultPaste;
  if (minNodes > maxNodes) return refuse;

  try {
    const inheritMarks = false;
    let tr: Transaction;
    if (tsv) {
      tr = state.tr.replaceSelectionWith(state.schema.nodeFromJSON(tableDocFromRows(padRows(tsv))), inheritMarks);
    } else {
      // Match prosemirror-view doPaste's sliceSingleNode insertion, including open slices.
      const node = slice.openStart === 0 && slice.openEnd === 0 && slice.content.childCount === 1 ? slice.content.firstChild : null;
      tr = node ? state.tr.replaceSelectionWith(node, inheritMarks) : state.tr.replaceSelection(slice);
    }
    tr.scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste');
    // Plugin appendTransaction runs here too, including table repairs and Tiptap paste rules.
    const candidate = state.apply(tr);
    if (candidate === state || normalizeClient(candidate.doc.toJSON() as TipTapDoc, surface).overLimit) return refuse;
    return { kind: 'insert', tr };
  } catch {
    // A slice the spreadsheet path cannot fit is left to the remaining paste handlers.
    return defaultPaste;
  }
}
