/** How long the wheel must rest for the next turn to be another gesture. */
export const WHEEL_REST_MS = 150;

export type OverviewGrip = 'window' | 'start' | 'end';

/** Displacement is measured against the exact times at press, including when the painted grip is wider. */
export function moveOverviewRange(
  [start, end]: readonly [number, number], delta: number, grip: OverviewGrip,
  domain: readonly [number, number], leastSpan = 0,
): readonly [number, number] {
  if (grip === 'start') return [Math.max(domain[0], Math.min(end - leastSpan, start + delta)), end];
  if (grip === 'end') return [start, Math.min(domain[1], Math.max(start + leastSpan, end + delta))];
  const span = end - start;
  const left = Math.max(domain[0], Math.min(domain[1] - span, start + delta));
  return [left, left + span];
}

/** The parts of a timeline a gesture can start on. The corner beside the axis is none of them. */
export type TimelinePart = 'plot' | 'axis' | 'names';
/** What a turn of the wheel or a drag does. The three zooms work with both; on a drag, sideways is time and up or down is the row height. */
export type TimelineGesture = 'time.zoom' | 'rows.zoom' | 'both.zoom' | 'time.pan' | 'view.drag' | 'range.pick' | 'press';
/** The one place that says which gesture an event (a wheel turn or a press) starts; null leaves it to the page. */
export type GestureOf = (event: WheelEvent | PointerEvent, part: TimelinePart) => TimelineGesture | null;

// Ctrl and Cmd are one key. A touch pad's pinch arrives as Ctrl+wheel.
const isMainKey = (event: MouseEvent) => event.ctrlKey || event.metaKey;
const isWheel = (event: Event): event is WheelEvent => event.type === 'wheel';

/** The same from a screen; `undefined` leaves the event to the timeline's own rule. */
export type ScreenGestureOf = (event: WheelEvent | PointerEvent, part: TimelinePart) => TimelineGesture | null | undefined;

/** A plain timeline: a drag moves the time and Ctrl+wheel zooms it. */
export const plainGesture: GestureOf = (event, part) => {
  if (part === 'axis') return null;
  if (isWheel(event)) return isMainKey(event) ? 'time.zoom' : null;
  return event.button === 0 && part === 'plot' ? 'view.drag' : null;
};
