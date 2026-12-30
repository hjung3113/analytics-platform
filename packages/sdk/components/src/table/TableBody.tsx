import { Component, createContext, memo, useCallback, useContext, useLayoutEffect, useMemo, useRef, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { flexRender, type Column, type ColumnSizingState, type OnChangeFn, type Row, type Table } from '@tanstack/react-table';
import type { VirtualItem } from '@tanstack/react-virtual';
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronRight } from 'lucide-react';
import { useI18n, useMessages } from '@ap/kernel';
import { cn, RowSelectionBar, Skeleton, TransientOverlayScope, isFocusUnclaimed } from '@ap/ui';
import { TABLE_MESSAGES } from './messages';
import { MATRIX_TONE_CLASS } from '../matrix/tones';
import { SCROLLPORT_LABEL } from '../scrollportLabel';
import { itemAt } from '../itemAt';
import { HeldScrollContext, ScrollOwner } from '../heldScroll';
import { followScrollOffset, RESTORE_FRAMES, restoreScrollOffset } from '../visibleArea';
import type { PlatformColumn, PlatformDataTableProps, TableCell } from './PlatformDataTable';
import { useColumnResize } from './useColumnResize';
import { VirtualRows, type VirtualRowsHandle } from './VirtualRows';
import { columnName } from './columnDef';
import { badgeText, columnKind, TruncatedTableText } from './columnPresentation';
import { columnGroupLabel, displayedUnits } from './columnGroups';
import { ColumnGroupResizer, type useColumnGroupResize } from './ColumnGroupEditor';
import { FADE_BASE, type ColumnGroupModel, type useColumnGroupLayout } from './useColumnGroupLayout';
import { ROW_AREA_FALLBACK } from './tableFit';
import { HeaderFunnel, fieldCheck, type useDroppedNote } from './filterLine';
import type { useColumnFilters } from './columnFilters';
import type { resolveFilterFields } from './filterFields';
import { GroupHeaderCells, groupHeaderLayout, type GroupedItem } from './rowGroups';
import type { TableSize } from './tableSize';
import type { useTableCellNavigation } from './useTableCellNavigation';
import { AnalysisSelectionCell, isSelectionValue, type AnalysisCellHandlers } from './TableAnalysisSelection';

type ColumnMeta = { align?: 'right' };
/** Cell px-4 (dense: px-3) padding on both sides; a group label must fit the declared clip span. */
const CELL_INLINE_PADDING = 32;
const DENSE_CELL_INLINE_PADDING = 24;
const DEFAULT_LOADING_BARS = 8;

export const CellSelection = createContext<TableCell | null>(null);

export type CellTabStops = {
  mountedRows: ReadonlySet<string>;
  visibleColumns: ReadonlySet<string>;
  fallbackRow: string | undefined;
  fallbackColumn: string | undefined;
  focus?: TableCell | null;
};

function SelectableDataRow({ rowId, tabStops, render }: {
  rowId: string;
  tabStops: CellTabStops;
  render: (selectedColumn: string | undefined, tabColumn: string | undefined) => ReactNode;
}) {
  const selection = useContext(CellSelection);
  const selectedColumn = selection?.row === rowId ? selection.column : undefined;
  const valid = (cell: TableCell | null | undefined): cell is TableCell =>
    !!cell && tabStops.mountedRows.has(cell.row) && tabStops.visibleColumns.has(cell.column);
  const focus = valid(tabStops.focus) ? tabStops.focus : selection;
  const fallbackColumn = rowId === tabStops.fallbackRow ? tabStops.fallbackColumn : undefined;
  const tabColumn = valid(focus) ? (focus.row === rowId ? focus.column : undefined) : fallbackColumn;
  return useMemo(() => render(selectedColumn, tabColumn), [render, selectedColumn, tabColumn]);
}

type TableHold = {
  scope: string;
  /** The settled page envelope stays stable across renders of the same result. */
  result: object | null;
  withholding: boolean;
  keepBody: boolean;
  reveal: boolean;
  focus: RefObject<EventTarget | null>;
};

type TableHoldSnapshot = {
  geometry: { height: number; scrollTop: number } | null;
  focused: Element | null;
};

type TableHoldGeometryProps = {
  hold?: TableHold;
  result: object | null;
  contextIdentity: string;
  owner: ScrollOwner | null;
  viewport: RefObject<HTMLDivElement | null>;
  headerRef: RefObject<HTMLDivElement | null>;
  bodyRef: RefObject<HTMLDivElement | null>;
  placeholderRef: RefObject<HTMLDivElement | null>;
  skeletonRef: RefObject<HTMLDivElement | null>;
  children?: ReactNode;
};

