import { useLayoutEffect, useState, type RefObject } from 'react';
import { motionScroll } from '@ap/ui';

/** Whether `element` scrolls on its own vertically (its computed `overflow-y`). */
export function isScrollable(element: Element, readStyle = getComputedStyle): boolean {
  return /(auto|scroll|overlay)/.test(readStyle(element).overflowY);
}

export function parseTranslateY(transform: string | undefined): number {
  if (!transform || transform === 'none') return 0;
  const m = /^matrix(3d)?\(([^)]+)\)$/.exec(transform);
  if (m?.[2]) {
    const ty = Number(m[2].split(',')[m[1] ? 13 : 5]);
    return Number.isFinite(ty) ? ty : 0;
  }
  const t = /(?:translate3d\([^,]+,|translateY\()\s*([+-]?\d*\.?\d+)px/.exec(transform);
  const ty = t?.[1] !== undefined ? Number(t[1]) : 0;
  return Number.isFinite(ty) ? ty : 0;
}

/** How far a running slide (an inline transform transition, as `useListReorder` sets) still shows `element` from where it comes to rest. */
function slideOffsetY(element: Element): number {
  const { style } = element as HTMLElement;
  if (!style?.transition.includes('transform')) return 0;
  return parseTranslateY(getComputedStyle(element).transform) - parseTranslateY(style.transform);
}

/** A computed `scroll-padding` or `scroll-margin` of a scrollport `height` px high, also a `calc()` of both units; `auto` and an unknown property count as none. */
function inset(length: string | undefined, height: number): number {
  return [...(length ?? '').matchAll(/(?:([-+]) )?(-?[\d.]+)(px|%)/g)].reduce((sum, [, sign, value, unit]) =>
    sum + (sign === '-' ? -1 : 1) * Number(value) * (unit === '%' ? height / 100 : 1), 0);
}

/**
 * Whether any part of `element` shows through every vertical scroll area around it and the window, once the slides that run now have come to rest:
 * a row that slides past the edge has not left the sight of the person. The area is the one the browser brings an element into, as `revealInScroll`
 * does: without the `scroll-padding` of the scroll area and the `scroll-margin` of the element, which declare the sticky controls that lie over it.
 * Those controls themselves show there. Reads layout.
 */
export function showsInScroll(element: Element): boolean {
  const view = element.ownerDocument.defaultView;
  if (!view) return false;
  let { top, bottom } = element.getBoundingClientRect();
  const { body, documentElement } = element.ownerDocument;
  let sticky = false;
  let margin: CSSStyleDeclaration | null = getComputedStyle(element); // It counts in the nearest scroll area.
  for (let node: Element | null = element; node && node !== body && node !== documentElement; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (node !== element && isScrollable(node)) {
      const height = node.clientHeight;
      const paneTop = node.getBoundingClientRect().top + node.clientTop;
      const covered = (side: 'Top' | 'Bottom') =>
        sticky ? 0 : Math.max(0, inset(style[`scrollPadding${side}`], height)) + inset(margin?.[`scrollMargin${side}`], height);
      top = Math.max(top, paneTop + covered('Top'));
      bottom = Math.min(bottom, paneTop + height - covered('Bottom'));
      sticky = false;
      margin = null;
    }
    if (style.position === 'sticky') sticky = true;
    const slide = slideOffsetY(node);
    top -= slide;
    bottom -= slide;
  }
  top = Math.max(top, 0);
  bottom = Math.min(bottom, view.innerHeight);
  return bottom - top > 1; // Rects are fractional, clientHeight is not.
}

/** Scrolls as little as it takes to show `element` where it comes to rest. A slide that runs now goes on from where it is seen. */
export function revealInScroll(element: Element): void {
  const slides: { style: CSSStyleDeclaration; transition: string; target: string; seen: string }[] = [];
  for (let node: Element | null = element; node; node = node.parentElement) {
    if (Math.abs(slideOffsetY(node)) <= 0.5) continue;
    const { style } = node as HTMLElement;
    slides.push({ style, transition: style.transition, target: style.transform, seen: getComputedStyle(node).transform });
    style.transition = 'none';
  }
  element.scrollIntoView?.({ block: 'nearest' });
  if (slides.length === 0) return;
  for (const { style, seen } of slides) style.transform = seen;
  element.getBoundingClientRect(); // The browser takes the seen place as the start of the slide.
  for (const { style, transition, target } of slides) { style.transition = transition; style.transform = target; }
}

function stickyChrome(page: Element | null) {
  return {
    header: page?.querySelector<HTMLElement>('[data-page-sticky-header]'),
    queryBar: page?.querySelector<HTMLElement>('[data-query-bar][data-query-bar-collapsed]'),
  };
}

/** Nearest scrollable ancestor; null = the window (document scrolls). */
export function scrollContainerOf(element: HTMLElement, readStyle = getComputedStyle): HTMLElement | null {
  const { body, documentElement } = element.ownerDocument;
  for (let node = element.parentElement; node && node !== body && node !== documentElement; node = node.parentElement) {
    if (isScrollable(node, readStyle)) return node;
  }
  return null;
}

/**
 * Everything of the page that stays stuck over its scroll container: the sticky head (title, Context bar) and, on an apply page, the query row once
 * it is collapsed (a separate sticky element under the head). A board pane's page has neither: the pane's own head sits outside the pane body.
 */
export function stickyChromeOf(page: Element | null): HTMLElement[] {
  const { header, queryBar } = stickyChrome(page);
  return [header, queryBar].filter((chrome): chrome is HTMLElement => chrome != null);
}

/** The title band height places a sticky query bar, and the combined height insets the visible content. Reads layout. */
export function measureStickyChrome(page: Element | null) {
  const { header, queryBar } = stickyChrome(page);
  const headerHeight = header?.getBoundingClientRect().height ?? 0;
  return { headerHeight, height: headerHeight + (queryBar?.getBoundingClientRect().height ?? 0) };
}

/** The one formula for what the page keeps over its scroll container (also `--page-sticky-offset`). Reads layout. */
export function stickyChromeHeight(page: Element | null): number {
  return measureStickyChrome(page).height;
}

/**
 * Height of what the user sees of `element`'s scroll container: its client height (the window's when the document scrolls) less the sticky
 * page chrome that overlaps it (head and collapsed query row). A board pane's body is such a container, so the same answer holds inside a pane.
 * Reads layout: call it from effects and observer callbacks only.
 */
export function visibleAreaHeight(element: HTMLElement): number {
  const container = scrollContainerOf(element);
  const height = container ? container.clientHeight : window.innerHeight;
  return Math.max(0, Math.floor(height - stickyChromeHeight(element.closest('[data-platform-page]'))));
}

/** `visibleAreaHeight` of the element in `ref` while `active` (a boolean or a layout-time predicate whose identity changes with the committed decision), kept current through the scroll container, the sticky chrome and the window; null before the first measure. */
export function useVisibleAreaHeight(ref: RefObject<HTMLElement | null>, active: boolean | (() => boolean)): number | null {
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    const ready = typeof active === 'function' ? active() : active;
    if (!ready || !element) return;
    const update = () => { const next = visibleAreaHeight(element); setHeight(previous => (previous === next || next <= 0 ? previous : next)); };
    update();
    return watchVisibleArea(element, update);
  }, [ref, active]);
  return height;
}

