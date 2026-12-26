import { useCallback, useEffect, useLayoutEffect, useMemo } from 'react';
import type { RowSelectionState, Updater } from '@tanstack/react-table';
import type { ColumnFilter, PageSort } from '@ap/contracts';
import type { useTableContextState } from './useTableContextState';

/**
 * What a bulk action or export receives (#556c, ADR-0104): an explicit id list, or "every row of the filtered result except
 * these" — the exclusion model, so a select-all never builds or sends an id list. `total` is the result count when the user
 * chose select-all (a display snapshot); the server recomputes the set at action time from Context + page filters + column
 * filters − `excludedIds` and re-checks permission/Scope.
 */
export type TableSelection = { kind: 'ids'; ids: string[] } | { kind: 'all'; excludedIds: string[]; total: number };

/** The `export.rows` request (06 §15): which rows (`selected` ids / `filtered` whole result / `all` = whole result minus `excludedIds`), the table's sort and the active column filters. */
export type TableExportRequest = {
  scope: { kind: 'selected'; ids: string[] } | { kind: 'filtered' } | { kind: 'all'; excludedIds: string[] };
  sorting: PageSort[];
  filters?: ColumnFilter[];
};

/**
 * How an `export.rows` helper reads `request.scope` (#556c): `ids: null` = every filtered row, `ids: [...]` = that selection, and
 * `all-except` = every filtered row but `excludedIds`. A helper that handles the first mode only fails to compile on `.ids`,
 * so a new scope cannot silently export excluded rows.
 */
export function exportScopeIds(scope: TableExportRequest['scope']): { mode: 'ids'; ids: string[] | null } | { mode: 'all-except'; excludedIds: string[] } {
  switch (scope.kind) {
    case 'selected': return { mode: 'ids', ids: scope.ids };
    case 'filtered': return { mode: 'ids', ids: null };
    case 'all': return { mode: 'all-except', excludedIds: scope.excludedIds };
    default: { const never: never = scope; return never; }
  }
}

/** The server-side export parameters `tableExportParams` builds from a `TableExportRequest` (#1974). The menu spreads its own page filters next to them. */
export type TableExportParams = {
  /** `null` = every row of the filtered result. */
  ids: string[] | null;
  /** Present only for an `all` scope of a table that declared `selectAll` (`selectAllResults`): every filtered row but these. */
  excludedIds?: string[];
  sorting: PageSort[];
  /** Present only when the request carries column filters (the table never sends an empty list). */
  filters?: ColumnFilter[];
};

/**
 * Turns an `export.rows` request into server parameters (#1974, 06 §15). The menu declares only whether its table enabled
 * `selectAllResults` (`selectAll`). An `all` scope from a table that did not declare it throws: **data integrity** — sending
 * `ids: null` alone would export the rows the user excluded.
 */
export function tableExportParams(request: TableExportRequest, options?: { selectAll?: boolean }): TableExportParams {
  const scope = exportScopeIds(request.scope);
  if (scope.mode === 'all-except' && !options?.selectAll) throw new Error('tableExportParams: a select-all (`all`) export scope needs `selectAll: true` (the table must enable selectAllResults)');
  const selection = scope.mode === 'all-except' ? { ids: null, excludedIds: scope.excludedIds } : { ids: scope.ids };
  return { ...selection, sorting: request.sorting, ...(request.filters?.length ? { filters: request.filters } : {}) };
}

type Input<T> = {
  /** The table has a feature that reads a selection (export/copy, bulk actions). */
  enabled: boolean;
  /** Clear the rendered selection on the first withheld commit. */
  withholding?: boolean;
  rows: readonly T[];
  getRowId: (row: T) => string;
  /** Total of the shown result; only meaningful when `resultOk`. */
  total: number;
  resultOk: boolean;
} & (
  | {
    /** `selectAllResults` opt-in. */
    selectAllResults: boolean;
    isRowLocked?: never;
  }
  | {
    /** `selectAllResults` opt-in. Cannot be enabled together with `isRowLocked`. */
    selectAllResults: false;
    /** Rows a range selection skips. The rows of a whole result are unknown here, so it cannot be combined with `selectAllResults: true`. */
    isRowLocked?: (row: T) => boolean;
  }
);

type SelectionState = ReturnType<typeof useTableContextState>['selection'];

/**
 * Leaves out selected ids the table knows it must not send on: locked rows and, with `dropMissing`, rows that no longer exist.
 * They are gone from this render already; the effect then removes them from the state (or tells the page that owns it).
 */
