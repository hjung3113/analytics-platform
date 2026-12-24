import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import type { ECharts } from 'echarts/core';
import { useMessages } from '@ap/kernel';
import { prefersReducedMotion, subscribeMotion } from '@ap/ui';
import { COMPONENTS_MESSAGES } from '../messages';
import { changeRange, RANGE_RELEASE, settleRange, springRange, type RangeGrip, type RangeIndices } from './directRange';
import type { Selection } from './useChartRange';

export type ChartDirectRangeOptions = {
  /** The range the consumer owns. Unused with a range `analysisSelectionOutput`, which owns it then. */
  value?: Selection | null;
  onChange: (range: Selection | null, source?: 'drag') => void;
};

type Rect = { x: number; y: number; width: number; height: number };
type Geometry = Rect & { first: number; step: number };
type Drag = {
  pointer: number; grip: RangeGrip; initial: RangeIndices; visualStart: RangeIndices; anchor: number; startX: number;
  lastX: number; at: number; velocity: number; moved: boolean; rail: boolean;
  before: Selection | null; last: Selection | null; emitted: Set<string>;
};

/** A range shown before it is settled, with what it replaces: after one of two rail presses, or while a handle's key is held. */
type Held = { before: Selection | null; range: Selection; emitted: Set<string>; key: boolean };

const DRAG_DISTANCE = 4;
const RAIL_HEIGHT = 24;
const BAND_BORDER_WIDTH = 1;
const DIRECTION = new Map([['ArrowLeft', -1], ['ArrowDown', -1], ['ArrowRight', 1], ['ArrowUp', 1]]);

function geometryOf(chart: ECharts): Geometry | null {
  // ECharts' laid-out grid and category scale are available through its runtime model.
  const model = (chart as unknown as { getModel?: () => { getComponent: (type: string) => { coordinateSystem?: { getRect: () => Rect } } | undefined } }).getModel?.();
  const rect = model?.getComponent('grid')?.coordinateSystem?.getRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) return null;
  const first = Number(chart.convertToPixel({ xAxisIndex: 0 }, 0));
  const step = Number(chart.convertToPixel({ xAxisIndex: 0 }, 1)) - first;
  return Number.isFinite(first) && step > 0 ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height, first, step } : null;
}

function resolvedRange(categories: readonly string[], value: Selection | null): RangeIndices | null {
  const from = value ? categories.indexOf(value.from) : -1;
  const to = value ? categories.indexOf(value.to) : -1;
  return from >= 0 && to >= from ? [from, to] : null;
}

function rangeAt(categories: readonly string[], [a, b]: RangeIndices): Selection | null {
  const from = categories[a];
  const to = categories[b];
  return from === undefined || to === undefined ? null : { from, to };
}

function matchRange(a: Selection | null, b: Selection | null) {
  return a?.from === b?.from && a?.to === b?.to;
}

const rangeKey = (range: Selection | null) => range === null ? 'null' : JSON.stringify([range.from, range.to]);

/**
 * `onSettle` receives the one result of each gesture: a release, the second rail press, a key release, or a clear (null). With it, `onChange`
 * carries only previews (`'drag'`) and the range to go back to after a cancel (no source). It is a call of its own because a release that ends
 * on the last previewed range changes nothing, so `onChange` alone never reports that the gesture is over. Without it, `onChange` reports all.
 */
