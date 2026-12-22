import { useContext, useLayoutEffect, useMemo, useRef } from 'react';
import { AppContext, LentPanelPlatformContext } from '../platform/contexts';
import { useHostPlatformOptional } from '../platform/hooks';

/**
 * Calls back when the user opens a saved view on this screen (the main screen or one board pane), also the view already open with the same
 * conditions. An entry restore, a personal default and a save do not call it, and a lent panel hears nothing.
 */
export function useSavedViewOpened(onOpened: () => void): void {
  const registry = useContext(AppContext)?.internal.savedViewSlots;
  const lent = useContext(LentPanelPlatformContext) !== null;
  const host = useHostPlatformOptional();
  const menuId = host?.route?.menu.id;
  const scopeId = host?.global.scopeId;
  const paneId = host?.paneId ?? null;
  const slots = useMemo(() => registry?.screen(JSON.stringify([menuId, scopeId])), [registry, menuId, scopeId]);
  const committed = useRef(onOpened);
  useLayoutEffect(() => { committed.current = onOpened; });
  useLayoutEffect(() => lent ? undefined : slots?.onOpened(paneId, () => committed.current()), [lent, slots, paneId]);
}
