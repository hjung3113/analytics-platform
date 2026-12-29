import { memo, useLayoutEffect, useMemo, useRef, type CSSProperties } from 'react';
import { useI18n, useMessages } from '@ap/kernel';
import type { ThemeColorToken } from '@ap/ui/theme';
import { CHART_MESSAGES } from '../messages';
import type { TimelineData, TimelinePaint, TimelineRows } from '../timelineTypes';
import { countOverview, overviewDeviceRow, paintOverview } from './timelineOverviewPixels';
import type { OverviewEnvironment } from './timelineRenderer';
import type { EmptyTime } from './timelineTimes';

const MARK_WIDTH = 12;

const backgrounds = {
  gap: 'surface-hatched [--surface-sunken:var(--chart-no-data)] [--border-subtle:var(--chart-no-data-pattern)]',
  failed: 'border-dashed bg-surface-sunken before:absolute before:inset-0 before:border before:border-dashed before:border-text-muted',
  loading: 'border-dotted bg-surface-sunken before:absolute before:inset-0 before:border before:border-dotted before:border-chart-remainder',
} as const;
// Short markers have separate tracks above the image. Only the exact intervals fill the lanes.
const marker = {
  loading: 'bottom-full bg-chart-remainder',
  failed: 'bottom-[calc(100%+2px)] bg-text-muted',
  gap: 'bottom-[calc(100%+4px)] bg-text-secondary',
} as const;

export const TimelineOverviewPicture = memo(function TimelineOverviewPicture({ data, rows, paint, width, height, environment, statusId, times, unavailable, onUnavailable }: {
  data: TimelineData;
  rows: TimelineRows;
  paint: TimelinePaint;
  width: number;
  height: number;
  environment: OverviewEnvironment;
  statusId: string;
  times: readonly EmptyTime[];
  unavailable: boolean;
  onUnavailable: (unavailable: boolean) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const counts = useRef<ReturnType<typeof countOverview>>(undefined);
  const scratch = useRef<ImageData>(undefined);
  const { t } = useI18n();
  const m = useMessages(CHART_MESSAGES);
  const { ratio } = environment;
  const backingWidth = Math.round(width * ratio), backingHeight = Math.round(height * ratio);
  const count = Math.min(backingHeight, rows.rows.length);
  const [from, to] = data.domain;
  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const context = element.getContext('2d');
    onUnavailable(!context);
    if (!context || backingHeight <= 0 || to <= from) {
      if (counts.current) element.width = 0;
      counts.current = undefined;
      scratch.current = undefined;
      return;
    }
    counts.current = countOverview(data, rows, paint, { height: backingHeight, ratio }, counts.current);
    if (element.width !== backingWidth) element.width = backingWidth;
    if (element.height !== backingHeight) element.height = backingHeight;
    if (backingWidth === 0) return;
    const { pixelColor } = environment;
    const fallback = pixelColor('chart-remainder');
    const colors = new Map<ThemeColorToken, number>([['chart-remainder', fallback]]);
    scratch.current = paintOverview(context, counts.current, backingWidth,
      paint.palette.map(({ colorToken }) => {
        const previous = colors.get(colorToken);
        if (previous !== undefined) return previous;
        const color = pixelColor(colorToken);
        colors.set(colorToken, color);
        return color;
      }), fallback, scratch.current);
  }, [data, rows, paint, backingWidth, backingHeight, from, to, ratio, environment, onUnavailable]);

  const parts = useMemo(() => {
    if (unavailable) return [];
    const position = (time: number) => 100 * (Math.max(from, Math.min(time, to)) - from) / (to - from || 1);
    const lanes = new Map(rows.rows.map(({ id }, index) => [id, overviewDeviceRow(index, count, rows.rows.length)]));
    const pitch = 100 / Math.max(1, count);
    return times.flatMap(part => {
      const left = position(part.from), span = position(part.to) - left;
      if (span <= 0) return [];
      const deviceRows = new Set(part.rowIds?.map(id => lanes.get(id)));
      const bands = part.rowIds ? [...deviceRows].flatMap(row => row === undefined ? [] : [{ top: row * pitch, high: pitch }]) : undefined;
      return [{
        ...part, left, span,
        bands: bands?.length ? bands : [{ top: 0, high: bands ? 100 / 12 : 100 }],
      }];
    });
  }, [times, rows.rows, count, from, to, unavailable]);
  return <>
    {parts.map(({ kind, left, span, bands }, index) => {
      const style = { '--timeline-start': `${left}%`, '--timeline-span': `${span}%`, '--timeline-mark-width': `${MARK_WIDTH}px` } as CSSProperties;
      return <div key={index} aria-hidden className="pointer-events-none absolute inset-0" style={style}>
        {bands.map(({ top, high }) => <span key={top} data-timeline-status={kind}
          className={`absolute left-(--timeline-start) top-(--timeline-status-top) h-(--timeline-status-height) w-(--timeline-span) overflow-hidden ${backgrounds[kind]}`}
          style={{ ...style, '--timeline-status-top': `${top}%`, '--timeline-status-height': `${high}%` } as CSSProperties} />)}
        {span * width / 100 < MARK_WIDTH && <span data-timeline-status-mark={kind}
          className={`absolute left-(--timeline-mark-left) h-0.5 w-(--timeline-mark-width) ${marker[kind]}`}
          style={{ '--timeline-mark-left': 'clamp(0px, calc(var(--timeline-start) + (var(--timeline-span) - var(--timeline-mark-width)) / 2), calc(100% - var(--timeline-mark-width)))' } as CSSProperties} />}
      </div>;
    })}
    <canvas ref={canvas} aria-hidden className="pointer-events-none absolute inset-0 size-full" />
    {unavailable
      ? <span id={statusId} className="pointer-events-none absolute inset-0 grid place-items-center text-text-secondary">
        <span className="bg-surface-sunken px-2">{t('chartUnavailable')}</span>
      </span>
      : <span id={statusId} className="sr-only">{(['gap', 'failed', 'loading'] as const)
        .filter(kind => times.some(time => time.kind === kind))
        .map(kind => kind === 'gap' ? m('chartNoData') : kind === 'failed' ? m('timelineFailed') : m('timelineOverviewLoading')).join(' · ')}
      </span>}
  </>;
});