/** Calls `update` when the scroll container of `element`, the sticky chrome of its page or the window changes size. */
export function watchVisibleArea(element: HTMLElement, update: () => void): () => void {
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
  const container = scrollContainerOf(element);
  if (container) observer?.observe(container);
  // The collapsed query row appears, disappears and resizes on its own (expand/collapse), so the chrome is read again on a mutation of the page.
  const page = element.closest('[data-platform-page]');
  let chrome: HTMLElement[] = [];
  const rebind = () => {
    const next = stickyChromeOf(page);
    chrome.forEach(item => { if (!next.includes(item)) observer?.unobserve(item); });
    next.forEach(item => { if (!chrome.includes(item)) observer?.observe(item); });
    const changed = next.length !== chrome.length || next.some((item, index) => item !== chrome[index]);
    chrome = next;
    if (changed) update();
  };
  rebind();
  const mutations = page && typeof MutationObserver !== 'undefined' ? new MutationObserver(rebind) : null;
  if (page) mutations?.observe(page, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-query-bar-collapsed'] });
  window.addEventListener('resize', update);
  return () => { mutations?.disconnect(); observer?.disconnect(); window.removeEventListener('resize', update); };
}

/** The padding shown now, for content that sticks inside it and must not be scrolled out of it (`WorkspacePrimaryStrip`). */
const CLAIMED_PADDING = '--workspace-scroll-padding';
const scrollPaddings = new WeakMap<HTMLElement, { own: string; claims: Set<{ px: number }> }>();

/**
 * Keeps `px` at the top of `container` clear of the browser's own scrolling to a focused element until the returned release. Several owners can share
 * one container: it shows the largest live claim and gets its own earlier value back after the last release, whatever their order.
 */
export function claimScrollPadding(container: HTMLElement, px: number): () => void {
  const entry = scrollPaddings.get(container) ?? { own: container.style.scrollPaddingTop, claims: new Set() };
  scrollPaddings.set(container, entry);
  const claim = { px };
  const show = () => {
    const top = `${Math.max(...[...entry.claims].map(each => each.px))}px`;
    container.style.scrollPaddingTop = top;
    container.style.setProperty(CLAIMED_PADDING, top);
  };
  entry.claims.add(claim);
  show();
  return () => {
    if (!entry.claims.delete(claim)) return;
    if (entry.claims.size > 0) { show(); return; }
    scrollPaddings.delete(container);
    container.style.scrollPaddingTop = entry.own;
    container.style.removeProperty(CLAIMED_PADDING);
  };
}

/** The chips a stacked workspace sticks to the bottom of the visible area (#4934), or `null` while it has none. */
const stickyRowOf = (workspace: HTMLElement | null): HTMLElement | null =>
  workspace?.querySelector<HTMLElement>(':scope > [data-workspace-sticky-row]') ?? null;

/** What a stacked workspace may show under the sticky chrome over the last of its primary panel and the rows below it (#4934). */
type WorkspaceStrip = { height: number; primaryBottom: () => number | null };
const strips = new WeakMap<Element, WorkspaceStrip>();

/** Counts `strip` in what covers a target in `workspace` until the returned release. */
export function claimWorkspaceStrip(workspace: HTMLElement, strip: WorkspaceStrip): () => void {
  strips.set(workspace, strip);
  return () => { if (strips.get(workspace) === strip) strips.delete(workspace); };
}

/**
 * px covered at the top of `container` when `element`, whose top is at `top` now, is brought into view: the sticky `chrome` and, for a target at or
 * below the bottom of a workspace's primary panel, the strip of that workspace, which shows by then. A target in the last px of the primary, as many as
 * the strip is high, stops just where the strip does not show yet. Only for bringing things into view: no height reads the strip. Reads layout.
 */
export function coveredAbove(element: Element, container: HTMLElement | null, chrome: number, top: number): number {
  const inside = element.closest('[data-workspace-primary-strip]')?.closest('[data-panel-workspace]');
  let strip = 0;
  for (let workspace = element.closest<HTMLElement>('[data-panel-workspace]'); workspace; workspace = workspace.parentElement?.closest<HTMLElement>('[data-panel-workspace]') ?? null) {
    const declared = strips.get(workspace);
    if (!declared || workspace === inside || scrollContainerOf(workspace) !== container) continue;
    const bottom = declared.primaryBottom();
    if (bottom === null) continue;
    strip = Math.max(strip, top >= bottom ? declared.height : declared.height - (bottom - top) + 1);
  }
  return chrome + strip;
}

export type RowPlacement = { isCurrent: () => boolean; cancel: () => void };
const rowPlacements = new WeakMap<HTMLElement, RowPlacement>();

/** A later placement or dock focus on the same scrollport takes over alignment. */
export function claimRowPlacement(port: HTMLElement, placement: RowPlacement): () => void {
  rowPlacements.get(port)?.cancel();
  rowPlacements.set(port, placement);
  return () => {
    if (rowPlacements.get(port) === placement) rowPlacements.delete(port);
  };
}

/**
 * Brings `element` into view in the workspace's own scroll container only (`scrollContainerOf(workspaceRoot)`: `#platform-main` on a page, the pane
 * body on a board), `nearest` semantics, below the sticky page chrome and above the workspace's own bottom chips. Never `scrollIntoView`: that would also move the engine's inner containers. An
 * element inside a dock panel counts by its rect clamped to the panel's. No-op for an element outside that container (a portaled menu, the rail)
 * or inside the sticky chrome. Reads layout.
 */
export function revealInScrollContainer(element: HTMLElement, workspaceRoot: HTMLElement, placement?: RowPlacement): void {
  const container = scrollContainerOf(workspaceRoot);
  if (!container || !container.contains(element)) return;
  const page = workspaceRoot.closest('[data-platform-page]');
  if (stickyChromeOf(page).some(chrome => chrome.contains(element))) return;
  const pending = rowPlacements.get(container);
  if (pending && pending !== placement) pending.cancel();
  const own = element.getBoundingClientRect();
  const panel = element.closest('[data-dock-panel]')?.getBoundingClientRect();
  const rectTop = panel ? Math.max(own.top, panel.top) : own.top;
  const rectBottom = panel ? Math.min(own.bottom, panel.bottom) : own.bottom;
  if (rectBottom < rectTop) return;
  const box = container.getBoundingClientRect();
  const top = box.top + coveredAbove(element, container, stickyChromeHeight(page), rectTop);
  const chips = stickyRowOf(workspaceRoot.closest<HTMLElement>('[data-panel-workspace]'));
  const bottom = box.top + container.clientHeight - (chips?.getBoundingClientRect().height ?? 0);
  // A target larger than the visible area that spans it already shows as much as it can: nearest means no scroll.
  if (rectTop < top && rectBottom > bottom) return;
  if (rectTop >= top && rectBottom <= bottom) return;
  const delta = rectTop < top ? rectTop - top : Math.min(rectBottom - bottom, rectTop - top);
  motionScroll(container, () => { container.scrollTop += delta; });
}

/**
 * The visible band of `container` (the document when `null`): below the sticky page chrome when it is the page's scroll container, above
 * `bottomInset`. Viewport coordinates.
 */
export function visibleBand(container: HTMLElement | null, chrome: number, bottomInset = 0): { top: number; bottom: number } {
  const scrollportTop = container ? container.getBoundingClientRect().top + container.clientTop : 0;
  return { top: scrollportTop + chrome, bottom: scrollportTop + (container?.clientHeight ?? window.innerHeight) - bottomInset };
}

/** Inset a held stand-in past any outer clipping edge, leaving sticky positioning and scroll offsets with the browser. */
export function useHeldStandInPosition(ref: RefObject<HTMLElement | null>, holding: boolean) {
  useLayoutEffect(() => {
    const standIn = ref.current;
    if (!holding || !standIn) return;
    const clippers: HTMLElement[] = [];
    let stickyPort: HTMLElement | null = null;
    for (let node = standIn.parentElement; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
      const overflow = getComputedStyle(node).overflowY;
      if (!overflow || overflow === 'visible') continue;
      clippers.push(node);
      if (overflow !== 'clip') stickyPort ??= node;
    }

    const page = standIn.closest<HTMLElement>('[data-platform-page]');
    const pagePort = page && scrollContainerOf(page);
    const property = '--held-stand-in-top';
    let frame: number | null = null;
    let previous = -1;
    const update = () => {
      frame = null;
      const chrome = stickyChromeHeight(page);
      const visibleTop = Math.max(
        visibleBand(null, pagePort === null ? chrome : 0).top,
        ...clippers.map(port => visibleBand(port, port === pagePort ? chrome : 0).top),
      );
      const top = Math.max(0, visibleTop - visibleBand(stickyPort, 0).top);
      if (top === previous) return;
      previous = top;
      standIn.style.setProperty(property, `${top}px`);
    };
    const schedule = () => { frame ??= requestAnimationFrame(update); };
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    for (const port of clippers) {
      port.addEventListener('scroll', schedule, { passive: true });
      sizes?.observe(port);
    }
    stickyChromeOf(page).forEach(chrome => sizes?.observe(chrome));
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    update();
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      sizes?.disconnect();
      clippers.forEach(port => port.removeEventListener('scroll', schedule));
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      standIn.style.removeProperty(property);
    };
  }, [ref, holding]);
}

