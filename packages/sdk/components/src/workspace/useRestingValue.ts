import { useContext, useEffect, useLayoutEffect, useRef } from 'react';
import { useHostPlatformSelectorOptional, type HostPlatform } from '@ap/kernel/host';
import { PanelRestContext } from './panelContext';

type Owner = readonly [HostPlatform['session'], HostPlatform['revision'], HostPlatform['global']['scopeId']];
const ownerOf = ({ session, revision, global }: HostPlatform): Owner => [session, revision, global.scopeId];
const sameOwner = (a: Owner | null, b: Owner | null) => a === b || (a !== null && b !== null && a.every((part, index) => Object.is(part, b[index])));

/**
 * The latest `value` while the enclosing `PanelWorkspace` panel is awake, and the last one it had awake while the panel rests: a back tab, or further from
 * the visible area than a quarter of its height, without focus inside. The work that follows from the value is skipped until the panel comes back. Build the
 * title and the body of a panel from the same held value. A change of session, platform revision or Scope passes the latest value at once. Outside a panel
 * it is always the latest.
 */
export function useRestingValue<T>(value: T): T {
  const rest = useContext(PanelRestContext);
  const owner = useHostPlatformSelectorOptional(ownerOf, sameOwner);
  const join = rest?.join;
  useEffect(() => join?.(), [join]);
  // Not state: a value built in render is a new one each time, and taking it must not render again.
  const held = useRef({ value, owner });
  const holds = rest?.resting === true && sameOwner(held.current.owner, owner);
  useLayoutEffect(() => { if (!holds) held.current = { value, owner }; });
  return holds ? held.current.value : value;
}
