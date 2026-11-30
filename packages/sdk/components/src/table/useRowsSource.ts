import { useEffect, useMemo, useState } from 'react';
import { filterRows, groupPage, sortAndPage, validateFilters, type ApiResponse, type GroupedPageResult, type TableQuery } from '@ap/contracts';
import { columnKind } from './columnPresentation';
import type { PlatformColumn, TableLoadPage } from './PlatformDataTable';
import type { TableFilterField } from './filterFields';

type RowsInput<T> = {
  /** Undefined = server mode (`loadPage`): nothing here applies. */
  rows: readonly T[] | undefined;
  rowsLoading: boolean;
  /** The menu owns the window (keyset): every given row is shown in the given order. */
  external: boolean;
  columns: PlatformColumn<T>[];
  urlSorting?: boolean;
  filterFields: TableFilterField[] | undefined;
};

export type LocalPageReader<T> = (query: TableQuery, correlationId: string) => ApiResponse<GroupedPageResult<T>>;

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
export function useRowsSource<T>({ rows, rowsLoading, external, columns, filterFields, urlSorting = false }: RowsInput<T>) {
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
  const readPage = useMemo<LocalPageReader<T> | undefined>(() => {
    if (!rows || rowsLoading) return undefined;
    return external
      ? (_query, correlationId) => envelope(correlationId, rows, rows.length)
      : (query, correlationId) => localPage(correlationId, rows, query, shownColumns, shownFields);
  }, [rows, rowsLoading, external, shownColumns, shownFields]);
  return {
    columns: active ? shownColumns : columns,
    filterFields: active ? shownFields : filterFields,
    readPage,
    loadPage: active && rowsLoading ? awaitRows<T> : undefined,
    version: active ? version : 0,
    filtersIgnored: active && external,
  };
}

// The consumer owns the read behind rowsLoading. This placeholder only observes the table's cancellation.
function awaitRows<T>(_query: TableQuery, signal: AbortSignal): ReturnType<TableLoadPage<T>> {
  return new Promise<never>((_, reject) => {
    const abort = () => reject(new DOMException('aborted', 'AbortError'));
    if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
  });
}

function envelope<T>(correlationId: string, rows: readonly T[], total: number, groups?: GroupedPageResult<T>['groups']): ApiResponse<GroupedPageResult<T>> {
  return { outcome: total === 0 ? 'empty' : 'ok', data: { rows: [...rows], total, ...(groups ? { groups } : {}) }, assessments: [], trust: null, correlationId };
}

function localPage<T>(correlationId: string, rows: readonly T[], query: TableQuery, columns: PlatformColumn<T>[], fields: TableFilterField[] | undefined): ApiResponse<GroupedPageResult<T>> {
  const byId = new Map(columns.map(c => [c.id, c]));
  const accessor = (row: T, id: string) => byId.get(id)?.value?.(row) ?? (row as Record<string, unknown>)[id];
  const specs = Object.fromEntries([...columns.flatMap(c => c.filter ? [[c.id, c.filter] as const] : []), ...(fields ?? []).map(f => [f.id, f.spec] as const)]);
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