/** The scroll change that shows `rect` within `band` with the least movement (`nearest`); 0 when it shows already or spans the band. */
function nearestRevealDelta(rect: Pick<DOMRect, 'top' | 'bottom'>, band: { top: number; bottom: number }): number {
  if (band.top >= band.bottom) return 0;
  const above = rect.top - band.top;
  const below = rect.bottom - band.bottom;
  if (above < 0 && below < 0) return Math.max(above, below);
  if (below > 0 && above > 0) return Math.min(above, below);
  return 0;
}

/**
 * The scroll change that shows `focused` when the place just written to `container` leaves it entirely hidden (the `revealFocused`
 * calculation); 0 when some of it shows or it has no layout box. Read after the write, so it measures where the browser put the place,
 * clamped to the room the content has, not where the offset asked for.
 */
function hiddenFocusDelta(container: HTMLElement, focused: HTMLElement): number {
  const rect = focused.getBoundingClientRect();
  if (rect.height === 0 && rect.width === 0) return 0;
  const page = focused.closest<HTMLElement>('[data-platform-page]');
  const chrome = page && scrollContainerOf(page) === container && !stickyChromeOf(page).some(row => row.contains(focused)) ? stickyChromeHeight(page) : 0;
  const band = visibleBand(container, coveredAbove(focused, container, chrome, rect.top));
  if (rect.bottom > band.top && rect.top < band.bottom) return 0;
  return nearestRevealDelta(rect, band);
}

