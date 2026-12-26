import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppContext, LentPanelPlatformContext, MainTabContext } from './contexts';
import { useHostPlatformOptional, useScreenPlace } from './hooks';
import { EMPTY_ADDRESS, placeAddress, screenName, type LostOn, type WorkPlace } from './tab-memory';
import { useTabKey } from './useMainTab';

export type { LostOn };
/** `left`: the work this screen had when its tab was left, undefined for a screen that starts new. */
export type TabWork<T> = { left: T | undefined; keep: (value: T, unsaved: boolean, lostOn?: LostOn) => boolean };

/**
 * The one piece of work a screen leaves in its live tab while another tab is shown (#4523). Hand it to `keep` in a layout effect after each
 * change, with whether a reload would lose something of the person's and which address changes of the same screen would lose a costly part. `keep` also takes a change after the screen was taken down, for a late answer
 * such as a save: it does nothing once that work is gone or another mount has it, and says so with `false`. Null where a screen has no tab to come back to: a host without
 * `mainTabs`, a board pane, a lent panel, a preview. There leaving loses the work as before.
 */
export function useTabWork<T>(): TabWork<T> | null {
  const app = useContext(AppContext);
  const tabs = useContext(MainTabContext);
  const lent = useContext(LentPanelPlatformContext) !== null;
  const place = useScreenPlace();
  const tab = useTabKey();
  const host = useHostPlatformOptional();
  const route = host?.route;
  const global = host?.global;
  const page = host?.page;
  const scopeId = global?.scopeId ?? null;
  const store = tabs && !lent ? app?.internal.tabWork ?? null : null;
  const screen = route ? screenName(route.menu.id, route.params) : null;
  const at = useMemo((): WorkPlace | null => place !== 'pane' && screen !== null ? { tab, place, screen, scopeId } : null, [tab, place, screen, scopeId]);
  const address = useMemo(() => global && page && route ? placeAddress(global, page, route.menu) : EMPTY_ADDRESS, [global, page, route]);
  const addressRef = useRef(address);
  useLayoutEffect(() => { addressRef.current = address; });
  const [left] = useState(() => store && at ? store.read(at) as T | undefined : undefined);
  /** Whether this mount is on the screen; the object itself names the mount. */
  const drawn = useRef(false);
  useLayoutEffect(() => {
    if (!store || !at) return;
    drawn.current = true;
    return () => { drawn.current = false; store.leave(at, drawn); };
  }, [store, at]);
  const keep = useCallback((value: T, unsaved: boolean, lostOn?: LostOn) =>
    store !== null && at !== null && store.put(at, drawn, value, unsaved, drawn.current, { address: addressRef.current, lostOn }), [store, at]);
  return useMemo(() => store && at ? { left, keep } : null, [store, at, left, keep]);
}
