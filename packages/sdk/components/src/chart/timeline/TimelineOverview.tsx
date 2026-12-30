import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { useI18n, useMessages } from '@ap/kernel';
import { formatDurationMs } from '../canvasChartTable';
import { createTextWidths, elementTextFont, useChartFontGeneration } from '../chartTextMeasure';
import { holdKey, holdPointer, releaseHeldEscape } from '../input/heldHand';
import { CHART_MESSAGES } from '../messages';
import type { TimelineData, TimelinePaint, TimelineRows } from '../timelineTypes';
import { RANGE_BRUSH_DRAG_THRESHOLD } from '../useRangeBrush';
import { TimelineOverviewPicture } from './TimelineOverviewPicture';
import { moveOverviewRange, type OverviewGrip } from './timelineGestures';
import type { AxisTick } from './timelineHost';
import { overviewArrow, overviewKeyLabels } from './timelineKeys';
import { markColumn } from './timelineMark';
import type { createTimelineRenderer, OverviewDisplay } from './timelineRenderer';
import { exactTime, namedTicks, timelineTicks, timelineTickWidth, type NamedTicks } from './timelineTicks';
import type { EmptyTime } from './timelineTimes';
import type { TimelineViewStore } from './timelineView';
import { panTimeRange, wheelTurn, wheelZoomFactor, zoomTimeRange } from './timelineWheel';

export const TIMELINE_OVERVIEW_END_INSET = 'pe-4';
const shortTime = (time: number) => exactTime(time).replace(/:00$/u, '');
const LABEL_GAP = 12;
/** Height of the picture; the time marks above it add their own line. */
const OVERVIEW_HEIGHT = 64;
const KEY_STEP = 0.25;
const OUTSIDE_WINDOW_OPACITY = 0.15;

type OverviewInput = ReturnType<typeof createTimelineRenderer>['overview'];

