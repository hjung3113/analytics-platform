import { useEffect, useMemo, useState } from 'react';
import { filterRows, groupPage, sortAndPage, validateFilters, type ApiResponse, type ColumnFilter, type GroupedPageResult, type TableQuery } from '@ap/contracts';
import { columnKind } from './columnPresentation';
import type { PlatformColumn, PlatformDataTableProps, TableLoadPage } from './PlatformDataTable';
import type { TableFilterField } from './filterFields';

export type LocalPageReader<T> = (query: TableQuery, correlationId: string) => ApiResponse<GroupedPageResult<T>>;

export type RowsSource<T> =
  | { kind: 'local'; read: LocalPageReader<T> }
  | { kind: 'pending' }
  | { kind: 'remote'; load: TableLoadPage<T> };

function withoutFilterAndGroup<T>(column: PlatformColumn<T>): PlatformColumn<T> {
  const copy = { ...column, cellKind: columnKind(column) };
  delete copy.filter; delete copy.filterPinned; delete copy.filterLabel; delete copy.filterEntry; delete copy.groupable;
  return copy;
}

/**
 * `rows` input of PlatformDataTable: the table reads a page from rows the page already holds (filter, group or sort, page —
 * all through the column's value) and answers the §19 envelope itself. `version` counts a new `rows` reference or a `rowsLoading` change;
 * the paging hook folds it into the request identity (never the Context identity), so page and selection survive and rows stay visible.
 * With `external` the menu owns the window, so column filters and row groups (which need the whole set) are removed here, once, before
 * the columns reach the rest of the table; `filtersIgnored` tells the table to drop any (controlled or own) filter state too, so identity, export and descriptions never see it.
 */
export function useRowsSource<T>(props: PlatformDataTableProps<T>) {
  const { rows, loadPage, columns, filterFields } = props;
  const rowsLoading = !!props.rowsLoading;
  const external = !!props.externalPagination;
  const urlSorting = !!props.urlState;
  const active = rows !== undefined;
  // State adjusted during render (never a ref): React re-runs this component at once with the new version.
  const [seen, setSeen] = useState({ rows, rowsLoading, version: 0 });
  const changed = seen.rows !== rows || seen.rowsLoading !== rowsLoading;
  const version = changed ? seen.version + 1 : seen.version;
  if (changed) setSeen({ rows, rowsLoading, version });
  const ignored = active && external && (columns.some(c => c.filter || c.groupable) || (filterFields?.length ?? 0) > 0);
  const sortingIgnored = active && external && !urlSorting && columns.some(column => column.sortable !== false);
  useEffect(() => {
    if (!(ignored || sortingIgnored) || process.env.NODE_ENV === 'production') return;
    console.warn('[PlatformDataTable] `filter`, `filterFields` and `groupable` are ignored with `rows` and `externalPagination`: the menu owns the window, so the table cannot filter or group the whole result. Sorting is disabled without `urlState` because the menu must fetch the sorted window.');
  }, [ignored, sortingIgnored]);
  const shownColumns = useMemo(() => {
    const filtered = ignored ? columns.map(withoutFilterAndGroup) : columns;
    return sortingIgnored ? filtered.map(column => ({ ...column, sortable: false })) : filtered;
  }, [ignored, sortingIgnored, columns]);
  const shownFields = ignored ? undefined : filterFields;
  const pageSource = useMemo<RowsSource<T>>(() => {
    if (loadPage !== undefined) return { kind: 'remote', load: loadPage };
    if (rowsLoading) return { kind: 'pending' };
    const read: LocalPageReader<T> = external
      ? (_query, correlationId) => envelope(correlationId, rows, rows.length)
      : (query, correlationId) => localPage(correlationId, rows, query, shownColumns, shownFields);
    return { kind: 'local', read };
  }, [loadPage, rows, rowsLoading, external, shownColumns, shownFields]);
  return {
    columns: active ? shownColumns : columns,
    filterFields: active ? shownFields : filterFields,
    pageSource,
    version: active ? version : 0,
    filtersIgnored: active && external,
  };
}

function envelope<T>(correlationId: string, rows: readonly T[], total: number, groups?: GroupedPageResult<T>['groups']): ApiResponse<GroupedPageResult<T>> {
  return { outcome: total === 0 ? 'empty' : 'ok', data: { rows: [...rows], total, ...(groups ? { groups } : {}) }, assessments: [], trust: null, correlationId };
}

function filterModel<T>(columns: PlatformColumn<T>[], fields: TableFilterField[] | undefined) {
  const byId = new Map(columns.map(c => [c.id, c]));
  return {
    accessor: (row: T, id: string) => byId.get(id)?.value?.(row) ?? (row as Record<string, unknown>)[id],
    specs: Object.fromEntries([...columns.flatMap(c => c.filter ? [[c.id, c.filter] as const] : []), ...(fields ?? []).map(f => [f.id, f.spec] as const)]),
  };
}

/** The given rows that pass the column filters, on every page. A filter list the read refuses hides nothing. */
export function rowsPassingFilters<T>(rows: readonly T[], filters: ColumnFilter[], columns: PlatformColumn<T>[], fields: TableFilterField[] | undefined): readonly T[] {
  const { accessor, specs } = filterModel(columns, fields);
  return filters.length > 0 && validateFilters(filters, specs).ok ? filterRows(rows, filters, accessor, { specs }) : rows;
}

function localPage<T>(correlationId: string, rows: readonly T[], query: TableQuery, columns: PlatformColumn<T>[], fields: TableFilterField[] | undefined): ApiResponse<GroupedPageResult<T>> {
  const { accessor, specs } = filterModel(columns, fields);
  if (query.filters?.length) {
    const check = validateFilters(query.filters, specs);
    if (!check.ok) return { outcome: 'error', data: null, assessments: [], trust: null, correlationId, message: `filter rejected: ${check.reason} (${check.filter.id})`, recovery: { retryable: false } };
  }
  const filtered = filterRows(rows, query.filters, accessor, { specs });
  if (query.groupBy) {
    const grouped = groupPage(filtered, { groupBy: query.groupBy, sorting: query.sorting, subtotalColumns: columns.filter(c => c.subtotal).map(c => c.id), accessor, page: query.page, pageSize: query.pageSize });
    return envelope(correlationId, grouped.rows, grouped.total, grouped.groups);
  }
  const paged = sortAndPage(filtered, query, accessor);
  return envelope(correlationId, paged.rows, paged.total);
}
