import { useRef, useState } from 'react';
import { serializeGlobal, type ColumnFilter } from '@ap/contracts';
import { useQueryContext } from '@ap/kernel';
import { useHostPlatformSelector } from '@ap/kernel/host';
import type { RowSelectionState } from '@tanstack/react-table';
import type { TableCell } from './PlatformDataTable';

type SelectAllState = { excluded: ReadonlySet<string>; total: number };

type Scope = { contextIdentity: string; grid: boolean };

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

export function useTableContextState({ contextKey, filters, grid }: { contextKey: ReturnType<typeof useTableContextKey>; filters: ColumnFilter[]; grid: boolean }) {
  const contextIdentity = JSON.stringify([...contextKey, filters]);
  const [previousScope, setScope] = useState<Scope>({ contextIdentity, grid });
  const [page, setPage] = useState(0);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [ids, setIds] = useState<RowSelectionState>({});
  const [all, setAll] = useState<SelectAllState | null>(null);
  const [selectionFocus, setSelectionFocus] = useState<TableCell | null>(null);
  const pending = useRef<TableCell | null>(null);
  const focusedCell = useRef<{ coordinate: TableCell; element: HTMLElement } | null>(null);
  const committedScope = useRef(previousScope);

  const scope = { contextIdentity, grid };
  const changed = scopeChange(previousScope, scope);
  // Adjust during render so a new Context requests page 1 in the same commit.
  if (changed !== 'none') {
    setScope(scope);
    if (changed === 'context') {
      setPage(0);
      setCollapsed(new Set());
      setIds({});
      setAll(null);
    }
    setSelectionFocus(null);
  }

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
    selection: { ids, setIds, all, setAll }, selectionFocus, setSelectionFocus, pending, focusedCell,
    getScopeChange, commitScope,
  };
}
