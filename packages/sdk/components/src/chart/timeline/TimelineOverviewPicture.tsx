import { memo, useLayoutEffect, useMemo, useRef, type CSSProperties } from 'react';
import { useI18n, useMessages } from '@ap/kernel';
import { CHART_MESSAGES } from '../messages';
import type { TimelineData, TimelinePaint, TimelineRows } from '../timelineTypes';
import { timelineAvailability } from './timelineLayout';
import { OverviewPixels, overviewDeviceRow, type OverviewChunk } from './timelineOverviewPixels';
import type { OverviewEnvironment } from './timelineRenderer';
import { emptyTimes, type EmptyTime } from './timelineTimes';

const SLICE_MS = 4;
const BAR_BATCH = 128;
const PAINT_BATCH = 16;
const MARK_WIDTH = 12;

type Part = OverviewChunk & { next: number };
type Work = {
  pixels: OverviewPixels;
  revision: string;
  rows: TimelineRows['rows'];
  width: number;
  ratio: number;
  colors: readonly string[];
  fallback: string;
  chunks: Map<TimelineData['chunks'][number], Part>;
  ready: Map<TimelineData['chunks'][number], NonNullable<Part['placement']>>;
  published: Map<TimelineData['chunks'][number], NonNullable<Part['placement']>>;
  dirty: Uint8Array;
  dirtyFrom: number;
  dirtyTo: number;
};

export type OverviewPresentation = {
  rows: { lanes: TimelineRows['rows']; count: number; domain: TimelineData['domain'] };
  times: readonly EmptyTime[];
  unavailable: boolean;
};
export const EMPTY_OVERVIEW_PRESENTATION: OverviewPresentation = {
  rows: { lanes: [], count: 0, domain: [0, 0] }, times: [], unavailable: false,
};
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

function dirty(work: Work, from: number, to: number) {
  if (from >= to) return;
  work.dirty.fill(1, from, to);
  work.dirtyFrom = Math.min(work.dirtyFrom, from);
  work.dirtyTo = Math.max(work.dirtyTo, to);
}

