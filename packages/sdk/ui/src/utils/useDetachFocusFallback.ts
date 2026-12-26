import { useCallback, useEffect, useInsertionEffect, useLayoutEffect, useRef } from 'react';

type ExtraContainers = () => readonly (HTMLElement | null | undefined)[];
type DetachFocusFallbackOptions =
  | ExtraContainers
  | {
      mode?: 'detach' | 'region';
      extraContainers?: ExtraContainers;
    };

function isDisabledControl(el: HTMLElement): boolean {
  try {
    return el.matches(':disabled');
  } catch {
    return false;
  }
}

function findOwnedPortal(
  trigger: HTMLElement,
  target: Node,
  extraContainers?: ExtraContainers,
): HTMLElement | null {
  const controlledIds = trigger.getAttribute('aria-controls');
  if (controlledIds) {
    for (const id of controlledIds.split(/\s+/)) {
      if (!id) continue;
      const controlled = document.getElementById(id);
      if (controlled?.contains(target)) return controlled;
    }
  }
  const extras = extraContainers?.();
  if (extras) {
    for (const container of extras) {
      if (container?.contains(target)) return container;
    }
  }
  return null;
}

function portalRootUnderBody(portal: HTMLElement): HTMLElement | null {
  let node: HTMLElement | null = portal;
  while (node && node.parentElement && node.parentElement !== document.body) {
    node = node.parentElement;
  }
  return node?.parentElement === document.body ? node : null;
}

/**
 * Keeps keyboard focus from dropping to `document.body` when a focused control (or a portaled layer it opened)
 * unmounts or becomes natively disabled (#3587, #3600, #3684, #4819).
 *
 * - Default (`detach`) mode: watches a conditionally rendered element; reads `document.activeElement` when React
 *   detaches the ref and calls `onFallback` in a layout effect if the focused node is disconnected and nothing else
 *   claimed focus in the same commit.
 * - Region (`{ mode: 'region' }`) mode: watches a persistent region element via DOM `focusin`/`focusout` and a
 *   `MutationObserver` so descendant re-renders are covered without timers or retries.
 */
