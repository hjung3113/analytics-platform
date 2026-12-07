import { useContext } from 'react';
import { AppContext } from './contexts';
import { useHostPlatform } from './hooks';

/** Key temporary screen UI by the current session, Scope, pane, menu and route parameters. */
export function useScreenIdentity(): string {
  const { global, paneId, route } = useHostPlatform();
  const app = useContext(AppContext);
  if (!app) throw new Error('useScreenIdentity outside PlatformProvider');
  return JSON.stringify([app.internal.screenSessionGeneration, global.scopeId, paneId, route?.menu.id, route?.params]);
}
