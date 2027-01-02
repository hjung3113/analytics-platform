import * as React from 'react';
import { cn } from '../utils/cn.js';
import { FACT, FACT_LINE_CLIP, FACT_LINE_PULL } from './FactLine.js';
import { isRowPress } from './row-interaction.js';
import { RowSelectionBar } from './RowSelectionBar.js';

type ListTableBreakpoint = '2xl' | '4xl';

export interface ListTableColumn {
  id: string;
  label: string;
  /** Static grid placement classes for the heading and its cells. */
  placement?: string;
  /** When the heading and column-only cells become visible. Use 'never' for a fact group with no visible heading. A column-only cell hidden below this width, every cell on the lower line and every fact group are for read-only content; place controls in a "column" cell visible at every width, outside the lower line. */
  columnAt?: ListTableBreakpoint | 'never';
}

// These complete utilities are scanned at build time. A named query resolves against the nearest ListTable.
const atWidth = {
  '2xl': {
    showColumn: 'sr-only @2xl/list-table:not-sr-only',
    unwrap: '@2xl/list-table:contents',
    factAsColumn: '@2xl/list-table:block @2xl/list-table:pl-0 @2xl/list-table:before:hidden',
    separateFacts: '@2xl/list-table:block @2xl/list-table:overflow-x-clip',
    pullFacts: '@2xl/list-table:-ml-3 @2xl/list-table:block',
  },
  '4xl': {
    showColumn: 'sr-only @4xl/list-table:not-sr-only',
    unwrap: '@4xl/list-table:contents',
    factAsColumn: '@4xl/list-table:block @4xl/list-table:pl-0 @4xl/list-table:before:hidden',
    separateFacts: '@4xl/list-table:block @4xl/list-table:overflow-x-clip',
    pullFacts: '@4xl/list-table:-ml-3 @4xl/list-table:block',
  },
};

function columnVisibility(at: ListTableColumn['columnAt']) {
  if (at === 'never') return 'sr-only';
  return at === undefined ? undefined : atWidth[at].showColumn;
}

interface TableLayout {
  id: string;
  columns: readonly ListTableColumn[];
  columnIndex: ReadonlyMap<string, number>;
  openColumn: string | undefined;
  grid: string;
  rowBox: string;
}

const TableContext = React.createContext<TableLayout | null>(null);
interface RowLayout {
  id: string;
  opener?: {
    labelledBy: string | undefined;
    ref: React.Ref<HTMLButtonElement>;
    open: () => void;
  };
}

const RowContext = React.createContext<RowLayout | undefined>(undefined);
const LowerLineContext = React.createContext<ListTableBreakpoint | undefined>(undefined);

function useTableLayout() {
  const layout = React.useContext(TableContext);
  if (layout === null) throw new Error('ListTable parts must be rendered within a ListTable.');
  return layout;
}

interface ListTableProps {
  label: string;
  /** Pass the loading row group's name while loading. */
  busyLabel?: string | undefined;
  columns: readonly ListTableColumn[];
  /** Title column for rows with onSelect. The cell holds the button, which shares the row's accessible name. Each title cell must be visible at every width and contain only plain title text. Neither the cell nor its column placement may set CSS positioning. */
  openColumn?: string;
  /** Complete grid track utilities, including any named container variants. */
  gridClassName: string;
  rowSize?: 'two-line' | 'one-line';
  /** Keeps the column headings for a screen reader and draws none, for a narrow list whose cells say what they are. */
  hideHeadings?: boolean;
  /** The group that holds the rows and nothing else, for what acts on the rows together, such as `useListMotion({ scroller: 'ancestor' })`. */
  bodyRef?: React.Ref<HTMLDivElement>;
  'data-testid'?: string;
  children: React.ReactNode;
}