/** Reveals a focused element vertically and within horizontal scrollers, starting with the nearest containers. Reads layout. */
export function revealFocused(element: HTMLElement, options?: {
  bottomInset?: (container: HTMLElement) => number;
  /** Extra px below the element once it needs a scroll down: rounded offsets and pane heights would leave its last edge cut. Never a reason to scroll. */
  roundingRoom?: number;
  /** Measure a target inside the element, such as a chart mark with no DOM node. */
  getRect?: () => Pick<DOMRect, 'top' | 'bottom' | 'left' | 'right'>;
}): void {
  const getRect = options?.getRect ?? (() => element.getBoundingClientRect());
  const page = element.closest<HTMLElement>('[data-platform-page]');
  const pageContainer = page ? scrollContainerOf(page) : null;
  const chrome = stickyChromeOf(page).some(row => row.contains(element)) ? 0 : stickyChromeHeight(page);
  for (let container = scrollContainerOf(element); ; container = scrollContainerOf(container)) {
    const scroller = container ?? document.scrollingElement ?? document.documentElement;
    // Read again at each ancestor because the inner scroll may have moved the field.
    const rect = getRect();
    const covered = coveredAbove(element, container, container === pageContainer ? chrome : 0, rect.top);
    const band = visibleBand(container, covered, scroller instanceof HTMLElement ? options?.bottomInset?.(scroller) ?? 0 : 0);
    let delta = nearestRevealDelta(rect, band);
    if (delta > 0 && options?.roundingRoom) delta = nearestRevealDelta({ top: rect.top, bottom: rect.bottom + options.roundingRoom }, band);
    if (delta !== 0) motionScroll(scroller, () => { scroller.scrollTop += delta; });
    if (!container) break;
  }
  revealHorizontally(element, getRect);
}

