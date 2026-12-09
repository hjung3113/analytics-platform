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

/** Tab-separated cells, `\n` or `\r\n` rows. One trailing empty row (the newline Excel ends a copy with) is dropped. */
export function parseTsv(text: string): string[][] {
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
  }
  const last = rows[rows.length - 1];
  if (last && last.length === 1 && last[0] === '') rows.pop();
  return rows;
}

/** Inverse of `parseTsv`: a cell that holds a tab, a newline or a quote is quoted, so every cell reaches Excel in its own cell. */
export function rowsToTsv(rows: readonly (readonly string[])[]): string {
  const cell = (value: string) => /[\t\r\n"]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
  return rows.map(row => row.map(cell).join('\t')).join('\n');
}

/** Ragged rows get empty cells up to the widest row. */
export function padRows(rows: readonly (readonly string[])[]): string[][] {
  const width = rows.reduce((widest, row) => Math.max(widest, row.length), 0);
  return rows.map(row => Array.from({ length: width }, (_, index) => row[index] ?? ''));
}

/** Text is a table only when a tab separates cells; one line without a tab, or several lines without one, stay text. */
export function looksLikeTable(text: string): boolean {
  return text.includes('\t') && parseTsv(text).some(row => row.length > 1);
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

export interface SpannedCell { text: string; colspan: number; rowspan: number }

const span = (value: number): number => Math.min(1000, Math.max(1, Math.trunc(value) || 1));

/** Table cells to a rectangular grid: a merged cell keeps its text in its first slot and leaves the slots it covers empty, so the columns stay aligned in Excel. */
export function rowsFromSpannedCells(rows: readonly (readonly SpannedCell[])[]): string[][] {
  const grid: string[][] = rows.map(() => []);
  rows.forEach((cells, rowIndex) => {
    let column = 0;
    for (const cell of cells) {
      while (grid[rowIndex]?.[column] !== undefined) column += 1;
      const colspan = span(cell.colspan);
      const rowspan = Math.min(span(cell.rowspan), rows.length - rowIndex);
      for (let down = 0; down < rowspan; down++) {
        const covered = grid[rowIndex + down];
        if (!covered) continue;
        for (let across = 0; across < colspan; across++) covered[column + across] = down === 0 && across === 0 ? cell.text : '';
      }
      column += colspan;
    }
  });
  return padRows(grid.map(row => Array.from(row, cell => cell ?? '')));
}