/** An operational list with aligned headings and cells that can move onto a lower line at narrower widths. */
export function ListTable({
  label, busyLabel, columns, openColumn, gridClassName, rowSize = 'two-line', hideHeadings = false, bodyRef, 'data-testid': testId, children,
}: ListTableProps) {
  const id = React.useId();
  const layout = React.useMemo<TableLayout>(() => {
    const columnIndex = new Map<string, number>();
    columns.forEach(({ id: key }, index) => {
      if (columnIndex.has(key)) throw new Error(`ListTable has a duplicate column id: ${key}`);
      columnIndex.set(key, index);
    });
    if (openColumn !== undefined) {
      const index = columnIndex.get(openColumn);
      if (index === undefined || columns[index]?.columnAt !== undefined) {
        throw new Error('ListTable openColumn must name a declared column visible at every width.');
      }
    }
    return {
      id,
      columns,
      columnIndex,
      openColumn,
      grid: cn('grid w-full items-center gap-x-3 px-5', gridClassName),
      rowBox: cn(
        'relative content-center gap-y-0.5 border-b border-border-row',
        rowSize === 'one-line' ? 'min-h-row-compact py-1.5' : 'min-h-row-default py-2.5',
      ),
    };
  }, [id, columns, openColumn, gridClassName, rowSize]);

  return (
    <TableContext.Provider value={layout}>
      <div role="table" aria-label={label} className="@container/list-table bg-surface-card" data-testid={testId}>
        <div role="rowgroup" className={hideHeadings ? 'sr-only' : undefined}>
          <div role="row" className={cn(layout.grid, 'relative border-b border-border-subtle bg-surface-sunken py-2 text-xs font-semibold text-text-secondary')}>
            {columns.map(({ id: column, label: heading, placement, columnAt }, index) => (
              <span
                key={column}
                role="columnheader"
                id={`${id}-${index}`}
                className={cn(columnVisibility(columnAt), columnAt !== 'never' && placement) || undefined}
              >
                {heading}
              </span>
            ))}
          </div>
        </div>
        <div ref={bodyRef} role="rowgroup" aria-label={busyLabel ?? label}>
          <LowerLineContext.Provider value={undefined}>{children}</LowerLineContext.Provider>
        </div>
      </div>
    </TableContext.Provider>
  );
}

interface ListTableRowProps {
  /** Omit for a plain row. */
  onSelect?: (() => void) | undefined;
  selected?: boolean;
  /** Defaults to all columns in order. Omit a part for an empty value or use includeLabel=false for a self-describing value. */
  name?: readonly { column: string; includeLabel?: boolean }[];
  selectionBarTestId?: string;
  className?: string;
  'data-testid'?: string;
  children: React.ReactNode;
}

/** The focus ref points to the opener for a pressable row and the row element for a plain row. */
export const ListTableRow = React.forwardRef<HTMLElement, ListTableRowProps>(function ListTableRow({
  onSelect, selected = false, name, selectionBarTestId, className, 'data-testid': testId, children,
}, ref) {
  const { id: tableId, columns, columnIndex, openColumn, grid, rowBox } = useTableLayout();
  const id = React.useId();
  const openerRef = React.useRef<HTMLButtonElement>(null);
  const setOpener = React.useCallback((button: HTMLButtonElement | null) => {
    if (button === null) return;
    if (openerRef.current !== null) {
      throw new Error('ListTable rows can render only one openColumn cell.');
    }
    openerRef.current = button;
    const cleanup = typeof ref === 'function' ? (ref as React.RefCallback<HTMLElement>)(button) : undefined;
    if (ref && typeof ref !== 'function') ref.current = button;
    return () => {
      openerRef.current = null;
      if (typeof cleanup === 'function') cleanup();
      else if (typeof ref === 'function') ref(null);
      else if (ref) ref.current = null;
    };
  }, [ref]);
  const pressable = onSelect !== undefined;
  if (pressable && openColumn === undefined) {
    throw new Error('ListTable rows with onSelect require an openColumn on the table.');
  }
  const nameParts = name ?? columns.map((column) => ({ column: column.id, includeLabel: true }));
  const labelledBy = nameParts.flatMap(({ column, includeLabel = true }) => {
    const index = columnIndex.get(column);
    if (index === undefined) throw new Error(`ListTable row name uses an undeclared column: ${column}`);
    const valueId = pressable && column === openColumn ? `${id}-${index}-title` : `${id}-${index}`;
    return includeLabel ? [`${tableId}-${index}`, valueId] : [valueId];
  }).join(' ') || undefined;
  const opener = pressable ? {
    labelledBy,
    ref: setOpener,
    open() {
      openerRef.current?.focus({ preventScroll: true });
      onSelect();
    },
  } : undefined;

  return (
    <RowContext.Provider value={opener ? { id, opener } : { id }}>
      <div
        ref={pressable ? undefined : ref as React.Ref<HTMLDivElement>}
        role="row"
        aria-labelledby={labelledBy}
        aria-selected={pressable ? selected : undefined}
        data-list-row=""
        data-selected={pressable && selected ? '' : undefined}
        data-testid={testId}
        tabIndex={pressable ? undefined : -1}
        onClick={opener ? (event) => {
          if (isRowPress(event, { plainClickOnly: true })) opener.open();
        } : undefined}
        className={cn(
          grid, rowBox,
          'focus-visible:-outline-offset-2',
          pressable && 'cursor-pointer text-left',
          pressable && (selected ? 'bg-surface-row-selected' : 'hover:bg-surface-row-hover'),
          className,
        )}
      >
        {pressable && selected && <RowSelectionBar data-testid={selectionBarTestId} />}
        {children}
      </div>
    </RowContext.Provider>
  );
});

