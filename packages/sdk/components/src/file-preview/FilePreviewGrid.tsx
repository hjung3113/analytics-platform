import { useMessages } from '@ap/kernel';
import { cn, Popover, PopoverContent, PopoverTrigger, useIsTruncated } from '@ap/ui';
import { defaultRangeExtractor, observeElementOffset, observeElementRect, useVirtualizer } from '@tanstack/react-virtual';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { FILE_PREVIEW_MESSAGES } from './messages';
import { selectedBounds, type RowSelection } from './rowRange';
import { pageAt, type PreviewPage, type PreviewRow } from './usePreviewWindows';

type PreviewRows = {
  count: number;
  pinned: PreviewRow | undefined;
  pages: readonly PreviewPage[];
  cache: ReadonlyMap<number, PreviewRow[]>;
  initialColumnWidths: readonly number[];
  columnCount: number;
};
interface FilePreviewGridProps {
  rows: PreviewRows;
  dialog: HTMLDivElement | null;
  selection: RowSelection | null;
  onPick?: (row: number, options: { extend: boolean; from?: number }) => void;
  rowDescriptionId?: string;
  revealRow?: number;
  hasNext: boolean;
  phase: 'ready' | 'loading' | 'failed' | 'unavailable';
  onNext: () => void;
  onRevisit: (page: PreviewPage) => void;
}
type PendingMove = { index: number; from: number; extend: boolean; source: HTMLButtonElement };

const ESTIMATED_ROW_HEIGHT = 24;
const INITIAL_VIEWPORT = { width: 0, height: 20 * ESTIMATED_ROW_HEIGHT };
const MAX_PINNED_ROW_HEIGHT = 4 * ESTIMATED_ROW_HEIGHT;
const MIN_ROW_NUMBER_DIGITS = 4;
const LATER_COLUMN_CH = 12;
const VALUE_TRIGGER = 'button[data-preview-value]';
const ROW_BUTTON = 'button[data-source-row]';

function rowNumberWidth(digits: number) {
  // Include px-2 on both sides and the gutter's right border.
  return `calc(${digits}ch + var(--spacing) * 4 + 1px)`;
}

function tableColumns(initialWidths: readonly number[], count: number, rowNumberDigits: number) {
  const gutter = rowNumberWidth(rowNumberDigits);
  if (count === 0) return {
    width: `max(${gutter}, 100cqw)`,
    widths: [gutter, `max(0px, 100cqw - ${gutter})`],
  };
  const total = initialWidths.reduce((sum, width) => sum + width, 0);
  // Divide spare viewport width using the minimum gutter. Later columns and wider
  // row labels extend the table without redistributing the initial column widths.
  const initialWidth = `max(${total}ch, 100cqw - ${rowNumberWidth(MIN_ROW_NUMBER_DIGITS)})`;
  const laterColumns = count - initialWidths.length;
  return {
    width: `calc(${gutter} + ${initialWidth} + ${laterColumns * LATER_COLUMN_CH}ch)`,
    widths: [
      gutter,
      ...initialWidths.map(width => `calc(${initialWidth} * ${width / total})`),
      ...Array.from({ length: laterColumns }, () => `${LATER_COLUMN_CH}ch`),
    ],
  };
}

function rowAt({ pages, pinned, cache }: PreviewRows, index: number) {
  if (index === 0 && pinned) return pinned;
  const page = pageAt(pages, index);
  return page && cache.get(page.from)?.[index - page.start];
}

function spacer(key: number, height: number) {
  // eslint-disable-next-line shadcn/no-inline-styles -- the virtualizer computes the offscreen table space at runtime
  return <tr key={`space-${key}`} aria-hidden="true" style={{ height }} />;
}

function visibleGridBounds(grid: HTMLDivElement) {
  const { left, top } = grid.getBoundingClientRect();
  const x = left + grid.clientLeft;
  const y = top + grid.clientTop;
  return {
    left: x, top: y, right: x + grid.clientWidth, bottom: y + grid.clientHeight,
    bodyTop: Math.max(y, grid.querySelector('thead')?.getBoundingClientRect().bottom ?? y),
  };
}

