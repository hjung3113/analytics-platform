import { useContext, useSyncExternalStore } from 'react';
import { MainTabContext } from './contexts';

const noSubscribe = () => () => {};
const noTab = () => '';

/**
 * What tells the main screen of one live tab from another's (ADR-0190): empty on the tab this document opened on, in a host without
 * `mainTabs` and outside the main screen. An outlet keys the screen by it.
 */
export function useTabKey(): string {
  const tabs = useContext(MainTabContext);
  return useSyncExternalStore(tabs?.subscribe ?? noSubscribe, tabs?.screenKey ?? noTab);
}

/**
 * The main screen's live tab, in a host that passes `mainTabs` to `PlatformProvider`; it throws in any other.
 * `activate` brings a tab to `href` as one Back step: no origin, no arrival focus, no scroll. False when nothing was written.
 */
export function useMainTab() {
  const tabs = useContext(MainTabContext);
  if (!tabs) throw new Error('useMainTab needs a PlatformProvider with mainTabs');
  return { screenKey: useTabKey(), activate: tabs.activate };
}
