import { describe, expect, it } from 'vitest';
import { looksLikeTable, padRows, parseTsv, rowsToTsv, rowsFromSpannedCells, tableDocFromRows, tableShapeFloor } from '../tsv';

describe('parseTsv', () => {
  it('splits tab cells and \\n or \\r\\n rows and drops one trailing empty row', () => {
    expect(parseTsv('a\tb\nc\td')).toEqual([['a', 'b'], ['c', 'd']]);
    expect(parseTsv('a\tb\r\nc\td\r\n')).toEqual([['a', 'b'], ['c', 'd']]);
    expect(parseTsv('a\tb\n\n')).toEqual([['a', 'b'], ['']]);
    expect(parseTsv('')).toEqual([]);
  });

  it('keeps empty cells', () => {
    expect(parseTsv('\ta\t\n\t\tb')).toEqual([['', 'a', ''], ['', '', 'b']]);
  });

  it('reads an Excel quoted cell that holds a tab, a newline and a doubled quote', () => {
    expect(parseTsv('"a\tb"\t"c\nd"\t"say ""hi"""\nx\ty\tz')).toEqual([['a\tb', 'c\nd', 'say "hi"'], ['x', 'y', 'z']]);
  });

  it('treats a quote that is not a whole quoted cell as text', () => {
    expect(parseTsv('"open\tb')).toEqual([['"open', 'b']]);
    expect(parseTsv('"a"b\tc')).toEqual([['"a"b', 'c']]);
    expect(parseTsv('5" pipe\tc')).toEqual([['5" pipe', 'c']]);
  });
});

describe('blank lines and the end of the text (C7)', () => {
  it('drops only the empty row a final newline makes, not a quoted empty row', () => {
    expect(parseTsv('a\tb\n')).toEqual([['a', 'b']]);
    expect(parseTsv('a\tb\n""')).toEqual([['a', 'b'], ['']]);
    expect(parseTsv('a\tb\n\n')).toEqual([['a', 'b'], ['']]);
    expect(parseTsv('')).toEqual([]);
  });

  it('round-trips a last row that is one empty cell, and leading, trailing and consecutive blank lines in a cell', () => {
    const rows = [['\nA\n', 'B'], ['A\n\nB', 'C'], ['\n\n', 'D'], ['']];
    expect(parseTsv(rowsToTsv(rows))).toEqual(rows);
  });
});

describe('rowsToTsv', () => {
  it('joins cells with tabs and rows with newlines', () => {
    expect(rowsToTsv([['a', 'b'], ['c', '']])).toBe('a\tb\nc\t');
  });

  it('quotes a cell that holds a tab, a newline or a quote', () => {
    expect(rowsToTsv([['a\tb', 'c\nd', 'say "hi"', 'plain']])).toBe('"a\tb"\t"c\nd"\t"say ""hi"""\tplain');
  });

  it('round-trips cells with tab, newline and quote', () => {
    const rows = [['a\tb', 'c\nd', 'say "hi"'], ['"', '"quoted"', 'x\ny'], ['', 'z', '']];
    expect(parseTsv(rowsToTsv(rows))).toEqual(rows);
  });
});

describe('padRows', () => {
  it('pads ragged rows to the widest with empty cells', () => {
    expect(padRows([['a'], ['b', 'c', 'd'], []])).toEqual([['a', '', ''], ['b', 'c', 'd'], ['', '', '']]);
  });
});

describe('looksLikeTable', () => {
  it('needs a tab between cells: a single line without a tab is text', () => {
    expect(looksLikeTable('just one line')).toBe(false);
    expect(looksLikeTable('one\nline two without tabs')).toBe(false);
    expect(looksLikeTable('')).toBe(false);
    expect(looksLikeTable('a\tb')).toBe(true);
    expect(looksLikeTable('a\tb\nc\td')).toBe(true);
  });

  it('does not count a tab inside one quoted cell', () => {
    expect(looksLikeTable('"a\tb"')).toBe(false);
  });
});

describe('tableDocFromRows', () => {
  it('builds a table of tableRow/tableCell/paragraph with no header row', () => {
    expect(tableDocFromRows([['a', ''], ['b\nc', 'd']])).toEqual({
      type: 'table',
      content: [
        { type: 'tableRow', content: [
          { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }] }] },
          { type: 'tableCell', content: [{ type: 'paragraph' }] },
        ] },
        { type: 'tableRow', content: [
          { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'b' }] }, { type: 'paragraph', content: [{ type: 'text', text: 'c' }] }] },
          { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'd' }] }] },
        ] },
      ],
    });
  });

  it('never creates a header cell', () => {
    expect(JSON.stringify(tableDocFromRows([['h1', 'h2'], ['a', 'b']]))).not.toContain('tableHeader');
  });
});

describe('rowsFromSpannedCells', () => {
  it('places a colspan cell once and fills the rest of its width; a rowspan cell leaves its column empty below', () => {
    expect(rowsFromSpannedCells([
      [{ text: 'a', colspan: 2, rowspan: 1 }, { text: 'b', colspan: 1, rowspan: 2 }],
      [{ text: 'c', colspan: 1, rowspan: 1 }, { text: 'd', colspan: 1, rowspan: 1 }],
    ])).toEqual([['a', '', 'b'], ['c', 'd', '']]);
  });
});

it('T7 computes a node floor without clamping spans and accounts for rowspans', () => {
  const unit = { colspan: 1, rowspan: 1 };
  expect(tableShapeFloor([[{ ...unit, colspan: 2000 }], Array(2000).fill(unit)]).minNodes).toBe(4005);
  expect(tableShapeFloor([[unit, { ...unit, rowspan: 2 }], [unit]]).minNodes).toBe(9);
  expect(tableShapeFloor([[unit, unit], [unit]]).minNodes).toBe(11);
  expect(tableShapeFloor([[unit, unit], [unit, unit]]).minNodes).toBe(11);
  expect(tableShapeFloor([[{ colspan: NaN, rowspan: 0 }], [unit]]).minNodes).toBe(9);
  expect(tableShapeFloor([[{ ...unit, colspan: 1e9 }]])).toEqual({ minNodes: 4, area: 1e9 });
});

it('guards all six formula prefixes before TSV quoting when requested', () => {
  const cells = ['=1', '+1', '-1', '@name', '\tplain', '\rplain', 'ok'];
  expect(rowsToTsv([cells], { guardFormulas: true })).toBe("'=1\t'+1\t'-1\t'@name\t\"'\tplain\"\t\"'\rplain\"\tok");
  expect(rowsToTsv([cells])).toBe('=1\t+1\t-1\t@name\t"\tplain"\t"\rplain"\tok');
});
