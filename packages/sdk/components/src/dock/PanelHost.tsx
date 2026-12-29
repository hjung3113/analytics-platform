import { memo, useContext, useLayoutEffect, useRef, useState } from 'react';
import { isFocusUnclaimed, TransientOverlayScope, useFocusHome } from '@ap/ui';
import { useAnalysisSelectionSourceHighlighted } from '@ap/kernel/host';
import type { DockEdit, DockPanel } from './dockTypes';
import { DockChartPaneEngaged, DockChartPaneId } from './DockChartHead';
import { PanelBoundary } from './PanelBoundary';
import { PanelRest, type PanelRestHandle } from './PanelRest';
import { WorkspacePanelVisibleContext } from '../workspace/panelContext';
import { PageBoundContext, PageFlowContext } from '../pageFlow';
import { isProgrammaticFocus } from './programmaticFocus';
import { commitDockPanelGeometry, deferDockPanelReveal, RESIZE_END } from './panelGeometry';

const PEEK_TOP = 48;
const PEEK_HEIGHT = 440;
const HEADER_HEIGHT = 42;

/** The panel's content root. Visibility is derived from the layout, not from engine events, so a reconcile never flickers it. */
export const PanelHost = memo(function PanelHost({
  id, instanceId, panel, visible, geometry, mergeChartHead, fitPeek, peekHeightFloor = PEEK_HEIGHT, onEdit,
}: {
  id: string; instanceId: string; panel: DockPanel | undefined; visible: boolean; geometry: string; mergeChartHead: boolean;
  fitPeek: boolean; peekHeightFloor?: number; onEdit: (edit: DockEdit) => void;
}) {
  const parentVisible = useContext(WorkspacePanelVisibleContext);
  // The retained body is outside its header strip and can contain controls beside the chart.
  const trackEngagement = mergeChartHead && parentVisible && visible;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  useLayoutEffect(() => {
    if (!mergeChartHead || trackEngagement) return;
    setHovered(false);
    setFocused(false);
  }, [mergeChartHead, trackEngagement]);
  const sourceHighlighted = useAnalysisSelectionSourceHighlighted(panel?.analysisSelectionSourceId ?? id);
  // A panel keeps the focus of a control inside it that goes away, as when a reason turns into the panel's body.
  const home = useFocusHome<HTMLDivElement>();
  const host = home.ref;
  const content = useRef<HTMLDivElement>(null);
  const rest = useRef<PanelRestHandle>(null);
  const previous = useRef<{ shown: boolean; geometry: string } | undefined>(undefined);
  useLayoutEffect(() => {
    const element = host.current;
    const shown = visible && parentVisible;
    const before = previous.current;
    previous.current = { shown, geometry };
    if (!element || !shown || typeof ResizeObserver === 'undefined') return;
    const root = element.closest('[data-dock-layout]');
    const slot = element.closest('.dv-content-container');
    const observed = new Map<Element, { width: number; height: number }>();
    const whileHeld = new Map<Element, { width: number; height: number }>();
    let pending = false;
    let frame: number | undefined;
    const schedule = () => {
      pending = true;
      if (frame !== undefined || root?.hasAttribute('data-dock-resizing')) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        if (root?.hasAttribute('data-dock-resizing')) return;
        pending = false;
        deferDockPanelReveal(element, false);
        commitDockPanelGeometry([element]);
      });
    };
    const finishResize = () => {
      if (pending) schedule();
      if (!whileHeld.size) return;
      // ResizeObserver reports the temporary frame size even while the body is
      // frozen. Releasing back to its original size needs no chart fit.
      requestAnimationFrame(() => {
        for (const [target, before] of whileHeld) {
          const rect = target.getBoundingClientRect();
          if (Math.abs(rect.width - before.width) >= 1 || Math.abs(rect.height - before.height) >= 1) schedule();
        }
        whileHeld.clear();
      });
    };
    root?.addEventListener(RESIZE_END, finishResize);
    if (before && (!before.shown || before.geometry !== geometry)) {
      if (!before.shown) deferDockPanelReveal(element, true);
      schedule();
    }
    const observer = new ResizeObserver(entries => {
      for (const { target, contentRect: { width, height } } of entries) {
        const last = observed.get(target);
        if (last?.width === width && last.height === height) continue;
        if (root?.hasAttribute('data-dock-resizing')) {
          if (last) whileHeld.set(target, last);
          continue;
        }
        whileHeld.delete(target);
        observed.set(target, { width, height });
        if (last) schedule();
      }
    });
    observer.observe(element);
    if (slot) observer.observe(slot);
    return () => {
      observer.disconnect();
      root?.removeEventListener(RESIZE_END, finishResize);
      whileHeld.clear();
      deferDockPanelReveal(element, false);
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [visible, parentVisible, geometry, host]);
  useLayoutEffect(() => {
    const element = content.current;
    if (!fitPeek || !element) return;
    const fit = () => {
      const frame = element.closest<HTMLElement>('[data-dock-floating]');
      if (!frame) return;
      // The content keeps `h-full` so fill-height bodies (charts) get a height. Its natural height is read with the height released for this one
      // synchronous read (no paint in between), so the measure never echoes the peek's current size: short content shrinks back to the floor.
      element.style.height = 'auto';
      const natural = element.scrollHeight;
      element.style.height = '';
      const available = (element.closest('[data-dock-layout]')?.getBoundingClientRect().height ?? 0) - PEEK_TOP;
      if (available > 0) frame.style.height = `${Math.min(PEEK_HEIGHT, available, Math.max(peekHeightFloor, Math.ceil(natural) + HEADER_HEIGHT))}px`;
    };
    const observer = new ResizeObserver(fit);
    fit();
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    return () => { observer.disconnect(); };
  }, [fitPeek, peekHeightFloor]);
  return <div ref={host} id={`${instanceId}-panel-${id}`} role="tabpanel" aria-labelledby={`${instanceId}-tab-${id}`} aria-hidden={!visible ? true : undefined} data-dock-panel={id} data-dock-visible={visible} data-workspace-primary={panel?.primary ? '' : undefined} data-analysis-source-highlighted={visible && sourceHighlighted ? '' : undefined} inert={!visible} tabIndex={-1} className="h-full min-h-0 min-w-0 scrollbar-panel overflow-auto focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
    onPointerOver={trackEngagement ? event => {
      if (event.target instanceof Node && event.currentTarget.contains(event.target)) setHovered(true);
    } : undefined}
    onPointerOut={trackEngagement ? event => {
      if (event.currentTarget.contains(event.target as Node) && !(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setHovered(false);
    } : undefined}
    onBlur={event => {
      home.onBlur(event);
      rest.current?.blurred();
      if (trackEngagement && event.currentTarget.contains(event.target) && !event.currentTarget.contains(event.relatedTarget)) setFocused(false);
    }}
    onFocus={event => {
      home.onFocus(event);
      rest.current?.focused(event.target);
      if (trackEngagement && event.currentTarget.contains(event.target)) setFocused(true);
      // Focus moving into the panel from outside it is the user choosing the panel. Not: focus the dock itself moved, a held recovery focus,
      // or an event of a nested layout (its panel belongs to that layout's edit channel).
      if (isProgrammaticFocus() || isFocusUnclaimed(event.currentTarget.ownerDocument)) return;
      const root = event.currentTarget.closest('[data-dock-layout]');
      if (event.target instanceof Element && event.target.closest('[data-dock-layout]') !== root) return;
      // The frame holds unclaimed focus, not a control of the panel: leaving the frame for a control counts as entering from outside.
      if (!(event.relatedTarget instanceof Node && event.relatedTarget !== event.currentTarget && event.currentTarget.contains(event.relatedTarget))) onEdit({ kind: 'activate', panelId: id, user: true });
    }}>
    {/* A panel is a page-flow boundary: a workspace stacked inside it scrolls inside the panel and never changes the page around the dock. */}
    <PageFlowContext.Provider value={null}><PageBoundContext.Provider value={null}><TransientOverlayScope active={visible}><WorkspacePanelVisibleContext.Provider value={parentVisible && visible}><div ref={content} data-dock-panel-content className="h-full min-w-0 w-full"><DockChartPaneId.Provider value={mergeChartHead ? id : null}><DockChartPaneEngaged.Provider value={trackEngagement && (hovered || focused)}><PanelRest ref={rest} host={host} shown={visible && parentVisible} geometry={geometry}><PanelBoundary render={panel?.render} /></PanelRest></DockChartPaneEngaged.Provider></DockChartPaneId.Provider></div></WorkspacePanelVisibleContext.Provider></TransientOverlayScope></PageBoundContext.Provider></PageFlowContext.Provider>
  </div>;
});
