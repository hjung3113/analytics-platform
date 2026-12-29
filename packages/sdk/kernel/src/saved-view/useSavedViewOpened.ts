import { useContext, useLayoutEffect, useRef } from 'react';
import { LentPanelPlatformContext } from '../platform/contexts';
import { useScreenMetadata } from '../platform/subscriptions';

/**
 * Calls back when the user opens a saved view on this screen (the main screen or one board pane), also the view already open with the same
 * conditions. An entry restore, a personal default and a save do not call it, and a lent panel hears nothing.
 */
export function useSavedViewOpened(onOpened: () => void): void {
  const lent = useContext(LentPanelPlatformContext) !== null;
  const viewOpened = useScreenMetadata(screen => screen?.analysisSelectionAvailability.viewOpened);
  const committed = useRef(onOpened);
  useLayoutEffect(() => { committed.current = onOpened; });
  useLayoutEffect(() => lent ? undefined : viewOpened?.subscribe(() => committed.current()), [lent, viewOpened]);
}
