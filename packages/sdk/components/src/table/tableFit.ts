import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { scrollContainerOf } from '../visibleArea';

/** ADR-0037: the least scroll budget a table keeps when the page leaves less room. */
export const ROW_AREA_FLOOR = 240;
/** Fallback cap before the first measurement (and where nothing can be measured). */
export const ROW_AREA_FALLBACK = 420;
/** Action column stays pinned only while the scrollport keeps this much room beside it and the left pins. */
export const ACTION_PIN_MIN_SCROLL = 120;

/**
 * Row-viewport height cap `R` (ADR-0037 `min(N, max(240, R))` — this is the `max(240, R)` part).
 *
 * Every number is in CSS px along the scroll container's content axis, measured as if scrolled to the top:
 * - `containerHeight`: the visible (client) height of the scroll container (window: `innerHeight`).
 * - `stickyTop`: height of the sticky page header, which sits at the top of the content.
 * - `viewportTopInContent`: top of the row viewport measured from the top of the scroll content, so it
 *   already includes the sticky header when that header is in flow.
 * - `below`: everything after the row viewport to the end of the page content (pager, following siblings
 *   and gaps, bottom padding). It moves with the table, so it does not depend on the table's own height.
 *
 * The sticky header is counted once: `stickyTop` plus the part of `viewportTopInContent` beyond it.
 */
export function availableRowHeight({ containerHeight, stickyTop, viewportTopInContent, below }: {
  containerHeight: number; stickyTop: number; viewportTopInContent: number; below: number;
}): number {
  const aboveSticky = Math.max(0, viewportTopInContent - stickyTop);
  return Math.max(ROW_AREA_FLOOR, Math.floor(containerHeight - stickyTop - aboveSticky - below));
}

/**
 * A row area scrolled near its end cannot grow without the browser pulling the rows down. This caps the growth at the rows still below;
 * the rest follows as the user scrolls up. `frame` is the border and scrollbar inside the max-height. All values are CSS px.
 */
export function heightWithoutRowShift(cap: number, { scrollTop, scrollHeight, frame }: { scrollTop: number; scrollHeight: number; frame: number }): number {
  return scrollTop > 0 ? Math.min(cap, Math.floor(scrollHeight - scrollTop) + frame) : cap;
}

type Fit = { cap: number | null; width: number };
type ReadStyle = typeof getComputedStyle;

/** Reads each element's computed style once. Make a new one per measurement, so the next one sees fresh CSS. */
function styleReader(): ReadStyle {
  const styles = new Map<Element, CSSStyleDeclaration>();
  return element => {
    const style = styles.get(element) ?? getComputedStyle(element);
    styles.set(element, style);
    return style;
  };
}

/** Reads the geometry (layout effects and observer callbacks only) and normalizes element/window scrolling to one frame. */
function measure(viewport: HTMLElement, readStyle: ReadStyle): Fit {
  const container = scrollContainerOf(viewport, readStyle);
  const containerHeight = container ? container.clientHeight : window.innerHeight;
  const containerTop = container ? container.getBoundingClientRect().top + container.clientTop : 0;
  const scrollTop = container ? container.scrollTop : window.scrollY;
  const view = viewport.getBoundingClientRect();
  const sticky = viewport.closest('[data-platform-page]')?.querySelector<HTMLElement>('[data-page-sticky-header]');
  const pageContent = viewport.closest<HTMLElement>('[data-platform-page-content]');
  const boundary = pageContent ?? container ?? document.body;
  // Walk the natural flow end instead of scrollHeight, which includes empty scrollport/flex slack.
  const flowEnd = (within: Element) => {
    let end = view.bottom;
    for (let child: Element = viewport; child !== within && child.parentElement; child = child.parentElement) {
      const parent = child.parentElement;
      for (let sibling = child.nextElementSibling; sibling; sibling = sibling.nextElementSibling) {
        end = Math.max(end, sibling.getBoundingClientRect().bottom);
      }
      // Each ancestor's bottom padding and border sit below its last child (a bordered table section otherwise overshoots by its border).
      const style = readStyle(parent);
      end += (parseFloat(style.paddingBottom) || 0) + (parseFloat(style.borderBottomWidth) || 0);
    }
    return end;
  };
  let contentBottom: number;
  if (pageContent) {
    contentBottom = pageContent.getBoundingClientRect().bottom;
    // The page content stretches (`flex-1`) to fill a short page; the natural end is its last child plus the bottom padding.
    const last = pageContent.lastElementChild;
    const padding = parseFloat(readStyle(pageContent).paddingBottom) || 0;
    if (last instanceof HTMLElement && last.hasAttribute('data-platform-page-fill') && last.contains(viewport)) {
      // A fill slot is stretched too, so its bottom is slack: measure what flows below the table inside the slot.
      contentBottom = Math.min(contentBottom, flowEnd(last) + padding);
    } else if (last) contentBottom = Math.min(contentBottom, last.getBoundingClientRect().bottom + padding);
  } else {
    contentBottom = flowEnd(boundary);
  }
  // Other auto-fit viewports contribute a stable floor, on either side of this table. Keeping their
  // current heights here would couple the caps (A = C - B, B = C - A) and allow batched resizes to oscillate.
  let aboveAdjustment = 0, belowAdjustment = 0;
  for (const peer of boundary.querySelectorAll<HTMLElement>('[data-table-auto-fit]')) {
    if (peer === viewport || scrollContainerOf(peer, readStyle) !== container) continue;
    const peerBox = peer.getBoundingClientRect();
    const adjustment = peerBox.height - ROW_AREA_FLOOR;
    if (peerBox.bottom <= view.top) aboveAdjustment += adjustment;
    else if (peerBox.top >= view.bottom) belowAdjustment += adjustment;
  }
  return {
    cap: availableRowHeight({
      containerHeight,
      stickyTop: sticky ? sticky.getBoundingClientRect().height : 0,
      viewportTopInContent: view.top - containerTop + scrollTop - aboveAdjustment,
      below: Math.max(0, contentBottom - view.bottom - belowAdjustment),
    }),
    width: viewport.clientWidth,
  };
}

