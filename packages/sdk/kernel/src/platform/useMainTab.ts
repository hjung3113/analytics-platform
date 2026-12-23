import { useCallback, useContext, useSyncExternalStore } from 'react';
import { MainTabContext, type SideWriteOptions } from './contexts';
import type { PaneScreen } from './PaneProviders';

const noSubscribe = () => () => {};
const noTab = () => '';
const noSide = () => null;
const noOpenings = () => 0;
export type { SideWriteOptions };

/**
 * What tells the main screen of one live tab from another's (ADR-0190): empty on the tab this document opened on and in a host without
 * `mainTabs`. An outlet keys the screen by it. Inside a board pane it is still the main screen's key, not the pane's: a reader that can be
 * drawn in one uses it only where `paneId` is null.
 */
export function useTabKey(): string {
  const tabs = useContext(MainTabContext);
  return useSyncExternalStore(tabs?.subscribe ?? noSubscribe, tabs?.screenKey ?? noTab);
}

/**
 * The main screen's live tab, in a host that passes `mainTabs` to `PlatformProvider`; it throws in any other.
 * `activate` brings a tab to `href` as one Back step: no origin, no arrival focus, no scroll. False when nothing was written.
 * `side` is the screen beside the first one, read from the history entry: admit it before drawing it in `SideScreenProvider`.
 * `setSide` opens, replaces or (null) closes it as one Back step at the same address. False when nothing was written, also while the
 * person is asked about unsaved input in the side screen; `replace` never asks. It belongs to the tab it was drawn for: kept past that
 * tab, it writes nothing. `sideOpenings` grows with each opening or replacement by `setSide` or `useOpenBeside`, so a host can bring
 * the person there; a `replace` write, an edit in the side screen and Back leave it.
 */
export function useMainTab() {
  const tab = useMainTabOptional();
  if (!tab) throw new Error('useMainTab needs a PlatformProvider with mainTabs');
  return tab;
}

/** `useMainTab` for a shell part that also runs in a host without `mainTabs`: null there. */
export function useMainTabOptional() {
  const tabs = useContext(MainTabContext);
  const writeSide = tabs?.writeSide;
  const screenKey = useTabKey();
  const side = useSyncExternalStore(tabs?.subscribe ?? noSubscribe, tabs?.side ?? noSide);
  const sideOpenings = useSyncExternalStore(tabs?.subscribe ?? noSubscribe, tabs?.sideOpenings ?? noOpenings);
  const setSide = useCallback((screen: PaneScreen | null, { replace, onWritten }: SideWriteOptions = {}) => writeSide?.(screenKey, screen, { kind: 'navigate', replace, onWritten, opens: screen !== null && !replace }) ?? false,
    [writeSide, screenKey]);
  return tabs && { screenKey, activate: tabs.activate, side, sideOpenings, setSide };
}
