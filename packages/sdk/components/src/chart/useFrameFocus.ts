import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { revealFocused, scrollContainerOf } from '../visibleArea';
import { revealScrollTop } from './analysisChartGeometry';

export function useFrameFocusAnchors() {
  // Focus anchors for the confirm row (#297 UX): it unmounts on both outcomes, so its handlers hand focus back —
  // cancel to the "Apply analysis range…" button, apply (selection cleared by the Context change) to the brush toggle.
  const brushToggle = useRef<HTMLButtonElement | null>(null);
  const zoomInButton = useRef<HTMLButtonElement | null>(null);
  const rangeStart = useRef<HTMLButtonElement | null>(null);
  const stickyNextAnalysisRow = useRef<HTMLDivElement | null>(null);
  const pendingFocusReveal = useRef<HTMLElement | null>(null);
  const [, setFocusRevealVersion] = useState(0);
  // Set when the keyboard turns brush mode on in a fill card: the range form appears then and takes focus (ADR-0067 decision 21).
  const focusRangeForm = useRef(false);
  const applyRangeButton = useRef<HTMLButtonElement | null>(null);
  const annotateButton = useRef<HTMLButtonElement | null>(null);
  return {
    brushToggle, zoomInButton, rangeStart, stickyNextAnalysisRow, pendingFocusReveal, setFocusRevealVersion,
    focusRangeForm, applyRangeButton, annotateButton,
  };
}

export function useFrameRowReveal(
  { rowPitch, revealActive, activeCategory, realCategories, pointChart }: {
    rowPitch: number | undefined;
    revealActive: boolean | undefined;
    activeCategory: string | null | undefined;
    realCategories: readonly string[];
    pointChart: RefObject<HTMLDivElement | null>;
  },
) {
  // The Frame's own click stays recognizable when the parent echoes the row and changes Context together.
  const [pointerRequest, setPointerRequest] = useState<string | null>(null);
  const revealedCategory = useRef<string | null | undefined>(undefined);
  // revealActive: an outside change of the active row scrolls it into the plot window (grid top + index × pitch). Focus never moves.
  // A row pitch that appears while a row is active (the rows stop fitting the panel) reveals that row again: the new scroll box starts at the top.
  const hadRowPitch = useRef(rowPitch !== undefined);
  useEffect(() => {
    if (rowPitch !== undefined && !hadRowPitch.current) revealedCategory.current = undefined;
    hadRowPitch.current = rowPitch !== undefined;
  }, [rowPitch]);
  useEffect(() => {
    // Consume the request in the same commit that can use it. An ignored click must not suppress a later external reveal.
    if (pointerRequest !== null) setPointerRequest(null);
    if (rowPitch === undefined || !revealActive || activeCategory == null) { revealedCategory.current = activeCategory; return; }
    if (revealedCategory.current === activeCategory) return;
    revealedCategory.current = activeCategory;
    const own = pointerRequest === activeCategory;
    const node = pointChart.current;
    const index = realCategories.indexOf(activeCategory);
    if (own || !node || index < 0) return;
    const target = revealScrollTop(index, rowPitch, node.scrollTop, node.clientHeight);
    if (target !== null) node.scrollTop = target;
  }, [rowPitch, revealActive, activeCategory, realCategories, pointChart, pointerRequest]);
  return setPointerRequest;
}

export function useFrameFocusReveal(
  { rangeStart, stickyNextAnalysisRow, pendingFocusReveal, setFocusRevealVersion, focusRangeForm }:
    ReturnType<typeof useFrameFocusAnchors>,
) {
  const revealWithStickyRow = useCallback((element: HTMLElement | null) => {
    if (!element || element.ownerDocument.activeElement !== element) return;
    const row = stickyNextAnalysisRow.current;
    // Reserve room for the sticky row only when it can cover the focused control.
    const rowScroller = row && !row.contains(element)
      ? scrollContainerOf(row) ?? document.scrollingElement ?? document.documentElement
      : null;
    revealFocused(element, {
      bottomInset: container => row && container === rowScroller ? row.getBoundingClientRect().height : 0,
    });
  }, [stickyNextAnalysisRow]);
  const focusAndQueueReveal = (element: HTMLElement | null) => {
    if (!element) return;
    element.focus({ preventScroll: true });
    pendingFocusReveal.current = element;
    // Schedule a commit even when applying the existing Context is a no-op.
    setFocusRevealVersion(version => version + 1);
  };
  useLayoutEffect(() => {
    const pending = pendingFocusReveal.current;
    if (!pending) return;
    // Drop a request whose target left or lost focus: it must never scroll later for an old action.
    pendingFocusReveal.current = null;
    if (pending.isConnected && pending.ownerDocument.activeElement === pending) revealWithStickyRow(pending);
  });
  function onRangeEditorFocus(event: Event) {
    event.preventDefault();
    if (!focusRangeForm.current) return;
    focusRangeForm.current = false;
    const start = rangeStart.current;
    start?.focus({ preventScroll: true });
    revealWithStickyRow(start);
  }
  return { revealWithStickyRow, focusAndQueueReveal, onRangeEditorFocus };
}

export function useFrameShowAllFocus(pointChart: RefObject<HTMLDivElement | null>, onShowAll: () => void) {
  // The all-off notice's button unmounts once a series shows again: focus moves to the plot only if the button still held it.
  const showAllButton = useRef<HTMLButtonElement | null>(null);
  const showAllHadFocus = useRef(false);
  const showAllSeries = () => {
    showAllHadFocus.current = document.activeElement === showAllButton.current;
    onShowAll();
  };
  useLayoutEffect(() => {
    if (!showAllHadFocus.current) return;
    if (showAllButton.current?.isConnected) {
      if (document.activeElement !== showAllButton.current) showAllHadFocus.current = false;
      return;
    }
    showAllHadFocus.current = false;
    if (document.activeElement === document.body) pointChart.current?.focus({ preventScroll: true });
  });
  return { showAllButton, showAllSeries };
}
