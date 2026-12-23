import { memo, useContext, useLayoutEffect, useRef, useState } from 'react';
import { TransientOverlayScope } from '@ap/ui';
import { useAnalysisSelectionSourceHighlighted } from '@ap/kernel/host';
import type { DockEdit, DockPanel } from './dockTypes';
import { DockChartPaneEngaged, DockChartPaneId } from './DockChartHead';
import { PanelBoundary } from './PanelBoundary';
import { WorkspacePanelVisibleContext } from '../workspace/panelContext';
import { PageBoundContext, PageFlowContext } from '../pageFlow';
import { isProgrammaticFocus } from './programmaticFocus';
import { commitDockPanelGeometry, deferDockPanelReveal, RESIZE_END } from './panelGeometry';

const PEEK_TOP = 48;
const PEEK_HEIGHT = 440;
const HEADER_HEIGHT = 42;

type Size = { width: number; height: number };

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
  const host = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const previous = useRef<{ shown: boolean; geometry: string } | undefined>(undefined);
  useLayoutEffect(() => {
    const element = host.current;
    const shown = visible && parentVisible;
    const before = previous.current;
    previous.current = { shown, geometry };
    if (!element || !shown || typeof ResizeObserver === 'undefined') return;
    const root = element.closest('[data-dock-layout]');
    const slot = element.closest('.dv-content-container');
    // Per box, the size last reported and the size the content is fitted to. Only a fit moves `fitted`.
    const boxes = new Map<Element, { present: Size; fitted: Size }>();
    // A fit that the sizes alone do not show: the panel is shown again or placed elsewhere, or a drag began before the fit
    // for the size an earlier release left, so the content was laid out at that size even if this drag returns the box.
    let owed = false;
    let frame: number | undefined;
    const settleFit = () => {
      frame = undefined;
      for (const { present, fitted } of boxes.values()) owed ||= present.width !== fitted.width || present.height !== fitted.height;
      // The end of the drag asks again.
      if (!owed || root?.hasAttribute('data-dock-resizing')) return;
      owed = false;
      for (const box of boxes.values()) box.fitted = box.present;
      deferDockPanelReveal(element, false);
      commitDockPanelGeometry([element]);
    };
    const schedule = () => { frame ??= requestAnimationFrame(settleFit); };
    const finishResize = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      // The last report can be a preview size. The observer corrects it after the first frame's callbacks, so the second frame compares.
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(settleFit); });
    };
    root?.addEventListener(RESIZE_END, finishResize);
    if (before && (!before.shown || before.geometry !== geometry)) {
      if (!before.shown) deferDockPanelReveal(element, true);
      owed = true;
      schedule();
    }
    const observer = new ResizeObserver(entries => {
      for (const { target, contentRect: { width, height } } of entries) {
        const present = { width, height };
        const box = boxes.get(target);
        if (!box) { boxes.set(target, { present, fitted: present }); continue; }
        box.present = present;
        if (!root?.hasAttribute('data-dock-resizing')) schedule();
      }
    });
    observer.observe(element);
    if (slot) observer.observe(slot);
    return () => {
      observer.disconnect();
      root?.removeEventListener(RESIZE_END, finishResize);
      deferDockPanelReveal(element, false);
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [visible, parentVisible, geometry]);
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
    onBlur={trackEngagement ? event => {
      if (event.currentTarget.contains(event.target) && !event.currentTarget.contains(event.relatedTarget)) setFocused(false);
    } : undefined}
    onFocus={event => {
      if (trackEngagement && event.currentTarget.contains(event.target)) setFocused(true);
      // Focus moving into the panel from outside it is the user choosing the panel. Not: focus the dock itself moved, or an event of a nested
      // layout (its panel belongs to that layout's edit channel).
      if (isProgrammaticFocus()) return;
      const root = event.currentTarget.closest('[data-dock-layout]');
      if (event.target instanceof Element && event.target.closest('[data-dock-layout]') !== root) return;
      if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) onEdit({ kind: 'activate', panelId: id, user: true });
    }}>
    {/* A panel is a page-flow boundary: a workspace stacked inside it scrolls inside the panel and never changes the page around the dock. */}
    <PageFlowContext.Provider value={null}><PageBoundContext.Provider value={null}><TransientOverlayScope active={visible}><WorkspacePanelVisibleContext.Provider value={parentVisible && visible}><div ref={content} data-dock-panel-content className="h-full min-w-0 w-full"><DockChartPaneId.Provider value={mergeChartHead ? id : null}><DockChartPaneEngaged.Provider value={trackEngagement && (hovered || focused)}><PanelBoundary render={panel?.render} /></DockChartPaneEngaged.Provider></DockChartPaneId.Provider></div></WorkspacePanelVisibleContext.Provider></TransientOverlayScope></PageBoundContext.Provider></PageFlowContext.Provider>
  </div>;
});
