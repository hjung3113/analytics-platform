import { itemAt } from '../itemAt';
import { fillTimelineRect, strokeTimelineRect } from './chartMarks';
import { isThemeColorToken, type ThemeColorToken } from '@ap/ui/theme';
import { laneDiagnostic, utcTick } from './laneTimelineGeometry';
import { inPlot, timelineX, type TimelineFrame } from './timeline/timelineHost';
import type { TimelineOverlay } from './laneTimelineTypes';

/** The JS Date limit, as for segments. */
const MAX_TIME = 8.64e15;
const DEFAULT_DASH = [4, 3];
// eslint-disable-next-line shadcn/no-raw-colors -- canvas reads a theme token by name (resolved by the renderer), not a class string
const MARK_TOKEN: ThemeColorToken = 'text-primary';
/** An overlay after validation: tokens and dashes are known good. */
export type ValidOverlay = TimelineOverlay;

/** Drops overlays the layer cannot draw (non-finite times, start after end, duplicate ids, malformed fields), each with one diagnostic, and strips invalid colour tokens. Input order is kept. */
export function validateOverlays(input: readonly TimelineOverlay[] | undefined): ValidOverlay[] {
  if (!input?.length) return [];
  const seen = new Set<string>(); const out: ValidOverlay[] = [];
  for (const overlay of input) {
    if (!overlay || typeof overlay.id !== 'string') { laneDiagnostic('overlay without an id dropped'); continue; }
    if (seen.has(overlay.id)) { laneDiagnostic('duplicate overlay ID dropped'); continue; }
    let next: ValidOverlay = overlay;
    if (overlay.kind === 'instant') {
      if (!Number.isFinite(overlay.time)) { laneDiagnostic('overlay with a non-finite time dropped'); continue; }
      if (Math.abs(overlay.time) > MAX_TIME) { laneDiagnostic('overlay time outside the date range dropped'); continue; }
    } else if (overlay.kind === 'range') {
      if (!Number.isFinite(overlay.start) || !Number.isFinite(overlay.end)) { laneDiagnostic('overlay with a non-finite time dropped'); continue; }
      if (Math.abs(overlay.start) > MAX_TIME || Math.abs(overlay.end) > MAX_TIME) { laneDiagnostic('overlay time outside the date range dropped'); continue; }
      if (overlay.start > overlay.end) { laneDiagnostic('overlay range with start after end dropped'); continue; }
    } else if (overlay.kind === 'segments') {
      if (!Array.isArray(overlay.segmentIds)) { laneDiagnostic('segments overlay without segmentIds dropped'); continue; }
    } else { laneDiagnostic('overlay of an unknown kind dropped'); continue; }
    if (overlay.colorToken !== undefined && !isThemeColorToken(overlay.colorToken)) {
      laneDiagnostic('invalid overlay color; using the default'); next = { ...overlay, colorToken: undefined };
    }
    seen.add(overlay.id); out.push(next);
  }
  return out;
}

/** Labelled overlays as screen-reader lines; the canvas itself is invisible to assistive technology. */
export function overlaySummaries(overlays: readonly ValidOverlay[], formatTimes?: (from: number, to: number) => string): string[] {
  const lines: string[] = [];
  for (const overlay of overlays) {
    if (overlay.kind === 'instant' && overlay.label) lines.push([overlay.label, formatTimes ? formatTimes(overlay.time, overlay.time) : utcTick(overlay.time)].filter(Boolean).join(' · '));
    else if (overlay.kind === 'range' && overlay.label) lines.push([overlay.label, formatTimes ? formatTimes(overlay.start, overlay.end) : `${utcTick(overlay.start)} – ${utcTick(overlay.end)}`].filter(Boolean).join(' · '));
  }
  return lines;
}

/** Overlays with lane and segment references resolved once per (overlays, data) pair. `marks` are what `find` gave for the segment ids; unknown ids are skipped. */
const KIND_ORDER = { range: 0, instant: 1, segments: 2 } as const;
export type ResolvedOverlays<Mark> = { items: { overlay: ValidOverlay; lane: number; marks: Mark[] }[] };
export function resolveOverlays<Mark>(overlays: readonly ValidOverlay[], lanes: readonly { id: string }[], find: (segmentId: string) => Mark | undefined): ResolvedOverlays<Mark> {
  const items: ResolvedOverlays<Mark>['items'] = []; let unknown = false;
  let laneIndex: Map<string, number> | null = null;
  for (const overlay of overlays) {
    let lane = -1; const marks: Mark[] = [];
    if (overlay.kind !== 'segments' && overlay.laneId !== undefined) {
      laneIndex ??= new Map(lanes.map((l, i) => [l.id, i]));
      lane = laneIndex.get(overlay.laneId) ?? -2;
      if (lane === -2) { unknown = true; continue; }
    }
    if (overlay.kind === 'segments') {
      for (const id of overlay.segmentIds) { const mark = find(id); if (mark !== undefined) marks.push(mark); else unknown = true; }
    }
    items.push({ overlay, lane, marks });
  }
  if (unknown) laneDiagnostic('overlay refers to an unknown lane or segment; skipped');
  // Paint order is by kind (range < instant < segments), whatever the array order; input order holds within a kind (stable sort).
  items.sort((a, b) => KIND_ORDER[a.overlay.kind] - KIND_ORDER[b.overlay.kind]);
  return { items };
}

