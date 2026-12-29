import { usePanelPreview } from '../workspace/panelPreview';
import { useCompactPageDensity } from '../pageDensity';
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useId, type CSSProperties, type ReactNode } from 'react';
import { getCoreRowModel, useReactTable, type ColumnDef, type ColumnPinningState } from '@tanstack/react-table';
import type { VirtualRowsHandle } from './VirtualRows';
import { ActiveRow, CellSelection, TableBody, type CellTabStops } from './TableBody';
import { TablePager, useTablePager } from './TablePager';
import { TableResultSummary } from './TableResultSummary';
import { Loader2 } from 'lucide-react';
import { useI18n, useMessages } from '@ap/kernel';
import { TABLE_MESSAGES } from './messages';
import { useEndpointWatchSnapshot, useHostPlatformSelector, useScreenSessionGeneration } from '@ap/kernel/host';
import { formatNumber, isStoredColumnGroups, MAX_COLUMN_GROUPS, MAX_GROUP_BASIS_LENGTH, MAX_GROUP_ID_LENGTH, MAX_GROUP_MEMBERS } from '@ap/contracts';
import { useSavedTableState } from './SavedTableState';
import type { ApiResponse, Capability, ColumnFilter, ColumnFilterSpec, ContextKey, GroupedPageResult, MatrixCell, PageQuery, PageResult, PageSort, TableQuery } from '@ap/contracts';
import { Button, Checkbox, ToolbarSearchSizeProvider, TransientOverlayScope, cn } from '@ap/ui';
import { AnalysisSectionContext } from '../archetypes/AnalysisSectionContext';
import { toColumnDef, toGroupedColumnDefs } from './columnDef';
import { uniformBadgeColumns } from './columnPresentation';
import { DEFAULT_COLUMN_WIDTH, MIN_COLUMN_WIDTH, MAX_COLUMN_WIDTH, renderedWidth, defaultColumnWidth } from './columnSizing';
import { columnGroupBasis, columnGroupErrors, displayedUnits, displayedWidth, effectiveColumnGroups, type StoredColumnGroups } from './columnGroups';
import { materializeColumnGroups, setColumnGroupWidth } from './columnGroupEdits';
import { useColumnGroupEditor, useColumnGroupResize } from './ColumnGroupEditor';
import { columnGroupModel, useColumnGroupLayout } from './useColumnGroupLayout';
import { DataTrustIndicatorContent } from '../state/DataTrustIndicator';
import { useElementSize } from '../state/useElementSize';
import { hasDeclaredEmptyText, OutcomeContent } from '../StateView';
import { useSharedOutcomeNotice } from '../filters/OutcomeScope';
import { useEmbeddedChrome, useInWorkspacePanel } from '../workspace/panelContext';
import { useTableFit } from './tableFit';
import { ACTION_COLUMN_WIDTH, SCROLL_EDGE_TOLERANCE, actionColumnMode } from './actionColumnMode';
import { useToolbarBand } from './toolbarBand';
import { groupedOrder, groupedPins } from './columnOrder';
import { useColumnPreferences } from './useColumnPreferences';
import { usePagedRows } from './usePagedRows';
import { usePreviewTableUrlState, useTableSortAndFilters, useTableView } from './useTableView';
import { useTableContextKey, useTableContextState } from './useTableContextState';
import { rowsPassingFilters, useRowsSource } from './useRowsSource';
import { useColumnFilters } from './columnFilters';
import { resolveFilterFields, type ExactTextFilterChoices, type InstantEntry, type TableFilterField } from './filterFields';
import type { FilterValueCheck } from './tableFilterUrl';
import { FilterLine, useDroppedNote } from './filterLine';
import { useTableTransfer } from './useTableTransfer';
import { useKnownSelection, useTableSelection, type TableExportRequest, type TableSelection } from './useTableSelection';
import { SelectAllBar } from './selectAllBar';
import { RowLock, SelectionBar } from './selectionBar';
import { buildGroupedItems, groupKeyOf } from './rowGroups';
import { collapsedControls, TableToolbar, ToolbarDescription, ToolbarTitle } from './tableToolbar';
import { BASE_ROW_HEIGHT, DENSE_ROW_HEIGHT, TABLE_SIZE_STEPS, useTableSize } from './tableSize';
import { rowInView, useRevealRow } from './useRevealRow';
import { useRegisterPageBound } from '../pageFlow';
import { type MatrixCellTone } from '../matrix/tones';
import { useTableCellNavigation } from './useTableCellNavigation';
import { TableAnalysisOutputs } from './TableAnalysisSelection';
import { itemAt } from '../itemAt';

export type { GroupedPageResult, PageGroup, PageQuery, PageResult } from '@ap/contracts';
export { sortAndPage } from '@ap/contracts';
export type { TableFilterField } from './filterFields';
export type { TableExportParams, TableExportRequest, TableSelection } from './useTableSelection';

/** Read by the stable `_select` header renderer from `table.options.meta`. */
type SelectionMeta = { headerState: 'all' | 'partial' | null; clear: () => void; withholding: boolean; lockReason: (row: unknown) => string | null; rowLabel: (row: unknown, id: string) => string };
export { exportScopeIds, tableExportParams } from './useTableSelection';

/** A data cell of the table's cell selection: the same coordinate as TreeMatrix's `MatrixCell` (#2549). */
export type TableCell = MatrixCell;

export type PlatformColumnGroup = {
  label: string;
  /** Opt-in px at the normal table size. Top-level only; clips/pans wide content and stretches narrow members to fill. */
  width?: number;
};

/** §15 domain-owned column shape (#160): what menus declare; the TanStack `ColumnDef` conversion lives in the internal `columnDef.ts`, which index.ts does not export. */
export type PlatformColumn<T> = {
  /** Stable id = server sort field = column-preference key = URL sort value. A sortable column's id must be a server sort field; display-only columns set `sortable: false`. */
  id: string;
  /** Header text and the column-menu label. */
  header: string;
  /** Full header text when the displayed label abbreviates the column identity. */
  headerLabel?: string;
  /** Initial left pin. A saved user pin list takes precedence, including an empty list. */
  initialPin?: 'left';
  /** Full cell surface tone. Provide equivalent text for any meaning conveyed by colour. */
  cellTone?: (row: T) => MatrixCellTone | undefined;
  /** Accessible name of the data cell. Default: its rendered content. */
  cellLabel?: (row: T) => string;
  /** Exclude this column from roving cell selection, for example a row identity or control. */
  selectableCell?: false;
  /** Column-group id path, outer → inner. Absent = not grouped. */
  columnGroup?: readonly string[];
  /** Sort/default display value; default `(row as Record<string, unknown>)[id]`. */
  value?: (row: T) => unknown;
  /**
   * Display; default String(value) ('' for null/undefined). For `longText`, the SDK renders a non-empty string accessor
   * with truncation in place of this renderer unless `isCellEmpty` marks the cell empty. A known uniform, non-empty badge uses a string
   * `exportValue`, the matching enum option label, or the stringified accessor value, in that order.
   */
  cell?: (row: T) => ReactNode;
  size?: number;
  /** Display defaults. Inferred from a number or instant filter when omitted. */
  cellKind?: 'number' | 'instant' | 'instant-seconds' | 'badge' | 'longText' | 'text';
  /** Mute a consumer-rendered empty value while retaining its display label. */
  isCellEmpty?: (row: T) => boolean;
  /** A declared set output; the cell's value accessor returns the string in that output's dimension. */
  analysisSelectionOutput?: { panelId: string; key: string };
  /** Numeric: right aligned + tabular. */
  align?: 'right';
  /** Default true. Only for columns whose id is a server sort field; display-only columns set `false`. */
  sortable?: boolean;
  /** Default true. */
  hideable?: boolean;
  /** Default true; false keeps a column on screen but out of exports. */
  exportable?: boolean;
  /**
   * Export value (#173, 06 §15): export shows what the screen shows. A column whose cell turns a code into a
   * label or formats a time gives the same text here; numeric columns return `number`. Without it the export
   * uses `value ?? row[id]`, and an object/array/Date there is a dev-time error asking for `exportValue`.
   */
  exportValue?: (row: T) => string | number | boolean | null;
  /**
   * Opt-in column filter (#556b, ADR-0104): the header gets a filter button and the table sends the user's `ColumnFilter`
   * to `loadPage` (`query.filters`) and `export.rows`. The id is the server field; the server applies the filter.
   */
  filter?: ColumnFilterSpec;
  /** Display only (ADR-0105): this column's filter button sits on the filter line (a chip once set). Needs `filter`. A number is the pinned position (1 first); `true` keeps column order after the numbered ones. */
  filterPinned?: boolean | number;
  /** Display only: the field name in the filter line, editor and XLSX 조회 정보; default = `header`. */
  filterLabel?: string;
  /** Labeled choices for an exact text condition. Receives only the current table page. The URL continues to store the exact text value. */
  filterChoices?: (rows: readonly T[]) => ExactTextFilterChoices;
  /** Display/entry only, `instant` filters: the time zone and precision of the editor's date-time inputs (`InstantEntry`). Default: browser zone, minutes. */
  filterEntry?: InstantEntry;
  /** Options read for this column's filter. See `TableFilterField.optionsAnswer`. */
  filterOptionsAnswer?: TableFilterField['optionsAnswer'];
  /**
   * Opt-in row groups (#556d, ADR-0104): the toolbar offers 「그룹」 with this column; choosing it sends `groupBy: <id>` to `loadPage`,
   * and the server answers rows ordered by group plus `groups` describing the whole filtered result. The id is the server field.
   */
  groupable?: boolean;
  /**
   * Display only: a group header shows the server's result-wide `PageGroup.subtotals[id]` under this column. The server computes it;
   * declare it only for a column whose reaggregation is `sum` (ADR-0082) — never for a ratio, average or `none` column.
   */
  subtotal?: boolean;
};
const SELECT_COLUMN_SIZE = 40;
export type TableUrlState = {
  /** 1-based; null = default page 1 (key omitted). */
  page: number | null;
  /** What the header shows; empty = unsorted. */
  sorting: PageSort[];
  /** User sort/page gestures, and `clamp` when a successful response is past the last page (#314). The page owns the URL keys and its own resets (§6.1). */
  onChange: (next: { page: number | null; sorting: PageSort[]; filters?: ColumnFilter[] }, reason: 'user' | 'reset' | 'clamp') => void;
  /**
   * Opt-in (ADR-0105): the page holds the column-filter conditions in its URL page state (`useTableUrlState(..., { filters })`).
   * Given, the table shows and edits THESE conditions (a change calls `onChange` with the new list and page 1) and its internal
   * filter state is unused; absent, the table keeps its own state as before. The table never knows the key name.
   */
  filters?: ColumnFilter[];
  /** The page's value check (`useTableUrlState(..., { filters: { validate } })`): the filter editor refuses a draft the address would refuse, inline. */
  validate?: FilterValueCheck;
};

