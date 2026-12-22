import { useContext, useInsertionEffect, useSyncExternalStore } from 'react';
import { MainTabContext } from './contexts';

const noSubscribe = () => () => {};
const noTab = () => '';

/** Empty on the tab this document opened on and outside the main screen; keys in-memory screen state by live tab. */
export function useTabKey(): string {
  const tabs = useContext(MainTabContext);
  return useSyncExternalStore(tabs?.subscribe ?? noSubscribe, tabs?.screenKey ?? noTab);
}

/**
 * The main screen's live tab (ADR-0190). Calling this names the window's tab, so history entries carry it; the host keys the screen by `screenKey`.
 * `activate` brings a tab to `href` as one Back step: no origin, no arrival focus, no scroll. False when nothing was written.
 */
export function useMainTab() {
  const tabs = useContext(MainTabContext);
  if (!tabs) throw new Error('useMainTab outside PlatformProvider');
  const screenKey = useTabKey();
  // Before any layout effect can write the address, so the first write already names the tab.
  useInsertionEffect(() => { tabs.bind(); }, [tabs]);
  return { screenKey, activate: tabs.activate };
}
