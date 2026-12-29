import { useCallback, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { useI18n, useMessages } from '@ap/kernel';
import { formatDurationMs } from '../canvasChartTable';
import { elementTextFont, measureChartText, useChartFontGeneration } from '../chartTextMeasure';
import { CHART_MESSAGES } from '../messages';
import type { TimelineData, TimelinePaint, TimelineRows } from '../timelineTypes';
import { TimelineOverviewPicture } from './TimelineOverviewPicture';
import { moveOverviewRange, type OverviewGrip } from './timelineGestures';
import type { AxisTick } from './timelineHost';
import { overviewArrow, overviewKeyLabels } from './timelineKeys';
import type { createTimelineRenderer, OverviewEnvironment } from './timelineRenderer';
import { exactTime, timelineTicks } from './timelineTicks';
import { clampTimeRange, panTimeRange, wheelTurn, wheelZoomFactor, zoomTimeRange } from './timelineWheel';

export const TIMELINE_OVERVIEW_END_INSET = 'pe-2';
const shortTime = (time: number) => exactTime(time).replace(/:00$/u, '');
const LABEL_GAP = 12;
/** Height of the picture; the time marks above it add their own line. */
const OVERVIEW_HEIGHT = 64;
const MIN_WINDOW_WIDTH = 24;
const KEY_STEP = 0.25;
const OUTSIDE_WINDOW_OPACITY = 0.15;

type Drag = {
  pointer: number;
  buttons: number;
  x: number;
  base: readonly [number, number];
  grip: OverviewGrip;
  hold: OverviewHold;
};
type OverviewInput = ReturnType<typeof createTimelineRenderer>['overview'];
type OverviewHold = NonNullable<ReturnType<OverviewInput['take']>>;

export function TimelineOverview({ data, rows, paint, input, environment, current: drawn, watchSlider, gutter, plotWidth, formatTick, leastSpan }: {
  data: TimelineData;
  rows: TimelineRows;
  paint: TimelinePaint;
  input: () => OverviewInput | undefined;
  current?: readonly [number, number];
  environment?: OverviewEnvironment;
  watchSlider: (node: HTMLElement | null) => void;
  gutter: number;
  plotWidth?: number;
  formatTick?: (time: number) => string;
  leastSpan?: number;
}) {
  const { domain } = data, [from, to] = domain;
  const { lang } = useI18n();
  const m = useMessages(CHART_MESSAGES);
  const hint = useId();
  const pictureStatus = useId();
  const slider = useRef<HTMLDivElement>(null), track = useRef<HTMLDivElement>(null);
  const setSlider = useCallback((node: HTMLDivElement | null) => {
    slider.current = node;
    watchSlider(node);
  }, [watchSlider]);
  const drag = useRef<Drag | null>(null);
  const keyHold = useRef<{ code: string; hold: OverviewHold } | null>(null);
  const [held, setHeld] = useState<{ time: readonly [number, number]; grip: OverviewGrip } | null>(null);
  const [pointerFocus, setPointerFocus] = useState(false);
  const width = plotWidth ?? 0;
  const span = to - from || 1;
  const minimum = Math.min(Math.max(1, leastSpan ?? 1), Math.max(0, to - from));
  const current = drawn ? clampTimeRange(drawn, domain, minimum) : domain;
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
  function cancel() {
    drag.current?.hold.finish(true);
    keyHold.current?.hold.finish(true);
  }
  useLayoutEffect(() => {
    const on = slider.current;
    if (!on) return;
    function wheel(event: WheelEvent) {
      const owner = input();
      if (!owner?.active()) return;
      const action = owner.wheelAction(event), turn = wheelTurn(event, true);
      if (!turn || !width || !action) return;
      event.preventDefault();
      const time = owner.time();
      const anchor = event.clientX ? Math.max(0, Math.min(1, (event.clientX - (track.current?.getBoundingClientRect().left ?? 0)) / width)) : 0.5;
      owner.wheel(action === 'time.pan' ? panTimeRange(time, turn, width)
        : zoomTimeRange(time, wheelZoomFactor(turn), anchor, domain, minimum));
    }
    on.addEventListener('wheel', wheel, { passive: false });
    return () => on.removeEventListener('wheel', wheel);
  }, [domain, width, minimum, input]);

  function press(event: PointerEvent<HTMLDivElement>) {
    const owner = input();
    if (!owner?.active() || owner.cancelOther() ||
      event.button !== 0 || event.isPrimary === false || !width || to <= from) return;
    const { clientX: x, pointerId: pointer, buttons, target, currentTarget } = event;
    const hold = owner.take(() => {
      drag.current = null;
      setHeld(null);
      if (currentTarget.hasPointerCapture?.(pointer)) currentTarget.releasePointerCapture(pointer);
    }, true);
    if (!hold) return;
    const base = owner.time();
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
    hold.move(origin);
  }
  function move(event: PointerEvent<HTMLDivElement>, release = false) {
    const taking = drag.current;
    if (!taking || taking.pointer !== event.pointerId) return;
    if (!release && (event.buttons & ~taking.buttons)) { taking.hold.finish(true); return; }
    const delta = (event.clientX - taking.x) / width * span;
    taking.hold.move(moveOverviewRange(taking.base, delta, taking.grip, domain, minimum));
    if (release) taking.hold.finish(false);
  }
  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' && (drag.current || keyHold.current)) {
      cancel();
      event.preventDefault();
      return;
    }
    const arrow = overviewArrow(event.nativeEvent);
    const owner = input();
    if (!arrow || !width || !owner?.active()) return;
    if (keyHold.current?.code !== event.code) {
      keyHold.current?.hold.finish(false);
      const hold = owner.take(() => { keyHold.current = null; });
      if (!hold) return;
      keyHold.current = { code: event.code, hold };
    }
    setPointerFocus(false);
    const time = owner.time();
    const delta = Math.max(1, (time[1] - time[0]) * KEY_STEP) * arrow.direction;
    keyHold.current.hold.move(moveOverviewRange(time, delta, arrow.grip, domain, minimum));
    event.preventDefault();
  }

  const exactWidth = (current[1] - current[0]) / span * width;
  const drawnWidth = Math.min(width, Math.max(MIN_WINDOW_WIDTH, exactWidth));
  const drawnLeft = Math.max(0, Math.min(width - drawnWidth, (current[0] - from) / span * width + (exactWidth - drawnWidth) / 2));
  const spoken = held?.time ?? current;
  return <div ref={setSlider} role="slider" tabIndex={0} aria-label={`${m('timelineOverview')} · ${startText} – ${endText}`}
    aria-describedby={`${hint} ${pictureStatus}`} aria-valuemin={from} aria-valuemax={Math.max(from, to - (spoken[1] - spoken[0]))} aria-valuenow={spoken[0]}
    aria-valuetext={`${overviewTime(spoken[0])} – ${overviewTime(spoken[1])} · ${duration(spoken)}`}
    data-pointer-focus={pointerFocus || undefined}
    onKeyDown={keyDown} onKeyUp={event => {
      if (keyHold.current?.code === event.code) keyHold.current.hold.finish(false);
    }} onBlur={() => { setPointerFocus(false); cancel(); }}
    className={`group/timeline-overview relative shrink-0 border-t border-border-subtle pb-0.5 ps-(--timeline-gutter) focus:outline-none ${TIMELINE_OVERVIEW_END_INSET}`}
    style={{ '--timeline-gutter': `${gutter}px`, '--timeline-overview-height': `${OVERVIEW_HEIGHT}px` } as CSSProperties}>
    <div id={hint} className="sr-only">{m('timelineOverviewKeys', overviewKeyLabels(lang))}</div>
    <div className="w-(--timeline-plot-width)" style={{ '--timeline-plot-width': plotWidth === undefined ? undefined : `${plotWidth}px` } as CSSProperties}>
      {/* The gap holds the marks of short missing, failed and loading times, clear of the labels. */}
      <div ref={labelLine} aria-hidden className="relative mb-1.5 flex shrink-0 justify-between gap-2 text-text-secondary">
        <span className="truncate" title={startText}>{startText}</span><span className="truncate" title={endText}>{endText}</span>
        {ticks.map(({ time, text }) => <span key={time} className="absolute left-(--timeline-tick) -translate-x-1/2 whitespace-nowrap"
          style={{ '--timeline-tick': `${position(time)}%` } as CSSProperties}>{text}</span>)}
      </div>
      <div ref={track} data-timeline-track data-grip={held?.grip}
        className="relative h-(--timeline-overview-height) touch-pan-y cursor-crosshair select-none bg-surface-sunken data-[grip=window]:cursor-grabbing data-[grip=start]:cursor-ew-resize data-[grip=end]:cursor-ew-resize"
        style={{ '--timeline-window-left': `${drawnLeft}px`,
          '--timeline-window-width': `${drawnWidth}px`, '--timeline-outside-end': `${Math.max(0, width - drawnLeft - drawnWidth)}px` } as CSSProperties}
        onPointerDown={press} onPointerMove={moveEvent => move(moveEvent)} onPointerUp={upEvent => move(upEvent, true)}
        onPointerCancel={event => { if (drag.current?.pointer === event.pointerId) cancel(); }}
        onLostPointerCapture={event => { if (drag.current?.pointer === event.pointerId) cancel(); }}>
        <div aria-hidden className="pointer-events-none absolute end-full top-1/2 w-(--timeline-gutter) -translate-y-1/2 px-2 text-text-secondary">{length}</div>
        <TimelineOverviewPicture data={data} rows={rows} paint={paint} width={Math.round(width)} height={OVERVIEW_HEIGHT} environment={environment} statusId={pictureStatus} />
        <div aria-hidden className="pointer-events-none absolute inset-0 opacity-(--timeline-outside-opacity)"
          style={{ '--timeline-outside-opacity': OUTSIDE_WINDOW_OPACITY } as CSSProperties}>
          <div className="absolute inset-y-0 left-0 w-(--timeline-window-left) bg-surface-sunken" />
          <div className="absolute inset-y-0 right-0 w-(--timeline-outside-end) bg-surface-sunken" />
        </div>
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
