import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { isFocusUnclaimed } from '@ap/ui';
import { revealFocused, scrollContainerOf } from '../visibleArea';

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
  const tableToggle = useRef<HTMLButtonElement | null>(null);
  return {
    brushToggle, zoomInButton, rangeStart,
    focusRangeForm, applyRangeButton, annotateButton, tableToggle,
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

/** Shows a whole row of controls with the least scroll. `revealFocused` writes scroll offsets directly, so there is no motion to reduce. */
export const revealRow = (row: HTMLElement | null) => { if (row) revealFocused(row, { roundingRoom: 1 }); };

/** Moves the focus to the plot of the chart frame inside `within`, drawn or empty. False when there is none or it cannot take focus (06 §16). */
export function focusChartPlot(within: HTMLElement): boolean {
  const plot = within.querySelector<HTMLElement>('[data-chart-plot]');
  if (!plot || plot.closest('[hidden]')) return false;
  plot.focus({ preventScroll: true });
  return plot.ownerDocument.activeElement === plot;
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
    if (target && isFocusUnclaimed(target.ownerDocument)) target.focus({ preventScroll: true });
  });
  return { plotTarget, showAllButton };
}
