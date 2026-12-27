import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { workspaceDock, workspaceTab } from '../dock/focusTab';
import { claimWorkspaceStrip, scrollContainerOf, stickyChromeHeight, watchVisibleArea } from '../visibleArea';
import { GROUP, watchDock } from './dockGeometry';
import { isAboveScreen, watchOnScreen } from './onScreen';
import type { GeometryWatch } from './usePointerDrag';

/** px: more than any page is long, so a primary below the visible area still counts as not passed. */
const FAR_BELOW = 10_000_000;

/** The sideways scrolling row that holds `group`, if any. */
const wideRowOf = (group: HTMLElement, dock: Element): HTMLElement | null => {
  const row = group.closest<HTMLElement>('[data-dock-scrolls]');
  return row?.closest('[data-dock-layout]') === dock ? row : null;
};

function isOutSideways(group: HTMLElement, row: HTMLElement | null): boolean {
  if (!row) return false;
  const [own, view] = [group.getBoundingClientRect(), row.getBoundingClientRect()];
  return own.right <= view.left || own.left >= view.right;
}

/** Mounted only while the strip shows, so its cleanup is the one place where focus can go away with it. */
function StripRegion({ label, height, cover, onPress, onFocusLost, children }: {
  label: string; height: number; cover: number; onPress: (pointerId: number) => void; onFocusLost: () => void; children: ReactNode;
}) {
  const region = useRef<HTMLDivElement>(null);
  // React carries focus events out of portals, so a menu opened from the strip counts as inside it.
  const focused = useRef<EventTarget | null>(null);
  useLayoutEffect(() => {
    const element = region.current;
    return () => {
      const active = element?.ownerDocument.activeElement;
      if (active && (element.contains(active) || active === focused.current)) onFocusLost();
    };
  }, [onFocusLost]);
  // The layer has the size of the workspace frame and no height in the flow: the sticky strip inside it leaves with the workspace.
  return <div className="pointer-events-none absolute inset-0 z-1">
    <div ref={region} role="region" aria-label={label} data-workspace-primary-strip
      className="pointer-events-auto sticky top-(--workspace-strip-top) h-(--workspace-strip-height) overflow-clip border-b border-border-subtle bg-surface-canvas"
      style={{ '--workspace-strip-top': `${cover}px`, '--workspace-strip-height': `${height}px` } as CSSProperties}
      onFocusCapture={event => { focused.current = event.target; }}
      onPointerDownCapture={event => { onPress(event.pointerId); }}>
      {children}
    </div>
  </div>;
}

/**
 * The strip a stacked workspace shows under the page's sticky chrome once the group of its primary panel has scrolled away above (#4934).
 * Mount it only while the workspace is stacked and nothing is maximized. No height reads it; only reveals do, through `claimWorkspaceStrip`.
 */
export function WorkspacePrimaryStrip({ root, primaryId, label, height, render, onFocusLost }: {
  root: RefObject<HTMLElement | null>; primaryId: string; label: string; height: number; render: () => ReactNode;
  /** Focus was inside the strip when it went away. */
  onFocusLost: () => void;
}) {
  /** px of sticky chrome above the shown strip; `null` while it is absent. */
  const [cover, setCover] = useState<number | null>(null);
  const pressed = useRef(new Set<number>());
  const press = useCallback((pointerId: number) => { pressed.current.add(pointerId); }, []);
  // After paint: the workspace root's ref is set only after the layout effects of its children.
  useEffect(() => {
    const workspace = root.current;
    const dock = workspaceDock(workspace);
    if (!workspace || !(dock instanceof HTMLElement) || typeof IntersectionObserver === 'undefined') return;
    const page = workspace.closest('[data-platform-page]');
    const held = pressed.current;
    let watched: { group: HTMLElement; container: HTMLElement | null; inset: number; stop: (() => void) | null } | null = null;
    let row: HTMLElement | null = null;
    let settling: ReturnType<typeof setTimeout> | undefined;
    const groupOf = () => workspaceTab(workspace, primaryId)?.closest<HTMLElement>(GROUP) ?? null;
    const update = () => {
      const group = groupOf();
      const container = scrollContainerOf(workspace);
      const chrome = stickyChromeHeight(page);
      // Whole px: the observer's margin may be cut to them.
      const inset = Math.ceil(chrome + height);
      if (watched?.group !== group || watched?.container !== container || watched?.inset !== inset) {
        watched?.stop?.();
        watched = group && { group, container, inset, stop: watchOnScreen(group, container, { top: -inset, bottom: FAR_BELOW }, update) };
      }
      const nextRow = group && wideRowOf(group, dock);
      if (nextRow !== row) {
        row?.removeEventListener('scroll', update);
        nextRow?.addEventListener('scroll', update, { passive: true });
        row = nextRow;
      }
      if (group && isAboveScreen(group, container, inset) && !isOutSideways(group, row)) setCover(chrome);
      // A press inside keeps the strip, or the click it makes would find nothing.
      else if (held.size === 0) setCover(null);
    };
    const release = (event: Event) => {
      if (event.type === 'blur') {
        if (event.target !== window) return;
        held.clear();
      } else held.delete((event as PointerEvent).pointerId);
      if (held.size > 0) return;
      // The click of a release comes right after it.
      clearTimeout(settling);
      settling = setTimeout(update, 0);
    };
    const RELEASES = ['pointerup', 'pointercancel', 'lostpointercapture', 'blur'] as const;
    RELEASES.forEach(type => { window.addEventListener(type, release, true); });
    let geometry: GeometryWatch | null = null;
    let syncing = false;
    geometry = watchDock(dock, () => {
      // An observer may report while a group is being added to it.
      if (syncing) return;
      syncing = true;
      geometry?.sync?.();
      syncing = false;
      update();
    }, { scroll: false });
    const stopArea = watchVisibleArea(workspace, update);
    const unclaim = claimWorkspaceStrip(workspace, { height, primaryBottom: () => groupOf()?.getBoundingClientRect().bottom ?? null });
    update();
    return () => {
      unclaim();
      stopArea();
      geometry?.stop();
      watched?.stop?.();
      row?.removeEventListener('scroll', update);
      clearTimeout(settling);
      RELEASES.forEach(type => { window.removeEventListener(type, release, true); });
    };
  }, [root, primaryId, height]);
  return cover === null ? null
    : <StripRegion label={label} height={height} cover={cover} onPress={press} onFocusLost={onFocusLost}>{render()}</StripRegion>;
}
