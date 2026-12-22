import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import type { ECharts } from 'echarts/core';

type BrushType = 'rect' | 'lineX' | 'lineY' | false;

type BrushSetup = {
  /** The chart's current Brush option. */
  brush: unknown;
  /** The armed Brush, false while range selection is off. A change cancels the drag. */
  brushType: BrushType;
  /** Told when a drag is cancelled. */
  onCancel?: () => void;
};

type EngineSurface = { painter?: { getViewportRoot?: () => HTMLElement | undefined } };

/** The Brush model stands for the controller that holds the drag: a compatible redraw keeps both, and a new model always gets a new controller, without the drag. */
function brushModel(chart: ECharts) {
  return (chart as unknown as { getModel?: () => { getComponent(name: string): unknown } | undefined }).getModel?.()?.getComponent('brush');
}

/** Drops the engine's drag without a `brushEnd` and leaves Brush ready for the next press. */
function dropEngineDrag(chart: ECharts, brush: unknown, brushType: BrushType) {
  // Clearing areas or disabling the cursor leaves ECharts 6.1's old drag active.
  // Replace just the anonymous Brush component so the next press starts on a fresh controller.
  chart.setOption({ brush }, { replaceMerge: ['brush'], silent: true });
  chart.dispatchAction({ type: 'takeGlobalCursor', key: 'brush', brushOption: { brushType, brushMode: 'single' } }, { silent: true });
  chart.getZr?.().flush();
}

/** What the engine listens to: pointer events in Edge, mouse and touch events elsewhere. */
const INPUT = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'mousedown', 'mousemove', 'mouseup', 'touchstart', 'touchmove', 'touchend'] as const;
/** The engine hears these outside its own element too, once a drag has moved. */
const HEARD_ANYWHERE = /^(?:pointer|mouse)(?:move|up)$/;

/** Lets only the owning pointer's moves and primary button reach the engine, which tracks one drag without knowing whose it is. */
function ownInput(own: globalThis.PointerEvent, root: HTMLElement) {
  // A mouse or touch event has no pointer id, but follows the pointer event it came from.
  let last = own.pointerId;
  return (event: Event) => {
    if ('pointerId' in event) last = (event as globalThis.PointerEvent).pointerId;
    const mine = event.type === 'touchmove'
      // One event for all fingers. The engine reads the first finger on it, the one that pressed.
      ? own.pointerType === 'touch'
      : last === own.pointerId && !(/^mouse(?:down|up)$/.test(event.type) && (event as MouseEvent).button !== 0);
    if (!mine && (HEARD_ANYWHERE.test(event.type) || root.contains(event.target as Node))) event.stopPropagation();
    return mine;
  };
}

/** Tells of the click that ends a press. A click by hand always has its own press first, so a new press ends this. A click made by a key has no `detail`. */
function onClickOfPress(view: Window, tell: (click: Event) => void) {
  const listener = new AbortController();
  const on = { capture: true, signal: listener.signal };
  view.addEventListener('pointerdown', () => { listener.abort(); }, on);
  view.addEventListener('click', event => {
    if (event.detail === 0) return;
    listener.abort();
    tell(event);
  }, on);
  return () => { listener.abort(); };
}

const isMouseWithoutPrimary = ({ pointerType, buttons }: globalThis.PointerEvent) => pointerType === 'mouse' && (buttons & 1) === 0;

/** `held` until the pointer is released, `released` until the engine has heard that release. No gesture otherwise. */
type Gesture = { event: globalThis.PointerEvent; view: Window; state: 'held' | 'released'; chart: ECharts; model: unknown; stop: () => void };

/**
 * Owns one Brush drag from its press to its end (#4531). Pointer capture on the engine's element makes the engine hear every move and the release, so it
 * ends the drag it started, and `lostpointercapture` tells of whatever the browser takes away. The gesture is over when the engine hears the release, or
 * when it is cancelled here, which takes the drag from the engine too. While it is held, Escape is taken on the window before any other listener, so it
 * works wherever focus is and does not also close an open editor or panel.
 */
