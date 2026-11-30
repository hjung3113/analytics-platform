import { useCallback, useEffect, useRef, useState } from 'react';
import { drillDestinationOf, paneRootOf } from '../state/pageFocus';

type MenuRect = Pick<DOMRectReadOnly, 'left' | 'top' | 'width' | 'height'>;
export type PointMenuAnchor =
  | { kind: 'pointer'; left: number; top: number; plot: MenuRect }
  | ({ kind: 'point' } & MenuRect);

export function sameMenuRect(a: MenuRect, b: MenuRect) {
  return a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;
}

/**
 * Keep the picker selection independent from the point that opened the menu.
 * The focus session survives closing until Radix releases focus.
 */
export function usePointMenu(url: string) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [target, setTarget] = useState<{ key: string; anchor?: PointMenuAnchor } | null>(null);
  const chartRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const session = useRef<{ opener: HTMLElement | null; url: string; stay: boolean } | null>(null);
  const currentUrl = useRef(url);
  useEffect(() => { currentUrl.current = url; }, [url]);
  const openMenu = useCallback((key: string, opener: HTMLElement | null, anchor?: PointMenuAnchor) => {
    session.current = { opener, url, stay: false };
    setTarget({ key, anchor });
  }, [url]);
  const movePointAnchor = useCallback((key: string, anchor: Extract<PointMenuAnchor, { kind: 'point' }>) => {
    setTarget(previous => previous?.key === key && previous.anchor?.kind === 'point' ? { key, anchor } : previous);
  }, []);
  /** The chosen action changes the URL but stays on this chart (06 §16): close focus returns to the opener, not to the drill destination. */
  const stayOnChart = useCallback(() => { if (session.current) session.current.stay = true; }, []);
  const close = useCallback(() => setTarget(null), []);
  const reset = useCallback(() => { setSelectedKey(null); setTarget(null); }, []);

  const onCloseAutoFocus = (event: Event) => {
    event.preventDefault();
    const closed = session.current;
    session.current = null;
    if (!closed) return;
    const active = document.activeElement;
    if (closed.url !== currentUrl.current && !closed.stay) {
      // Modal focus trapping can intercept PlatformPage's layout-effect focus before close.
      // Complete that handoff after the scope is released; never restore the old opener.
      if (!active || active === document.body || contentRef.current?.contains(active)) {
        const scope = paneRootOf(closed.opener) ?? document;
        const destination = drillDestinationOf(scope);
        destination?.focus({ preventScroll: true });
      }
      return;
    }
    if (!closed.opener?.isConnected) return;
    // A consumer action may have already focused its destination or opened another surface.
    if (active && active !== document.body && active !== closed.opener && !contentRef.current?.contains(active)) return;
    closed.opener.focus({ preventScroll: true });
  };

  return { selectedKey, setSelectedKey, target, openMenu, movePointAnchor, stayOnChart, close, reset, chartRef, triggerRef, contentRef, onCloseAutoFocus };
}
