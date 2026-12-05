import { useRef, useState } from 'react';
import { serializeGlobal, type ColumnFilter } from '@ap/contracts';
import { usePlatform, useQueryContext } from '@ap/kernel';
import type { RowSelectionState } from '@tanstack/react-table';
import type { TableCell } from './PlatformDataTable';

type SelectAllState = { excluded: ReadonlySet<string>; total: number };

type Scope = { contextIdentity: string; grid: boolean };

function scopeChange(previous: Scope, current: Scope) {
  if (previous.contextIdentity !== current.contextIdentity) return 'context';
  if (previous.grid !== current.grid) return 'grid';
  return 'none';
}

export function useTableContextState({ filterKey, filters, grid }: { filterKey: string; filters: ColumnFilter[]; grid: boolean }) {
  const { user, revision } = usePlatform();
  const global = useQueryContext();
  // §15: use the Context narrowed to the applied Condition preset.
  const contextIdentity = JSON.stringify([serializeGlobal(global), user.id, filterKey, revision, filters]);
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

  function hasCommittedScope() {
    return scopeChange(committedScope.current, scope) === 'none';
  }

  function commitScope() {
    const change = scopeChange(committedScope.current, scope);
    if (change !== 'none') committedScope.current = scope;
    return change;
  }

  return {
    contextIdentity, page: changed === 'context' ? 0 : page, setPage, collapsed, setCollapsed,
    selection: { ids, setIds, all, setAll }, selectionFocus, setSelectionFocus, pending, focusedCell,
    hasCommittedScope, commitScope,
  };
}
