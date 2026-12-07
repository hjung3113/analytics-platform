import { useCallback, useRef, useState } from 'react';

/** Move one editor DOM host between surfaces while its React portal keeps the controls mounted. */
export function useQueryEditorHost({ enabled }: { enabled: boolean }) {
  const [host] = useState(() => enabled && typeof document !== 'undefined'
    ? Object.assign(document.createElement('div'), { className: 'contents' })
    : null);
  const focusBeforeDetach = useRef<HTMLElement | null>(null);
  const adopt = useCallback((parent: HTMLDivElement | null) => {
    if (!host || !parent) return;
    const active = document.activeElement;
    const focused = active instanceof HTMLElement && host.contains(active) ? active : focusBeforeDetach.current;
    focusBeforeDetach.current = null;
    if (host.parentElement !== parent) parent.appendChild(host);
    if (focused && host.contains(focused) && document.activeElement !== focused) focused.focus({ preventScroll: true });
    return () => {
      // React clears the old surface's ref before it removes the DOM and the browser blurs the control.
      const activeAtDetach = document.activeElement;
      if (host.parentElement === parent && activeAtDetach instanceof HTMLElement && host.contains(activeAtDetach)) {
        focusBeforeDetach.current = activeAtDetach;
      }
    };
  }, [host]);
  return { host, adopt };
}
