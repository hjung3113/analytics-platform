import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * Keep a portal target mounted while surfaces adopt it, restoring focus only if the move left focus unclaimed.
 * An owner hidden with React `Activity` is not supported: its effect cleanup removes the host from a surface that stays alive.
 */
export function useMovableHost({ enabled, tag = 'div', className, restoreFocus = true, onRelease }: {
  enabled: boolean;
  tag?: 'div' | 'span';
  className?: string;
  restoreFocus?: boolean;
  /** Let a nested movable host capture its focus before this surface is removed. */
  onRelease?: () => void;
}) {
  // Made in the first render, so the first commit already has a target and nothing in it waits for a second one.
  const [host, setHost] = useState<HTMLElement | null>(() => (enabled && typeof document !== 'undefined' ? document.createElement(tag) : null));
  const pendingFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (enabled && !host) setHost(document.createElement(tag));
    if (!enabled && host) {
      pendingFocus.current = null;
      setHost(null);
    }
  }, [enabled, host, tag]);
  useEffect(() => {
    if (!host) return;
    // Let the surface refs capture focus before the owner's host is removed.
    return () => {
      pendingFocus.current = null;
      host.remove();
    };
  }, [host]);
  useLayoutEffect(() => {
    if (host) host.className = className ?? '';
  }, [host, className]);

  const restore = useCallback(() => {
    if (!restoreFocus) {
      pendingFocus.current = null;
      return;
    }
    if (!host?.isConnected) return;
    const target = pendingFocus.current;
    pendingFocus.current = null;
    const { activeElement, body } = host.ownerDocument;
    if (target?.isConnected && host.contains(target) && !target.closest('[hidden]')
      && (activeElement === body || activeElement === null)) {
      target.focus({ preventScroll: true });
    }
  }, [host, restoreFocus]);

  const captureFocus = useCallback(() => {
    const active = host?.ownerDocument.activeElement;
    if (restoreFocus && active instanceof HTMLElement && host?.contains(active)) {
      pendingFocus.current = active;
      return active;
    }
  }, [host, restoreFocus]);

  const adopt = useCallback((parent: HTMLElement | null) => {
    if (!host || !parent) return;
    if (host.parentElement !== parent) {
      captureFocus();
      parent.appendChild(host);
    }
    restore();
    // React invokes the old ref's cleanup before removing its surface and blurring its controls.
    return () => {
      if (host.parentElement !== parent) return;
      if (captureFocus()) onRelease?.();
    };
  }, [host, restore, captureFocus, onRelease]);

  // A ref can adopt the host before an ancestor portal has attached to the document.
  useLayoutEffect(restore);
  return { host, adopt, captureFocus };
}
