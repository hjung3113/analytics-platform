// Spreadsheet text for the rich editor and reader: parse and write TSV the way Excel does, and turn rows into a table node.
// No React and no editor here, so the paste handler, the editor copy and the reader copy share one rule.
import type { JSONContent } from '@tiptap/core';

const isRowEnd = (text: string, at: number): boolean => text[at] === '\n' || (text[at] === '\r' && text[at + 1] === '\n');
const endsCell = (text: string, at: number): boolean => at >= text.length || text[at] === '\t' || isRowEnd(text, at);

/** A cell wrapped in quotes may hold tabs and newlines and writes a quote as two. Anything else after the closing quote means it was never a quoted cell. */
function readQuoted(text: string, start: number): { value: string; end: number } | null {
  let value = '';
  let at = start + 1;
  for (;;) {
    const close = text.indexOf('"', at);
    if (close === -1) return null;
    value += text.slice(at, close);
    if (text[close + 1] === '"') { value += '"'; at = close + 2; continue; }
    return endsCell(text, close + 1) ? { value, end: close + 1 } : null;
  }
}

/** Tab-separated cells, `\n` or `\r\n` rows. The newline Excel ends a copy with does not start another row. */
export function parseTsv(text: string): string[][] {
  if (text === '') return [];
  const rows: string[][] = [];
  let row: string[] = [];
  let at = 0;
  for (;;) {
    const quoted = text[at] === '"' ? readQuoted(text, at) : null;
    let cell: string;
    if (quoted) { cell = quoted.value; at = quoted.end; } else {
      let end = at;
      while (!endsCell(text, end)) end += 1;
      cell = text.slice(at, end);
      at = end;
    }
    row.push(cell);
    if (at >= text.length) { rows.push(row); break; }
    if (text[at] === '\t') { at += 1; continue; }
    at += text[at] === '\r' ? 2 : 1;
    rows.push(row);
    row = [];
    // The newline that ends the text makes no row; an empty row the text spells out (a blank line, or a quoted `""`) stays.
    if (at >= text.length) break;
  }
  return rows;
}

/** Inverse of `parseTsv`: a cell that holds a tab, a newline or a quote is quoted, so every cell reaches Excel in its own cell. */
export function rowsToTsv(rows: readonly (readonly string[])[], { guardFormulas = false } = {}): string {
  return Array.from(tsvLines(rows, { guardFormulas })).join('\n');
}

