import { useContext, useLayoutEffect, useRef } from 'react';
import type { SavedViewOpenDetail } from '../context/analysisSelectionAvailability';
import { LentPanelPlatformContext } from '../platform/contexts';
import { useScreenMetadata } from '../platform/subscriptions';

export type { SavedViewOpenDetail };

/**
 * Calls back when the user opens a saved view on this screen (the main screen or one board pane), also the view already open with the same
 * conditions. An entry restore, a personal default and a save do not call it, and a lent panel hears nothing.
 * With `{ when: 'accepted' }`, fires only after the opening's address write is accepted (including equal-address opens and guard-confirmed
 * replays, never on cancellation or refusal), carrying the accepted `before` and `after` global/page state.
 */
export function useSavedViewOpened(onOpened: () => void): void;
export function useSavedViewOpened(onOpened: (detail: SavedViewOpenDetail) => void, options: { when: 'accepted' }): void;
export function useSavedViewOpened(
  onOpened: ((detail: SavedViewOpenDetail) => void) | (() => void),
  options?: { when?: 'write' | 'accepted' },
): void {
  const lent = useContext(LentPanelPlatformContext) !== null;
  const viewOpened = useScreenMetadata(screen => screen?.analysisSelectionAvailability.viewOpened);
  const committed = useRef(onOpened);
  useLayoutEffect(() => { committed.current = onOpened; });
  const when = options?.when ?? 'write';
  useLayoutEffect(() => {
    if (lent || !viewOpened) return;
    return when === 'accepted'
      ? viewOpened.subscribeAccepted(detail => (committed.current as (detail: SavedViewOpenDetail) => void)(detail))
      : viewOpened.subscribe(() => (committed.current as () => void)());
  }, [lent, viewOpened, when]);
}