/** Server-shaped page read of the `loadPage` input: returns the §19 envelope. */
export type TableLoadPage<T> = (query: TableQuery, signal: AbortSignal) => Promise<ApiResponse<GroupedPageResult<T>>>;

/**
 * A selection the page owns, with its bar below the rows. Column filters, sort and page changes keep it; a Context, session, `filterKey`
 * or withholding change empties it, and an id that left `rows` or whose row became locked is dropped. Each of these arrives through
 * `onChange`, and the table already treats those ids as unselected in the same render.
 */
export type TableRowSelection = {
  selectedIds: readonly string[];
  onChange: (selectedIds: string[]) => void;
  /**
   * What the page puts in the bar at the bottom of the card, e.g. a `BatchActionBar`. The table adds the count, how many selected rows the
   * column filters hide, «보이는 항목만 남기기» and «선택 해제». Send only the ids given here. It is called and stays mounted with an empty
   * selection too, so a result or an undo can stay; return `null` for nothing. A Context or session change mounts it anew.
   * `hiddenCount` is the count the bar shows, for a page that repeats it, e.g. in a confirmation.
   */
  bar: (selectedIds: string[], context: { hiddenCount: number }) => ReactNode;
};

type TableBaseProps<T> = {
  title: ReactNode;
  /** The page already shows the title: keep h2 screen-reader only; without quick search merge filters/results into the toolbar. Panels keep their existing layout. Default false. */
  hideTitle?: boolean;
  /** Compact frame. Share the title and result summary band, group table actions under Table settings, and omit the built-in pager for a single page. With externalPagination, the caller supplies controls only when navigation is available. Default false. */
  compact?: boolean;
  /** `dense`: rows start from 28px instead of 32px with 12px side padding, for a table beside a chart. The reader's table size still
   *  applies: 24px, 28px or 36px. Default: the standard baseline. */
  rowSize?: 'dense';
  /** Visible description below the compact toolbar and before the table body. Wraps as needed. Omit to keep the existing frame. Ignored outside compact mode. */
  compactDescription?: ReactNode;
  /** The page supplies the toolbar, result summary and column visibility. Unspecified columns are visible. */
  pageOwnedToolbar?: { columnVisibility?: Readonly<Record<string, boolean>> };
  /** Controlled selection. Providing onSelectCell enables grid navigation for displayed data cells. */
  selectedCell?: TableCell | null;
  onSelectCell?: (cell: TableCell) => void;
  /** Activate a data cell on Enter or double click. Requires onSelectCell. */
  onActivateCell?: (cell: TableCell) => void;
  /** Keep this loaded data row first, immediately below the sticky headers. Ignored in row-grouped mode. */
  pinnedRowId?: string | null;
  subtitle?: ReactNode;
  ariaLabel: string;
  columns: PlatformColumn<T>[];
  /** Column-group id → header label. Every id used in a columnGroup path must be here. */
  columnGroups?: Readonly<Record<string, string | PlatformColumnGroup>>;
  /** Opt-in editing of top-level column groups in the Columns popover, persisted with the other column settings. Default false. */
  editableColumnGroups?: boolean;
  /** Opt-in 1px `border-subtle` line between columns in the column-header row and the body (default off: rows are told apart by
   *  row lines only). For dense side-by-side comparisons such as the members of a column group. */
  columnDividers?: boolean;
  getRowId: (row: T) => string;
  /** Accessible name of the row in its checkbox and lock. Default: the row id. */
  getRowLabel?: (row: T) => string;
  /** Identity of page-owned filters (a query the page holds outside the column filters, e.g. a search); a change returns to page 1 and clears row selection. Default `''`: no page-owned filter. */
  filterKey?: string;
  /**
   * Quick search slot (06 §15, node 1217c): the page's search field, rendered in the toolbar line beside the title. The table does not own the
   * query — the page binds it to its page key. SearchInput defaults to toolbar size in this slot.
   */
  search?: ReactNode;
  /**
   * Page controls slot (06 §15, #2299): screen keys outside the table filter model (a view switch, a range) placed in the toolbar line —
   * after the quick search in two bands, before the filter line in the merged band. A compact frame with a visible title places
   * these page controls or actions between the result summary and Table settings. Column conditions stay in `filterFields` (ADR-0105).
   * The controls wrap. Default: none.
   */
  pageControls?: ReactNode;
  rowAction?: (row: T, context: { compact: boolean }) => ReactNode;
  /** Add a chevron to the pinned row-action header's fade while more columns can scroll into view to its right. */
  showRowActionOverflowCue?: boolean;
  /** Bulk actions for an explicit id selection. Hidden while a `selectAllResults` selection covers the whole result — use `bulkSelectionActions` for that. */
  bulkActions?: (selectedIds: string[]) => ReactNode;
  /** Bulk actions for either selection kind (renders in `ids` and `all` mode, after `bulkActions`). The second argument carries active column filters and sorting; the menu supplies its own Context/page filters. Existing one-argument callbacks remain valid. Without it, an `all` selection shows no bulk action. */
  bulkSelectionActions?: (selection: TableSelection, query: { filters: ColumnFilter[]; sorting: PageSort[] }) => ReactNode;
  /** Table-owned export and copy. Omit to make the table un-exportable. */
  export?: TableExportOptions<T>;
  activeRowId?: string | null;
  /**
   * Bring this row into view when the id changes, e.g. the row of a bar pressed in a chart beside the table. Once per id: `null` in between
   * asks for the same row again. A row already in view does not move. With `rows` the table also goes to the row's page (the address is
   * replaced); it opens the collapsed group that holds the row. A row that filters hide, or that a server page lacks, does nothing.
   * Focus, selection and the active row stay as they are, unless the page change removes the focused row.
   */
  revealRowId?: string | null;
  /** Passively emphasize rows by getRowId. Omit to leave all row surfaces at their defaults. */
  highlightedRowIds?: readonly string[];
  /**
   * Opt-in: rows for which this returns true read as secondary. Their data cells take `text-text-muted` at rest and
   * `text-text-secondary` while hovered, selected or active (muted text fails contrast on those surfaces, root DESIGN.md, Allowed foreground/surface pairs);
   * `_select`/`_action` cells and content with its own colour class (badges, links) are untouched, the row gets
   * `data-muted="true"`. Visual only: selection, focus, row action and export are unchanged, so the meaning (e.g. 비활성)
   * must also sit in a visible cell such as a status badge. Default absent = no row is muted.
   */
  isRowMuted?: (row: T) => boolean;
  /**
   * Opt-in: a row with a reason cannot be selected. A lock that says the reason takes the place of its checkbox, the page checkbox skips it,
   * and it leaves the selection when it becomes locked. Not with `selectAllResults`: the table cannot know the locked rows of pages it
   * has not read, so a whole-result selection would include them.
   */
  rowLockReason?: (row: T) => string | null | undefined;
  /**
   * Opt-in: open a row by a plain click on it or Enter on the focused row; mark the open one with `activeRowId`. Clicks on controls, the select
   * and action cells, and the end of a text selection are left alone. Not with `onSelectCell`, where the click and Enter belong to the cell.
   */
  onRowOpen?: (row: T) => void;
  /** Opt-in: the page owns the selection and gets one bar below the rows. Needs `rows` without `externalPagination`: only then the table can tell a filtered row from a missing one. Replaces `bulkActions`. */
  rowSelection?: TableRowSelection;
  preferenceKey: string;
  pageSize?: number;
  /** Short, localized inline content after the SDK-owned count for the displayed offset result. */
  resultSummaryText?: ReactNode;
  /** Hide result text that wraps or adds a row to the result band when it repeats the applied page Context. */
  resultSummaryTextRepeatsPageContext?: boolean;
  /** Optional keyset/externally paged surface: summary and previous/next controls are owned by the caller.
   * `loadPage` returns the current chunk; no result-wide total is claimed. Default keeps offset pagination. */
  externalPagination?: { summary: ReactNode; controls: ReactNode };
  /** Maximum row-area height; default fits the page (content height, up to the room left on the page, never under 240px). */
  height?: number;
  /** Use the parent flex height budget instead of the page-fit cap; short tables keep their intrinsic height. Default false. Explicit height still caps the row area. */
  fill?: boolean;
  /** The empty result's action. Absent: while column filters are applied the table offers `조건 초기화` (clears them); with none applied there is no button. A passed node replaces that default. */
  emptyAction?: ReactNode;
  /** Extra empty-result recovery alongside the existing default or custom action. */
  additionalEmptyAction?: ReactNode;
  /**
   * The read's own sentence for an answered zero-row result (for example «등록된 지표가 없습니다.»).
   * It replaces the generic title and body, drops the folded trace and keeps the result out of a shared banner.
   * A cause the source confirmed still wins. Omitted: the generic empty state.
   */
  emptyText?: string;
  /** An optional next-step line below `emptyText`. */
  emptyBody?: string;
  /** Filterable fields that are not columns (ADR-0105). Ids are unique across columns and these fields; the filter line renders when there is at least one filterable field. */
  filterFields?: TableFilterField[];
  /** Controlled sort/page (§6.1 page keys). Omit to keep today's internal state. The table never knows URL key names. */
  urlState?: TableUrlState;
};

