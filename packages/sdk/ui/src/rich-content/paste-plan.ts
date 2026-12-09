import type { Fragment, Node as ProseNode, ResolvedPos, Slice } from '@tiptap/pm/model';
import type { EditorState, Transaction } from '@tiptap/pm/state';
import { CellSelection, findTable, isInTable, selectionCell } from '@tiptap/pm/tables';
import { UI_ALLOWLISTS } from './allowlist-local';
import type { RichEditorSurface, TipTapDoc } from './RichEditor';
import { normalizeClient } from './sanitizeClient';
import { spansOfCell, tableOnlyGroups, tableRowsForRecovery } from './table-rows';
import { padRows, spannedTableShape, tableDocFromRows, tsvLines, tsvRows } from './tsv';

export interface LargePaste { rowCount: number; sourceRowsOnly?: boolean; getText: () => string | null }

type PastePlan =
  | { kind: 'default' }
  | { kind: 'insert'; tr: Transaction }
  | { kind: 'refuse'; paste?: LargePaste };

const defaultPaste = { kind: 'default' } as const;
// With allowlisted spans at most 20×20 and 5,000 nodes, legal cells cover at most
// 1,000,000 slots. Cap the raw grid before ProseMirror can allocate it.
const MAX_TABLE_GRID_AREA = 1_000_000;
// Bound generated HTML recovery text to the attachment service's 25 MiB upload limit.
const MAX_HTML_RECOVERY_BYTES = 25 * 1024 * 1024;

function isCell(node: ProseNode): boolean {
  const role = node.type.spec.tableRole;
  return role === 'cell' || role === 'header_cell';
}

/** The fragment prosemirror-tables' pastedCells will rectangularize before delegating to insertCells. */
function pastedCellContent(slice: Slice): Fragment | undefined {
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
  pastedCells: boolean;
}

/** Walk actual cells, including inline clipboard fragments and tables inside other blocks or cells. */
function sliceGrids(slice: Slice, cellContent: Fragment | undefined): SliceGrid[] {
  const grids: SliceGrid[] = [];
  function visit(content: Fragment, nested: boolean) {
    for (let index = 0; index < content.childCount;) {
      const node = content.child(index);
      const pastedCells = index === 0 && content === cellContent;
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
      grids.push({ rows, nested, pastedCells });
      for (const row of rows) for (const cell of row) visit(cell.content, true);
    }
  }
  visit(slice.content, false);
  return grids;
}

function measureCells(rows: readonly (readonly ProseNode[])[]) {
  // Clipboard context can restore attrs after the HTML parser. Measure the actual values the engine receives.
  return spannedTableShape(rows, cell => ({ colspan: cell.attrs.colspan, rowspan: cell.attrs.rowspan }));
}

function rowWidth(row: ProseNode, start = 0, end = row.childCount): number {
  let width = 0;
  for (let index = start; index < end; index++) width += spansOfCell(row.child(index)).colspan;
  return width;
}

/** Resolve a target column from sparse rowspan starts, without allocating a target grid. */
function receivingColumn($cell: ResolvedPos, width: number): number {
  const table = $cell.node(-1);
  const rowIndex = $cell.index(-1);
  const cellIndex = $cell.index();
  if (rowIndex === 0 || rowWidth($cell.parent) === width) return rowWidth($cell.parent, 0, cellIndex);

  const spans = new Map<number, { end: number; width: number }>();
  for (let row = 0; row <= rowIndex; row++) {
    const node = table.child(row);
    const end = row === rowIndex ? cellIndex : node.childCount;
    let column = 0;
    for (let index = 0; index <= end; index++) {
      let span = spans.get(column);
      while (span && span.end > row) {
        column += span.width;
        span = spans.get(column);
      }
      if (index === end) {
        if (row === rowIndex) return column;
        break;
      }
      const { colspan, rowspan } = spansOfCell(node.child(index));
      if (rowspan > 1) spans.set(column, { end: row + rowspan, width: colspan });
      column += colspan;
    }
  }
  return 0;
}

