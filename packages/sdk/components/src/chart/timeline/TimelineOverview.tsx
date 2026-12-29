import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { useI18n, useMessages } from '@ap/kernel';
import { formatDurationMs } from '../canvasChartTable';
import { elementTextFont, measureChartText, useChartFontGeneration } from '../chartTextMeasure';
import { CHART_MESSAGES } from '../messages';
import type { TimelineData, TimelinePaint, TimelineRows } from '../timelineTypes';
import { TimelineOverviewPicture } from './TimelineOverviewPicture';
import { moveOverviewRange, type OverviewGrip, type TimelineGesture } from './timelineGestures';
import type { AxisTick } from './timelineHost';
import { overviewArrow } from './timelineKeys';
import { timelineAvailability } from './timelineLayout';
import { exactTime, timelineTicks } from './timelineTicks';
import { emptyTimes } from './timelineTimes';
import type { TimelineViewStore } from './timelineView';
import { panTimeRange, wheelTurn, wheelZoomFactor, zoomTimeRange } from './timelineWheel';

const backgrounds = {
  gap: 'surface-hatched [--surface-sunken:var(--chart-no-data)] [--border-subtle:var(--chart-no-data-pattern)]',
  failed: 'border border-dashed border-text-muted bg-surface-sunken',
  loading: 'border border-dotted border-chart-remainder bg-surface-sunken',
} as const;

export const TIMELINE_OVERVIEW_END_INSET = 'pe-2';
const shortTime = (time: number) => exactTime(time).replace(/:00$/u, '');
const LABEL_GAP = 12;
// The diagonal hatch repeats roughly every 11px along the time axis.
const STATUS_MIN_WIDTH = '12px';
/** Height of the picture; the time marks above it add their own line. */
const OVERVIEW_HEIGHT = 64;
const MIN_WINDOW_WIDTH = 24;
const KEY_STEP = 0.25;

type Drag = {
  pointer: number;
  buttons: number;
  x: number;
  base: readonly [number, number];
  grip: OverviewGrip;
  hold: NonNullable<ReturnType<TimelineViewStore['holdTime']>>;
};

function Band({ left, width, className }: { left: number; width: number; className: string }) {
  return <span className={`absolute left-(--timeline-band-left) w-(--timeline-band-width) ${className}`}
    style={{
      '--timeline-start': `${left}%`,
      '--timeline-span': `${width}%`,
      '--timeline-band-left': `max(0px, min(var(--timeline-start), calc(100% - ${STATUS_MIN_WIDTH})))`,
      '--timeline-band-width': `min(100%, max(${STATUS_MIN_WIDTH}, var(--timeline-span)))`,
    } as CSSProperties} />;
}