export type TableExportOptions<T> = {
  /**
   * Table-owned export (#173, 06 §15): the menu only says how to read the rows to export from the server — permission/
   * Scope/limits re-checked per request. `sorting` is the table's active sort, so
   * the export follows the screen's order (#173 UX P2-6).
   */
  rows: (request: TableExportRequest, signal: AbortSignal) => Promise<ApiResponse<T[]>>;
  /** Menu note appended to the export toast (e.g. cycle-time "page filters apply; not the full KPI population"). */
  note?: string;
  /**
   * Readable page filters for the XLSX "조회 정보" sheet (#173 review P2-3): `[label, value]` pairs as the screen shows
   * them. Omit a pair for an unset filter; the table adds the applied global Context keys itself.
   */
  filterSummary?: readonly (readonly [string, string])[];
  /**
   * The export endpoint's Context declaration (`endpoint.context`, #173 review R-P2-1). The 조회 정보 sheet lists only the
   * global keys — and 기간 — this declaration applies; without it the menu manifest's applied keys are used. Pass it
   * whenever the export endpoint applies fewer keys than the menu (e.g. a catalog whose manifest applies `metric` for
   * another endpoint).
   */
  context?: Readonly<Partial<Record<ContextKey, Capability>>>;
};

/** The data source is one of two exclusive inputs (ADR-0137 names the choice): a server-shaped `loadPage`, or the `rows` the page already holds. */
export type PlatformDataTableProps<T> = TableBaseProps<T> & (
  | {
    /** Server-side sort/page. Returns the §19 envelope; the table renders the outcome taxonomy. */
    loadPage: TableLoadPage<T>;
    /** The endpoints this table's `loadPage` reads. A listed write settling as `ok`, `conflict` or `unknown` changes the snapshot of endpoint IDs and write counts. Changing membership also changes the snapshot. Order and repeats have no effect. The table then reads the same page again, keeping selection and the previous rows while loading. */
    refreshOn?: readonly { id: string }[];
    /**
     * Opt-in (#556c, ADR-0104): once the whole page is checked and more results exist, the table offers 「필터 결과 전체 M행 선택」.
     * The selection then is `{ kind: 'all', excludedIds, total }` — no id list is built or sent; the server recomputes the set
     * from Context + page filters + column filters − `excludedIds`. Default false: tables behave as before.
     */
    selectAllResults?: boolean;
    /**
     * Opt-in (#2380): keep this table's answered pages in the Kernel query engine under this key (unique in the app: start it with the menu id).
     * A page kept for the same request (Context, filters, page, page size, sort, group, `refreshOn` snapshot) shows at once with no request and no
     * loading state, so a table remounted by a tab switch comes back as it was. Each key keeps only pages from its current snapshot of listed
     * endpoints and write counts. Returning to a key reuses its pages when the snapshot still matches. Pages leave after five minutes or with the session. A write
     * the table cannot see (no `refreshOn` endpoint) needs a new key, e.g. one carrying the screen's own write count; a changed key reads
     * again at once, keeping the current rows while it loads. Pages outlive the screen, so a count that restarts when the screen mounts
     * again needs a per-mount part in the key too, or a reopened screen gets the pages it read before its last write.
     */
    cacheKey?: string;
    /** Reports whether the current page has answered successfully, including an empty result. Retained rows, failures and pending reads report false. */
    onPageReadyChange?: (ready: boolean) => void;
    rows?: never; rowsLoading?: never; withholdRowsWhileLoading?: never;
  }
  | {
    /** Rows the page already holds. The table filters, groups, sorts and pages them itself (or shows them all with `externalPagination`) and answers its own §19 envelope. A successful result: a failed read stays with `QueryView`, never `rows={[]}`. Memoize it: a new reference reads again. */
    rows: readonly T[];
    /** The read behind `rows` is in flight. Previous rows stay visible unless `withholdRowsWhileLoading` is enabled. */
    rowsLoading?: boolean;
    /**
     * While rowsLoading is true, withhold previous rows and close table-owned menus and filter editors.
     * Keep column headers and widths. Keep the measured body size for the same Context, page, sort and group.
     * Consumers withhold row-derived content in caller-owned slots. Default false.
     */
    withholdRowsWhileLoading?: boolean;
    loadPage?: never; refreshOn?: never; selectAllResults?: never; cacheKey?: never; onPageReadyChange?: never;
  }
) & (
  | { rowLockReason?: never }
  | { selectAllResults?: false }
) & (
  | { onRowOpen?: never }
  | { selectedCell?: never; onSelectCell?: never; onActivateCell?: never }
) & (
  | { rowSelection?: never }
  | { loadPage?: never; externalPagination?: never; bulkActions?: never; bulkSelectionActions?: never }
);

const ALL_COLUMNS_VISIBLE: Readonly<Record<string, boolean>> = {};
const EMPTY_PAGE_DATA: GroupedPageResult<never> = { rows: [], total: 0, groups: undefined };

/** §15: platform owns interaction, loading/error, column preference, selection model, toolbar layout; domain owns columns/cells/actions/filters. */
export function PlatformDataTable<T>({ selectedCell, activeRowId, ...props }: PlatformDataTableProps<T>) {
  const initialLeft = useMemo(() => props.columns.filter(column => column.initialPin === 'left').map(column => column.id), [props.columns]);
  const columnPreferences = useColumnPreferences(props.preferenceKey, initialLeft);
  return <ActiveRow.Provider value={activeRowId ?? null}><CellSelection.Provider value={props.onSelectCell ? selectedCell ?? null : null}>
    <MemoizedDataTable {...props} columnPreferences={columnPreferences} />
  </CellSelection.Provider></ActiveRow.Provider>;
}

const groupKeyOfRow = <T,>(column: PlatformColumn<T>, row: T) => groupKeyOf(column.value ? column.value(row) : (row as Record<string, unknown>)[column.id]);

