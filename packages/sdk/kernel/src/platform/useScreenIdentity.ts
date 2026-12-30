import { useContext } from 'react';
import { AppContext } from './contexts';
import { useHostPlatformSelector } from './subscriptions';
import { useFirstScreenKey } from './useMainTab';

/** Key temporary screen UI by the current session, Scope, pane or live tab, menu and route parameters. */
export function useScreenIdentity(): string {
  const app = useContext(AppContext);
  const generation = app?.internal.screenSessionGeneration;
  const tab = useFirstScreenKey();
  return useHostPlatformSelector(({ global, paneId, route }) => JSON.stringify([generation, global.scopeId, paneId, route?.menu.id, route?.params,
    ...(paneId === null && tab ? [tab] : [])]));
}
