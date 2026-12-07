import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { TransientOverlayScope } from '@ap/ui';

export type EditorOverlaysController = {
  /** Reactive flag: true while at least one owned modal content element is mounted. */
  hasModal: boolean;
  /** Live synchronous check for event handlers and focus callbacks. */
  hasModalNow: () => boolean;
  /** True only when `target` is inside a currently mounted owned modal or popup overlay. */
  contains: (target: EventTarget | null) => boolean;
  /** Callback passed to `TransientOverlayScope` wrapping editor-owned portals. */
  onOverlayChange: (element: HTMLElement, kind: 'modal' | 'popup', mounted: boolean) => void;
};

/**
 * Tracks real mounted overlays (modals and popups) owned by an editor surface.
 * A pending lazy chunk mounts nothing, so it registers nothing until its content actually mounts.
 */
export function useEditorOverlays(): EditorOverlaysController {
  const modals = useRef(new Set<HTMLElement>());
  const popups = useRef(new Set<HTMLElement>());
  const [hasModal, setHasModal] = useState(false);
  const onOverlayChange = useCallback((element: HTMLElement, kind: 'modal' | 'popup', mounted: boolean) => {
    const bucket = kind === 'modal' ? modals.current : popups.current;
    if (mounted) bucket.add(element);
    else bucket.delete(element);
    if (kind === 'modal') {
      const next = modals.current.size > 0;
      setHasModal(current => current === next ? current : next);
    }
  }, []);
  const hasModalNow = useCallback(() => modals.current.size > 0, []);
  const contains = useCallback((target: EventTarget | null) => {
    if (!(target instanceof Node)) return false;
    for (const element of modals.current) if (element.contains(target)) return true;
    for (const element of popups.current) if (element.contains(target)) return true;
    return false;
  }, []);
  return useMemo(() => ({ hasModal, hasModalNow, contains, onOverlayChange }), [hasModal, hasModalNow, contains, onOverlayChange]);
}

export function EditorOverlays({ overlays, active = true, enabled = true, children }: {
  overlays: EditorOverlaysController;
  active?: boolean;
  enabled?: boolean;
  children: ReactNode;
}) {
  return <TransientOverlayScope active={active} onOverlayChange={enabled ? overlays.onOverlayChange : undefined}>{children}</TransientOverlayScope>;
}
