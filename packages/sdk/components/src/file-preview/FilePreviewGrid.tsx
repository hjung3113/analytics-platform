import { useMessages } from '@ap/kernel';
import { cn } from '@ap/ui';
import { defaultRangeExtractor, observeElementOffset, observeElementRect, useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { FILE_PREVIEW_MESSAGES } from './messages';
import { selectedBounds, type RowSelection } from './rowRange';
import { pageAt, type PreviewPage, type PreviewRow } from './usePreviewWindows';

type PreviewRows = {
  count: number;
  pinned: PreviewRow | undefined;
  pages: readonly PreviewPage[];
  cache: ReadonlyMap<number, PreviewRow[]>;
};
interface FilePreviewGridProps {
  rows: PreviewRows;
  selection: RowSelection | null;
  onPick?: (row: number, options: { extend: boolean; from?: number }) => void;
  revealRow?: number;
  hasNext: boolean;
  phase: 'ready' | 'loading' | 'failed' | 'unavailable';
  onNext: () => void;
  onRevisit: (page: PreviewPage) => void;
}
type PendingMove = { index: number; from: number; extend: boolean; source: HTMLButtonElement };

const ESTIMATED_ROW_HEIGHT = 24;
const INITIAL_VIEWPORT = { width: 0, height: 20 * ESTIMATED_ROW_HEIGHT };

function rowAt({ pages, pinned, cache }: PreviewRows, index: number) {
  if (index === 0 && pinned) return pinned;
  const page = pageAt(pages, index);
  return page && cache.get(page.from)?.[index - page.start];
}

function spacer(key: number, height: number) {
  // eslint-disable-next-line shadcn/no-inline-styles -- the virtualizer computes the offscreen table space at runtime
  return <tr key={`space-${key}`} aria-hidden="true" style={{ height }} />;
}

export function FilePreviewGrid({ rows, selection, onPick, revealRow, hasNext, phase, onNext, onRevisit }: FilePreviewGridProps) {
  const m = useMessages(FILE_PREVIEW_MESSAGES);
  const viewport = useRef<HTMLDivElement>(null);
  const revealed = useRef(false);
  const [focused, setFocused] = useState<{ index: number; row: PreviewRow }>();
  const [move, setMove] = useState<PendingMove | null>(null);
  const virtual = useVirtualizer<HTMLDivElement, HTMLTableRowElement>({
    count: rows.count,
    getScrollElement: () => viewport.current,
    estimateSize: () => ESTIMATED_ROW_HEIGHT,
    initialRect: INITIAL_VIEWPORT,
    // Account for a portal's first layout, before it has a measurable box.
    observeElementRect: (instance, report) => observeElementRect(instance, rect => report({
      ...rect,
      height: rect.height || instance.scrollElement?.clientHeight || INITIAL_VIEWPORT.height,
    })),
    observeElementOffset: (instance, report) => observeElementOffset(instance, (offset, scrolling) => {
      const height = instance.scrollElement?.clientHeight || INITIAL_VIEWPORT.height;
      report(instance.getTotalSize() <= height ? 0 : offset, scrolling);
    }),
    // An arrow can move out of the mounted range. Keep both endpoints until focus has transferred.
    rangeExtractor: range => {
      const indexes = new Set(defaultRangeExtractor(range));
      if (focused) indexes.add(focused.index);
      if (move && move.index < rows.count) indexes.add(move.index);
      return Array.from(indexes).sort((a, b) => a - b);
    },
    measureElement: element => element.offsetHeight || ESTIMATED_ROW_HEIGHT,
    scrollPaddingStart: rows.pinned ? ESTIMATED_ROW_HEIGHT : 0,
    overscan: 8,
  });
  const items = virtual.getVirtualItems();
  const bounds = selection ? selectedBounds(selection) : null;
  const mounted = items.flatMap(item => {
    const row = focused?.index === item.index ? focused.row : rowAt(rows, item.index);
    return row ? [{ item, row }] : [];
  });
  const defaultTabIndex = rows.pinned ? 0 : mounted[0]?.item.index;

  useLayoutEffect(() => {
    if (revealed.current || revealRow === undefined) return;
    const row = viewport.current?.querySelector(`tr[data-source-row="${revealRow}"]`);
    if (row) {
      revealed.current = true;
      row.scrollIntoView?.({ block: 'nearest' });
    }
  }, [revealRow, rows]);

  const target = move && rowAt(rows, move.index);
  useLayoutEffect(() => {
    if (!move) return;
    if (document.activeElement !== move.source) {
      setMove(null);
      return;
    }
    if (!target) {
      if (phase === 'ready' && !hasNext && move.index >= rows.count) setMove(null);
      return;
    }
    const button = viewport.current?.querySelector<HTMLButtonElement>(`button[data-source-row="${target.row}"]`);
    if (!button) return;
    if (move.extend) onPick?.(target.row, { extend: move.extend, from: move.from });
    if (viewport.current?.offsetHeight) virtual.scrollToIndex(move.index, { align: 'auto' });
    button.focus({ preventScroll: true });
    setMove(null);
  }, [hasNext, move, onPick, phase, rows.count, target, virtual]);

  const missing = items.find(({ index }) => focused?.index !== index && !rowAt(rows, index));
  const missingPage = missing && pageAt(rows.pages, missing.index);
  useEffect(() => {
    if (phase !== 'ready') return;
    const targetPage = move && !target && pageAt(rows.pages, move.index);
    if (targetPage) onRevisit(targetPage);
    else if (move && !target && hasNext) onNext();
    else if (missingPage) onRevisit(missingPage);
  }, [hasNext, missingPage, move, onNext, onRevisit, phase, rows.pages, target]);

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
  }, [hasNext, onNext, rows.count, phase]);

  function moveFocus(event: KeyboardEvent<HTMLButtonElement>, index: number, from: number) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const next = index + (event.key === 'ArrowDown' ? 1 : -1);
    if (next < 0 || (next >= rows.count && !hasNext)) return;
    setMove({ index: next, from, extend: event.shiftKey, source: event.currentTarget });
  }

  function renderRow(entry: PreviewRow, index: number, pinned = false) {
    const { row, cells } = entry;
    const selected = !!bounds && row >= bounds.rowFrom && row <= bounds.rowTo;
    return <tr key={index} ref={virtual.measureElement} data-index={index} data-source-row={row}
      data-selected={selected || undefined} className={cn(
        selected && 'bg-surface-row-selected',
        !selected && pinned && 'bg-surface-sunken text-text-secondary',
        !selected && onPick && !pinned && 'hover:bg-surface-row-hover',
      )}>
      <th scope="row" className="w-12 border-r border-border-subtle p-0 text-right font-normal">
        {onPick ? <button
          type="button" data-source-row={row} aria-label={m('row', { row })} aria-pressed={selected}
          tabIndex={index === (focused?.index ?? defaultTabIndex) ? 0 : -1}
          onFocus={() => setFocused({ index, row: entry })}
          onBlur={() => setFocused(undefined)}
          onClick={event => {
            setMove(null);
            onPick(row, { extend: event.shiftKey });
          }}
          onKeyDown={event => moveFocus(event, index, row)}
          className={cn('t-mono min-h-6 w-full px-2 py-1 text-right focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-ring',
            selected ? 'font-semibold text-accent-primary' : 'text-text-muted')}
        >{row}</button> : <span className="t-mono block min-h-6 px-2 py-1 text-text-muted">{row}</span>}
      </th>
      {cells.map((cell, column) => <td key={column} className="t-mono whitespace-pre px-2 py-1">{cell}</td>)}
    </tr>;
  }

  const body: ReactNode[] = [];
  let end = rows.pinned ? virtual.getVirtualItemForOffset(0)?.end ?? ESTIMATED_ROW_HEIGHT : 0;
  for (const { item, row } of mounted) {
    if (rows.pinned && item.index === 0) continue;
    if (item.start > end) body.push(spacer(item.index, item.start - end));
    body.push(renderRow(row, item.index));
    end = item.end;
  }
  const totalHeight = virtual.getTotalSize();
  if (totalHeight > end) body.push(spacer(rows.count, totalHeight - end));

  return <div
    ref={viewport} role="region" aria-label={m('rows')} tabIndex={onPick ? undefined : 0}
    className="min-h-0 overflow-auto rounded-md border border-border-subtle focus-visible:outline-2 focus-visible:outline-focus-ring"
    onScroll={event => {
      const grid = event.currentTarget;
      if (hasNext && Math.ceil(grid.scrollTop + grid.clientHeight) >= grid.scrollHeight) onNext();
    }}
  >
    <table aria-label={m('rows')} className="w-full border-separate border-spacing-0 text-xs tabular-nums">
      {rows.pinned && <thead className="sticky top-0 z-10 bg-surface-sunken [&>tr>*]:border-b [&>tr>*]:border-border-subtle">
        {renderRow(rows.pinned, 0, true)}
      </thead>}
      <tbody>{body}</tbody>
    </table>
  </div>;
}
