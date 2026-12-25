import { useRef } from 'react';
import { useInPlaceDetail, type InPlaceDetailRows } from '@ap/components';
import { vfItemView, type VfItemSelection, type VfItemViewProps } from '../vf-item-slot';

/**
 * The injected VF item view (#3809, ADR-0128) opened in place from this queue's item links; the same adapter sits in
 * menu-log-cross and menu-log-my-work. Without a view the item links keep their Round navigation and nothing is mounted.
 * With one, the view stays mounted for the page's lifetime. Its item write owner survives close and reopen of that item.
 * A typed reason in it asks before another row takes its place: the row waits and opens once the text is discarded or saved.
 * The SDK host returns focus, and the list watches Kernel invalidation even when the write owner changes.
 */
export function useVfItemDrawer({ refresh, rows }: { refresh: () => void; rows: InPlaceDetailRows | null }) {
  const View = vfItemView();
  const leaveRef: NonNullable<VfItemViewProps['leaveRef']> = useRef(null);
  const detail = useInPlaceDetail<VfItemSelection>({ rows, enabled: View !== null, refresh, leave: leaveRef });
  const view = View
    ? <View selection={detail.selected} onClose={detail.close} onDecided={detail.refresh}
      returnFocusRef={detail.returnFocusRef} leaveRef={leaveRef} />
    : null;
  return { itemControl: detail.control, activeRowId: detail.activeRowId, view };
}
