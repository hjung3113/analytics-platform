import { useCallback, useLayoutEffect, useRef } from 'react';
import { isFocusUnclaimed } from '@ap/ui';
import { drillDestinationOf, drillScopeOf } from '../state/pageFocus';
import { useContextState } from './useContextState';

type MenuRect = Pick<DOMRectReadOnly, 'left' | 'top' | 'width' | 'height'>;
export type PointMenuAnchor =
  | { kind: 'pointer'; summary?: true; left: number; top: number; plot: MenuRect }
  | ({ kind: 'point' } & MenuRect);

export function sameMenuRect(a: MenuRect, b: MenuRect) {
  return a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;
}

/**
 * The menu owns its opening point. Its focus session survives closing until Radix releases focus.
 */
export function usePointMenu<Key = string>(url: string, owner: string) {
  const [target, setTarget] = useContextState<{ key: Key; anchor?: PointMenuAnchor } | null>(owner, null);
  const chartRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const session = useRef<{ opener: HTMLElement | null; url: string; stay: boolean } | null>(null);
  const currentUrl = useRef(url);
  useLayoutEffect(() => { currentUrl.current = url; }, [url]);
  const openMenu = useCallback((key: Key, opener: HTMLElement | null, anchor?: PointMenuAnchor) => {
    session.current = { opener, url, stay: false };
    setTarget({ key, anchor });
  }, [url, setTarget]);
  const movePointAnchor = useCallback((key: Key, anchor: Extract<PointMenuAnchor, { kind: 'point' }>) => {
    setTarget(previous => previous?.key === key && previous.anchor?.kind === 'point' ? { key, anchor } : previous);
  }, [setTarget]);
  /** The chosen action changes the URL but stays on this chart (06 §16): close focus returns to the opener, not to the drill destination. */
  const stayOnChart = useCallback(() => { if (session.current) session.current.stay = true; }, []);
  const close = useCallback(() => setTarget(null), [setTarget]);

  const onCloseAutoFocus = (event: Event) => {
    event.preventDefault();
    const closed = session.current;
    session.current = null;
    if (!closed) return;
    const active = document.activeElement;
    if (closed.url !== currentUrl.current && !closed.stay) {
      // Modal focus trapping can intercept PlatformPage's layout-effect focus before close.
      // Complete that handoff after the scope is released; never restore the old opener.
      if (isFocusUnclaimed() || contentRef.current?.contains(active)) {
        const destination = drillDestinationOf(drillScopeOf(closed.opener) ?? document);
        destination?.focus({ preventScroll: true });
      }
      return;
    }
    if (!closed.opener?.isConnected) return;
    // A consumer action may have already focused its destination or opened another surface.
    if (!isFocusUnclaimed() && active !== closed.opener && !contentRef.current?.contains(active)) return;
    closed.opener.focus({ preventScroll: true });
  };

  return { target, openMenu, movePointAnchor, stayOnChart, close, chartRef, triggerRef, contentRef, onCloseAutoFocus };
}
