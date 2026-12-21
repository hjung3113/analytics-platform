import { useContext } from 'react';
import { AppContext } from './contexts';
import { useHostPlatformSelector } from './subscriptions';

/** Key temporary screen UI by the current session, Scope, pane, menu and route parameters. */
export function useScreenIdentity(): string {
  const app = useContext(AppContext);
  const generation = app?.internal.screenSessionGeneration;
  return useHostPlatformSelector(({ global, paneId, route }) => JSON.stringify([generation, global.scopeId, paneId, route?.menu.id, route?.params]));
}
