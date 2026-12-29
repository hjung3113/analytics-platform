import { useCallback, useMemo, useSyncExternalStore, type CSSProperties } from 'react';
import { useI18n, useMessages } from '@ap/kernel';
import { formatDurationMs } from '../canvasChartTable';
import { CHART_MESSAGES } from '../messages';
import type { TimelineData } from '../timelineTypes';
import { exactTime } from './timelineTicks';
import type { EmptyTime } from './timelineTimes';
import type { TimelineView } from './timelineView';

const backgrounds = {
  gap: 'surface-hatched',
  failed: 'border border-dashed border-text-muted bg-surface-sunken',
  loading: 'border border-dotted border-chart-remainder bg-surface-sunken',
} as const;

export const TIMELINE_OVERVIEW_END_INSET = 'pe-2';
const overviewTime = (time: number) => exactTime(time).replace(/:00$/u, '');
// The diagonal hatch repeats roughly every 11px along the time axis.
const STATUS_MIN_WIDTH = '12px';

function Band({ left, width, className, status = false }: { left: number; width: number; className: string; status?: boolean }) {
  return <span className={`absolute left-[var(--timeline-band-left,var(--timeline-start))] w-[var(--timeline-band-width,var(--timeline-span))] ${className}`}
    style={{
      '--timeline-start': `${left}%`,
      '--timeline-span': `${width}%`,
      '--timeline-band-left': status ? `max(0px, min(var(--timeline-start), calc(100% - ${STATUS_MIN_WIDTH})))` : undefined,
      '--timeline-band-width': status ? `min(100%, max(${STATUS_MIN_WIDTH}, var(--timeline-span)))` : undefined,
    } as CSSProperties} />;
}

/** Full-domain coverage remains legible even while the viewport is zoomed into one chunk. */
export function TimelineOverview({ domain, chunks, empty, view, gutter }: Pick<TimelineData, 'domain' | 'chunks'> & {
  empty: readonly EmptyTime[];
  view: TimelineView;
  gutter: number;
}) {
  const { lang } = useI18n();
  const m = useMessages(CHART_MESSAGES);
  const current = useSyncExternalStore(
    useCallback(change => view.subscribe(change, { when: 'frame' }), [view]),
    () => view.get().time,
    () => view.get().time,
  ) ?? domain;
  const [from, to] = domain;
  const length = m('timelineVisibleDuration', { duration: formatDurationMs(current[1] - current[0], lang) });
  const position = useCallback((start: number, end: number) => {
    const fraction = (time: number) => 100 * (Math.max(from, Math.min(time, to)) - from) / Math.max(1, to - from);
    return { left: fraction(start), width: fraction(end) - fraction(start) };
  }, [from, to]);
  const segments = useMemo(() => {
    const covered: { from: number; to: number }[] = [];
    for (const chunk of chunks) {
      if (!chunk.start.length) continue;
      const last = covered.at(-1);
      if (last?.to === chunk.from) last.to = chunk.to;
      else covered.push({ from: chunk.from, to: chunk.to });
    }
    return <>
      {covered.map(part =>
        <Band key={part.from} className="inset-y-1 bg-chart-remainder" {...position(part.from, part.to)} />)}
      {empty.map((part, index) => {
        const band = position(part.from, part.to);
        return band.width > 0 && <Band key={index} status className={`inset-y-1 ${backgrounds[part.kind]}`} {...band} />;
      })}
    </>;
  }, [chunks, empty, position]);

  return <div role="img" aria-label={`${m('timelineOverview')} · ${overviewTime(from)} – ${overviewTime(to)} · ${overviewTime(current[0])} – ${overviewTime(current[1])} · ${length}`}
    className={`relative shrink-0 border-t border-border-subtle py-1 ps-(--timeline-gutter) ${TIMELINE_OVERVIEW_END_INSET}`}
    style={{ '--timeline-gutter': `${gutter}px` } as CSSProperties}>
    <div aria-hidden className="absolute bottom-1 start-2 flex h-5 items-center text-text-secondary">{length}</div>
    <div aria-hidden className="flex justify-between text-text-secondary"><span>{overviewTime(from)}</span><span>{overviewTime(to)}</span></div>
    <div aria-hidden className="relative h-5 bg-surface-sunken">
      {segments}
      <Band className="inset-y-0 min-w-px rounded border-2 border-chart-selection-outline" {...position(...current)} />
    </div>
  </div>;
}
