import { useContext, useMemo } from 'react';
import { AppContext, LentPanelPlatformContext, MainTabContext, SideRecordContext, type AppValue } from './contexts';
import { useHostPlatformOptional, usePlace } from './hooks';
import { screenName, type WorkPlace } from './tab-memory';
import { useTabKey } from './useMainTab';

/**
 * Resolves the live tab place (`main` or `side:<id>`), screen and Scope for hooks backed by `tabMemory`.
 * Null wherever a screen has no live tab to return to: a host without `mainTabs`, a board pane, a lent panel, or a preview.
 */
export function useTabPlace(): { app: AppValue; at: WorkPlace } | null {
  const app = useContext(AppContext);
  const tabs = useContext(MainTabContext);
  const lent = useContext(LentPanelPlatformContext) !== null;
  const localPlace = usePlace();
  const localTab = useTabKey();
  const home = useContext(SideRecordContext);
  const place = localPlace === 'pane' ? localPlace : home?.place ?? localPlace;
  const tab = home?.tab ?? localTab;
  const host = useHostPlatformOptional();
  const route = host?.route;
  const scopeId = host?.global?.scopeId ?? null;
  const screen = route ? screenName(route.menu.id, route.params) : null;
  const at = useMemo((): WorkPlace | null => place !== 'pane' && screen !== null ? {
    tab, place, screen, scopeId, ...(localPlace !== 'pane' && (place !== localPlace || tab !== localTab) && { drawnAt: { tab: localTab, place: localPlace } }),
  } : null, [tab, place, screen, scopeId, localTab, localPlace]);
  return useMemo(() => (app && tabs && !lent && at ? { app, at } : null), [app, tabs, lent, at]);
}
