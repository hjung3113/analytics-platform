import { memo, useLayoutEffect, useRef } from 'react';
import { readColorToken, useThemeRevision } from '@ap/ui/theme';
import type { TimelineData, TimelinePaint, TimelineRows } from '../timelineTypes';
import { OverviewPixels, type OverviewChunk } from './timelineOverviewPixels';

const SLICE_MS = 4;
const BAR_BATCH = 128;
const PAINT_BATCH = 16;

type Work = {
  pixels: OverviewPixels;
  revision: string;
  rows: TimelineRows['rows'];
  palette: TimelinePaint['palette'];
  theme: ReturnType<typeof useThemeRevision>;
  chunks: Map<TimelineData['chunks'][number], OverviewChunk & { next: number }>;
  dirty: [number, number][];
};

export const TimelineOverviewPicture = memo(function TimelineOverviewPicture({ data, rows, paint, width, height }: {
  data: TimelineData;
  rows: TimelineRows;
  paint: TimelinePaint;
  width: number;
  height: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const kept = useRef<Work>(null);
  const theme = useThemeRevision();
  useLayoutEffect(() => {
    const element = canvas.current;
    const [from, to] = data.domain;
    if (!element) return;
    if (width <= 0 || to <= from) {
      element.width = 0;
      kept.current = null;
      return;
    }
    const context = element.getContext('2d');
    if (!context) return;
    const incoming = new Map(data.chunks.map(chunk => [chunk, {
      chunk, placement: rows.placements.get(chunk.key), colors: paint.colorOf.get(chunk.key), next: 0,
    }]));
    let work = kept.current;
    const reuse = work && work.revision === data.revision && work.rows === rows.rows && work.palette === paint.palette
      && work.theme === theme && work.pixels.width === width && work.pixels.domain[0] === from && work.pixels.domain[1] === to
      && element.height === height && [...work.chunks].every(([chunk, previous]) => {
        const next = incoming.get(chunk);
        return next && (!previous.next || (next.placement === previous.placement && next.colors === previous.colors));
      });
    if (!work || !reuse) {
      element.width = width;
      element.height = height;
      work = {
        pixels: new OverviewPixels(width, rows.rows.length, Math.max(1, paint.palette.length), [from, to]),
        revision: data.revision, rows: rows.rows, palette: paint.palette, theme, chunks: new Map(), dirty: [],
      };
      kept.current = work;
    }
    const { pixels, dirty, chunks } = work;
    const pending = [...incoming.values()].flatMap(part => {
      const previous = chunks.get(part.chunk);
      const saved = previous?.next ? previous : part;
      chunks.set(part.chunk, saved);
      return saved.next < (saved.placement?.row.length ?? 0) ? [saved] : [];
    });
    if (!pending.length && !dirty.length) return;

    const colors = paint.palette.map(({ colorToken }) => readColorToken(colorToken, element));
    const fallback = readColorToken('chart-remainder', element);
    const pitch = height / Math.max(1, rows.rows.length);
    const laneHeight = pitch - Math.min(1, pitch / 4);
    let at = 0;
    let frame = requestAnimationFrame(function draw() {
      const deadline = performance.now() + SLICE_MS;
      do {
        const part = pending[at];
        if (part) {
          const length = part.placement?.row.length ?? 0;
          const next = Math.min(length, part.next + BAR_BATCH);
          pixels.add(part, part.next, next);
          part.next = next;
          if (next === length) {
            const left = Math.max(0, Math.floor(pixels.columnAt(part.chunk.from)));
            const right = Math.min(width, Math.ceil(pixels.columnAt(part.chunk.to)));
            if (left < right) dirty.push([left, right]);
            at++;
          }
        } else {
          const part = dirty[0];
          if (!part) return;
          const [left, right] = part;
          const next = Math.min(right, left + PAINT_BATCH);
          context.clearRect(left, 0, next - left, height);
          pixels.paint(left, next, (lane, x, color, opacity) => {
            context.fillStyle = colors[color] ?? fallback;
            context.globalAlpha = opacity;
            context.fillRect(x, lane * pitch, 1, laneHeight);
          });
          context.globalAlpha = 1;
          if (next === right) dirty.shift(); else part[0] = next;
        }
      } while (performance.now() < deadline);
      frame = requestAnimationFrame(draw);
    });
    return () => cancelAnimationFrame(frame);
  }, [data, rows, paint, width, height, theme]);
  return <canvas ref={canvas} aria-hidden className="pointer-events-none absolute inset-0 size-full" />;
});