export function ChartDirectRange({ chart, categories, value, brushing, onChange, onSettle }: Omit<ChartDirectRangeOptions, 'value'> & {
  value: Selection | null;
  chart: ECharts;
  categories: readonly string[];
  brushing: boolean;
  onSettle?: (range: Selection | null, by: 'pointer' | 'key') => void;
}) {
  const m = useMessages(COMPONENTS_MESSAGES);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const layer = useRef<HTMLDivElement>(null);
  const live = useRef({ categories, value, onChange, onSettle });
  const held = useRef<Held | null>(null);
  const control = useRef<{ sync: (previous: typeof live.current) => void; cancel: () => void } | null>(null);
  useLayoutEffect(() => {
    const previous = live.current;
    live.current = { categories, value, onChange, onSettle };
    control.current?.sync(previous);
  }, [categories, value, onChange, onSettle]);
  function hold(range: Selection, key: boolean) {
    const { value: shown } = live.current;
    if (matchRange(range, shown)) return;
    const { before, emitted } = held.current ?? { before: shown, emitted: new Set<string>() };
    held.current = { before, range, emitted: new Set([...emitted, rangeKey(range)]), key };
    live.current.onChange(range, 'drag');
  }
  function settle(range: Selection | null, by: 'pointer' | 'key') {
    held.current = null;
    live.current.onSettle?.(range, by);
  }
  function settleKey() {
    if (held.current?.key) settle(held.current.range, 'key');
  }
  useEffect(() => {
    if (!chart.isDisposed?.()) setHost(chart.getDom().parentElement);
  }, [chart]);
  useLayoutEffect(() => {
    const overlay = layer.current;
    if (!host || !overlay || brushing) return;
    const hostElement = host;
    const [before, after, band, rail, start, end, move] = Array.from(overlay.children) as HTMLElement[];
    if (!before || !after || !band || !rail || !start || !end || !move) return;
    const startBar = start.firstElementChild as HTMLElement;
    const endBar = end.firstElementChild as HTMLElement;
    let plot: Geometry | null = null;
    let drag: Drag | null = null;
    let visual: RangeIndices | null = null;
    let anchorClick: number | null = null;
    let suppressClick = false;
    let redraw = 0;
    let spring = 0;
    let springTarget: Selection | null = null;
    let measure = 0;
    let leftOffset = 0;

    const place = (node: HTMLElement, x: number, y: number, width: number, height: number) => {
      node.style.translate = `${x}px ${y}px`;
      node.style.width = `${width}px`;
      node.style.height = `${height}px`;
    };
    const paint = () => {
      if (!plot) return;
      const range = visual ?? resolvedRange(live.current.categories, live.current.value);
      const [a, b] = range ?? [0, live.current.categories.length - 1];
      const { x, y, width, height, first, step } = plot;
      const clip = (px: number) => Math.max(x, Math.min(x + width, px));
      const from = first + (a - 0.5) * step;
      const to = first + (b + 0.5) * step;
      const lo = clip(from);
      const hi = clip(to);
      const top = Math.max(0, y - RAIL_HEIGHT);
      const selected = range !== null && hi > lo;
      const target = Math.min(RAIL_HEIGHT, (hi - lo) / 2);
      place(rail, x, top, width, y - top);
      place(before, x, y, lo - x, height);
      place(after, hi, y, x + width - hi, height);
      place(band, lo, y, hi - lo, height);
      place(start, lo, top, target, y - top);
      place(end, hi - target, top, target, y - top);
      // Keep the hit targets inside the band and center each bar over its one-pixel border.
      const barOffset = Math.max(0, target - BAND_BORDER_WIDTH) / 2;
      startBar.style.translate = `${-barOffset}px`;
      endBar.style.translate = `${barOffset}px`;
      place(move, lo + target, top, Math.max(RAIL_HEIGHT, hi - lo - 2 * target), y - top);
      for (const node of [before, after, band]) node.hidden = !selected;
      start.toggleAttribute('data-active', selected && from >= x - 1);
      end.toggleAttribute('data-active', selected && to <= x + width + 1);
      move.toggleAttribute('data-active', selected && hi - lo >= 3 * RAIL_HEIGHT && anchorClick === null);
    };
    function readPlot() {
      measure = 0;
      const previous = plot;
      plot = chart.isDisposed?.() ? null : geometryOf(chart);
      const bounds = drag ? hostElement.getBoundingClientRect() : null;
      // Only the horizontal coordinates decide the dates. A taller or lower plot needs a repaint, not a rollback.
      if (bounds && (!previous || !plot || previous.first !== plot.first || previous.step !== plot.step
        || previous.x !== plot.x || previous.width !== plot.width || leftOffset !== bounds.left)) {
        cancelGesture();
      }
      paint();
    }
    function queueMeasure() {
      if (!measure) measure = requestAnimationFrame(readPlot);
    }
    function flushMeasure() {
      if (!measure) return;
      cancelAnimationFrame(measure);
      readPlot();
    }
    function emit(next: Selection | null, gesture?: Drag) {
      if (matchRange(next, gesture ? gesture.last : live.current.value)) return;
      if (gesture) {
        gesture.last = next;
        gesture.emitted.add(rangeKey(next));
        live.current.onChange(next, 'drag');
      } else {
        live.current.onChange(next);
      }
    }
    function emitIndices(indices: RangeIndices, gesture?: Drag) {
      const range = rangeAt(live.current.categories, indices);
      if (range) emit(range, gesture);
    }
    function stopSpring({ preserveVisual = false } = {}) {
      cancelAnimationFrame(spring);
      spring = 0;
      springTarget = null;
      if (!preserveVisual) visual = null;
      if (!drag?.moved) hostElement.removeAttribute('data-direct-range-moving');
      paint();
    }
    function dragPosition(gesture: Drag, initial: RangeIndices, clientX: number, geometry: Geometry) {
      const delta = (clientX - gesture.startX) / geometry.step;
      switch (gesture.grip) {
        case 'start': return initial[0] + delta;
        case 'end': return initial[1] + delta;
        case 'band': return gesture.anchor + delta;
        case 'sweep': return (clientX - leftOffset - geometry.first) / geometry.step;
      }
    }
    function update() {
      redraw = 0;
      flushMeasure();
      if (!drag || !plot) return;
      const count = live.current.categories.length;
      const point = dragPosition(drag, drag.initial, drag.lastX, plot);
      const next = changeRange(drag.grip, drag.initial, drag.anchor, point, count);
      const rounded: RangeIndices = [Math.round(next[0]), Math.round(next[1])];
      visual = next;
      if (prefersReducedMotion()) visual = rounded;
      else if (drag.visualStart !== drag.initial) {
        visual = changeRange(drag.grip, drag.visualStart, drag.anchor, dragPosition(drag, drag.visualStart, drag.lastX, plot), count);
      }
      emitIndices(rounded, drag);
      paint();
    }
    /** The first of two rail presses waits for the second one. A press anywhere else means it is not coming. */
    function leaveRail(event: PointerEvent) {
      const onRail = event.target instanceof Element && overlay?.contains(event.target)
        && event.target.closest<HTMLElement>('[data-range-grip]')?.dataset.rangeGrip === 'sweep';
      // A first press on the range already shown previews nothing but still waits, so `held` cannot answer this.
      if (live.current.onSettle && anchorClick !== null && !onRail) cancelGesture();
    }
    function down(event: PointerEvent) {
      suppressClick = false;
      flushMeasure();
      if (!plot || drag || event.button !== 0 || !event.isPrimary || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
      const bounds = hostElement.getBoundingClientRect();
      leftOffset = bounds.left;
      const x = event.clientX - leftOffset;
      const y = event.clientY - bounds.top;
      const grip = (event.target as HTMLElement).closest<HTMLElement>('[data-range-grip]');
      const inPlot = x >= plot.x && x <= plot.x + plot.width && y >= plot.y && y <= plot.y + plot.height;
      if (!grip && !inPlot) return;
      const shown = live.current.value;
      const range = resolvedRange(live.current.categories, shown);
      const initial: RangeIndices = range ?? [0, live.current.categories.length - 1];
      // An interrupted spring supplies the paint position only. Selection starts at the controlled dates.
      const visualStart = visual ?? initial;
      stopSpring({ preserveVisual: true });
      const point = (x - plot.first) / plot.step;
      const railPress = grip?.dataset.rangeGrip === 'sweep';
      const inside = range && point >= initial[0] - 0.5 && point <= initial[1] + 0.5;
      const kind = (grip?.dataset.rangeGrip as RangeGrip | undefined) ?? (inside ? 'band' : 'sweep');
      const anchor = kind === 'sweep' ? Math.max(0, Math.min(live.current.categories.length - 1, Math.round(point))) : point;
      drag = { pointer: event.pointerId, grip: kind, anchor, initial, visualStart, startX: event.clientX, lastX: event.clientX, at: event.timeStamp,
        velocity: 0, moved: false, rail: railPress, before: held.current ? held.current.before : shown, last: shown, emitted: new Set(held.current?.emitted) };
    }
    function pointerMove(event: PointerEvent) {
      if (!drag || drag.pointer !== event.pointerId || !plot) return;
      if (!drag.moved && Math.abs(event.clientX - drag.lastX) < DRAG_DISTANCE) return;
      if (!drag.moved) {
        hostElement.setPointerCapture(event.pointerId);
        hostElement.setAttribute('data-direct-range-moving', '');
        anchorClick = null;
      }
      drag.moved = true;
      const speed = (event.clientX - drag.lastX) / Math.max(1, event.timeStamp - drag.at);
      drag.velocity = Math.max(-RANGE_RELEASE.maxSpeed, Math.min(RANGE_RELEASE.maxSpeed, speed)) / plot.step;
      drag.lastX = event.clientX;
      drag.at = event.timeStamp;
      if (!redraw) redraw = requestAnimationFrame(update);
    }
    function detachDrag() {
      const ended = drag;
      drag = null;
      cancelAnimationFrame(redraw);
      redraw = 0;
      if (ended) {
        cancelAnimationFrame(measure);
        measure = 0;
        hostElement.removeAttribute('data-direct-range-moving');
      }
      if (ended && hostElement.hasPointerCapture(ended.pointer)) hostElement.releasePointerCapture(ended.pointer);
      if (ended?.moved) suppressClick = true;
      return ended;
    }
    function cancelGesture() {
      const ended = detachDrag();
      const shown = held.current ?? (ended?.emitted.size ? ended : null);
      held.current = null;
      anchorClick = null;
      stopSpring();
      if (shown) live.current.onChange(resolvedRange(live.current.categories, shown.before) ? shown.before : null);
    }
    function finish(event: PointerEvent) {
      if (!drag || event.pointerId !== drag.pointer) return;
      if (event.type !== 'pointerup') {
        cancelGesture();
        return;
      }
      flushMeasure();
      if (!drag) return;
      const bounds = hostElement.getBoundingClientRect();
      if (!plot || leftOffset !== bounds.left) {
        cancelGesture();
        return;
      }
      const ended = detachDrag();
      if (!ended) return;
      if (!ended.moved) {
        if (ended.rail) {
          const hit = ended.anchor;
          const other = anchorClick ?? hit;
          const second = anchorClick !== null;
          anchorClick = second ? null : hit;
          const indices: RangeIndices = [Math.min(hit, other), Math.max(hit, other)];
          const range = rangeAt(live.current.categories, indices);
          if (!live.current.onSettle) emitIndices(indices);
          else if (range && second) settle(range, 'pointer');
          else if (range) hold(range, false);
        }
        stopSpring();
        return;
      }
      const point = dragPosition(ended, ended.initial, event.clientX, plot);
      const count = live.current.categories.length;
      const speed = event.timeStamp - ended.at > RANGE_RELEASE.rest ? 0 : ended.velocity;
      const target = settleRange(ended.grip, ended.initial, ended.anchor, point, count);
      const range = rangeAt(live.current.categories, target);
      if (!range || prefersReducedMotion()) {
        stopSpring();
        if (range) release(range, ended);
        return;
      }
      const last = changeRange(
        ended.grip, ended.visualStart, ended.anchor, dragPosition(ended, ended.visualStart, event.clientX, plot), count,
      );
      springTarget = range;
      const started = performance.now();
      const animate = (now: number) => {
        const elapsed = now - started;
        if (elapsed >= RANGE_RELEASE.duration) { stopSpring(); return; }
        const speedOf = (from: number, to: number) => from !== to || ended.grip === 'band' ? speed : 0;
        visual = [
          springRange(last[0], target[0], speedOf(last[0], target[0]), elapsed),
          springRange(last[1], target[1], speedOf(last[1], target[1]), elapsed),
        ];
        paint();
        spring = requestAnimationFrame(animate);
      };
      visual = last;
      hostElement.setAttribute('data-direct-range-moving', '');
      spring = requestAnimationFrame(animate);
      paint();
      release(range, ended);
    }
    function release(range: Selection, ended: Drag) {
      if (live.current.onSettle) settle(range, 'pointer');
      else emit(range, ended);
    }
    function filterClick(event: MouseEvent) {
      if (!suppressClick) return;
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
    }
    function clearBand(event: MouseEvent) {
      const target = event.target as HTMLElement;
      const grip = target.closest<HTMLElement>('[data-range-grip]')?.dataset.rangeGrip;
      const range = resolvedRange(live.current.categories, live.current.value);
      if (!range || !plot || (grip && grip !== 'band') || event.shiftKey) return;
      const bounds = hostElement.getBoundingClientRect();
      const y = event.clientY - bounds.top;
      const point = (event.clientX - bounds.left - plot.first) / plot.step;
      const [start, end] = range;
      if (grip !== 'band' && (y < plot.y || y > plot.y + plot.height || point < start - 0.5 || point > end + 0.5)) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
      if (live.current.onSettle) settle(null, 'pointer');
      else emit(null);
    }
    function cancel() {
      detachDrag();
      anchorClick = null;
      stopSpring();
    }

    control.current = { sync: ({ categories: previous, value: previousValue }) => {
      const { categories, value } = live.current;
      const axisChanged = previous !== categories && (previous.length !== categories.length || previous.some((key, index) => key !== categories[index]));
      const shown = drag ?? held.current;
      const external = shown && !matchRange(value, shown.before) && !shown.emitted.has(rangeKey(value));
      if (external) {
        held.current = null;
        cancel();
      }
      else if (axisChanged) {
        cancelGesture();
      } else if (spring && !matchRange(value, previousValue) && !matchRange(value, springTarget)) {
        stopSpring();
      }
      if (value === null && previousValue !== null) anchorClick = null;
      paint();
    }, cancel };
    queueMeasure();
    chart.on('rendered', queueMeasure);
    chart.on('datazoom', queueMeasure);
    window.addEventListener('pointerdown', leaveRail, true);
    host.addEventListener('pointerdown', down, true);
    host.addEventListener('click', filterClick, true);
    host.addEventListener('dblclick', clearBand, true);
    host.addEventListener('lostpointercapture', finish);
    window.addEventListener('pointermove', pointerMove, true);
    window.addEventListener('pointerup', finish, true);
    window.addEventListener('pointercancel', finish, true);
    window.addEventListener('blur', cancelGesture);
    window.addEventListener('scroll', queueMeasure, true);
    const unsubscribe = subscribeMotion(() => {
      if (prefersReducedMotion()) {
        stopSpring();
        if (drag?.moved) {
          cancelAnimationFrame(redraw);
          update();
        }
      }
    });
    return () => {
      control.current = null;
      cancelGesture();
      cancelAnimationFrame(measure);
      if (!chart.isDisposed?.()) {
        chart.off('rendered', queueMeasure);
        chart.off('datazoom', queueMeasure);
      }
      window.removeEventListener('pointerdown', leaveRail, true);
      host.removeEventListener('pointerdown', down, true);
      host.removeEventListener('click', filterClick, true);
      host.removeEventListener('dblclick', clearBand, true);
      host.removeEventListener('lostpointercapture', finish);
      window.removeEventListener('pointermove', pointerMove, true);
      window.removeEventListener('pointerup', finish, true);
      window.removeEventListener('pointercancel', finish, true);
      window.removeEventListener('blur', cancelGesture);
      window.removeEventListener('scroll', queueMeasure, true);
      unsubscribe();
    };
  }, [chart, host, brushing]);

  const resolved = resolvedRange(categories, value);
  const [a, b] = resolved ?? [0, categories.length - 1];
  function key(grip: RangeGrip, event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      control.current?.cancel();
      if (onSettle) settle(null, 'key');
      else onChange(null);
      return;
    }
    const direction = DIRECTION.get(event.key);
    if (direction === undefined && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    event.stopPropagation();
    control.current?.cancel();
    const origin = grip === 'end' ? b : a;
    let target = origin + (direction ?? 0);
    if (event.key === 'Home') target = 0;
    if (event.key === 'End') target = categories.length - 1;
    const range = rangeAt(categories, changeRange(grip, [a, b], origin, target, categories.length));
    if (!range) return;
    if (onSettle) hold(range, true);
    else onChange(range);
  }

  const area = 'absolute left-0 top-0';
  const handle = `${area} pointer-events-none flex cursor-ew-resize touch-none items-end justify-center focus-visible:outline focus-visible:outline-accent-primary data-[active]:pointer-events-auto`;
  const marker = <span aria-hidden="true" hidden={!resolved} className="pointer-events-none h-4 w-1 shrink-0 rounded-sm bg-accent-primary" />;
  return host && createPortal(<div ref={layer} hidden={brushing} className="pointer-events-none absolute inset-0" onKeyDown={event => {
    if (event.key === 'Escape' && !event.defaultPrevented) key('band', event);
  }} onKeyUp={event => {
    if (DIRECTION.has(event.key) || event.key === 'Home' || event.key === 'End') settleKey();
  }} onBlur={settleKey}>
    <div hidden className={`${area} bg-surface-card/70`} />
    <div hidden className={`${area} bg-surface-card/70`} />
    <div hidden className={`${area} border-x border-accent-primary`} />
    <div data-chart-direct-range="" data-range-grip="sweep" className={`${area} pointer-events-auto cursor-crosshair touch-none`} />
    <button type="button" role="slider" data-range-grip="start" className={handle} aria-label={m('chartDirectStart')}
      aria-valuemin={1} aria-valuemax={b + 1} aria-valuenow={a + 1} aria-valuetext={categories[a]} onKeyDown={event => key('start', event)}>{marker}</button>
    <button type="button" role="slider" data-range-grip="end" className={handle} aria-label={m('chartDirectEnd')}
      aria-valuemin={a + 1} aria-valuemax={categories.length} aria-valuenow={b + 1} aria-valuetext={categories[b]} onKeyDown={event => key('end', event)}>{marker}</button>
    <button type="button" role="slider" data-range-grip="band" tabIndex={resolved ? 0 : -1}
      className={`${area} pointer-events-none cursor-grab touch-none focus-visible:outline focus-visible:outline-accent-primary data-[active]:pointer-events-auto`}
      aria-label={m('chartDirectMove')} aria-valuemin={1} aria-valuemax={categories.length - (b - a)}
      aria-valuenow={a + 1} aria-valuetext={`${categories[a]} – ${categories[b]}`} onKeyDown={event => key('band', event)} />
  </div>, host);
}
