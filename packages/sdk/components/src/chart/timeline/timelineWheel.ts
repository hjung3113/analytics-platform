import { clampView } from '../laneTimelineGeometry';

/** One wheel pixel to exponential zoom step, shared by Timeline and time scatter. */
export const WHEEL_ZOOM_STEP = 0.002;

/** Clamps a time range to `domain`, widening around its middle when shorter than `leastSpan`. */
export function clampTimeRange(
  [from, to]: readonly [number, number],
  domain: readonly [number, number],
  leastSpan = 0,
): [number, number] {
  const missing = Math.max(0, leastSpan - (to - from)) / 2;
  return clampView([from - missing, to + missing], [domain[0], domain[1]]);
}

/** Wheel delta along the chart's turn axis; browsers map Shift+wheel sideways on some platforms. */
export function wheelTurn(event: Pick<WheelEvent, 'deltaY' | 'deltaX' | 'shiftKey'>, horizontalShift: boolean): number {
  return event.deltaY || (horizontalShift && event.shiftKey ? event.deltaX : 0);
}

/** Zoom factor for one wheel turn, clamped to [exp(-1), exp(1)]. */
export function wheelZoomFactor(turn: number): number {
  return Math.exp(Math.max(-1, Math.min(1, turn * WHEEL_ZOOM_STEP)));
}

/** Shifts `view` horizontally by `turn` px over `plotWidth`. */
export function panTimeRange(view: readonly [number, number], turn: number, plotWidth: number): [number, number] {
  const by = (turn / Math.max(1, plotWidth)) * (view[1] - view[0]);
  return [view[0] + by, view[1] + by];
}

/**
 * Scales `from` by `factor`, clamped to `[min(leastSpan, domainSpan), domainSpan]`, keeping `anchorTime` at `anchor`
 * (defaults to the time at `anchor` in `from`).
 */
export function zoomTimeRange(
  from: readonly [number, number],
  factor: number,
  anchor: number,
  domain: readonly [number, number],
  leastSpan?: number,
  anchorTime = from[0] + (from[1] - from[0]) * anchor,
): [number, number] {
  const [start, end] = domain;
  const span = from[1] - from[0];
  const next = Math.min(end - start, Math.max(Math.min(leastSpan ?? 1, end - start), span * factor));
  const at = anchorTime - next * anchor;
  return clampTimeRange([at, at + next], domain, leastSpan ?? 0);
}