/**
 * Reveals the dock group containing `element` inside its horizontally scrolling split (`[data-dock-scrolls]`), if any.
 * Shows the whole group when it fits in the view, or its left edge when wider than the view.
 */
export function revealDockGroup(element: HTMLElement): void {
  const group = element.closest<HTMLElement>('[data-dock-group]');
  const scroller = group?.closest<HTMLElement>('[data-dock-scrolls]');
  const root = element.closest<HTMLElement>('[data-dock-layout]');
  if (!group || !scroller || scroller.closest('[data-dock-layout]') !== root
    || scroller.scrollWidth <= scroller.clientWidth) return;
  const viewLeft = scroller.getBoundingClientRect().left + scroller.clientLeft;
  const viewWidth = scroller.clientWidth;
  const viewRight = viewLeft + viewWidth;
  const rect = group.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return;
  const fits = rect.width <= viewWidth;
  if (fits ? rect.left >= viewLeft - 1 && rect.right <= viewRight + 1 : Math.abs(rect.left - viewLeft) <= 1) return;
  const delta = !fits || rect.left < viewLeft ? rect.left - viewLeft : rect.right - viewRight;
  if (delta !== 0) motionScroll(scroller, () => { scroller.scrollLeft += delta; });
}

/** Reveals an element within its opted-in horizontal strip only. */
export function revealHorizontally(element: HTMLElement, getRect: () => Pick<DOMRect, 'left' | 'right'> = () => element.getBoundingClientRect()): void {
  // Only a strip that opts in (`data-reveal-x`, the compact chart toolbar) scrolls sideways: a page or panel scroller whose
  // `overflow-x` merely computes to auto next to `overflow-y: auto` (#platform-main) must never move horizontally.
  const container = element.closest<HTMLElement>('[data-reveal-x]');
  if (!container || container.scrollWidth <= container.clientWidth) return;
  const left = container.getBoundingClientRect().left + container.clientLeft;
  const right = left + container.clientWidth;
  const rect = getRect();
  const before = rect.left - left;
  const after = rect.right - right;
  if (before < 0 && after < 0) container.scrollLeft += Math.max(before, after);
  else if (before > 0 && after > 0) container.scrollLeft += Math.min(before, after);
}

