import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import type { ECharts } from 'echarts/core';

type BrushType = 'rect' | 'lineX' | 'lineY' | false;

/** Drops the Brush drag that is going on, without a `brushEnd`, and leaves Brush ready for the next press. */
function dropEngineDrag(chart: ECharts | null, brush: unknown, brushType: BrushType) {
  if (!chart || chart.isDisposed?.()) return;
  // Clearing areas or disabling the cursor leaves ECharts 6.1's old drag active.
  // Replace just the anonymous Brush component so the next press starts on a fresh controller.
  chart.setOption({ brush }, { replaceMerge: ['brush'], silent: true });
  chart.dispatchAction({ type: 'takeGlobalCursor', key: 'brush', brushOption: { brushType, brushMode: 'single' } }, { silent: true });
  chart.getZr?.().flush();
}

/** The Brush model that owns the engine's drag. A compatible redraw keeps it; a rebuild or `dropEngineDrag` makes another, and the drag is gone with the old one. */
function brushOwner(chart: ECharts) {
  return (chart as unknown as { getModel?: () => { getComponent(name: string): unknown } | undefined }).getModel?.()?.getComponent('brush');
}

type BrushSetup = {
  /** The chart's current Brush option. */
  brush: unknown;
  /** The armed Brush, false while range selection is off. A change ends the drag. */
  brushType: BrushType;
  /** Told before the engine drops a drag. */
  onCancel?: () => void;
};

/** The primary press that may drag. `held` until it is released or its drag is over; `cancelled` once it can no longer select. */
type Press = { event: globalThis.PointerEvent; state: 'held' | 'released' | 'cancelled'; listener: AbortController };

/**
 * Owns one Brush drag from its press to its end (#4531). The drag lives while the press is held and the engine keeps the Brush model that took it.
 * Escape, a `pointercancel`, a change of Brush type and `cancel` end it here; a redraw that rebuilds the Brush ends it in the engine, which the
 * next key or release finds. While it lives Escape is taken on the window before any other listener, so it works wherever focus is and does not
 * also close an open editor or panel. Without a live drag Escape keeps its meaning.
 */
export function useBrushDrag(chart: RefObject<ECharts | null>, setup: BrushSetup) {
  const latest = useRef(setup);
  const press = useRef<Press | null>(null);
  const [drag] = useState(() => {
    const end = (state: 'released' | 'cancelled') => {
      if (press.current?.state !== 'held') return;
      press.current.state = state;
      press.current.listener.abort();
    };
    const cancel = () => {
      end('cancelled');
      const { brush, brushType, onCancel } = latest.current;
      onCancel?.();
      dropEngineDrag(chart.current, brush, brushType);
    };
    return {
      /** Drops the drag that is going on, if any, and leaves Brush ready for the next press. */
      cancel,
      cancelHeld: () => { if (press.current?.state === 'held') cancel(); },
      leave: () => end('cancelled'),
      /** Whether `event` is the press of a drag that was cancelled: its release and click are not a click outside an open editor. */
      wasCancelled: (event: Event) => press.current?.event === event && press.current.state === 'cancelled',
      /** Called with each press on the plot while Brush is on. */
      start: ({ button, clientX, clientY, currentTarget, nativeEvent }: PointerEvent) => {
        end('released');
        const instance = chart.current;
        const view = currentTarget.ownerDocument.defaultView;
        if (button !== 0 || !view || !instance || instance.isDisposed?.()) return;
        const box = instance.getDom().getBoundingClientRect();
        // Brush starts only inside the plot.
        if (!instance.containPixel?.({ gridIndex: 0 }, [clientX - box.left, clientY - box.top])) return;
        const listener = new AbortController();
        press.current = { event: nativeEvent, state: 'held', listener };
        const owner = brushOwner(instance);
        const live = () => !instance.isDisposed?.() && brushOwner(instance) === owner;
        const on = { capture: true, signal: listener.signal };
        view.addEventListener('pointerup', event => { if (event.pointerId === nativeEvent.pointerId) end(live() ? 'released' : 'cancelled'); }, on);
        // The engine does not hear this one, and would finish the old range on the next press.
        view.addEventListener('pointercancel', event => { if (event.pointerId === nativeEvent.pointerId) cancel(); }, on);
        view.addEventListener('keydown', event => {
          if (event.key !== 'Escape') return;
          if (!live()) { end('cancelled'); return; }
          event.preventDefault();
          event.stopImmediatePropagation();
          cancel();
        }, on);
      },
    };
  });
  useLayoutEffect(() => { latest.current = setup; });
  // Turning Brush off only detaches the engine's handlers: its drag would wait for the next press after Brush is on again.
  useLayoutEffect(() => { drag.cancelHeld(); }, [drag, setup.brushType]);
  useEffect(() => drag.leave, [drag]);
  return drag;
}