/** Encode a row at a time so a caller can stop before exceeding its output budget. */
export function* tsvLines(rows: Iterable<readonly string[]>, { guardFormulas = false } = {}): IterableIterator<string> {
  const cell = (value: string) => {
    const text = guardFormulas ? guardFormula(value) : value;
    return /[\t\r\n"]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  let previous: readonly string[] | undefined;
  for (const row of rows) {
    if (previous) yield previous.map(cell).join('\t');
    previous = row;
  }
  // A last row that is one empty cell would end in a bare newline, which reads back as no row: spell it out.
  if (previous) yield previous.length === 1 && previous[0] === '' ? '""' : previous.map(cell).join('\t');
}

/** The leading characters guarded by the SDK's spreadsheet exports. */
// Policy twin in @ap/components: table/tableExport.ts.
export const guardFormula = (value: string): string => /^[=+@\t\r-]/.test(value) ? `'${value}` : value;

/** Ragged rows get empty cells up to the widest row. */
export function padRows(rows: readonly (readonly string[])[]): string[][] {
  const width = rows.reduce((widest, row) => Math.max(widest, row.length), 0);
  return rows.map(row => Array.from({ length: width }, (_, index) => row[index] ?? ''));
}

/** The rows of text that is a table: only when a tab separates cells; one line without a tab, or several lines without one, stay text (null). */
export function tsvRows(text: string): string[][] | null {
  if (!text.includes('\t')) return null;
  const rows = parseTsv(text);
  return rows.some(row => row.length > 1) ? rows : null;
}

export function looksLikeTable(text: string): boolean {
  return tsvRows(text) !== null;
}

/** The one rule for a cell's text, shared by the editor and the reader: its text blocks in order, an empty block as an empty line, nothing trimmed. */
export function cellTextOfBlocks(blocks: readonly string[]): string {
  return blocks.join('\n');
}

/** A `table` node: no header row (nothing is guessed about headers), an empty cell is an empty paragraph, a cell's lines are paragraphs. */
export function tableDocFromRows(rows: readonly (readonly string[])[]): JSONContent {
  const paragraph = (line: string): JSONContent => line === '' ? { type: 'paragraph' } : { type: 'paragraph', content: [{ type: 'text', text: line }] };
  return {
    type: 'table',
    content: rows.map(row => ({
      type: 'tableRow',
      content: row.map(cell => ({ type: 'tableCell', content: cell.split(/\r\n|\r|\n/).map(paragraph) })),
    })),
  };
}

interface CellSpan { colspan: number; rowspan: number }
export interface SpannedCell extends CellSpan { text: string }

const shapeSpan = (value: number): number => Number.isSafeInteger(value) && value >= 1 ? value : 0;

/** Takes the same positive integer spans as TableMap. Overlapping spans only reduce coverage, so `missing` is a floor of the padding; the engine's repair cost of overlaps comes from TableMap's own problems (table-budget-guard). */
export function spannedTableShape<Cell>(rows: readonly (readonly Cell[])[], spanOf: (cell: Cell) => CellSpan) {
  let widest = 0;
  let cells = 0;
  let covered = 0;
  let beyondLastRow = 0;
  let gridWidth = 0;
  let activeWidth = 0;
  let spanHeight = rows.length;
  let valid = true;
  const endingWidths: number[] = [];
  rows.forEach((row, index) => {
    activeWidth -= endingWidths[index] ?? 0;
    let width = 0;
    let startingWidth = 0;
    for (const raw of row) {
      const cell = spanOf(raw);
      const colspan = shapeSpan(cell.colspan);
      const rowSpan = shapeSpan(cell.rowspan);
      if (colspan === 0 || rowSpan === 0) valid = false;
      const rowspan = Math.min(rowSpan, rows.length - index);
      spanHeight = Math.max(spanHeight, index + rowSpan);
      width += colspan;
      covered += colspan * rowspan;
      beyondLastRow += colspan * (rowSpan - rowspan);
      if (rowspan > 1) {
        const end = index + rowspan;
        endingWidths[end] = (endingWidths[end] ?? 0) + colspan;
        startingWidth += colspan;
      }
    }
    cells += row.length;
    widest = Math.max(widest, width);
    gridWidth = Math.max(gridWidth, activeWidth + width);
    activeWidth += startingWidth;
  });
  const height = rows.length;
  const missingFloor = Math.max(0, height * widest - covered);
  return {
    width: gridWidth,
    height,
    spanHeight,
    missing: Math.max(0, height * gridWidth - covered),
    spanMissing: Math.max(0, spanHeight * gridWidth - covered - beyondLastRow),
    minNodes: 1 + height + 2 * (cells + missingFloor),
    valid,
  };
}

export function tableShapeFloor(rows: readonly (readonly CellSpan[])[]): { minNodes: number; area: number } {
  const { width, height, minNodes } = spannedTableShape(rows, cell => cell);
  return { minNodes, area: height * width };
}

const span = (value: number): number => Math.min(1000, Math.max(1, Math.trunc(value) || 1));

export interface PlacedCell<T> { cell: T; row: number; col: number; colspan: number; rowspan: number }

/** Where each cell of the rows sits on the table grid: a cell takes the next free slot of its row, and its spans cover the slots under and beside it. */
export function placeCells<T extends { colspan: number; rowspan: number }>(rows: readonly (readonly T[])[]): PlacedCell<T>[] {
  const taken: boolean[][] = rows.map(() => []);
  const placed: PlacedCell<T>[] = [];
  rows.forEach((cells, row) => {
    let col = 0;
    for (const cell of cells) {
      while (taken[row]?.[col]) col += 1;
      const colspan = span(cell.colspan);
      const rowspan = Math.min(span(cell.rowspan), rows.length - row);
      for (let down = 0; down < rowspan; down++) {
        const covered = taken[row + down];
        if (covered) for (let across = 0; across < colspan; across++) covered[col + across] = true;
      }
      placed.push({ cell, row, col, colspan, rowspan });
      col += colspan;
    }
  });
  return placed;
}

/** Inclusive grid rectangle. */
export interface GridRect { top: number; left: number; bottom: number; right: number }

/** The smallest rectangle that holds every placed cell with all of its spans. */
export function boundingRect<T>(placed: readonly PlacedCell<T>[]): GridRect {
  return placed.reduce<GridRect>((rect, { row, col, colspan, rowspan }) => ({
    top: Math.min(rect.top, row), left: Math.min(rect.left, col),
    bottom: Math.max(rect.bottom, row + rowspan - 1), right: Math.max(rect.right, col + colspan - 1),
  }), { top: Infinity, left: Infinity, bottom: -Infinity, right: -Infinity });
}

/** The text grid of a rectangle: a cell's text sits in its first slot, every other slot (a merged cell's rest, a cell not placed) is empty. */
export function textGrid<T>(placed: readonly PlacedCell<T>[], rect: GridRect, text: (cell: T) => string): string[][] {
  return Array.from(textGridRows(placed, rect, text));
}

/** Stream the grid from cells in row order, as returned by placeCells. */
export function* textGridRows<T>(placed: readonly PlacedCell<T>[], rect: GridRect, text: (cell: T) => string): IterableIterator<string[]> {
  if (placed.length === 0) return;
  let next = 0;
  for (let row = rect.top; row <= rect.bottom; row++) {
    const line = Array.from({ length: rect.right - rect.left + 1 }, () => '');
    let origin = placed[next];
    while (origin && origin.row <= row) {
      if (origin.row === row && origin.col >= rect.left && origin.col <= rect.right) {
        line[origin.col - rect.left] = text(origin.cell);
      }
      next += 1;
      origin = placed[next];
    }
    yield line;
  }
}

/** Table cells to a rectangular grid: a merged cell keeps its text in its first slot and leaves the slots it covers empty, so the columns stay aligned in Excel. */
export function rowsFromSpannedCells(rows: readonly (readonly SpannedCell[])[]): string[][] {
  const placed = placeCells(rows);
  return textGrid(placed, boundingRect(placed), cell => cell.text);
}