/** Scrolls the workspace's scroll container so `element` sits directly under the sticky page chrome and the strip that covers it there (a new row's header, the workspace top on maximize). Reads layout. */
export function alignUnderChrome(element: HTMLElement, workspaceRoot: HTMLElement, ownsMotion?: () => boolean): (() => void) | undefined {
  const container = scrollContainerOf(workspaceRoot);
  if (!container) return;
  const own = element.getBoundingClientRect().top;
  const top = container.getBoundingClientRect().top + coveredAbove(element, container, stickyChromeHeight(workspaceRoot.closest('[data-platform-page]')), own);
  const next = container.scrollTop + own - top;
  if (ownsMotion) {
    return motionScroll(container, 'scrollTo', { top: next }, () => ownsMotion() && scrollContainerOf(workspaceRoot) === container);
  }
  motionScroll(container, () => { container.scrollTop = next; });
}

/** The presses that mean the user has taken over a scroll area: a scroll follow ends on any of them inside the area. */
export const USER_SCROLL_INPUT = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;

/**
 * How long a follow keeps writing: a number of retry frames after the first write, or a time counted frame by frame from the first frame.
 * A frame counts for at most `MAX_FRAME_MS`, so a main-thread stall does not use up the window.
 */
export type FollowLimit = { frames: number } | { ms: number };

