type ClipboardRows = { kind: 'rows'; rows: string[][] } | { kind: 'oversized' } | { kind: 'mergedCells' } | { kind: 'plain' };

export function clipboardRows(clipboard: Pick<DataTransfer, 'getData'>, maxRows: number): ClipboardRows {
  const html = clipboard.getData('text/html');
  if (html) {
    // The contents of a template are inert. Read text only and never mount any clipboard elements.
    const template = document.createElement('template');
    template.innerHTML = html;
    const table = template.content.querySelector('table');
    if (table) {
      if (table.querySelector('td[rowspan], td[colspan], th[rowspan], th[colspan]')) return { kind: 'mergedCells' };
      if (table.rows.length > maxRows) return { kind: 'oversized' };
      for (const br of table.querySelectorAll('br')) br.replaceWith(' ');
      return { kind: 'rows', rows: Array.from(table.rows, row => Array.from(row.cells, cell => cell.textContent ?? '')) };
    }
  }
  const plain = clipboard.getData('text/plain').replace(/\r\n?/g, '\n').replace(/\n$/, '');
  if (!/[\t\n]/.test(plain)) return { kind: 'plain' };
  // Spreadsheet clipboard text quotes fields containing tabs, line breaks or quotes.
  const fields = /(?:"((?:[^"]|"")*)"(?=[\t\n]|$)|([^\t\n]*))([\t\n]|$)/gy;
  const rows: string[][] = [];
  let row: string[] = [];
  for (const [, quoted, raw, separator] of plain.matchAll(fields)) {
    row.push(quoted === undefined ? raw ?? '' : quoted.replaceAll('""', '"'));
    if (separator === '\t') continue;
    if (rows.length === maxRows) return { kind: 'oversized' };
    rows.push(row);
    if (separator === '') break;
    row = [];
  }
  return { kind: 'rows', rows };
}