export function TimelineOverview({ data, rows, paint, view, input, display, timeMark, times, unavailable, onUnavailable, watchSlider, gutter, plotWidth, columns, formatTick, formatTimes, named, gapName, leastSpan }: {
  data: TimelineData;
  rows: TimelineRows;
  paint: TimelinePaint;
  view: TimelineViewStore;
  input: () => OverviewInput | undefined;
  display: OverviewDisplay;
  timeMark?: boolean;
  times: readonly EmptyTime[];
  unavailable: boolean;
  onUnavailable: (unavailable: boolean) => void;
  watchSlider: (node: HTMLElement | null) => void;
  gutter: number;
  plotWidth?: number;
  columns?: number;
  formatTick?: (time: number) => string;
  formatTimes?: (from: number, to: number) => string;
  named?: NamedTicks;
  gapName?: string;
  leastSpan?: number;
}) {
  const { domain } = data, [from, to] = domain;
  const { environment, frame } = display;
  const painted = useSyncExternalStore(frame.subscribe, frame.read);
  // React can commit new props before the renderer receives them.
  const drawn = display.view === view && painted?.revision === data.revision
    && painted.domain[0] === from && painted.domain[1] === to && painted.leastSpan === leastSpan ? painted : undefined;
  const enabled = drawn !== undefined;
  const { lang } = useI18n();
  const m = useMessages(CHART_MESSAGES);
  const hint = useId();
  const pictureStatus = useId();
  const slider = useRef<HTMLDivElement>(null), track = useRef<HTMLDivElement>(null);
  const setSlider = useCallback((node: HTMLDivElement | null) => {
    slider.current = node;
    watchSlider(node);
  }, [watchSlider]);
  useLayoutEffect(() => {
    const pointer = track.current, keyboard = slider.current;
    return () => { releaseHeldEscape(pointer); releaseHeldEscape(keyboard); };
  }, []);
  const [held, setHeld] = useState<{ time: readonly [number, number]; grip: OverviewGrip } | null>(null);
  const [pointerFocus, setPointerFocus] = useState(false);
  const markLine = useRef<HTMLDivElement>(null);
  const markRaster = unavailable ? undefined : drawn?.raster;
  useLayoutEffect(() => {
    const line = markLine.current;
    if (!line) return;
    if (!markRaster) { line.style.visibility = 'hidden'; return; }
    const { ratio } = markRaster;
    let raf: number | null = null;
    const paint = (mark: number | null) => {
      const column = markColumn(mark, [from, to], markRaster);
      line.style.visibility = column === null ? 'hidden' : 'inherit';
      if (column === null) return;
      line.style.transform = `translateX(${column / ratio}px)`;
      line.style.width = `${1 / ratio}px`;
    };
    paint(view.mark);
    const unsubscribe = view.subscribeMark(() => {
      raf ??= requestAnimationFrame(() => { raf = null; paint(view.mark); });
    });
    return () => {
      unsubscribe();
      if (raf !== null) cancelAnimationFrame(raf);
    };
  }, [timeMark, markRaster, from, to, view]);
  const width = plotWidth ?? 0;
  const span = to - from || 1;
  const minimum = Math.min(Math.max(1, leastSpan ?? 1), Math.max(0, to - from));
  const overviewTime = formatTick ?? shortTime;
  const names = useMemo(() => named && width > 0 ? namedTicks(named([from, to], width), [from, to]) : undefined, [named, width, from, to]);
  const startText = useMemo(() => named ? names?.find(tick => tick.time <= from)?.text ?? '' : overviewTime(from), [named, names, overviewTime, from]);
  const endText = useMemo(() => named ? names?.find(tick => tick.time === to)?.text ?? '' : overviewTime(to), [named, names, overviewTime, to]);
  const tickWidth = plotWidth === undefined ? 0 : timelineTickWidth(plotWidth);
  const labels = useMemo(() => tickWidth && to > from
    ? (names ?? timelineTicks([from, to], tickWidth, formatTick)).filter(({ time }) => time > from && time < to)
    : [], [from, to, tickWidth, formatTick, names]);
  const labelLine = useRef<HTMLDivElement>(null);
  const [textWidths] = useState(createTextWidths);
  const [measured, setMeasured] = useState<{ start: number; end: number; labels: readonly (AxisTick & { half: number })[] }>();
  const fontGeneration = useChartFontGeneration({ enabled: plotWidth !== undefined });
  useLayoutEffect(() => {
    const line = labelLine.current;
    if (!line || !tickWidth || to <= from) { setMeasured(undefined); return; }
    const font = elementTextFont(line);
    const measure = textWidths.pass();
    setMeasured({ start: measure(startText, font), end: measure(endText, font),
      labels: labels.map(tick => ({ ...tick, half: measure(tick.text, font) / 2 })) });
  }, [labels, startText, endText, textWidths, tickWidth, from, to, fontGeneration, environment, lang]);
  const ticks = useMemo(() => {
    if (!measured) return [];
    let occupied = measured.start + LABEL_GAP;
    const limit = width - measured.end - LABEL_GAP;
    return measured.labels.filter(({ time, half }) => {
      const center = (time - from) / span * width;
      if (center - half < occupied || center + half > limit) return false;
      occupied = center + half + LABEL_GAP;
      return true;
    });
  }, [measured, width, from, span]);
  const duration = (time: readonly [number, number]) => m('timelineVisibleDuration', { duration: formatDurationMs(time[1] - time[0], lang) });
  const position = useCallback((time: number) => 100 * (Math.max(from, Math.min(time, to)) - from) / span, [from, to, span]);
  useLayoutEffect(() => {
    const on = slider.current;
    if (!on || !enabled) return;
    function wheel(event: WheelEvent) {
      const owner = input();
      if (!owner) return;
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
  }, [domain, width, minimum, input, enabled]);

  function press(event: PointerEvent<HTMLDivElement>) {
    const owner = input();
    if (!enabled || !owner || event.button !== 0 || event.isPrimary === false || !width || to <= from) return;
    const { clientX: x, target, currentTarget: on } = event;
    const element = target instanceof Element ? target : null;
    const edge = element?.closest<HTMLElement>('[data-timeline-edge]')?.dataset.timelineEdge;
    const grip = edge === 'start' || edge === 'end' ? edge : 'window';
    const onFrame = edge || element?.closest('[data-timeline-window]');
    const timeAt = (clientX: number) => {
      const offset = clientX - on.getBoundingClientRect().left;
      if (offset <= 0) return from;
      if (offset >= width) return to;
      return from + offset * (span / width);
    };
    const before = owner.time(), start = timeAt(x);
    const base = onFrame ? before : moveOverviewRange(before, start - (before[0] + before[1]) / 2, 'window', domain);
    const anchor = grip === 'start' ? base[0] : grip === 'end' ? base[1] : Math.min(base[1], Math.max(base[0], start));
    let moved = !onFrame;
    let hold: ReturnType<OverviewInput['take']>;
    const hand = holdPointer(on, event.nativeEvent, move, up => {
      if (up) move(up);
      hold?.finish(!up);
    });
    if (!hand) return;
    hold = owner.take(() => { hand.cancel(); setHeld(null); });
    if (!hold) { hand.cancel(); return; }
    function move(next: globalThis.PointerEvent) {
      if (!moved && Math.abs(next.clientX - x) <= RANGE_BRUSH_DRAG_THRESHOLD) return;
      moved = true;
      hold?.move(moveOverviewRange(base, timeAt(next.clientX) - anchor, grip, domain, minimum));
    }
    setHeld({ time: before, grip });
    setPointerFocus(true);
    slider.current?.focus({ preventScroll: true });
    event.preventDefault();
    if (!onFrame) hold.move(base);
  }
  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (timeMark && event.key === 'Escape') return;
    if (!enabled) { event.stopPropagation(); return; }
    const owner = input();
    if (event.defaultPrevented || !overviewArrow(event.nativeEvent) || !width || !owner) return;
    event.preventDefault();
    let hold: ReturnType<OverviewInput['take']>;
    const hand = holdKey(event.currentTarget, event.nativeEvent, adjust, up => hold?.finish(!up));
    if (!hand) return;
    hold = owner.take(hand.cancel);
    if (!hold) { hand.cancel(); return; }
    function adjust(key: globalThis.KeyboardEvent) {
      const arrow = overviewArrow(key);
      if (!arrow || !owner) return;
      const time = owner.time();
      const delta = Math.max(1, (time[1] - time[0]) * KEY_STEP) * arrow.direction;
      hold?.move(moveOverviewRange(time, delta, arrow.grip, domain, minimum));
      key.preventDefault();
    }
    setPointerFocus(false);
    adjust(event.nativeEvent);
  }

  const left = drawn ? position(drawn.time[0]) * width / 100 : 0;
  const right = drawn ? position(drawn.time[1]) * width / 100 : 0;
  const center = (left + right) / 2, startZoneEnd = Math.min(left + 8, center - 6), endZoneStart = Math.max(right - 8, center + 6);
  const grips = [
    { edge: 'start', from: Math.min(left - 8, center - 16), to: startZoneEnd, pill: Math.min(left, center - 8) },
    { edge: 'end', from: endZoneStart, to: Math.max(right + 8, center + 16), pill: Math.max(right, center + 8) },
  ] as const;
  const spoken = drawn && (held?.time ?? drawn.spoken);
  const spokenFrom = spoken?.[0], spokenTo = spoken?.[1];
  const spokenTimes = useMemo(() => spokenFrom === undefined || spokenTo === undefined
    ? undefined : formatTimes ? formatTimes(spokenFrom, spokenTo) : `${overviewTime(spokenFrom)} – ${overviewTime(spokenTo)}`, [formatTimes, overviewTime, spokenFrom, spokenTo]);
  const domainText = formatTimes ? formatTimes(from, to) : [startText, endText].filter(Boolean).join(' – ');
  return <div ref={setSlider} role={enabled ? 'slider' : 'group'} tabIndex={enabled ? 0 : -1} aria-disabled={!enabled || undefined}
    aria-label={[m('timelineOverview'), domainText].filter(Boolean).join(' · ')} aria-describedby={enabled ? `${hint} ${pictureStatus}` : pictureStatus}
    aria-valuemin={spoken ? from : undefined} aria-valuemax={spoken ? Math.max(from, to - (spoken[1] - spoken[0])) : undefined} aria-valuenow={spoken?.[0]}
    aria-valuetext={spoken && (formatTimes ? spokenTimes || m('timelineVisibleRange') : `${spokenTimes} · ${duration(spoken)}`)}
    data-pointer-focus={pointerFocus || undefined}
    onKeyDown={keyDown} onBlur={() => setPointerFocus(false)}
    className={`group/timeline-overview relative shrink-0 border-t border-border-subtle pb-0.5 ps-(--timeline-gutter) focus:outline-none ${TIMELINE_OVERVIEW_END_INSET}`}
    style={{ '--timeline-gutter': `${gutter}px`, '--timeline-overview-height': `${OVERVIEW_HEIGHT}px` } as CSSProperties}>
    <div id={hint} className="sr-only">{m('timelineOverviewKeys', { ...overviewKeyLabels(lang), strip: m('timelineOverview') })}</div>
    <div className="w-(--timeline-plot-width)" style={{ '--timeline-plot-width': plotWidth === undefined ? undefined : `${plotWidth}px` } as CSSProperties}>
      {/* The gap holds the marks of short missing, failed and loading times, clear of the labels. */}
      <div ref={labelLine} aria-hidden className="relative mb-1.5 flex shrink-0 justify-between gap-2 text-text-secondary">
        <span className="truncate" title={startText}>{startText}</span><span className="truncate" title={endText}>{endText}</span>
        {ticks.map(({ time, text }) => <span key={time} className="absolute left-(--timeline-tick) -translate-x-1/2 whitespace-nowrap"
          style={{ '--timeline-tick': `${position(time)}%` } as CSSProperties}>{text}</span>)}
      </div>
      <div ref={track} data-timeline-track data-grip={enabled ? held?.grip : undefined}
        className={`relative h-(--timeline-overview-height) touch-pan-y select-none bg-surface-sunken ${enabled ? 'cursor-crosshair data-[grip=window]:cursor-grabbing data-[grip=start]:cursor-ew-resize data-[grip=end]:cursor-ew-resize' : ''}`}
        style={enabled ? { '--timeline-window-left': `${left}px`,
          '--timeline-window-width': `${right - left}px`, '--timeline-outside-end': `${width - right}px` } as CSSProperties : undefined}
        onPointerDown={press}>
        {drawn && !formatTimes && <div aria-hidden className="pointer-events-none absolute end-full top-1/2 w-(--timeline-gutter) -translate-y-1/2 px-2 text-text-secondary">{duration(drawn.time)}</div>}
        <TimelineOverviewPicture data={data} rows={rows} paint={paint} width={width} columns={columns} height={OVERVIEW_HEIGHT} environment={environment}
          statusId={pictureStatus} times={times} gapName={gapName} unavailable={unavailable} onUnavailable={onUnavailable} />
        {timeMark && <div ref={markLine} data-timeline-overview-mark aria-hidden className="pointer-events-none invisible absolute inset-y-0 left-0 z-10 bg-chart-selection-outline" />}
        {enabled && <>
          <div aria-hidden className="pointer-events-none absolute inset-0 opacity-(--timeline-outside-opacity)"
            style={{ '--timeline-outside-opacity': OUTSIDE_WINDOW_OPACITY } as CSSProperties}>
            <div className="absolute inset-y-0 left-0 w-(--timeline-window-left) bg-surface-sunken" />
            <div className="absolute inset-y-0 right-0 w-(--timeline-outside-end) bg-surface-sunken" />
          </div>
          <div data-timeline-frame aria-hidden className="pointer-events-none absolute inset-y-0 left-(--timeline-window-left) w-(--timeline-window-width) border-y border-chart-selection-outline outline-0 outline-offset-0 outline-solid outline-focus-ring group-[:focus-visible:not([data-pointer-focus])]/timeline-overview:outline-2">
            <div className="absolute inset-y-0 left-0 w-px -translate-x-1/2 bg-chart-selection-outline" />
            <div className="absolute inset-y-0 left-full w-px -translate-x-1/2 bg-chart-selection-outline" />
          </div>
          <div data-timeline-window className="absolute inset-y-0 left-(--timeline-zone-left) w-(--timeline-zone-width) cursor-grab active:cursor-grabbing"
            style={{ '--timeline-zone-left': `${startZoneEnd}px`, '--timeline-zone-width': `${endZoneStart - startZoneEnd}px` } as CSSProperties} />
          {grips.map(zone => <div key={zone.edge} data-timeline-edge={zone.edge}
            className="absolute inset-y-0 left-(--timeline-zone-left) w-(--timeline-zone-width) cursor-ew-resize"
            style={{ '--timeline-zone-left': `${zone.from}px`, '--timeline-zone-width': `${zone.to - zone.from}px`, '--timeline-pill-left': `${zone.pill - zone.from}px` } as CSSProperties}>
            <div className="pointer-events-none absolute top-1/2 left-(--timeline-pill-left) h-4 w-1 -translate-1/2 rounded-full bg-chart-selection-outline" />
          </div>)}
        </>}
      </div>
    </div>
  </div>;
}
