import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import type { ECharts } from 'echarts/core';
import { engineClosing } from './engineClose';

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

type EnginePress = { handler?: { _downPoint?: unknown } };

/**
 * Keeps the release of a cancelled press from selecting a mark. zrender makes a click of any release near the press it remembers, and lets another finger or
 * mouse button renew that press, so it is forgotten now and again before each event that could make the click, until a new press begins or the
 * engine closes.
 */
function forgetPress(chart: ECharts, view: Window) {
  const closing = engineClosing(chart);
  if (closing.aborted) return;
  const forget = () => {
    const handler = chart.isDisposed?.() ? undefined : (chart.getZr?.() as unknown as EnginePress | undefined)?.handler;
    if (handler) handler._downPoint = null;
  };
  forget();
  const listener = new AbortController();
  const on = { capture: true, signal: listener.signal };
  closing.addEventListener('abort', () => { listener.abort(); }, { signal: listener.signal });
  // A further finger is not primary. A mouse whose other button is down sends no pointerdown for the primary one, only the mousedown.
  view.addEventListener('pointerdown', event => { if (event.isPrimary && event.button === 0) listener.abort(); }, on);
  view.addEventListener('mousedown', event => { if (event.button === 0) listener.abort(); }, on);
  view.addEventListener('touchend', forget, on);
  view.addEventListener('click', forget, on);
  // Ctrl with the primary button still down reads as a Ctrl+click on the mark.
  view.addEventListener('contextmenu', event => {
    if (!event.ctrlKey || (event.buttons & 1) === 0 || chart.isDisposed?.() || !chart.getDom().contains(event.target as Node)) return;
    event.preventDefault();
    event.stopPropagation();
  }, on);
}

const cancellations = new WeakMap<ECharts, () => void>();
/** Tells when a drag of this engine is cancelled here: no release of its pointer has to follow. */
export const onDragCancelled = (chart: ECharts, listener: () => void) => { cancellations.set(chart, listener); };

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

const isMouseWithoutPrimary = ({ pointerType, buttons }: globalThis.PointerEvent) => pointerType === 'mouse' && (buttons & 1) === 0;

/** `held` until the pointer is released, `released` until the engine has heard that release. No gesture otherwise. */
type Gesture = { event: globalThis.PointerEvent; state: 'held' | 'released'; chart: ECharts; view: Window; model: unknown; stop: () => void };

/**
 * Owns one Brush drag from its press to its end (#4531). Pointer capture on the engine's element makes the engine hear every move and the release, so it
 * ends the drag it started, and `lostpointercapture` tells of whatever the browser takes away. The gesture is over when the engine hears the release, or
 * when it is cancelled here, which takes the drag from the engine too. While it is held, Escape is taken on the window before any other listener, so it
 * works wherever focus is and does not also close an open editor or panel.
 */
export function useBrushDrag(chart: RefObject<ECharts | null>, setup: BrushSetup) {
  const latest = useRef(setup);
  const gesture = useRef<Gesture | null>(null);
  const cancelled = useRef<Event | null>(null);
  const [drag] = useState(() => {
    /** Whether the engine still has the controller that took the press. */
    const intact = ({ chart: instance, model }: Gesture) => !instance.isDisposed?.() && !engineClosing(instance).aborted && brushModel(instance) === model;
    /** Ends the gesture here. */
    const leave = () => {
      gesture.current?.stop();
      gesture.current = null;
    };
    /** Ends the gesture here and in the engine. A controller that came after the press is left alone. */
    const drop = () => {
      const held = gesture.current;
      if (!held) return;
      leave();
      cancelled.current = held.event;
      const { brush, brushType, onCancel } = latest.current;
      onCancel?.();
      forgetPress(held.chart, held.view);
      if (intact(held)) dropEngineDrag(held.chart, brush, brushType);
      cancellations.get(held.chart)?.();
    };
    /** Cancels the held drag, if any. */
    const cancel = () => { if (gesture.current?.state === 'held') drop(); };
    return {
      cancel,
      leave,
      /** Whether `event` is the press of a drag that was cancelled: its release and click are not a click outside an open editor. */
      wasCancelled: (event: Event) => cancelled.current === event,
      /** Called with each press on the plot while Brush is on, before the engine hears it. */
      start: ({ button, clientX, clientY, currentTarget, nativeEvent }: PointerEvent) => {
        // Whatever the engine still holds would end, and select, with this press.
        drop();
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
          event: nativeEvent, state: 'held', chart: instance, view, model: brushModel(instance),
          stop: () => {
            listener.abort();
            zr?.off?.('mouseup', leave);
            if (surface?.hasPointerCapture?.(pointerId)) surface.releasePointerCapture(pointerId);
          },
        };
        gesture.current = held;
        // The engine ends its drag on this same event.
        zr?.on?.('mouseup', leave);
        // An engine that closes takes its drag with it, also when the chart around it stays.
        engineClosing(instance).addEventListener('abort', drop, { signal: listener.signal });
        const isOwn = ownInput(nativeEvent, dom);
        for (const type of INPUT) view.addEventListener(type, event => {
          if (held.state !== 'held' || !isOwn(event)) return;
          if (type === 'pointerup' && intact(held)) held.state = 'released';
          // Another press of this pointer means its release was never seen.
          else if (type === 'pointerup' || type === 'pointerdown') drop();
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
  useEffect(() => drag.leave, [drag]);
  return drag;
}