function isVisibleInGrid(button: HTMLButtonElement, bounds: ReturnType<typeof visibleGridBounds>) {
  const row = button.closest('tr');
  const top = row?.closest('thead') ? bounds.top : bounds.bodyTop;
  const gutter = button.matches(VALUE_TRIGGER) ? row?.cells[0]?.getBoundingClientRect().right : undefined;
  const left = Math.max(bounds.left, gutter ?? bounds.left);
  const rect = button.getBoundingClientRect();
  return rect.bottom > top && rect.top < bounds.bottom && rect.right > left && rect.left < bounds.right;
}

function moveBetweenValues(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const row = event.currentTarget.closest('tr');
  if (!row) return;
  const stops = Array.from(row.querySelectorAll<HTMLButtonElement>(`${ROW_BUTTON}, ${VALUE_TRIGGER}`));
  const next = stops[stops.indexOf(event.currentTarget) + (event.key === 'ArrowRight' ? 1 : -1)];
  if (!next) return;
  event.preventDefault();
  next.focus();
}

type PreviewCellProps = {
  value: string;
  fullValueLabel: string;
  dialog: HTMLDivElement | null;
  viewport: RefObject<HTMLDivElement | null>;
  selectable: boolean;
};

function ClippedValue({ value, fullValueLabel, dialog, viewport, selectable, children }: PreviewCellProps & { children: ReactNode }) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const scrollClose = useRef<{ grid: HTMLDivElement; focusBeforeClose: Element | null } | null>(null);

  useLayoutEffect(() => {
    const grid = viewport.current;
    const trigger = triggerRef.current;
    if (!open || !grid || !trigger) return;
    const closeIfHidden = (event: Event) => {
      if (event.target !== grid || isVisibleInGrid(trigger, visibleGridBounds(grid))) return;
      scrollClose.current = { grid, focusBeforeClose: grid.ownerDocument.activeElement };
      setOpen(false);
    };
    // Capture the scroll before the virtualizer can remove the anchor row.
    grid.addEventListener('scroll', closeIfHidden, { capture: true, passive: true });
    return () => grid.removeEventListener('scroll', closeIfHidden, { capture: true });
  }, [open, viewport]);

  function returnAfterScroll(event: Event) {
    const intent = scrollClose.current;
    if (!intent) return;
    scrollClose.current = null;
    event.preventDefault();
    const { grid, focusBeforeClose } = intent;
    if (!grid.isConnected) return;
    const { activeElement, body } = grid.ownerDocument;
    const popover = event.currentTarget instanceof Node ? event.currentTarget : null;
    const focusLost = !activeElement || activeElement === body || popover?.contains(activeElement);
    // Radix's outer focus trap can focus the dialog when the focused popover is removed.
    const resetToDialog = activeElement === dialog && popover?.contains(focusBeforeClose);
    if (!focusLost && !resetToDialog) return;
    const bounds = visibleGridBounds(grid);
    const stop = grid.querySelector<HTMLButtonElement>(`${ROW_BUTTON}[tabindex="0"]`);
    const target = stop && isVisibleInGrid(stop, bounds) ? stop
      : Array.from(grid.querySelectorAll<HTMLButtonElement>(ROW_BUTTON)).find(button => isVisibleInGrid(button, bounds));
    (target ?? grid).focus({ preventScroll: true });
  }

  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <button ref={triggerRef} type="button" data-preview-value="" tabIndex={selectable ? -1 : undefined}
        onKeyDown={selectable ? moveBetweenValues : undefined}
        className="block w-full cursor-pointer text-left hover:underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-ring">
        {children}
      </button>
    </PopoverTrigger>
    <PopoverContent aria-label={fullValueLabel} align="start" collisionBoundary={dialog} sticky="always" tabIndex={0}
      onCloseAutoFocus={returnAfterScroll}
      className="max-h-(--radix-popover-content-available-height) w-96 max-w-(--radix-popover-content-available-width) overflow-auto">
      <div className="t-mono whitespace-pre-wrap wrap-anywhere">{value}</div>
    </PopoverContent>
  </Popover>;
}

