import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { serializeGlobal, type ColumnFilter } from '@ap/contracts';
import { useQueryContext } from '@ap/kernel';
import { useHostPlatformSelector, useScreenSessionGeneration } from '@ap/kernel/host';
import type { RowSelectionState, Updater } from '@tanstack/react-table';
import type { TableCell, TableRowSelection } from './PlatformDataTable';

type SelectAllState = { excluded: ReadonlySet<string>; total: number };

type Scope = { contextIdentity: string; selectionIdentity: string; grid: boolean };

function scopeChange(previous: Scope, current: Scope) {
  if (previous.contextIdentity !== current.contextIdentity) return 'context';
  if (previous.grid !== current.grid) return 'grid';
  return 'none';
}

export function useTableContextKey(filterKey: string) {
  const { user, revision } = useHostPlatformSelector(({ user, revision }) => ({ user, revision }), 'shallow');
  const global = useQueryContext();
  // §15: use the Context narrowed to the applied Condition preset.
  return [serializeGlobal(global), user.id, filterKey, revision] as const;
}

const NO_ROWS_SELECTED: RowSelectionState = {};

/**
 * The page-owned selection in the shape of the table's own one. `refused` is the array of a previous Context: it reads as empty in the
 * render that changes the Context, and the effect asks the page to empty it.
 */
function useOwnedSelection(owned: TableRowSelection | undefined, refused: readonly string[] | null) {
  const selectedIds = owned?.selectedIds;
  const onChange = owned?.onChange;
  const isRefused = refused !== null && selectedIds === refused;
  const ids = useMemo<RowSelectionState>(() => !selectedIds || isRefused ? NO_ROWS_SELECTED : Object.fromEntries(selectedIds.map(id => [id, true])), [selectedIds, isRefused]);
  const setIds = useCallback((updater: Updater<RowSelectionState>) => {
    const next = typeof updater === 'function' ? updater(ids) : updater;
    if (next !== ids) onChange?.(Object.keys(next).filter(id => next[id]));
  }, [ids, onChange]);
  useLayoutEffect(() => { if (isRefused) onChange?.([]); }, [isRefused, onChange]);
  return { ids, setIds };
}

export function useTableContextState({ contextKey, filters, grid, rowSelection }: { contextKey: ReturnType<typeof useTableContextKey>; filters: ColumnFilter[]; grid: boolean; rowSelection?: TableRowSelection }) {
  const sessionGeneration = useScreenSessionGeneration();
  const contextIdentity = JSON.stringify([...contextKey, filters]);
  // Column filters are part of the result, not of a page-owned selection.
  // An owned selection is also scoped to one Kernel session generation.
  const selectionIdentity = JSON.stringify([contextKey, sessionGeneration]);
  const [previousScope, setScope] = useState<Scope>({ contextIdentity, selectionIdentity, grid });
  const [page, setPage] = useState(0);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [ids, setIds] = useState<RowSelectionState>({});
  const [all, setAll] = useState<SelectAllState | null>(null);
  const [selectionFocus, setSelectionFocus] = useState<TableCell | null>(null);
  const pending = useRef<TableCell | null>(null);
  const focusedCell = useRef<{ coordinate: TableCell; element: HTMLElement } | null>(null);
  const committedScope = useRef(previousScope);
  const [refused, setRefused] = useState<readonly string[] | null>(null);
  const selectionScopeChanged = previousScope.selectionIdentity !== selectionIdentity;
  const refusedNow = selectionScopeChanged ? rowSelection?.selectedIds ?? null : refused;
  const owned = useOwnedSelection(rowSelection, refusedNow?.length ? refusedNow : null);

  const scope = { contextIdentity, selectionIdentity, grid };
  const changed = scopeChange(previousScope, scope);
  // Adjust during render so a new Context requests page 1 in the same commit.
  if (changed !== 'none' || selectionScopeChanged) {
    setScope(scope);
    if (changed === 'context') {
      setPage(0);
      setCollapsed(new Set());
      setIds({});
      setAll(null);
    }
    if (selectionScopeChanged) setRefused(refusedNow);
    if (changed !== 'none') setSelectionFocus(null);
  } else if (refused !== null && rowSelection?.selectedIds !== refused) setRefused(null);

  function getScopeChange() {
    return scopeChange(committedScope.current, scope);
  }

  function commitScope() {
    const change = getScopeChange();
    if (change !== 'none') committedScope.current = scope;
    return change;
  }

  return {
    contextIdentity, page: changed === 'context' ? 0 : page, setPage, collapsed, setCollapsed,
    selection: { ...(rowSelection ? owned : { ids, setIds }), all, setAll }, selectionFocus, setSelectionFocus, pending, focusedCell,
    getScopeChange, commitScope,
  };
}