export function useBrushDrag(chart: RefObject<ECharts | null>, setup: BrushSetup) {
  const latest = useRef(setup);
  const gesture = useRef<Gesture | null>(null);
  const cancelled = useRef<{ press?: Event; click?: Event }>({});
  const forgetClick = useRef<(() => void) | undefined>(undefined);
  const [drag] = useState(() => {
    /** Whether the engine still has the controller that took the press. */
    const intact = ({ chart: instance, model }: Gesture) => !instance.isDisposed?.() && brushModel(instance) === model;
    /** Ends the gesture here. */
    const leave = () => {
      gesture.current?.stop();
      gesture.current = null;
    };
    /** Ends the gesture here and in the engine. A controller that came after the press is left alone. `atPress`: a new press ends it, so the next click is not its own. */
    const drop = (atPress = false) => {
      const held = gesture.current;
      if (!held) return;
      leave();
      const own: { press: Event; click?: Event } = cancelled.current = { press: held.event };
      forgetClick.current?.();
      if (!atPress) forgetClick.current = onClickOfPress(held.view, click => { own.click = click; });
      const { brush, brushType, onCancel } = latest.current;
      onCancel?.();
      if (intact(held)) dropEngineDrag(held.chart, brush, brushType);
    };
    /** Cancels the held drag, if any. */
    const cancel = () => { if (gesture.current?.state === 'held') drop(); };
    return {
      cancel,
      leave,
      /** Whether `event` is the press of the drag that was cancelled last, or the click its release makes: neither selects a mark nor is a press outside an open editor. */
      wasCancelled: (event: object | undefined) => event !== undefined && (event === cancelled.current.press || event === cancelled.current.click),
      /** Called with each press on the plot while Brush is on, before the engine hears it. */
      start: ({ button, clientX, clientY, currentTarget, nativeEvent }: PointerEvent) => {
        // Whatever the engine still holds would end, and select, with this press.
        drop(true);
        const instance = chart.current;
        const view = currentTarget.ownerDocument.defaultView;
        if (button !== 0 || !view || !instance || instance.isDisposed?.()) return;
        const dom = instance.getDom();
        const box = dom.getBoundingClientRect();
        // Brush starts only inside the plot.
        if (!instance.containPixel?.({ gridIndex: 0 }, [clientX - box.left, clientY - box.top])) return;
        const { pointerId } = nativeEvent;
        const zr = instance.getZr?.();
        const surface = (zr as unknown as EngineSurface | undefined)?.painter?.getViewportRoot?.();
        const listener = new AbortController();
        const on = { capture: true, signal: listener.signal };
        const held: Gesture = {
          event: nativeEvent, view, state: 'held', chart: instance, model: brushModel(instance),
          stop: () => {
            listener.abort();
            zr?.off?.('mouseup', leave);
            if (surface?.hasPointerCapture?.(pointerId)) surface.releasePointerCapture(pointerId);
          },
        };
        gesture.current = held;
        // The engine ends its drag on this same event.
        zr?.on?.('mouseup', leave);
        const isOwn = ownInput(nativeEvent, dom);
        for (const type of INPUT) view.addEventListener(type, event => {
          if (held.state !== 'held' || !isOwn(event)) return;
          if (type === 'pointerup' && intact(held)) held.state = 'released';
          // Another press of this pointer means its release was never seen.
          else if (type === 'pointerup' || type === 'pointerdown') drop(type === 'pointerdown');
          // While another mouse button is down, the release of the one that pressed is only a move without it.
          else if (type === 'pointermove' && isMouseWithoutPrimary(event as globalThis.PointerEvent)) drop();
        }, on);
        // Follows every release as well, when the drag is no longer held.
        view.addEventListener('lostpointercapture', event => { if (event.pointerId === pointerId) cancel(); }, on);
        // The release may go to another window. A control losing focus also passes here.
        view.addEventListener('blur', event => { if (event.target === event.currentTarget) cancel(); }, on);
        view.addEventListener('keydown', event => {
          if (event.key !== 'Escape' || held.state !== 'held') return;
          if (intact(held)) {
            event.preventDefault();
            event.stopImmediatePropagation();
          }
          drop();
        }, on);
        surface?.setPointerCapture?.(pointerId);
      },
    };
  });
  useLayoutEffect(() => { latest.current = setup; });
  // Turning Brush off only detaches the engine's handlers: its drag would wait for the next press after Brush is on again.
  useLayoutEffect(() => { drag.cancel(); }, [drag, setup.brushType]);
  useEffect(() => () => {
    drag.leave();
    forgetClick.current?.();
  }, [drag]);
  return drag;
}
