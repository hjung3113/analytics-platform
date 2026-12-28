import { useContext, useEffect, useLayoutEffect, useRef } from 'react';
import { useHostPlatformSelectorOptional, type HostPlatform } from '@ap/kernel/host';
import { PanelRestContext } from './panelContext';

type Owner = readonly [HostPlatform['adapter'], HostPlatform['session'], HostPlatform['revision'], HostPlatform['global']['scopeId']];
const ownerOf = ({ adapter, session, revision, global }: HostPlatform): Owner => [adapter, session, revision, global.scopeId];
const sameOwner = (a: Owner | null, b: Owner | null) => a === b || (a !== null && b !== null && a.every((part, index) => Object.is(part, b[index])));

/**
 * The latest `value` while the enclosing `PanelWorkspace` panel is awake, and the last one it had awake while the panel rests: a back tab, or further from
 * the visible area than a quarter of its height, without focus inside. What waits is the work that a change of the returned value would start: a memo, an effect,
 * a query key, a memoised child. A computation written straight into the render of the reader still runs on each of its renders. Build the
 * title and the body of a panel from the same held value. A change of adapter, session, platform revision or Scope passes the value of that render
 * at once and holds it from there: derive or clear a selection in that render, not in a later effect. Outside a panel it is always the latest.
 */
export function useRestingValue<T>(value: T): T {
  const rest = useContext(PanelRestContext);
  const owner = useHostPlatformSelectorOptional(ownerOf, sameOwner);
  const { join, recheckFocus } = rest ?? {};
  useEffect(() => join?.(), [join]);
  // Not state: a value built in render is a new one each time, and taking it must not render again.
  const held = useRef({ value, owner });
  const holds = rest?.resting === true && sameOwner(held.current.owner, owner);
  useLayoutEffect(() => {
    if (holds) return;
    held.current = { value, owner };
    recheckFocus?.();
  });
  return holds ? held.current.value : value;
}
