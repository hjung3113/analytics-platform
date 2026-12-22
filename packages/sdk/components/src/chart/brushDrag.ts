import { useCallback, useEffect, useLayoutEffect, useRef, type PointerEvent, type RefObject } from 'react';
import type { ECharts } from 'echarts/core';

/** Drops the Brush drag that is going on, without a `brushEnd`, and leaves Brush ready for the next press. */
export function cancelBrushDrag(chart: ECharts | null, brush: unknown, brushType: 'rect' | 'lineX' | 'lineY' | false) {
  if (!chart || chart.isDisposed?.()) return;
  // Clearing areas or disabling the cursor leaves ECharts 6.1's old drag active.
  // Replace just the anonymous Brush component so the next press starts on a fresh controller.
  chart.setOption({ brush }, { replaceMerge: ['brush'], silent: true });
  chart.dispatchAction({ type: 'takeGlobalCursor', key: 'brush', brushOption: { brushType, brushMode: 'single' } }, { silent: true });
  chart.getZr?.().flush();
}

/**
 * Escape during a Brush drag cancels that drag and nothing else (#4531). Returns the function a chart calls with the press that may start one.
 * While the button is down the key is taken on the window before any other listener, so it works wherever focus is and does not also close
 * an open editor or panel. Outside a drag nothing listens, and Escape keeps its meaning there.
 */
export function useBrushDragEscape(chart: RefObject<ECharts | null>, cancel: () => void) {
  const latest = useRef(cancel);
  useLayoutEffect(() => { latest.current = cancel; }, [cancel]);
  const held = useRef<AbortController | null>(null);
  useEffect(() => () => held.current?.abort(), []);
  return useCallback((press: PointerEvent) => {
    held.current?.abort();
    const instance = chart.current;
    const view = press.currentTarget.ownerDocument.defaultView;
    if (press.button !== 0 || !view || !instance || instance.isDisposed?.()) return;
    const box = instance.getDom().getBoundingClientRect();
    // Brush starts only inside the plot.
    if (!instance.containPixel?.({ gridIndex: 0 }, [press.clientX - box.left, press.clientY - box.top])) return;
    const listener = new AbortController();
    held.current = listener;
    const on = { capture: true, signal: listener.signal };
    const release = (event: globalThis.PointerEvent) => { if (event.pointerId === press.pointerId) listener.abort(); };
    view.addEventListener('pointerup', release, on);
    view.addEventListener('pointercancel', release, on);
    view.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      listener.abort();
      latest.current();
    }, on);
  }, [chart]);
}
