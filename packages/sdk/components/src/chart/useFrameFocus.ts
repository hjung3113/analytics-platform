import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { revealFocused, scrollContainerOf } from '../visibleArea';
import type { Selection } from './useChartRange';

export function useFrameFocusAnchors() {
  // Focus anchors for the confirm row (#297 UX): it unmounts on both outcomes, so its handlers hand focus back —
  // cancel to the "Apply analysis range…" button, apply (selection cleared by the Context change) to the brush toggle.
  const brushToggle = useRef<HTMLButtonElement | null>(null);
  const zoomInButton = useRef<HTMLButtonElement | null>(null);
  const rangeStart = useRef<HTMLButtonElement | null>(null);
  // Set when the keyboard turns brush mode on in a fill card: the range form appears then and takes focus (ADR-0067 decision 21).
  const focusRangeForm = useRef(false);
  const applyRangeButton = useRef<HTMLButtonElement | null>(null);
  const annotateButton = useRef<HTMLButtonElement | null>(null);
  return {
    brushToggle, zoomInButton, rangeStart,
    focusRangeForm, applyRangeButton, annotateButton,
  };
}

export function useFrameFocusReveal(
  { rangeStart, focusRangeForm }: Pick<ReturnType<typeof useFrameFocusAnchors>, 'rangeStart' | 'focusRangeForm'>,
) {
  const stickyNextAnalysisRow = useRef<HTMLDivElement | null>(null);
  const pendingFocusReveal = useRef<HTMLElement | null>(null);
  const [, setFocusRevealVersion] = useState(0);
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
  }, []);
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
  return { stickyNextAnalysisRow, revealWithStickyRow, focusAndQueueReveal, onRangeEditorFocus };
}

/**
 * After a pointer drag settles a range, shows the action row it opened with the least scroll, once (#4522). Only `revealDragActions` asks for
 * it, so a range from the keyboard, the URL, a saved state or another chart never scrolls. A chart whose actions sit in the next-analysis row
 * leaves `dragActions` empty. `revealFocused` writes scroll offsets directly, so there is no motion to reduce.
 */
export function useDragActionsReveal(selection: Selection | null) {
  const dragActions = useRef<HTMLDivElement | null>(null);
  const pending = useRef<{ range: Selection; waited: boolean } | null>(null);
  const [version, setVersion] = useState(0);
  const revealDragActions = useCallback((range: Selection | null) => {
    pending.current = range && { range, waited: false };
    // Dragging the same range again changes no selection, so ask for a commit.
    setVersion(current => current + 1);
  }, []);
  const from = selection?.from;
  const to = selection?.to;
  useLayoutEffect(() => {
    const request = pending.current;
    if (!request) return;
    if (from === request.range.from && to === request.range.to) {
      pending.current = null;
      const row = dragActions.current;
      // One pixel more: the browser rounds scroll offsets and pane heights, which would leave the buttons' last edge cut.
      if (row) revealFocused(row, { getRect: () => { const { x, y, width, height } = row.getBoundingClientRect(); return new DOMRect(x, y, width, height + 1); } });
    } else if (request.waited) pending.current = null;
    // A range owned by the URL or the menu can arrive one commit after the drag.
    else request.waited = true;
  }, [version, from, to]);
  return { dragActions, revealDragActions };
}

export function useFramePlotFocus() {
  const plotTarget = useRef<HTMLDivElement | null>(null);
  const restoreFocus = useRef(false);
  // Check at removal, since a controlled visibility update may arrive after focus left the button.
  const showAllButton = useCallback((button: HTMLButtonElement | null) => {
    if (button) return () => { restoreFocus.current = button.ownerDocument.activeElement === button; };
  }, []);
  useLayoutEffect(() => {
    if (!restoreFocus.current) return;
    restoreFocus.current = false;
    const target = plotTarget.current;
    if (target && target.ownerDocument.activeElement === target.ownerDocument.body) target.focus({ preventScroll: true });
  });
  return { plotTarget, showAllButton };
}
