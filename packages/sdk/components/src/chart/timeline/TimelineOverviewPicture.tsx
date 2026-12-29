import { memo, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useI18n, useMessages } from '@ap/kernel';
import { CHART_MESSAGES } from '../messages';
import type { TimelineData, TimelinePaint, TimelineRows } from '../timelineTypes';
import { timelineAvailability } from './timelineLayout';
import { OverviewPixels, type OverviewChunk } from './timelineOverviewPixels';
import type { OverviewEnvironment } from './timelineRenderer';
import { emptyTimes } from './timelineTimes';

const SLICE_MS = 4;
const BAR_BATCH = 128;
const PAINT_BATCH = 16;
const MARK_WIDTH = 12;

type Part = OverviewChunk & { next: number };
type Work = {
  pixels: OverviewPixels;
  revision: string;
  rows: TimelineRows['rows'];
  environment: OverviewEnvironment;
  chunks: Map<TimelineData['chunks'][number], Part>;
  ready: Map<TimelineData['chunks'][number], NonNullable<Part['placement']>>;
  published: TimelineRows['placements'];
  dirty: Uint8Array;
  dirtyFrom: number;
  dirtyTo: number;
};

const emptyPlacements: TimelineRows['placements'] = new Map();
type Presentation = { placements: TimelineRows['placements']; phase: 'ready' | 'rebuilding' | 'unavailable' };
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

export const TimelineOverviewPicture = memo(function TimelineOverviewPicture({ data, rows, paint, width, height, environment, statusId }: {
  data: TimelineData;
  rows: TimelineRows;
  paint: TimelinePaint;
  width: number;
  height: number;
  environment?: OverviewEnvironment;
  statusId: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const kept = useRef<Work>(null);
  const [presentation, publish] = useState<Presentation>({ placements: emptyPlacements, phase: 'ready' });
  const { t } = useI18n();
  const m = useMessages(CHART_MESSAGES);
  useLayoutEffect(() => {
    const element = canvas.current;
    const [from, to] = data.domain;
    if (!element || environment?.palette !== paint.palette || width <= 0 || to <= from) return;
    const context = element.getContext('2d');
    if (!context) {
      kept.current = null;
      publish({ placements: emptyPlacements, phase: 'unavailable' });
      return;
    }

    const { ratio, colors, fallback } = environment;
    const backingWidth = Math.round(width * ratio), backingHeight = Math.round(height * ratio);
    const incoming = new Map(data.chunks.map(chunk => [chunk, {
      chunk, placement: rows.placements.get(chunk.key), colors: paint.colorOf.get(chunk.key), next: 0,
    }]));
    const previousWork = kept.current;
    let work = previousWork;
    const reuse = work && work.revision === data.revision && work.rows === rows.rows
      && work.pixels.colorCount === Math.max(1, paint.palette.length)
      && work.pixels.width === backingWidth && work.pixels.domain[0] === from && work.pixels.domain[1] === to
      && [...work.chunks].every(([chunk, previous]) => {
        const next = incoming.get(chunk);
        return next && (!(previous.next || previousWork?.published.has(chunk.key) || previousWork?.ready.has(chunk))
          || (next.placement === previous.placement && next.colors === previous.colors));
      });
    if (!work || !reuse) {
      work = {
        pixels: new OverviewPixels(backingWidth, rows.rows.length, Math.max(1, paint.palette.length), [from, to]),
        revision: data.revision, rows: rows.rows, environment, chunks: new Map(), ready: new Map(),
        published: emptyPlacements, dirty: new Uint8Array(backingWidth), dirtyFrom: backingWidth, dirtyTo: 0,
      };
      kept.current = work;
    }

    const recolor = colors.some((color, index) => color !== work.environment.colors[index]) || fallback !== work.environment.fallback;
    if (!reuse || recolor || element.width !== backingWidth || element.height !== backingHeight) {
      element.width = backingWidth;
      element.height = backingHeight;
      for (const chunk of work.chunks.keys()) {
        const placement = work.published.get(chunk.key);
        if (placement) work.ready.set(chunk, placement);
      }
      work.published = emptyPlacements;
      const hasPicture = [...incoming.values()].some(part => part.placement);
      publish(previous => ({
        placements: emptyPlacements,
        phase: hasPicture && (previous.placements.size || previous.phase === 'rebuilding') ? 'rebuilding' : 'ready',
      }));
      if (reuse) dirty(work, 0, backingWidth);
    }
    work.environment = environment;

    const picture = work;
    const { pixels, chunks, ready } = picture;
    const pending: Part[] = [];
    for (const part of incoming.values()) {
      const previous = chunks.get(part.chunk);
      const saved = previous?.placement === part.placement && previous?.colors === part.colors ? previous ?? part : part;
      chunks.set(part.chunk, saved);
      if (saved.placement && !picture.published.has(saved.chunk.key) && !ready.has(saved.chunk)) pending.push(saved);
    }
    if (!pending.length && !ready.size && picture.dirtyFrom >= picture.dirtyTo) return;

    const pitch = backingHeight / Math.max(1, rows.rows.length);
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
          // Compressed lanes can round to the same row. The last painted lane still owns that pixel.
          if (pitch < 1) context.clearRect(x, y, 1, height);
          context.globalAlpha = strength;
          context.fillStyle = colors[color] ?? fallback;
          context.fillRect(x, y, 1, height);
        });
        if (performance.now() >= deadline) break;
      }
      let painted: Map<string, NonNullable<Part['placement']>> | undefined;
      for (const [chunk, placement] of ready) {
        const [, right] = pixels.columns(chunk.from, chunk.to);
        if (right <= picture.dirtyFrom) {
          painted ??= new Map(picture.published);
          painted.set(chunk.key, placement);
          ready.delete(chunk);
        }
      }
      if (painted) {
        const placements = painted;
        picture.published = placements;
        const rebuilding = ready.size > 0;
        publish(previous => ({
          placements, phase: rebuilding && previous.phase === 'rebuilding' ? 'rebuilding' : 'ready',
        }));
      }
      if (at < pending.length || picture.dirtyFrom < picture.dirtyTo) frame = requestAnimationFrame(draw);
    });
    return () => cancelAnimationFrame(frame);
  }, [data, rows, paint, width, height, environment]);

  const parts = useMemo(() => {
    const [from, to] = data.domain;
    const position = (time: number) => 100 * (Math.max(from, Math.min(time, to)) - from) / (to - from || 1);
    const lanes = new Map(rows.rows.map(({ id }, index) => [id, index]));
    const pitch = 100 / Math.max(1, rows.rows.length);
    return emptyTimes(timelineAvailability(data, presentation.placements), data.gaps).flatMap(part => {
      const left = position(part.from), span = position(part.to) - left;
      if (span <= 0) return [];
      const bands = part.rowIds?.flatMap(id => {
        const row = lanes.get(id);
        return row === undefined ? [] : [{ top: row * pitch, high: pitch }];
      });
      return [{
        ...part, left, span,
        bands: bands?.length ? bands : [{ top: 0, high: bands ? 100 / 12 : 100 }],
      }];
    });
  }, [data, rows.rows, presentation.placements]);
  return <>
    <canvas ref={canvas} aria-hidden className="pointer-events-none absolute inset-0 size-full" />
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
    <span id={statusId} aria-live="polite" className="pointer-events-none absolute inset-0 grid place-items-center text-text-secondary">
      {presentation.phase !== 'ready' && <span className="bg-surface-sunken px-2">
        {presentation.phase === 'unavailable' ? t('chartUnavailable') : m('timelineOverviewRebuilding')}
      </span>}
    </span>
  </>;
});