const PreviewCell = memo(function PreviewCell({ value, ...popover }: PreviewCellProps) {
  const textRef = useRef<HTMLSpanElement>(null);
  const clipped = useIsTruncated(textRef);
  const text = <span ref={textRef} className="block overflow-hidden text-ellipsis whitespace-pre">{value}</span>;
  return <td className="t-mono px-2 py-1 align-top">
    {clipped ? <ClippedValue value={value} {...popover}>{text}</ClippedValue> : text}
  </td>;
});

export function FilePreviewGrid({ rows, dialog, selection, onPick, rowDescriptionId, revealRow, hasNext, phase, onNext, onRevisit }: FilePreviewGridProps) {
  const m = useMessages(FILE_PREVIEW_MESSAGES);
  const fullValueLabel = m('fullValue');
  const viewport = useRef<HTMLDivElement>(null);
  const revealed = useRef(false);
  const [focused, setFocused] = useState<{ index: number; row: PreviewRow }>();
  const [tabRow, setTabRow] = useState<number>();
  const [move, setMove] = useState<PendingMove | null>(null);
  const [geometry, setGeometry] = useState({ rowHeight: ESTIMATED_ROW_HEIGHT, gridHeight: INITIAL_VIEWPORT.height });
  const pinLimit = Math.min(MAX_PINNED_ROW_HEIGHT, geometry.gridHeight - (rows.count > 1 ? ESTIMATED_ROW_HEIGHT : 0));
  const pinFirst = !!rows.pinned && geometry.rowHeight <= pinLimit;
  const pinnedHeight = pinFirst ? geometry.rowHeight : 0;
  const rowNumberDigits = Math.max(MIN_ROW_NUMBER_DIGITS, String(rows.pages.at(-1)?.last ?? 1).length);
  const columns = useMemo(() => tableColumns(rows.initialColumnWidths, rows.columnCount, rowNumberDigits),
    [rows.initialColumnWidths, rows.columnCount, rowNumberDigits]);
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
    scrollPaddingStart: pinnedHeight,
    overscan: 8,
  });
  const items = virtual.getVirtualItems();
  const bounds = selection ? selectedBounds(selection) : null;
  const mounted = items.flatMap(item => {
    const row = focused?.index === item.index ? focused.row : rowAt(rows, item.index);
    return row ? [{ item, row }] : [];
  });
  const firstRowMounted = pinFirst || mounted.some(({ item }) => item.index === 0);
  const top = virtual.scrollOffset ?? 0;
  const bottom = top + (virtual.scrollRect?.height ?? INITIAL_VIEWPORT.height);
  const visible = mounted.filter(({ item }) => item.end > top + pinnedHeight && item.start < bottom);
  const rememberedIsVisible = (pinFirst && tabRow === 0) || visible.some(({ item }) => item.index === tabRow);
  const fallbackTabRow = pinFirst ? 0 : visible[0]?.item.index ?? mounted[0]?.item.index;
  const tabStop = focused?.index ?? (rememberedIsVisible ? tabRow : fallbackTabRow);

  useLayoutEffect(() => {
    const grid = viewport.current;
    if (!rows.pinned || !grid) return;
    const row = grid.querySelector<HTMLTableRowElement>('tr[data-source-row="1"]');
    function measure() {
      const rowHeight = row?.offsetHeight;
      const gridHeight = grid?.clientHeight || INITIAL_VIEWPORT.height;
      setGeometry(current => {
        const measuredRowHeight = rowHeight || current.rowHeight;
        return measuredRowHeight === current.rowHeight && gridHeight === current.gridHeight
          ? current : { rowHeight: measuredRowHeight, gridHeight };
      });
    }
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    if (row) observer.observe(row);
    return () => observer.disconnect();
  }, [firstRowMounted, pinFirst, rows.pinned]);

  useLayoutEffect(() => {
    // Moving row one between table sections replaces its button.
    if (focused?.index === 0 && document.activeElement === document.body) {
      viewport.current?.querySelector<HTMLButtonElement>('button[data-source-row="1"]')?.focus({ preventScroll: true });
    }
  }, [focused, pinFirst]);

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
    const grid = viewport.current;
    if (grid?.offsetHeight) {
      const targetHeight = button.closest('tr')?.offsetHeight ?? 0;
      virtual.scrollToIndex(move.index, { align: targetHeight > grid.clientHeight - pinnedHeight ? 'start' : 'auto' });
    }
    button.focus({ preventScroll: true });
    setMove(null);
  }, [hasNext, move, onPick, phase, pinnedHeight, rows.count, target, virtual]);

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
    if (event.key === 'ArrowRight') {
      moveBetweenValues(event);
      return;
    }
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
        !selected && !pinned && 'bg-surface-card',
        !selected && onPick && !pinned && 'hover:bg-surface-row-hover',
        row === 1 && '[&>*]:border-b [&>*]:border-border-subtle',
      )}>
      <th scope="row" className="sticky left-0 z-1 border-r border-border-subtle bg-inherit p-0 text-right align-top font-normal">
        {onPick ? <button
          type="button" data-source-row={row} aria-label={m('row', { row })} aria-pressed={selected}
          aria-describedby={rowDescriptionId}
          tabIndex={index === tabStop ? 0 : -1}
          onFocus={() => {
            setTabRow(index);
            setFocused({ index, row: entry });
          }}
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
      {cells.map((value, column) => <PreviewCell key={column} value={value} fullValueLabel={fullValueLabel} dialog={dialog}
        viewport={viewport} selectable={!!onPick} />)}
    </tr>;
  }

  const body: ReactNode[] = [];
  let end = pinFirst ? virtual.getVirtualItemForOffset(0)?.end ?? pinnedHeight : 0;
  for (const { item, row } of mounted) {
    if (pinFirst && item.index === 0) continue;
    if (item.start > end) body.push(spacer(item.index, item.start - end));
    body.push(renderRow(row, item.index));
    end = item.end;
  }
  const totalHeight = virtual.getTotalSize();
  if (totalHeight > end) body.push(spacer(rows.count, totalHeight - end));

  return <div
    ref={viewport} role="region" aria-label={m('rows')} tabIndex={onPick ? -1 : 0}
    className="@container min-h-0 overflow-auto rounded-md border border-border-subtle [scrollbar-gutter:stable] focus-visible:outline-2 focus-visible:outline-focus-ring"
    // eslint-disable-next-line shadcn/no-inline-styles -- native focus scrolling needs the measured sticky band height
    style={{ scrollPaddingTop: pinnedHeight }}
    onScroll={event => {
      const grid = event.currentTarget;
      if (hasNext && Math.ceil(grid.scrollTop + grid.clientHeight) >= grid.scrollHeight) onNext();
    }}
  >
    <table aria-label={m('rows')} className="t-mono border-separate border-spacing-0 tabular-nums"
      // eslint-disable-next-line shadcn/no-inline-styles -- fixed table geometry is sized from accepted file data
      style={{ tableLayout: 'fixed', width: columns.width }}
    >
      <colgroup>{columns.widths.map((width, index) =>
        // eslint-disable-next-line shadcn/no-inline-styles -- each column uses its interpretation's computed width
        <col key={index} style={{ width }} />,
      )}</colgroup>
      {pinFirst && rows.pinned && <thead className="sticky top-0 z-10 bg-surface-sunken">
        {renderRow(rows.pinned, 0, true)}
      </thead>}
      <tbody>{body}</tbody>
    </table>
  </div>;
}