/**
 * Page-fit cap and scrollport width of the row viewport. `viewportRef` is a callback ref: a viewport that is removed
 * (non-ok outcome) and recreated on retry is measured fresh. Observers cover everything that moves the table without
 * a window resize: the scroll container, the page content (banners above/below, siblings), the sticky header, the
 * table root and the viewport itself. `keepRowsInPlace`: a cap that grows (the selected-rows bar closed) never moves the rows.
 */
export function useTableFit(section: { current: HTMLElement | null }, viewportPresent = true, autoFit = true, keepRowsInPlace = false): {
  viewportRef: (node: HTMLDivElement | null) => void; cap: number | null; width: number | null;
} {
  const viewport = useRef<HTMLDivElement | null>(null);
  const [fit, setFit] = useState<Fit | null>(null);
  const viewportRef = useCallback((next: HTMLDivElement | null) => { viewport.current = next; }, []);
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!viewportPresent || !node) return;
    // Measure here (effect/observer), never inside the state updater: React may run updaters during render.
    // Resize and mutation observers can deliver the same geometry in separate callbacks.
    // Drop duplicates here, since scheduling a no-op after another update can still run a commit.
    let observed: Fit | null = null;
    let growthHeld = false;
    const update = (readStyle = styleReader()) => {
      const next: Fit = autoFit ? measure(node, readStyle) : { cap: null, width: node.clientWidth };
      if (keepRowsInPlace && next.cap !== null) {
        const cap = heightWithoutRowShift(next.cap, { scrollTop: node.scrollTop, scrollHeight: node.scrollHeight, frame: node.offsetHeight - node.clientHeight });
        growthHeld = cap < next.cap;
        next.cap = cap;
      }
      const matches = (value: Fit | null) => value?.cap === next.cap && value.width === next.width;
      if (matches(observed)) return;
      observed = next;
      setFit(previous => matches(previous) ? previous : next);
    };
    const onResize = () => update();
    // `rebind` measures after it subscribes, so a delivery during the subscription adds nothing.
    let subscribing = false;
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => { if (!subscribing) update(); });
    if (!autoFit) {
      // Fill and explicit height use CSS for the row budget. Only horizontal sizing needs the viewport.
      observer?.observe(node);
      window.addEventListener('resize', onResize);
      update();
      return () => { observer?.disconnect(); window.removeEventListener('resize', onResize); };
    }
    const boundary = node.closest('[data-platform-page-content]') ?? scrollContainerOf(node) ?? document.body;
    let targets = new Set<Element>();
    const rebind = () => {
      const readStyle = styleReader();
      const next = new Set<Element>([node, scrollContainerOf(node, readStyle) ?? document.documentElement]);
      const sticky = node.closest('[data-platform-page]')?.querySelector('[data-page-sticky-header]');
      if (sticky) next.add(sticky);
      if (section.current) next.add(section.current);
      // A flex-filled page can keep its size while nested flow wrappers/siblings move the table.
      for (let child: Element = node; child !== boundary && child.parentElement; child = child.parentElement) {
        next.add(child.parentElement);
        for (const sibling of child.parentElement.children) next.add(sibling);
      }
      subscribing = true;
      targets.forEach(target => { if (!next.has(target)) observer?.unobserve(target); });
      next.forEach(target => { if (!targets.has(target)) observer?.observe(target); });
      subscribing = false;
      targets = next;
      update(readStyle);
    };
    rebind();
    // Virtual rows mount/unmount inside the viewport on every scroll; only structure outside it changes the flow.
    const mutations = typeof MutationObserver === 'undefined' ? null
      : new MutationObserver(records => { if (records.some(record => !node.contains(record.target))) rebind(); });
    // A peer switching between auto-fit and an explicit height changes this cap without changing any size.
    mutations?.observe(boundary, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-table-auto-fit'] });
    window.addEventListener('resize', onResize);
    const onScroll = () => { if (growthHeld) update(); };
    if (keepRowsInPlace) node.addEventListener('scroll', onScroll, { passive: true });
    return () => { mutations?.disconnect(); observer?.disconnect(); window.removeEventListener('resize', onResize); node.removeEventListener('scroll', onScroll); };
  }, [viewportPresent, section, autoFit, keepRowsInPlace]);
  return { viewportRef, cap: autoFit ? fit?.cap ?? null : null, width: fit?.width ?? null };
}