export function ListTableLowerLine({
  until, className, children,
}: { until: ListTableBreakpoint; className?: string; children: React.ReactNode }) {
  const enclosingLine = React.useContext(LowerLineContext);
  const enclosingWidth = enclosingLine === undefined ? undefined : atWidth[enclosingLine];
  const { unwrap } = atWidth[until];
  return (
    <LowerLineContext.Provider value={until}>
      <div className={cn(
        'col-span-full row-start-2 text-xs',
        enclosingWidth ? cn('inline', enclosingWidth.separateFacts) : FACT_LINE_CLIP,
        unwrap,
        className,
      )}>
        <div className={cn(enclosingWidth ? cn('inline', enclosingWidth.pullFacts) : FACT_LINE_PULL, unwrap)}>
          {children}
        </div>
      </div>
    </LowerLineContext.Provider>
  );
}

interface ListTableCellProps {
  column: string;
  /** A column-only cell, a single fact that becomes a column, or a group of Fact elements. Column-only cells hidden at a narrower width, cells on the lower line and "facts" cells anywhere are for read-only content: each clips a control's focus ring. Place controls in a "column" cell visible at every width, outside the lower line. */
  layout?: 'column' | 'fact' | 'facts';
  textSize?: 'inherit' | 'small';
  className?: string;
  children?: React.ReactNode;
}

export function ListTableCell({ column, layout = 'column', textSize = 'inherit', className, children }: ListTableCellProps) {
  const { columns, columnIndex, openColumn } = useTableLayout();
  const row = React.useContext(RowContext);
  const lowerLine = React.useContext(LowerLineContext);
  const index = columnIndex.get(column);
  const declaration = index === undefined ? undefined : columns[index];
  if (declaration === undefined) throw new Error(`ListTable cell uses an undeclared column: ${column}`);
  const { placement, columnAt } = declaration;
  const cellId = row === undefined ? undefined : `${row.id}-${index}`;
  const opener = column === openColumn ? row?.opener : undefined;
  const titleId = opener === undefined ? undefined : `${cellId}-title`;
  if (opener && (layout !== 'column' || lowerLine !== undefined)) {
    throw new Error('ListTable openColumn cells must use column layout outside the lower line.');
  }
  let content = children;
  let classes: string;
  switch (layout) {
    case 'column':
      classes = cn(className, columnAt !== 'never' && columnVisibility(columnAt), placement);
      break;
    case 'fact': {
      const factWidth = columnAt === undefined || columnAt === 'never' ? undefined : atWidth[columnAt];
      classes = cn(FACT, factWidth?.factAsColumn, className, placement);
      break;
    }
    case 'facts': {
      const factsWidth = lowerLine === undefined ? undefined : atWidth[lowerLine];
      classes = cn('row-meta text-xs', className, factsWidth ? cn('inline', factsWidth.separateFacts) : FACT_LINE_CLIP, placement);
      content = <div className={factsWidth ? cn('inline', factsWidth.pullFacts) : FACT_LINE_PULL}>{children}</div>;
      break;
    }
  }
  return (
    <div role="cell" id={cellId} aria-labelledby={titleId} className={cn(textSize === 'small' && 'text-xs', classes) || undefined}>
      {opener ? (
        <>
          <div id={titleId} aria-hidden="true" className="contents">{content}</div>
          {/* The row's bottom border sits outside the button's absolute containing block. */}
          <button
            ref={opener.ref}
            type="button"
            aria-labelledby={opener.labelledBy}
            className="pointer-events-none absolute inset-x-0 top-0 -bottom-px focus-visible:-outline-offset-2"
            onKeyDown={(event) => { if (event.key === 'Enter' && event.repeat) event.preventDefault(); }}
            onClick={(event) => { if (!event.defaultPrevented) opener.open(); }}
          />
        </>
      ) : content}
    </div>
  );
}

export function ListTableLoadingRow({ children }: { children: React.ReactNode }) {
  const { grid, rowBox } = useTableLayout();
  return (
    <RowContext.Provider value={undefined}>
      <div role="row" aria-busy="true" className={cn(grid, rowBox)}>{children}</div>
    </RowContext.Provider>
  );
}