/** Measure before React removes the data rows, including any row pinned in the header. */
class TableHoldGeometry extends Component<TableHoldGeometryProps> {
  private held: TableHoldSnapshot['geometry'] = null;
  private stopFollow: (() => void) | undefined;

  override getSnapshotBeforeUpdate(prev: this['props']): TableHoldSnapshot | null {
    const { hold, owner, result, contextIdentity, viewport, bodyRef, headerRef } = this.props;
    const entering = hold?.withholding === true && !prev.hold?.withholding;
    const settling = !hold?.withholding && prev.hold?.withholding === true;
    if (owner) {
      owner.connect();
      owner.held = hold?.withholding === true;
      const sameScope = hold?.scope === prev.hold?.scope && contextIdentity === prev.contextIdentity;
      const keepsShownResult = entering && hold.keepBody;
      if (!sameScope || settling || !keepsShownResult && result !== prev.result) {
        owner.settleViewport({ keepRequest: sameScope && settling && hold?.reveal === true });
      }
    }
    if (!entering) return null;

    const active = viewport.current?.ownerDocument.activeElement ?? null;
    const focused = active === hold.focus.current ? active : null;
    if (!hold.keepBody) return { geometry: null, focused };

    const body = bodyRef.current;
    const bodyHeight = body?.getBoundingClientRect().height || parseFloat(body?.style.height ?? '') || 0;
    const pinnedHeight = headerRef.current?.querySelector('[data-row-id]')?.getBoundingClientRect().height ?? 0;
    const current = viewport.current;
    const scrollTop = current?.scrollTop ?? 0;
    if (owner && current) owner.capture(current, { offset: scrollTop });
    return { geometry: { height: bodyHeight + pinnedHeight, scrollTop }, focused };
  }

  override componentDidUpdate(prev: this['props'], _state: unknown, snapshot: TableHoldSnapshot | null) {
    const { hold, owner, viewport, placeholderRef, skeletonRef, headerRef } = this.props;
    const current = viewport.current;
    if (!hold) {
      owner?.update();
      return;
    }
    const sameScope = prev.hold?.scope === hold.scope;
    if (!sameScope || prev.hold?.result !== hold.result || prev.hold?.withholding !== hold.withholding) this.cancelFollow();

    if (snapshot?.geometry && current && placeholderRef.current && skeletonRef.current) {
      const { height, scrollTop } = snapshot.geometry;
      this.held = snapshot.geometry;
      if (height > 0) placeholderRef.current.style.height = `${height}px`;
      skeletonRef.current.style.top = `${headerRef.current?.getBoundingClientRect().height ?? 0}px`;
      if (!owner && scrollTop > 0) this.stopFollow = followScrollOffset(current, scrollTop, { until: { frames: 2 } });
    } else if (!hold.keepBody) {
      const saved = this.held;
      this.held = null;
      if (!owner && sameScope && hold.reveal && saved && current && saved.scrollTop > 0) {
        this.stopFollow = restoreScrollOffset(current, saved.scrollTop);
      }
    }

    owner?.update();
    if (snapshot?.focused && current && (!owner || !current.closest('[hidden]'))) {
      const active = current.ownerDocument.activeElement;
      // A child, a native click or Tab may already have moved focus to a valid destination.
      if (isFocusUnclaimed(current.ownerDocument) || (active === snapshot.focused && active.matches(':disabled'))) {
        current.focus({ preventScroll: true });
      }
    }
  }

  private cancelFollow() {
    this.stopFollow?.();
    this.stopFollow = undefined;
  }

  override componentDidMount() {
    const { owner, hold } = this.props;
    if (!owner) return;
    owner.options = () => ({ until: { frames: RESTORE_FRAMES } });
    owner.held = hold?.withholding === true;
    owner.connect();
  }

  override componentWillUnmount() {
    this.props.owner?.disconnect();
    this.cancelFollow();
  }

  override render() {
    return this.props.children;
  }
}

/** In a hold, the existing viewport ref attaches before this layout effect. On updates
 * the leading keeper dispatches before the grid's child layout can move focus. */
function ComposedTableViewport({ children, owner, ...geometry }: TableHoldGeometryProps & { owner: ScrollOwner }) {
  useLayoutEffect(() => { owner.connect(); }, [owner]);
  return <><TableHoldGeometry {...geometry} owner={owner} />{children}</>;
}

