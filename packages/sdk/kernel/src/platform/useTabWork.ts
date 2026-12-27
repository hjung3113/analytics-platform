import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type PlaceDestination, type WorkLoses } from './tab-memory';
import { useTabPlace } from './tabPlace';

export type { PlaceDestination, WorkLoses };
/** `left`: the work this screen had when its tab was left, undefined for a screen that starts new. */
export type TabWork<T> = { left: T | undefined; keep: (value: T, unsaved: boolean, loses?: WorkLoses, keepOnRenewal?: boolean) => boolean };

/**
 * The one piece of work a screen leaves in its live tab while another tab is shown (#4523). Hand it to `keep` in a layout effect after each
 * change, with whether a reload would lose something of the person's and an optional predicate saying whether another address of the same screen would lose a costly part. Pass false as the last argument for values a renewal can read again. `keep` also takes a change after the screen was taken down, for a late answer
 * such as a save: it does nothing once that work is gone or another mount has it, and says so with `false`. Null where a screen has no tab to come back to: a host without
 * `mainTabs`, a board pane, a lent panel, a preview. There leaving loses the work as before.
 */
export function useTabWork<T>(): TabWork<T> | null {
  const target = useTabPlace();
  const store = target?.app.internal.tabWork ?? null;
  const at = target?.at ?? null;
  const [left] = useState(() => store && at ? store.read(at) as T | undefined : undefined);
  /** Whether this mount is on the screen; the object itself names the mount. */
  const drawn = useRef(false);
  useLayoutEffect(() => {
    if (!store || !at) return;
    drawn.current = true;
    return () => { drawn.current = false; store.leave(at, drawn); };
  }, [store, at]);
  const keep = useCallback((value: T, unsaved: boolean, loses?: WorkLoses, keepOnRenewal = true) =>
    store !== null && at !== null && store.put(at, drawn, value, unsaved, drawn.current, loses, keepOnRenewal), [store, at]);
  return useMemo(() => store && at ? { left, keep } : null, [store, at, left, keep]);
}