/** The most one frame adds to a time window: a long gap between frames is a stall of the page, not time the reader spent watching. */
const MAX_FRAME_MS = 50;
/**
 * How long a follow waits for content that is still arriving (`waitWhile`), on the clock from the follow's start: a part that never answers
 * does not keep a frame loop running. After it the follow's own limit runs as usual.
 */
const MAX_WAIT_MS = 30_000;

/**
 * Why a follow ended by itself, and whether the wait for arriving content (`waitWhile`) had run out first. `reached`: the offset holds.
 * `gaveWay`: it moved to show the focused element (`keepInView`). `expired`: its limit ran out short of the offset. `input`: the user took
 * over in the element. `detached`: the element left the document. A follow the caller stops reports nothing; the caller knows.
 */
export type FollowEnd = { reason: 'reached' | 'gaveWay' | 'expired' | 'input' | 'detached'; waitedOut: boolean };

/**
 * Puts `element` at `offset` and keeps it there while its content is still growing. The browser clamps `scrollTop` to the scroll room that
 * exists when it is written, so this writes now and again each frame until the offset has held through a frame after the write that reached
 * it (so a layout change or a late focus right after it is still seen; not while `waitWhile` says content is still arriving, which can
 * grow above the place and make the browser's scroll anchoring move the offset), `until` has passed, the element has left the
 * document, or the user takes over: a wheel, touch, key or pointer press inside the element (seen in the capture phase, so a child that
 * stops the event still counts).
 *
 * Each frame writes before it checks the limit: a frame limit ends right after its last retry write, and the frame that ends a time window
 * still writes, so content that arrived during a stall gets its write. While `waitWhile` says content is still arriving, frames keep writing
 * but do not count toward the limit, until `MAX_WAIT_MS` after the start (the first frame after that deadline ends the wait, also after a
 * stall). `takeOverFrom: 'frame'` listens for user input only from the first frame, so the press that started the follow (still bubbling
 * to the element) does not end it. `keepInView` names the element that has focus in this scroll area: when the place as written (clamped by
 * the browser to the room there is) hides it entirely, the follow moves to the nearest offset that shows it and ends there; while it shows,
 * the follow goes on as the room grows. `onEnd` runs once when the follow ends by itself, with the reason (`FollowEnd`); never after the
 * returned stop.
 */
export type ScrollFollowOptions = {
  until: FollowLimit; takeOverFrom?: 'start' | 'frame' | 'owner'; canWrite?: () => boolean; waitWhile?: () => boolean; keepInView?: () => HTMLElement | null;
  onEnd?: (end: FollowEnd) => void;
};

export function followScrollOffset(element: HTMLElement, offset: number, options: ScrollFollowOptions): () => void {
  return startScrollFollow(element, offset, options).stop;
}

