import { useCallback, useContext, useLayoutEffect, useMemo, useState } from 'react';
import { AppContext, LentPanelPlatformContext, MainTabContext } from './contexts';
import { useHostPlatformOptional, useScreenPlace } from './hooks';
import { useTabKey } from './useMainTab';

/** `left`: the work this screen had when its tab was left, undefined for a screen that starts new. */
export type TabWork<T> = { left: T | undefined; keep: (value: T, unsaved: boolean) => void };

/**
 * The one piece of work a screen leaves in its live tab while another tab is shown (#4523). Hand it to `keep` in a layout effect after each
 * change, with whether a reload would lose something of the person's. Null where a screen has no tab to come back to: a host without
 * `mainTabs`, a board pane, a lent panel, a preview. There leaving loses the work as before.
 */
export function useTabWork<T>(): TabWork<T> | null {
  const app = useContext(AppContext);
  const tabs = useContext(MainTabContext);
  const lent = useContext(LentPanelPlatformContext) !== null;
  const place = useScreenPlace();
  const tab = useTabKey();
  const route = useHostPlatformOptional()?.route;
  const store = tabs && !lent && place !== 'pane' ? app?.internal.tabWork ?? null : null;
  const { session, revision } = app?.pub ?? {};
  const screen = route ? JSON.stringify([place, route.menu.id, Object.entries(route.params).sort(([a], [b]) => a.localeCompare(b))]) : null;
  const at = useMemo(() => session && revision !== undefined && screen !== null ? { session, revision, tab, screen } : null, [session, revision, tab, screen]);
  const [left] = useState(() => store && at ? store.read(at) as T | undefined : undefined);
  useLayoutEffect(() => {
    if (!store || !tabs || !at) return;
    return () => { store.leave(at, tabs.screenKey() !== at.tab); };
  }, [store, tabs, at]);
  const keep = useCallback((value: T, unsaved: boolean) => { if (store && at) store.put(at, value, unsaved); }, [store, at]);
  return useMemo(() => store && at ? { left, keep } : null, [store, at, left, keep]);
}
