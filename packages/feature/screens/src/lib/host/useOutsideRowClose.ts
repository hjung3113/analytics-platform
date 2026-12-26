// The close of an open row's detail once the row is no longer in the list it was opened from: a change in that detail, or a
// list read late, can take it out while the person writes there (#4801).

import * as React from 'react';

/** Why the open row is not in the list: outside the list's Managed System, or refused by `filter` (the filter values it was judged by). */
export type OutsideRow = { system: boolean; filter: string };

/**
 * Returns `settle`, called from the screen's reconcile effect with where the settled list leaves the open row (`null` = still in it).
 * `close({ guard: true })` lets the host ask before written text is lost. The effect runs again on every read, so it asks once per
 * selection, Scope and filter: a person who goes on writing is not asked again until one of them changes or the row returns and leaves.
 * A row that only the Scope change left out closes unguarded: a Scope change is never held (platform ADR-0115).
 */
export function useOutsideRowClose({
  selectedId,
  managedSystemId,
  close,
}: {
  selectedId: string | null;
  managedSystemId: string | undefined;
  close: (options: { guard: boolean }) => void;
}): (outside: OutsideRow | null) => void {
  /** `system`: the Scope the row was opened or last seen in. `asked`: the leaving it already asked about. */
  const row = React.useRef<{ id: string | null; system: string | undefined; asked: string | null }>({
    id: null, system: undefined, asked: null,
  });
  React.useEffect(() => {
    if (row.current.id !== selectedId) row.current = { id: selectedId, system: managedSystemId, asked: null };
  }, [selectedId, managedSystemId]);

  return React.useCallback(
    (outside) => {
      if (outside === null) {
        row.current = { ...row.current, system: managedSystemId, asked: null };
        return;
      }
      if (outside.system && row.current.system !== managedSystemId) {
        close({ guard: false });
        return;
      }
      const leaving = JSON.stringify([managedSystemId, outside.system, outside.filter]);
      if (row.current.asked === leaving) return;
      row.current.asked = leaving;
      close({ guard: true });
    },
    [managedSystemId, close],
  );
}