export type OverlayBox = { x: number; y: number; width: number; height: number; corners?: number[] };
/** `row` is the height of a row and what its marks leave free at the top and bottom; `boxes` are the places of a segment that are in sight. */
export type OverlayFrame<Mark> = TimelineFrame & { row: { height: number; inset: number }; boxes: (mark: Mark) => readonly OverlayBox[]; resolve: (token: ThemeColorToken) => string; font: string; thinSegments?: boolean };
const dashOf = (dash: boolean | number[] | undefined) => {
  if (Array.isArray(dash)) { const clean = dash.filter(n => Number.isFinite(n) && n >= 0); return clean.length ? clean : DEFAULT_DASH; }
  return dash ? DEFAULT_DASH : [];
};

/**
 * Paints the overlays by kind (range, instant, segments; array order within a kind) onto a cleared overlay canvas. The selection outline is drawn by the caller afterwards, so it stays on top.
 * Only what the view window and visible lane rows contain is touched.
 */
export function drawOverlays<Mark>(ctx: CanvasRenderingContext2D, resolved: ResolvedOverlays<Mark>, frame: OverlayFrame<Mark>) {
  if (resolved.items.length) inPlot(ctx, frame, () => drawItems(ctx, resolved, frame));
}
function drawItems<Mark>(ctx: CanvasRenderingContext2D, resolved: ResolvedOverlays<Mark>, frame: OverlayFrame<Mark>) {
  const { view, gutter, plotWidth, height, scroll, row } = frame; const x = timelineX(frame);
  ctx.font = frame.font; ctx.textBaseline = 'top';
  for (const { overlay, lane, marks } of resolved.items) {
    if (overlay.kind === 'segments') {
      ctx.save();
      ctx.strokeStyle = ctx.fillStyle = frame.resolve(overlay.colorToken ?? MARK_TOKEN);
      const strokeWidth = overlay.weight === 'strong' || (!frame.thinSegments && row.height >= 16) ? 2 : 1;
      if (overlay.style === 'fill') ctx.globalAlpha = 0.35; else ctx.lineWidth = strokeWidth;
      if (overlay.style === 'outline' && overlay.dash !== undefined) ctx.setLineDash(dashOf(overlay.dash));
      for (const mark of marks) for (const { x: left, y: top, width, height: high, corners } of frame.boxes(mark)) {
        if (overlay.style === 'fill') fillTimelineRect(ctx, left, top, width, high, corners);
        else strokeTimelineRect(ctx, left, top, width, high, strokeWidth / 2, corners);
      }
      ctx.restore(); continue;
    }
    const top = lane >= 0 ? lane * row.height - scroll + row.inset : 0;
    const bottom = lane >= 0 ? top + row.height - row.inset * 2 : height;
    if (bottom < 0 || top > height) continue;
    const y0 = Math.max(0, top); const y1 = Math.min(height, bottom);
    if (overlay.kind === 'instant') {
      if (overlay.time < view[0] || overlay.time > view[1]) continue;
      const px = Math.round(x(overlay.time)) + 0.5;
      ctx.save(); ctx.strokeStyle = frame.resolve(overlay.colorToken ?? MARK_TOKEN); ctx.lineWidth = 1; ctx.setLineDash(dashOf(overlay.dash));
      ctx.beginPath(); ctx.moveTo(px, y0); ctx.lineTo(px, y1); ctx.stroke(); ctx.restore();
      if (overlay.label) { ctx.fillStyle = frame.resolve(overlay.colorToken ?? MARK_TOKEN); ctx.fillText(overlay.label, px + 3, y0 + 2); }
    } else {
      if (overlay.end < view[0] || overlay.start > view[1]) continue;
      const left = Math.max(gutter, x(overlay.start)); const right = Math.min(gutter + plotWidth, x(overlay.end));
      const color = frame.resolve(overlay.colorToken ?? 'chart-series-1');
      ctx.save(); ctx.fillStyle = color; ctx.globalAlpha = 0.18; ctx.fillRect(left, y0, Math.max(1, right - left), y1 - y0);
      ctx.globalAlpha = 1; ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.strokeRect(left + 0.5, y0 + 0.5, Math.max(0, right - left - 1), Math.max(0, y1 - y0 - 1)); ctx.restore();
      if (overlay.label) { ctx.fillStyle = color; ctx.fillText(overlay.label, left + 3, y0 + 2); }
    }
  }
}
