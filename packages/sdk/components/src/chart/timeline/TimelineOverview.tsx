import { useCallback, useMemo, useSyncExternalStore, type CSSProperties } from 'react';
import type { TimelineData } from '../timelineTypes';
import { exactTime, exactTimes } from './timelineTicks';
import type { EmptyTime } from './timelineTimes';
import type { TimelineView } from './timelineView';

const backgrounds = {
  gap: 'surface-hatched',
  failed: 'border border-dashed border-text-muted bg-surface-sunken',
  loading: 'border border-dotted border-chart-remainder bg-surface-sunken',
} as const;

function Band({ left, width, className }: { left: number; width: number; className: string }) {
  return <span className={`absolute left-(--timeline-start) w-(--timeline-span) ${className}`}
    style={{ '--timeline-start': `${left}%`, '--timeline-span': `${width}%` } as CSSProperties} />;
}

/** Full-domain coverage remains legible even while the viewport is zoomed into one chunk. */
export function TimelineOverview({ domain, chunks, empty, view, label, gutter }: Pick<TimelineData, 'domain' | 'chunks'> & {
  empty: readonly EmptyTime[];
  view: TimelineView;
  label: string;
  gutter: number;
}) {
  const current = useSyncExternalStore(
    useCallback(change => view.subscribe(change, { when: 'frame' }), [view]),
    () => view.get().time,
    () => view.get().time,
  ) ?? domain;
  const [from, to] = domain;
  const position = useCallback((start: number, end: number) => {
    const fraction = (time: number) => 100 * (Math.max(from, Math.min(time, to)) - from) / Math.max(1, to - from);
    return { left: fraction(start), width: fraction(end) - fraction(start) };
  }, [from, to]);
  const segments = useMemo(() => <>
    {chunks.filter(chunk => chunk.start.length > 0).map(chunk =>
      <Band key={chunk.key} className="inset-y-1 bg-chart-remainder" {...position(chunk.from, chunk.to)} />)}
    {empty.map((part, index) =>
      <Band key={index} className={`inset-y-1 ${backgrounds[part.kind]}`} {...position(part.from, part.to)} />)}
  </>, [chunks, empty, position]);

  return <div role="img" aria-label={`${label} · ${exactTimes(from, to)} · ${exactTimes(...current)}`} className="shrink-0 border-t border-border-subtle py-1 pe-2 ps-(--timeline-gutter)"
    style={{ '--timeline-gutter': `${gutter}px` } as CSSProperties}>
    <div aria-hidden className="flex justify-between text-text-secondary"><span>{exactTime(from)}</span><span>{exactTime(to)}</span></div>
    <div aria-hidden className="relative h-5 bg-surface-sunken">
      {segments}
      <Band className="inset-y-0 min-w-px rounded border-2 border-chart-selection-outline" {...position(...current)} />
    </div>
  </div>;
}
