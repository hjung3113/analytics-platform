import { useMessages } from '@ap/kernel';
import { cn } from '@ap/ui';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { FILE_PREVIEW_MESSAGES } from './messages';
import { selectedBounds, type RowSelection } from './rowRange';
import type { FilePreviewWindow } from './usePreviewWindows';

interface FilePreviewGridProps {
  rows: FilePreviewWindow['rows'];
  selection: RowSelection | null;
  onPick?: (row: number, options: { extend: boolean; from?: number }) => void;
  revealRow?: number;
  hasNext: boolean;
  onNext: () => void;
}
type PendingMove = { from: number; extend: boolean; source: HTMLButtonElement };

function rowButton(grid: HTMLElement | null, row: number) {
  return grid?.querySelector<HTMLButtonElement>(`button[data-source-row="${row}"]`);
}

export function FilePreviewGrid({ rows, selection, onPick, revealRow, hasNext, onNext }: FilePreviewGridProps) {
  const m = useMessages(FILE_PREVIEW_MESSAGES);
  const viewport = useRef<HTMLDivElement>(null);
  const pendingMove = useRef<PendingMove | null>(null);
  const revealed = useRef(false);
  const [tabRow, setTabRow] = useState<number | undefined>();
  const bounds = selection ? selectedBounds(selection) : null;
  const defaultTabRow = rows[0]?.row;

  useLayoutEffect(() => {
    if (revealed.current || revealRow === undefined) return;
    const row = viewport.current?.querySelector(`tr[data-source-row="${revealRow}"]`);
    if (row) {
      revealed.current = true;
      row.scrollIntoView?.({ block: 'nearest' });
    }
  }, [revealRow, rows]);

  useLayoutEffect(() => {
    const move = pendingMove.current;
    if (!move) return;
    if (document.activeElement !== move.source) {
      pendingMove.current = null;
      return;
    }
    const next = rows.find(({ row }) => row > move.from);
    if (!next) return;
    pendingMove.current = null;
    if (move.extend) onPick?.(next.row, { extend: move.extend, from: move.from });
    rowButton(viewport.current, next.row)?.focus();
  }, [onPick, rows]);

  useEffect(() => {
    const grid = viewport.current;
    if (!hasNext || !grid) return;
    function fillViewport() {
      if (grid && grid.clientHeight > 0 && grid.scrollHeight <= grid.clientHeight) onNext();
    }
    fillViewport();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(fillViewport);
    observer.observe(grid);
    return () => observer.disconnect();
  }, [hasNext, onNext, rows]);

  function moveFocus(event: KeyboardEvent<HTMLButtonElement>, index: number, from: number) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    const target = rows[index + step];
    if (target) {
      pendingMove.current = null;
      if (event.shiftKey) onPick?.(target.row, { extend: event.shiftKey, from });
      rowButton(viewport.current, target.row)?.focus();
    } else if (step > 0 && hasNext) {
      pendingMove.current = { from, extend: event.shiftKey, source: event.currentTarget };
      onNext();
    }
  }

  return <div
    ref={viewport} role="region" aria-label={m('rows')} tabIndex={onPick ? undefined : 0}
    className="min-h-0 overflow-auto rounded-md border border-border-subtle focus-visible:outline-2 focus-visible:outline-focus-ring"
    onScroll={event => {
      const grid = event.currentTarget;
      if (hasNext && Math.ceil(grid.scrollTop + grid.clientHeight) >= grid.scrollHeight) onNext();
    }}
  >
    <table aria-label={m('rows')} className="w-full border-collapse text-xs tabular-nums">
      <tbody>{rows.map(({ row, cells }, index) => {
        const selected = !!bounds && row >= bounds.rowFrom && row <= bounds.rowTo;
        return <tr key={row} data-source-row={row} data-selected={selected || undefined} className={cn(
          selected && 'bg-surface-row-selected',
          !selected && row === 1 && 'bg-surface-sunken text-text-secondary',
          !selected && onPick && 'hover:bg-surface-row-hover',
        )}>
          <th scope="row" className="w-12 border-r border-border-subtle p-0 text-right font-normal">
            {onPick ? <button
              type="button" data-source-row={row} aria-label={m('row', { row })} aria-pressed={selected}
              tabIndex={row === (tabRow ?? defaultTabRow) ? 0 : -1}
              onFocus={() => setTabRow(row)}
              onClick={event => {
                pendingMove.current = null;
                onPick(row, { extend: event.shiftKey });
              }}
              onKeyDown={event => moveFocus(event, index, row)}
              className={cn('t-mono min-h-6 w-full px-2 py-1 text-right focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-ring',
                selected ? 'font-semibold text-accent-primary' : 'text-text-muted')}
            >{row}</button> : <span className="t-mono block min-h-6 px-2 py-1 text-text-muted">{row}</span>}
          </th>
          {cells.map((cell, column) => <td key={column} className="t-mono whitespace-pre px-2 py-1">{cell}</td>)}
        </tr>;
      })}</tbody>
    </table>
  </div>;
}