function DataTable<T>({ columnPreferences, ...props }: PlatformDataTableProps<T> & { columnPreferences: ReturnType<typeof useColumnPreferences> }) {
  const preview = usePanelPreview();
  const watch = useEndpointWatchSnapshot((props.refreshOn ?? []).map(e => e.id));
  const source = useRowsSource(props);
  const { preferences, groupsReady, groupsEdit, onColumnSizingChange, onColumnVisibilityChange, onColumnPinningChange, onColumnOrderChange, onColumnGroupsChange, resetPreferences } = columnPreferences;
  const savedTable = useSavedTableState({
    preferenceKey: props.preferenceKey,
    columns: source.columns,
    declared: props.columnGroups,
    groups: preferences.groups,
    ready: groupsReady,
    edit: groupsEdit,
    active: !preview && Boolean(props.editableColumnGroups),
  });
  const effective = useMemo(() => props.editableColumnGroups ? effectiveColumnGroups(source.columns, props.columnGroups, savedTable.shown.groups) : { columns: source.columns, columnGroups: props.columnGroups }, [props.editableColumnGroups, source.columns, props.columnGroups, savedTable.shown.groups]);
  const p = { ...props, ...effective, filterFields: source.filterFields };
  const dataVersion = props.rows ? source.version : watch;
  const { t, lang } = useI18n();
  const m = useMessages(TABLE_MESSAGES);
  const highlightedRows = useMemo(() => p.highlightedRowIds?.length ? new Set(p.highlightedRowIds) : undefined, [p.highlightedRowIds]);
  const analysisSection = useContext(AnalysisSectionContext);
  const inPanel = useInWorkspacePanel();
  const densePage = useCompactPageDensity();
  // One per-user density adjusts geometry; all sizes share the same text roles.
  const [tableSize, setTableSize] = useTableSize();
  const step = TABLE_SIZE_STEPS[tableSize];
  const rowHeight = (props.rowSize === 'dense' ? DENSE_ROW_HEIGHT : BASE_ROW_HEIGHT) + step.rowDelta;
  const widthScale = step.widthScale;
  const sizeVars = { '--ap-table-row-h': `${rowHeight}px` } as CSSProperties;
  const embedded = useEmbeddedChrome();
  // #2310: every table outside a workspace panel is one band when it fits — [title ⓘ][search][page controls][filters] … [count · trust][controls].
  // A titled or searchable table falls back to its two bands when the measured lead, page controls, filter basis, count and controls do not fit
  // (`mergeToolbar` below); a hidden title without search always merges (R2, #1234). Workspace panels keep two bands unless compact is on.
  const canMerge = (!inPanel || !!p.compact) && !p.pageOwnedToolbar;
  const descriptionByCount = canMerge && !!p.hideTitle && !p.search;
  const alwaysMerge = canMerge && (!!p.compact || descriptionByCount);
  // The visible title and the quick search lead the band; a hidden title keeps ⓘ beside the result count (R2).
  const titleShown = !inPanel && !p.hideTitle;
  const hasLead = canMerge && !descriptionByCount;
  const pageControlsOnRight = !!p.compact && titleShown;
  const hasLeftPageControls = !!p.pageControls && !pageControlsOnRight;
  const { route, toast, screenMode } = useHostPlatformSelector(({ route, toast, screenMode }) => ({ route, toast, screenMode }), 'shallow');
  // §15: a workspace panel or board pane body scrolls too, so the row area chains the wheel outward at its edge; flow pages and drawers contain it.
  const chainWheel = inPanel || screenMode === 'pane';
  // Registry declares export capability (§5); the table never offers Export on a menu that did not declare it.
  const canExport = !preview && !p.pageOwnedToolbar && !!p.export && !!route?.menu.features.export;
  // Selection exists only for features that read it (export/copy, bulk actions); ADR-0037.
  const selectable = !preview && (canExport || !!p.bulkActions || !!p.bulkSelectionActions || !!p.rowSelection);
  const pageSize = p.pageSize ?? 100;
  /** Column popover / export menu open: the Ctrl/⌘+C shortcut stays native while either is open. */
  const [overlayOpen, setOverlayOpen] = useState({ columns: false, export: false });
  const editorIdentity = JSON.stringify([props.preferenceKey, !!props.editableColumnGroups, columnGroupBasis(source.columns, props.columnGroups), savedTable.openingKey]);
  const groupEditor = useColumnGroupEditor(editorIdentity);
  const viewport = useRef<HTMLDivElement | null>(null);
  const section = useRef<HTMLElement>(null);
  useRegisterPageBound(!preview && !!p.fill);
  const toolbar = useElementSize();
  // Lead and controls keep their own widths in both layouts, so the band choice cannot feed back into its input.
  const toolbarControls = useElementSize(canMerge);
  const pageControls = useElementSize(canMerge && hasLeftPageControls);
  const lead = useElementSize(hasLead);
  // P10 measures the whole toolbar content box, including the merged filter/result band; thresholds and order stay unchanged.
  const overflow = collapsedControls(toolbar.width, { compact: p.compact });
  // Right-pinned column fade: only while the row area overflows horizontally and is not scrolled to its end.
  const [fade, setFade] = useState({ left: false, right: false });
  const updateFade = useCallback((committed?: typeof fade) => {
    const node = viewport.current;
    if (!node) return;
    const next = { left: node.scrollLeft > SCROLL_EDGE_TOLERANCE, right: node.scrollWidth - node.clientWidth - node.scrollLeft > SCROLL_EDGE_TOLERANCE };
    const matches = (value: typeof fade) => value.left === next.left && value.right === next.right;
    // A layout effect already sees the committed value. Avoid scheduling an empty nested update.
    if (committed && matches(committed)) return;
    setFade(previous => matches(previous) ? previous : next);
  }, []);
  const outputColumns = useMemo(() => p.columns.filter(column => column.analysisSelectionOutput), [p.columns]);
  const hasOutputs = !preview && outputColumns.length > 0;
  const grid = !preview && (!!p.onSelectCell || hasOutputs);
  // #556d: one group column (a groupable column of this table), collapse state keyed by group key. A group change returns to page 1 and
  // expands every group; the selection is kept (it is by row id, and sorting/grouping do not change the result set).
  const groupColumns = useMemo(() => p.columns.filter(c => c.groupable), [p.columns]);
  const [groupChoice, setGroupChoice] = useState('');
  const groupBy = groupColumns.some(c => c.id === groupChoice) ? groupChoice : null;
  const contextKey = useTableContextKey(p.filterKey ?? '');
  const previewResultKey = preview ? [contextKey, pageSize, groupBy, dataVersion, source.pageSource.kind, source.filtersIgnored] : null;
  const urlState = usePreviewTableUrlState(p.urlState, previewResultKey);
  const sortAndFilters = useTableSortAndFilters(urlState, { filtersIgnored: source.filtersIgnored });
  const { sorting: activeSorting, effectiveFilters } = sortAndFilters;
  // A preview stays silent: it must not empty the selection of the live table.
  const rowSelection = preview ? undefined : p.rowSelection;
  const tableContext = useTableContextState({ contextKey, filters: effectiveFilters, grid, rowSelection });
  const view = useTableView(urlState, { sortAndFilters, ownPage: tableContext.page, setPage: tableContext.setPage, viewport });
  const { page: effectivePage } = view;
  const { collapsed, setCollapsed, selectionFocus, setSelectionFocus } = tableContext;
  const declaredFilterFields = useMemo(() => resolveFilterFields(p.columns, p.filterFields, lang), [p.columns, p.filterFields, lang]);
  const columnFilters = useColumnFilters(view, declaredFilterFields);
  const droppedNote = useDroppedNote(declaredFilterFields, columnFilters.filters, columnFilters.apply);
  const pageResult = usePagedRows<T>({
    source: source.pageSource, contextIdentity: tableContext.contextIdentity, view, pageSize, groupBy, dataVersion, cacheKey: preview ? undefined : p.cacheKey,
  });
  const holdScope = p.rows !== undefined && p.withholdRowsWhileLoading
    ? JSON.stringify([tableContext.contextIdentity, effectivePage, activeSorting, groupBy, pageSize, tableSize])
    : null;
  const withholding = holdScope !== null && p.rowsLoading === true;
  const [priorScope, setPriorScope] = useState<string | null>(null);
  const keepBody = withholding && priorScope === holdScope;
  const nextPriorScope = (withholding ? keepBody : pageResult.data.rows.length > 0) ? holdScope : null;
  if (priorScope !== nextPriorScope) setPriorScope(nextPriorScope);
  const { retry, shownPage, loading, pageCount } = pageResult;
  const { shown, data, success, outOfRange } = withholding
    ? { shown: null, data: EMPTY_PAGE_DATA, success: false, outOfRange: false }
    : pageResult;
  const tableFocus = useRef<EventTarget | null>(null);
  // The mounted grid recovers focus in child layout before the fade measurement. Reset scroll before notifying page readiness.
  useLayoutEffect(() => {
    if (tableContext.getScopeChange() === 'context') view.scrollToTop();
  });
  const showOutcome = shown !== null && shown.outcome !== 'ok';
  const fit = useTableFit(section, grid || !showOutcome, p.height === undefined && !p.fill, !!rowSelection);
  const bindViewport = fit.viewportRef;
  // The fade follows the scrollport's geometry, not the table's renders: it is read on scroll, when the scrollport or its content
  // is resized (#4443: a menu, dialog or drawer that re-renders the page must not pay a forced layout of the whole table), and
  // when an input that can change the content's width is replaced.
  const fadeInputs = useRef<readonly unknown[] | null>(null);
  const fadeTarget = useRef<{ port: HTMLDivElement; child: Element | null; observer: ResizeObserver } | null>(null);
  useLayoutEffect(() => {
    const port = viewport.current;
    const child = port?.firstElementChild ?? null;
    const previousTarget = fadeTarget.current;
    if (port !== previousTarget?.port || child !== previousTarget?.child) {
      previousTarget?.observer.disconnect();
      fadeTarget.current = null;
      if (port && typeof ResizeObserver !== 'undefined') {
        const observer = new ResizeObserver(() => updateFade());
        fadeTarget.current = { port, child, observer };
        observer.observe(port);
        if (child) observer.observe(child);
      }
    }
    const inputs = [port, child, p.columns, preferences, widthScale, tableSize, data.rows, shown, grid, preview, p.height, p.fill, fit.cap, tableContext.contextIdentity];
    const previous = fadeInputs.current;
    if (previous !== null && inputs.every((value, index) => value === previous[index])) return;
    fadeInputs.current = inputs;
    updateFade(fade);
  });
  useLayoutEffect(() => () => {
    fadeTarget.current?.observer.disconnect();
    fadeTarget.current = null;
    fadeInputs.current = null;
  }, []);
  const viewportRef = useCallback((node: HTMLDivElement | null) => { viewport.current = node; bindViewport(node); }, [bindViewport]);
  const onPageReadyChange = preview ? undefined : p.onPageReadyChange;
  const pageReady = !loading && success && !outOfRange;
  const completeResult = pageReady && shownPage === 0 && !p.externalPagination && data.total === data.rows.length;
  const uniformBadges = useMemo(() => pageReady
    ? uniformBadgeColumns(p.columns, data.rows, effectiveFilters, { complete: completeResult })
    : undefined, [pageReady, p.columns, data.rows, effectiveFilters, completeResult]);
  useLayoutEffect(() => {
    if (!onPageReadyChange) return;
    onPageReadyChange(pageReady);
    return () => onPageReadyChange(false);
  }, [onPageReadyChange, pageReady]);
  const filterFields = useMemo(() => declaredFilterFields.map(field => {
    const choices = p.columns.find(column => column.id === field.id)?.filterChoices;
    return choices ? { ...field, choices: choices(data.rows) } : field;
  }), [declaredFilterFields, p.columns, data.rows]);
  const refreshing = loading && shown !== null;
  const { mergeToolbar, leftBasis } = useToolbarBand(section, {
    toolbar: toolbar.width, controls: toolbarControls.width, pageControls: pageControls.width, lead: lead.width,
  }, {
    canMerge, alwaysMerge, hasLead, hasPageControls: hasLeftPageControls, hasSubtitle: descriptionByCount && !!p.subtitle,
    hasFilters: filterFields.length > 0,
  });
  // The table's result joins the page's OutcomeScope like a QueryView does; the toolbar <h2> already names it, so the grouped state hides the name line (§306).
  const emptyText = loading ? undefined : p.emptyText;
  const ownEmpty = hasDeclaredEmptyText(shown, p.emptyText);
  const { grouped: groupedOutcome, bannerId: outcomeBannerId } = useSharedOutcomeNotice(ownEmpty ? null : shown, retry, p.ariaLabel, loading ? (shown ? 'refreshing' : 'loading') : 'done');
  const { rowLockReason } = p;
  const isRowLocked = useMemo(() => rowLockReason && ((row: T) => !!rowLockReason(row)), [rowLockReason]);
  const knownSelection = useKnownSelection<T>(tableContext.selection, { rows: p.rows ?? data.rows, getRowId: p.getRowId, isRowLocked, dropMissing: !!rowSelection && !p.rowsLoading });
  const selectionState = useTableSelection<T>(
    isRowLocked
      ? { enabled: selectable, withholding, selectAllResults: false, rows: data.rows, getRowId: p.getRowId, total: data.total, resultOk: shown?.outcome === 'ok', isRowLocked }
      : { enabled: selectable, withholding, selectAllResults: !!p.selectAllResults, rows: data.rows, getRowId: p.getRowId, total: data.total, resultOk: shown?.outcome === 'ok' },
    knownSelection,
  );
  const { selectedIds, rowSelection: effectiveSelection } = selectionState;
  const selectedCount = selectionState.count;
  const { headerState, clear: clearSelection } = selectionState;
  const { exporting, copying, exportNote, copyNote, runExport, runCopy, onShortcut, abortTransfers } = useTableTransfer<T>({
    columns: p.columns, columnGroups: p.columnGroups, getRowId: p.getRowId, exportOptions: p.export,
    canExport, selectedIds, selection: effectiveSelection, allSelection: selectionState.all ? { excludedIds: selectionState.excludedIds, count: selectedCount } : null, columnFilters: effectiveFilters, filterFields, loadedRows: data.rows, total: data.total, resultOk: shown?.outcome === 'ok', activeSorting, preferences, overlayOpen, withholding: holdScope === null ? undefined : withholding,
  });
  useLayoutEffect(() => {
    if (withholding) abortTransfers({ release: true });
    else if (tableContext.getScopeChange() === 'context') abortTransfers();
  });

  const visibility = p.pageOwnedToolbar ? p.pageOwnedToolbar.columnVisibility ?? ALL_COLUMNS_VISIBLE : preferences.visibility;
  const declarations = useMemo(() => new Map(p.columns.map(column => [column.id, column])), [p.columns]);
  const orderedIds = useMemo(() => groupedOrder(p.columns, preferences.order), [p.columns, preferences.order]);
  const pinnedIds = groupedPins(p.columns, preferences.pinning.left ?? [], orderedIds, visibility, preferences.order.length > 0);
  const columnGroups = columnGroupModel(p.columns, p.columnGroups, widthScale);
  const { paths, groupWidth, inWidthGroup } = columnGroups;
  useEffect(() => {
    if (process.env.NODE_ENV === 'production') return;
    for (const error of columnGroupErrors(props.columns, props.columnGroups)) console.error(`[PlatformDataTable] ${error}`);
  }, [props.columns, props.columnGroups]);
  const columnPrefsId = useId();
  // Compute the action mode from declared widths before creating the engine's action column.
  const columnWidth = (column: PlatformColumn<T>) => {
    const saved = inWidthGroup(column.id) ? undefined : preferences.sizing[column.id];
    return saved === undefined ? defaultColumnWidth(column, tableSize) : renderedWidth(saved);
  };
  const visibleDataColumns = orderedIds.flatMap(id => {
    const column = declarations.get(id);
    return column && visibility[id] !== false ? [column] : [];
  });
  const pinnedColumns = pinnedIds.flatMap(id => visibleDataColumns.filter(c => c.id === id));
  const selectionWidth = selectable ? renderedWidth(SELECT_COLUMN_SIZE) : 0;
  const selectionPinned = selectable && pinnedColumns.length > 0;
  const actionMode = p.rowAction ? actionColumnMode({
    viewport: fit.width,
    selection: selectionPinned ? 0 : selectionWidth,
    leftPinned: (selectionPinned ? selectionWidth : 0) + displayedWidth(pinnedColumns, c => c.columnGroup, columnWidth, groupWidth),
    data: selectionWidth + displayedWidth(visibleDataColumns, c => c.columnGroup, columnWidth, groupWidth),
    center: () => displayedUnits(visibleDataColumns.filter(c => !pinnedIds.includes(c.id)), c => inWidthGroup(c.id) ? c.columnGroup : undefined)
      .map(unit => ({ clipWidth: unit.kind === 'group' ? groupWidth(unit.id) : undefined, leafWidths: unit.leaves.map(columnWidth) })),
  }) : undefined;
  const actionCompact = actionMode?.compact ?? false;
  const actionPinned = actionMode?.pinned ?? false;
  const actionWidth = actionMode?.width ?? ACTION_COLUMN_WIDTH;
  // Data pins follow the configured order. The checkbox leads only in the engine's rendered pin list.
  const pinningState: ColumnPinningState = { left: selectionPinned ? ['_select', ...pinnedIds] : pinnedIds, right: actionPinned ? ['_action'] : [] };
  // The data and selection definitions do not depend on the action width: a band crossing must keep their cell functions (and the DOM they render).
  // Converted leaves depend on the declaration and the size scale only, never on the order (a reorder must not remount cells).
  // Group edits change paths/labels only; leaf renderers continue to depend on the source declaration, preserving cell state.
  const leafDefs = useMemo(() => new Map(source.columns.map(column =>
    [column.id, toColumnDef({ ...column, size: defaultColumnWidth(column, tableSize) })],
  )), [source.columns, tableSize]);
  // Ungrouped tables keep declaration order here and leave ordering to the engine's `columnOrder`; grouped tables nest in the shown order.
  const treeOrder = p.columns.some(c => (c.columnGroup?.length ?? 0) > 0) ? orderedIds : null;
  const baseColumns = useMemo<ColumnDef<T>[]>(() => [
    ...(selectable ? [{
      id: '_select', size: SELECT_COLUMN_SIZE, enableSorting: false, enableHiding: false, enableResizing: false, enablePinning: false,
      // #556c: while a select-all-results selection is active the header speaks for the whole result; clicking it clears the selection.
      // The changing state arrives through `table.options.meta` so this renderer keeps its identity (a new component type would remount the focused checkbox).
      header: ({ table }) => {
        const { headerState, clear, withholding } = table.options.meta as SelectionMeta;
        return <Checkbox aria-label={headerState ? m('tableSelectAllClear') : m('tableSelectAllPage')}
          disabled={withholding || (typeof table.options.enableRowSelection === 'function' && !table.getRowModel().rows.some(row => row.getCanSelect()))}
          checked={headerState ? (headerState === 'all' ? true : 'indeterminate') : table.getIsAllPageRowsSelected() ? true : table.getIsSomePageRowsSelected() ? 'indeterminate' : false}
          onCheckedChange={v => headerState ? clear() : table.toggleAllPageRowsSelected(v === true)} className="size-3.5" />;
      },
      cell: ({ row, table }) => {
        const { lockReason, rowLabel } = table.options.meta as SelectionMeta;
        const reason = lockReason(row.original);
        const label = rowLabel(row.original, row.id);
        return reason ? <RowLock label={label} reason={reason} />
          : <Checkbox aria-label={m('tableSelectRow', { id: label })} checked={row.getIsSelected()} onCheckedChange={v => row.toggleSelected(v === true)} className="size-3.5" />;
      },
    } as ColumnDef<T>] : []),
    // 크게 widens the DEFAULT widths by the font ratio; a width the user dragged is stored in `preferences.sizing` and wins over it.
    ...toGroupedColumnDefs(treeOrder ? treeOrder.flatMap(id => p.columns.filter(c => c.id === id)) : p.columns, p.columnGroups, c => {
      const leaf = leafDefs.get(c.id);
      if (!leaf) throw new TypeError(`Missing leaf column definition for ${c.id}`);
      return leaf;
    }),
  ], [p.columns, p.columnGroups, treeOrder, leafDefs, m, selectable]);
  const hasAction = !!p.rowAction;
  const allColumns = useMemo<ColumnDef<T>[]>(() => [
    ...baseColumns,
    ...(hasAction ? [{ id: '_action', size: actionWidth, enableSorting: false, enableHiding: false, enableResizing: false, header: m('tableActionColumn') } as ColumnDef<T>] : []),
  ], [baseColumns, hasAction, m, actionWidth]);

  // The selection and action utility columns keep their places at the two ends.
  const columnOrder = useMemo(() => [...(selectable ? ['_select'] : []), ...orderedIds, ...(hasAction ? ['_action'] : [])], [selectable, orderedIds, hasAction]);

  const table = useReactTable({
    enableSorting: !preview,
    enableColumnResizing: !preview,
    data: data.rows, columns: allColumns, getRowId: p.getRowId, getCoreRowModel: getCoreRowModel(),
    meta: { headerState, clear: clearSelection, withholding, lockReason: row => rowLockReason?.(row as T) ?? null, rowLabel: (row, id) => p.getRowLabel?.(row as T) ?? id } satisfies SelectionMeta,
    manualSorting: true, manualPagination: true, enableRowSelection: selectable && isRowLocked ? row => !isRowLocked(row.original) : selectable,
    enableMultiSort: !view.controlled,
    defaultColumn: { size: DEFAULT_COLUMN_WIDTH, minSize: MIN_COLUMN_WIDTH, maxSize: MAX_COLUMN_WIDTH },
    state: { sorting: activeSorting, rowSelection: effectiveSelection, columnSizing: Object.fromEntries(Object.entries(preferences.sizing).filter(([id]) => !inWidthGroup(id))), columnVisibility: visibility, columnPinning: pinningState, columnOrder },
    onSortingChange: u => {
      const next = typeof u === 'function' ? u(activeSorting) : u;
      view.change({ sorting: next, page: 0 }, 'user');
    },
    onRowSelectionChange: selectionState.onRowSelectionChange,
    onColumnSizingChange, onColumnVisibilityChange, onColumnPinningChange: update => {
      const next = typeof update === 'function' ? update(pinningState) : update;
      // Grouping resolves pins against the data declarations, excluding the synthetic checkbox.
      onColumnPinningChange(actionPinned)({ ...next, left: groupedPins(p.columns, next.left ?? [], orderedIds, visibility, preferences.order.length > 0) });
    },
  });
  const rows = table.getRowModel().rows;
  // #556d: group header rows are virtual items mixed into the list; null = flat, exactly as before (no groupBy, or a response without `groups`).
  const groupColumn = groupBy ? groupColumns.find(c => c.id === groupBy) : undefined;
  const groupedItems = useMemo(() => groupColumn
    ? buildGroupedItems(rows, data.groups, row => groupKeyOfRow(groupColumn, row.original), collapsed)
    : null, [groupColumn, rows, data.groups, collapsed]);
  const pinnedRow = groupedItems || p.pinnedRowId == null ? undefined : rows.find(row => row.id === p.pinnedRowId);
  const items = useMemo(() => groupedItems ?? rows.filter(row => row !== pinnedRow).map(row => ({ kind: 'row' as const, key: row.id, row })),
    [groupedItems, rows, pinnedRow]);
  // The virtualizer reconciles grid focus once the keyboard target mounts, without publishing its range back to the table.
  const rowsHandle = useRef<VirtualRowsHandle>(null);
  // Selected rows of this page that a collapsed group hides: the page selection still covers them, and the count says so.
  const cellRowIds = grid ? [...(pinnedRow ? [pinnedRow.id] : []), ...items.flatMap(item => item.kind === 'row' ? [item.row.id] : [])] : [];
  const cellColumnIds = grid ? [...table.getLeftVisibleLeafColumns(), ...table.getCenterVisibleLeafColumns(), ...table.getRightVisibleLeafColumns()]
    .filter(column => {
      const declaration = declarations.get(column.id);
      return declaration?.analysisSelectionOutput || (!!p.onSelectCell && declaration && declaration.selectableCell !== false);
    }).map(column => column.id) : [];
  const tabStopsFor = (mounted: readonly string[]): CellTabStops | undefined => {
    if (!grid) return undefined;
    const mountedRows = new Set([...(pinnedRow ? [pinnedRow.id] : []), ...mounted]);
    return { mountedRows, visibleColumns: new Set(cellColumnIds), fallbackRow: cellRowIds.find(id => mountedRows.has(id)), fallbackColumn: cellColumnIds[0], focus: selectionFocus };
  };
  const toggleGroup = (key: string) => setCollapsed(prev => { const next = new Set(prev); if (!next.delete(key)) next.add(key); return next; });
  const scrollRow = (id: string) => {
    const index = items.findIndex(item => item.kind === 'row' && item.row.id === id);
    if (index >= 0) rowsHandle.current?.scrollToIndex(index);
    return index >= 0;
  };
  useRevealRow({
    rowId: p.revealRowId, ready: !preview && !withholding && !loading && success && !outOfRange, page: shownPage,
    scope: JSON.stringify([tableContext.contextIdentity, effectiveFilters, activeSorting, groupBy, pageSize]),
    show: id => {
      if (rowInView(viewport, id) || scrollRow(id)) return 'shown';
      const row = rows.find(candidate => candidate.id === id);
      if (!row) return 'absent';
      const group = groupColumn && groupKeyOfRow(groupColumn, row.original);
      if (group === undefined || !collapsed.has(group)) return 'shown';
      rowsHandle.current?.holdFocusedRow();
      toggleGroup(group);
      return 'opening';
    },
    pageOf: id => {
      if (source.pageSource.kind !== 'local' || p.externalPagination || !p.rows) return null;
      const all = source.pageSource.read({ page: 0, pageSize: Math.max(1, p.rows.length), sorting: activeSorting, filters: effectiveFilters, ...(groupBy ? { groupBy } : {}) }, 'reveal');
      const index = all.data?.rows.findIndex(row => p.getRowId(row) === id) ?? -1;
      return index < 0 ? null : Math.floor(index / pageSize);
    },
    goToPage: page => view.change({ page }, 'clamp'),
  });
  const cellNavigation = useTableCellNavigation({
    viewport, pending: tableContext.pending, focusedCell: tableContext.focusedCell,
    enabled: grid, rows: cellRowIds, columns: cellColumnIds,
    onFocusChange: hasOutputs ? setSelectionFocus : undefined,
    onSelect: hasOutputs ? coordinate => {
      if (!declarations.get(coordinate.column)?.analysisSelectionOutput) p.onSelectCell?.(coordinate);
    } : p.onSelectCell,
    onActivate: p.onActivateCell,
    pinnedWidths: () => ({ left: displayedSize(table.getLeftVisibleLeafColumns()), right: displayedSize(table.getRightVisibleLeafColumns()) }),
    scrollRow,
    // Rows that scroll under the sticky block (header bands and a pinned row); its rendered height, one row before it mounts.
    pageRows: () => {
      const port = viewport.current;
      const sticky = port?.querySelector('[data-table-sticky-rows]')?.getBoundingClientRect().height ?? rowHeight;
      return Math.max(1, Math.floor(((port?.clientHeight ?? 0) - sticky) / rowHeight));
    },
  });
  // What the bar holds (a result with row names, an undo) belongs to one Kernel session generation and Context; a page-owned `filterKey` only empties the selection.
  const sessionGeneration = useScreenSessionGeneration();
  const [appliedContext] = contextKey;
  const readerIdentity = JSON.stringify([appliedContext, sessionGeneration]);
  const hiddenSelected = groupedItems ? rows.filter(r => r.getIsSelected()).length - groupedItems.filter(it => it.kind === 'row' && it.row.getIsSelected()).length : 0;
  const { rows: givenRows, getRowId } = p;
  const visibleSelectedIds = useMemo(() => {
    if (!rowSelection || !givenRows) return selectedIds;
    const selected = new Set(selectedIds);
    const passing = rowsPassingFilters(givenRows.filter(row => selected.has(getRowId(row))), effectiveFilters, source.columns, source.filterFields);
    const visible = new Set(passing.map(row => getRowId(row)));
    return selectedIds.filter(id => visible.has(id));
  }, [rowSelection, givenRows, getRowId, selectedIds, effectiveFilters, source.columns, source.filterFields]);
  const filteredOut = selectedIds.length - visibleSelectedIds.length;
  // The pressed button leaves with the bar's controls, so focus goes to the rows (or the card when an outcome replaced them).
  const leaveSelectionBar = () => (viewport.current ?? section.current)?.focus({ preventScroll: true });
  const changeGroup = (id: string) => {
    setGroupChoice(id); setCollapsed(new Set());
    view.change({ page: 0 }, 'reset');
  };
  const [compactPagerShown, setCompactPagerShown] = useState(false);
  // A new Context can clear the page count while a read is pending. Keep the pager mounted until focus can move on settle.
  const showCompactPager = !!p.compact && !p.externalPagination && (pageCount > 1 || (loading && compactPagerShown));
  if (compactPagerShown !== showCompactPager) setCompactPagerShown(showCompactPager);
  const showPager = p.externalPagination
    ? p.externalPagination.controls != null || (!p.compact && !p.pageOwnedToolbar)
    : !p.compact || showCompactPager;
  const pager = useTablePager({ viewport, section, loading, success, shown, effectivePage, pageCount, groupedOutcome, outcomeBannerId, showPager });

  const columnLayout = useColumnGroupLayout({ table, model: columnGroups, sizing: preferences.sizing, fitWidth: fit.width, columnDividers: p.columnDividers, preferenceKey: p.preferenceKey, tablePresent: !showOutcome });
  const { displayedSize } = columnLayout;
  function editGroups(edit: (snapshot: StoredColumnGroups) => StoredColumnGroups, mode: 'now' | 'later', { gather = false, expected = savedTable.opening }: { gather?: boolean; expected?: typeof savedTable.opening } = {}) {
    if (!p.editableColumnGroups) return false;
    let accepted = true;
    const displayed = [...table.getLeftLeafColumns(), ...table.getCenterLeafColumns(), ...table.getRightLeafColumns()].map(c => c.id).filter(id => id !== '_select' && id !== '_action');
    if (expected !== null) {
      let written: StoredColumnGroups | null = null;
      savedTable.edit(current => {
        const groups = edit(materializeColumnGroups(source.columns, props.columnGroups, current.groups));
        if (!isStoredColumnGroups(groups)) {
          const limit = m('tableGroupLimit', { groups: formatNumber(MAX_COLUMN_GROUPS, lang), members: formatNumber(MAX_GROUP_MEMBERS, lang), id: formatNumber(MAX_GROUP_ID_LENGTH, lang), basis: formatNumber(MAX_GROUP_BASIS_LENGTH, lang) });
          accepted = false; groupEditor.setNote(limit); toast(limit); return null;
        }
        written = groups;
        return { groups };
      }, expected);
      if (!accepted) return false;
      if (gather && written !== null) {
        const merged = effectiveColumnGroups(source.columns, props.columnGroups, written);
        onColumnOrderChange(groupedOrder(merged.columns, displayed));
      }
      return true;
    }
    onColumnGroupsChange(previous => {
      const groups = edit(materializeColumnGroups(source.columns, props.columnGroups, previous.groups));
      if (!isStoredColumnGroups(groups)) {
        const limit = m('tableGroupLimit', { groups: formatNumber(MAX_COLUMN_GROUPS, lang), members: formatNumber(MAX_GROUP_MEMBERS, lang), id: formatNumber(MAX_GROUP_ID_LENGTH, lang), basis: formatNumber(MAX_GROUP_BASIS_LENGTH, lang) });
        accepted = false; groupEditor.setNote(limit); toast(limit); return null;
      }
      if (!gather) return { groups };
      const merged = effectiveColumnGroups(source.columns, props.columnGroups, groups);
      return { groups, order: groupedOrder(merged.columns, displayed) };
    }, mode);
    return accepted;
  }
  const openingAtRender = savedTable.opening;
  const setGroupWidth = (id: string, width: number | undefined) => editGroups(snapshot => setColumnGroupWidth(snapshot, id, width), 'later', { expected: openingAtRender });
  const resetTablePreferences = () => {
    if (savedTable.inView) {
      savedTable.edit(() => ({}));
      resetPreferences({ keepGroups: true });
    } else {
      resetPreferences();
    }
  };
  const groupResize = useColumnGroupResize(p.preferenceKey, editorIdentity, widthScale, setGroupWidth, columnLayout.pan.ref);
  // No `ok` result yet (new Context loading, refused page): the count is unknown, so the group label says “필터 결과 전체” with no number.
  const filteredCount = shown?.outcome === 'ok' ? data.total : null;
  const descriptionId = `${columnPrefsId}-description`;
  const filters = filterFields.length > 0 && <div className={cn('min-w-0 flex-1', mergeToolbar && hasLead ? 'basis-40' : (!mergeToolbar || hasLeftPageControls) && 'basis-80')}><FilterLine fields={filterFields} filters={columnFilters.filters} lang={lang} dropped={droppedNote.dropped} onChange={droppedNote.change} onClear={() => { columnFilters.clear(); droppedNote.reset(); }} limit={columnFilters.limit} check={p.urlState?.validate} /></div>;
  const filterLine = holdScope === null ? filters : <TransientOverlayScope active={!withholding}>{filters}</TransientOverlayScope>;
  const pageControlsNode = p.pageControls && <div ref={pageControlsOnRight ? undefined : pageControls.ref} data-table-page-controls className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{p.pageControls}</div>;
  let resultSummary: ReactNode = t('loading');
  let resultSummaryText: ReactNode;
  if (shown && !(loading && outOfRange)) {
    if (!success) resultSummary = '—';
    else if (p.externalPagination) resultSummary = p.externalPagination.summary;
    else {
      const total = formatNumber(data.total, lang);
      resultSummaryText = p.resultSummaryText;
      if (p.compact && pageCount === 1) resultSummary = m('tableSummaryCount', { total });
      else if (outOfRange) resultSummary = m('tableSummaryOutOfRange', { total, pages: pageCount });
      else resultSummary = m(data.total === 1 ? 'tableSummaryPageOne' : 'tableSummaryPage', { total, page: shownPage + 1, pages: pageCount });
    }
  }
  const hasResultSummaryText = resultSummaryText != null && resultSummaryText !== '' && typeof resultSummaryText !== 'boolean';
  // Inside the count's live region: a status that appears already filled is often not read.
  // The gap is spaces so that it hangs at the line end, not indents the wrapped line.
  const refreshStatus = refreshing && <><span className="whitespace-pre-wrap">{'  '}</span><span className="inline-flex w-max items-center gap-1 align-bottom">
    <Loader2 className="size-3 animate-spin" aria-hidden />{t('refreshing')}
  </span></>;
  const resultCount = hasResultSummaryText && typeof resultSummary === 'string' ? (
    <TableResultSummary count={resultSummary} caption={resultSummaryText} refresh={refreshStatus}
      live={groupedOutcome ? 'off' : 'polite'} separate={!mergeToolbar} repeatsPageContext={p.resultSummaryTextRepeatsPageContext === true} />
  ) : (
    <span className={cn('min-w-0 tabular wrap-anywhere', !mergeToolbar && 'ml-auto')} aria-live={groupedOutcome ? 'off' : 'polite'}>{resultSummary}{refreshStatus}</span>
  );
  const resultLine = (
    <div data-table-status-line className={cn('relative flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-muted', p.fill && 'shrink-0', !mergeToolbar && 'min-h-9 border-t border-border-subtle px-3 py-1.5')}>
      {!mergeToolbar && filterLine}
      {descriptionByCount ? <span className={cn('inline-flex min-w-0 items-center gap-2', hasResultSummaryText && 'max-w-full')}><ToolbarDescription subtitle={p.subtitle} lang={lang} descriptionId={descriptionId} />{resultCount}</span> : resultCount}
      <span data-table-result-trust className="relative flex min-w-0 max-w-full flex-wrap items-center gap-2">
        {shown && <DataTrustIndicatorContent trust={shown.trust} assessments={shown.assessments} className="min-h-6" wrap />}
      </span>
    </div>
  );
  useLayoutEffect(() => {
    // Advance the shared scope after the ordered effects have observed the transition.
    // With no mounted grid rows, focus recovery belongs here, after the pager handoff.
    const reset = tableContext.commitScope() !== 'none';
    if (!grid || showOutcome) cellNavigation.reconcileFocus({ reset });
  });
  const emptyAction = p.emptyAction ?? (effectiveFilters.length > 0 ? <Button type="button" size="sm" variant="secondary" onClick={() => { columnFilters.clear(); droppedNote.reset(); }}>{t('clearConditions')}</Button> : undefined);
  const outcomeContent = showOutcome ? <div ref={pager.outcome} onFocus={pager.onOutcomeFocus} onBlur={pager.onOutcomeBlur} className={cn('p-3', !grid && 'border-t border-border-subtle')}><OutcomeContent response={shown} onRetry={retry} emptyText={emptyText} emptyBody={p.emptyBody} emptyAction={p.additionalEmptyAction ? <>{emptyAction}{p.additionalEmptyAction}</> : emptyAction} grouped={groupedOutcome} bannerId={outcomeBannerId} busy={loading} compact={groupedOutcome || undefined} widgetName={p.ariaLabel} hideWidgetName>{() => null}</OutcomeContent></div> : null;

  const toolbarSearch = p.search && <ToolbarSearchSizeProvider>{p.search}</ToolbarSearchSizeProvider>;
  const tableSection = <section ref={section} tabIndex={-1} aria-label={p.ariaLabel} aria-describedby={p.subtitle && !p.pageOwnedToolbar ? descriptionId : undefined} onKeyDown={onShortcut}
    onFocusCapture={holdScope === null ? undefined : event => { tableFocus.current = event.target; }}
    onBlurCapture={holdScope === null ? undefined : () => { tableFocus.current = null; }} style={sizeVars} data-table-size={tableSize} className={cn('flex flex-col rounded-lg border border-border-subtle bg-surface-card', embedded && 'rounded-none border-0 shadow-none', p.fill && 'min-h-0 max-h-full shrink')}>
    {/* R2 (#1234, #2310): lead, page controls and filters (left), results + controls (right) in one band; workspace panels use two bands by default. */}
    <TableToolbar visible={!preview && !p.pageOwnedToolbar} toolbarRef={toolbar.ref} className={cn('flex items-center justify-between gap-2', p.fill && 'shrink-0', (embedded || p.compact) ? 'min-h-10 px-2 py-1.5' : densePage ? 'min-h-14 px-3 py-3' : 'min-h-14 p-4', analysisSection && 'pr-12', mergeToolbar && 'flex-wrap')}
      summary={mergeToolbar && resultLine} pageControls={pageControlsOnRight && pageControlsNode} merged={mergeToolbar} controlsRef={canMerge ? toolbarControls.ref : undefined}
      overflow={overflow} compact={p.compact} groupColumns={groupColumns} groupBy={groupBy} changeGroup={changeGroup}
      tableSize={tableSize} setTableSize={setTableSize}
      columns={{
        table, columns: p.columns, sourceColumns: source.columns, columnGroups: p.columnGroups, declaredGroups: props.columnGroups,
        editableColumnGroups: p.editableColumnGroups, editGroups, groupEditor, paths, pinnedIds, orderedIds,
        hasSavedOrder: preferences.order.length > 0, onColumnOrderChange, resetPreferences: resetTablePreferences, columnPrefsId, preferenceKey: p.preferenceKey,
        open: overlayOpen.columns, onOpenChange: open => setOverlayOpen(o => ({ ...o, columns: open })),
      }}
      canExport={canExport} withholding={holdScope === null ? undefined : withholding} exporting={exporting} copying={copying} exportNote={exportNote} copyNote={copyNote}
      selectedCount={selectedCount} copySelectionCount={selectedIds.length} allSelected={!!selectionState.all} filteredCount={filteredCount}
      runExport={runExport} runCopy={runCopy} onExportOpenChange={open => setOverlayOpen(o => ({ ...o, export: open }))}>
      {/* With page controls the merged left group wraps: the filters (basis 320) drop under the controls instead of shrinking to nothing. */}
      <div className={cn('flex min-w-0 flex-1 items-center gap-2', mergeToolbar && (hasLeftPageControls || hasLead) && 'flex-wrap', mergeToolbar && (leftBasis !== null ? 'basis-(--ap-table-left-basis)' : filterFields.length > 0 ? 'basis-80' : !hasLeftPageControls && !hasLead && 'sr-only'))}
        style={leftBasis === null ? undefined : { '--ap-table-left-basis': `${leftBasis}px` } as CSSProperties}>
        {/* The lead keeps one shape (title ⓘ, fixed-width search) in both layouts so its measured width does not depend on the band choice. */}
        {hasLead
          ? <div ref={lead.ref} data-table-lead className="flex min-w-0 max-w-full shrink-0 items-center gap-2">
              <div className="min-w-0 max-w-80"><ToolbarTitle title={p.title} subtitle={p.subtitle} srOnly={!titleShown} lang={lang} descriptionId={descriptionId} /></div>
              {toolbarSearch && <div data-table-search className="w-56 min-w-0">{toolbarSearch}</div>}
            </div>
          : <ToolbarTitle title={p.title} subtitle={mergeToolbar ? undefined : p.subtitle} srOnly={inPanel || !!p.hideTitle} lang={lang} descriptionId={descriptionId} />}
        {!hasLead && toolbarSearch && <div data-table-search className="min-w-0 max-w-xs flex-1">{toolbarSearch}</div>}
        {!pageControlsOnRight && pageControlsNode}
        {mergeToolbar && filterLine}
      </div>
    </TableToolbar>

    {!preview && !p.pageOwnedToolbar && !mergeToolbar && resultLine}

    {p.compact && p.compactDescription != null && typeof p.compactDescription !== 'boolean' &&
      <div className="min-w-0 shrink-0 px-2 pb-2 whitespace-normal wrap-anywhere">{p.compactDescription}</div>}

    <SelectAllBar lang={lang} pageRows={data.rows.length} total={data.total} offer={selectionState.offerAll} all={selectionState.all} excluded={selectionState.excludedIds.length} onSelectAll={selectionState.selectAll} onClear={clearSelection} />

    {selectedCount > 0 && !rowSelection && <div className="flex min-h-10 flex-wrap items-center gap-3 border-t border-border-subtle bg-accent-primary-soft px-3 py-2 text-xs">
      <span className="font-semibold tabular" data-testid="selected-count">{selectionState.all
        ? (selectionState.excludedIds.length > 0
          ? m('tableSelectedExcluded', { total: formatNumber(selectionState.all.total, lang), excluded: formatNumber(selectionState.excludedIds.length, lang) })
          : m('tableSelectedAll', { total: formatNumber(selectionState.all.total, lang) }))
        : m('tableSelectedCount', { count: selectedCount })}</span>
      {selectionState.selection?.kind === 'ids' && p.bulkActions?.(selectionState.selection.ids)}
      {selectionState.selection && p.bulkSelectionActions?.(selectionState.selection, { filters: effectiveFilters, sorting: activeSorting })}
      {!selectionState.all && <Button variant="ghost" size="toolbar" onClick={clearSelection}>{m('tableClearSelection')}</Button>}
      {hiddenSelected > 0 && <span className="tabular" data-testid="selected-collapsed-note">{m('tableSelectedCollapsedNote', { count: formatNumber(hiddenSelected, lang) })}</span>}
      <span className="text-text-secondary">{m('tableSelectionPolicy')}</span>
    </div>}

    <TableBody p={preview ? { ...p, editableColumnGroups: false, rowAction: undefined } : p} table={table} onColumnSizingChange={onColumnSizingChange} columnGroups={columnGroups} columnLayout={columnLayout} tableSize={tableSize} widthScale={widthScale}
      rowHeight={rowHeight} viewport={viewport} viewportRef={viewportRef} rowsHandle={rowsHandle} chainWheel={chainWheel} fitCap={fit.cap}
      fade={fade} updateFade={updateFade} columnPrefsId={columnPrefsId} declarations={declarations} actionCompact={actionCompact}
      selectable={selectable} grid={grid} hasOutputs={hasOutputs} cellNavigation={cellNavigation} tabStopsFor={tabStopsFor}
      onGridLayout={grid ? () => cellNavigation.reconcileFocus({ reset: tableContext.getScopeChange() !== 'none' }) : undefined}
      pinnedRow={pinnedRow} items={items} groupedItems={!!groupedItems} toggleGroup={toggleGroup} highlightedRows={highlightedRows}
      uniformBadges={uniformBadges} shownPage={shownPage} pageSize={pageSize} total={data.total} loading={loading}
      pageReady={pageReady} visibleResult={shown} contextIdentity={tableContext.contextIdentity}
      hold={holdScope === null ? undefined : {
        scope: holdScope, result: pageResult.shown, withholding, keepBody,
        reveal: pageReady && data.rows.length > 0, focus: tableFocus,
      }}
      showOutcome={showOutcome} outcomeContent={outcomeContent}
      groupResize={groupResize} setGroupWidth={setGroupWidth} filterFields={preview ? [] : filterFields}
      columnFilters={columnFilters} droppedNote={droppedNote} />

    {!preview && showPager && <TablePager pager={pager} externalPagination={p.externalPagination} fill={p.fill}
      loading={loading} effectivePage={effectivePage} onPageChange={page => view.change({ page }, 'user')} />}

    {rowSelection && <SelectionBar key={readerIdentity} lang={lang} embedded={embedded} count={selectedCount} hidden={filteredOut} collapsed={hiddenSelected}
      onKeepVisible={() => { if (visibleSelectedIds.length === 0) leaveSelectionBar(); rowSelection.onChange(visibleSelectedIds); }}
      onClear={() => { leaveSelectionBar(); clearSelection(); }}>{rowSelection.bar(selectedIds, { hiddenCount: filteredOut })}</SelectionBar>}
  </section>;
  return hasOutputs ? <TableAnalysisOutputs columns={outputColumns}>{tableSection}</TableAnalysisOutputs> : tableSection;
}

