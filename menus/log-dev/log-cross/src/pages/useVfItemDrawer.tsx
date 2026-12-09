import { useCallback } from 'react';
import { useInPlaceDetail, type InPlaceDetailRows } from '@ap/components';
import { vfItemView, type VfItemSelection } from '../vf-item-slot';

/**
 * The injected VF item view (#3809, ADR-0128) opened in place from this queue's item links; the same adapter sits in
 * menu-log-cross and menu-log-my-work. Without a view the item links keep their Round navigation and nothing is mounted.
 * With one, the view stays mounted for the page's lifetime (its write owner survives close and reopen), a saved decision
 * re-reads the list, and the SDK host returns focus.
 */
export function useVfItemDrawer({ refresh, rows }: { refresh: () => void; rows: InPlaceDetailRows | null }) {
  const View = vfItemView();
  const detail = useInPlaceDetail<{ list: string; key: string; item: VfItemSelection }>({ rows, enabled: View !== null, refresh });
  const { control, selected } = detail;
  const itemControl = useCallback((list: string, key: string, item: VfItemSelection) =>
    control(list, key, { list, key, item }), [control]);
  const activeRowId = (list: string) =>
    selected && selected.list === list && rows?.[list]?.includes(selected.key) ? selected.key : null;
  const view = View
    ? <View selection={selected?.item ?? null} onClose={detail.close} onDecided={detail.refresh} returnFocusRef={detail.returnFocusRef} />
    : null;
  return { itemControl, activeRowId, view };
}