const ROW_CONTROL = 'a, button, input, select, textarea, label, summary, [role="button"], [role="checkbox"], [role="link"], [contenteditable="true"]';
/** Cells with a gesture of their own: the utility columns and, in a grid, the selectable cells. */
const ROW_OWN_GESTURE = '[data-column="_select"], [data-column="_action"], [data-table-focus-column]';

const modified = (event: MouseEvent | KeyboardEvent) => event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;

/** A plain click on the row's own content. React also bubbles clicks out of portals (menus, tooltips), which are not in the row. */
function opensRow(event: MouseEvent<HTMLElement>) {
  const { target, currentTarget: row } = event;
  if (event.defaultPrevented || modified(event) || !(target instanceof Element) || !row.contains(target)) return false;
  if (target.closest(`${ROW_CONTROL}, ${ROW_OWN_GESTURE}`)) return false;
  const selection = row.ownerDocument.getSelection();
  return !selection || selection.isCollapsed || !selection.getRangeAt(0).intersectsNode(row);
}

type TableBodyProps<T> = {
  p: Pick<PlatformDataTableProps<T>, 'isRowMuted' | 'rowSize' | 'onRowOpen' | 'onSelectCell' | 'rowAction' | 'showRowActionOverflowCue' | 'columnGroups' | 'editableColumnGroups' | 'urlState' | 'fill' | 'height' | 'ariaLabel' | 'externalPagination' | 'columns' | 'preferenceKey'>;
  table: Table<T>;
  onColumnSizingChange: OnChangeFn<ColumnSizingState>;
  columnGroups: ColumnGroupModel;
  columnLayout: ReturnType<typeof useColumnGroupLayout<T>>;
  tableSize: TableSize;
  widthScale: number;
  rowHeight: number;
  viewport: RefObject<HTMLDivElement | null>;
  viewportRef: (node: HTMLDivElement | null) => void;
  rowsHandle: RefObject<VirtualRowsHandle | null>;
  chainWheel: boolean;
  fitCap: number | null;
  fade: { left: boolean; right: boolean };
  updateFade: () => void;
  columnPrefsId: string;
  declarations: ReadonlyMap<string, PlatformColumn<T>>;
  actionCompact: boolean;
  selectable: boolean;
  grid: boolean;
  hasOutputs: boolean;
  cellNavigation: ReturnType<typeof useTableCellNavigation>;
  tabStopsFor: (mounted: readonly string[]) => CellTabStops | undefined;
  onGridLayout?: () => void;
  pinnedRow: Row<T> | undefined;
  items: readonly GroupedItem<Row<T>>[];
  groupedItems: boolean;
  toggleGroup: (key: string) => void;
  highlightedRows: ReadonlySet<string> | undefined;
  uniformBadges: ReadonlySet<string> | undefined;
  shownPage: number;
  pageSize: number;
  total: number;
  loading: boolean;
  pageReady: boolean;
  visibleResult: object | null;
  contextIdentity: string;
  hold?: TableHold;
  showOutcome: boolean;
  outcomeContent: ReactNode;
  groupResize: ReturnType<typeof useColumnGroupResize>;
  setGroupWidth: (id: string, width: number | undefined) => void;
  filterFields: ReturnType<typeof resolveFilterFields>;
  columnFilters: ReturnType<typeof useColumnFilters>;
  droppedNote: ReturnType<typeof useDroppedNote>;
};

export const ActiveRow = createContext<string | null>(null);

const DataRowContents = memo(function DataRowContents({ active, render }: { active: boolean; render: (active: boolean) => ReactNode }) {
  return render(active);
});

function ActiveDataRow({ rowId, render }: { rowId: string; render: (active: boolean) => ReactNode }) {
  return <DataRowContents active={useContext(ActiveRow) === rowId} render={render} />;
}

