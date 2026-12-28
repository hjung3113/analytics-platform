import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { workspaceDock, workspaceTab } from '../dock/focusTab';
import { claimScrollPadding, claimWorkspaceStrip, scrollContainerOf, stickyChromeHeight, watchVisibleArea } from '../visibleArea';
import { GROUP, watchDock } from './dockGeometry';
import { isAboveScreen, watchOnScreen } from './onScreen';
import type { GeometryWatch } from './usePointerDrag';

/** px: more than any page is long, so a target below the visible area still counts as not passed. */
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
  // It clips and does not hide: a hidden overflow would make it the scroll container the strip sticks to.
  // The scroll padding counts the strip, so its own content would lie under it: the browser would scroll the page to bring a focused button out of it. A higher strip of another workspace in the same container can make that padding larger still.
  return <div className="pointer-events-none absolute inset-0 z-1 overflow-clip">
    <div ref={region} role="region" aria-label={label} data-workspace-primary-strip
      className="pointer-events-auto sticky top-(--workspace-strip-top) h-(--workspace-strip-height) overflow-clip border-b border-border-subtle bg-surface-canvas **:scroll-mt-[calc(var(--workspace-strip-top)-var(--workspace-scroll-padding,var(--workspace-strip-top)))]"
      style={{ '--workspace-strip-top': `${cover}px`, '--workspace-strip-height': `${height}px` } as CSSProperties}
      onFocusCapture={event => { focused.current = event.target; }}
      onPointerDownCapture={event => { onPress(event.pointerId); }}>
      {children}
    </div>
  </div>;
}

/**
 * The strip a stacked workspace shows under the page's sticky chrome once no more than its own height of the primary panel's group is left below that
 * chrome (#4934).
 * Mount it only while the workspace is stacked and nothing is maximized. No height reads it; only reveals do, through `claimWorkspaceStrip`.
 */
export function WorkspacePrimaryStrip({ root, primaryId, label, height, render, onFocusLost }: {
  root: RefObject<HTMLElement | null>; primaryId: string; label: string; height: number; render: () => ReactNode;
  /** Focus was inside the strip when it went away. */
  onFocusLost: () => void;
}) {
  /** px of sticky chrome above the shown strip; `null` while it is absent. */
  const [cover, setCover] = useState<number | null>(null);
  /** The pointers pressed inside the strip. */
  const pressed = useRef(new Set<number>());
  const press = useCallback((pointerId: number) => { pressed.current.add(pointerId); }, []);
  // After paint: the workspace root's ref is set only after the layout effects of its children.
  useEffect(() => {
    const workspace = root.current;
    const dock = workspaceDock(workspace);
    // The box the strip lives in: where it ends, nothing of the strip is left.
    const frame = dock?.closest('[data-workspace-frame]');
    if (!workspace || !frame || !(dock instanceof HTMLElement)) return;
    const page = workspace.closest('[data-platform-page]');
    const held = pressed.current;
    let live = true;
    let watched: { group: HTMLElement; container: HTMLElement | null; chrome: number; stop: () => void } | null = null;
    let padded: { container: HTMLElement | null; chrome: number; release?: () => void } | null = null;
    let scroller: HTMLElement | Document | null = null;
    let row: HTMLElement | null = null;
    let settling: ReturnType<typeof setTimeout> | undefined;
    const groupOf = () => workspaceTab(workspace, primaryId)?.closest<HTMLElement>(GROUP) ?? null;
    const update = () => {
      // An observer may still deliver what it had queued before the clean-up.
      if (!live) return;
      const group = groupOf();
      const container = scrollContainerOf(workspace);
      const chrome = stickyChromeHeight(page);
      const inset = chrome + height;
      const port = container ?? workspace.ownerDocument;
      if (port !== scroller) {
        scroller?.removeEventListener('scroll', update);
        port.addEventListener('scroll', update, { passive: true });
        scroller = port;
      }
      // Scrolling decides by itself. The observers wake it up for moves without a scroll, such as content that appears above the workspace.
      if (watched?.group !== group || watched?.container !== container || watched?.chrome !== chrome) {
        watched?.stop();
        const wake = (target: Element, line: number) => watchOnScreen(target, container, { top: -Math.floor(line), bottom: FAR_BELOW }, update);
        const stops = group ? [wake(group, inset), wake(frame, chrome)] : [];
        watched = group && { group, container, chrome, stop: () => { stops.forEach(stop => stop?.()); } };
      }
      if (!padded || padded.container !== container || padded.chrome !== chrome) {
        const release = container ? claimScrollPadding(container, inset) : undefined;
        padded?.release?.();
        padded = { container, chrome, release };
      }
      const nextRow = group && wideRowOf(group, dock);
      if (nextRow !== row) {
        row?.removeEventListener('scroll', update);
        nextRow?.addEventListener('scroll', update, { passive: true });
        row = nextRow;
      }
      if (isAboveScreen(frame, container, chrome)) {
        // Nothing of the strip is left to press.
        held.clear();
        setCover(null);
      } else if (group && isAboveScreen(group, container, inset) && !isOutSideways(group, row)) setCover(chrome);
      // A press inside keeps the strip, or the click it makes would find nothing.
      else if (held.size === 0) setCover(null);
    };
    const release = (event: Event) => {
      if (held.size === 0) return;
      if (event.type === 'blur') {
        if (event.target !== window) return;
        held.clear();
      } else if (event.type === 'keydown') {
        if ((event as KeyboardEvent).key !== 'Escape') return;
        held.clear();
      } else {
        const { button, pointerId } = event as PointerEvent;
        // Another button of a pressed pointer, down or up, comes as a move that names it; a plain move names none (-1).
        if (event.type === 'pointermove' && button === -1) return;
        held.delete(pointerId);
      }
      if (held.size > 0) return;
      // The click of a release comes right after it.
      clearTimeout(settling);
      settling = setTimeout(update, 0);
    };
    const RELEASES = ['pointerup', 'pointercancel', 'lostpointercapture', 'blur', 'keydown', 'pointermove'] as const;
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
      live = false;
      unclaim();
      padded?.release?.();
      stopArea();
      geometry?.stop();
      watched?.stop();
      scroller?.removeEventListener('scroll', update);
      row?.removeEventListener('scroll', update);
      clearTimeout(settling);
      RELEASES.forEach(type => { window.removeEventListener(type, release, true); });
    };
  }, [root, primaryId, height]);
  return cover === null ? null
    : <StripRegion label={label} height={height} cover={cover} onPress={press} onFocusLost={onFocusLost}>{render()}</StripRegion>;
}