/** A composed restore can leave and re-enter layout without spending its follow window while hidden. */
export function startScrollFollow(element: HTMLElement, offset: number, { until, takeOverFrom = 'start', canWrite, waitWhile, keepInView, onEnd }: ScrollFollowOptions) {
  let frame = 0;
  let done = false;
  let listening = false;
  let framesLeft = 'frames' in until ? until.frames : 0;
  let elapsed = 0;
  let previous: number | null = null;
  let waitedOut = false;
  let waitDeadline = performance.now() + MAX_WAIT_MS;
  let pausedAt: number | null = null;
  let hiddenSince: number | null = null;
  const stop = () => {
    done = true;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    if (listening) for (const type of USER_SCROLL_INPUT) element.removeEventListener(type, takenOver, { capture: true });
  };
  function end(reason: FollowEnd['reason']) {
    if (done) return;
    stop();
    onEnd?.({ reason, waitedOut });
  }
  function takenOver() { end('input'); }
  const listen = () => {
    listening = true;
    for (const type of USER_SCROLL_INPUT) element.addEventListener(type, takenOver, { capture: true, passive: true });
  };
  const holds = () => Math.abs(element.scrollTop - offset) <= 1;
  const over = (now: number) => {
    const frameMs = Math.min(now - (previous ?? now), MAX_FRAME_MS);
    previous = now;
    if (!waitedOut && waitWhile?.()) {
      if (now < waitDeadline) return false;
      waitedOut = true;
    }
    // A frame limit ends right after its last allowed write; a time window ends after the write of the frame that passes it.
    if ('frames' in until) return --framesLeft <= 0;
    elapsed += frameMs;
    return elapsed > until.ms;
  };
  /** Writes the offset; when the place the browser lands on hides the focused element entirely, moves to show it. True when it did. */
  const write = () => {
    motionScroll(element, () => { element.scrollTop = offset; });
    const focused = keepInView?.();
    const delta = focused ? hiddenFocusDelta(element, focused) : 0;
    if (delta !== 0) element.scrollTop += delta;
    return delta !== 0;
  };
  const step = (now: number) => {
    frame = 0;
    if (!element.isConnected) return end('detached');
    if (canWrite?.() === false) {
      hiddenSince ??= previous ?? now;
      frame = requestAnimationFrame(step);
      return;
    }
    if (hiddenSince !== null) {
      waitDeadline += now - hiddenSince;
      hiddenSince = null;
      previous = null;
    }
    if (!listening && takeOverFrom !== 'owner') listen();
    // Reached only when the place held through a whole frame since the last write: a write that reaches it now is followed for one more
    // frame, which sees a layout change or a late focus after it.
    const heldThrough = holds();
    // Measured also once the place holds (the content may have moved focus since the last write); a focus it hid shows now, and stays.
    if (write()) return end('gaveWay');
    // Content still arriving can grow above the place and the browser's scroll anchoring then moves the offset with it: the follow goes
    // on, writing the place back, until the content has answered (or the wait ran out) and the place has held through a frame since.
    const arriving = !waitedOut && waitWhile?.() && now < waitDeadline;
    if (heldThrough && !arriving) return end('reached');
    // The last allowed write: its own result tells reached from expired.
    if (over(now)) return end(holds() ? 'reached' : 'expired');
    frame = requestAnimationFrame(step);
  };
  write();
  if (takeOverFrom === 'start') listen();
  frame = requestAnimationFrame(step);
  return {
    stop,
    pause() {
      if (done || pausedAt !== null) return;
      pausedAt = hiddenSince ?? performance.now();
      hiddenSince = null;
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    },
    resume() {
      if (done || pausedAt === null) return;
      waitDeadline += performance.now() - pausedAt;
      pausedAt = null;
      previous = null;
      write();
      frame = requestAnimationFrame(step);
    },
  };
}

/** How many animation frames a scroll restore keeps trying while the page is still shorter than the saved offset. */
export const RESTORE_FRAMES = 12;

/**
 * Puts `container` back at `offset` after a layout change that shrank it (the maximize box): the dock engine re-fits its rows after the
 * commit, so a short page (collapsed query bar) can clamp the first write to 0. A follow of `RESTORE_FRAMES` frames; the key press or click
 * that triggered the restore (Escape, the restore button) is often still bubbling to the container, so user input counts from the first
 * frame. Returns a cancel function.
 */
export function restoreScrollOffset(container: HTMLElement, offset: number): () => void {
  return followScrollOffset(container, offset, { until: { frames: RESTORE_FRAMES }, takeOverFrom: 'frame' });
}