export function TimelineOverview({ data, rows, paint, view, gutter, plotWidth, formatTick, leastSpan, wheelGesture }: {
  data: TimelineData;
  rows: TimelineRows;
  paint: TimelinePaint;
  view: TimelineViewStore;
  gutter: number;
  plotWidth?: number;
  formatTick?: (time: number) => string;
  leastSpan?: number;
  wheelGesture: (event: WheelEvent) => TimelineGesture | null;
}) {
  const { domain, revision } = data, [from, to] = domain;
  const { lang } = useI18n();
  const m = useMessages(CHART_MESSAGES);
  const hint = useId();
  const slider = useRef<HTMLDivElement>(null), track = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [held, setHeld] = useState<{ time: readonly [number, number]; grip: OverviewGrip } | null>(null);
  const [pointerFocus, setPointerFocus] = useState(false);
  const current = useSyncExternalStore(
    useCallback(change => view.subscribe(change, { when: 'frame' }), [view]),
    () => view.get().time,
    () => view.get().time,
  ) ?? domain;
  const width = plotWidth ?? 0;
  const span = Math.max(1, to - from);
  const minimum = Math.min(Math.max(1, leastSpan ?? 1), Math.max(0, to - from));
  const overviewTime = formatTick ?? shortTime;
  const startText = overviewTime(from), endText = overviewTime(to);
  const labelLine = useRef<HTMLDivElement>(null);
  const [ticks, setTicks] = useState<readonly AxisTick[]>([]);
  const fontGeneration = useChartFontGeneration({ enabled: plotWidth !== undefined });
  useLayoutEffect(() => {
    const line = labelLine.current;
    if (!line || plotWidth === undefined || to <= from) return;
    const font = elementTextFont(line);
    const measure = (text: string) => measureChartText(text, font);
    let occupied = measure(startText) + LABEL_GAP;
    const limit = plotWidth - measure(endText) - LABEL_GAP;
    const placed = timelineTicks([from, to], plotWidth, formatTick).filter(({ time, text }) => {
      if (time <= from || time >= to) return false;
      const center = (time - from) / (to - from) * plotWidth, half = measure(text) / 2;
      if (center - half < occupied || center + half > limit) return false;
      occupied = center + half + LABEL_GAP;
      return true;
    });
    setTicks(placed);
  }, [from, to, startText, endText, plotWidth, formatTick, fontGeneration]);
  const duration = (time: readonly [number, number]) => m('timelineVisibleDuration', { duration: formatDurationMs(time[1] - time[0], lang) });
  const length = duration(current);
  const position = useCallback((time: number) => 100 * (Math.max(from, Math.min(time, to)) - from) / span, [from, to, span]);
  const segments = useMemo(() => {
    const empty = emptyTimes(timelineAvailability(data, rows.placements), data.gaps);
    const lane = new Map(rows.rows.map(({ id }, index) => [id, index]));
    const pitch = 100 / Math.max(1, rows.rows.length);
    return empty.map((part, index) => {
      const left = position(part.from), width = position(part.to) - left;
      if (width <= 0) return null;
      const lanes = part.rowIds?.flatMap(id => {
        const row = lane.get(id);
        return row === undefined ? [] : [row];
      });
      const className = `inset-y-0 ${backgrounds[part.kind]}`;
      if (!lanes) return <Band key={index} className={className} left={left} width={width} />;
      if (!lanes.length) return <Band key={index} className={`top-0 h-1/12 ${backgrounds[part.kind]}`} left={left} width={width} />;
      return lanes.map(row => <span key={`${index}:${row}`} className="absolute inset-x-0 top-(--timeline-lane-top) h-(--timeline-lane-height)"
        style={{ '--timeline-lane-top': `${row * pitch}%`, '--timeline-lane-height': `${pitch}%` } as CSSProperties}>
        <Band className={className} left={left} width={width} />
      </span>);
    });
  }, [data, position, rows]);

  const finish = useCallback((cancel: boolean) => {
    const taking = drag.current;
    if (!taking) return;
    drag.current = null;
    setHeld(null);
    taking.hold.finish(cancel);
    const element = track.current;
    if (element?.hasPointerCapture?.(taking.pointer)) element.releasePointerCapture(taking.pointer);
  }, []);
  useLayoutEffect(() => () => finish(true), [view, revision, from, to, width, minimum, finish]);
  useLayoutEffect(() => {
    const on = slider.current;
    if (!on) return;
    function wheel(event: WheelEvent) {
      const action = wheelGesture(event), turn = wheelTurn(event, true);
      if (!turn || !width || (action !== 'time.zoom' && action !== 'time.pan')) return;
      event.preventDefault();
      if (drag.current) return;
      const time = view.get().time ?? domain;
      const anchor = event.clientX ? Math.max(0, Math.min(1, (event.clientX - (track.current?.getBoundingClientRect().left ?? 0)) / width)) : 0.5;
      view.set({ time: action === 'time.pan' ? panTimeRange(time, turn, width)
        : zoomTimeRange(time, wheelZoomFactor(turn), anchor, domain, minimum) }, { by: 'person', run: 'wheel' });
    }
    on.addEventListener('wheel', wheel, { passive: false });
    return () => on.removeEventListener('wheel', wheel);
  }, [domain, width, minimum, view, wheelGesture]);

  function press(event: PointerEvent<HTMLDivElement>) {
    if (drag.current) { finish(true); return; }
    if (event.button !== 0 || event.isPrimary === false || !width || to <= from) return;
    const hold = view.holdTime(() => finish(false));
    if (!hold) return;
    const base = view.get().time ?? domain;
    const { clientX: x, pointerId: pointer, buttons, target } = event;
    const element = target instanceof Element ? target : null;
    const edge = element?.closest<HTMLElement>('[data-timeline-edge]')?.dataset.timelineEdge;
    const grip = edge === 'start' || edge === 'end' ? edge : 'window';
    const center = from + (x - (track.current?.getBoundingClientRect().left ?? 0)) / width * span;
    const origin = element?.closest('[data-timeline-window]') ? base
      : moveOverviewRange(base, center - (base[0] + (base[1] - base[0]) / 2), 'window', domain);
    drag.current = { pointer, buttons, x, base: origin, grip, hold };
    setHeld({ time: base, grip });
    setPointerFocus(true);
    slider.current?.focus({ preventScroll: true });
    track.current?.setPointerCapture?.(pointer);
    event.preventDefault();
    if (origin[0] !== base[0]) hold.move(origin);
  }
  function move(event: PointerEvent<HTMLDivElement>, release = false) {
    const taking = drag.current;
    if (!taking || taking.pointer !== event.pointerId) return;
    if (!release && (event.buttons & ~taking.buttons)) { finish(true); return; }
    const delta = (event.clientX - taking.x) / width * span;
    taking.hold.move(moveOverviewRange(taking.base, delta, taking.grip, domain, minimum));
    if (release) finish(false);
  }
  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (drag.current) {
      if (event.key === 'Escape') finish(true);
      else if (event.key === 'Tab') return;
      event.preventDefault();
      return;
    }
    const arrow = overviewArrow(event.nativeEvent);
    if (!arrow || !width) return;
    setPointerFocus(false);
    const time = view.get().time ?? domain;
    const delta = Math.max(1, (time[1] - time[0]) * KEY_STEP) * arrow.direction;
    view.moveTimeByKey(moveOverviewRange(time, delta, arrow.grip, domain, minimum), event.code);
    event.preventDefault();
  }

  const exactWidth = (current[1] - current[0]) / span * width;
  const drawnWidth = Math.min(width, Math.max(MIN_WINDOW_WIDTH, exactWidth));
  const drawnLeft = Math.max(0, Math.min(width - drawnWidth, (current[0] - from) / span * width + (exactWidth - drawnWidth) / 2));
  const spoken = held?.time ?? current;
  return <div ref={slider} role="slider" tabIndex={0} aria-label={`${m('timelineOverview')} · ${startText} – ${endText}`}
    aria-describedby={hint} aria-valuemin={from} aria-valuemax={Math.max(from, to - (spoken[1] - spoken[0]))} aria-valuenow={spoken[0]}
    aria-valuetext={`${overviewTime(spoken[0])} – ${overviewTime(spoken[1])} · ${duration(spoken)}`}
    data-pointer-focus={pointerFocus || undefined}
    onKeyDown={keyDown} onBlur={() => { setPointerFocus(false); finish(true); view.endKey(); view.end('wheel'); }}
    className={`group/timeline-overview relative shrink-0 border-t border-border-subtle pb-0.5 ps-(--timeline-gutter) focus:outline-none ${TIMELINE_OVERVIEW_END_INSET}`}
    style={{ '--timeline-gutter': `${gutter}px`, '--timeline-overview-height': `${OVERVIEW_HEIGHT}px` } as CSSProperties}>
    <div id={hint} className="sr-only">{m('timelineOverviewKeys')}</div>
    <div aria-hidden className="w-(--timeline-plot-width)" style={{ '--timeline-plot-width': plotWidth === undefined ? undefined : `${plotWidth}px` } as CSSProperties}>
      <div ref={labelLine} className="relative flex shrink-0 justify-between gap-2 text-text-secondary">
        <span className="truncate" title={startText}>{startText}</span><span className="truncate" title={endText}>{endText}</span>
        {ticks.map(({ time, text }) => <span key={time} className="absolute left-(--timeline-tick) -translate-x-1/2 whitespace-nowrap"
          style={{ '--timeline-tick': `${position(time)}%` } as CSSProperties}>{text}</span>)}
      </div>
      <div ref={track} data-timeline-track data-grip={held?.grip}
        className="relative h-(--timeline-overview-height) touch-pan-y cursor-crosshair select-none bg-surface-sunken data-[grip=window]:cursor-grabbing data-[grip=start]:cursor-ew-resize data-[grip=end]:cursor-ew-resize"
        style={{ '--timeline-window-left': `${drawnLeft}px`,
          '--timeline-window-width': `${drawnWidth}px`, '--timeline-outside-end': `${Math.max(0, width - drawnLeft - drawnWidth)}px` } as CSSProperties}
        onPointerDown={press} onPointerMove={moveEvent => move(moveEvent)} onPointerUp={upEvent => move(upEvent, true)}
        onPointerCancel={event => { if (drag.current?.pointer === event.pointerId) finish(true); }}
        onLostPointerCapture={event => { if (drag.current?.pointer === event.pointerId) finish(true); }}>
        <div className="pointer-events-none absolute end-full top-1/2 w-(--timeline-gutter) -translate-y-1/2 px-2 text-text-secondary">{length}</div>
        <TimelineOverviewPicture data={data} rows={rows} paint={paint} width={Math.round(width)} height={OVERVIEW_HEIGHT} />
        {segments}
        <div className="pointer-events-none absolute inset-y-0 left-0 w-(--timeline-window-left) bg-surface-sunken/25" />
        <div className="pointer-events-none absolute inset-y-0 right-0 w-(--timeline-outside-end) bg-surface-sunken/25" />
        <div data-timeline-window className="absolute inset-y-0 left-(--timeline-window-left) w-(--timeline-window-width) cursor-grab border-y border-chart-selection-outline outline-0 -outline-offset-2 outline-solid outline-focus-ring group-[:focus-visible:not([data-pointer-focus])]/timeline-overview:outline-2 active:cursor-grabbing">
          {(['start', 'end'] as const).map(edge => <div key={edge} data-timeline-edge={edge}
            className={`absolute -inset-y-px grid w-[16px] cursor-ew-resize place-items-center ${edge === 'start' ? 'left-0 -translate-x-1/2' : 'right-0 translate-x-1/2'}`}>
            <div className="absolute inset-y-0 w-px bg-chart-selection-outline" />
            <div className="h-4 w-1 rounded-full bg-chart-selection-outline" />
          </div>)}
        </div>
      </div>
    </div>
  </div>;
}
