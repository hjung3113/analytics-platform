// Copying a table out of the reader (WP-5b-1): TSV for the selected cells, and a «표 복사» button for a whole table.
// The reader's HTML is generated from the document, so the button is portalled into a host row inserted beside each table:
// stored documents and the generated HTML stay as they were.
import { Check, Copy } from 'lucide-react';
import * as React from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../components/Button';
import { copyText } from '../utils/copyText';
import { padRows, rowsFromSpannedCells, rowsToTsv, type SpannedCell } from './tsv';

const BLOCK_TAGS = new Set(['P', 'DIV', 'UL', 'OL', 'LI', 'PRE', 'BLOCKQUOTE', 'H1', 'H2', 'H3', 'DETAILS', 'SUMMARY']);

/** A cell's text with its blocks and line breaks as lines (a quoted TSV cell keeps them in one cell). */
function cellText(cell: Element): string {
  let text = '';
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) { text += node.textContent ?? ''; return; }
    if (!(node instanceof Element) || node.tagName === 'INPUT') return;
    if (node.tagName === 'BR') { text += '\n'; return; }
    const block = BLOCK_TAGS.has(node.tagName);
    if (block && text !== '' && !text.endsWith('\n')) text += '\n';
    node.childNodes.forEach(walk);
    if (block && text !== '' && !text.endsWith('\n')) text += '\n';
  };
  cell.childNodes.forEach(walk);
  return text.replace(/^\n+|\n+$/g, '');
}

const spanned = (cell: HTMLTableCellElement): SpannedCell => ({ text: cellText(cell), colspan: cell.colSpan, rowspan: cell.rowSpan });

/** The TSV rows of a whole rendered table, merged cells kept aligned. */
export function tableRowsOf(table: HTMLTableElement): string[][] {
  return rowsFromSpannedCells(Array.from(table.rows, row => Array.from(row.cells, spanned)));
}

/**
 * The `copy` handler of the reader root. A selection that reaches two or more cells of one table copies those cells: TSV in
 * `text/plain` (Excel fills one cell each) and a table of them in `text/html`. A selection inside one cell, outside tables, or
 * mixing a table with other text keeps the browser's default copy.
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
  const picked = Array.from(table.rows, row => Array.from(row.cells).filter(cell => range.intersectsNode(cell))).filter(cells => cells.length > 0);
  const count = picked.reduce((total, cells) => total + cells.length, 0);
  if (count < 2) return;
  const whole = count === table.querySelectorAll('td, th').length;
  const rows = whole ? tableRowsOf(table) : padRows(picked.map(cells => cells.map(cellText)));
  const html = document.createElement('table');
  for (const cells of picked) html.insertRow().append(...cells.map(cell => cell.cloneNode(true)));
  event.clipboardData.setData('text/plain', rowsToTsv(rows));
  event.clipboardData.setData('text/html', html.outerHTML);
  event.preventDefault();
}

function TableCopyButton({ table }: { table: HTMLTableElement }) {
  const [copied, setCopied] = React.useState(false);
  const timer = React.useRef<number | undefined>(undefined);
  React.useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = () => {
    void copyText(rowsToTsv(tableRowsOf(table))).then(ok => {
      if (!ok) return;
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