export const TimelineOverviewPicture = memo(function TimelineOverviewPicture({ data, rows, paint, width, height, environment, statusId, presentation, publish }: {
  data: TimelineData;
  rows: TimelineRows;
  paint: TimelinePaint;
  width: number;
  height: number;
  environment?: OverviewEnvironment;
  statusId: string;
  presentation: OverviewPresentation;
  publish: (presentation: OverviewPresentation) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const kept = useRef<Work>(null);
  const { t } = useI18n();
  const m = useMessages(CHART_MESSAGES);
  useLayoutEffect(() => {
    const element = canvas.current;
    const [from, to] = data.domain;
    const elementContext = element?.getContext('2d');
    const ratio = environment?.ratio ?? 1;
    const backingWidth = Math.round(width * ratio), backingHeight = Math.round(height * ratio);
    const rowCount = Math.min(backingHeight, rows.rows.length);
    function describe(work?: Work, unavailable = false) {
      publish({
        rows: { lanes: rows.rows, count: work?.pixels.rowCount ?? rowCount, domain: data.domain },
        times: unavailable ? [] : emptyTimes(timelineAvailability(data, chunk => work?.published.has(chunk) ?? false), data.gaps),
        unavailable,
      });
    }
    if (!element || !elementContext || !environment || backingWidth <= 0 || to <= from) {
      if (element && kept.current) element.width = 0;
      kept.current = null;
      describe(undefined, !elementContext);
      return;
    }

    const colors = paint.palette.map(({ colorToken }) => environment.color(colorToken)), fallback = environment.color('chart-remainder');
    const incoming = new Map(data.chunks.map(chunk => [chunk, {
      chunk, placement: rows.placements.get(chunk.key), colors: paint.colorOf.get(chunk.key), next: 0,
    }]));
    let work = kept.current;
    const sameInputs = work && work.revision === data.revision && work.rows === rows.rows
      && work.pixels.domain[0] === from && work.pixels.domain[1] === to;
    const unchanged = (part: Part) => {
      const next = incoming.get(part.chunk);
      return next && next.placement === part.placement && next.colors === part.colors;
    };
    const sameSize = element.width === backingWidth && element.height === backingHeight;
    const samePalette = work && colors.length === work.colors.length
      && colors.every((color, index) => color === work?.colors[index]) && fallback === work.fallback;
    const keepOnResize = work && work.width !== width && !sameSize && sameInputs && samePalette && work.published.size > 0
      && [...work.chunks.values()].every(part => !work?.published.has(part.chunk) || unchanged(part));
    const buffer = keepOnResize ? element.ownerDocument.createElement('canvas') : element;
    const context = buffer === element ? elementContext : buffer.getContext('2d') ?? elementContext;
    const buffered = context !== elementContext;
    const reuse = work && sameSize && work.ratio === ratio && sameInputs && work.pixels.rowCount === rowCount
      && work.pixels.colorCount === Math.max(1, colors.length)
      && [...work.chunks.values()].every(part => unchanged(part) ||
        (!part.next && !work?.published.has(part.chunk) && !work?.ready.has(part.chunk)));
    const previous = buffered ? work : undefined;
    if (!work || !reuse) {
      work = {
        pixels: new OverviewPixels(backingWidth, rows.rows.length, Math.max(1, colors.length), [from, to], backingHeight),
        revision: data.revision, rows: rows.rows, width, ratio, colors, fallback, chunks: new Map(), ready: new Map(),
        published: new Map(), dirty: new Uint8Array(backingWidth), dirtyFrom: backingWidth, dirtyTo: 0,
      };
      if (!buffered) kept.current = work;
    }

    if (!reuse || !samePalette) {
      const target = buffered ? buffer : element;
      target.width = backingWidth;
      target.height = backingHeight;
      for (const [chunk, placement] of work.published) work.ready.set(chunk, placement);
      work.published.clear();
      if (reuse) dirty(work, 0, backingWidth);
    }
    work.colors = colors;
    work.fallback = fallback;
    work.width = width;

    const picture = work;
    const { pixels, chunks, ready } = picture;
    const pending: Part[] = [];
    for (const part of incoming.values()) {
      const prior = chunks.get(part.chunk);
      const saved = prior?.placement === part.placement && prior?.colors === part.colors ? prior ?? part : part;
      chunks.set(part.chunk, saved);
      if (saved.placement && !picture.published.has(saved.chunk) && !ready.has(saved.chunk)) pending.push(saved);
    }
    describe(previous ?? picture);
    if (!pending.length && !ready.size && picture.dirtyFrom >= picture.dirtyTo) return;

    const pitch = backingHeight / Math.max(1, rowCount);
    const laneHeight = pitch - Math.min(ratio, pitch / 4);
    let at = 0;
    let frame = requestAnimationFrame(function draw() {
      const deadline = performance.now() + SLICE_MS;
      // All chunks in this delivery contribute before painting their shared columns.
      while (at < pending.length) {
        const part = pending[at];
        if (!part?.placement) break;
        const length = part.placement.row.length;
        const next = Math.min(length, part.next + BAR_BATCH);
        pixels.add(part, part.next, next);
        part.next = next;
        if (next === length) {
          dirty(picture, ...pixels.columns(part.chunk.from, part.chunk.to));
          ready.set(part.chunk, part.placement);
          at++;
        }
        if (performance.now() >= deadline) {
          frame = requestAnimationFrame(draw);
          return;
        }
      }

      while (picture.dirtyFrom < picture.dirtyTo) {
        const left = picture.dirty.indexOf(1, picture.dirtyFrom);
        const stop = Math.min(left + PAINT_BATCH, picture.dirtyTo);
        const gap = picture.dirty.indexOf(0, left);
        const right = gap < 0 ? stop : Math.min(stop, gap);
        picture.dirty.fill(0, left, right);
        picture.dirtyFrom = picture.dirty.indexOf(1, right);
        if (picture.dirtyFrom < 0) { picture.dirtyFrom = backingWidth; picture.dirtyTo = 0; }
        // The transparent canvas composites each pixel over the track's themed ground.
        context.clearRect(left, 0, right - left, backingHeight);
        pixels.paint(left, right, (lane, x, color, strength) => {
          const y = Math.round(lane * pitch);
          const height = Math.max(1, Math.round(lane * pitch + laneHeight) - y);
          context.globalAlpha = strength;
          context.fillStyle = colors[color] ?? fallback;
          context.fillRect(x, y, 1, height);
        });
        if (performance.now() >= deadline) break;
      }
      let painted = false;
      for (const [chunk, placement] of ready) {
        const [, right] = pixels.columns(chunk.from, chunk.to);
        if (right <= picture.dirtyFrom) {
          painted = true;
          picture.published.set(chunk, placement);
          ready.delete(chunk);
        }
      }
      const more = at < pending.length || picture.dirtyFrom < picture.dirtyTo;
      if (buffered && !more) {
        element.width = backingWidth;
        element.height = backingHeight;
        elementContext.drawImage(buffer, 0, 0);
        kept.current = picture;
        describe(picture);
      } else if (!buffered && painted) {
        describe(picture);
      }
      if (more) frame = requestAnimationFrame(draw);
    });
    return () => cancelAnimationFrame(frame);
  }, [data, rows, paint, width, height, environment, publish]);

  const parts = useMemo(() => {
    const { lanes: presentLanes, count, domain: [from, to] } = presentation.rows;
    const position = (time: number) => 100 * (Math.max(from, Math.min(time, to)) - from) / (to - from || 1);
    const lanes = new Map(presentLanes.map(({ id }, index) => [id, overviewDeviceRow(index, count, presentLanes.length)]));
    const pitch = 100 / Math.max(1, count);
    return presentation.times.flatMap(part => {
      const left = position(part.from), span = position(part.to) - left;
      if (span <= 0) return [];
      const deviceRows = new Set(part.rowIds?.map(id => lanes.get(id)));
      const bands = part.rowIds ? [...deviceRows].flatMap(row => row === undefined ? [] : [{ top: row * pitch, high: pitch }]) : undefined;
      return [{
        ...part, left, span,
        bands: bands?.length ? bands : [{ top: 0, high: bands ? 100 / 12 : 100 }],
      }];
    });
  }, [presentation]);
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
    {presentation.unavailable
      ? <span id={statusId} className="pointer-events-none absolute inset-0 grid place-items-center text-text-secondary">
        <span className="bg-surface-sunken px-2">{t('chartUnavailable')}</span>
      </span>
      : <span id={statusId} className="sr-only">{(['gap', 'failed', 'loading'] as const)
        .filter(kind => presentation.times.some(time => time.kind === kind))
        .map(kind => kind === 'gap' ? m('chartNoData') : kind === 'failed' ? m('timelineFailed') : m('timelineOverviewLoading')).join(' · ')}
      </span>}
  </>;
});