export function TableBody<T>({
  p, table, onColumnSizingChange, columnGroups, columnLayout, tableSize, widthScale, rowHeight, viewport, viewportRef, rowsHandle, chainWheel,
  fitCap, fade, updateFade, columnPrefsId, declarations, actionCompact, selectable, grid, hasOutputs,
  cellNavigation, tabStopsFor, onGridLayout, pinnedRow, items, groupedItems, toggleGroup, highlightedRows, uniformBadges, shownPage,
  pageSize, total, loading, pageReady, visibleResult, contextIdentity, hold, showOutcome, outcomeContent, groupResize, setGroupWidth,
  filterFields, columnFilters, droppedNote,
}: TableBodyProps<T>) {
  const headerRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const placeholderRef = useRef<HTMLDivElement | null>(null);
  const skeletonRef = useRef<HTMLDivElement | null>(null);
  const { lang } = useI18n();
  const m = useMessages(TABLE_MESSAGES);
  const { paths, hasColumnGroups, inWidthGroup } = columnGroups;
  const rowOpenHintId = `${columnPrefsId}-row-open`;
  const { pan, tableWidth, widthOf, displayedSize, lineClass, cellStyle, groupHeadStyle: groupSpanStyle, renderCells } = columnLayout;
  const rowKey = useCallback((index: number) => itemAt(items, index).key, [items]);
  const resize = useColumnResize(widthOf, onColumnSizingChange, { preferenceKey: p.preferenceKey, tablePresent: !showOutcome });
  const dense = p.rowSize === 'dense';
  const sized = dense || tableSize !== 'normal';
  const headerSegments = hasColumnGroups ? [
    { side: 'left' as const, rows: table.getLeftHeaderGroups() },
    { side: false as const, rows: table.getCenterHeaderGroups() },
    { side: 'right' as const, rows: table.getRightHeaderGroups() },
  ] : [{ side: false as const, rows: table.getHeaderGroups() }];
  const headerRowCount = Math.max(1, ...headerSegments.map(segment => segment.rows.length));
  const headerRows = Array.from({ length: headerRowCount }, (_, depth) => headerSegments.flatMap(segment =>
    (segment.rows[depth]?.headers ?? []).map(header => ({ header, side: hasColumnGroups ? segment.side : header.column.getIsPinned() }))));
  const align = (column: Column<T>) => ((column.columnDef.meta as ColumnMeta | undefined)?.align === 'right' ? 'justify-end text-right tabular' : '');
  // 작게/크게 use the row-height variable. 작게 caps row buttons but keeps checkboxes at 14×14.
  const headerBase = cn(sized ? 'flex min-h-(--ap-table-row-h) items-center overflow-hidden whitespace-nowrap px-4 py-0 pointer-coarse:min-h-11' : 'flex min-h-8 items-center overflow-hidden whitespace-nowrap px-4 py-1 pointer-coarse:min-h-11', dense && 'px-3');
  const cellBase = cn(headerBase, 'overflow-visible whitespace-normal [overflow-wrap:anywhere]',
    sized && !dense && 'py-0.5',
    (tableSize === 'small' || (dense && tableSize === 'normal')) && '[&_button:not([role=checkbox])]:h-6 [&_a.h-8]:h-6');
  /** The right-pinned action column keeps a visible edge while content scrolls beneath it (a border token; table/DESIGN.md specifies no shadow). */
  const pinEdge = 'border-l border-l-border-strong';
  // Absolute offsets are measured from the padding box. Clear the action cell's 1px border.
  const fadeClass = (side: 'left' | 'right' | false | null, body: boolean, active = false) => !side || !(side === 'right' ? fade.right : fade.left) ? undefined
    : cn(FADE_BASE, 'overflow-visible', side === 'right' ? 'before:right-[calc(100%+1px)] before:bg-linear-to-r' : 'before:left-full before:bg-linear-to-l',
      body ? cn(active ? 'before:to-surface-row-selected' : 'before:to-surface-card', 'group-hover:before:to-surface-row-hover group-aria-selected:before:to-surface-row-selected') : 'before:to-surface-sunken');
  function renderDataRow(row: Row<T>, active: boolean, item?: VirtualItem, measure?: (node: Element | null) => void, selectedColumn?: string, tabColumn?: string) {
    const cells = row.getVisibleCells();
    const firstDataCell = cells.findIndex(cell => cell.column.id !== '_select' && cell.column.id !== '_action');
    const muted = p.isRowMuted?.(row.original) === true;
    const highlighted = highlightedRows?.has(row.id) === true;
    const showHighlightEdge = highlighted && !active && !row.getIsSelected();
    const rowIndex = item ? item.index + Number(!!pinnedRow) : 0;
    const locked = selectable && !row.getCanSelect();
    const { onRowOpen } = p;
    // The row itself is the keyboard target: its first cell can hold a control, and the user can reorder the columns.
    const openProps = onRowOpen && {
      tabIndex: 0, 'aria-describedby': rowOpenHintId,
      onClick: (event: MouseEvent<HTMLDivElement>) => { if (opensRow(event)) onRowOpen(row.original); },
      onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key !== 'Enter' || event.target !== event.currentTarget || event.repeat || modified(event)) return;
        event.preventDefault();
        onRowOpen(row.original);
      },
    };
    return <div role="row" key={row.id} ref={item ? measure : undefined} data-index={item?.index}
      aria-rowindex={(groupedItems ? 0 : shownPage * pageSize) + rowIndex + headerRowCount + 1}
      data-table-focus-row={cellNavigation.rowIndices.get(row.id)} aria-selected={!locked && (selectable || !p.onSelectCell) ? row.getIsSelected() : undefined} aria-current={active ? 'true' : undefined} data-row-id={row.id} data-muted={muted ? 'true' : undefined}
      {...openProps}
      // eslint-disable-next-line shadcn/no-inline-styles -- row offset is the virtual item position computed at runtime
      className={cn(item ? 'group absolute left-0 top-0 flex w-full' : 'group flex w-full', onRowOpen && 'cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-ring')} style={item ? { transform: `translateY(${item.start}px)` } : undefined}>
      {/* The row marker follows the pinned columns at the scrollport's left edge. */}
      {active && <div aria-hidden data-active-row-marker className="sticky left-0 z-[3] w-0">
        <span aria-hidden className="absolute left-0 inset-y-1 w-0.5 rounded-full bg-accent-primary" />
      </div>}
      {renderCells(cells, cell => cell.column, cell => {
        const column = cell.column;
        const declaration = declarations.get(column.id);
        const output = declaration?.analysisSelectionOutput;
        const selectableCell = !!output || (!!p.onSelectCell && !!declaration && declaration.selectableCell !== false);
        const tone = declaration?.cellTone?.(row.original);
        const kind = declaration && columnKind(declaration);
        const isEmpty = declaration?.isCellEmpty?.(row.original) === true;
        const value = cell.getValue();
        let content: ReactNode;
        // Render the action directly to preserve DOM identity across compact/full widths (#296).
        if (column.id === '_action') content = p.rowAction?.(row.original, { compact: actionCompact });
        else if (kind === 'longText' && !isEmpty && typeof value === 'string' && value) content = <TruncatedTableText text={value} />;
        else if (declaration && !isEmpty && uniformBadges?.has(column.id)) content = badgeText(declaration, row.original, value);
        else content = flexRender(column.columnDef.cell, cell.getContext());
        const firstData = cells.indexOf(cell) === firstDataCell;
        const interaction = selectableCell ? cellNavigation.props(column.id, tabColumn === column.id) : undefined;
        const renderCell = (outputSelected?: boolean, handlers?: AnalysisCellHandlers) => {
          const selected = outputSelected ?? (selectableCell && selectedColumn === column.id);
          // The hard stop confines the accent background to the first cell's padding, including in pinned columns.
          const highlightEdge = showHighlightEdge && firstData && !selected && 'bg-linear-to-r from-accent-primary from-(length:--spacing) to-transparent to-(length:--spacing)';
          const background = cn('bg-surface-card', !tone && !outputSelected && 'group-hover:bg-surface-row-hover group-aria-selected:bg-surface-row-selected',
            highlightEdge,
            active && 'bg-surface-row-selected', tone && MATRIX_TONE_CLASS[tone], selected && 'bg-surface-row-selected',
            // An analysis-selection cell is marked like a selected list row (the bar below), so a focus ring stays distinct on it (#3764).
            selected && !outputSelected && 'ring-2 ring-inset ring-border-selected');
          const label = declaration?.cellLabel?.(row.original);
          const match = highlighted && cells.indexOf(cell) === Math.max(0, firstDataCell);
          const matchId = match && label ? `${columnPrefsId}-match-${rowIndex}` : undefined;
          // eslint-disable-next-line shadcn/no-inline-styles -- cell width and pin offset come from column sizing at runtime
          return <div role={grid ? 'gridcell' : 'cell'} key={cell.id} data-column={column.id} style={cellStyle(column)} aria-label={label} aria-describedby={matchId}
            aria-selected={selectableCell ? selected : undefined} {...interaction} {...handlers}
            className={cn(cellBase, 't-body border-b border-border-row', background, active && firstData && 'font-medium', muted && declaration && cn('text-text-muted group-hover:text-text-secondary group-aria-selected:text-text-secondary', active && 'text-text-secondary'), column.id === '_action' && (actionCompact ? 'py-0 px-0' : 'py-0'), lineClass(column.id), column.getIsPinned() === 'right' && pinEdge, fadeClass(inWidthGroup(column.id) ? false : column.getIsPinned(), true, active), align(column),
              (kind === 'instant' || kind === 'instant-seconds') && 'whitespace-nowrap tabular', kind === 'badge' && '[&>*]:min-w-0 [&>*]:whitespace-normal',
              isEmpty && 'text-text-muted not-italic', handlers && pageReady && 'cursor-pointer',
              selectableCell && 'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring')}>
            {/* -bottom-px bridges the row divider so adjacent selected cells read as one continuous bar. */}
            {outputSelected && <RowSelectionBar className="pointer-events-none -bottom-px" />}
            {content}
            {match && <>{' '}<span id={matchId} className="sr-only">{m('tableHighlightedRow')}</span></>}
          </div>;
        };
        return output && isSelectionValue(value) ? <AnalysisSelectionCell key={cell.id} output={output} value={value} enabled={pageReady}
          navigate={interaction?.onKeyDown} render={renderCell} /> : renderCell();
      }, { body: true, active })}
    </div>;
  }

  function dataRow(row: Row<T>, tabStops: CellTabStops | undefined, item?: VirtualItem, measure?: (node: Element | null) => void) {
    return <ActiveDataRow key={row.id} rowId={row.id} render={active => !tabStops ? renderDataRow(row, active, item, measure)
      : <SelectableDataRow rowId={row.id} tabStops={tabStops}
        render={(selectedColumn, tabColumn) => renderDataRow(row, active, item, measure, selectedColumn, tabColumn)} />} />;
  }

  const columnHeaders = showOutcome ? null : headerRows.map((headers, depth) => <div role="row" key={depth} aria-rowindex={hasColumnGroups ? depth + 1 : undefined} className="flex">{renderCells(headers, item => item.header.column, ({ header: h, side }) => {
    const isGroup = h.column.columns.length > 0 && !h.isPlaceholder;
    const path = (paths.get(h.column.id) ?? []).map(id => columnGroupLabel(p.columnGroups, id)).join(', ');
    const sorted = h.column.getIsSorted();
    const panGroup = pan.groups.get(h.column.id);
    const editableGroup = !!p.editableColumnGroups && isGroup && !h.column.parent;
    if (isGroup || h.isPlaceholder) {
      // eslint-disable-next-line shadcn/no-inline-styles -- group span and pin offsets sum the rendered leaf widths
      return <div role="columnheader" key={h.id} data-column={h.column.id} aria-label={editableGroup ? columnName(h.column) : undefined} aria-colspan={isGroup ? h.colSpan : undefined} tabIndex={panGroup && panGroup.max > 0 ? 0 : undefined} aria-description={panGroup && panGroup.max > 0 ? m('tableColumnGroupPanHint') : undefined} style={isGroup ? groupSpanStyle(h, side) : cellStyle(h.column)}
        className={cn(headerBase, 't-table-header border-b border-border-subtle bg-surface-sunken text-text-secondary', isGroup && 'overflow-visible', lineClass(h.column.getLeafColumns()[0]?.id ?? h.column.id, false), panGroup && panGroup.max > 0 && 'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring', side === 'right' && pinEdge, fadeClass(h.column.getLeafColumns().some(c => inWidthGroup(c.id)) ? false : side, false))}>
        {/* eslint-disable-next-line shadcn/no-inline-styles -- keep the top-level label in its declared clip span as member columns pan underneath */}
        {isGroup && <span className={cn('sticky left-0 min-w-0', editableGroup ? 'flex h-full w-full items-center break-keep' : 'truncate')} style={panGroup ? { transform: `translateX(var(${panGroup.variable}, 0px))`, maxWidth: panGroup.width - (dense ? DENSE_CELL_INLINE_PADDING : CELL_INLINE_PADDING) } : undefined} title={columnName(h.column)}>
          <span className="min-w-0 truncate">{columnName(h.column)}</span>
          {editableGroup && <ColumnGroupResizer id={h.column.id} controlId={`${columnPrefsId}-${h.column.id}-resize`} name={columnName(h.column)} width={panGroup?.width ?? displayedSize(h.column.getLeafColumns())} widthScale={widthScale} resize={groupResize} onWidth={setGroupWidth} />}
        </span>}
      </div>;
    }
    // eslint-disable-next-line shadcn/no-inline-styles -- column width and pin offset come from column sizing at runtime
    return <div role="columnheader" key={h.id} data-column={h.column.id} style={cellStyle(h.column)} title={declarations.get(h.column.id)?.headerLabel ?? (typeof h.column.columnDef.header === 'string' ? h.column.columnDef.header : undefined)}
      aria-label={declarations.get(h.column.id)?.headerLabel}
      aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : h.column.getCanSort() ? 'none' : undefined}
      className={cn(headerBase, 'group/head t-table-header border-b border-border-subtle bg-surface-sunken text-text-secondary', actionCompact && h.column.id === '_action' && 'px-2', lineClass(h.column.id), h.column.getIsPinned() === 'right' && pinEdge, fadeClass(inWidthGroup(h.column.id) ? false : h.column.getIsPinned(), false), align(h.column))}>
      {h.column.getCanSort()
        ? <button type="button" onClick={h.column.getToggleSortingHandler()} className="-mx-1 inline-flex min-w-0 items-center gap-1 rounded-xs px-1 hover:text-text-primary">
            <span className="min-w-0 truncate">{path && <><span className="sr-only">{path},</span>{' '}</>}{flexRender(h.column.columnDef.header, h.getContext())}</span>
            {sorted === 'asc' ? <ArrowUp className="size-3 shrink-0" aria-hidden /> : sorted === 'desc' ? <ArrowDown className="size-3 shrink-0" aria-hidden /> : <ArrowUpDown className="size-3 shrink-0 opacity-40" aria-hidden />}
          </button>
        // Inside the text span the checkbox would sit on a text baseline, which moves with its mark. As a flex item it is centred like the row checkboxes.
        : h.column.id === '_select' ? flexRender(h.column.columnDef.header, h.getContext())
        : <span className="min-w-0 truncate">{path && <><span className="sr-only">{path},</span>{' '}</>}{flexRender(h.column.columnDef.header, h.getContext())}</span>}
      {(() => {
        const field = filterFields.find(f => f.origin === 'column' && f.id === h.column.id);
        if (!field) return null;
        const funnel = <HeaderFunnel field={field} lang={lang} limit={columnFilters.limit} check={fieldCheck(field, columnFilters.filters, filterFields, p.urlState?.validate)} active={columnFilters.filters.find(f => f.id === field.id)} onApply={next => droppedNote.change(field, next)} />;
        return hold ? <TransientOverlayScope active={!hold.withholding}>{funnel}</TransientOverlayScope> : funnel;
      })()}
      {h.column.id === '_action' && p.showRowActionOverflowCue && fade.right &&
        <span data-table-more-right="" aria-hidden className="pointer-events-none absolute right-full top-1/2 -translate-y-1/2 rounded-sm bg-surface-sunken text-text-secondary">
          <ChevronRight className="size-4" />
        </span>}
      {/* #239: an always-visible 1px divider with an 8px grab area; double-click restores the default width. */}
      {h.column.getCanResize() && <div ref={resize.handleRef} aria-hidden data-column-resizer onPointerDown={resize.recordPointer} onMouseDown={event => resize.start(h, event)} onTouchStart={event => resize.start(h, event)} onDoubleClick={event => { event.preventDefault(); h.column.resetSize(); }} className="group/resize absolute right-0 top-0 flex h-full w-2 cursor-col-resize touch-none justify-end">
        <span className={cn('h-full w-px', resize.activeColumn === h.column.id ? 'bg-accent-primary' : 'bg-border-subtle group-hover/resize:bg-accent-primary')} />
      </div>}
    </div>;
  })}</div>);

  const keepBody = hold?.keepBody ?? false;
  const withholding = hold?.withholding ?? false;
  const rowCount = groupedItems || p.externalPagination || withholding ? -1 : total + headerRowCount;
  const loadingBars = withholding ? Math.min(DEFAULT_LOADING_BARS, pageSize) : DEFAULT_LOADING_BARS;
  const skeleton = visibleResult !== null ? undefined : <div ref={keepBody ? skeletonRef : undefined} data-table-held-loader={keepBody || undefined}
    className={cn('space-y-2 p-3', keepBody && 'sticky')} aria-hidden>
    {Array.from({ length: loadingBars }, (_, i) => <Skeleton key={i} className="h-5" />)}
  </div>;
  const placeholderNode = keepBody
    ? <div ref={placeholderRef} data-table-held-body className="relative overflow-clip" aria-hidden>{skeleton}</div>
    : skeleton;

  // Keep one busy wrapper across the outcome/rows switch, matching QueryView.
  const content =
    <div aria-busy={loading} className={p.fill ? 'flex min-h-0 flex-col' : undefined}>
    {p.onRowOpen && <span id={rowOpenHintId} hidden>{m('tableRowOpenHint')}</span>}
    {showOutcome && !grid ? outcomeContent :
      // eslint-disable-next-line shadcn/no-inline-styles -- viewport max height comes from the height prop or the measured page fit at runtime
      <div ref={viewportRef} data-table-auto-fit={p.height === undefined && !p.fill ? '' : undefined} tabIndex={0} aria-label={SCROLLPORT_LABEL[lang]} className={cn('scrollbar-panel overflow-auto border-t border-border-subtle [overflow-anchor:none]', p.fill && 'min-h-0', chainWheel ? 'overscroll-auto' : 'overscroll-contain')} onScroll={() => updateFade()} {...(grid ? cellNavigation.focusHandlers : {})} style={{ maxHeight: p.height ?? (p.fill ? undefined : fitCap ?? ROW_AREA_FALLBACK) }}>
        {showOutcome ? outcomeContent :
        // eslint-disable-next-line shadcn/no-inline-styles -- table width is the total column size computed at runtime
        <div ref={pan.ref} role={grid ? 'grid' : 'table'} aria-label={p.ariaLabel} aria-multiselectable={(grid && (hasOutputs || selectable)) || undefined} aria-rowcount={rowCount} aria-busy={loading} className={cn('min-w-full', pan.groups.size > 0 && 'group/pan-table')} style={{ width: tableWidth }}>
          <VirtualRows count={items.length} getKey={rowKey} scrollElement={viewport} rowHeight={rowHeight} handle={rowsHandle} bodyRef={hold ? bodyRef : undefined}
            onLayout={onGridLayout}
            renderHeader={mounted => <div ref={hold ? headerRef : undefined} role="rowgroup" data-table-sticky-rows={grid ? true : undefined} className="sticky top-0 z-[5]">
              {columnHeaders}
              {pinnedRow && dataRow(pinnedRow, tabStopsFor(mounted))}
            </div>}
            placeholder={placeholderNode}
            renderItems={(mountedItems, measure, mounted) => {
              const tabStops = tabStopsFor(mounted);
              return mountedItems.map(item => {
              const entry = itemAt(items, item.index);
              if (entry.kind === 'group') {
                // Layout from the DISPLAYED order (left-pinned, centre, right-pinned — as header and row cells): the leading label cell stops before the first subtotal column, so every subtotal stays under its own column.
                const displayed = [...table.getLeftVisibleLeafColumns(), ...table.getCenterVisibleLeafColumns(), ...table.getRightVisibleLeafColumns()];
                const subtotalIds = new Set(p.columns.filter(c => c.subtotal).map(c => c.id));
                const { leading, trailing, leadSubtotal } = groupHeaderLayout<Column<T>>(displayedUnits(displayed, c => inWidthGroup(c.id) ? paths.get(c.id) : undefined), c => c.getIsPinned() === 'right', subtotalIds);
                return <div role="row" key={entry.key} ref={measure} data-index={item.index} data-group-row={entry.group.key} aria-rowindex={item.index + headerRowCount + 1}
                  // eslint-disable-next-line shadcn/no-inline-styles -- row offset is the virtual item position computed at runtime
                  className="group absolute left-0 top-0 flex w-full" style={{ transform: `translateY(${item.start}px)` }}>
                  <GroupHeaderCells lang={lang} item={entry} onToggle={() => toggleGroup(entry.group.key)}
                    cellClassName={cn(cellBase, 't-body border-b border-border-subtle bg-surface-sunken')} labelClassName="t-body"
                    lead={{ style: { width: displayedSize(leading), flexShrink: 0 }, span: leading.length, stickyLeft: displayedSize(table.getLeftVisibleLeafColumns()), subtotal: leadSubtotal ? { id: leadSubtotal.id } : undefined }}
                    leadingCells={hasColumnGroups ? leading.map(c => ({ id: c.id, subtotal: subtotalIds.has(c.id), style: cellStyle(c), className: cn(lineClass(c.id), c.getIsPinned() === 'right' && pinEdge) })) : undefined}
                    renderCells={(cells, render) => renderCells(cells, cell => {
                      const column = table.getColumn(cell.id);
                      if (!column) throw new TypeError(`Missing displayed column ${cell.id} for group header`);
                      return column;
                    }, render)}
                    trailing={trailing.map(c => ({ id: c.id, subtotal: subtotalIds.has(c.id), style: cellStyle(c), className: cn(lineClass(c.id), c.getIsPinned() === 'right' && pinEdge) }))} />
                </div>;
              }
              return dataRow(entry.row, tabStops, item, measure);
            });
            }} />
        </div>}
      </div>}
    </div>;
  const parent = useContext(HeldScrollContext);
  const owner = useMemo(() => parent ? new ScrollOwner(viewport, parent, 'viewport') : null, [viewport, parent]);
  if (!hold && !owner) return content;
  const geometry = {
    hold, result: hold?.result ?? visibleResult, contextIdentity, viewport,
    headerRef, bodyRef, placeholderRef, skeletonRef,
  };
  if (owner) return <ComposedTableViewport {...geometry} owner={owner}>{content}</ComposedTableViewport>;
  return <TableHoldGeometry {...geometry} owner={null}>{content}</TableHoldGeometry>;
}