// Controlled selection reaches the rows through context. A selection-only update skips the table layout.
// Keep ordinary tables on their existing render path and read every changed prop on grid updates.
const MemoizedDataTable = memo(DataTable, (previous, next) => {
  if (!previous.onSelectCell || !next.onSelectCell) return false;
  const keys = Object.keys(previous) as Array<keyof typeof previous>;
  return keys.length === Object.keys(next).length && keys.every(key => Object.hasOwn(next, key) && Object.is(previous[key], next[key]));
}) as typeof DataTable;

/** §6.1 page-key codecs. Value domains (allowed columns, tab ids) stay page-owned; these pin only the shared wire format. */
export function parsePageIndex(raw: string | null): { ok: true; page: number } | { ok: false } {
  if (raw === null || raw === '') return { ok: true, page: 1 };
  if (!/^[1-9][0-9]*$/.test(raw)) return { ok: false };
  const page = Number(raw);
  return Number.isSafeInteger(page) ? { ok: true, page } : { ok: false };
}

export function parseTableSort(raw: string | null, allowed: readonly string[]): { ok: true; sorting: PageSort[] } | { ok: false } {
  if (raw === null || raw === '') return { ok: true, sorting: [] };
  const m = /^([A-Za-z][A-Za-z0-9_]*):(asc|desc)$/.exec(raw);
  const id = m?.[1]; const direction = m?.[2];
  if (!m || id === undefined || !allowed.includes(id)) return { ok: false };
  return { ok: true, sorting: [{ id, desc: direction === 'desc' }] };
}

export function encodeTableSort(sorting: PageSort[]): string | null {
  const s = sorting[0];
  return s ? `${s.id}:${s.desc ? 'desc' : 'asc'}` : null;
}