export function useKnownSelection<T>(selection: SelectionState, { rows, getRowId, isRowLocked, dropMissing }: {
  rows: readonly T[]; getRowId: (row: T) => string; isRowLocked: ((row: T) => boolean) | undefined; dropMissing: boolean;
}): SelectionState {
  const { ids, setIds } = selection;
  const known = useMemo(() => {
    const selected = Object.keys(ids).filter(id => ids[id]);
    if (selected.length === 0 || (!isRowLocked && !dropMissing)) return ids;
    const byId = new Map(rows.map(row => [getRowId(row), row]));
    const kept = selected.filter(id => {
      const row = byId.get(id);
      return row === undefined ? !dropMissing : !isRowLocked?.(row);
    });
    return kept.length === selected.length ? ids : Object.fromEntries(kept.map(id => [id, true]));
  }, [ids, rows, getRowId, isRowLocked, dropMissing]);
  useLayoutEffect(() => { if (known !== ids) setIds(known); }, [known, ids, setIds]);
  return known === ids ? selection : { ...selection, ids: known };
}

/**
 * Row selection state for the table (#556c): the id map today's tables use, plus the opt-in `all` mode where the state is the
 * exclusion set only (constant size, whatever the page count). TanStack gets a derived `RowSelectionState` of the shown page.
 */
export function useTableSelection<T>(
  { enabled, withholding, selectAllResults, rows, getRowId, total, resultOk, isRowLocked }: Input<T>,
  { ids, setIds, all: storedAll, setAll }: SelectionState,
) {
  const active = enabled && !withholding;
  const all = withholding ? null : storedAll;
  useEffect(() => {
    if (!active) { setIds(previous => Object.keys(previous).length ? {} : previous); setAll(null); }
  }, [active, setIds, setAll]);

  const rowSelection = useMemo<RowSelectionState>(() => {
    if (!active) return {};
    if (!all) return ids;
    return Object.fromEntries(rows.map(getRowId).filter(id => !all.excluded.has(id)).map(id => [id, true]));
  }, [active, all, ids, rows, getRowId]);

  const onRowSelectionChange = useCallback((updater: Updater<RowSelectionState>) => {
    if (!all) { setIds(updater); return; }
    const next = typeof updater === 'function' ? updater(rowSelection) : updater;
    const excluded = new Set(all.excluded);
    for (const row of rows) {
      const id = getRowId(row);
      if (next[id]) excluded.delete(id); else excluded.add(id);
    }
    // Excluding every row leaves nothing selected: leave the mode instead of showing "0 selected" of a result.
    if (excluded.size >= all.total) { setAll(null); setIds({}); return; }
    setAll({ excluded, total: all.total });
  }, [all, rowSelection, rows, getRowId, setIds, setAll]);

  /** Apply a caller's range-selection gesture to the displayed row order. */
  const setDisplayedRange = useCallback((fromId: string, toId: string, { selected }: { selected: boolean }) => {
    if (!active) return false;
    const ordered = rows.map(getRowId);
    const from = ordered.indexOf(fromId);
    const to = ordered.indexOf(toId);
    if (from < 0 || to < 0) return false;
    const range = rows.slice(Math.min(from, to), Math.max(from, to) + 1).filter(row => !isRowLocked?.(row)).map(getRowId);
    onRowSelectionChange(previous => {
      const next = { ...previous };
      for (const id of range) next[id] = selected;
      return next;
    });
    return true;
  }, [active, getRowId, isRowLocked, onRowSelectionChange, rows]);

  const clear = useCallback(() => { setIds({}); setAll(null); }, [setIds, setAll]);
  const selectedIds = useMemo(() => all || !active ? [] : Object.keys(ids).filter(k => ids[k]), [all, active, ids]);
  const pageFullySelected = rows.length > 0 && rows.every(row => !!rowSelection[getRowId(row)]);
  /** Gmail pattern: offered only for a fully selected page with more results behind it. */
  const offerAll = active && selectAllResults && !isRowLocked && !all && resultOk && pageFullySelected && total > rows.length;
  const selectAll = useCallback(() => {
    if (isRowLocked) return;
    setAll({ excluded: new Set(), total });
  }, [isRowLocked, total, setAll]);

  const excludedIds = useMemo(() => all ? [...all.excluded] : [], [all]);
  const selection = useMemo<TableSelection | null>(() => all
    ? { kind: 'all', excludedIds, total: all.total }
    : selectedIds.length > 0 ? { kind: 'ids', ids: selectedIds } : null, [all, excludedIds, selectedIds]);
  const count = all ? all.total - all.excluded.size : selectedIds.length;
  /** Header checkbox in `all` mode: checked, or indeterminate once rows are excluded; null = the table's own page-select state. */
  const headerState: 'all' | 'partial' | null = all ? (all.excluded.size > 0 ? 'partial' : 'all') : null;

  return { rowSelection, onRowSelectionChange, setDisplayedRange, selectedIds, selection, count, all, excludedIds, offerAll, selectAll, clear, headerState };
}