/** One budget for every paste path, with work on stored cells and row spans before any grid is built. */
function pasteResultArea(state: EditorState, slice: Slice, plainText: string) {
  const inTable = isInTable(state);
  const grids = sliceGrids(slice, inTable ? pastedCellContent(slice) : undefined);
  const tsv = grids.length === 0 ? tsvRows(plainText) : null;
  let otherArea = 0;
  let minNodes = 0;
  let valid = true;
  let sourceWidth = tsv?.reduce((max, row) => Math.max(max, row.length), 0) ?? 0;
  let sourceHeight = tsv?.length ?? 0;
  for (const grid of grids) {
    const shape = measureCells(grid.rows);
    valid &&= shape.valid;
    // The enclosing cell already budgets one child node.
    minNodes += shape.minNodes - Number(grid.nested);
    if (grid.pastedCells) {
      sourceWidth = Math.max(1, shape.width);
      sourceHeight = shape.spanHeight;
    } else {
      otherArea += shape.width * shape.spanHeight;
    }
  }

  const sourceArea = sourceWidth * sourceHeight + otherArea;
  if (tsv) minNodes = 1 + sourceHeight + 2 * sourceArea;
  let resultArea = sourceArea;
  const $cell = inTable ? selectionCell(state) : undefined;
  const table = $cell?.node(-1) ?? findTable(state.selection.$from)?.node;
  if (table) {
    const selection = state.selection;
    // Loaded documents can have ragged rows too. Read stored spans, with no TableMap or padding.
    const target = measureCells(table.children.map(row => row.children));
    const { width, height } = target;
    valid &&= target.valid;
    let resultWidth = width;
    let resultHeight = height;
    if (target.valid && selection instanceof CellSelection) {
      // The handler clips or repeats the source inside the selection and never grows the target.
      if (otherArea > 0) {
        const { $anchorCell, $headCell } = selection;
        const left = receivingColumn($anchorCell, width);
        const right = receivingColumn($headCell, width);
        const top = $anchorCell.index(-1);
        const bottom = $headCell.index(-1);
        const anchor = spansOfCell($anchorCell.parent.child($anchorCell.index()));
        const head = spansOfCell($headCell.parent.child($headCell.index()));
        const columns = Math.max(left + anchor.colspan, right + head.colspan) - Math.min(left, right);
        const rows = Math.max(top + anchor.rowspan, bottom + head.rowspan) - Math.min(top, bottom);
        otherArea *= Math.ceil(columns / Math.max(1, sourceWidth)) * Math.ceil(rows / Math.max(1, sourceHeight));
      }
    } else if (target.valid && $cell && sourceHeight > 0) {
      resultHeight = Math.max(resultHeight, $cell.index(-1) + sourceHeight);
      const row = $cell.parent;
      // All incoming spans could be to the left. Only resolve their positions if the paste could grow the width.
      const leftBound = width - rowWidth(row, $cell.index());
      if (leftBound + sourceWidth > width) resultWidth = Math.max(width, receivingColumn($cell, width) + sourceWidth);
    }
    resultArea = resultWidth * resultHeight + otherArea;

    // Replacing a nested table also changes the enclosing tables seen by fixTables.
    const $target = $cell ?? selection.$from;
    for (let depth = $target.depth; depth > 0; depth--) {
      const ancestor = $target.node(depth);
      if (ancestor === table || ancestor.type.spec.tableRole !== 'table') continue;
      const enclosing = measureCells(ancestor.children.map(row => row.children));
      valid &&= enclosing.valid;
      resultArea += enclosing.width * enclosing.height;
    }
  }
  return { overArea: !valid || Math.max(sourceArea, resultArea) > MAX_TABLE_GRID_AREA, minNodes, tsv };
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
  const preserveDefault = plainPaste || $from.parent.type.spec.code || isInTable(state) || findTable($from);
  const groups = tableOnlyGroups(slice.content, isBlankPasteParagraph);
  const tableGroups = groups?.some(group => group.some(row => row.childCount > 0)) ? groups : undefined;
  const { overArea, minNodes, tsv } = pasteResultArea(state, slice, preserveDefault || groups?.length ? '' : plainText);
  let paste: LargePaste | undefined;
  if (tableGroups) {
    if (!plainPaste && !$from.parent.type.spec.code) {
      paste = {
        rowCount: tableGroups.reduce((count, group) => count + group.length, 0),
        sourceRowsOnly: overArea,
        getText: () => htmlRecoveryText(tableGroups, { sourceRowsOnly: overArea }),
      };
    }
  } else if (tsv) {
    paste = { rowCount: tsv.length, getText: () => plainText };
  }

  const refuse = { kind: 'refuse', paste } as const;
  if (overArea) return refuse;
  if (preserveDefault || (!tableGroups && !tsv)) return defaultPaste;
  if (minNodes > UI_ALLOWLISTS[surface].maxNodes) return refuse;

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
    if (normalizeClient(state.apply(tr).doc.toJSON() as TipTapDoc, surface).overLimit) return refuse;
    return { kind: 'insert', tr };
  } catch {
    // A slice the spreadsheet path cannot fit is left to the remaining paste handlers.
    return defaultPaste;
  }
}
