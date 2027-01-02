import { memo, useLayoutEffect, useMemo, useRef, type CSSProperties } from 'react';
import { useI18n, useMessages } from '@ap/kernel';
import { itemAt } from '../../itemAt';
import { reportChartUnavailable } from '../ChartUnavailable';
import { CHART_MESSAGES } from '../messages';
import type { TimelineData, TimelinePaint, TimelineRows } from '../timelineTypes';
import { countOverview, overviewDeviceRow, paintOverview, type OverviewInk, type OverviewScratch } from './timelineOverviewPixels';
import { timelineOverviewAlphaFloors } from './timelinePalette';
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

export const TimelineOverviewPicture = memo(function TimelineOverviewPicture({ data, rows, paint, width, columns, height, environment, statusId, times, gapName, unavailable, onUnavailable }: {
  data: TimelineData;
  rows: TimelineRows;
  paint: TimelinePaint;
  width: number;
  columns?: number;
  height: number;
  environment: OverviewEnvironment;
  statusId: string;
  times: readonly EmptyTime[];
  gapName?: string;
  unavailable: boolean;
  onUnavailable: (unavailable: boolean) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const scratch = useRef<OverviewScratch>(undefined);
  const { t } = useI18n();
  const m = useMessages(CHART_MESSAGES);
  const { ratio } = environment;
  const backingWidth = columns ?? Math.round(width * ratio), backingHeight = Math.round(height * ratio);
  const count = Math.min(backingHeight, rows.rows.length);
  const [from, to] = data.domain;
  const basis = useMemo(() => ({ data, rows, paint, size: { height: backingHeight, ratio } }), [data, rows, paint, backingHeight, ratio]);
  const counts = useRef<{ basis: typeof basis; value: ReturnType<typeof countOverview> }>(undefined);
  const palette = useRef<OverviewInk & { tokens: TimelinePaint['palette']; environment: OverviewEnvironment }>(undefined);
  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const context = element.getContext('2d');
    if (!context || backingHeight <= 0 || to <= from) {
      onUnavailable(!context);
      if (counts.current) element.width = 0;
      counts.current = undefined;
      scratch.current = undefined;
      return;
    }
    if (counts.current?.basis !== basis) {
      counts.current = { basis, value: countOverview(basis.data, basis.rows, basis.paint, basis.size, counts.current?.value) };
    }
    if (element.width !== backingWidth) element.width = backingWidth;
    if (element.height !== backingHeight) element.height = backingHeight;
    if (backingWidth === 0) { onUnavailable(false); return; }
    const tokens = basis.paint.palette;
    if (palette.current?.tokens !== tokens || palette.current.environment !== environment) {
      try {
        const { pixelColor } = environment;
        const resolved = new Map<string, number>();
        const pixel = ({ colorToken, colorVariable, colorHex }: Omit<(typeof tokens)[number], 'label' | 'emphasis'>, soft = false) => {
          const key = `${colorHex}:${colorVariable}:${colorToken}:${soft}`;
          const color = resolved.get(key) ?? (colorHex ? pixelColor(colorToken, soft, colorVariable, colorHex)
            : colorVariable ? pixelColor(colorToken, soft, colorVariable)
            : soft ? pixelColor(colorToken, true) : pixelColor(colorToken));
          resolved.set(key, color);
          return color;
        };
        const solid = tokens.map(entry => pixel(entry));
        palette.current = {
          tokens, environment, fallback: pixel({ colorToken: 'chart-remainder' }), alphaFloors: timelineOverviewAlphaFloors(tokens, solid),
          colors: tokens.map((entry, i) => entry.soft ? pixel(entry, true) : itemAt(solid, i)),
        };
      } catch (cause) {
        reportChartUnavailable(cause);
        element.width = 0;
        onUnavailable(true);
        return;
      }
    }
    scratch.current = paintOverview(context, counts.current.value, backingWidth, palette.current, scratch.current);
    onUnavailable(false);
  }, [basis, backingWidth, backingHeight, from, to, environment, onUnavailable]);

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
        .map(kind => kind === 'gap' ? gapName ?? m('chartNoData') : kind === 'failed' ? m('timelineFailed') : m('timelineOverviewLoading')).join(' · ')}
      </span>}
  </>;
});