export function useDetachFocusFallback(
  onFallback: () => void,
  options?: DetachFocusFallbackOptions,
) {
  const mode = typeof options === 'object' && options !== null ? (options.mode ?? 'detach') : 'detach';
  const extraContainers = typeof options === 'function' ? options : options?.extraContainers;

  const current = useRef<HTMLElement | null>(null);
  const lost = useRef<{ active: HTMLElement; watched: HTMLElement } | null>(null);
  const fallbackRef = useRef(onFallback);
  const containersRef = useRef(extraContainers);
  const modeRef = useRef(mode);
  const attachedRegionRef = useRef<HTMLElement | null>(null);
  const pendingRegionDetachRef = useRef(false);
  const cleanupRegionRef = useRef<(() => void) | null>(null);

  useInsertionEffect(() => {
    fallbackRef.current = onFallback;
    containersRef.current = extraContainers;
    modeRef.current = mode;
  });

  const attachRegion = useCallback((region: HTMLElement) => {
    let claimed: HTMLElement | null = null;
    let ownedPortal: HTMLElement | null = null;
    let portalObserver: MutationObserver | null = null;
    let windowBlurred = false;

    const initial = document.activeElement;
    if (
      initial instanceof HTMLElement
      && region.contains(initial)
      && initial !== region
      && !isDisabledControl(initial)
      && (typeof document.hasFocus !== 'function' || document.hasFocus())
    ) {
      claimed = initial;
    }

    const clearPortalObserver = () => {
      portalObserver?.disconnect();
      portalObserver = null;
    };

    const clearClaim = () => {
      claimed = null;
      ownedPortal = null;
      clearPortalObserver();
    };

    const checkLost = () => {
      if (!claimed) return;
      if (claimed.isConnected && !isDisabledControl(claimed)) {
        if (ownedPortal && !ownedPortal.isConnected) {
          ownedPortal = null;
          clearPortalObserver();
        }
        return;
      }

      const active = document.activeElement;

      if (ownedPortal && ownedPortal.isConnected && active instanceof Node && ownedPortal.contains(active)) {
        return;
      }

      const focusDropped = active === null || active === document.body || active === claimed;
      if (!focusDropped) {
        clearClaim();
        return;
      }

      if (windowBlurred || document.visibilityState === 'hidden') {
        clearClaim();
        return;
      }

      clearClaim();
      fallbackRef.current();
    };

    const watchPortal = (portal: HTMLElement) => {
      if (ownedPortal === portal && portalObserver) return;
      clearPortalObserver();
      ownedPortal = portal;
      portalObserver = new MutationObserver(() => {
        checkLost();
      });
      portalObserver.observe(portal, { childList: true, subtree: true });
      const parent = portal.parentElement;
      if (parent) portalObserver.observe(parent, { childList: true });
      const bodyRoot = portalRootUnderBody(portal);
      if (bodyRoot?.parentElement && bodyRoot.parentElement !== parent) {
        portalObserver.observe(bodyRoot.parentElement, { childList: true });
      }
    };

    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) {
        clearClaim();
        return;
      }
      if (windowBlurred || (typeof document.hasFocus === 'function' && !document.hasFocus())) {
        clearClaim();
        return;
      }
      if (region.contains(target)) {
        const innerRegion = target.closest('[role="region"][tabindex="-1"]');
        if (innerRegion && innerRegion !== region && region.contains(innerRegion)) {
          clearClaim();
          return;
        }
        clearPortalObserver();
        ownedPortal = null;
        claimed = target === region ? null : target;
        return;
      }
      if (claimed) {
        if (ownedPortal && ownedPortal.isConnected && ownedPortal.contains(target)) {
          return;
        }
        const portal = findOwnedPortal(claimed, target, containersRef.current);
        if (portal) {
          watchPortal(portal);
          return;
        }
      }
      clearClaim();
    };

    const onFocusOut = (event: FocusEvent) => {
      if (!claimed) return;
      const target = event.target;
      const related = event.relatedTarget;

      if (related instanceof HTMLElement) {
        if (region.contains(related)) return;
        if (ownedPortal?.contains(related)) return;
        if (findOwnedPortal(claimed, related, containersRef.current)) return;
      }

      if (related === null || related === document.body) {
        if (ownedPortal && target instanceof Node && ownedPortal.contains(target)) {
          if (!claimed.isConnected || isDisabledControl(claimed)) {
            queueMicrotask(checkLost);
          }
          return;
        }
        // Chrome sends focusout for a control it is removing while that control is still connected. Only after the
        // running task is it known whether the person left the control or the control left the page.
        const left = claimed;
        queueMicrotask(() => {
          if (claimed === left && left.isConnected && !isDisabledControl(left) && document.activeElement !== left) clearClaim();
        });
      }
    };

    const onWindowBlur = () => {
      windowBlurred = true;
    };
    const onWindowFocus = () => {
      windowBlurred = false;
    };

    const regionObserver = new MutationObserver(() => {
      checkLost();
    });
    regionObserver.observe(region, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['disabled'],
    });
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut, true);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('focus', onWindowFocus);

    return () => {
      regionObserver.disconnect();
      clearPortalObserver();
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('focusout', onFocusOut, true);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('focus', onWindowFocus);
      claimed = null;
      ownedPortal = null;
    };
  }, []);

  const watch = useCallback((node: HTMLElement | null) => {
    if (modeRef.current === 'region') {
      current.current = node;
      if (node) {
        pendingRegionDetachRef.current = false;
        if (attachedRegionRef.current === node) return;
        cleanupRegionRef.current?.();
        attachedRegionRef.current = node;
        cleanupRegionRef.current = attachRegion(node);
      } else {
        pendingRegionDetachRef.current = true;
      }
      return;
    }

    cleanupRegionRef.current?.();
    cleanupRegionRef.current = null;
    attachedRegionRef.current = null;
    pendingRegionDetachRef.current = false;

    if (node) {
      // StrictMode re-attaches the same element right after its fake detach; withdraw the detach note.
      if (lost.current?.watched === node) lost.current = null;
      current.current = node;
      return;
    }
    const previous = current.current;
    current.current = null;
    if (!previous || lost.current) return;
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return;
    const inExtra = containersRef.current?.().some(container => container?.contains(active)) ?? false;
    if (previous.contains(active) || inExtra) {
      lost.current = { active, watched: previous };
    }
  }, [attachRegion]);

  useLayoutEffect(() => {
    if (modeRef.current === 'region') {
      if (pendingRegionDetachRef.current) {
        pendingRegionDetachRef.current = false;
        attachedRegionRef.current = null;
        cleanupRegionRef.current?.();
        cleanupRegionRef.current = null;
      }
      return;
    }
    const entry = lost.current;
    lost.current = null;
    if (!entry) return;
    if (entry.active.isConnected || document.activeElement !== document.body) return;
    fallbackRef.current();
  });

  useEffect(() => () => {
    pendingRegionDetachRef.current = false;
    attachedRegionRef.current = null;
    cleanupRegionRef.current?.();
    cleanupRegionRef.current = null;
  }, []);

  return watch;
}
