import { useState } from 'react';
import { useHostPlatform, useQueryEngine } from './hooks';

/** Key temporary screen UI by the current session, Scope, pane, menu and route parameters. */
export function useScreenIdentity(): string {
  const { session, global, paneId, route } = useHostPlatform();
  const { gen } = useQueryEngine();
  const [snapshot, setSnapshot] = useState({ session, epoch: 0 });
  const epoch = snapshot.session === session ? snapshot.epoch : snapshot.epoch + 1;
  if (snapshot.session !== session) setSnapshot({ session, epoch });
  return JSON.stringify([gen, epoch, global.scopeId, paneId, route?.menu.id, route?.params]);
}
