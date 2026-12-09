// Copying a table out of the reader (WP-5b-1): TSV for the selected cells, and a «표 복사» button for a whole table.
// The reader's HTML is generated from the document, so the button is portalled into a host row inserted beside each table:
// stored documents and the generated HTML stay as they were.
import { Check, Copy } from 'lucide-react';
import * as React from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../components/Button';
import { copyText } from '../utils/copyText';
import { boundingRect, cellTextOfBlocks, guardFormula, placeCells, rowsToTsv, textGrid, type PlacedCell } from './tsv';

const CELL_CONTAINERS = 'ul, ol, li, blockquote, details, div, table, thead, tbody, tfoot, tr, td, th';
const NON_TEXT_BLOCKS = '[data-rich-outline], [data-rich-table-copy-host], li[data-type="taskItem"] > label, colgroup, hr, input';

function blockText(block: Element): string {
  let text = '';
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) text += node.textContent ?? '';
    else if (node instanceof Element) { if (node.tagName === 'BR') text += '\n'; else node.childNodes.forEach(walk); }
  };
  block.childNodes.forEach(walk);
  return text;
}

/** Visit displayed lines in order, including blank text blocks and bare text under containers. */
function cellLines(cell: Element): Node[] {
  const lines: Node[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.textContent) lines.push(node);
      return;
    }
    if (!(node instanceof Element) || node.matches(NON_TEXT_BLOCKS)) return;
    if (node.matches('[data-type="attachment-ref"]')) {
      const label = node.querySelector('.attachment-id');
      if (label) lines.push(label);
    } else if (node.matches(CELL_CONTAINERS)) {
      node.childNodes.forEach(walk);
    } else {
      lines.push(node);
    }
  };
  cell.childNodes.forEach(walk);
  return lines;
}

function lineText(line: Node): string {
  if (line instanceof HTMLImageElement) return line.alt;
  return line instanceof Element ? blockText(line) : line.textContent ?? '';
}

function cellText(cell: Element): string {
  return cellTextOfBlocks(cellLines(cell).map(lineText));
}

function guardClonedCell(clone: HTMLTableCellElement, text: string): void {
  if (guardFormula(text) === text) return;
  const firstLine = cellLines(clone)[0];
  if (firstLine instanceof HTMLImageElement) firstLine.alt = guardFormula(firstLine.alt);
  else if (firstLine instanceof Element) firstLine.prepend("'");
  else if (firstLine) firstLine.textContent = guardFormula(firstLine.textContent ?? '');
}

interface DomCell { element: HTMLTableCellElement; colspan: number; rowspan: number }

/** Every cell of a rendered table on the table grid, with its spans. */
function placedCells(table: HTMLTableElement): PlacedCell<DomCell>[] {
  return placeCells(Array.from(table.rows, row => Array.from(row.cells, element => ({ element, colspan: element.colSpan, rowspan: element.rowSpan }))));
}

/** The TSV rows of a whole rendered table, merged cells kept aligned. */
export function tableRowsOf(table: HTMLTableElement): string[][] {
  const placed = placedCells(table);
  return textGrid(placed, boundingRect(placed), cell => cellText(cell.element));
}

/**
 * The `copy` handler of the reader root. A selection that reaches two or more cells of one table copies those cells: TSV in
 * `text/plain` (Excel fills one cell each) and a table of them in `text/html`, both laid out on the same grid, so a cell stays in
 * its own column when the selection changes columns between rows. A selection inside one cell, outside tables, or mixing a table
 * with other text keeps the browser's default copy.
 */
export function copyTableSelection(event: React.ClipboardEvent<HTMLElement>): void {
  const selection = window.getSelection();
  if (!event.clipboardData || !selection || selection.isCollapsed || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  const tables = Array.from(event.currentTarget.querySelectorAll('table')).filter(table => range.intersectsNode(table));
  const table = tables[0];
  if (tables.length !== 1 || !table) return;
  if (!(table.contains(range.startContainer) && table.contains(range.endContainer))) {
    // The selection wraps the table: only when nothing but the table (and the controls beside it) is selected.
    const rest = range.cloneContents();
    rest.querySelectorAll('table, [data-rich-table-copy-host]').forEach(node => node.remove());
    if ((rest.textContent ?? '').trim() !== '') return;
  }
  const picked = placedCells(table).filter(({ cell }) => range.intersectsNode(cell.element));
  if (picked.length < 2) return;
  const rect = boundingRect(picked);
  const html = document.createElement('table');
  const texts = new Map(picked.map(({ cell }) => [cell, cellText(cell.element)]));
  const origins = new Map(picked.map(placed => [`${placed.row},${placed.col}`, placed]));
  const covered = new Set(picked.flatMap(({ row, col, colspan, rowspan }) => Array.from({ length: rowspan * colspan }, (_, index) => `${row + Math.floor(index / colspan)},${col + (index % colspan)}`)));
  for (let row = rect.top; row <= rect.bottom; row++) {
    const tr = html.insertRow();
    for (let col = rect.left; col <= rect.right; col++) {
      const origin = origins.get(`${row},${col}`);
      if (origin) {
        const clone = origin.cell.element.cloneNode(true) as HTMLTableCellElement;
        guardClonedCell(clone, texts.get(origin.cell) ?? '');
        tr.append(clone);
      } else if (!covered.has(`${row},${col}`)) tr.append(document.createElement('td'));
    }
  }
  event.clipboardData.setData('text/plain', rowsToTsv(textGrid(picked, rect, cell => texts.get(cell) ?? ''), { guardFormulas: true }));
  event.clipboardData.setData('text/html', html.outerHTML);
  event.preventDefault();
}

function TableCopyButton({ table }: { table: HTMLTableElement }) {
  const [copied, setCopied] = React.useState(false);
  const timer = React.useRef<number | undefined>(undefined);
  // A copy that finishes after the button is gone, or after a newer request, shows nothing and starts no timer.
  const request = React.useRef(0);
  React.useEffect(() => () => { request.current += 1; window.clearTimeout(timer.current); }, []);
  const copy = () => {
    const mine = ++request.current;
    void copyText(rowsToTsv(tableRowsOf(table), { guardFormulas: true })).then(ok => {
      if (!ok || mine !== request.current) return;
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <div data-rich-table-copy-bar="" data-copied={copied || undefined} className="flex items-center gap-1 text-xs text-text-secondary">
      {copied && <span role="status">복사됨</span>}
      <Button type="button" size="icon-xs" variant="secondary" aria-label="표 복사" onClick={copy}>
        {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
      </Button>
    </div>
  );
}

interface TableHost { host: HTMLElement; table: HTMLTableElement }

/** A copy button for every table the generated HTML holds; it follows the HTML: a new document draws new hosts. */
export function useTableCopyButtons(root: React.RefObject<HTMLElement | null>, html: string): React.ReactNode {
  const [hosts, setHosts] = React.useState<TableHost[]>([]);
  React.useEffect(() => {
    const element = root.current;
    const found: TableHost[] = [];
    element?.querySelectorAll<HTMLElement>('[data-rich-table-scroll]').forEach(scroll => {
      const table = scroll.querySelector('table');
      if (!table) return;
      const host = document.createElement('div');
      host.dataset.richTableCopyHost = '';
      scroll.before(host);
      found.push({ host, table });
    });
    setHosts(previous => previous.length === 0 && found.length === 0 ? previous : found);
    return () => found.forEach(({ host }) => host.remove());
  }, [root, html]);
  return hosts.map(({ host, table }) => createPortal(<TableCopyButton table={table} />, host));
}
