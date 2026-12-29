import { useSavedViewTableState, type SavedViewTableStateResult } from '@ap/kernel/host';
import { useCallback, useMemo } from 'react';
import type { StoredColumnGroups, TableViewState } from '@ap/contracts';
import { columnGroupBasis, type ColumnGroups } from './columnGroups';
import { materializeColumnGroups } from './columnGroupEdits';

/** Derives shown column groups from the tab's active opening (or personal preferences in P) and registers the table slot (#4826). */
export function useSavedTableState({ preferenceKey, columns, declared, groups, ready, edit, active }: {
  preferenceKey: string;
  columns: { id: string; columnGroup?: readonly string[] }[];
  declared: ColumnGroups | undefined;
  groups: StoredColumnGroups | undefined;
  ready: boolean;
  edit: object | undefined;
  active: boolean;
}): SavedViewTableStateResult {
  const basis = useMemo(() => columnGroupBasis(columns, declared), [columns, declared]);
  const personal = useMemo<TableViewState>(() => {
    const current = groups?.basis === basis ? materializeColumnGroups(columns, declared, groups) : undefined;
    return current === undefined ? {} : { groups: current };
  }, [columns, declared, groups, basis]);
  const project = useCallback(
    (entry: TableViewState): TableViewState => (entry.groups === undefined ? {} : { groups: materializeColumnGroups(columns, declared, entry.groups) }),
    [columns, declared],
  );
  return useSavedViewTableState(preferenceKey, {
    personal,
    personalReady: ready,
    personalEdit: edit,
    basis,
    project,
    active,
  });
}
